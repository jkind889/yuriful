// @vitest-environment node
/// <reference types="node" />
/**
 * An image loaded from a folder is named after its file without the id (rules N1 to N6 of the fix
 * "Restore vault image names"), against the real vault server. Loading and saving again, whole or as
 * changes, from a tab that holds the images or from one that sends them all again, leaves `assets/`
 * exactly as it was: no file gains a second id and no second file is written for an image.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BoardDoc, StoredAsset } from '../model/types.ts'
import { imageFileName } from '../model/vaultNames.ts'
import { ABSENT } from './boardStore.ts'
import type { AssetBytes, LoadedBoard } from './boardStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import { createViewStore } from './viewStore.ts'
import { makeAsset, makeEntry, plainDoc, walkFiles, withVault } from './vaultRules.testkit.ts'
import { ownBoardChoice } from './testing/vaultHarness.ts'

const LONG = 'abcdefghij'.repeat(18)
const ASSETS: StoredAsset[] = [
  makeAsset('3f2a9c1e-e1c9-a2f3-3f2a-9c1ee1c9a2f3', 'Train window.png', 'image/png', 1),
  makeAsset('51c09e7f-f7e9-0c15-51c0-9e7ff7e90c15', 'hero-ref.jpg', 'image/jpeg', 2),
  makeAsset('8b07d2aa-aa2d-70b8-8b07-d2aaaa2d70b8', '光:影?*.png', 'image/png', 3),
  makeAsset('c05a18e2-2e81-a50c-c05a-18e22e81a50c', `${LONG}.webp`, 'image/webp', 4),
  makeAsset('e2f08a15-51a8-0f2e-e2f0-8a1551a80f2e', 'nothing before.png', 'image/png', 5),
  makeAsset('77d1c2f4-4f2c-1d77-77d1-c2f44f2c1d77', 'IMG_2041.png', 'image/png', 6),
]
const [TRAIN, HERO, ODD, LONG_ONE, NOTHING, RENAMED] = ASSETS as [StoredAsset, StoredAsset, StoredAsset, StoredAsset, StoredAsset, StoredAsset]
const reduced = (id: string) => id.replace(/[^\p{L}\p{N}]/gu, '')

const assetsDir = (harness: VaultHarness) => path.join(harness.folder, 'assets')
/** Every file in `assets/`, name and bytes. */
const assetFiles = (harness: VaultHarness) => JSON.stringify(walkFiles(assetsDir(harness)).map(([rel, buf]) => [rel, buf.toString('base64')]))
const storeOn = (harness: VaultHarness) => new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: createViewStore(() => undefined), board: ownBoardChoice })
const bytesOf = (loaded: LoadedBoard): AssetBytes => (id) => loaded.assets.get(id)
const renamed = (doc: BoardDoc, title: string): BoardDoc => ({ ...doc, title })
const stateOf = (doc: BoardDoc) => ({ title: doc.title, frames: doc.frames, objects: doc.objects })

/** A folder holding a board with every image of ASSETS, two of their files renamed by hand keeping the id (N4, N5). */
async function arrange(harness: VaultHarness): Promise<BoardDoc> {
  const doc = plainDoc('Names', ASSETS.map((a) => a.id))
  await harness.store().save(doc, ABSENT, (id) => ASSETS.find((a) => a.id === id))
  const dir = assetsDir(harness)
  fs.renameSync(path.join(dir, imageFileName(NOTHING)), path.join(dir, `-${reduced(NOTHING.id)}.png`))
  fs.renameSync(path.join(dir, imageFileName(RENAMED)), path.join(dir, `my cover-${reduced(RENAMED.id)}.png`))
  return doc
}

const EXPECTED_NAMES: Array<[StoredAsset, string]> = [
  [TRAIN, 'Train window.png'], // N1, N2
  [HERO, 'hero-ref.jpg'], // N1, N2: a hyphen of the name stays
  [ODD, '光影.png'], // N3
  [LONG_ONE, `${LONG.slice(0, 60)}.webp`], // N3
  [NOTHING, 'image.png'], // N4
  [RENAMED, 'my cover.png'], // N5
]

