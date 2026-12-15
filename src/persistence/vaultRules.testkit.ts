/// <reference types="node" />
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEmptyDoc } from '../model/doc.ts'
import { diffBoards } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import type { BoardDoc, StoredAsset } from '../model/types.ts'
import { findImageFile } from '../model/vaultNames.ts'
import type { AssetBytes, OpEntry, RevisionToken } from './boardStore.ts'
import { NEW_BOARD } from './vaultApi.ts'
import type { BoardRow } from './vaultApi.ts'
import { isOtherBoardFile, ownBoardFile } from './testing/otherBoards.ts'
import { startVault } from './testing/vaultHarness.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'

/**
 * A vault's two answers as the tab starts, for a fake `fetch`: `GET /api/vault` answers `info`, and
 * `GET /api/boards` answers `rows` (whether the folder has a board is told by the list, B40).
 */
export function vaultStartFetch(info: Record<string, unknown>, rows: readonly BoardRow[] = []): typeof globalThis.fetch {
  return async (input) => {
    const body = String(input).split('?')[0]!.endsWith('/api/boards') ? { boards: rows, deleted: [] } : info
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
}

/** One row of the list for a board in each state the list can give (B8; `id` and `title` null when not `ok`). */
export const LISTED_BOARDS: ReadonlyArray<[string, BoardRow]> = [
  ['readable', { file: 'Notes.board.jsonl', id: 'b', title: 'Notes', changed: 1, state: 'ok', pending: 0 }],
  ['from a newer build', { file: 'Notes.board.jsonl', id: null, title: null, changed: 1, state: 'newer', pending: 0 }],
  ['unreadable', { file: 'Notes.board.jsonl', id: null, title: null, changed: 1, state: 'unreadable', pending: 0 }],
  ['held by another program', { file: 'Notes.board.jsonl', id: null, title: null, changed: 1, state: 'busy', pending: 0 }],
]

export async function withVault(
  prefix: string,
  opts: { device?: string; busyWaitMs?: number } | undefined,
  run: (harness: VaultHarness) => Promise<void>,
): Promise<void> {
  const folder = createTempVaultDir(prefix)
  let harness: VaultHarness | undefined
  try {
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

export function createTempVaultDir(prefix = 'yuriful-vault-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export function removeDirQuietly(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* best-effort temp cleanup */
  }
}

/** Recursively reads every file under `root`, returning POSIX relative paths sorted in code-unit order. */
export function walkFiles(root: string): Array<[string, Buffer]> {
  if (!fs.existsSync(root)) return []
  const out: Array<[string, Buffer]> = []
  const visit = (dir: string, rel: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(full, childRel)
      else if (entry.isFile()) out.push([childRel, fs.readFileSync(full)])
    }
  }
  visit(root, '')
  return out
}

export function snapshotTree(root: string): string {
  return JSON.stringify(walkFiles(root).map(([rel, buf]) => [rel, buf.toString('base64')]))
}

/**
 * Covers every file under `boards/`, `assets/`, and `.yuriful/local/` history `.jsonl` files (names and exact bytes).
 * When `allowNewAssets` is provided (e.g. a busy save that may leave its newly written image file behind per rules 13 & 15),
 * files in `assets/` matching one of those asset ids are excluded from the fingerprint.
 */
export function fingerprintVault(folder: string, allowNewAssets?: ReadonlySet<string>, { readingFiles = true }: { readingFiles?: boolean } = {}): string {
  // `readingFiles: false` leaves out the reading files beside the boards (`boards/<name>.md`, Slice 4 step 4c), for a load,
  // which puts its board's reading file right whenever it is not what the board gives.
  const boards = walkFiles(path.join(folder, 'boards'))
    .filter(([rel]) => readingFiles || rel.includes('/') || !rel.endsWith('.md'))
    .map(([rel, buf]) => [rel, buf.toString('base64')])
  const assets = walkFiles(path.join(folder, 'assets'))
    .filter(([rel]) => {
      if (!allowNewAssets || allowNewAssets.size === 0 || rel.includes('/')) return true
      for (const id of allowNewAssets) {
        if (findImageFile(id, [rel]) === rel) return false
      }
      return true
    })
    .map(([rel, buf]) => [rel, buf.toString('base64')])
  const history = walkFiles(path.join(folder, '.yuriful', 'local'))
    .filter(([rel]) => rel.endsWith('.jsonl'))
    .map(([rel, buf]) => [rel, buf.toString('base64')])
  return JSON.stringify({ boards, assets, history })
}

export function listDirEntries(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/** Everything in boards/, temporary files included, in name order, but the two other boards of the recording (Slice 3, step 3a) and their reading files (Slice 4, step 4c). */
export function listBoardsDirEntries(folder: string): string[] {
  return listDirEntries(path.join(folder, 'boards')).filter((name) => !isOtherBoardFile(name) && !isOtherBoardFile(name.replace(/\.md$/, '.board.jsonl')))
}

/** The test's board files in boards/, in name order: every one but the two other boards of the recording (Slice 3, step 3a), which the end of each test checks. */
export function listBoardFiles(folder: string): string[] {
  return listDirEntries(path.join(folder, 'boards')).filter((name) => name.endsWith('.board.jsonl') && !isOtherBoardFile(name))
}

/** The test's own board file: the first board file in name order that is not one of the two other boards of the recording (Slice 3, step 3a). */
export function firstBoardFilePath(folder: string): string | null {
  const first = ownBoardFile(folder)
  return first ? path.join(folder, 'boards', first) : null
}

/** Step 3a: the route a test's own raw save goes to: its own board file, or `new` while the folder holds none of its own. */
export const ownSavePath = (folder: string): string => `/api/boards/${encodeURIComponent(ownBoardFile(folder) ?? NEW_BOARD)}/save`

/** Step 3a: the `?board=` a test's own raw image upload names (see `ownSavePath`). */
export const ownBoardQuery = (folder: string): string => `?board=${encodeURIComponent(ownBoardFile(folder) ?? NEW_BOARD)}`

/** Opens `filePath` from a separate handle so Windows refuses renaming over it, while reads still work. */
export function holdFile(filePath: string): () => Promise<void> {
  const fd = fs.openSync(filePath, 'r')
  let closed = false
  return async () => {
    if (closed) return
    closed = true
    fs.closeSync(fd)
  }
}

/** Resolved paths the fake hold refuses as a rename target, with how many fake holds are on each. */
const fakeHeldTargets = new Map<string, number>()
/** `fs.renameSync` as it was before the first fake hold went on; put back when the last one comes off. */
let renameSyncBeforeFakeHold: typeof fs.renameSync | null = null

const pathText = (p: fs.PathLike): string => (typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : p.toString())

/**
 * NOT a second program: a stand-in for one, so the busy path runs on every system. Until released,
 * `fs.renameSync` (on the default `node:fs` export, which the in-process vault server calls) throws
 * the error Windows gives for a held file (code `EBUSY`) whenever its target is `filePath`; every
 * other call goes to the real `fs.renameSync` untouched, and reads of the file keep working. The
 * last release puts the real `fs.renameSync` back. Release in a `finally` so a failing test does too.
 * Use `holdFile` for the real thing, which only Windows refuses.
 */
export function fakeHoldByRefusingRename(filePath: string): () => Promise<void> {
  const target = path.resolve(filePath)
  if (fakeHeldTargets.size === 0) {
    const real = fs.renameSync
    renameSyncBeforeFakeHold = real
    fs.renameSync = function renameSyncRefusingFakeHeldFile(oldPath: fs.PathLike, newPath: fs.PathLike): void {
      if (fakeHeldTargets.has(path.resolve(pathText(newPath)))) {
        const from = pathText(oldPath)
        const to = pathText(newPath)
        throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}' -> '${to}'`), {
          errno: -4082, // libuv's EBUSY on Windows
          code: 'EBUSY',
          syscall: 'rename',
          path: from,
          dest: to,
        })
      }
      return real(oldPath, newPath)
    }
  }
  fakeHeldTargets.set(target, (fakeHeldTargets.get(target) ?? 0) + 1)
  let released = false
  return async () => {
    if (released) return
    released = true
    const left = (fakeHeldTargets.get(target) ?? 1) - 1
    if (left > 0) fakeHeldTargets.set(target, left)
    else fakeHeldTargets.delete(target)
    if (fakeHeldTargets.size === 0 && renameSyncBeforeFakeHold) {
      fs.renameSync = renameSyncBeforeFakeHold
      renameSyncBeforeFakeHold = null
    }
  }
}

