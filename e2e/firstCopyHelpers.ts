/**
 * Shared helpers for Slice 2d ("The first copy") real-browser tests (`e2e/firstCopy.spec.ts`).
 *
 * Kept separate from `e2e/helpers.ts` and `e2e/vaultProcess.ts` so existing test helpers stay
 * untouched. Never uses port 5173, `E2E_PORT`, or any folder outside the temporary ones created
 * per test.
 */
import { test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { parseDoc } from '../src/model/doc.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { CompactOp } from '../src/model/opsCompact.ts'
import { DEFAULT_TITLE } from '../src/model/types.ts'
import type { Viewport } from '../src/model/types.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import type { EntryAuthor } from '../src/persistence/boardStore.ts'
import { pngBuffer } from './helpers.ts'
import type { SeedAsset } from './helpers.ts'
import { startPlainAppServer as startFastPlainAppServer } from './fastVaultServer.ts'

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const READY_TIMEOUT_MS = 45_000

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export const COPIED_MARK_KEY = 'yuriful.copied.v1'
export const EMPTY_BOARD: BoardState = { title: DEFAULT_TITLE, frames: [], objects: [] }

export interface RawVaultHistoryLine {
  v: number
  at: number
  author: EntryAuthor
  base: string | null
  rev: string
  ops: CompactOp[]
}

export interface RawIdbRowInfo {
  keys: string[]
  version: number
  rev: unknown
  assetNames: Record<string, string>
}

export interface ToastWatcher {
  list: () => string[]
  clear: () => void
}

export interface PlainDevServer {
  readonly port: number
  readonly url: string
  stop(): Promise<void>
}

// ---- origin-scoped blank page and browser storage helpers --------------------------------------

/**
 * Opens a blank document at `origin` without loading the Yuriful app, so browser IndexedDB and
 * localStorage can be prepared or inspected at the vault's (or plain dev server's) own address.
 */
export async function openBlankAt(page: Page, origin: string): Promise<void> {
  const url = `${origin.replace(/\/+$/, '')}/__blank`
  let needsRoute = process.env.YURIFUL_E2E_VAULT_MODE === 'process'
  if (!needsRoute) {
    try {
      needsRoute = test.info().tags.includes('@vault-process')
    } catch {
      needsRoute = true
    }
  }
  if (!needsRoute) {
    await page.goto(url)
    return
  }
  const handler = (route: Parameters<Parameters<Page['route']>[1]>[0]) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>blank</title>' })
  await page.route('**/__blank', handler)
  try {
    await page.goto(url)
  } finally {
    await page.unroute('**/__blank', handler)
  }
}

/**
 * Reports whether the browser holds a `yuriful` IndexedDB database at the page's current origin,
 * without opening (and thereby creating) it.
 */
export function hasYurifulDatabase(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    if (typeof indexedDB.databases !== 'function') {
      throw new Error('indexedDB.databases() is not available in this browser')
    }
    const dbs = await indexedDB.databases()
    return dbs.some((d) => d.name === 'yuriful')
  })
}

/**
 * Reads the raw board row keys, database version, revision id, and stored asset names from an
 * existing `yuriful` database (complements `snapshotIdb` and `dbVersion` from `e2e/helpers.ts`).
 */
export function rawIdbRow(page: Page): Promise<RawIdbRowInfo> {
  return page.evaluate(
    () =>
      new Promise<RawIdbRowInfo>((resolve, reject) => {
        const open = indexedDB.open('yuriful')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction(['boards', 'assets'], 'readonly')
          const boardReq = tx.objectStore('boards').get('current')
          const assetsReq = tx.objectStore('assets').getAll()
          tx.oncomplete = () => {
            const version = db.version
            db.close()
            const row = (boardReq.result ?? {}) as Record<string, unknown>
            const assetNames: Record<string, string> = {}
            for (const a of assetsReq.result as Array<{ id: string; name: string }>) {
              assetNames[a.id] = a.name
            }
            resolve({ keys: Object.keys(row).sort(), version, rev: row.rev, assetNames })
          }
          tx.onerror = () => reject(tx.error)
        }
      }),
  )
}

