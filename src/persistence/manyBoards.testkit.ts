/// <reference types="node" />
/**
 * Plain-HTTP client, fixture builders, history checkers, and file-hold stand-ins for Slice 3a
 * ("the server holds many boards", docs/agent-canvas-slice-3-plan.md).
 *
 * Uses `startVault` from `testing/vaultHarness.ts` unmodified, sending requests directly over HTTP
 * to the routes fixed for Slice 3a so these tests do not depend on `HttpBoardStore` or changes to
 * `vaultHarness.ts`.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'vitest'
import { BOARD_FILE_FORMAT, readBoardFile, writeBoardFile } from '../model/boardFile.ts'
import type { BoardFileMeta } from '../model/boardFile.ts'
import { applyOps, diffBoards } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import { compactOps } from '../model/opsCompact.ts'
import { boardStateEqual, makeBoard, makeCompactText, makeFrame, makeImage } from '../model/opsRules.testkit.ts'
import type { StoredAsset } from '../model/types.ts'
import { imageFileName } from '../model/vaultNames.ts'
import { textRevision } from './sha256.ts'
import { startVault } from './testing/vaultHarness.ts'
import type { HistoryLine, VaultHarness } from './testing/vaultHarness.ts'
import type { SaveRequest } from './vaultApi.ts'
import { createTempVaultDir, removeDirQuietly, walkFiles } from './vaultRules.testkit.ts'

// ---- Types fixed by docs/agent-canvas-slice-3-plan.md ("Fixed for the tests") ------------------

export type BoardRowState = 'ok' | 'newer' | 'unreadable' | 'busy'

export interface BoardRow {
  file: string
  id: string | null
  title: string | null
  changed: number
  state: BoardRowState
}

export interface DeletedRow {
  bin: string
  title: string
  deleted: number
}

export interface BoardsListAnswer {
  boards: BoardRow[]
  deleted: DeletedRow[]
}

export interface HttpJsonResult<T = Record<string, unknown>> {
  status: number
  headers: Headers
  text: string
  json: T | null
}

export interface RawHttpResult {
  status: number
  bodyText: string
  json: Record<string, unknown> | null
}

export interface SeededBoard {
  file: string
  filePath: string
  text: string
  rev: string
  board: BoardState
  meta: BoardFileMeta
}

// ---- Lifecycle & filesystem fixtures -----------------------------------------------------------

export async function withPreparedVault(
  prefix: string,
  setup: ((folder: string) => void | Promise<void>) | undefined,
  opts: { device?: string; busyWaitMs?: number } | undefined,
  run: (harness: VaultHarness) => Promise<void>,
): Promise<void> {
  const folder = createTempVaultDir(prefix)
  let harness: VaultHarness | undefined
  try {
    if (setup) await setup(folder)
    harness = await startVault(folder, opts)
    await run(harness)
  } finally {
    try {
      if (harness) await harness.stop()
    } finally {
      removeDirQuietly(folder)
    }
  }
}

export async function withNamedPreparedVault(
  folderName: string,
  setup: ((folder: string) => void | Promise<void>) | undefined,
  opts: { device?: string; busyWaitMs?: number } | undefined,
  run: (harness: VaultHarness) => Promise<void>,
): Promise<void> {
  const parent = createTempVaultDir('yuriful-mb-')
  const folder = path.join(parent, folderName)
  let harness: VaultHarness | undefined
  try {
    if (setup) {
      fs.mkdirSync(folder, { recursive: true })
      await setup(folder)
    }
    harness = await startVault(folder, opts)
    await run(harness)
  } finally {
    try {
      if (harness) await harness.stop()
    } finally {
      removeDirQuietly(parent)
    }
  }
}

export function setFileMtime(filePath: string, mtimeMs: number): void {
  const sec = mtimeMs / 1000
  fs.utimesSync(filePath, sec, sec)
}

export function makeSampleBoard(
  title: string,
  noteText: string,
  opts?: { noteId?: string; assetIds?: readonly string[]; frameName?: string },
): BoardState {
  const frames = opts?.frameName ? [makeFrame('f1', { name: opts.frameName, left: 20, top: 20, width: 420, height: 320 })] : []
  const objects = [
    ...(opts?.assetIds ?? []).map((assetId, i) =>
      makeImage(`img-${i + 1}`, {
        assetId,
        left: 40 + i * 140,
        top: 60,
        ...(frames[0] && { frameId: frames[0].id }),
      }),
    ),
    makeCompactText(opts?.noteId ?? 'txt-1', {
      text: noteText,
      left: 40,
      top: 220,
      ...(frames[0] && { frameId: frames[0].id }),
    }),
  ]
  return makeBoard({ title, frames, objects })
}

export function serializeBoardOrThrow(board: BoardState, meta: BoardFileMeta): string {
  const text = writeBoardFile(board, meta)
  if (text === null) throw new Error(`Expected board "${board.title}" to serialize with writeBoardFile`)
  return text
}

/** Builds a board file with `writeBoardFile` and writes it to `boards/<fileName>`. */
export function seedBoardFile(
  folder: string,
  fileName: string,
  board: BoardState,
  meta: BoardFileMeta,
  mtimeMs?: number,
): SeededBoard {
  const boardsDir = path.join(folder, 'boards')
  fs.mkdirSync(boardsDir, { recursive: true })
  const text = serializeBoardOrThrow(board, meta)
  const filePath = path.join(boardsDir, fileName)
  fs.writeFileSync(filePath, text, 'utf8')
  if (mtimeMs !== undefined) setFileMtime(filePath, mtimeMs)
  return { file: fileName, filePath, text, rev: textRevision(text), board, meta }
}