interface FakeWriteRefusal {
  dir: string
  code: string
}

/** Active write refusals in installation order; overlapping calls stay active until every handle is released. */
const fakeWriteRefusals: FakeWriteRefusal[] = []

interface PatchedWriteFns {
  openSync: typeof fs.openSync
  writeFileSync: typeof fs.writeFileSync
  appendFileSync: typeof fs.appendFileSync
  mkdirSync: typeof fs.mkdirSync
  linkSync: typeof fs.linkSync
}

/** Original `fs` write functions saved before the first fake refusal goes on; put back when the last one comes off. */
let writeFnsBeforeFakeRefusal: PatchedWriteFns | null = null

const WRITE_OPEN_FLAGS =
  fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND

function isWriteOpenFlags(flags: fs.OpenMode | undefined): boolean {
  if (flags === undefined) return false
  if (typeof flags === 'number') return (flags & WRITE_OPEN_FLAGS) !== 0
  return flags.includes('w') || flags.includes('a') || flags.includes('+')
}

function makeFakeFsError(code: string, syscall: string, targetPath: string, dest?: string): NodeJS.ErrnoException {
  const detail = dest === undefined ? `'${targetPath}'` : `'${targetPath}' -> '${dest}'`
  const err = new Error(`${code}: ${syscall} refused, ${syscall} ${detail}`) as NodeJS.ErrnoException & { dest?: string }
  err.code = code
  err.syscall = syscall
  err.path = targetPath
  if (dest !== undefined) err.dest = dest
  return err
}

