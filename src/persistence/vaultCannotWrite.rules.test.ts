// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 2g ("After the Mac check: a folder Yuriful cannot write to",
 * docs/agent-canvas-slice-2-plan.md, rules W1 to W8, "Words on screen" and "Fixed for the tests").
 *
 * Tests the stand-in `fakeRefusingWrites`, `cannotWriteMessage`, the real vault HTTP server and
 * `HttpBoardStore`, `Autosaver`, `copyFailureReason`, `firstCopy`, `offerCopy`, and the `vault`
 * command (`server/command.ts`).
 */
import { IDBFactory } from 'fake-indexeddb'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main as runVaultCommand } from '../../server/command.ts'
import { createVaultHandler, vaultKey } from '../../server/handler.ts'
import { Vault } from '../../server/vault.ts'
import { writeBoardFile } from '../model/boardFile.ts'
import { createEmptyDoc } from '../model/doc.ts'
import { diffBoards } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import { compactOps } from '../model/opsCompact.ts'
import { clone, makeCompactText } from '../model/opsRules.testkit.ts'
import type { BoardDoc, SaveState, StoredAsset } from '../model/types.ts'
import { describeSave } from '../ui/Header.tsx'
import { Autosaver } from './autosave.ts'
import {
  ABSENT,
  BoardConflictError,
  IndexedDbBoardStore,
  StorageBusyError,
  VaultElsewhereError,
  tokensMatch,
} from './boardStore.ts'
import type { RevisionToken } from './boardStore.ts'
import {
  COPIED_MARK_KEY,
  copiedNotice,
  copyFailedMessage,
  copyFailureReason,
  copyOfferFailedMessage,
  firstCopy,
  offerCopy,
  readCopiedMark,
} from './firstCopy.ts'
import type { CopiedMark } from './firstCopy.ts'
import { cannotWriteMessage, HttpBoardStore, VaultUnreachableError } from './httpBoardStore.ts'
import { textRevision } from './sha256.ts'
import { ownBoardChoice, startVault } from './testing/vaultHarness.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import type { SaveRequest } from './vaultApi.ts'
import { createViewStore } from './viewStore.ts'
import {
  createTempVaultDir,
  fakeHoldByRefusingRename,
  fakeRefusingWrites,
  fingerprintVault,
  firstBoardFilePath,
  ownBoardQuery,
  ownSavePath,
  having,
  listBoardFiles,
  listDirEntries,
  makeAsset,
  makeEntry,
  none,
  plainDoc,
  removeDirQuietly,
  snapshotTree,
} from './vaultRules.testkit.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

type CannotWriteReason = 'permission' | 'full' | 'other'

const W2_CODES: ReadonlyArray<{ code: string; reason: CannotWriteReason }> = [
  { code: 'EACCES', reason: 'permission' },
  { code: 'EPERM', reason: 'permission' },
  { code: 'EROFS', reason: 'permission' },
  { code: 'ENOSPC', reason: 'full' },
  { code: 'EDQUOT', reason: 'full' },
  { code: 'EIO', reason: 'other' },
]

const HELD_CODES = ['EBUSY', 'EPERM', 'EACCES'] as const

// ---- helpers --------------------------------------------------------------------------------

