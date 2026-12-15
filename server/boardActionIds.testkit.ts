/// <reference types="node" />
/**
 * A vault on a bare server, for the board list's actions carrying the row's id ("Each action carries
 * the board's id"; rules K1 to K5 of the hardening of step 3c-2): the five states a named file can be
 * in, the six kinds of body a request can carry, and a snapshot of the whole folder with every file's
 * bytes and time.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fakeHoldForReadAndWrite, makeSampleBoard, seedBoardFile, seedNewerBoardFile, seedUnreadableBoardFile } from '../src/persistence/manyBoards.testkit.ts'
import { createVaultHandler } from './handler.ts'
import { removeDir, tempDir } from './testing.ts'
import { Vault } from './vault.ts'

/** The clock of every vault here, so a bin entry's name is the same in every run. */
export const CLOCK = Date.UTC(2026, 11, 8, 10, 0, 0)

export type Action = 'rename' | 'duplicate' | 'delete'
export const ACTIONS: readonly Action[] = ['rename', 'duplicate', 'delete']

/** What the named file is as the request comes. */
export type FileState = 'ok' | 'gone' | 'unreadable' | 'held' | 'newer'
export const FILE_STATES: readonly FileState[] = ['ok', 'gone', 'unreadable', 'held', 'newer']

/** The file every case names, and the id of the board an `ok` or `newer` file holds. */
export const FILE = 'Sleeves.board.jsonl'
export const FILE_ID = 'id-sleeves'
export const OTHER_ID = 'id-other-board'

/** What the request's body carries. */
export type IdKind = 'equal' | 'different' | 'null' | 'missing' | 'number' | 'not-json'
export const ID_KINDS: readonly IdKind[] = ['equal', 'different', 'null', 'missing', 'number', 'not-json']

export interface Answer {
  status: number
  json: Record<string, unknown> | null
}

export interface Bench {
  dir: string
  vault: Vault
  post(target: string, body?: string): Promise<Answer>
  stop(): Promise<void>
}

export async function openBench(prefix = 'yuriful-action-ids-'): Promise<Bench> {
  const dir = tempDir(prefix)
  const vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 100, now: () => CLOCK })
  const handler = createVaultHandler(vault)
  const server = http.createServer((req, res) => handler(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const post = (target: string, body?: string): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : Buffer.from(body)
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: target,
          method: 'POST',
          headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${vault.token}`, ...(data && { 'Content-Type': 'application/json', 'Content-Length': String(data.length) }) },
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            let json: Record<string, unknown> | null = null
            try {
              json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
            } catch {
              /* not JSON */
            }
            resolve({ status: res.statusCode ?? 0, json })
          })
        },
      )
      req.on('error', reject)
      if (data) req.write(data)
      req.end()
    })
  const stop = async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
    vault.close()
    removeDir(dir)
  }
  return { dir, vault, post, stop }
}

/**
 * Puts the named file in `state`, written straight into `boards/` so that the server has never read
 * it: a comparison made after the file is checked against its history would write that history's
 * first line, which the snapshot sees. A `held` file is written as `ok`; `hold` then holds it.
 */
export function prepare(dir: string, state: FileState): void {
  fs.mkdirSync(path.join(dir, 'boards'), { recursive: true })
  // A neighbour, so that a duplicate's title and a delete's bin have something beside them.
  seedBoardFile(dir, 'Neighbour.board.jsonl', makeSampleBoard('Neighbour', 'Stays'), { id: 'id-neighbour', savedBy: 'naky' }, CLOCK - 120_000)
  if (state === 'gone') return
  if (state === 'unreadable') seedUnreadableBoardFile(dir, FILE, CLOCK - 60_000)
  else if (state === 'newer') seedNewerBoardFile(dir, FILE, { id: FILE_ID, title: 'Sleeves', mtimeMs: CLOCK - 60_000 })
  else seedBoardFile(dir, FILE, makeSampleBoard('Sleeves', 'Cover art'), { id: FILE_ID, savedBy: 'naky' }, CLOCK - 60_000)
}

/**
 * For `held`: another program holds the named file from now until the returned release, so that
 * reading it and moving it both fail (the stand-in of `manyBoards.testkit.ts`, on every system).
 */
export function hold(dir: string, state: FileState): () => Promise<void> {
  return state === 'held' ? fakeHoldForReadAndWrite(path.join(dir, 'boards', FILE)) : async () => {}
}

/** The body of a request whose id is of `kind`; a rename's carries a title. */
export function bodyOf(action: Action, kind: IdKind): string {
  const title = action === 'rename' ? { title: 'Sleeves 1971' } : {}
  switch (kind) {
    case 'equal':
      return JSON.stringify({ id: FILE_ID, ...title })
    case 'different':
      return JSON.stringify({ id: OTHER_ID, ...title })
    case 'null':
      return JSON.stringify({ id: null, ...title })
    case 'missing':
      return JSON.stringify({ ...title })
    case 'number':
      return JSON.stringify({ id: 42, ...title })
    case 'not-json':
      return action === 'rename' ? '{"id": "id-sleeves", "title": ' : 'id-sleeves'
  }
}

export const actionPath = (action: Action, file = FILE) => `/api/boards/${encodeURIComponent(file)}/${action}`

/** Every file under `dir` (the whole vault folder, `.yuriful` included): its path, bytes and time of last writing. */
export function snapshotFolder(dir: string): string {
  const out: Array<[string, string, number]> = []
  const visit = (at: string, rel: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(at, entry.name)
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        out.push([`${childRel}/`, '', 0])
        visit(full, childRel)
      } else if (entry.isFile()) {
        out.push([childRel, fs.readFileSync(full).toString('base64'), fs.statSync(full).mtimeMs])
      }
    }
  }
  visit(dir, '')
  return JSON.stringify(out, null, 1)
}