/**
 * Builds a board file from a newer Yuriful by generating a valid file with `writeBoardFile` and
 * raising the first line's `format` above `BOARD_FILE_FORMAT`.
 */
export function seedNewerBoardFile(
  folder: string,
  fileName: string,
  opts?: { id?: string; title?: string; savedBy?: string; format?: number; mtimeMs?: number },
): { file: string; filePath: string; text: string } {
  const boardsDir = path.join(folder, 'boards')
  fs.mkdirSync(boardsDir, { recursive: true })
  const baseText = serializeBoardOrThrow(makeSampleBoard(opts?.title ?? 'Future board', 'From a newer Yuriful'), {
    id: opts?.id ?? 'future-board-id',
    savedBy: opts?.savedBy ?? 'future-device',
  })
  const newline = baseText.indexOf('\n')
  const head = JSON.parse(baseText.slice(0, newline)) as Record<string, unknown>
  head.format = opts?.format ?? BOARD_FILE_FORMAT + 1
  const text = `${JSON.stringify(head)}${baseText.slice(newline)}`
  const filePath = path.join(boardsDir, fileName)
  fs.writeFileSync(filePath, text, 'utf8')
  if (opts?.mtimeMs !== undefined) setFileMtime(filePath, opts.mtimeMs)
  return { file: fileName, filePath, text }
}

export function seedUnreadableBoardFile(
  folder: string,
  fileName: string,
  mtimeMs?: number,
): { file: string; filePath: string; text: string } {
  const boardsDir = path.join(folder, 'boards')
  fs.mkdirSync(boardsDir, { recursive: true })
  const text = 'this is not a valid yuriful board file {{{{\n'
  const filePath = path.join(boardsDir, fileName)
  fs.writeFileSync(filePath, text, 'utf8')
  if (mtimeMs !== undefined) setFileMtime(filePath, mtimeMs)
  return { file: fileName, filePath, text }
}

export function seedAssetFile(folder: string, asset: StoredAsset): { file: string; filePath: string } {
  const assetsDir = path.join(folder, 'assets')
  fs.mkdirSync(assetsDir, { recursive: true })
  const file = imageFileName(asset)
  const filePath = path.join(assetsDir, file)
  fs.writeFileSync(filePath, Buffer.from(asset.bytes))
  return { file, filePath }
}

export function readBoardBytes(folder: string, fileName: string): Buffer {
  return fs.readFileSync(path.join(folder, 'boards', fileName))
}

export function snapshotBoardsDir(folder: string): Map<string, Buffer> {
  return new Map(walkFiles(path.join(folder, 'boards')))
}

export function expectBoardsUnchanged(
  folder: string,
  before: ReadonlyMap<string, Buffer>,
  except: ReadonlySet<string> = new Set(),
  ctx = 'boards/',
): void {
  const after = snapshotBoardsDir(folder)
  for (const [rel, bytes] of before) {
    if (except.has(rel)) continue
    const now = after.get(rel)
    expect(now, `${ctx}: expected "${rel}" to remain in boards/`).toBeDefined()
    expect(now!.equals(bytes), `${ctx}: expected "${rel}" to be byte-for-byte unchanged`).toBe(true)
  }
  for (const rel of after.keys()) {
    if (except.has(rel)) continue
    expect(before.has(rel), `${ctx}: unexpected extra file "${rel}" in boards/`).toBe(true)
  }
}