async function withNamedVault(
  folderName: string,
  run: (harness: VaultHarness) => Promise<void>,
  opts?: { device?: string; busyWaitMs?: number },
): Promise<void> {
  const parent = createTempVaultDir('yuriful-2g-')
  const folder = path.join(parent, folderName)
  let harness: VaultHarness | undefined
  try {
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

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const m = new Map<string, string>(Object.entries(initial))
  return {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  }
}

const memoryViews = () => {
  const storage = memoryStorage()
  return createViewStore(() => storage)
}

const stateOf = (doc: BoardDoc): BoardState => ({
  title: doc.title,
  frames: doc.frames,
  objects: doc.objects,
  ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
  ...(doc.appearance && { appearance: doc.appearance }),
})

const revOf = (token: RevisionToken): string => {
  if (token.kind !== 'rev') throw new Error(`Expected rev token, got ${token.kind}`)
  return token.rev
}

function expectedSaveSentence(reason: CannotWriteReason, place: string, code: string, folder: string): string {
  switch (reason) {
    case 'permission':
      return `Yuriful isn’t allowed to write to ${place}. Check the folder’s permissions, then Retry.`
    case 'full':
      return `The disk holding ${folder} is full. Free some space, then Retry.`
    case 'other':
      return `Yuriful couldn’t write to ${place} (${code}).`
  }
}

function expectedCopyReason(reason: CannotWriteReason, place: string, code: string, folder: string): string {
  switch (reason) {
    case 'permission':
      return `Yuriful isn’t allowed to write to ${place}`
    case 'full':
      return `the disk holding ${folder} is full`
    case 'other':
      return `Yuriful couldn’t write to ${place} (${code})`
  }
}

function listTempFiles(dir: string): string[] {
  return listDirEntries(dir).filter((name) => name.startsWith('.yuriful-tmp-'))
}

async function postSaveRaw(
  harness: VaultHarness,
  body: SaveRequest,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await globalThis.fetch(`${harness.url}${ownSavePath(harness.folder)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${harness.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

async function putImageRaw(
  harness: VaultHarness,
  asset: StoredAsset,
  base: string | null,
  ids: string[] = [asset.id],
): Promise<{ status: number; json: Record<string, unknown> }> {
  const head = Buffer.from(`${JSON.stringify({ name: asset.name, type: asset.type, base, ids })}\n`, 'utf8')
  const body = Buffer.concat([head, Buffer.from(asset.bytes)])
  const res = await globalThis.fetch(`${harness.url}/api/assets/${encodeURIComponent(asset.id)}${ownBoardQuery(harness.folder)}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${harness.token}`, 'Content-Type': 'application/octet-stream' },
    body,
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

function buildWholeSaveRequest(board: BoardState, base: string | null, device: string, id = 'board-2g'): SaveRequest {
  const text = writeBoardFile(board, { id, savedBy: device })
  if (text === null) throw new Error('Expected board to serialize')
  return { base, rev: textRevision(text), text }
}

function buildOpsSaveRequest(
  before: BoardState,
  after: BoardState,
  base: string,
  device: string,
  id: string,
): SaveRequest {
  const text = writeBoardFile(after, { id, savedBy: device })
  if (text === null) throw new Error('Expected board to serialize')
  return { base, rev: textRevision(text), ops: compactOps(diffBoards(before, after)) }
}

interface ObservedFetch {
  method: string
  url: string
  body: SaveRequest | null
}

function watchFetch(): ObservedFetch[] {
  const seen: ObservedFetch[] = []
  const real = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as SaveRequest) : null
    seen.push({ method: init?.method ?? 'GET', url: String(input), body })
    return real(input, init)
  })
  return seen
}

async function getFreePort(): Promise<number> {
  const srv = net.createServer()
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (srv.address() as AddressInfo).port
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

function canConnectTcp(host: string, port: number, timeoutMs = 250): Promise<boolean> {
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

async function rawDb(factory: IDBFactory): Promise<string> {
  const names = (await factory.databases()).map((d) => `${d.name}@${d.version}`)
  if (!names.some((n) => n.startsWith('yuriful@'))) return JSON.stringify({ names })
  return new Promise((resolve, reject) => {
    const open = factory.open('yuriful')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const stores = [...db.objectStoreNames]
      const tx = db.transaction(stores, 'readonly')
      const all = stores.map((s) => tx.objectStore(s).getAll())
      tx.oncomplete = () => {
        const rows = all.map((r) =>
          (r.result as Array<Record<string, unknown>>).map((row) => ({
            ...row,
            ...(row.bytes instanceof ArrayBuffer && { bytes: [...new Uint8Array(row.bytes)] }),
          })),
        )
        const version = db.version
        db.close()
        resolve(JSON.stringify({ names, version, stores, rows }))
      }
      tx.onerror = () => reject(tx.error)
    }
  })
}

function refuseRenameWithCode(filePath: string, code: string): () => void {
  const target = path.resolve(filePath)
  const real = fs.renameSync
  fs.renameSync = function renameSyncRefusingHeld(oldPath: fs.PathLike, newPath: fs.PathLike): void {
    const to = typeof newPath === 'string' ? newPath : newPath instanceof URL ? fileURLToPath(newPath) : newPath.toString()
    if (path.resolve(to) === target) {
      const from = typeof oldPath === 'string' ? oldPath : oldPath instanceof URL ? fileURLToPath(oldPath) : oldPath.toString()
      throw Object.assign(new Error(`${code}: resource busy or locked, rename '${from}' -> '${to}'`), {
        code,
        syscall: 'rename',
        path: from,
        dest: to,
      })
    }
    return real(oldPath, newPath)
  }
  return () => {
    fs.renameSync = real
  }
}

// ---- 1. fakeRefusingWrites stand-in ---------------------------------------------------------

describe('fakeRefusingWrites: the stand-in for a folder that refuses writes', () => {
  const inTempDir = (run: (root: string) => Promise<void>) => async () => {
    const root = createTempVaultDir('yuriful-fake-nowrite-')
    try {
      await run(root)
    } finally {
      removeDirQuietly(root)
    }
  }

  it(
    'refuses creating or writing files (including temporary files) directly inside dir with the given code, while leaving reading, rename, subdirectories and other folders alone',
    inTempDir(async (root) => {
      const locked = path.join(root, 'boards')
      const sub = path.join(locked, 'nested')
      const sibling = path.join(root, 'assets')
      fs.mkdirSync(sub, { recursive: true })
      fs.mkdirSync(sibling, { recursive: true })
      const existing = path.join(locked, 'Existing.board.jsonl')
      fs.writeFileSync(existing, 'old board bytes\n', 'utf8')
      const srcOutside = path.join(sibling, 'src.txt')
      fs.writeFileSync(srcOutside, 'source', 'utf8')
      const renameFrom = path.join(sibling, 'from.txt')
      const renameTo = path.join(sibling, 'to.txt')
      fs.writeFileSync(renameFrom, 'moved', 'utf8')

      const release = fakeRefusingWrites(locked, 'EACCES')
      try {
        const tempFile = path.join(locked, '.yuriful-tmp-naky-0123456789ab.tmp')
        expect(() => fs.openSync(tempFile, 'w')).toThrow(expect.objectContaining({ code: 'EACCES' }))
        expect(() => fs.openSync(existing, 'a')).toThrow(expect.objectContaining({ code: 'EACCES' }))
        expect(() => fs.openSync(existing, 'r+')).toThrow(expect.objectContaining({ code: 'EACCES' }))
        expect(() => fs.openSync(tempFile, fs.constants.O_WRONLY | fs.constants.O_CREAT)).toThrow(
          expect.objectContaining({ code: 'EACCES' }),
        )
        expect(() => fs.writeFileSync(path.join(locked, 'new.txt'), 'nope')).toThrow(
          expect.objectContaining({ code: 'EACCES' }),
        )
        expect(() => fs.appendFileSync(existing, 'more')).toThrow(expect.objectContaining({ code: 'EACCES' }))
        expect(() => fs.linkSync(srcOutside, path.join(locked, 'linked.txt'))).toThrow(
          expect.objectContaining({ code: 'EACCES' }),
        )
        expect(fs.existsSync(tempFile)).toBe(false)
        expect(fs.existsSync(path.join(locked, 'new.txt'))).toBe(false)
        expect(fs.existsSync(path.join(locked, 'linked.txt'))).toBe(false)

        // Reading inside dir still works.
        expect(fs.readFileSync(existing, 'utf8')).toBe('old board bytes\n')
        expect(fs.readdirSync(locked).sort()).toEqual(['Existing.board.jsonl', 'nested'])
        const rd = fs.openSync(existing, 'r')
        fs.closeSync(rd)

        // Recursive mkdir on an already-existing dir is a no-op (as in the OS).
        expect(() => fs.mkdirSync(locked, { recursive: true })).not.toThrow()

        // Writing outside dir (sibling folder and existing subdirectory) and renameSync still work.
        fs.writeFileSync(path.join(sibling, 'ok.txt'), 'sibling')
        expect(fs.readFileSync(path.join(sibling, 'ok.txt'), 'utf8')).toBe('sibling')
        fs.writeFileSync(path.join(sub, 'deep.txt'), 'nested')
        expect(fs.readFileSync(path.join(sub, 'deep.txt'), 'utf8')).toBe('nested')
        fs.renameSync(renameFrom, renameTo)
        expect(fs.readFileSync(renameTo, 'utf8')).toBe('moved')
      } finally {
        await release()
      }
    }),
  )

  it(
    'refuses creating dir itself when absent and refuses creating a subdirectory directly inside dir',
    inTempDir(async (root) => {
      const missingDir = path.join(root, 'boards')
      const releaseMissing = fakeRefusingWrites(missingDir, 'EROFS')
      try {
        expect(() => fs.mkdirSync(missingDir)).toThrow(expect.objectContaining({ code: 'EROFS', syscall: 'mkdir' }))
        expect(() => fs.mkdirSync(missingDir, { recursive: true })).toThrow(
          expect.objectContaining({ code: 'EROFS', syscall: 'mkdir' }),
        )
        expect(fs.existsSync(missingDir)).toBe(false)
      } finally {
        await releaseMissing()
      }

      const releaseParent = fakeRefusingWrites(root, 'ENOSPC')
      try {
        expect(() => fs.mkdirSync(path.join(root, 'assets'), { recursive: true })).toThrow(
          expect.objectContaining({ code: 'ENOSPC', syscall: 'mkdir' }),
        )
        expect(fs.existsSync(path.join(root, 'assets'))).toBe(false)
      } finally {
        await releaseParent()
      }
    }),
  )

  it(
    'handles overlapping uses, makes a second release harmless, and puts every patched fs function back on the last release',
    inTempDir(async (root) => {
      const origOpen = fs.openSync
      const origWriteFile = fs.writeFileSync
      const origAppendFile = fs.appendFileSync
      const origMkdir = fs.mkdirSync
      const origLink = fs.linkSync

      const dirA = path.join(root, 'a')
      const dirB = path.join(root, 'b')
      fs.mkdirSync(dirA)
      fs.mkdirSync(dirB)

      const first = fakeRefusingWrites(dirA, 'EACCES')
      const second = fakeRefusingWrites(dirA, 'EACCES')
      const other = fakeRefusingWrites(dirB, 'ENOSPC')
      try {
        expect(fs.openSync).not.toBe(origOpen)
        expect(fs.writeFileSync).not.toBe(origWriteFile)
        expect(fs.appendFileSync).not.toBe(origAppendFile)
        expect(fs.mkdirSync).not.toBe(origMkdir)
        expect(fs.linkSync).not.toBe(origLink)

        await first()
        await first() // idempotent second release
        expect(() => fs.writeFileSync(path.join(dirA, 'x'), '1')).toThrow(expect.objectContaining({ code: 'EACCES' }))
        expect(() => fs.writeFileSync(path.join(dirB, 'y'), '2')).toThrow(expect.objectContaining({ code: 'ENOSPC' }))

        await second()
        // dirA is free while dirB is still refused.
        fs.writeFileSync(path.join(dirA, 'x'), 'ok')
        expect(fs.readFileSync(path.join(dirA, 'x'), 'utf8')).toBe('ok')
        expect(() => fs.writeFileSync(path.join(dirB, 'y'), '2')).toThrow(expect.objectContaining({ code: 'ENOSPC' }))
      } finally {
        await first()
        await second()
        await other()
      }

      expect(fs.openSync).toBe(origOpen)
      expect(fs.writeFileSync).toBe(origWriteFile)
      expect(fs.appendFileSync).toBe(origAppendFile)
      expect(fs.mkdirSync).toBe(origMkdir)
      expect(fs.linkSync).toBe(origLink)

      fs.writeFileSync(path.join(dirB, 'y'), 'after release')
      expect(fs.readFileSync(path.join(dirB, 'y'), 'utf8')).toBe('after release')
    }),
  )
})

// ---- 2. cannotWriteMessage ------------------------------------------------------------------

describe('cannotWriteMessage (Words on screen, Fixed for the tests)', () => {
  it('returns the exact sentence for permission, full, and other with a folder name holding spaces and subfolder places', () => {
    expect(
      cannotWriteMessage({ reason: 'permission', place: 'Morning references/boards', code: 'EROFS' }, 'Morning references'),
    ).toBe('Yuriful isn’t allowed to write to Morning references/boards. Check the folder’s permissions, then Retry.')

    expect(
      cannotWriteMessage({ reason: 'permission', place: 'Morning references/assets', code: 'EACCES' }, 'Morning references'),
    ).toBe('Yuriful isn’t allowed to write to Morning references/assets. Check the folder’s permissions, then Retry.')

    expect(
      cannotWriteMessage({ reason: 'full', place: 'Morning references/boards', code: 'ENOSPC' }, 'Morning references'),
    ).toBe('The disk holding Morning references is full. Free some space, then Retry.')

    expect(
      cannotWriteMessage({ reason: 'full', place: 'Morning references/assets', code: 'EDQUOT' }, 'Morning references'),
    ).toBe('The disk holding Morning references is full. Free some space, then Retry.')

    expect(
      cannotWriteMessage({ reason: 'other', place: 'Morning references/boards', code: 'EIO' }, 'Morning references'),
    ).toBe('Yuriful couldn’t write to Morning references/boards (EIO).')

    expect(
      cannotWriteMessage({ reason: 'other', place: 'Morning references/assets', code: 'EBADF' }, 'Morning references'),
    ).toBe('Yuriful couldn’t write to Morning references/assets (EBADF).')
  })

  it('handles place equal to the vault folder name itself for every reason', () => {
    expect(
      cannotWriteMessage({ reason: 'permission', place: 'Morning references', code: 'EPERM' }, 'Morning references'),
    ).toBe('Yuriful isn’t allowed to write to Morning references. Check the folder’s permissions, then Retry.')

    expect(
      cannotWriteMessage({ reason: 'full', place: 'Morning references', code: 'ENOSPC' }, 'Morning references'),
    ).toBe('The disk holding Morning references is full. Free some space, then Retry.')

    expect(
      cannotWriteMessage({ reason: 'other', place: 'Morning references', code: 'EIO' }, 'Morning references'),
    ).toBe('Yuriful couldn’t write to Morning references (EIO).')
  })
})

// ---- 3. W1 & W2: HTTP 507 answers and disk state across every code and every write ----------

describe('rules W1 and W2: HTTP 507 cannot-write answers for every code and every write', () => {
  for (const { code, reason } of W2_CODES) {
    it(`W1, W2 (${code} -> ${reason}): temporary board file in boards/ refused on first save, ops save, and whole-board save`, async () => {
      await withNamedVault('Morning references', async (harness) => {
        const boardsDir = path.join(harness.folder, 'boards')
        const firstBoard = stateOf(plainDoc('First board'))

        // 1. First save into an empty vault.
        const releaseFirst = fakeRefusingWrites(boardsDir, code)
        try {
          const res = await postSaveRaw(harness, buildWholeSaveRequest(firstBoard, null, harness.device, 'b1'))
          expect(res.status).toBe(507)
          expect(res.json).toEqual({
            ok: false,
            error: 'cannot-write',
            reason,
            place: 'Morning references/boards',
            code,
          })
          expect(listBoardFiles(harness.folder)).toEqual([])
          expect(listTempFiles(boardsDir)).toEqual([])
          expect(await harness.history()).toEqual([])
        } finally {
          await releaseFirst()
        }

        // Seed an initial board cleanly so ops and whole-board saves target an existing file.
        const seeded = await postSaveRaw(harness, buildWholeSaveRequest(firstBoard, null, harness.device, 'b1'))
        expect(seeded.status).toBe(200)
        const baseRev = seeded.json.rev as string
        const boardPath = firstBoardFilePath(harness.folder)!
        const boardBytesBefore = fs.readFileSync(boardPath)
        const historyBefore = await harness.history()
        const fpBefore = fingerprintVault(harness.folder)

        const secondBoard = stateOf(plainDoc('Edited board'))

        // 2. Ordinary save sending operations (no text).
        const releaseExisting = fakeRefusingWrites(boardsDir, code)
        try {
          const opsReq = buildOpsSaveRequest(firstBoard, secondBoard, baseRev, harness.device, 'b1')
          expect(opsReq.text).toBeUndefined()
          const opsRes = await postSaveRaw(harness, opsReq)
          expect(opsRes.status).toBe(507)
          expect(opsRes.json).toEqual({
            ok: false,
            error: 'cannot-write',
            reason,
            place: 'Morning references/boards',
            code,
          })
          expect(fs.readFileSync(boardPath).equals(boardBytesBefore)).toBe(true)
          expect(listTempFiles(boardsDir)).toEqual([])
          expect(await harness.history()).toEqual(historyBefore)
          expect(fingerprintVault(harness.folder)).toBe(fpBefore)

          // 3. Save sending the whole board.
          const wholeRes = await postSaveRaw(harness, buildWholeSaveRequest(secondBoard, baseRev, harness.device, 'b1'))
          expect(wholeRes.status).toBe(507)
          expect(wholeRes.json).toEqual({
            ok: false,
            error: 'cannot-write',
            reason,
            place: 'Morning references/boards',
            code,
          })
          expect(fs.readFileSync(boardPath).equals(boardBytesBefore)).toBe(true)
          expect(listTempFiles(boardsDir)).toEqual([])
          expect(await harness.history()).toEqual(historyBefore)
          expect(fingerprintVault(harness.folder)).toBe(fpBefore)
        } finally {
          await releaseExisting()
        }
      })
    })

    it(`W1, W2 (${code} -> ${reason}): image file in assets/ refused on PUT /api/assets/<id>`, async () => {
      await withNamedVault('Morning references', async (harness) => {
        const assetsDir = path.join(harness.folder, 'assets')
        const img = makeAsset('3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f', 'cover.png', 'image/png', 1, 256)
        const fpBefore = fingerprintVault(harness.folder)

        const release = fakeRefusingWrites(assetsDir, code)
        try {
          const res = await putImageRaw(harness, img, null)
          expect(res.status).toBe(507)
          expect(res.json).toEqual({
            ok: false,
            error: 'cannot-write',
            reason,
            place: 'Morning references/assets',
            code,
          })
          expect(listDirEntries(assetsDir)).toEqual([])
          expect(listTempFiles(assetsDir)).toEqual([])
          expect(fingerprintVault(harness.folder)).toBe(fpBefore)
          expect(await harness.history()).toEqual([])
        } finally {
          await release()
        }
      })
    })

    it(`W1, W2 (${code} -> ${reason}): creating missing boards/ or assets/ refused reports place as the vault folder itself`, async () => {
      await withNamedVault('Morning references', async (harness) => {
        const boardsDir = path.join(harness.folder, 'boards')
        const assetsDir = path.join(harness.folder, 'assets')
        fs.rmdirSync(boardsDir)
        fs.rmdirSync(assetsDir)

        const firstBoard = stateOf(plainDoc('Missing dirs'))
        const img = makeAsset('51c09e7ff7e90c1551c09e7ff7e90c15', 'sleeve.png', 'image/png', 2, 128)

        // SETTLE: When boards/ or assets/ does not exist yet and creating it fails, the folder that
        // refused the write is the vault folder itself, so `place` is the vault folder's name alone.
        const release = fakeRefusingWrites(harness.folder, code)
        try {
          const saveRes = await postSaveRaw(harness, buildWholeSaveRequest(firstBoard, null, harness.device, 'b-missing'))
          expect(saveRes.status).toBe(507)
          expect(saveRes.json).toEqual({
            ok: false,
            error: 'cannot-write',
            reason,
            place: 'Morning references',
            code,
          })
          expect(fs.existsSync(boardsDir)).toBe(false)
          expect(await harness.history()).toEqual([])

          const imgRes = await putImageRaw(harness, img, null)
          expect(imgRes.status).toBe(507)
          expect(imgRes.json).toEqual({
            ok: false,
            error: 'cannot-write',
            reason,
            place: 'Morning references',
            code,
          })
          expect(fs.existsSync(assetsDir)).toBe(false)
        } finally {
          await release()
        }

        // Once the vault folder is writable again, both creating assets/ and creating boards/ succeed.
        expect((await putImageRaw(harness, img, null)).status).toBe(200)
        expect((await postSaveRaw(harness, buildWholeSaveRequest(firstBoard, null, harness.device, 'b-missing'))).status).toBe(200)
        expect(listBoardFiles(harness.folder)).toHaveLength(1)
        expect(listDirEntries(assetsDir)).toHaveLength(1)
      })
    })
  }

  it('W1: when writing fails mid-write with ENOSPC after creating the temp file, no temporary file is left in boards/ or assets/', async () => {
    await withNamedVault('Morning references', async (harness) => {
      const store = harness.store()
      const a1 = makeAsset('11112222333344445555666677778888', 'keep.png', 'image/png', 5, 128)
      const a2 = makeAsset('aaaa222233334444555566667777bbbb', 'large.png', 'image/png', 6, 4096)
      const initial = plainDoc('Initial', [a1.id])
      const t1 = await store.save(initial, ABSENT, having(a1))
      const boardPath = firstBoardFilePath(harness.folder)!
      const boardBytes = fs.readFileSync(boardPath)
      const historyBefore = await harness.history()
      const boardsDir = path.join(harness.folder, 'boards')
      const assetsDir = path.join(harness.folder, 'assets')

      const realWriteFileSync = fs.writeFileSync
      const failNextFdWrite = () => {
        let armed = true
        return vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
          if (armed && typeof file === 'number') {
            armed = false
            throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write' })
          }
          return realWriteFileSync(file, data, options)
        })
      }

      // 1. Mid-write failure on the temporary board file in boards/.
      const spyBoard = failNextFdWrite()
      try {
        const err = await store.save(plainDoc('Disk full board', [a1.id]), t1, none).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(StorageBusyError)
        expect((err as Error).message).toBe('The disk holding Morning references is full. Free some space, then Retry.')
      } finally {
        spyBoard.mockRestore()
      }
      expect(fs.readFileSync(boardPath).equals(boardBytes)).toBe(true)
      expect(listTempFiles(boardsDir)).toEqual([])
      expect(await harness.history()).toEqual(historyBefore)

      // 2. Mid-write failure on the temporary image file in assets/.
      const assetsBefore = listDirEntries(assetsDir)
      const spyAsset = failNextFdWrite()
      try {
        const err = await store.save(plainDoc('Disk full image', [a1.id, a2.id]), t1, having(a1, a2)).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(StorageBusyError)
        expect((err as Error).message).toBe('The disk holding Morning references is full. Free some space, then Retry.')
      } finally {
        spyAsset.mockRestore()
      }
      expect(listDirEntries(assetsDir)).toEqual(assetsBefore)
      expect(listTempFiles(assetsDir)).toEqual([])
      expect(fs.readFileSync(boardPath).equals(boardBytes)).toBe(true)
      expect(await harness.history()).toEqual(historyBefore)
    })
  })
})

// ---- 4. W1, W2, W4: HttpBoardStore and Autosaver --------------------------------------------

describe('rules W1, W2, and W4: HttpBoardStore and Autosaver', () => {
  for (const { code, reason } of W2_CODES) {
    it(`W1, W2, W4 (${code} -> ${reason}): HttpBoardStore rejects with StorageBusyError and exact cannotWriteMessage across first save, ops save, whole save, and image upload, then succeeds after release`, async () => {
      await withNamedVault('Morning references', async (harness) => {
        const boardsDir = path.join(harness.folder, 'boards')
        const assetsDir = path.join(harness.folder, 'assets')
        const store = harness.store()
        expect(await store.load()).toBeNull()

        const firstDoc = plainDoc('First')
        // 1. First save refused in boards/.
        const rel1 = fakeRefusingWrites(boardsDir, code)
        try {
          const err = await store.save(firstDoc, ABSENT, none).catch((e: unknown) => e)
          expect(err).toBeInstanceOf(StorageBusyError)
          expect((err as Error).message).toBe(expectedSaveSentence(reason, 'Morning references/boards', code, 'Morning references'))
          expect((err as Error).message).toBe(
            cannotWriteMessage({ reason, place: 'Morning references/boards', code }, 'Morning references'),
          )
          expect(listBoardFiles(harness.folder)).toEqual([])
          expect(listTempFiles(boardsDir)).toEqual([])
          expect(await harness.history()).toEqual([])
        } finally {
          await rel1()
        }

        // Release -> the same first save now succeeds (W4).
        const t1 = await store.save(firstDoc, ABSENT, none)
        const boardPath = firstBoardFilePath(harness.folder)!
        const boardBytesAfterFirst = fs.readFileSync(boardPath)
        const historyAfterFirst = await harness.history()

        // 2. Ordinary save sending operations refused in boards/.
        const opsDoc = clone(firstDoc)
        opsDoc.objects[0]!.left += 60
        const opsEntry = makeEntry(stateOf(firstDoc), stateOf(opsDoc), t1, harness.device)
        const seenOps = watchFetch()
        const rel2 = fakeRefusingWrites(boardsDir, code)
        try {
          const err = await store.save(opsDoc, t1, none, opsEntry).catch((e: unknown) => e)
          expect(err).toBeInstanceOf(StorageBusyError)
          expect((err as Error).message).toBe(expectedSaveSentence(reason, 'Morning references/boards', code, 'Morning references'))
        } finally {
          await rel2()
          vi.restoreAllMocks()
        }
        const sentOps = seenOps.filter((r) => r.url.endsWith('/save'))
        expect(sentOps).toHaveLength(1)
        expect(sentOps[0]!.body?.ops).toBeDefined()
        expect(sentOps[0]!.body?.text).toBeUndefined()
        expect(fs.readFileSync(boardPath).equals(boardBytesAfterFirst)).toBe(true)
        expect(listTempFiles(boardsDir)).toEqual([])
        expect(await harness.history()).toEqual(historyAfterFirst)

        // Release -> the same ops save succeeds (W4).
        const t2 = await store.save(opsDoc, t1, none, opsEntry)
        const boardBytesAfterOps = fs.readFileSync(boardPath)
        const historyAfterOps = await harness.history()

        // 3. Whole-board save (no entry) refused in boards/.
        const wholeDoc = plainDoc('Whole board save')
        const seenWhole = watchFetch()
        const rel3 = fakeRefusingWrites(boardsDir, code)
        try {
          const err = await store.save(wholeDoc, t2, none).catch((e: unknown) => e)
          expect(err).toBeInstanceOf(StorageBusyError)
          expect((err as Error).message).toBe(expectedSaveSentence(reason, 'Morning references/boards', code, 'Morning references'))
        } finally {
          await rel3()
          vi.restoreAllMocks()
        }
        const sentWhole = seenWhole.filter((r) => r.url.endsWith('/save'))
        expect(sentWhole).toHaveLength(1)
        expect(typeof sentWhole[0]!.body?.text).toBe('string')
        expect(fs.readFileSync(boardPath).equals(boardBytesAfterOps)).toBe(true)
        expect(listTempFiles(boardsDir)).toEqual([])
        expect(await harness.history()).toEqual(historyAfterOps)

        // Release -> the same whole-board save succeeds (W4).
        const t3 = await store.save(wholeDoc, t2, none)
        // B20: that save gave the board a new title, so its file now follows it.
        const wholePath = firstBoardFilePath(harness.folder)!
        expect(path.basename(wholePath)).toBe('Whole board save.board.jsonl')
        const boardBytesAfterWhole = fs.readFileSync(wholePath)
        const historyAfterWhole = await harness.history()

        // 4. Image upload refused in assets/ (POST /api/save must not be sent).
        const img = makeAsset('77d1c2f44f2c1d7777d1c2f44f2c1d77', 'photo.png', 'image/png', 9, 512)
        const withImgDoc = plainDoc('With photo', [img.id])
        const seenImg = watchFetch()
        const rel4 = fakeRefusingWrites(assetsDir, code)
        try {
          const err = await store.save(withImgDoc, t3, having(img)).catch((e: unknown) => e)
          expect(err).toBeInstanceOf(StorageBusyError)
          expect((err as Error).message).toBe(expectedSaveSentence(reason, 'Morning references/assets', code, 'Morning references'))
        } finally {
          await rel4()
          vi.restoreAllMocks()
        }
        expect(seenImg.some((r) => r.method === 'PUT' && r.url.includes('/api/assets/'))).toBe(true)
        expect(seenImg.some((r) => r.url.endsWith('/save'))).toBe(false)
        expect(listDirEntries(assetsDir)).toEqual([])
        expect(listTempFiles(assetsDir)).toEqual([])
        expect(fs.readFileSync(wholePath).equals(boardBytesAfterWhole)).toBe(true)
        expect(await harness.history()).toEqual(historyAfterWhole)

        // Release -> the same save with the image succeeds and loads back with exact bytes (W4).
        const t4 = await store.save(withImgDoc, t3, having(img))
        const loaded = await harness.store().load()
        expect(loaded).not.toBeNull()
        expect(tokensMatch(loaded!.token, t4)).toBe(true)
        expect(Buffer.from(loaded!.assets.get(img.id)!.bytes).equals(Buffer.from(img.bytes))).toBe(true)
      })
    })
  }

  it('W1 and rule 15: when assets/ is writable and boards/ refuses writes, the image may stay in assets/ while the board file is untouched, and retrying after release succeeds', async () => {
    await withNamedVault('Morning references', async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Before image'), ABSENT, none)
      const boardPath = firstBoardFilePath(harness.folder)!
      const boardBytesBefore = fs.readFileSync(boardPath)
      const historyBefore = await harness.history()
      const boardsDir = path.join(harness.folder, 'boards')
      const img = makeAsset('8b07d2aaaa2d70b88b07d2aaaa2d70b8', 'cover.png', 'image/png', 4, 256)
      const nextDoc = plainDoc('After image', [img.id])

      const release = fakeRefusingWrites(boardsDir, 'EROFS')
      try {
        const err = await store.save(nextDoc, t1, having(img)).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(StorageBusyError)
        expect((err as Error).message).toBe(
          'Yuriful isn’t allowed to write to Morning references/boards. Check the folder’s permissions, then Retry.',
        )
        expect(fs.readFileSync(boardPath).equals(boardBytesBefore)).toBe(true)
        expect(listTempFiles(boardsDir)).toEqual([])
        expect(await harness.history()).toEqual(historyBefore)
      } finally {
        await release()
      }

      const t2 = await store.save(nextDoc, t1, having(img))
      const loaded = await harness.store().load()
      expect(tokensMatch(loaded!.token, t2)).toBe(true)
      expect(loaded!.doc.title).toBe('After image')
      expect(Buffer.from(loaded!.assets.get(img.id)!.bytes).equals(Buffer.from(img.bytes))).toBe(true)
    })
  })

  it('W1, W2, W4: HttpBoardStore reports the vault folder name alone when creating missing boards/ or assets/ is refused', async () => {
    await withNamedVault('Morning references', async (harness) => {
      const store = harness.store()
      expect(await store.load()).toBeNull()
      fs.rmdirSync(path.join(harness.folder, 'boards'))
      fs.rmdirSync(path.join(harness.folder, 'assets'))

      const img = makeAsset('9c44e0b33b0e44c99c44e0b33b0e44c9', 'ref.png', 'image/png', 3, 128)

      // SETTLE: Creating a missing boards/ or assets/ folder fails on the vault folder itself (`place = Morning references`).
      const release = fakeRefusingWrites(harness.folder, 'EACCES')
      try {
        const errBoard = await store.save(plainDoc('Needs boards dir'), ABSENT, none).catch((e: unknown) => e)
        expect(errBoard).toBeInstanceOf(StorageBusyError)
        expect((errBoard as Error).message).toBe(
          'Yuriful isn’t allowed to write to Morning references. Check the folder’s permissions, then Retry.',
        )

        const errAsset = await store.save(plainDoc('Needs assets dir', [img.id]), ABSENT, having(img)).catch((e: unknown) => e)
        expect(errAsset).toBeInstanceOf(StorageBusyError)
        expect((errAsset as Error).message).toBe(
          'Yuriful isn’t allowed to write to Morning references. Check the folder’s permissions, then Retry.',
        )
      } finally {
        await release()
      }

      // Refusing creation of boards/ directly via fakeRefusingWrites(boardsDir, ...) behaves the same way,
      // and a store initialized with `vault: { key, folder }` (as chooseStore creates it) gives the same sentence.
      const boardsDir = path.join(harness.folder, 'boards')
      const keyedStore = new HttpBoardStore({
        baseUrl: harness.url,
        token: harness.token,
        views: memoryViews(),
        vault: { key: vaultKey(harness.folder, harness.token), folder: 'Morning references' },
        board: ownBoardChoice,
      })
      const releaseBoards = fakeRefusingWrites(boardsDir, 'EROFS')
      try {
        const errKeyed = await keyedStore.save(plainDoc('Needs boards dir 2'), ABSENT, none).catch((e: unknown) => e)
        expect(errKeyed).toBeInstanceOf(StorageBusyError)
        expect((errKeyed as Error).message).toBe(
          'Yuriful isn’t allowed to write to Morning references. Check the folder’s permissions, then Retry.',
        )
      } finally {
        await releaseBoards()
      }

      const t1 = await store.save(plainDoc('Created both', [img.id]), ABSENT, having(img))
      expect(t1.kind).toBe('rev')
      expect(listBoardFiles(harness.folder)).toHaveLength(1)
      expect(listDirEntries(path.join(harness.folder, 'assets'))).toHaveLength(1)
    })
  })

  it('W4: Autosaver shows "Couldn’t save" with the exact reason, schedules no automatic retry, flags unsaved changes, and saves on retry() after release', async () => {
    for (const { code, reason } of [
      { code: 'EROFS', reason: 'permission' as const },
      { code: 'ENOSPC', reason: 'full' as const },
      { code: 'EIO', reason: 'other' as const },
    ]) {
      await withNamedVault('Morning references', async (harness) => {
        const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
        const initial = plainDoc('Before')
        const t1 = await store.save(initial, ABSENT, none)

        let currentDoc = initial
        const statuses: SaveState[] = []
        const conflicts: string[] = []
        const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
        const saver = new Autosaver({
          store,
          getDoc: () => currentDoc,
          bytes: none,
          onStatus: (s) => statuses.push(s),
          onConflict: (m) => conflicts.push(m),
          setTimer: (fn, ms) => {
            const t = { fn, ms, live: true }
            timers.push(t)
            return t
          },
          clearTimer: (h) => {
            ;(h as (typeof timers)[number]).live = false
          },
        })
        saver.markLoaded(t1, stateOf(initial))

        const expectedDetail = expectedSaveSentence(reason, 'Morning references/boards', code, 'Morning references')
        const release = fakeRefusingWrites(path.join(harness.folder, 'boards'), code)
        try {
          currentDoc = plainDoc('Edited while unwritable')
          saver.markDirty()
          await saver.flush()

          expect(conflicts).toEqual([])
          expect(saver.state).toEqual({ kind: 'error', message: expectedDetail })
          expect(saver.hasUnsavedChanges).toBe(true)
          expect(timers.filter((t) => t.live)).toEqual([])
          expect(describeSave(saver.state, 'Morning references')).toEqual({
            label: 'Couldn’t save',
            tone: 'bad',
            detail: expectedDetail,
          })
        } finally {
          await release()
        }

        await saver.retry()
        expect(saver.state.kind).toBe('saved')
        expect(saver.hasUnsavedChanges).toBe(false)
        expect(describeSave(saver.state, 'Morning references').label).toBe('Saved to Morning references')
        expect((await harness.store().load())?.doc.title).toBe('Edited while unwritable')
        saver.dispose()
      })
    }
  })
})

// ---- 5. W5: Refused write is not a lost answer ----------------------------------------------

describe('rule W5: a refused write is not treated as possibly written (rules 19 and S1 do not apply)', () => {
  it('W5: after a refused save of B, saving A again (or view-only) sends nothing (rule 18), and saving C sends ops without mine or text (rule 14a)', async () => {
    for (const code of ['EACCES', 'ENOSPC', 'EIO']) {
      await withNamedVault('Morning references', async (harness) => {
        const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
        expect(await store.load()).toBeNull()
        const A = plainDoc('A')
        const tA = await store.save(A, ABSENT, none)

        const B = clone(A)
        B.objects.push(makeCompactText('t-b', { text: 'Refused B' }))
        const release = fakeRefusingWrites(path.join(harness.folder, 'boards'), code)
        try {
          await expect(store.save(B, tA, none, makeEntry(stateOf(A), stateOf(B), tA, harness.device))).rejects.toBeInstanceOf(
            StorageBusyError,
          )
        } finally {
          await release()
        }

        // Returning to A (with a different view) must answer from memory and send ZERO requests (not S1).
        const seenSame = watchFetch()
        const tSame = await store.save({ ...A, viewport: { zoom: 2, panX: 15, panY: 25 } }, tA, none)
        expect(tokensMatch(tSame, tA)).toBe(true)
        expect(seenSame).toEqual([])
        vi.restoreAllMocks()

        // A later save C with ops must NOT name B in `mine` and must send ops without `text`.
        const C = clone(A)
        C.objects.push(makeCompactText('t-c', { text: 'Saved C' }))
        const seenNext = watchFetch()
        const tC = await store.save(C, tA, none, makeEntry(stateOf(A), stateOf(C), tA, harness.device))
        const saveReqs = seenNext.filter((r) => r.url.endsWith('/save'))
        expect(saveReqs).toHaveLength(1)
        expect(saveReqs[0]!.body?.mine).toBeUndefined()
        expect(saveReqs[0]!.body?.ops).toBeDefined()
        expect(saveReqs[0]!.body?.text).toBeUndefined()
        expect(saveReqs[0]!.body?.base).toBe(revOf(tA))
        expect(saveReqs[0]!.body?.rev).toBe(revOf(tC))
        expect((await harness.store().load())?.doc.objects.map((o) => o.id)).toEqual(['txt-plain', 't-c'])
      })
    }
  })

  it('W5: on a new empty vault, after a refused first save of B, saving an untouched board sends nothing and writes no file (not S1)', async () => {
    await withNamedVault('Morning references', async (harness) => {
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      expect(await store.load()).toBeNull()

      const release = fakeRefusingWrites(path.join(harness.folder, 'boards'), 'EROFS')
      try {
        await expect(store.save(plainDoc('Refused first'), ABSENT, none)).rejects.toBeInstanceOf(StorageBusyError)
      } finally {
        await release()
      }

      const seen = watchFetch()
      const res = await store.save(createEmptyDoc(), ABSENT, none)
      expect(res).toEqual(ABSENT)
      expect(seen).toEqual([])
      expect(listBoardFiles(harness.folder)).toEqual([])
    })
  })

  it('W5: a refused save’s revision is never accepted as mine if another tab later writes that exact board', async () => {
    await withNamedVault('Morning references', async (harness) => {
      const store1 = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      const store2 = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      const A = plainDoc('A')
      const tA = await store1.save(A, ABSENT, none)
      await store2.load()

      const B = plainDoc('B')
      const release = fakeRefusingWrites(path.join(harness.folder, 'boards'), 'EACCES')
      try {
        await expect(store1.save(B, tA, none)).rejects.toBeInstanceOf(StorageBusyError)
      } finally {
        await release()
      }

      // Another tab legitimately writes B on top of A.
      await store2.save(B, tA, none)

      // store1 is still at tA and B was NOT a lost answer, so saving C against tA must conflict.
      await expect(store1.save(plainDoc('C'), tA, none)).rejects.toBeInstanceOf(BoardConflictError)
      expect((await harness.store().load())?.doc.title).toBe('B')
    })
  })
})

// ---- 6. W3: Refused move over the board file stays busy (rule 17) ---------------------------

describe('rule W3: a refused move over the board file still answers busy with the rule 17 sentence', () => {
  for (const code of HELD_CODES) {
    it(`W3 (${code}): POST /api/save answers 503 busy (not 507 cannot-write) and leaves the board untouched`, async () => {
      const parent = createTempVaultDir('yuriful-w3-http-')
      const folder = path.join(parent, 'Morning references')
      const vault = await Vault.open(folder, { device: 'naky', busyWaitMs: 120 })
      const server = http.createServer(createVaultHandler(vault))
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const port = (server.address() as AddressInfo).port
      const url = `http://127.0.0.1:${port}`
      let release: (() => void | Promise<void>) | undefined
      try {
        const first = buildWholeSaveRequest(stateOf(plainDoc('Moodboard')), null, vault.device, 'b-w3')
        const initRes = await globalThis.fetch(`${url}/api/boards/new/save`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${vault.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(first),
        })
        expect(initRes.status).toBe(200)
        const baseRev = ((await initRes.json()) as { rev: string }).rev

        const boardPath = firstBoardFilePath(folder)!
        const beforeBytes = fs.readFileSync(boardPath)
        const historyBefore = await vault.history('Moodboard.board.jsonl')

        release = code === 'EBUSY' ? fakeHoldByRefusingRename(boardPath) : refuseRenameWithCode(boardPath, code)
        const next = buildWholeSaveRequest(stateOf(plainDoc('Blocked move')), baseRev, vault.device, 'b-w3')
        const res = await globalThis.fetch(`${url}/api/boards/Moodboard.board.jsonl/save`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${vault.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(next),
        })
        expect(res.status).toBe(503)
        expect(await res.json()).toEqual({ ok: false, error: 'busy', file: 'Moodboard.board.jsonl' })
        expect(fs.readFileSync(boardPath).equals(beforeBytes)).toBe(true)
        expect(listTempFiles(path.join(folder, 'boards'))).toEqual([])
        expect(await vault.history('Moodboard.board.jsonl')).toEqual(historyBefore)
      } finally {
        if (release) await release()
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
        vault.close()
        removeDirQuietly(parent)
      }
    })

    it(
      `W3 (${code}): HttpBoardStore.save rejects with StorageBusyError and the rule 17 sentence`,
      async () => {
        await withNamedVault(
          'Morning references',
          async (harness) => {
            const store = harness.store()
            const t1 = await store.save(plainDoc('Moodboard'), ABSENT, none)
            const boardPath = firstBoardFilePath(harness.folder)!
            const beforeBytes = fs.readFileSync(boardPath)
            const historyBefore = await harness.history()

            const release = code === 'EBUSY' ? fakeHoldByRefusingRename(boardPath) : refuseRenameWithCode(boardPath, code)
            try {
              const err = await store.save(plainDoc('Held edit'), t1, none).catch((e: unknown) => e)
              expect(err).toBeInstanceOf(StorageBusyError)
              expect((err as Error).message).toBe('Moodboard.board.jsonl is open in another program. Close it there, then Retry.')
              expect(fs.readFileSync(boardPath).equals(beforeBytes)).toBe(true)
              expect(listTempFiles(path.join(harness.folder, 'boards'))).toEqual([])
              expect(await harness.history()).toEqual(historyBefore)
            } finally {
              await release()
            }
          },
          { busyWaitMs: 120 },
        )
      },
      15_000,
    )
  }
})

