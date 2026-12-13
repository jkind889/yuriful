// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import { boardStateEqual } from '../model/opsRules.testkit.ts'
import type { StoredAsset } from '../model/types.ts'
import { findImageFile, idPartOf, imageFileName } from '../model/vaultNames.ts'
import {
  ABSENT,
  BoardConflictError,
  MissingAssetError,
  StorageBusyError,
  UnstorableBoardError,
  tokensMatch,
} from './boardStore.ts'
import type { LoadedBoard } from './boardStore.ts'
import { describeBoardStoreContract } from './boardStoreContract.testkit.ts'
import { expectReadingMatchesCommand } from './readingFiles.testkit.ts'
import type { StorePlace, StoreSubject } from './boardStoreContract.testkit.ts'
import { ownBoardFiles } from './testing/otherBoards.ts'
import { startVault } from './testing/vaultHarness.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import {
  createTempVaultDir,
  delay,
  fakeHoldByRefusingRename,
  fingerprintVault,
  firstBoardFilePath,
  having,
  holdFile,
  listBoardsDirEntries,
  listDirEntries,
  makeAsset,
  none,
  plainDoc,
  removeDirQuietly,
  walkFiles,
  withVault,
} from './vaultRules.testkit.ts'

function boardFileOrDefault(folder: string, fallbackName: string): string {
  const existing = firstBoardFilePath(folder)
  if (existing) return existing
  const boardsDir = path.join(folder, 'boards')
  fs.mkdirSync(boardsDir, { recursive: true })
  return path.join(boardsDir, fallbackName)
}

const vaultSubject: StoreSubject = {
  name: 'VaultBoardStore',
  differs: {
    keepsUnusedImages: true,
    namesBecomeFileNames: true,
    holdBlocksOnlyWrites: true,
    viewNotStored: true,
    newBoardsApart: true,
  },
  async create(): Promise<StorePlace> {
    const folder = createTempVaultDir('yuriful-vault-contract-')
    let harness: VaultHarness
    try {
      harness = await startVault(folder)
    } catch (err) {
      removeDirQuietly(folder)
      throw err
    }
    const cleanups: Array<() => Promise<void>> = []

    return {
      open: () => harness.store(),
      boards: () => ownBoardFiles(harness.folder).map((file) => harness.store(file)),
      arrange: {
        newerBuild: async () => {
          const target = boardFileOrDefault(harness.folder, 'Future board.board.jsonl')
          const firstLine = JSON.stringify({
            yuriful: 'board',
            format: 2,
            id: 'future-board',
            savedBy: 'future-device',
            title: 'Future board',
          })
          fs.writeFileSync(target, `${firstLine}\n`, 'utf8')
        },
        unreadable: async () => {
          const target = boardFileOrDefault(harness.folder, 'Corrupt.board.jsonl')
          fs.writeFileSync(target, 'this is not a board file {{{{\n', 'utf8')
        },
        dropImageBytes: async (assetId: string) => {
          const assetsDir = path.join(harness.folder, 'assets')
          const matched = findImageFile(assetId, listDirEntries(assetsDir))
          if (!matched) throw new Error(`Expected image file for asset "${assetId}" in ${assetsDir}`)
          fs.unlinkSync(path.join(assetsDir, matched))
        },
        hold: async () => {
          const boardPath = firstBoardFilePath(harness.folder)
          if (!boardPath) throw new Error(`Expected a board file to hold in ${harness.folder}`)
          const release = fakeHoldByRefusingRename(boardPath)
          cleanups.push(release)
          return release
        },
      },
      fingerprint: async (opts) => fingerprintVault(harness.folder, opts?.allowNewAssets, { readingFiles: !opts?.besideReadingFiles }),
      restart: async () => {
        await harness.stop()
        await harness.start()
      },
      dispose: async () => {
        for (const release of cleanups.splice(0)) await release()
        try {
          await harness.stop()
        } finally {
          removeDirQuietly(folder)
        }
      },
    }
  },
}

describeBoardStoreContract(vaultSubject)