export function totalLocalHistoryBytes(folder: string): number {
  let total = 0
  for (const [rel, buf] of walkFiles(path.join(folder, '.yuriful', 'local'))) {
    if (rel.endsWith('.jsonl') && !rel.endsWith('.board.jsonl')) total += buf.byteLength
  }
  return total
}

// ---- Save payload builders ---------------------------------------------------------------------

export function buildWholeSave(
  board: BoardState,
  meta: BoardFileMeta,
  base: string | null,
  extra?: Partial<Pick<SaveRequest, 'mine' | 'author' | 'at'>>,
): SaveRequest & { text: string } {
  const text = serializeBoardOrThrow(board, meta)
  return { base, rev: textRevision(text), text, ...extra }
}

export function buildOpsSave(
  before: BoardState,
  after: BoardState,
  meta: BoardFileMeta,
  base: string,
  extra?: Partial<Pick<SaveRequest, 'mine' | 'author' | 'at'>>,
): SaveRequest {
  const text = serializeBoardOrThrow(after, meta)
  return { base, rev: textRevision(text), ops: compactOps(diffBoards(before, after)), ...extra }
}

export function buildImageUploadBody(
  asset: StoredAsset,
  opts: { base: string | null; mine?: string[]; ids?: string[] },
): Buffer {
  const head = {
    name: asset.name,
    type: asset.type,
    base: opts.base,
    ...(opts.mine && opts.mine.length > 0 && { mine: opts.mine }),
    ids: opts.ids ?? [asset.id],
  }
  return Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`, 'utf8'), Buffer.from(asset.bytes)])
}

// ---- Plain HTTP helpers ------------------------------------------------------------------------

export function bearerHeaders(harness: VaultHarness, extra?: Record<string, string>): Record<string, string> {
  return { Authorization: `Bearer ${harness.token}`, ...extra }
}

async function fetchJson<T = Record<string, unknown>>(url: string, init?: RequestInit): Promise<HttpJsonResult<T>> {
  const res = await globalThis.fetch(url, init)
  const text = await res.text()
  let json: T | null
  try {
    json = JSON.parse(text) as T
  } catch {
    json = null
  }
  return { status: res.status, headers: res.headers, text, json }
}

export function getVaultInfo(
  harness: VaultHarness,
  headers?: Record<string, string>,
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return fetchJson(`${harness.url}/api/vault`, { headers: headers ?? bearerHeaders(harness) })
}

export async function getVaultKey(harness: VaultHarness): Promise<string> {
  const res = await getVaultInfo(harness)
  expect(res.status, 'GET /api/vault should answer 200').toBe(200)
  const key = res.json?.vault
  if (typeof key !== 'string' || key.length === 0) throw new Error(`Expected vault key in GET /api/vault, got ${res.text}`)
  return key
}

export function listBoards(
  harness: VaultHarness,
  headers?: Record<string, string>,
): Promise<HttpJsonResult<BoardsListAnswer>> {
  return fetchJson<BoardsListAnswer>(`${harness.url}/api/boards`, { headers: headers ?? bearerHeaders(harness) })
}

export function loadBoard(
  harness: VaultHarness,
  file: string,
  headers?: Record<string, string>,
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return fetchJson(`${harness.url}/api/boards/${encodeURIComponent(file)}`, { headers: headers ?? bearerHeaders(harness) })
}

export function saveBoard(
  harness: VaultHarness,
  file: string,
  body: SaveRequest | string,
  headers?: Record<string, string>,
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return fetchJson(`${harness.url}/api/boards/${encodeURIComponent(file)}/save`, {
    method: 'POST',
    headers: headers ?? bearerHeaders(harness, { 'Content-Type': 'application/json' }),
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

export function saveNewBoard(
  harness: VaultHarness,
  body: SaveRequest | string,
  headers?: Record<string, string>,
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return fetchJson(`${harness.url}/api/boards/new/save`, {
    method: 'POST',
    headers: headers ?? bearerHeaders(harness, { 'Content-Type': 'application/json' }),
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

export function putAsset(
  harness: VaultHarness,
  asset: StoredAsset,
  opts: { board?: string; base: string | null; mine?: string[]; ids?: string[]; headers?: Record<string, string> },
): Promise<HttpJsonResult<Record<string, unknown>>> {
  const query = opts.board !== undefined ? `?board=${encodeURIComponent(opts.board)}` : ''
  const body = buildImageUploadBody(asset, { base: opts.base, mine: opts.mine, ids: opts.ids })
  return fetchJson(`${harness.url}/api/assets/${encodeURIComponent(asset.id)}${query}`, {
    method: 'PUT',
    headers: opts.headers ?? bearerHeaders(harness, { 'Content-Type': 'application/octet-stream' }),
    body: new Uint8Array(body),
  })
}

export async function getAsset(
  harness: VaultHarness,
  assetFile: string,
  headers?: Record<string, string>,
): Promise<{ status: number; headers: Headers; bytes: Buffer }> {
  const res = await globalThis.fetch(`${harness.url}/api/assets/${encodeURIComponent(assetFile)}`, {
    headers: headers ?? bearerHeaders(harness),
  })
  const bytes = Buffer.from(await res.arrayBuffer())
  return { status: res.status, headers: res.headers, bytes }
}

/**
 * Sends a raw HTTP/1.1 request over `127.0.0.1` so custom `Host` headers and unnormalized path
 * segments (like `..%2F` or `../`) reach the server verbatim without Fetch normalizing or stripping.
 */
export function rawLoopbackRequest(
  port: number,
  targetPath: string,
  method: string,
  headers: Record<string, string>,
  body?: Buffer | string,
): Promise<RawHttpResult> {
  const payload = body === undefined ? undefined : typeof body === 'string' ? Buffer.from(body, 'utf8') : body
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: targetPath,
        method,
        headers: payload && payload.byteLength > 0 ? { ...headers, 'Content-Length': String(payload.byteLength) } : headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const bodyText = Buffer.concat(chunks).toString('utf8')
          let json: Record<string, unknown> | null
          try {
            json = JSON.parse(bodyText) as Record<string, unknown>
          } catch {
            json = null
          }
          resolve({ status: res.statusCode ?? 0, bodyText, json })
        })
      },
    )
    req.on('error', reject)
    if (payload && payload.byteLength > 0) req.write(payload)
    req.end()
  })
}

// ---- History replay & verification (matches vaultHistory.rules.test.ts) ------------------------

export function replayHistory(lines: readonly HistoryLine[], ctx: string): BoardState {
  let board: BoardState = makeBoard()
  let prevRev: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    expect(line.v, `${ctx} line ${i}: v === 1`).toBe(1)
    expect(typeof line.at, `${ctx} line ${i}: numeric at`).toBe('number')
    expect(line.base, `${ctx} line ${i}: base chains from previous rev`).toBe(prevRev)
    expect(typeof line.rev, `${ctx} line ${i}: non-empty rev`).toBe('string')
    expect(line.rev.length, `${ctx} line ${i}: non-empty rev`).toBeGreaterThan(0)
    board = applyOps(board, line.ops)
    prevRev = line.rev
  }
  return board
}

export async function assertBoardHistoryMatchesFile(
  harness: VaultHarness,
  file: string,
  ctx: string,
  opts?: { allowCrlfRevDrift?: boolean },
): Promise<HistoryLine[]> {
  const boardPath = path.join(harness.folder, 'boards', file)
  expect(fs.existsSync(boardPath), `${ctx}: board file exists on disk`).toBe(true)
  const raw = fs.readFileSync(boardPath, 'utf8')
  const parsed = readBoardFile(raw)
  expect(parsed.ok, `${ctx}: readBoardFile succeeds`).toBe(true)

  const loaded = await loadBoard(harness, file)
  expect(loaded.status, `${ctx}: GET /api/boards/${file} status`).toBe(200)
  expect(loaded.json?.state, `${ctx}: GET /api/boards/${file} state`).toBe('ok')
  const fileRev = loaded.json?.rev as string

  const lines = await harness.history(file)
  expect(lines.length, `${ctx}: history has at least one line`).toBeGreaterThan(0)
  const replayed = replayHistory(lines, ctx)
  if (!opts?.allowCrlfRevDrift) {
    expect(lines[lines.length - 1]!.rev, `${ctx}: last history line rev equals file hash`).toBe(fileRev)
  }
  if (parsed.ok) {
    expect(boardStateEqual(replayed, parsed.board), `${ctx}: history replay equals board file`).toBe(true)
  }
  return lines
}

// ---- Cross-platform file-hold stand-ins --------------------------------------------------------

const pathText = (p: fs.PathLike): string => (typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : p.toString())

function makeEbusyError(syscall: string, targetPath: string, dest?: string): NodeJS.ErrnoException {
  const detail = dest === undefined ? `'${targetPath}'` : `'${targetPath}' -> '${dest}'`
  return Object.assign(new Error(`EBUSY: resource busy or locked, ${syscall} ${detail}`), {
    errno: -4082,
    code: 'EBUSY',
    syscall,
    path: targetPath,
    ...(dest !== undefined && { dest }),
  })
}

const exclusiveHoldCounts = new Map<string, number>()
let fnsBeforeExclusiveHold: {
  readFileSync: typeof fs.readFileSync
  openSync: typeof fs.openSync
  renameSync: typeof fs.renameSync
} | null = null

/**
 * Stand-in for another program holding `filePath` exclusively (like `holdExclusively` on Windows),
 * so reads and renames targeting `filePath` throw `EBUSY` on every operating system while `statSync`,
 * `readdirSync`, and every other file continue to work normally. Always release in a `finally`.
 */
export function fakeHoldForReadAndWrite(filePath: string): () => Promise<void> {
  const target = path.resolve(filePath)
  if (exclusiveHoldCounts.size === 0) {
    const real = {
      readFileSync: fs.readFileSync,
      openSync: fs.openSync,
      renameSync: fs.renameSync,
    }
    fnsBeforeExclusiveHold = real

    fs.readFileSync = (function readFileSyncRefusingHeld(
      file: fs.PathOrFileDescriptor,
      options?: { encoding?: BufferEncoding | null; flag?: string } | BufferEncoding | null,
    ): string | Buffer {
      if (typeof file !== 'number' && exclusiveHoldCounts.has(path.resolve(pathText(file)))) {
        throw makeEbusyError('open', pathText(file))
      }
      return (real.readFileSync as (f: fs.PathOrFileDescriptor, o?: unknown) => string | Buffer)(file, options)
    }) as typeof fs.readFileSync

    fs.openSync = function openSyncRefusingHeld(
      p: fs.PathLike,
      flags?: fs.OpenMode,
      mode?: fs.Mode | null,
    ): number {
      if (exclusiveHoldCounts.has(path.resolve(pathText(p)))) {
        throw makeEbusyError('open', pathText(p))
      }
      return real.openSync(p, flags ?? 'r', mode)
    }

    fs.renameSync = function renameSyncRefusingHeld(oldPath: fs.PathLike, newPath: fs.PathLike): void {
      if (exclusiveHoldCounts.has(path.resolve(pathText(newPath)))) {
        throw makeEbusyError('rename', pathText(oldPath), pathText(newPath))
      }
      return real.renameSync(oldPath, newPath)
    }
  }

  exclusiveHoldCounts.set(target, (exclusiveHoldCounts.get(target) ?? 0) + 1)
  let released = false
  return async () => {
    if (released) return
    released = true
    const left = (exclusiveHoldCounts.get(target) ?? 1) - 1
    if (left > 0) exclusiveHoldCounts.set(target, left)
    else exclusiveHoldCounts.delete(target)
    if (exclusiveHoldCounts.size === 0 && fnsBeforeExclusiveHold) {
      fs.readFileSync = fnsBeforeExclusiveHold.readFileSync
      fs.openSync = fnsBeforeExclusiveHold.openSync
      fs.renameSync = fnsBeforeExclusiveHold.renameSync
      fnsBeforeExclusiveHold = null
    }
  }
}

/**
 * Refuses `fs.renameSync` targeting `filePath` with `EBUSY` and resolves `firstAttempt` the moment
 * the server first tries to replace `filePath`. Used to verify that saves to a second board run
 * concurrently without waiting behind a blocked save on `filePath` (rule B38).
 */
export function fakeHoldRenameWithSignal(filePath: string): {
  firstAttempt: Promise<void>
  release: () => void
} {
  const target = path.resolve(filePath)
  const realRenameSync = fs.renameSync
  let resolveAttempt!: () => void
  let signaled = false
  const firstAttempt = new Promise<void>((resolve) => {
    resolveAttempt = resolve
  })
  let active = true

  fs.renameSync = function renameSyncWithSignal(oldPath: fs.PathLike, newPath: fs.PathLike): void {
    if (active && path.resolve(pathText(newPath)) === target) {
      if (!signaled) {
        signaled = true
        resolveAttempt()
      }
      throw makeEbusyError('rename', pathText(oldPath), pathText(newPath))
    }
    return realRenameSync(oldPath, newPath)
  }

  return {
    firstAttempt,
    release: () => {
      if (!active) return
      active = false
      fs.renameSync = realRenameSync
    },
  }
}
