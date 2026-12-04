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
import { startVault } from './testing/vaultHarness.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'

export async function withVault(
  prefix: string,
  opts: { device?: string } | undefined,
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
export function fingerprintVault(folder: string, allowNewAssets?: ReadonlySet<string>): string {
  const boards = walkFiles(path.join(folder, 'boards')).map(([rel, buf]) => [rel, buf.toString('base64')])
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

export function listBoardFiles(folder: string): string[] {
  return listDirEntries(path.join(folder, 'boards')).filter((name) => name.endsWith('.board.jsonl'))
}

export function firstBoardFilePath(folder: string): string | null {
  const first = listBoardFiles(folder)[0]
  return first ? path.join(folder, 'boards', first) : null
}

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
  const outcome = await Promise.race([settled, delay(waitMs).then(() => ({ kind: 'pending' as const }))])
  if (outcome.kind === 'resolved') {
    throw new Error(`Expected save cut short not to resolve, but it resolved with ${JSON.stringify(outcome.token)}`)
  }
  return outcome.kind
}