async function saveFailsBusyWithinThreeSecondsWritingNothing(hold: (boardPath: string) => () => Promise<void>): Promise<void> {
  let release: (() => Promise<void>) | undefined
  try {
    await withVault('yuriful-rule17-busy-', undefined, async (harness) => {
      const store = harness.store()
      const a1 = makeAsset('a1', 'cover.png', 'image/png', 1)
      const initial = plainDoc('Initial', ['a1'])
      const t1 = await store.save(initial, ABSENT, having(a1))

      const boardPath = firstBoardFilePath(harness.folder)
      expect(boardPath).not.toBeNull()
      const before = fingerprintVault(harness.folder)

      release = hold(boardPath!)
      const started = Date.now()
      await expect(store.save(plainDoc('Blocked save', ['a1']), t1, none)).rejects.toBeInstanceOf(StorageBusyError)
      const elapsed = Date.now() - started

      await release()
      release = undefined

      expect(elapsed).toBeLessThanOrEqual(3500)
      expect(fingerprintVault(harness.folder)).toBe(before)
      const loaded = await store.load()
      expect(loaded?.doc.title).toBe('Initial')
      expect(tokensMatch(loaded!.token, t1)).toBe(true)
    })
  } finally {
    if (release) await release()
  }
}

async function saveSucceedsAfterHalfSecondHoldWithoutRetrying(hold: (boardPath: string) => () => Promise<void>): Promise<void> {
  let release: (() => Promise<void>) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await withVault('yuriful-rule17-retry-', undefined, async (harness) => {
      const store = harness.store()
      const a1 = makeAsset('a1', 'cover.png', 'image/png', 1)
      const t1 = await store.save(plainDoc('Initial', ['a1']), ABSENT, having(a1))

      const boardPath = firstBoardFilePath(harness.folder)
      expect(boardPath).not.toBeNull()
      release = hold(boardPath!)
      const releaseHandle = release
      timer = setTimeout(() => {
        void releaseHandle()
      }, 500)

      const updated = plainDoc('Saved after brief hold', ['a1'])
      const t2 = await store.save(updated, t1, none)
      expect(tokensMatch(t2, t1)).toBe(false)

      const loaded = await store.load()
      expect(loaded?.doc.title).toBe('Saved after brief hold')
      expect(tokensMatch(loaded!.token, t2)).toBe(true)
    })
  } finally {
    if (timer) clearTimeout(timer)
    if (release) await release()
  }
}

describe('VaultBoardStore: rule 15, 16, 17 (atomic writes and held board file)', () => {
  // The stand-in refuses replacing the board file as Windows does for a held file, so these run on every system.
  it('rule 17: with the board file held, a save fails as StorageBusyError after no more than about three seconds and writes nothing (stand-in for a held file, every system)', async () => {
    await saveFailsBusyWithinThreeSecondsWritingNothing(fakeHoldByRefusingRename)
  }, 15_000)

  it('rule 17: with the board file held for half a second and then released, the same save succeeds without the caller retrying (stand-in for a held file, every system)', async () => {
    await saveSucceedsAfterHalfSecondHoldWithoutRetrying(fakeHoldByRefusingRename)
  }, 15_000)

  // A real second handle on the board file: only Windows refuses the replacement while it is open.
  it('rule 17: with the board file held, a save fails as StorageBusyError after no more than about three seconds and writes nothing', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows refuses to replace a file another program holds open')
    await saveFailsBusyWithinThreeSecondsWritingNothing(holdFile)
  }, 15_000)

  it('rule 17: with the board file held for half a second and then released, the same save succeeds without the caller retrying', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows refuses to replace a file another program holds open')
    await saveSucceedsAfterHalfSecondHoldWithoutRetrying(holdFile)
  }, 15_000)

  it('rules 12, 15, 16: a normal save stores exact image bytes in assets/ under its whole-id name, writes the board file cleanly, and leaves no stray temporary file', async () => {
    await withVault('yuriful-rule15-16-', undefined, async (harness) => {
      const store = harness.store()
      const a1 = makeAsset('img00001abc', 'moodboard: final?.png', 'image/png', 11, 256)
      const doc = plainDoc('Studio board', [a1.id])
      await store.save(doc, ABSENT, having(a1))

      // The board file and its reading file (Slice 4, step 4c), and nothing else.
      const boardEntries = listBoardsDirEntries(harness.folder)
      expect(boardEntries).toEqual(['Studio board.board.jsonl', 'Studio board.md'])

      const rawBoard = fs.readFileSync(path.join(harness.folder, 'boards', boardEntries[0]!), 'utf8')
      const parsed = readBoardFile(rawBoard)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) expect(boardStateEqual(parsed.board, doc)).toBe(true)

      const assetEntries = listDirEntries(path.join(harness.folder, 'assets'))
      const expectedFile = 'moodboard final-img00001abc.png'
      expect(imageFileName(a1)).toBe(expectedFile)
      expect(assetEntries).toContain(expectedFile)
      expect(findImageFile(a1.id, assetEntries)).toBe(expectedFile)
      const onDisk = fs.readFileSync(path.join(harness.folder, 'assets', expectedFile))
      expect(onDisk.equals(Buffer.from(a1.bytes))).toBe(true)
    })
  })
})