/**
 * Holds IndexedDB `yuriful` busy the way another tab stuck on a pending version upgrade does
 * (same mechanism as `holdDb` in `src/persistence/boardStore.contract.test.ts`): keeps an open
 * connection that ignores `versionchange`, then queues an upgrade to `version + 1` whose
 * `onupgradeneeded` aborts immediately on release so the database version and contents stay intact.
 */
export async function holdIdb(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('yuriful')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const blocker = open.result
          blocker.onversionchange = () => {}
          let resolveDone!: () => void
          const done = new Promise<void>((r) => {
            resolveDone = r
          })
          const req = indexedDB.open('yuriful', blocker.version + 1)
          let settled = false
          const markBlocked = () => {
            if (settled) return
            settled = true
            resolve()
          }
          req.onblocked = markBlocked
          req.onupgradeneeded = () => {
            req.transaction?.abort()
          }
          req.onerror = (event) => {
            event.preventDefault()
            markBlocked()
            resolveDone()
          }
          req.onsuccess = () => {
            req.result.close()
            markBlocked()
            resolveDone()
          }
          const holder = window as unknown as { __releaseIdbHold?: () => Promise<void> }
          holder.__releaseIdbHold = async () => {
            blocker.close()
            await done
          }
        }
      }),
  )
  let released = false
  return async () => {
    if (released) return
    released = true
    if (page.isClosed()) return
    await page.evaluate(async () => {
      const holder = window as unknown as { __releaseIdbHold?: () => Promise<void> }
      await holder.__releaseIdbHold?.()
    })
  }
}

export function readRawCopiedMark(page: Page): Promise<string | null> {
  return page.evaluate((key) => window.localStorage.getItem(key), COPIED_MARK_KEY)
}

export function writeRawCopiedMark(page: Page, value: string): Promise<void> {
  return page.evaluate(
    ({ key, value }) => {
      window.localStorage.setItem(key, value)
    },
    { key: COPIED_MARK_KEY, value },
  )
}

const TOAST_CONSOLE_PREFIX = '__yuriful_toast__:'

/**
 * Records every notice rendered in `.toast span` on `page`, surviving reloads and the 5-second
 * auto-dismiss timer. Call once per `Page` before navigating to the app.
 */
export async function watchToasts(page: Page): Promise<ToastWatcher> {
  const seen: string[] = []
  page.on('console', (msg) => {
    if (msg.type() !== 'debug') return
    const raw = msg.text()
    if (!raw.startsWith(TOAST_CONSOLE_PREFIX)) return
    const text = raw.slice(TOAST_CONSOLE_PREFIX.length)
    if (seen[seen.length - 1] !== text) seen.push(text)
  })
  await page.addInitScript((prefix: string) => {
    const w = window as unknown as { __yurifulToasts?: string[] }
    const recorded: string[] = []
    w.__yurifulToasts = recorded
    let last = ''
    const scan = () => {
      const text = document.querySelector('.toast span')?.textContent?.trim() ?? ''
      if (text && text !== last) {
        last = text
        if (recorded[recorded.length - 1] !== text) recorded.push(text)
        console.debug(prefix + text)
      } else if (!text) {
        last = ''
      }
    }
    const start = () => {
      scan()
      new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, characterData: true })
    }
    if (document.body) start()
    else window.addEventListener('DOMContentLoaded', start, { once: true })
  }, TOAST_CONSOLE_PREFIX)
  return {
    list: () => [...seen],
    clear: () => {
      seen.length = 0
    },
  }
}

// ---- vault folder inspection helpers -----------------------------------------------------------

export const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

/** Reads and parses every history line stored under `.yuriful/local/` (excluding `.board.jsonl`). */
export function readVaultHistoryRawLines(folder: string): RawVaultHistoryLine[] {
  const localRoot = path.join(folder, '.yuriful', 'local')
  if (!fs.existsSync(localRoot)) return []
  const lines: RawVaultHistoryLine[] = []
  const visit = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile() && entry.name.endsWith('.jsonl') && !entry.name.endsWith('.board.jsonl')) {
        const text = fs.readFileSync(full, 'utf8')
        for (const raw of text.split(/\r?\n/)) {
          if (raw.trim() === '') continue
          lines.push(JSON.parse(raw) as RawVaultHistoryLine)
        }
      }
    }
  }
  visit(localRoot)
  return lines
}

