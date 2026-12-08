/// <reference types="node" />
/**
 * Helpers, new-shape declarations, clock wrappers, HTTP clients for the four 3b routes, bin/history
 * inspectors, and cross-platform filesystem fault stand-ins for Slice 3b ("rename, delete, restore,
 * duplicate on the server", docs/agent-canvas-slice-3-plan.md, rules B19 to B36, B38, B40).
 *
 * Reuses `manyBoards.testkit.ts` and `vaultRules.testkit.ts` unmodified. Every shape that does not
 * exist in the app code yet is declared here with a comment naming the plan's sentence it comes
 * from, so the implementer can see the exact contract the tests expect.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import type { BoardFileMeta } from '../model/boardFile.ts'
import type { BoardState } from '../model/ops.ts'
import type { StoredAsset } from '../model/types.ts'
import { isOtherBoardFile } from './testing/otherBoards.ts'
import { startVault } from './testing/vaultHarness.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import type { ImageUpload, SaveAnswer, SaveRequest } from './vaultApi.ts'
import { createTempVaultDir, fakeRefusingWrites, listDirEntries, removeDirQuietly, walkFiles } from './vaultRules.testkit.ts'
import { bearerHeaders, buildOpsSave, buildWholeSave } from './manyBoards.testkit.ts'
import type { BoardRow, HttpJsonResult } from './manyBoards.testkit.ts'

// ---- New shapes expected from step 3b (not yet in the implementation) --------------------------

/**
 * Plan ("Settled before the tests of 3b were written", "The clock"):
 * "The clock is an option of the server that the tests set (named `now`, giving milliseconds), so
 * that 30 days pass in a test."
 *
 * Expected on `VaultOptions` (`server/vault.ts`) and on `startVault`'s `opts`
 * (`src/persistence/testing/vaultHarness.ts`), forwarded on both initial open and `harness.start()`.
 */
export interface ClockVaultOptions {
  device?: string
  now?: () => number
}

/**
 * Plan ("Fixed for the tests"):
 * "`POST /api/boards/<file>/rename` `{ title }`"
 */
export interface RenameBoardRequest {
  id?: string | null
  title: string
}

/**
 * Plan ("Fixed for the tests" & "Settled before the tests of 3b were written"):
 * "`POST /api/boards/<file>/rename` `{ title }`, `POST /api/boards/<file>/duplicate`,
 * `POST /api/boards/<file>/delete`, `POST /api/bin/<bin>/restore`, each answering
 * `{ ok: true, file }` or a refusal of the kinds a save has."
 *
 * - rename: `file` is the board file's name afterwards
 * - duplicate: `file` is the copy's file name
 * - delete: `file` is the bin entry's file name (`DeletedRow.bin`, accepted by restore)
 * - restore: `file` is the restored board file's name
 */
export interface ActionOkAnswer {
  ok: true
  file: string
}

/**
 * Plan ("Fixed for the tests" & "Settled before the tests of 3b were written", "The bin"):
 * "A board that lies in this computer's bin answers `{ ok: false, error: 'deleted' }` (HTTP 410);
 * that begins with step 3b."
 * "While the bin holds an entry for a file name and `boards/` holds no file of that name, a save
 * or an image for that name answers HTTP 410 `{ ok: false, error: 'deleted' }` and writes nothing"
 *
 * Expected in `SaveAnswer` and `ImageAnswer` (`src/persistence/vaultApi.ts`) and in
 * `server/handler.ts`'s status map (`deleted: 410`).
 */
export interface DeletedSaveAnswer {
  ok: false
  error: 'deleted'
}

/**
 * Plan ("Settled before the tests of 3b were written", "What the four routes answer", & follow-up):
 * "Refusals are a save's, with a save's status codes: `busy` after the wait of rule 17,
 * `cannot-write`, `newer`, `bad-request` for a name that is not a plain file name, `deleted`
 * (HTTP 410) for a board in this computer's bin, and 409 `conflict` with `outside: true` for a
 * board file or a bin entry that is not there."
 */
export type ActionAnswer = ActionOkAnswer | Exclude<SaveAnswer, { ok: true }> | DeletedSaveAnswer

/**
 * Plan ("A save says which board it is for", point 1):
 * "Every save and every image the tab sends carries its board's id, as `id` beside `base`
 * (in `SaveRequest`, and in `ImageUpload`). A request without `id` is taken by its file name
 * alone, exactly as before this step."
 *
 * Expected optional `id?: string` field on `SaveRequest` and `ImageUpload` in `src/persistence/vaultApi.ts`.
 */
