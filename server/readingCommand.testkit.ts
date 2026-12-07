/// <reference types="node" />
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { createEmptyDoc } from '../src/model/doc.ts'
import type { BoardDoc } from '../src/model/types.ts'

export const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
export const YURIFUL_MJS = path.join(REPO_ROOT, 'server', 'yuriful.mjs')

export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00])

export function createTempDir(prefix = 'yuriful-read-cmd-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export function removeDirQuietly(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* best-effort temp cleanup */
  }
}

export interface WrittenBoard {
  file: string
  fullPath: string
  changed: number
  doc: BoardDoc
}

/**
 * Writes a valid board file into `<vaultDir>/boards/<file>`, sets an optional deterministic mtime,
 * and returns the exact canonical `BoardDoc` and filesystem `mtimeMs` as stored on disk.
 */
export function writeVaultBoard(
  vaultDir: string,
  file: string,
  doc: BoardDoc,
  opts: { id?: string; savedBy?: string; mtimeMs?: number } = {},
): WrittenBoard {
  const boardsDir = path.join(vaultDir, 'boards')
  fs.mkdirSync(boardsDir, { recursive: true })
  const text = writeBoardFile(doc, { id: opts.id ?? `board-${file}`, savedBy: opts.savedBy ?? 'test-device' })
  if (text === null) throw new Error(`writeBoardFile returned null for ${file}`)
  const fullPath = path.join(boardsDir, file)
  fs.writeFileSync(fullPath, text, 'utf8')
  if (opts.mtimeMs !== undefined) {
    const sec = opts.mtimeMs / 1000
    fs.utimesSync(fullPath, sec, sec)
  }
  const read = readBoardFile(text)
  if (!read.ok) throw new Error(`readBoardFile failed on written ${file}: ${read.detail}`)
  const canonical: BoardDoc = { ...createEmptyDoc(), ...read.board }
  return { file, fullPath, changed: fs.statSync(fullPath).mtimeMs, doc: canonical }
}

/** Writes raw bytes into `<vaultDir>/boards/<file>` (for unreadable or newer-format files) with optional mtime. */
export function writeRawBoardFile(
  vaultDir: string,
  file: string,
  content: string,
  mtimeMs?: number,
): { file: string; fullPath: string; changed: number } {
  const boardsDir = path.join(vaultDir, 'boards')
  fs.mkdirSync(boardsDir, { recursive: true })
  const fullPath = path.join(boardsDir, file)
  fs.writeFileSync(fullPath, content, 'utf8')
  if (mtimeMs !== undefined) {
    const sec = mtimeMs / 1000
    fs.utimesSync(fullPath, sec, sec)
  }
  return { file, fullPath, changed: fs.statSync(fullPath).mtimeMs }
}

/** Writes an image file into `<vaultDir>/assets/<fileName>`. */
export function writeVaultAsset(vaultDir: string, fileName: string, bytes: Uint8Array = PNG_BYTES): string {
  const assetsDir = path.join(vaultDir, 'assets')
  fs.mkdirSync(assetsDir, { recursive: true })
  const fullPath = path.join(assetsDir, fileName)
  fs.writeFileSync(fullPath, bytes)
  return fullPath
}

/**
 * Snapshots every directory and file under `root` — paths, types, exact file bytes and modification
 * times — so tests can verify R28 (nothing written, touched or created anywhere in the folder).
 */
export function snapshotFolderWithMtimes(root: string): string {
  if (!fs.existsSync(root)) return 'MISSING'
  const rootStat = fs.statSync(root)
  if (!rootStat.isDirectory()) {
    return JSON.stringify(['FILE', fs.readFileSync(root).toString('base64'), rootStat.mtimeMs])
  }
  const entries: Array<[string, 'dir', number] | [string, 'file', string, number]> = [['.', 'dir', rootStat.mtimeMs]]
  const visit = (dir: string, rel: string) => {
    const items = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const item of items) {
      const full = path.join(dir, item.name)
      const childRel = rel ? `${rel}/${item.name}` : item.name
      const stat = fs.lstatSync(full)
      if (item.isDirectory()) {
        entries.push([childRel, 'dir', stat.mtimeMs])
        visit(full, childRel)
      } else {
        entries.push([childRel, 'file', fs.readFileSync(full).toString('base64'), stat.mtimeMs])
      }
    }
  }
  visit(root, '')
  return JSON.stringify(entries)
}

export type RunFn = (
  argv: readonly string[],
  io: { out: (text: string) => void; err: (text: string) => void },
) => number | Promise<number>

export async function runInProcess(
  runFn: RunFn,
  argv: readonly string[],
): Promise<{ code: number; out: string; err: string }> {
  let out = ''
  let err = ''
  // Settled: `run` may answer at once or later; it is awaited.
  const code = await runFn(argv, {
    out: (text) => {
      out += text
    },
    err: (text) => {
      err += text
    },
  })
  return { code, out, err }
}

export interface SpawnResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** Runs `node server/yuriful.mjs <args…>` as a real child process and captures exit code and UTF-8 streams. */
export async function spawnYuriful(args: readonly string[], timeoutMs = 25_000): Promise<SpawnResult> {
  const child = spawn(process.execPath, [YURIFUL_MJS, ...args], {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stdin.end()

  const outChunks: Buffer[] = []
  const errChunks: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => {
    outChunks.push(chunk)
  })
  child.stderr.on('data', (chunk: Buffer) => {
    errChunks.push(chunk)
  })

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    exitPromise.then((r) => ({ ...r, timedOut: false })),
    new Promise<{ code: null; signal: null; timedOut: true }>((resolve) => {
      timer = setTimeout(() => resolve({ code: null, signal: null, timedOut: true }), timeoutMs)
    }),
  ])
  if (timer) clearTimeout(timer)

  if (outcome.timedOut && child.pid !== undefined) {
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' })
      } catch {
        /* best-effort tree kill */
      }
    } else {
      try {
        process.kill(child.pid, 'SIGKILL')
      } catch {
        /* already exited */
      }
    }
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 2_000))])
  }

  return {
    ...outcome,
    stdout: Buffer.concat(outChunks).toString('utf8'),
    stderr: Buffer.concat(errChunks).toString('utf8'),
  }
}