/** Deterministic snapshot of every file under `folder` (relative paths and exact bytes). */
export function snapshotVaultTree(folder: string): string {
  if (!fs.existsSync(folder)) return '[]'
  const files: Array<[string, string]> = []
  const visit = (dir: string, rel: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(full, childRel)
      else if (entry.isFile()) files.push([childRel, fs.readFileSync(full).toString('base64')])
    }
  }
  visit(folder, '')
  return JSON.stringify(files)
}

/** Extracts the view-less `BoardState` from a raw stored browser document using the app's own `parseDoc`. */
export function boardStateOf(rawDoc: Record<string, unknown>): BoardState {
  const parsed = parseDoc(rawDoc)
  if (!parsed) throw new Error('Expected test fixture document to pass parseDoc')
  return {
    title: parsed.title,
    frames: parsed.frames,
    objects: parsed.objects,
    ...(parsed.wires && parsed.wires.length > 0 && { wires: parsed.wires }),
    ...(parsed.appearance && { appearance: parsed.appearance }),
  }
}

// ---- starting and stopping the plain Vite dev server on a chosen port --------------------------

function canConnectTcp(host: string, port: number, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    let done = false
    const finish = (connected: boolean) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(connected)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

async function waitForPortClosed(port: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!(await canConnectTcp('127.0.0.1', port, 200))) return
    await delay(100)
  }
}

function httpGetOk(url: string, timeoutMs = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      resolve(ok)
    }
    const req = http.get(url, (res) => {
      res.resume()
      finish(res.statusCode === 200)
    })
    req.setTimeout(timeoutMs, () => {
      req.destroy()
      finish(false)
    })
    req.once('error', () => finish(false))
  })
}

function viteSpawnSpec(port: number): { command: string; args: string[]; shell: boolean } {
  const viteArgs = ['--port', String(port), '--strictPort', '--host', '127.0.0.1']
  const localViteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
  if (fs.existsSync(localViteBin)) {
    return { command: process.execPath, args: [localViteBin, ...viteArgs], shell: false }
  }
  if (process.platform === 'win32') {
    return { command: 'npx.cmd', args: ['vite', ...viteArgs], shell: true }
  }
  return { command: 'npx', args: ['vite', ...viteArgs], shell: false }
}

function killPidQuietly(pid: number, signal: NodeJS.Signals = 'SIGKILL'): void {
  try {
    process.kill(pid, signal)
  } catch {
    /* already exited */
  }
}

function stopChildTree(child: ChildProcessWithoutNullStreams): void {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform === 'win32') {
    killPidQuietly(pid, 'SIGKILL')
    try {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' })
    } catch {
      /* best-effort tree kill */
    }
  } else {
    killPidQuietly(-pid, 'SIGTERM')
    killPidQuietly(pid, 'SIGTERM')
  }
}

/**
 * Starts the in-process plain app server (immutable test bundle without `/api/vault`) on `port`.
 * Use `startPlainDevServer` only in `@vault-process` tests that verify the real Vite dev server.
 */
export async function startPlainAppServer(port: number, baseURL = test.info().project.use.baseURL!): Promise<PlainDevServer> {
  return startFastPlainAppServer(port, baseURL)
}

/**
 * Starts the plain Vite development server (`npx vite --port <p> --strictPort --host 127.0.0.1`)
 * from the repository root on `port` and waits until it serves HTTP 200.
 */