function refusedCodeForDirectFile(filePath: fs.PathLike): string | null {
  const parent = path.dirname(path.resolve(pathText(filePath)))
  for (let i = fakeWriteRefusals.length - 1; i >= 0; i--) {
    if (fakeWriteRefusals[i]!.dir === parent) return fakeWriteRefusals[i]!.code
  }
  return null
}

function refusedCodeForCreatedDir(dirPath: string): string | null {
  const parent = path.dirname(dirPath)
  for (let i = fakeWriteRefusals.length - 1; i >= 0; i--) {
    const refused = fakeWriteRefusals[i]!.dir
    if (refused === dirPath || refused === parent) return fakeWriteRefusals[i]!.code
  }
  return null
}

/**
 * Stand-in for a folder that refuses writes (Slice 2g, "Fixed for the tests"), beside
 * `fakeHoldByRefusingRename`. Until released, creating or writing a file directly inside `dir`
 * (including a temporary file) and creating `dir` (or a subdirectory directly inside it) throw an
 * error with `code` as Node reports it; reading and everything outside `dir` work as usual.
 * Counted so overlapping uses stay active until every handle is released; the last release puts
 * every patched `fs` function back. Release in a `finally` so a failing test does too.
 */
export function fakeRefusingWrites(dir: string, code: string): () => Promise<void> {
  const target = path.resolve(dir)
  if (fakeWriteRefusals.length === 0) {
    const real: PatchedWriteFns = {
      openSync: fs.openSync,
      writeFileSync: fs.writeFileSync,
      appendFileSync: fs.appendFileSync,
      mkdirSync: fs.mkdirSync,
      linkSync: fs.linkSync,
    }
    writeFnsBeforeFakeRefusal = real

    fs.openSync = function openSyncRefusingWrites(
      filePath: fs.PathLike,
      flags?: fs.OpenMode,
      mode?: fs.Mode | null,
    ): number {
      if (isWriteOpenFlags(flags)) {
        const refused = refusedCodeForDirectFile(filePath)
        if (refused !== null) throw makeFakeFsError(refused, 'open', pathText(filePath))
      }
      return real.openSync(filePath, flags ?? 'r', mode)
    }

    fs.writeFileSync = function writeFileSyncRefusingWrites(
      file: fs.PathOrFileDescriptor,
      data: string | NodeJS.ArrayBufferView,
      options?: fs.WriteFileOptions,
    ): void {
      if (typeof file !== 'number') {
        const refused = refusedCodeForDirectFile(file)
        if (refused !== null) throw makeFakeFsError(refused, 'open', pathText(file))
      }
      return real.writeFileSync(file, data, options)
    }

    fs.appendFileSync = function appendFileSyncRefusingWrites(
      file: fs.PathOrFileDescriptor,
      data: string | Uint8Array,
      options?: fs.WriteFileOptions,
    ): void {
      if (typeof file !== 'number') {
        const refused = refusedCodeForDirectFile(file)
        if (refused !== null) throw makeFakeFsError(refused, 'open', pathText(file))
      }
      return real.appendFileSync(file, data, options)
    }

    fs.mkdirSync = (function mkdirSyncRefusingWrites(
      dirPath: fs.PathLike,
      options?: fs.Mode | fs.MakeDirectoryOptions | null,
    ): string | undefined {
      const resolved = path.resolve(pathText(dirPath))
      const recursive = typeof options === 'object' && options !== null && options.recursive === true
      if (!fs.existsSync(resolved)) {
        if (recursive) {
          let cur = resolved
          while (!fs.existsSync(cur)) {
            const refused = refusedCodeForCreatedDir(cur)
            if (refused !== null) throw makeFakeFsError(refused, 'mkdir', pathText(dirPath))
            const parent = path.dirname(cur)
            if (parent === cur) break
            cur = parent
          }
        } else {
          const refused = refusedCodeForCreatedDir(resolved)
          if (refused !== null) throw makeFakeFsError(refused, 'mkdir', pathText(dirPath))
        }
      }
      return real.mkdirSync(dirPath, options)
    }) as typeof fs.mkdirSync

    fs.linkSync = function linkSyncRefusingWrites(existingPath: fs.PathLike, newPath: fs.PathLike): void {
      const refused = refusedCodeForDirectFile(newPath)
      if (refused !== null) throw makeFakeFsError(refused, 'link', pathText(existingPath), pathText(newPath))
      return real.linkSync(existingPath, newPath)
    }
  }

  const entry: FakeWriteRefusal = { dir: target, code }
  fakeWriteRefusals.push(entry)
  let released = false
  return async () => {
    if (released) return
    released = true
    const idx = fakeWriteRefusals.indexOf(entry)
    if (idx >= 0) fakeWriteRefusals.splice(idx, 1)
    if (fakeWriteRefusals.length === 0 && writeFnsBeforeFakeRefusal) {
      fs.openSync = writeFnsBeforeFakeRefusal.openSync
      fs.writeFileSync = writeFnsBeforeFakeRefusal.writeFileSync
      fs.appendFileSync = writeFnsBeforeFakeRefusal.appendFileSync
      fs.mkdirSync = writeFnsBeforeFakeRefusal.mkdirSync
      fs.linkSync = writeFnsBeforeFakeRefusal.linkSync
      writeFnsBeforeFakeRefusal = null
    }
  }
}