export type SaveRequestWithId = SaveRequest & { id?: string }
export type ImageUploadWithId = ImageUpload & { id?: string }

/**
 * Plan (rule B35 & follow-up):
 * Duplicate's history line carries `{ kind: 'yuriful', why: 'duplicate' }`.
 * Expected widening of `EntryAuthor` in `src/persistence/boardStore.ts` to add `'duplicate'`.
 */
export interface DuplicateEntryAuthor {
  kind: 'yuriful'
  why: 'duplicate'
}

/**
 * Plan (rule B32 & "Settled before the tests of 3b were written"):
 * "The tab goes read-only with 'This board was deleted. Restore it from the board list to keep
 * working on it.'"
 */
export const DELETED_BOARD_MESSAGE = 'This board was deleted. Restore it from the board list to keep working on it.'

/**
 * Plan ("Settled before the tests of 3b were written", "The 30 days (B31)"):
 * "When Yuriful starts and each time the list is asked for, every entry whose `<time>` lies
 * 30 times 24 hours or more before the clock is removed with all its files. One millisecond less
 * and it stays."
 */
export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Plan ("Fixed for the tests" & "Settled before the tests of 3b were written", "The bin"):
 * "A deleted board is `.yuriful/local/<this computer>/bin/<time> <file>`, `<time>` being the
 * server's clock in UTC to the second, as `2026-12-06T22-10-05Z`."
 */
