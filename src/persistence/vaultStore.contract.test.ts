// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import { boardStateEqual } from '../model/opsRules.testkit.ts'
import { findImageFile, imageFileName } from '../model/vaultNames.ts'
import { ABSENT, StorageBusyError, tokensMatch } from './boardStore.ts'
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