// ---- 7. W6: copyFailureReason, firstCopy, and offerCopy -------------------------------------

describe('rule W6: copyFailureReason, firstCopy, and offerCopy on refused writes', () => {
  const FRONT = makeAsset('3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f', 'Front cover.png', 'image/png', 1)
  const ORPHAN = makeAsset('9999000011112222333344445555aaaa', 'Unused.png', 'image/png', 9)
  const decode = async () => ({})

  async function seedBrowserBoard(factory: IDBFactory, withImage = true): Promise<void> {
    const seeding = new IndexedDbBoardStore(factory)
    const doc = plainDoc('Moodboard', withImage ? [FRONT.id] : [])
    await seeding.save(doc, ABSENT, having(FRONT))
    // Add an unused asset to confirm browser storage stays untouched byte for byte.
    await new Promise<void>((resolve, reject) => {
      const open = factory.open('yuriful')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const tx = open.result.transaction(['assets'], 'readwrite')
        tx.objectStore('assets').put(ORPHAN)
        tx.oncomplete = () => {
          open.result.close()
          resolve()
        }
        tx.onerror = () => reject(tx.error)
      }
    })
  }

  it('W6: copyFailureReason returns the exact table clauses for permission, full, and other, while keeping existing reasons unchanged', () => {
    expect(
      copyFailureReason(
        new StorageBusyError(
          cannotWriteMessage({ reason: 'permission', place: 'Morning references/boards', code: 'EACCES' }, 'Morning references'),
        ),
      ),
    ).toBe('Yuriful isn’t allowed to write to Morning references/boards')

    expect(
      copyFailureReason(
        new StorageBusyError(
          cannotWriteMessage({ reason: 'permission', place: 'Morning references', code: 'EROFS' }, 'Morning references'),
        ),
      ),
    ).toBe('Yuriful isn’t allowed to write to Morning references')

    expect(
      copyFailureReason(
        new StorageBusyError(
          cannotWriteMessage({ reason: 'full', place: 'Morning references/boards', code: 'ENOSPC' }, 'Morning references'),
        ),
      ),
    ).toBe('the disk holding Morning references is full')

    expect(
      copyFailureReason(
        new StorageBusyError(
          cannotWriteMessage({ reason: 'other', place: 'Morning references/assets', code: 'EIO' }, 'Morning references'),
        ),
      ),
    ).toBe('Yuriful couldn’t write to Morning references/assets (EIO)')

    // Existing reasons unchanged.
    expect(copyFailureReason(new VaultUnreachableError())).toBe('Can’t reach Yuriful')
    expect(copyFailureReason(new VaultElsewhereError('Other', 'Mine'))).toBe('Yuriful is running on Other now')
    expect(
      copyFailureReason(new StorageBusyError('Moodboard.board.jsonl is open in another program. Close it there, then Retry.')),
    ).toBe('Moodboard.board.jsonl is open in another program')
  })

  const copyCases: ReadonlyArray<{ label: string; subdir: 'boards' | 'assets'; code: string; reason: CannotWriteReason }> = [
    { label: 'permission in boards/', subdir: 'boards', code: 'EACCES', reason: 'permission' },
    { label: 'permission in assets/', subdir: 'assets', code: 'EROFS', reason: 'permission' },
    { label: 'disk full in boards/', subdir: 'boards', code: 'ENOSPC', reason: 'full' },
    { label: 'disk full in assets/', subdir: 'assets', code: 'EDQUOT', reason: 'full' },
    { label: 'other error in boards/', subdir: 'boards', code: 'EIO', reason: 'other' },
  ]

  for (const { label, subdir, code, reason } of copyCases) {
    it(`W6: firstCopy failing on ${label} gives the exact read-only sentence, leaves browser storage untouched and writes no mark, then succeeds after release`, async () => {
      await withNamedVault('Second', async (harness) => {
        const factory = new IDBFactory()
        await seedBrowserBoard(factory, true)
        const dbBefore = await rawDb(factory)
        const marks = memoryStorage()
        const targetDir = path.join(harness.folder, subdir)
        const place = `Second/${subdir}`
        const wantMessage = copyFailedMessage('Second', expectedCopyReason(reason, place, code, 'Second'))

        const release = fakeRefusingWrites(targetDir, code)
        try {
          const outcome = await firstCopy({
            folder: 'Second',
            vault: new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice }),
            browser: async () => new IndexedDbBoardStore(factory),
            decode,
            marks,
          })
          expect(outcome.kind).toBe('blocked')
          if (outcome.kind === 'blocked') {
            expect(outcome.message).toBe(wantMessage)
            expect(outcome.partial?.title).toBe('Moodboard')
          }
          expect(listBoardFiles(harness.folder)).toEqual([])
          expect(listTempFiles(path.join(harness.folder, 'boards'))).toEqual([])
          if (subdir === 'assets') expect(listDirEntries(path.join(harness.folder, 'assets'))).toEqual([])
          expect(await harness.history()).toEqual([])
          expect(readCopiedMark(marks)).toBeNull()
          expect(await rawDb(factory)).toBe(dbBefore)
        } finally {
          await release()
        }

        const retry = await firstCopy({
          folder: 'Second',
          vault: new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice }),
          browser: async () => new IndexedDbBoardStore(factory),
          decode,
          marks,
        })
        expect(retry).toEqual({ kind: 'copied', notice: copiedNotice('Second') })
        expect(listBoardFiles(harness.folder)).toHaveLength(1)
        expect(readCopiedMark(marks)?.folder).toBe('Second')
        expect(await rawDb(factory)).toBe(dbBefore)
      })
    })

    it(`W6: offerCopy failing on ${label} gives the exact notice sentence, leaves browser storage and the earlier mark unchanged, then succeeds after release`, async () => {
      await withNamedVault('Second', async (harness) => {
        const factory = new IDBFactory()
        await seedBrowserBoard(factory, true)
        const dbBefore = await rawDb(factory)
        const earlierMark: CopiedMark = { folder: 'Yuriful', at: new Date(2026, 11, 3, 12, 0).getTime() }
        const rawMarkBefore = JSON.stringify(earlierMark)
        const marks = memoryStorage({ [COPIED_MARK_KEY]: rawMarkBefore })
        const targetDir = path.join(harness.folder, subdir)
        const place = `Second/${subdir}`
        const wantMessage = copyOfferFailedMessage('Second', expectedCopyReason(reason, place, code, 'Second'))

        const opening = await offerCopy(earlierMark, {
          folder: 'Second',
          vault: new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice }),
          browser: async () => new IndexedDbBoardStore(factory),
          decode,
          marks,
        })
        expect(opening.kind).toBe('load')
        if (opening.kind !== 'load' || !opening.offer) throw new Error('expected load opening with offer')

        const release = fakeRefusingWrites(targetDir, code)
        try {
          const outcome = await opening.offer.copy()
          expect(outcome.kind).toBe('blocked')
          if (outcome.kind === 'blocked') {
            expect(outcome.message).toBe(wantMessage)
          }
          expect(listBoardFiles(harness.folder)).toEqual([])
          expect(listTempFiles(path.join(harness.folder, 'boards'))).toEqual([])
          if (subdir === 'assets') expect(listDirEntries(path.join(harness.folder, 'assets'))).toEqual([])
          expect(await harness.history()).toEqual([])
          expect(marks.getItem(COPIED_MARK_KEY)).toBe(rawMarkBefore)
          expect(await rawDb(factory)).toBe(dbBefore)
        } finally {
          await release()
        }

        const retry = await opening.offer.copy()
        expect(retry).toEqual({ kind: 'copied', notice: copiedNotice('Second') })
        expect(listBoardFiles(harness.folder)).toHaveLength(1)
        expect(readCopiedMark(marks)?.folder).toBe('Second')
        expect(await rawDb(factory)).toBe(dbBefore)
      })
    })
  }
})