export async function startPlainDevServer(port: number): Promise<PlainDevServer> {
  const url = `http://127.0.0.1:${port}`
  const spec = viteSpawnSpec(port)
  const child = spawn(spec.command, spec.args, {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: spec.shell,
    detached: process.platform !== 'win32',
    windowsHide: true,
  })

  let stdoutAll = ''
  let stderrAll = ''
  let exited = false
  const exitPromise = new Promise<void>((resolve) => {
    child.once('exit', () => {
      exited = true
      resolve()
    })
  })
  child.stdout.on('data', (chunk: Buffer) => {
    stdoutAll += chunk.toString('utf8')
  })
  child.stderr.on('data', (chunk: Buffer) => {
    stderrAll += chunk.toString('utf8')
  })

  const stop = async (): Promise<void> => {
    if (!exited) {
      stopChildTree(child)
      await Promise.race([exitPromise, delay(3_000)])
      if (!exited && child.pid !== undefined && process.platform !== 'win32') {
        killPidQuietly(-child.pid, 'SIGKILL')
        killPidQuietly(child.pid, 'SIGKILL')
        await Promise.race([exitPromise, delay(2_000)])
      }
    }
    await waitForPortClosed(port)
  }

  const deadline = Date.now() + READY_TIMEOUT_MS
  try {
    while (Date.now() < deadline) {
      if (exited) {
        throw new Error(`Plain Vite dev server exited before ready on ${url}.\nstdout:\n${stdoutAll}\nstderr:\n${stderrAll}`)
      }
      if (await httpGetOk(`${url}/`)) {
        return { port, url, stop }
      }
      await delay(150)
    }
    throw new Error(`Timed out waiting for plain Vite dev server on ${url}.\nstdout:\n${stdoutAll}\nstderr:\n${stderrAll}`)
  } catch (err) {
    await stop()
    throw err
  }
}

// ---- synthetic boards for first-copy tests -----------------------------------------------------

export const COMPLETE_VIEW: Viewport = { zoom: 1.5, panX: 110, panY: 70 }

export const COMPLETE_ASSETS: readonly SeedAsset[] = [
  { id: '3f2a9c1e-e1c9-a2f3-3f2a-9c1ee1c9a2f3', name: 'Front cover.png', width: 160, height: 120, seed: 1 },
  { id: '51c09e7f-f7e9-0c15-51c0-9e7ff7e90c15', name: 'Back: detail?.png', width: 120, height: 100, seed: 2 },
]

export const ORPHAN_ASSET: SeedAsset = {
  id: '99990000-1111-2222-3333-444455556666',
  name: 'Unused scan.png',
  width: 60,
  height: 60,
  seed: 9,
}

/**
 * A complete v4 board covering title (with Windows-refused punctuation for rule 11), two frames
 * (one locked), two images (cropped, rotated/scaled/locked, with Windows-refused punctuation in a
 * name for rule 12), an attached caption, a formatted linked text, a rich text card (blocks, fixed
 * height, paper), a frame wire with arrow, a non-default appearance with custom preset, and a
 * non-default viewport.
 */
export function completeBoard(title = 'Album review: Blonde'): {
  doc: Record<string, unknown>
  assets: readonly SeedAsset[]
  assetBuffers: Record<string, Buffer>
} {
  const [front, back] = COMPLETE_ASSETS
  const doc: Record<string, unknown> = {
    version: 4,
    title,
    frames: [
      { id: 'f1', name: 'Spread A', left: 100, top: 80, width: 520, height: 420 },
      { id: 'f2', name: 'Spread B', left: 680, top: 80, width: 420, height: 360, locked: true },
    ],
    objects: [
      {
        type: 'image',
        id: 'img-front',
        frameId: 'f1',
        left: 160,
        top: 120,
        angle: 0,
        assetId: front!.id,
        scaleX: 1,
        scaleY: 1,
        crop: { x: 20, y: 15, width: 80, height: 60 },
      },
      {
        type: 'text',
        id: 'cap-front',
        frameId: 'f1',
        left: 250,
        top: 120,
        angle: 0,
        text: 'Front sleeve study',
        fontSize: 14,
        width: 160,
        captionOf: 'img-front',
        captionSide: 'right',
        captionPosition: 0.25,
        captionBackground: '#fff7e6',
      },
      {
        type: 'image',
        id: 'img-back',
        frameId: 'f2',
        left: 720,
        top: 130,
        angle: 15,
        assetId: back!.id,
        scaleX: 0.75,
        scaleY: 0.75,
        locked: true,
      },
      {
        type: 'text',
        id: 'txt-linked',
        frameId: 'f1',
        left: 160,
        top: 220,
        angle: 0,
        text: 'See Spread B notes',
        fontSize: 18,
        width: 240,
        spans: [{ start: 4, end: 12, bold: true, link: 'f2' }],
      },
      {
        type: 'text',
        id: 'txt-rich',
        frameId: 'f1',
        left: 160,
        top: 300,
        angle: 0,
        text: 'Pressing notes\nCheck 2016 gatefold',
        fontSize: 16,
        width: 300,
        height: 140,
        surface: 'card',
        blocks: [
          { type: 'heading', level: 2, content: [{ text: 'Pressing notes' }] },
          { type: 'taskList', items: [{ checked: false, blocks: [{ type: 'paragraph', content: [{ text: 'Check 2016 gatefold' }] }] }] },
        ],
      },
    ],
    wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left', arrow: true }],
    viewport: { ...COMPLETE_VIEW },
    appearance: {
      style: { background: '#f3e9d6', pattern: 'grid', patternColor: '#cdbda0' },
      presets: [{ name: 'Warm grid', style: { background: '#efe4cf', pattern: 'none', patternColor: '#c4b397' } }],
    },
  }
  const assetBuffers: Record<string, Buffer> = {}
  for (const a of COMPLETE_ASSETS) {
    assetBuffers[a.id] = pngBuffer(a.width, a.height, a.seed ?? 0, a.pattern)
  }
  return { doc, assets: COMPLETE_ASSETS, assetBuffers }
}