export function formatBinTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}-${pad(d.getUTCMinutes())}-${pad(d.getUTCSeconds())}Z`
}

export function expectedBinFileName(ms: number, boardFile: string): string {
  return `${formatBinTime(ms)} ${boardFile}`
}

// ---- Manual clock & vault lifecycle ------------------------------------------------------------

export interface ManualClock {
  now: () => number
  set: (ms: number) => void
  advance: (deltaMs: number) => void
  current: () => number
}

export function makeManualClock(initialMs: number): ManualClock {
  let currentMs = initialMs
  return {
    now: () => currentMs,
    set: (ms: number) => {
      currentMs = ms
    },
    advance: (deltaMs: number) => {
      currentMs += deltaMs
    },
    current: () => currentMs,
  }
}

/**
 * Starts the vault server passing `ClockVaultOptions` (`device` and `now`).
 * Casts through `ClockVaultOptions` so this testkit compiles against the pre-3b `startVault`
 * signature while passing `now` straight through once step 3b adds it to `startVault` and `Vault.open`.
 */
export function startVaultWithClock(folder?: string, opts?: ClockVaultOptions): Promise<VaultHarness> {
  return (startVault as (folder?: string, opts?: ClockVaultOptions) => Promise<VaultHarness>)(folder, opts)
}

export async function withClockVault(
  prefix: string,
  setup: ((folder: string) => void | Promise<void>) | undefined,
  opts: ClockVaultOptions | undefined,
  run: (harness: VaultHarness) => Promise<void>,
): Promise<void> {
  const folder = createTempVaultDir(prefix)
  let harness: VaultHarness | undefined
  try {
    if (setup) await setup(folder)
    harness = await startVaultWithClock(folder, opts)
    await run(harness)
  } finally {
    try {
      if (harness) await harness.stop()
    } finally {
      removeDirQuietly(folder)
    }
  }
}

export async function withNamedClockVault(
  folderName: string,
  setup: ((folder: string) => void | Promise<void>) | undefined,
  opts: ClockVaultOptions | undefined,
  run: (harness: VaultHarness) => Promise<void>,
): Promise<void> {
  const parent = createTempVaultDir('yuriful-ba-')
  const folder = path.join(parent, folderName)
  let harness: VaultHarness | undefined
  try {
    if (setup) {
      fs.mkdirSync(folder, { recursive: true })
      await setup(folder)
    }
    harness = await startVaultWithClock(folder, opts)
    await run(harness)
  } finally {
    try {
      if (harness) await harness.stop()
    } finally {
      removeDirQuietly(parent)
    }
  }
}

// ---- HTTP clients for the four new routes ------------------------------------------------------

async function postJson<T = Record<string, unknown>>(
  url: string,
  headers: Record<string, string>,
  body?: string,
): Promise<HttpJsonResult<T>> {
  const res = await globalThis.fetch(url, {
    method: 'POST',
    headers,
    ...(body !== undefined && { body }),
  })
  const text = await res.text()
  let json: T | null
  try {
    json = JSON.parse(text) as T
  } catch {
    json = null
  }
  return { status: res.status, headers: res.headers, text, json }
}

/**
 * The id the board list's row for `file` would carry if the list were read now (`ActionRequest`):
 * the board's id when the file can be read as a board of this format, null otherwise (no such file, held,
 * unreadable, or from a newer Yuriful). The three actions below send it unless they are given one.
 */
export function listedId(folder: string, file: string): string | null {
  try {
    const read = readBoardFile(fs.readFileSync(path.join(folder, 'boards', file), 'utf8'))
    return read.ok ? read.meta.id : null
  } catch {
    return null
  }
}

/**
 * Plan ("Fixed for the tests"): `POST /api/boards/<file>/rename` `{ id, title }`. A body given as an
 * object without `id` is sent with the id the list's row would have (`listedId`); a string is sent as it is.
 */
export function renameBoard(
  harness: VaultHarness,
  file: string,
  body: RenameBoardRequest | string,
  headers?: Record<string, string>,
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return postJson(
    `${harness.url}/api/boards/${encodeURIComponent(file)}/rename`,
    headers ?? bearerHeaders(harness, { 'Content-Type': 'application/json' }),
    typeof body === 'string' ? body : JSON.stringify('id' in body ? body : { id: listedId(harness.folder, file), ...body }),
  )
}

/** Plan ("Fixed for the tests"): `POST /api/boards/<file>/duplicate` `{ id }`; `id` as the list's row would have it unless given. */
export function duplicateBoard(
  harness: VaultHarness,
  file: string,
  headers?: Record<string, string>,
  id: string | null = listedId(harness.folder, file),
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return postJson(
    `${harness.url}/api/boards/${encodeURIComponent(file)}/duplicate`,
    headers ?? bearerHeaders(harness, { 'Content-Type': 'application/json' }),
    JSON.stringify({ id }),
  )
}

/** Plan ("Fixed for the tests"): `POST /api/boards/<file>/delete` `{ id }`; `id` as the list's row would have it unless given. */
export function deleteBoard(
  harness: VaultHarness,
  file: string,
  headers?: Record<string, string>,
  id: string | null = listedId(harness.folder, file),
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return postJson(
    `${harness.url}/api/boards/${encodeURIComponent(file)}/delete`,
    headers ?? bearerHeaders(harness, { 'Content-Type': 'application/json' }),
    JSON.stringify({ id }),
  )
}

/** Plan ("Fixed for the tests"): `POST /api/bin/<bin>/restore`. */
export function restoreBoard(
  harness: VaultHarness,
  bin: string,
  headers?: Record<string, string>,
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return postJson(
    `${harness.url}/api/bin/${encodeURIComponent(bin)}/restore`,
    headers ?? bearerHeaders(harness),
  )
}

/**
 * Builds a whole-board save payload carrying `id` beside `base` ("A save says which board it is for", point 1).
 * Defaults `id` to `meta.id`; pass `{ id: undefined }` to omit it explicitly.
 */
export function buildWholeSaveWithId(
  board: BoardState,
  meta: BoardFileMeta,
  base: string | null,
  extra?: Partial<Pick<SaveRequest, 'mine' | 'author' | 'at'>> & { id?: string },
): SaveRequestWithId & { text: string } {
  const { id = meta.id, ...rest } = extra ?? {}
  const req = buildWholeSave(board, meta, base, rest)
  return id === undefined ? req : { ...req, id }
}

/**
 * Builds an ops-only save payload carrying `id` beside `base` ("A save says which board it is for", point 1).
 * Defaults `id` to `meta.id`; pass `{ id: undefined }` to omit it explicitly.
 */
export function buildOpsSaveWithId(
  before: BoardState,
  after: BoardState,
  meta: BoardFileMeta,
  base: string,
  extra?: Partial<Pick<SaveRequest, 'mine' | 'author' | 'at'>> & { id?: string },
): SaveRequestWithId {
  const { id = meta.id, ...rest } = extra ?? {}
  const req = buildOpsSave(before, after, meta, base, rest)
  return id === undefined ? req : { ...req, id }
}

/** Sends a `POST /api/boards/<file>/save` carrying `SaveRequestWithId`. */
export function saveBoardWithId(
  harness: VaultHarness,
  file: string,
  body: SaveRequestWithId | string,
  headers?: Record<string, string>,
): Promise<HttpJsonResult<Record<string, unknown>>> {
  return postJson(
    `${harness.url}/api/boards/${encodeURIComponent(file)}/save`,
    headers ?? bearerHeaders(harness, { 'Content-Type': 'application/json' }),
    typeof body === 'string' ? body : JSON.stringify(body),
  )
}

/** Sends a `PUT /api/assets/<id>?board=<board>` carrying optional `id` beside `base` in its JSON header line. */
export async function putAssetWithId(
  harness: VaultHarness,
  asset: StoredAsset,
  opts: {
    board?: string
    base: string | null
    id?: string
    mine?: string[]
    ids?: string[]
    headers?: Record<string, string>
  },
): Promise<HttpJsonResult<Record<string, unknown>>> {
  const query = opts.board !== undefined ? `?board=${encodeURIComponent(opts.board)}` : ''
  const head: ImageUploadWithId = {
    name: asset.name,
    type: asset.type,
    base: opts.base,
    ...(opts.id !== undefined && { id: opts.id }),
    ...(opts.mine && opts.mine.length > 0 && { mine: opts.mine }),
    ids: opts.ids ?? [asset.id],
  }
  const body = Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`, 'utf8'), Buffer.from(asset.bytes)])
  const res = await globalThis.fetch(`${harness.url}/api/assets/${encodeURIComponent(asset.id)}${query}`, {
    method: 'PUT',
    headers: opts.headers ?? bearerHeaders(harness, { 'Content-Type': 'application/octet-stream' }),
    body: new Uint8Array(body),
  })
  const text = await res.text()
  let json: Record<string, unknown> | null
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = null
  }
  return { status: res.status, headers: res.headers, text, json }
}