// ---- 8. W7: Starting the vault command on a folder it cannot write to -----------------------

describe('rule W7: the vault command refuses an unwritable folder or a full disk with one sentence and starts nothing', () => {
  class ExitIntercepted extends Error {
    constructor(readonly code: number) {
      super(`process.exit(${code})`)
    }
  }

  async function runCommandExpectingRefusal(folder: string, port: number): Promise<{ code: number; stdout: string; stderr: string }> {
    let stdout = ''
    let stderr = ''
    const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      return true
    })
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      return true
    })
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null): never => {
      throw new ExitIntercepted(typeof code === 'number' ? code : Number(code ?? 0))
    })
    try {
      await runVaultCommand([folder, '--port', String(port)], { root: REPO_ROOT })
      throw new Error(`Expected vault command to exit on unwritable folder ${folder}, stdout=${stdout}, stderr=${stderr}`)
    } catch (e) {
      if (e instanceof ExitIntercepted) return { code: e.code, stdout, stderr }
      throw e
    } finally {
      outSpy.mockRestore()
      errSpy.mockRestore()
      exitSpy.mockRestore()
    }
  }

  const commandCases: ReadonlyArray<{ code: string; expected: (folder: string) => string }> = [
    { code: 'EACCES', expected: (f) => `Yuriful isn’t allowed to write to ${f}.` },
    { code: 'EPERM', expected: (f) => `Yuriful isn’t allowed to write to ${f}.` },
    { code: 'EROFS', expected: (f) => `Yuriful isn’t allowed to write to ${f}.` },
    { code: 'ENOSPC', expected: (f) => `The disk holding ${f} is full.` },
    { code: 'EDQUOT', expected: (f) => `The disk holding ${f} is full.` },
    // The table's "another failure to write" row, added to the plan after these tests were written.
    { code: 'EIO', expected: (f) => `Yuriful couldn’t write to ${f} (EIO).` },
  ]

  for (const { code, expected } of commandCases) {
    it(`W7 (${code}): existing empty folder prints one sentence, no stack trace, leaves folder untouched, and listens on nothing`, async () => {
      const parent = createTempVaultDir('yuriful-w7-empty-')
      const folder = path.join(parent, 'Locked Refs')
      fs.mkdirSync(folder)
      const port = await getFreePort()
      const before = snapshotTree(folder)
      const release = fakeRefusingWrites(folder, code)
      try {
        const res = await runCommandExpectingRefusal(folder, port)
        expect(res.code).not.toBe(0)
        expect(res.stdout).toBe('')
        expect(res.stderr.trim()).toBe(expected(folder))
        expect(res.stderr).not.toMatch(/\n\s+at\s+/)
        expect(res.stderr).not.toContain('Error:')
        await new Promise((r) => setTimeout(r, 50))
        expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
        expect(snapshotTree(folder)).toBe(before)
      } finally {
        await release()
        removeDirQuietly(parent)
      }
    })
  }

  it('W7: non-existent folder whose creation fails with EROFS or ENOSPC prints the exact single sentence and creates nothing', async () => {
    for (const [code, expected] of [
      ['EROFS', (f: string) => `Yuriful isn’t allowed to write to ${f}.`],
      ['ENOSPC', (f: string) => `The disk holding ${f} is full.`],
    ] as const) {
      const parent = createTempVaultDir('yuriful-w7-new-')
      const folder = path.join(parent, 'refs')
      const port = await getFreePort()
      const release = fakeRefusingWrites(folder, code)
      try {
        const res = await runCommandExpectingRefusal(folder, port)
        expect(res.code).not.toBe(0)
        expect(res.stdout).toBe('')
        expect(res.stderr.trim()).toBe(expected(folder))
        expect(res.stderr).not.toMatch(/\n\s+at\s+/)
        await new Promise((r) => setTimeout(r, 50))
        expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
        expect(fs.existsSync(folder)).toBe(false)
      } finally {
        await release()
        removeDirQuietly(parent)
      }
    }
  })
})

