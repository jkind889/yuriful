// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import { boardStateEqual } from '../model/opsRules.testkit.ts'
import type { StoredAsset } from '../model/types.ts'
import { findImageFile, imageFileName } from '../model/vaultNames.ts'
import { ABSENT, StorageBusyError, tokensMatch } from './boardStore.ts'
import type { LoadedBoard } from './boardStore.ts'
import { describeBoardStoreContract } from './boardStoreContract.testkit.ts'
import type { StorePlace, StoreSubject } from './boardStoreContract.testkit.ts'
import { startVault } from './testing/vaultHarness.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import {
  createTempVaultDir,
  fingerprintVault,
  firstBoardFilePath,
  having,
  holdFile,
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
          const release = holdFile(boardPath)
          cleanups.push(release)
          return release
        },
      },
      fingerprint: async (opts) => fingerprintVault(harness.folder, opts?.allowNewAssets),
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

describe('VaultBoardStore: rule 15, 16, 17 (atomic writes and held board file)', () => {
  it('rule 17: with the board file held, a save fails as StorageBusyError after no more than about three seconds and writes nothing', async () => {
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

        release = holdFile(boardPath!)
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
  }, 15_000)

  it('rule 17: with the board file held for half a second and then released, the same save succeeds without the caller retrying', async () => {
    let release: (() => Promise<void>) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await withVault('yuriful-rule17-retry-', undefined, async (harness) => {
        const store = harness.store()
        const a1 = makeAsset('a1', 'cover.png', 'image/png', 1)
        const t1 = await store.save(plainDoc('Initial', ['a1']), ABSENT, having(a1))

        const boardPath = firstBoardFilePath(harness.folder)
        expect(boardPath).not.toBeNull()
        release = holdFile(boardPath!)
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
  }, 15_000)

  it('rules 12, 15, 16: a normal save stores exact image bytes in assets/, writes the board file cleanly, and leaves no stray temporary file', async () => {
    await withVault('yuriful-rule15-16-', undefined, async (harness) => {
      const store = harness.store()
      const a1 = makeAsset('img00001abc', 'moodboard: final?.png', 'image/png', 11, 256)
      const doc = plainDoc('Studio board', [a1.id])
      await store.save(doc, ABSENT, having(a1))

      const boardEntries = listDirEntries(path.join(harness.folder, 'boards'))
      expect(boardEntries).toHaveLength(1)
      expect(boardEntries[0]!.endsWith('.board.jsonl')).toBe(true)

      const rawBoard = fs.readFileSync(path.join(harness.folder, 'boards', boardEntries[0]!), 'utf8')
      const parsed = readBoardFile(rawBoard)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) expect(boardStateEqual(parsed.board, doc)).toBe(true)

      const assetEntries = listDirEntries(path.join(harness.folder, 'assets'))
      const expectedFile = imageFileName(a1)
      expect(assetEntries).toContain(expectedFile)
      expect(findImageFile(a1.id, assetEntries)).toBe(expectedFile)
      const onDisk = fs.readFileSync(path.join(harness.folder, 'assets', expectedFile))
      expect(onDisk.equals(Buffer.from(a1.bytes))).toBe(true)
    })
  })
})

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

function expectExactAssetFiles(disk: Map<string, Buffer>, expected: readonly StoredAsset[]): void {
  expect(disk.size).toBe(expected.length)
  const remaining = [...disk.values()]
  for (const asset of expected) {
    const want = Buffer.from(asset.bytes)
    const idx = remaining.findIndex((buf) => buf.equals(want))
    expect(idx, `assets/ holds a file with exact bytes of "${asset.id}"`).toBeGreaterThanOrEqual(0)
    remaining.splice(idx, 1)
  }
}

describe('VaultBoardStore: rules 13, 15, 22g (distinct image bytes across shared 8-char id prefixes)', () => {
  const red = makeAsset('3f2a9c1e-6000-4000-8000-000000000000', 'red.png', 'image/png', 11, 4_096)
  const blue = makeAsset('3f2a9c1e-7000-4000-8000-000000000000', 'blue.png', 'image/png', 29, 4_352)
  const green = makeAsset('3f2a9c1e-8000-4000-8000-000000000000', 'green.png', 'image/png', 47, 4_608)
  const ctrlA = makeAsset('11111111-aaaa-4000-8000-000000000001', 'alpha.png', 'image/png', 61, 4_096)
  const ctrlB = makeAsset('99999999-bbbb-4000-8000-000000000002', 'beta.png', 'image/png', 83, 4_352)

  it('rules 13, 15, 22g: shared 8-char id prefix (red then blue) loads each image as itself and leaves the red file untouched', async () => {
    await withVault('yuriful-prefix-red-blue-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Red only', [red.id]), ABSENT, having(red))

      const afterRed = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterRed, [red])
      const [redFile, redBytes] = [...afterRed.entries()][0]!

      await store.save(plainDoc('Red and blue', [red.id, blue.id]), t1, having(red, blue))

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [red, blue])

      const afterBoth = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterBoth, [red, blue])
      expect(afterBoth.get(redFile)?.equals(redBytes)).toBe(true)
    })
  })

  it('rules 13, 15, 22g: shared 8-char id prefix in reverse order (blue then red) loads each image as itself and leaves the blue file untouched', async () => {
    await withVault('yuriful-prefix-blue-red-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Blue only', [blue.id]), ABSENT, having(blue))

      const afterBlue = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterBlue, [blue])
      const [blueFile, blueBytes] = [...afterBlue.entries()][0]!

      await store.save(plainDoc('Blue and red', [blue.id, red.id]), t1, having(blue, red))

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [blue, red])

      const afterBoth = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterBoth, [blue, red])
      expect(afterBoth.get(blueFile)?.equals(blueBytes)).toBe(true)
    })
  })

  it('rules 13, 15, 22g: shared 8-char id prefix (red and blue) added in one save on a new vault loads both as themselves', async () => {
    await withVault('yuriful-prefix-one-save-', undefined, async (harness) => {
      await harness.store().save(plainDoc('Both at once', [red.id, blue.id]), ABSENT, having(red, blue))

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [red, blue])

      const onDisk = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(onDisk, [red, blue])
    })
  })

  it('rules 13, 15, 22g: three images sharing an 8-char id prefix added one save at a time each load as themselves with three files', async () => {
    await withVault('yuriful-prefix-three-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('One', [red.id]), ABSENT, having(red))
      const afterOne = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterOne, [red])
      const [redFile, redBytes] = [...afterOne.entries()][0]!

      const t2 = await store.save(plainDoc('Two', [red.id, blue.id]), t1, having(red, blue))
      const afterTwo = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterTwo, [red, blue])
      expect(afterTwo.get(redFile)?.equals(redBytes)).toBe(true)
      const [blueFile, blueBytes] = [...afterTwo.entries()].find(([name]) => name !== redFile)!

      await store.save(plainDoc('Three', [red.id, blue.id, green.id]), t2, having(red, blue, green))

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [red, blue, green])

      const afterThree = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterThree, [red, blue, green])
      expect(afterThree.get(redFile)?.equals(redBytes)).toBe(true)
      expect(afterThree.get(blueFile)?.equals(blueBytes)).toBe(true)
    })
  })

  it('rules 13, 15, 22g: deleted red stays on disk and adding blue with a shared 8-char prefix loads blue intact with no third file', async () => {
    await withVault('yuriful-prefix-delete-then-add-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Red only', [red.id]), ABSENT, having(red))
      const afterRed = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterRed, [red])
      const [redFile, redBytes] = [...afterRed.entries()][0]!

      const t2 = await store.save(plainDoc('Empty', []), t1, none)
      const afterDelete = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterDelete, [red])
      expect(afterDelete.get(redFile)?.equals(redBytes)).toBe(true)

      await store.save(plainDoc('Blue only', [blue.id]), t2, having(blue))

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [blue])

      const afterBlue = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterBlue, [red, blue])
      expect(afterBlue.get(redFile)?.equals(redBytes)).toBe(true)
      const redCopies = [...afterBlue.values()].filter((buf) => buf.equals(redBytes))
      expect(redCopies).toHaveLength(1)
    })
  })

  it('rules 13, 15, 22g: red and blue sharing an 8-char id prefix both still load as themselves after server stop and start', async () => {
    await withVault('yuriful-prefix-restart-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Red only', [red.id]), ABSENT, having(red))
      await store.save(plainDoc('Red and blue', [red.id, blue.id]), t1, having(red, blue))

      await harness.stop()
      await harness.start()

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [red, blue])

      const onDisk = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(onDisk, [red, blue])
    })
  })

  it('rules 13, 15, 22g: control with unrelated image ids loads each image as itself and leaves the first file untouched', async () => {
    await withVault('yuriful-prefix-control-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('First only', [ctrlA.id]), ABSENT, having(ctrlA))

      const afterFirst = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterFirst, [ctrlA])
      const [firstFile, firstBytes] = [...afterFirst.entries()][0]!

      await store.save(plainDoc('First and second', [ctrlA.id, ctrlB.id]), t1, having(ctrlA, ctrlB))

      const loaded = await harness.store().load()
      expectLoadedAssetBytes(loaded, [ctrlA, ctrlB])

      const afterBoth = readAssetsOnDisk(harness.folder)
      expectExactAssetFiles(afterBoth, [ctrlA, ctrlB])
      expect(afterBoth.get(firstFile)?.equals(firstBytes)).toBe(true)
    })
  })
})