// ---- Disk & recording-aware inspection helpers -------------------------------------------------

/** Filters out the two other boards of the recording so list assertions pass in both shapes. */
export function ownBoardRows(rows: readonly BoardRow[]): BoardRow[] {
  return rows.filter((r) => !isOtherBoardFile(r.file))
}

export function localDirPath(folder: string, device: string): string {
  return path.join(folder, '.yuriful', 'local', device)
}

export function binDirPath(folder: string, device: string): string {
  return path.join(localDirPath(folder, device), 'bin')
}

export function listBinEntries(folder: string, device: string): string[] {
  return listDirEntries(binDirPath(folder, device))
}

export function listHistoryFiles(folder: string, device: string): string[] {
  return listDirEntries(path.join(localDirPath(folder, device), 'history')).filter((n) => n.endsWith('.jsonl'))
}

export function listLocalCopyFiles(folder: string, device: string): string[] {
  return listDirEntries(path.join(localDirPath(folder, device), 'boards')).filter((n) => n.endsWith('.board.jsonl'))
}

export function readHistoryIndex(folder: string, device: string): Record<string, { id: string; file: string }> {
  const indexPath = path.join(localDirPath(folder, device), 'histories.json')
  if (!fs.existsSync(indexPath)) return {}
  const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as {
    format?: unknown
    histories?: Record<string, { id: string; file: string }>
  }
  return parsed.histories ?? {}
}

export function snapshotAssetsDir(folder: string): Map<string, Buffer> {
  return new Map(walkFiles(path.join(folder, 'assets')))
}

export function expectAssetsUnchanged(
  folder: string,
  before: ReadonlyMap<string, Buffer>,
  ctx = 'assets/',
): void {
  const after = snapshotAssetsDir(folder)
  expect(after.size, `${ctx}: asset file count unchanged`).toBe(before.size)
  for (const [rel, bytes] of before) {
    const now = after.get(rel)
    expect(now, `${ctx}: expected asset "${rel}" to remain`).toBeDefined()
    expect(now!.equals(bytes), `${ctx}: expected asset "${rel}" to be byte-for-byte unchanged`).toBe(true)
  }
}

export function expectChangedCloseTo(actual: unknown, expectedMs: number, ctx: string, toleranceMs = 2000): void {
  expect(typeof actual, `${ctx}: changed is numeric epoch ms`).toBe('number')
  expect(Number.isFinite(actual), `${ctx}: changed is finite`).toBe(true)
  expect(Math.abs((actual as number) - expectedMs), `${ctx}: changed matches expected time`).toBeLessThanOrEqual(toleranceMs)
}

// ---- Cross-platform filesystem fault stand-ins for step 3b -------------------------------------

const pathText = (p: fs.PathLike): string =>
  typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : p.toString()

function makeFsErrno(code: string, syscall: string, targetPath: string, dest?: string): NodeJS.ErrnoException {
  const detail = dest === undefined ? `'${targetPath}'` : `'${targetPath}' -> '${dest}'`
  return Object.assign(new Error(`${code}: ${syscall} refused, ${syscall} ${detail}`), {
    code,
    syscall,
    path: targetPath,
    ...(dest !== undefined && { dest }),
  })
}