describe('an image loaded from a folder is named after its file without the id (against the real server)', () => {
  it('N1, N3, N4, N5: the names a load gives, and none holds an id', async () => {
    await withVault('yuriful-loaded-names-', undefined, async (harness) => {
      await arrange(harness)
      const loaded = (await storeOn(harness).load())!
      for (const [asset, name] of EXPECTED_NAMES) {
        expect(loaded.assets.get(asset.id)?.name, asset.name).toBe(name)
        expect(loaded.assets.get(asset.id)?.name).not.toContain(reduced(asset.id))
      }
    })
  })

  it('N2: after stopping and starting Yuriful, a name a file can hold in full is the name it was given', async () => {
    await withVault('yuriful-loaded-names-', undefined, async (harness) => {
      await harness.store().save(plainDoc('Names', [TRAIN.id, HERO.id]), ABSENT, (id) => ASSETS.find((a) => a.id === id))
      await harness.stop()
      await harness.start()
      const loaded = (await storeOn(harness).load())!
      expect(loaded.assets.get(TRAIN.id)?.name).toBe(TRAIN.name)
      expect(loaded.assets.get(HERO.id)?.name).toBe(HERO.name)
    })
  })

  it('N6: loaded and saved whole, by the tab that loaded it, leaves assets/ the same, byte for byte and name for name', async () => {
    await withVault('yuriful-loaded-names-', undefined, async (harness) => {
      await arrange(harness)
      const before = assetFiles(harness)
      const store = storeOn(harness)
      const loaded = (await store.load())!
      await store.save(renamed(loaded.doc, 'Names, saved whole'), loaded.token, bytesOf(loaded))
      expect(assetFiles(harness)).toBe(before)
      const again = (await storeOn(harness).load())!
      expect(again.doc.title).toBe('Names, saved whole')
      for (const [asset, name] of EXPECTED_NAMES) expect(again.assets.get(asset.id)?.name).toBe(name)
    })
  })

  it('N6: loaded and saved as changes leaves assets/ the same', async () => {
    await withVault('yuriful-loaded-names-', undefined, async (harness) => {
      await arrange(harness)
      const before = assetFiles(harness)
      const store = storeOn(harness)
      const loaded = (await store.load())!
      const next = renamed(loaded.doc, 'Names, saved as changes')
      await store.save(next, loaded.token, bytesOf(loaded), makeEntry(stateOf(loaded.doc), stateOf(next), loaded.token, harness.device))
      expect(assetFiles(harness)).toBe(before)
      const again = (await storeOn(harness).load())!
      expect(again.doc.title).toBe('Names, saved as changes')
      for (const [asset, name] of EXPECTED_NAMES) expect(again.assets.get(asset.id)?.name).toBe(name)
    })
  })

  it('N6: every loaded image sent to the server again under its loaded name is found by its id; nothing new is written', async () => {
    await withVault('yuriful-loaded-names-', undefined, async (harness) => {
      await arrange(harness)
      const before = assetFiles(harness)
      const loaded = (await storeOn(harness).load())!
      // A tab that never loaded these images holds none of them, so it sends each one, named as loaded, before its save.
      const sends: string[] = []
      const realFetch = globalThis.fetch
      globalThis.fetch = (input, init) => {
        if (String(input).includes('/api/assets/') && init?.method === 'PUT') sends.push(String(input))
        return realFetch(input, init)
      }
      try {
        await storeOn(harness).save(renamed(loaded.doc, 'Names, sent again'), loaded.token, bytesOf(loaded))
      } finally {
        globalThis.fetch = realFetch
      }
      expect(sends.length).toBe(ASSETS.length)
      expect(assetFiles(harness)).toBe(before)
      const again = (await storeOn(harness).load())!
      expect(again.doc.title).toBe('Names, sent again')
      for (const [asset, name] of EXPECTED_NAMES) expect(again.assets.get(asset.id)?.name).toBe(name)
    })
  })
})