export function localSubdirs(folder: string): string[] {
  const localDir = path.join(folder, '.yuriful', 'local')
  if (!fs.existsSync(localDir)) return []
  return fs
    .readdirSync(localDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export function historyLineCountsUnderLocal(folder: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const [rel, buf] of walkFiles(path.join(folder, '.yuriful', 'local'))) {
    if (!rel.endsWith('.jsonl') || rel.endsWith('.board.jsonl')) continue
    const lines = buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim().length > 0)
    counts.set(rel, lines.length)
  }
  return counts
}

export const makeBytes = (seed: number, length = 32): ArrayBuffer => {
  const buf = new Uint8Array(length)
  const header = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  for (let i = 0; i < length; i++) {
    buf[i] = i < header.length ? header[i]! : (seed * 37 + i * 13 + (i >>> 8) * 7 + (i >>> 16) * 19) & 0xff
  }
  return buf.buffer
}

export const makeAsset = (id: string, name: string, type: string, seed: number, length = 32): StoredAsset => ({
  id,
  name,
  type,
  bytes: makeBytes(seed, length),
})

export function assetForId(id: string): StoredAsset {
  let seed = 1
  for (let i = 0; i < id.length; i++) seed = (seed * 31 + id.charCodeAt(i)) >>> 0
  return makeAsset(id, `${id}.png`, 'image/png', seed, 32)
}

export const having =
  (...assets: StoredAsset[]): AssetBytes =>
  (id) =>
    assets.find((a) => a.id === id)

export const none: AssetBytes = () => undefined

export const plainDoc = (title = 'Plain board', assetIds: readonly string[] = []): BoardDoc => ({
  ...createEmptyDoc(),
  title,
  objects: [
    ...assetIds.map((assetId, i) => ({
      type: 'image' as const,
      id: `img-${i + 1}`,
      left: 10 + i * 120,
      top: 20,
      angle: 0,
      assetId,
      scaleX: 1,
      scaleY: 1,
    })),
    { type: 'text', id: 'txt-plain', left: 30, top: 220, angle: 0, text: 'Plain note', fontSize: 20, width: 240 },
  ],
})

export const makeEntry = (before: BoardState, after: BoardState, base: RevisionToken, device: string, at = 1_700_000_000_000): OpEntry => ({
  ops: diffBoards(before, after),
  author: { kind: 'person', device },
  at,
  base,
})

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Waits for a save cut short by `stopAfter(...)`: it must reject or stay pending (never resolve with a token).
 * Prevents unhandled rejections when a pending promise rejects after the race settles.
 */
export async function expectSaveDidNotResolve(savePromise: Promise<RevisionToken>, waitMs = 400): Promise<'rejected' | 'pending'> {
  const settled = savePromise.then(
    (token) => ({ kind: 'resolved' as const, token }),
    () => ({ kind: 'rejected' as const }),
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const outcome = await Promise.race([
      settled,
      new Promise<{ kind: 'pending' }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'pending' }), waitMs)
      }),
    ])
    if (outcome.kind === 'resolved') {
      throw new Error(`Expected save cut short not to resolve, but it resolved with ${JSON.stringify(outcome.token)}`)
    }
    return outcome.kind
  } finally {
    clearTimeout(timer)
  }
}