/**
 * Stand-in for rule B21: refuses renaming or hard-linking AWAY FROM `sourcePath` (so step 1 of a
 * save — `renameSync(temp, sourcePath)` — succeeds, while step 2 — renaming `sourcePath` to the
 * new file name — fails with `code`). Works cross-platform. Always release in a `finally`.
 */
export function fakeRefuseRenameFrom(sourcePath: string, code = 'EBUSY'): () => Promise<void> {
  const target = path.resolve(sourcePath)
  const realRenameSync = fs.renameSync
  const realLinkSync = fs.linkSync
  let active = true

  fs.renameSync = function renameSyncRefusingSource(oldPath: fs.PathLike, newPath: fs.PathLike): void {
    if (active && path.resolve(pathText(oldPath)) === target) {
      throw makeFsErrno(code, 'rename', pathText(oldPath), pathText(newPath))
    }
    return realRenameSync(oldPath, newPath)
  }

  fs.linkSync = function linkSyncRefusingSource(existingPath: fs.PathLike, newPath: fs.PathLike): void {
    if (active && path.resolve(pathText(existingPath)) === target) {
      throw makeFsErrno(code, 'link', pathText(existingPath), pathText(newPath))
    }
    return realLinkSync(existingPath, newPath)
  }

  return async () => {
    if (!active) return
    active = false
    fs.renameSync = realRenameSync
    fs.linkSync = realLinkSync
  }
}

/**
 * Stand-in for another program holding `filePath` open on Windows (`holdFile` / `openSync('r')`):
 * refuses `renameSync` where either source or destination is `filePath`, as well as `unlinkSync`
 * and `rmSync` on `filePath`, with `code` (default `EBUSY`), while reads keep working. Covers
 * delete, rename, and restore regardless of whether the server moves with `renameSync` or copy+unlink.
 * Always release in a `finally`.
 */
export function fakeHoldFileForMove(filePath: string, code = 'EBUSY'): () => Promise<void> {
  const target = path.resolve(filePath)
  const realRenameSync = fs.renameSync
  const realUnlinkSync = fs.unlinkSync
  const realRmSync = fs.rmSync
  let active = true

  fs.renameSync = function renameSyncHeldMove(oldPath: fs.PathLike, newPath: fs.PathLike): void {
    if (active && (path.resolve(pathText(oldPath)) === target || path.resolve(pathText(newPath)) === target)) {
      throw makeFsErrno(code, 'rename', pathText(oldPath), pathText(newPath))
    }
    return realRenameSync(oldPath, newPath)
  }

  fs.unlinkSync = function unlinkSyncHeldMove(p: fs.PathLike): void {
    if (active && path.resolve(pathText(p)) === target) {
      throw makeFsErrno(code, 'unlink', pathText(p))
    }
    return realUnlinkSync(p)
  }

  fs.rmSync = function rmSyncHeldMove(p: fs.PathLike, options?: fs.RmOptions): void {
    if (active && path.resolve(pathText(p)) === target) {
      throw makeFsErrno(code, 'rm', pathText(p))
    }
    return realRmSync(p, options)
  }

  return async () => {
    if (!active) return
    active = false
    fs.renameSync = realRenameSync
    fs.unlinkSync = realUnlinkSync
    fs.rmSync = realRmSync
  }
}

/**
 * Extends `fakeRefusingWrites(dir, code)` so `renameSync` into `dir` also throws `code`. Needed
 * for actions like `delete` (moving into an existing `bin/`) and `restore` (moving into `boards/`),
 * which may use `renameSync` instead of `openSync`/`linkSync`. Use non-held codes like `ENOSPC` or
 * `EROFS` when testing rule W1 (`cannot-write`) on a move, since `server/files.ts` treats `EACCES`
 * and `EPERM` on `renameSync` as a held file (rule W3). Always release in a `finally`.
 */
export function fakeRefuseDirMutations(dir: string, code: string): () => Promise<void> {
  const targetDir = path.resolve(dir)
  const releaseWrites = fakeRefusingWrites(dir, code)
  const realRenameSync = fs.renameSync
  let active = true

  fs.renameSync = function renameSyncRefusingDir(oldPath: fs.PathLike, newPath: fs.PathLike): void {
    if (active && path.dirname(path.resolve(pathText(newPath))) === targetDir) {
      throw makeFsErrno(code, 'rename', pathText(oldPath), pathText(newPath))
    }
    return realRenameSync(oldPath, newPath)
  }

  return async () => {
    if (!active) return
    active = false
    fs.renameSync = realRenameSync
    await releaseWrites()
  }
}