describe('fakeHoldByRefusingRename: the stand-in for a held file that the tests above use on every system', { tags: ['base-only'] }, () => {
  const inTempDir = (run: (dir: string) => Promise<void>) => async () => {
    const dir = createTempVaultDir('yuriful-fake-hold-')
    try {
      await run(dir)
    } finally {
      removeDirQuietly(dir)
    }
  }

  it('refuses replacing that one file with EBUSY as Windows does, keeps it readable, and lets every other rename through', inTempDir(async (dir) => {
    const held = path.join(dir, 'board')
    const other = path.join(dir, 'other')
    fs.writeFileSync(held, 'old')
    fs.writeFileSync(path.join(dir, 'temp'), 'new')
    fs.writeFileSync(path.join(dir, 'temp2'), 'new2')
    const release = fakeHoldByRefusingRename(held)
    try {
      let thrown: unknown
      try {
        fs.renameSync(path.join(dir, 'temp'), held)
      } catch (e) {
        thrown = e
      }
      expect(thrown).toBeInstanceOf(Error)
      expect(thrown).toMatchObject({ code: 'EBUSY', syscall: 'rename' })
      expect(fs.readFileSync(held, 'utf8')).toBe('old')
      expect(fs.readFileSync(path.join(dir, 'temp'), 'utf8')).toBe('new')

      fs.renameSync(path.join(dir, 'temp2'), other)
      expect(fs.readFileSync(other, 'utf8')).toBe('new2')
    } finally {
      await release()
    }
  }))

  it('puts the real fs.renameSync back on release, only once every fake hold on the file is released, and a second release is harmless', inTempDir(async (dir) => {
    const real = fs.renameSync
    const held = path.join(dir, 'board')
    fs.writeFileSync(held, 'old')
    fs.writeFileSync(path.join(dir, 'temp'), 'new')
    const first = fakeHoldByRefusingRename(held)
    const second = fakeHoldByRefusingRename(held)
    try {
      expect(fs.renameSync).not.toBe(real)
      await first()
      await first()
      expect(() => fs.renameSync(path.join(dir, 'temp'), held)).toThrow(expect.objectContaining({ code: 'EBUSY' }))
    } finally {
      await first()
      await second()
    }
    expect(fs.renameSync).toBe(real)
    fs.renameSync(path.join(dir, 'temp'), held)
    expect(fs.readFileSync(held, 'utf8')).toBe('new')
  }))
})

const reducedId = (id: string): string => id.replace(/[^\p{L}\p{N}]/gu, '')

function readAssetsOnDisk(folder: string): Map<string, Buffer> {
  return new Map(walkFiles(path.join(folder, 'assets')))
}

function expectLoadedAssetBytes(loaded: LoadedBoard | null, expected: readonly StoredAsset[]): void {
  expect(loaded).not.toBeNull()
  for (const asset of expected) {
    const actual = loaded!.assets.get(asset.id)
    expect(actual, `loaded asset "${asset.id}"`).toBeDefined()
    expect(Buffer.from(actual!.bytes).equals(Buffer.from(asset.bytes)), `exact bytes for "${asset.id}"`).toBe(true)
  }
}