// ---- 9. W8: Unreachable server, non-write server failures, and history write failures -------

describe('rule W8: unreachable server, non-write server failures, and history failures behave as before', () => {
  it('W8: a stopped server still rejects saves and image uploads with VaultUnreachableError, and copies report Can’t reach Yuriful', async () => {
    await withNamedVault('Morning references', async (harness) => {
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      const t1 = await store.save(plainDoc('Initial'), ABSENT, none)
      const img = makeAsset('e2f08a1551a80f2ee2f08a1551a80f2e', 'pic.png', 'image/png', 7, 128)

      await harness.stop()

      const errBoard = await store.save(plainDoc('Offline edit'), t1, none).catch((e: unknown) => e)
      expect(errBoard).toBeInstanceOf(VaultUnreachableError)
      expect(errBoard).not.toBeInstanceOf(StorageBusyError)
      expect((errBoard as Error).message).toBe('Can’t reach Yuriful. Changes stay in this tab and save when it is back.')

      const errImg = await store.save(plainDoc('Offline image', [img.id]), t1, having(img)).catch((e: unknown) => e)
      expect(errImg).toBeInstanceOf(VaultUnreachableError)
      expect(errImg).not.toBeInstanceOf(StorageBusyError)

      const factory = new IDBFactory()
      await new IndexedDbBoardStore(factory).save(plainDoc('Browser board'), ABSENT, none)
      const outcome = await firstCopy({
        folder: 'Morning references',
        vault: new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice }),
        browser: async () => new IndexedDbBoardStore(factory),
        decode: async () => ({}),
        marks: memoryStorage(),
      })
      expect(outcome.kind).toBe('blocked')
      if (outcome.kind === 'blocked') {
        expect(outcome.message).toBe(
          'Your board could not be copied to Morning references: Can’t reach Yuriful. Nothing was changed. Reload to try again.',
        )
      }
    })
  })

  it('W8: a server failure that is not a refused write still answers 500 internal and is treated as VaultUnreachableError (possibly written)', async () => {
    await withNamedVault('Morning references', async (harness) => {
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      const A = plainDoc('A')
      const tA = await store.save(A, ABSENT, none)

      const realReadFileSync = fs.readFileSync
      const boardPath = firstBoardFilePath(harness.folder)!
      let failOnce = true
      fs.readFileSync = ((...args: unknown[]) => {
        const p = args[0]
        if (failOnce && typeof p === 'string' && path.resolve(p) === path.resolve(boardPath)) {
          failOnce = false
          throw new Error('unexpected internal bug')
        }
        return (realReadFileSync as (...a: unknown[]) => unknown)(...args)
      }) as typeof fs.readFileSync

      try {
        // Raw HTTP check: not a refused write, so status 500 with error 'internal' (not 507 cannot-write).
        const raw = await postSaveRaw(harness, buildWholeSaveRequest(stateOf(plainDoc('Fault raw')), revOf(tA), harness.device, 'b-w8'))
        expect(raw.status).toBe(500)
        expect(raw.json).toMatchObject({ ok: false, error: 'internal' })

        // Through HttpBoardStore: rejects with VaultUnreachableError (not StorageBusyError) and records the rev as possibly written.
        failOnce = true
        const err = await store.save(plainDoc('Fault store'), tA, none).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(VaultUnreachableError)
        expect(err).not.toBeInstanceOf(StorageBusyError)
      } finally {
        fs.readFileSync = realReadFileSync
      }

      // Rule 19 still applies to an unexpected 500: the next save names the uncertain revision in `mine` and sends `text`.
      const seen = watchFetch()
      await store.save(plainDoc('After fault'), tA, none)
      const saveReq = seen.find((r) => r.url.endsWith('/save'))
      expect(saveReq?.body?.mine).toHaveLength(1)
      expect(typeof saveReq?.body?.text).toBe('string')
    })
  })

  it('W8: a refused write to the history folder after the board file is in place still succeeds as before (rule 21)', async () => {
    await withNamedVault('Morning references', async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Before history refusal'), ABSENT, none)
      const historyDir = path.join(harness.folder, '.yuriful', 'local', harness.device, 'history')
      const errLog = vi.spyOn(console, 'error').mockImplementation(() => {})

      for (const [code, title] of [
        ['ENOSPC', 'Saved despite full history'],
        ['EACCES', 'Saved despite locked history'],
      ] as const) {
        const release = fakeRefusingWrites(historyDir, code)
        try {
          const base = (await store.load())!.token
          const next = await store.save(plainDoc(title), base, none)
          expect(next.kind).toBe('rev')
          expect(tokensMatch(next, t1)).toBe(false)
          expect((await harness.store().load())?.doc.title).toBe(title)
        } finally {
          await release()
        }
      }
      errLog.mockRestore()
    })
  })
})