export const MILESTONE_1_VIEW: Viewport = { zoom: 1.25, panX: 60, panY: 40 }

export const MILESTONE_1_ASSETS: readonly SeedAsset[] = [
  { id: '11112222-3333-4444-5555-666677778888', name: 'Cover scan.png', width: 140, height: 100, seed: 3 },
  { id: 'aaaa2222-3333-4444-5555-66667777bbbb', name: 'Liner insert.png', width: 110, height: 90, seed: 4 },
]

/** A genuine milestone 1 (version 1, frameless) board with two images, one text and a non-default view. */
export function milestone1Board(title = 'Old album notes'): {
  doc: Record<string, unknown>
  assets: readonly SeedAsset[]
  assetBuffers: Record<string, Buffer>
} {
  const [first, second] = MILESTONE_1_ASSETS
  const doc: Record<string, unknown> = {
    version: 1,
    title,
    objects: [
      { type: 'image', id: 'm1-img-1', left: 180, top: 140, angle: 0, assetId: first!.id, scaleX: 1, scaleY: 1 },
      { type: 'image', id: 'm1-img-2', left: 420, top: 140, angle: 0, assetId: second!.id, scaleX: 1, scaleY: 1 },
      { type: 'text', id: 'm1-txt-1', left: 180, top: 300, angle: 0, text: 'Written in milestone 1', fontSize: 22, width: 260 },
    ],
    viewport: { ...MILESTONE_1_VIEW },
  }
  const assetBuffers: Record<string, Buffer> = {}
  for (const a of MILESTONE_1_ASSETS) {
    assetBuffers[a.id] = pngBuffer(a.width, a.height, a.seed ?? 0, a.pattern)
  }
  return { doc, assets: MILESTONE_1_ASSETS, assetBuffers }
}

/** A pre-populated vault board file + asset for testing rule 33 ("Vault has a board"). */
export function seedVaultFixture(title = 'Vault Original'): {
  fileName: string
  text: string
  assets: Record<string, Buffer>
} {
  const assetId = 'aaaa1111-bbbb-2222-cccc-3333dddd4444'
  const assetFile = imageFileName({ id: assetId, name: 'vault-pic.png', type: 'image/png' })
  const board: BoardState = {
    title,
    frames: [],
    objects: [
      { type: 'image', id: 'v-img-1', left: 180, top: 160, angle: 0, assetId, scaleX: 1, scaleY: 1 },
      { type: 'text', id: 'v-txt-1', left: 180, top: 320, angle: 0, text: 'Already lives in the vault', fontSize: 20, width: 280 },
    ],
  }
  const text = writeBoardFile(board, { id: 'vault-existing-board-1', savedBy: 'fixture' })
  if (!text) throw new Error('Failed to write vault fixture board file')
  return {
    fileName: `${title}.board.jsonl`,
    text,
    assets: { [assetFile]: pngBuffer(100, 80, 7) },
  }
}