function expectWholeIdAssetFiles(disk: Map<string, Buffer>, expected: readonly StoredAsset[]): void {
  expect(disk.size).toBe(expected.length)
  for (const asset of expected) {
    const wantFile = imageFileName(asset)
    expect(idPartOf(wantFile), `whole id part for "${asset.id}"`).toBe(reducedId(asset.id))
    const actual = disk.get(wantFile)
    expect(actual, `assets/ holds whole-id file "${wantFile}"`).toBeDefined()
    expect(actual!.equals(Buffer.from(asset.bytes)), `exact bytes in "${wantFile}"`).toBe(true)
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('VaultBoardStore: rule 12 (whole id in image names, rules 1 to 7)', () => {
  const red = makeAsset('3f2a9c1e-6000-4000-8000-000000000000', 'red.png', 'image/png', 11, 4_096)
  const blue = makeAsset('3f2a9c1e-7000-4000-8000-000000000000', 'blue.png', 'image/png', 29, 4_352)
  // Shares the first nine characters (`3f2a9c1e6`) with `red`.
  const blue9 = makeAsset('3f2a9c1e-6100-4000-8000-000000000000', 'blue9.png', 'image/png', 47, 4_608)
  // Share their first 31 characters.
  const twin1 = makeAsset('3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e21', 'twin1.png', 'image/png', 61, 4_096)
  const twin2 = makeAsset('3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e22', 'twin2.png', 'image/png', 73, 4_352)
  const kept = makeAsset('11111111-aaaa-4000-8000-000000000001', 'kept.png', 'image/png', 83, 4_096)

  it('rule 12 (rules 1, 2): two images sharing their first eight characters (red then blue), across a server restart, each load with exact bytes and carry whole ids in assets/', async () => {
    await withVault('yuriful-wholeid-red-blue-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Red only', [red.id]), ABSENT, having(red))
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [red])

      await store.save(plainDoc('Red and blue', [red.id, blue.id]), t1, having(red, blue))
      expectLoadedAssetBytes(await harness.store().load(), [red, blue])

      await harness.stop()
      await harness.start()

      const afterRestart = await harness.store().load()
      expectLoadedAssetBytes(afterRestart, [red, blue])
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [red, blue])
    })
  })

  it('rule 12 (rules 1, 2): two images sharing their first eight characters in reverse order (blue then red), across a server restart, each load with exact bytes and carry whole ids in assets/', async () => {
    await withVault('yuriful-wholeid-blue-red-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Blue only', [blue.id]), ABSENT, having(blue))
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [blue])

      await store.save(plainDoc('Blue and red', [blue.id, red.id]), t1, having(blue, red))
      expectLoadedAssetBytes(await harness.store().load(), [blue, red])

      await harness.stop()
      await harness.start()

      const afterRestart = await harness.store().load()
      expectLoadedAssetBytes(afterRestart, [blue, red])
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [blue, red])
    })
  })

  it('rule 12 (rules 1, 2, 5, re-review sequence a): an image removed, server restarted, a colliding image added and removed, and the first restored loads the first with its own bytes', async () => {
    await withVault('yuriful-wholeid-seq-a-', undefined, async (harness) => {
      const store1 = harness.store()
      const t1 = await store1.save(plainDoc('Red only', [red.id]), ABSENT, having(red))
      const t2 = await store1.save(plainDoc('Red removed', []), t1, none)
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [red])

      await harness.stop()
      await harness.start()

      const store2 = harness.store()
      const loadedEmpty = await store2.load()
      expect(loadedEmpty).not.toBeNull()
      expect(tokensMatch(loadedEmpty!.token, t2)).toBe(true)

      const t3 = await store2.save(plainDoc('Colliding added', [blue9.id]), loadedEmpty!.token, having(blue9))
      const t4 = await store2.save(plainDoc('Colliding removed', []), t3, none)

      // Restore the first image (as undo does): its file is still in assets/ (rule 13).
      await store2.save(plainDoc('Red restored', [red.id]), t4, none)

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [red])
      expect(loaded!.assets.has(blue9.id)).toBe(false)
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [red, blue9])
    })
  })

  it('rule 12 (rules 1, 2, re-review sequence b): two stores each uploading a different colliding image before either saves end with every image loading as itself', async () => {
    await withVault('yuriful-wholeid-seq-b-', undefined, async (harness) => {
      const t1 = await harness.store().save(plainDoc('Base', []), ABSENT, none)
      const storeA = harness.store()
      const storeB = harness.store()
      await storeA.load()
      await storeB.load()

      const realFetch = globalThis.fetch
      const redUploaded = deferred()
      const blueUploaded = deferred()
      const redCommitted = deferred()
      let redPutDone = false
      let bluePutDone = false
      const redPath = `/api/assets/${encodeURIComponent(red.id)}`
      const bluePath = `/api/assets/${encodeURIComponent(blue9.id)}`

      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
        const bodyText = typeof init?.body === 'string' ? init.body : ''

        if (method === 'PUT' && url.includes(redPath)) {
          try {
            const res = await realFetch(input, init)
            redPutDone = true
            return res
          } finally {
            redUploaded.resolve()
          }
        }
        if (method === 'PUT' && url.includes(bluePath)) {
          await Promise.race([redUploaded.promise, delay(2_000)])
          try {
            const res = await realFetch(input, init)
            bluePutDone = true
            return res
          } finally {
            blueUploaded.resolve()
          }
        }
        // Hold each store's committing POST /api/save until both colliding PUTs have finished.
        if (method === 'POST' && url.endsWith('/save') && bodyText.includes(red.id) && redPutDone) {
          await Promise.race([blueUploaded.promise, delay(2_000)])
          try {
            return await realFetch(input, init)
          } finally {
            redCommitted.resolve()
          }
        }
        if (method === 'POST' && url.endsWith('/save') && bodyText.includes(blue9.id) && bluePutDone) {
          await Promise.race([redCommitted.promise, delay(2_000)])
          return realFetch(input, init)
        }
        return realFetch(input, init)
      })

      let resA: PromiseSettledResult<unknown>
      let resB: PromiseSettledResult<unknown>
      try {
        ;[resA, resB] = await Promise.allSettled([
          storeA.save(plainDoc('Store A red', [red.id]), t1, having(red)),
          storeB.save(plainDoc('Store B blue', [blue9.id]), t1, having(blue9)),
        ])
      } finally {
        spy.mockRestore()
      }

      expect(redPutDone, 'storeA uploaded red before committing').toBe(true)
      expect(bluePutDone, 'storeB uploaded blue9 before committing').toBe(true)
      expect(resA.status).toBe('fulfilled')
      expect(resB.status).toBe('rejected')
      if (resB.status === 'rejected') expect(resB.reason).toBeInstanceOf(BoardConflictError)

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [red])
      expect(loaded!.assets.has(blue9.id)).toBe(false)
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [red, blue9])

      // Both uploaded files remain intact and load as themselves when referenced together.
      await harness.store().save(plainDoc('Both together', [red.id, blue9.id]), loaded!.token, none)
      expectLoadedAssetBytes(await harness.store().load(), [red, blue9])
    })
  })

  it('rule 12 (rules 1, 2, re-review sequence c): a store saving without having loaded, beside an unused file sharing eight characters, never takes that file and loads the new image as itself', async () => {
    await withVault('yuriful-wholeid-seq-c-', undefined, async (harness) => {
      const store1 = harness.store()
      const t1 = await store1.save(plainDoc('Kept and red', [kept.id, red.id]), ABSENT, having(kept, red))
      const t2 = await store1.save(plainDoc('Kept only', [kept.id]), t1, none)
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [kept, red])

      // Without bytes for `blue`, a fresh store that has not loaded is refused (never takes unused `red`).
      const beforeRefusal = fingerprintVault(harness.folder)
      await expect(harness.store().save(plainDoc('Missing blue', [kept.id, blue.id]), t2, none)).rejects.toBeInstanceOf(MissingAssetError)
      expect(fingerprintVault(harness.folder)).toBe(beforeRefusal)

      // Supplying only the new image `blue` (not already-stored `kept`) from a store that has not loaded
      // writes `blue`'s whole-id file and loads both `kept` and `blue` as themselves.
      await harness.store().save(plainDoc('Kept and blue', [kept.id, blue.id]), t2, having(blue))

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [kept, blue])
      expect(loaded!.assets.has(red.id)).toBe(false)
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [kept, red, blue])
    })
  })

  it('rule 12 (rules 2, 22g, 24): deleting one colliding image file from assets/ makes only that image missing on load while leaving the other untouched', async () => {
    await withVault('yuriful-wholeid-missing-', undefined, async (harness) => {
      const doc = plainDoc('Thirty-one shared chars', [twin1.id, twin2.id])
      await harness.store().save(doc, ABSENT, having(twin1, twin2))
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [twin1, twin2])

      const assetsDir = path.join(harness.folder, 'assets')
      const file1 = imageFileName(twin1)
      const file2 = imageFileName(twin2)
      const path1 = path.join(assetsDir, file1)
      const path2 = path.join(assetsDir, file2)
      const bytes1 = fs.readFileSync(path1)
      const bytes2 = fs.readFileSync(path2)

      // Delete the second image's file: second is missing, first stays intact, load writes nothing but the
      // board's reading file, which now names the image as missing (Slice 4, step 4c, point 4).
      fs.unlinkSync(path2)
      const beforeFirstLoad = fingerprintVault(harness.folder, undefined, { readingFiles: false })
      const loadedWithout2 = await harness.store().load()
      expect(loadedWithout2).not.toBeNull()
      expect(boardStateEqual(loadedWithout2!.doc, doc)).toBe(true)
      expect(loadedWithout2!.assets.has(twin2.id)).toBe(false)
      expectLoadedAssetBytes(loadedWithout2, [twin1])
      expect(fingerprintVault(harness.folder, undefined, { readingFiles: false })).toBe(beforeFirstLoad)
      expect(await expectReadingMatchesCommand(harness.folder, 'Thirty-one shared chars.board.jsonl')).toContain('*(image: file missing)*')

      // Restore second, delete first: first is missing, second stays intact.
      fs.writeFileSync(path2, bytes2)
      fs.unlinkSync(path1)
      const beforeSecondLoad = fingerprintVault(harness.folder, undefined, { readingFiles: false })
      const loadedWithout1 = await harness.store().load()
      expect(loadedWithout1).not.toBeNull()
      expect(boardStateEqual(loadedWithout1!.doc, doc)).toBe(true)
      expect(loadedWithout1!.assets.has(twin1.id)).toBe(false)
      expectLoadedAssetBytes(loadedWithout1, [twin2])
      expect(fingerprintVault(harness.folder, undefined, { readingFiles: false })).toBe(beforeSecondLoad)
      await expectReadingMatchesCommand(harness.folder, 'Thirty-one shared chars.board.jsonl')

      // Restore first: both load with their own bytes again.
      fs.writeFileSync(path1, bytes1)
      expectLoadedAssetBytes(await harness.store().load(), [twin1, twin2])
    })
  })

  it('rule 12 (rule 5): saving a board that names an image whose file is already there writes no second file and leaves that file’s bytes as they were', async () => {
    await withVault('yuriful-wholeid-rule5-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Original red', [red.id]), ABSENT, having(red))
      const originalFile = imageFileName(red)
      const originalBytes = Buffer.from(red.bytes)
      expectWholeIdAssetFiles(readAssetsOnDisk(harness.folder), [red])

      // Still on the board: a fresh store supplying different bytes and name writes no second file and keeps original bytes.
      const replacement1 = makeAsset(red.id, 'different-name.png', 'image/png', 99, 2_048)
      const t2 = await harness.store().save(plainDoc('Still red', [red.id]), t1, having(replacement1))
      const afterStillOn = readAssetsOnDisk(harness.folder)
      expect(afterStillOn.size).toBe(1)
      expect(afterStillOn.get(originalFile)?.equals(originalBytes)).toBe(true)
      expectLoadedAssetBytes(await harness.store().load(), [red])

      // Removed from the board and renamed on disk (keeping its whole id): saving a board naming `red.id`
      // with different bytes still writes no second file and leaves that file's bytes untouched.
      const t3 = await harness.store().save(plainDoc('Removed red', []), t2, none)
      const assetsDir = path.join(harness.folder, 'assets')
      const renamedFile = `custom-title-${reducedId(red.id)}.png`
      fs.renameSync(path.join(assetsDir, originalFile), path.join(assetsDir, renamedFile))

      const replacement2 = makeAsset(red.id, 'second-copy.png', 'image/png', 105, 1_024)
      await harness.store().save(plainDoc('Back to red', [red.id]), t3, having(replacement2))

      const afterRestore = readAssetsOnDisk(harness.folder)
      expect(afterRestore.size).toBe(1)
      expect(afterRestore.get(renamedFile)?.equals(originalBytes)).toBe(true)
      expectLoadedAssetBytes(await harness.store().load(), [red])
    })
  })

  it('rule 12 (rule 6): a board naming two images whose ids have the same letters and digits, or an image whose id has no letter or digit, is refused with nothing written', async () => {
    await withVault('yuriful-wholeid-rule6-', undefined, async (harness) => {
      const a1 = makeAsset('a1', 'one.png', 'image/png', 1, 128)
      const aDash1 = makeAsset('a-1', 'two.png', 'image/png', 2, 128)
      const uuidHyphen = makeAsset('3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f', 'u1.png', 'image/png', 3, 128)
      const uuidUnderscore = makeAsset('3f2a9c1e_4b7d_4c2a_9e1f_0a6b5c8d7e2f', 'u2.png', 'image/png', 4, 128)
      const noAlnum = makeAsset('---', 'punct.png', 'image/png', 5, 128)

      const store = harness.store()
      const beforeEmpty = fingerprintVault(harness.folder)

      // Empty vault: two ids with the same letters and digits are refused with nothing written.
      await expect(store.save(plainDoc('Same reduced short', ['a-1', 'a1']), ABSENT, having(aDash1, a1))).rejects.toBeInstanceOf(UnstorableBoardError)
      expect(fingerprintVault(harness.folder)).toBe(beforeEmpty)

      await expect(
        store.save(plainDoc('Same reduced UUID', [uuidHyphen.id, uuidUnderscore.id]), ABSENT, having(uuidHyphen, uuidUnderscore)),
      ).rejects.toBeInstanceOf(UnstorableBoardError)
      expect(fingerprintVault(harness.folder)).toBe(beforeEmpty)

      // Empty vault: an id with no letter or digit is refused with nothing written.
      await expect(store.save(plainDoc('No alnum', ['---']), ABSENT, having(noAlnum))).rejects.toBeInstanceOf(UnstorableBoardError)
      expect(fingerprintVault(harness.folder)).toBe(beforeEmpty)
      expect(await harness.store().load()).toBeNull()

      // Existing board: adding either a colliding reduced id or a punctuation-only id is refused with nothing written.
      const t1 = await store.save(plainDoc('Valid board', [a1.id]), ABSENT, having(a1))
      const beforeExisting = fingerprintVault(harness.folder)

      await expect(store.save(plainDoc('Add colliding', [a1.id, aDash1.id]), t1, having(a1, aDash1))).rejects.toBeInstanceOf(UnstorableBoardError)
      expect(fingerprintVault(harness.folder)).toBe(beforeExisting)

      await expect(store.save(plainDoc('Add no alnum', [a1.id, noAlnum.id]), t1, having(a1, noAlnum))).rejects.toBeInstanceOf(UnstorableBoardError)
      expect(fingerprintVault(harness.folder)).toBe(beforeExisting)

      expectLoadedAssetBytes(await harness.store().load(), [a1])
    })
  })

  it('rule 12 (rule 7): an eight-character file in assets/ is never read for an image whose whole id begins with those eight characters', async () => {
    await withVault('yuriful-wholeid-rule7-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Red board', [red.id]), ABSENT, having(red))
      const assetsDir = path.join(harness.folder, 'assets')
      fs.unlinkSync(path.join(assetsDir, imageFileName(red)))

      // Place an eight-character file matching only the start of `red.id`.
      const legacyFile = 'hero-ref-3f2a9c1e.png'
      fs.writeFileSync(path.join(assetsDir, legacyFile), Buffer.from(blue.bytes))

      const loaded = await harness.store().load()
      expect(loaded).not.toBeNull()
      expect(loaded!.assets.has(red.id)).toBe(false)

      // Saving without bytes for `red` must fail as missing rather than adopting the eight-character file.
      const before = fingerprintVault(harness.folder)
      await expect(harness.store().save(plainDoc('Still missing', [red.id]), t1, none)).rejects.toBeInstanceOf(MissingAssetError)
      expect(fingerprintVault(harness.folder)).toBe(before)
    })
  })
})
