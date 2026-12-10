import { describe, expect, it } from 'vitest'
import type { TestContext } from 'vitest'
import { createEmptyDoc, DEFAULT_VIEWPORT, referencedAssetIds, serializeDoc } from '../model/doc.ts'
import { diffBoards } from '../model/ops.ts'
import type { BoardDoc, StoredAsset } from '../model/types.ts'
import { imageFileName, imageNameOfFile } from '../model/vaultNames.ts'
import {
  ABSENT,
  BoardConflictError,
  MissingAssetError,
  NewerBoardError,
  StorageBusyError,
  UnreadableBoardError,
  UnstorableBoardError,
  tokensMatch,
} from './boardStore.ts'
import type { AssetBytes, BoardStore, LoadedBoard, OpEntry, RevisionToken } from './boardStore.ts'

export interface StoreSubject {
  /** Shown in test names. */
  name: string
  /** A new, empty place that holds one board. Every test gets its own. */
  create(): Promise<StorePlace>
  /** Where this store differs from today's on purpose; each is a rule of the Slice 2 plan. Absent means "as today". */
  differs?: {
    keepsUnusedImages?: true        // rule 13: clean-up removes nothing, so bytes the board no longer uses are still there
    namesBecomeFileNames?: true     // rule 12: an image's name comes back as its file name's own name part
    holdBlocksOnlyWrites?: true     // rule 17: while storage is held, load still works; only a save fails as busy
    viewNotStored?: true            // rule 8: the view saved is not the view loaded
    newBoardsApart?: true           // B4 (Slice 3 plan): two tabs that each make a new board where nothing is stored make two boards, each whole
  }
}

export interface StorePlace {
  /** A store on this place, as one tab would hold it. Called twice for two tabs. */
  open(): BoardStore
  /**
   * Puts the place into a state the BoardStore interface cannot produce by itself.
   * A subject that cannot have a state leaves that method out; the cells that need it are then
   * skipped by name (it.skip with the reason in the title), never silently dropped.
   */
  arrange: {
    newerBuild?(): Promise<void> // what is stored was written by a newer build
    unreadable?(): Promise<void> // something is stored that cannot be read as a board
    dropImageBytes?(assetId: string): Promise<void> // the stored board still names the image; its bytes are gone
    hold?(): Promise<() => Promise<void>> // storage is held by something else until the returned function is called
    legacyRow?(doc: unknown, updatedAt: number | null): Promise<void> // a row as milestone 1 wrote it
  }
  /**
   * Everything stored, as a string that is equal exactly when nothing stored has changed. Used to prove "nothing written".
   * When `allowNewAssets` is given (for a busy save on a store that writes images first and never removes them), files
   * belonging to those asset ids are omitted so only those newly uploaded image files may appear.
   * `besideReadingFiles` (for a load, which puts the board's reading file right, Slice 4 step 4c): a store that keeps
   * a reading file beside each board leaves those files out; one that has none ignores it.
   */
  fingerprint(opts?: { allowNewAssets?: ReadonlySet<string>; besideReadingFiles?: boolean }): Promise<string>
  /**
   * Stops and starts whatever holds the stored board, as closing and reopening the app would.
   * Stores opened before it are not used afterwards. A subject that cannot do this leaves it out,
   * and the cell that needs it is skipped by name.
   */
  restart?(): Promise<void>
  /** A store on each board the place holds, for a subject that `differs.newBoardsApart` (B4). */
  boards?(): BoardStore[]
  dispose(): Promise<void>
}

const makeBytes = (seed: number, length = 32): ArrayBuffer => {
  const buf = new Uint8Array(length)
  const header = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  for (let i = 0; i < length; i++) {
    buf[i] = i < header.length ? header[i]! : (seed * 37 + i * 13 + (i >>> 8) * 7 + (i >>> 16) * 19) & 0xff
  }
  return buf.buffer
}

const makeAsset = (id: string, name: string, type: string, seed: number, length = 32): StoredAsset => ({
  id,
  name,
  type,
  bytes: makeBytes(seed, length),
})
const having =
  (...assets: StoredAsset[]): AssetBytes =>
  (id) =>
    assets.find((a) => a.id === id)
const none: AssetBytes = () => undefined

const plainDoc = (title = 'Plain board', assetIds: readonly string[] = []): BoardDoc => ({
  ...createEmptyDoc(),
  title,
  objects: [
    ...assetIds.map((assetId, i) => ({ type: 'image' as const, id: `img-${i + 1}`, left: 10 + i * 120, top: 20, angle: 0, assetId, scaleX: 1, scaleY: 1 })),
    { type: 'text', id: 'txt-plain', left: 30, top: 220, angle: 0, text: 'Plain note', fontSize: 20, width: 240 },
  ],
})

const framedDoc = (title = 'Framed board', assetIds: readonly string[] = []): BoardDoc => {
  const base = plainDoc(title, assetIds)
  return {
    ...base,
    frames: [{ id: 'f1', name: 'Spread 1', left: 0, top: 0, width: 640, height: 480 }],
    objects: base.objects.map((o) => ({ ...o, frameId: 'f1' })),
  }
}

/** Covers the newest shapes: frames, images (cropped + locked), attached caption, rich text (blocks/height/card), wire, non-default appearance, and non-default viewport. */
const fullDoc = (title = 'Full board', assetIds: readonly [string, string] = ['a1', 'a2']): BoardDoc => ({
  ...createEmptyDoc(),
  title,
  frames: [
    { id: 'f1', name: 'Spread 1', left: 0, top: 0, width: 640, height: 480 },
    { id: 'f2', name: 'Spread 2', left: 720, top: 0, width: 480, height: 360, locked: true },
  ],
  objects: [
    { type: 'image', id: 'o-img-1', frameId: 'f1', left: 24, top: 24, angle: 0, assetId: assetIds[0], scaleX: 1, scaleY: 1, crop: { x: 2, y: 4, width: 20, height: 16 } },
    {
      type: 'text', id: 'o-cap-1', frameId: 'f1', left: 50, top: 24, angle: 0, text: 'Cover study', fontSize: 14, width: 140,
      captionOf: 'o-img-1', captionSide: 'right', captionPosition: 0.25, captionBackground: '#fff7e6',
    },
    { type: 'image', id: 'o-img-2', frameId: 'f2', left: 744, top: 32, angle: 15, assetId: assetIds[1], scaleX: 0.75, scaleY: 0.75, locked: true },
    {
      type: 'text', id: 'o-rich', frameId: 'f1', left: 24, top: 200, angle: 0, text: 'Check 2012 remaster', fontSize: 18, width: 360, height: 180, surface: 'card',
      blocks: [{ type: 'taskList', items: [{ checked: false, blocks: [{ type: 'paragraph', content: [{ text: 'Check 2012 remaster' }] }] }] }],
    },
  ],
  wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left', arrow: true }],
  viewport: { zoom: 1.5, panX: -120, panY: 80 },
  appearance: {
    style: { background: '#f3e9d6', pattern: 'grid', patternColor: '#cdbda0' },
    presets: [{ name: 'Studio warm', style: { background: '#efe4cf', pattern: 'none', patternColor: '#c4b397' } }],
  },
})

async function expectUnchanged(place: StorePlace, work: () => Promise<void>, opts?: { besideReadingFiles?: boolean }) {
  const before = await place.fingerprint(opts)
  await work()
  expect(await place.fingerprint(opts)).toBe(before)
}

const makeEntry = (before: BoardDoc, after: BoardDoc, base: RevisionToken): OpEntry => ({
  ops: diffBoards(before, after),
  author: { kind: 'person', device: 'test' },
  at: 1_700_000_000_000,
  base,
})

function unstorableDocs(): BoardDoc[] {
  const base = fullDoc('Bad board')
  const huge = 'x'.repeat(500_001)
  const loop: Record<string, unknown> = { type: 'blockquote' }
  loop.blocks = [loop]
  const withRich = (fields: Record<string, unknown>): BoardDoc => ({
    ...base,
    objects: [...base.objects, { type: 'text', id: 'bad-rich', left: 0, top: 0, angle: 0, text: 'x', fontSize: 16, width: 200, ...fields } as BoardDoc['objects'][number]],
  })
  const duplicateIds: BoardDoc = {
    ...plainDoc('Dup'),
    objects: [
      { type: 'text', id: 'dup', left: 0, top: 0, angle: 0, text: 'a', fontSize: 16, width: 100 },
      { type: 'text', id: 'dup', left: 10, top: 0, angle: 0, text: 'b', fontSize: 16, width: 100 },
    ],
  }
  return [withRich({ text: huge, blocks: [{ type: 'codeBlock', text: huge }] }), withRich({ blocks: [] }), withRich({ blocks: [{ type: 'table', rows: [] }] }), withRich({ blocks: [loop] }), duplicateIds]
}

export function describeBoardStoreContract(subject: StoreSubject): void {
  const differs = subject.differs ?? {}
  const expectedDoc = (doc: BoardDoc): BoardDoc => (differs.viewNotStored ? { ...doc, viewport: { ...DEFAULT_VIEWPORT } } : doc)

  function expectAssetEqual(actual: StoredAsset | undefined, expected: StoredAsset) {
    // Rule 12: in a vault, an image's name comes back as its file name in `assets/`, with the id taken off.
    const expectedName = differs.namesBecomeFileNames ? imageNameOfFile(imageFileName(expected)) : expected.name
    expect(actual).toMatchObject({ id: expected.id, name: expectedName, type: expected.type })
    const got = new Uint8Array(actual!.bytes)
    const want = new Uint8Array(expected.bytes)
    expect(got.byteLength).toBe(want.byteLength)
    let mismatch = -1
    for (let i = 0; i < want.byteLength; i++) {
      if (got[i] !== want[i]) {
        mismatch = i
        break
      }
    }
    expect(mismatch).toBe(-1)
  }

  function expectLoadedEqual(loaded: LoadedBoard | null, doc: BoardDoc, expectedAssets: readonly StoredAsset[]) {
    expect(loaded).not.toBeNull()
    expect(loaded!.doc).toEqual(expectedDoc(doc))
    for (const a of expectedAssets) expectAssetEqual(loaded!.assets.get(a.id), a)
  }

  const cell = (title: string, run: (place: StorePlace, ctx: TestContext) => Promise<void>, timeout?: number) =>
    it(
      title,
      async (ctx) => {
        const place = await subject.create()
        try {
          await run(place, ctx)
        } finally {
          await place.dispose()
        }
      },
      timeout,
    )

  const requireArrange = <K extends keyof StorePlace['arrange']>(place: StorePlace, key: K, ctx: TestContext): NonNullable<StorePlace['arrange'][K]> => {
    const fn = place.arrange[key]
    if (!fn) ctx.skip(`${subject.name} cannot arrange "${key}"`)
    return fn
  }

  describe(`${subject.name}: BoardStore contract`, () => {
    const a1 = makeAsset('a1', 'cover.png', 'image/png', 1)
    const a2 = makeAsset('a2', 'detail.webp', 'image/webp', 2)
    const a3 = makeAsset('a3', 'poster.jpg', 'image/jpeg', 3)
    const a4 = makeAsset('a4', 'sketch.png', 'image/png', 4)

    async function assertConcurrentSaves(
      place: StorePlace,
      tabA: BoardStore,
      tabB: BoardStore,
      token: RevisionToken,
      candA: { doc: BoardDoc; asset: StoredAsset; kept: readonly StoredAsset[] },
      candB: { doc: BoardDoc; asset: StoredAsset; kept: readonly StoredAsset[] },
    ) {
      const [resA, resB] = await Promise.allSettled([
        tabA.save(candA.doc, token, having(candA.asset)),
        tabB.save(candB.doc, token, having(candB.asset)),
      ])
      const pairs = [
        { res: resA, cand: candA, other: candB },
        { res: resB, cand: candB, other: candA },
      ]
      const won = pairs.filter((p) => p.res.status === 'fulfilled')
      const lost = pairs.filter((p) => p.res.status === 'rejected')
      if (differs.newBoardsApart && token.kind === 'absent') {
        // B4: each tab made a new board of its own. Both are saved, each whole, with its own image only.
        expect(lost.map((p) => (p.res as PromiseRejectedResult).reason)).toEqual([])
        const stores = place.boards!()
        expect(stores).toHaveLength(2)
        const loaded = await Promise.all(stores.map((s) => s.load()))
        for (const { res, cand, other } of pairs) {
          const mine = loaded.find((l) => l?.doc.title === cand.doc.title)
          expectLoadedEqual(mine ?? null, cand.doc, [...cand.kept, cand.asset])
          expect(tokensMatch(mine!.token, (res as PromiseFulfilledResult<RevisionToken>).value)).toBe(true)
          expect(referencedAssetIds(mine!.doc.objects).has(other.asset.id)).toBe(false)
        }
        return
      }
      expect(won).toHaveLength(1)
      expect(lost).toHaveLength(1)
      expect((lost[0]!.res as PromiseRejectedResult).reason).toBeInstanceOf(BoardConflictError)

      const winnerToken = (won[0]!.res as PromiseFulfilledResult<RevisionToken>).value
      const winner = won[0]!.cand
      const loser = won[0]!.other
      const loaded = await place.open().load()
      expectLoadedEqual(loaded, winner.doc, [...winner.kept, winner.asset])
      expect(tokensMatch(loaded!.token, winnerToken)).toBe(true)
      expect(referencedAssetIds(loaded!.doc.objects).has(loser.asset.id)).toBe(false)
    }

    describe('nothing stored', () => {
      cell('nothing stored / load: returns null and writes nothing', async (place) => {
        await expectUnchanged(place, async () => {
          expect(await place.open().load()).toBeNull()
        })
      })

      cell('nothing stored / save: writes full board with images, changes token, and retires ABSENT', async (place) => {
        const tab = place.open()
        const doc = fullDoc()
        const t1 = await tab.save(doc, ABSENT, having(a1, a2))
        expect(tokensMatch(t1, ABSENT)).toBe(false)
        const loaded = await place.open().load()
        expectLoadedEqual(loaded, doc, [a1, a2])
        expect(tokensMatch(loaded!.token, t1)).toBe(true)

        await expectUnchanged(place, async () => {
          await expect(tab.save(plainDoc('Old ABSENT'), ABSENT, none)).rejects.toBeInstanceOf(BoardConflictError)
        })
      })

      cell('nothing stored / save: refuses a non-absent token as a conflict and writes nothing', async (place) => {
        await expectUnchanged(place, async () => {
          await expect(place.open().save(plainDoc(), { kind: 'rev', rev: 'missing' }, none)).rejects.toBeInstanceOf(BoardConflictError)
        })
        expect(await place.open().load()).toBeNull()
      })

      cell('nothing stored / save (first save missing first of two images): refused with MissingAssetError, writes nothing, and ABSENT still saves', async (place) => {
        const tab = place.open()
        const doc = plainDoc('Two images', ['a1', 'a2'])
        await expectUnchanged(place, async () => {
          await expect(tab.save(doc, ABSENT, having(a2))).rejects.toBeInstanceOf(MissingAssetError)
        })
        expect(await place.open().load()).toBeNull()

        const t1 = await tab.save(doc, ABSENT, having(a1, a2))
        expectLoadedEqual(await place.open().load(), doc, [a1, a2])
        expect(tokensMatch(t1, ABSENT)).toBe(false)
      })

      for (const [label, makeDoc] of [
        ['no upgrade', plainDoc],
        ['framed upgrade', framedDoc],
      ] as const) {
        cell(`nothing stored / save (concurrent from ABSENT, ${label}): ${differs.newBoardsApart ? 'two new boards, each saved and loading intact (B4)' : 'one wins, one conflicts, winner loads intact'}`, async (place) => {
          await assertConcurrentSaves(
            place,
            place.open(),
            place.open(),
            ABSENT,
            { doc: makeDoc('A from empty', ['a1']), asset: a1, kept: [] },
            { doc: makeDoc('B from empty', ['a2']), asset: a2, kept: [] },
          )
        })
      }

      cell('nothing stored / clean up unused images: succeeds with nothing to remove', async (place) => {
        await expectUnchanged(place, async () => {
          await place.open().pruneAssets(new Set(), ABSENT)
        })
      })
    })

    describe('the board this tab knows', () => {
      cell('the board this tab knows / load: returns board, every image bytes/name/type, and revision without writing', async (place) => {
        const tab = place.open()
        const doc = fullDoc()
        const t1 = await tab.save(doc, ABSENT, having(a1, a2))
        await expectUnchanged(place, async () => {
          const loaded = await tab.load()
          expectLoadedEqual(loaded, doc, [a1, a2])
          expect(tokensMatch(loaded!.token, t1)).toBe(true)
        })
      })

      cell('the board this tab knows / save: writes board and new images together, changes token, and retires old token', async (place) => {
        const tab = place.open()
        const first = fullDoc('First', ['a1', 'a2'])
        const t1 = await tab.save(first, ABSENT, having(a1, a2))
        const second = fullDoc('Second', ['a1', 'a3'])
        const t2 = await tab.save(second, t1, having(a3), makeEntry(first, second, t1))
        expect(tokensMatch(t2, t1)).toBe(false)

        const loaded = await place.open().load()
        expectLoadedEqual(loaded, second, [a1, a3])
        expect(tokensMatch(loaded!.token, t2)).toBe(true)

        await expectUnchanged(place, async () => {
          await expect(tab.save(fullDoc('Stale', ['a1', 'a4']), t1, having(a4))).rejects.toBeInstanceOf(BoardConflictError)
        })

        const third = fullDoc('Third', ['a1', 'a3'])
        const t3 = await tab.save(third, t2, none)
        expect(tokensMatch(t3, t2)).toBe(false)
        expect((await tab.load())?.doc.title).toBe('Third')

        const panned: BoardDoc = { ...third, viewport: { zoom: 2.25, panX: 310, panY: -95 } }
        if (differs.viewNotStored) {
          // Rule 18: a save in which only the view changed writes nothing and keeps the revision.
          await expectUnchanged(place, async () => {
            const tView = await tab.save(panned, t3, none)
            expect(tokensMatch(tView, t3)).toBe(true)
          })
          expect((await tab.load())?.doc.viewport).toEqual(DEFAULT_VIEWPORT)
        } else {
          const tView = await tab.save(panned, t3, none)
          expect(tokensMatch(tView, t3)).toBe(false)
          expect((await tab.load())?.doc.viewport).toEqual(panned.viewport)
        }
      })

      cell('the board this tab knows / save: keeps existing image bytes intact when the same id is supplied again', async (place) => {
        const tab = place.open()
        const t1 = await tab.save(plainDoc('One', ['a1']), ABSENT, having(a1))
        await tab.save(plainDoc('Two', ['a1']), t1, having(makeAsset('a1', 'other.png', 'image/png', 99)))
        expectAssetEqual((await tab.load())?.assets.get('a1'), a1)
      })

      cell('the board this tab knows / save + restart + load: resolved save survives restart with board, image bytes, and working token', async (place, ctx) => {
        const restart = place.restart
        if (!restart) return ctx.skip(`${subject.name} cannot restart`)
        const doc = fullDoc('Survives restart', ['a1', 'a2'])
        const t1 = await place.open().save(doc, ABSENT, having(a1, a2))

        await restart()
        const freshTab = place.open()
        const loaded = await freshTab.load()
        expectLoadedEqual(loaded, doc, [a1, a2])
        expect(tokensMatch(loaded!.token, t1)).toBe(true)

        const t2 = await freshTab.save(fullDoc('After restart', ['a1', 'a2']), t1, none)
        expect(tokensMatch(t2, t1)).toBe(false)
        expect((await freshTab.load())?.doc.title).toBe('After restart')
      })

      cell('the board this tab knows / save + load (real-sized 320 KB image, non-default appearance, and attached caption): round-trips byte for byte', async (place) => {
        const large = makeAsset('big', 'photo.jpg', 'image/jpeg', 7, 320_000)
        const bytes = new Uint8Array(large.bytes)
        expect(bytes[16]).not.toBe(bytes[160_000])
        expect(bytes[160_000]).not.toBe(bytes[319_980])

        const doc = fullDoc('Real-sized image', ['big', 'a2'])
        const t1 = await place.open().save(doc, ABSENT, having(large, a2))
        const loaded = await place.open().load()
        expectLoadedEqual(loaded, doc, [large, a2])
        expect(tokensMatch(loaded!.token, t1)).toBe(true)
      })

      cell('the board this tab knows / clean up unused images: removes unreferenced bytes and keeps referenced ones', async (place) => {
        const tab = place.open()
        const t1 = await tab.save(plainDoc('Two images', ['a1', 'a2']), ABSENT, having(a1, a2))
        const t2 = await tab.save(plainDoc('One image', ['a1']), t1, none)

        if (differs.keepsUnusedImages) {
          await expectUnchanged(place, async () => {
            await tab.pruneAssets(new Set(['a1']), t2)
          })
          expectAssetEqual((await tab.load())?.assets.get('a1'), a1)
          await tab.save(plainDoc('Bring back a2', ['a1', 'a2']), t2, none)
          expectAssetEqual((await tab.load())?.assets.get('a2'), a2)
        } else {
          await tab.pruneAssets(new Set(['a1']), t2)
          expectAssetEqual((await tab.load())?.assets.get('a1'), a1)

          await expectUnchanged(place, async () => {
            await expect(tab.save(plainDoc('Bring back a2', ['a1', 'a2']), t2, none)).rejects.toBeInstanceOf(MissingAssetError)
          })
          await tab.save(plainDoc('Restored a2', ['a1', 'a2']), t2, having(a2))
          expectAssetEqual((await tab.load())?.assets.get('a2'), a2)
        }
      })
    })

    describe('a board changed since this tab loaded', () => {
      cell('a board changed since this tab loaded / load: gives the newer board, images, and token', async (place) => {
        const tabA = place.open()
        const tabB = place.open()
        const t1 = await tabA.save(plainDoc('V1', ['a1']), ABSENT, having(a1))
        const seenByB = await tabB.load()
        expect(tokensMatch(seenByB!.token, t1)).toBe(true)

        // In a folder the new title renames the file (B20); the other tab finds its board by id ("For step 3c").
        const v2 = fullDoc('V2 from A', ['a1', 'a2'])
        const t2 = await tabA.save(v2, t1, having(a2))
        const reloadedByB = await tabB.load()
        expectLoadedEqual(reloadedByB, v2, [a1, a2])
        expect(tokensMatch(reloadedByB!.token, t2)).toBe(true)
        expect(tokensMatch(reloadedByB!.token, seenByB!.token)).toBe(false)
      })

      cell('a board changed since this tab loaded / save: refused as a conflict and writes nothing', async (place) => {
        const tabA = place.open()
        const tabB = place.open()
        const t1 = await tabA.save(plainDoc('V1', ['a1']), ABSENT, having(a1))
        const seenByB = await tabB.load()
        const t2 = await tabA.save(plainDoc('V2 from A', ['a1', 'a2']), t1, having(a2))

        await expectUnchanged(place, async () => {
          await expect(tabB.save(fullDoc('B stale', ['a3', 'a4']), seenByB!.token, having(a3, a4))).rejects.toBeInstanceOf(BoardConflictError)
        })
        await tabA.save(plainDoc('V3 from A', ['a1', 'a2']), t2, none)
        expect((await tabA.load())?.doc.title).toBe('V3 from A')
      })

      cell('a board changed since this tab loaded / save (stale tab submits identical content): refused as a conflict and writes nothing', async (place) => {
        const tabA = place.open()
        const tabB = place.open()
        await tabA.save(plainDoc('Rev 1', ['a1']), ABSENT, having(a1))
        const seenA = await tabA.load()
        const seenB = await tabB.load()
        const sameEdit = fullDoc('Rev 2 identical', ['a1', 'a2'])
        const t2 = await tabA.save(sameEdit, seenA!.token, having(a2))

        await expectUnchanged(place, async () => {
          await expect(tabB.save(sameEdit, seenB!.token, having(a2))).rejects.toBeInstanceOf(BoardConflictError)
        })
        await tabA.save(fullDoc('Rev 3 from A', ['a1', 'a2']), t2, none)
        expect((await tabA.load())?.doc.title).toBe('Rev 3 from A')
      })

      for (const [label, makeDoc] of [
        ['no upgrade', plainDoc],
        ['framed upgrade', framedDoc],
      ] as const) {
        cell(`a board changed since this tab loaded / save (concurrent from saved revision, ${label}): one wins, one conflicts, winner loads intact`, async (place) => {
          const tabA = place.open()
          const tabB = place.open()
          const t1 = await tabA.save(plainDoc('Base', ['a1']), ABSENT, having(a1))
          const seenB = await tabB.load()
          expect(tokensMatch(seenB!.token, t1)).toBe(true)

          await assertConcurrentSaves(
            place,
            tabA,
            tabB,
            t1,
            { doc: makeDoc('A won', ['a1', 'a2']), asset: a2, kept: [a1] },
            { doc: makeDoc('B won', ['a1', 'a3']), asset: a3, kept: [a1] },
          )
        })
      }

      cell('a board changed since this tab loaded / clean up unused images: does nothing', async (place) => {
        const tabA = place.open()
        const tabB = place.open()
        const t1 = await tabA.save(plainDoc('V1', ['a1']), ABSENT, having(a1))
        const seenByB = await tabB.load()
        const t2 = await tabA.save(plainDoc('V2', ['a2']), t1, having(a2))

        await expectUnchanged(place, async () => {
          await tabB.pruneAssets(new Set(['a1']), seenByB!.token)
        })
        expectAssetEqual((await tabA.load())?.assets.get('a2'), a2)
        await tabA.save(plainDoc('V3', ['a1', 'a2']), t2, none)
        const loaded = await tabA.load()
        expectAssetEqual(loaded?.assets.get('a1'), a1)
        expectAssetEqual(loaded?.assets.get('a2'), a2)
      })
    })

    describe('a board from a newer build', () => {
      cell('a board from a newer build / load: refused with NewerBoardError and writes nothing', async (place, ctx) => {
        await requireArrange(place, 'newerBuild', ctx)()
        await expectUnchanged(place, async () => {
          await expect(place.open().load()).rejects.toBeInstanceOf(NewerBoardError)
        })
      })

      cell('a board from a newer build / save: refused with NewerBoardError and writes nothing', async (place, ctx) => {
        await requireArrange(place, 'newerBuild', ctx)()
        await expectUnchanged(place, async () => {
          await expect(place.open().save(plainDoc(), ABSENT, none)).rejects.toBeInstanceOf(NewerBoardError)
          await expect(place.open().save(fullDoc(), { kind: 'rev', rev: 'future' }, having(a1, a2))).rejects.toBeInstanceOf(NewerBoardError)
        })
      })

      cell('a board from a newer build / clean up unused images: refused with NewerBoardError and writes nothing', async (place, ctx) => {
        await requireArrange(place, 'newerBuild', ctx)()
        await expectUnchanged(place, async () => {
          if (differs.keepsUnusedImages) {
            await place.open().pruneAssets(new Set(), ABSENT)
          } else {
            await expect(place.open().pruneAssets(new Set(), ABSENT)).rejects.toBeInstanceOf(NewerBoardError)
          }
        })
      })
    })

    describe('something unreadable', () => {
      cell('something unreadable / load: refused with UnreadableBoardError and writes nothing', async (place, ctx) => {
        await requireArrange(place, 'unreadable', ctx)()
        await expectUnchanged(place, async () => {
          await expect(place.open().load()).rejects.toBeInstanceOf(UnreadableBoardError)
        })
      })

      cell('something unreadable / save: refused with BoardConflictError and writes nothing', async (place, ctx) => {
        const arrangeUnreadable = requireArrange(place, 'unreadable', ctx)
        const tab = place.open()
        const t1 = await tab.save(plainDoc('Before corruption', ['a1']), ABSENT, having(a1))
        await arrangeUnreadable()
        await expectUnchanged(place, async () => {
          await expect(tab.save(plainDoc('Overwrite ABSENT'), ABSENT, none)).rejects.toBeInstanceOf(BoardConflictError)
          await expect(tab.save(fullDoc('Overwrite stale'), t1, having(a1, a2))).rejects.toBeInstanceOf(BoardConflictError)
        })
      })

      cell('something unreadable / clean up unused images: does nothing', async (place, ctx) => {
        const arrangeUnreadable = requireArrange(place, 'unreadable', ctx)
        const tab = place.open()
        const t1 = await tab.save(plainDoc('Has image', ['a1']), ABSENT, having(a1))
        await arrangeUnreadable()
        await expectUnchanged(place, async () => {
          await tab.pruneAssets(new Set(), t1)
          await tab.pruneAssets(new Set(), ABSENT)
        })
      })
    })

    describe('a board naming an image with no bytes', () => {
      cell('a board naming an image with no bytes / load: loads without that image while keeping other images', async (place, ctx) => {
        const dropImageBytes = requireArrange(place, 'dropImageBytes', ctx)
        const tab = place.open()
        const doc = fullDoc('Missing one', ['a1', 'a2'])
        const t1 = await tab.save(doc, ABSENT, having(a1, a2))
        await dropImageBytes('a1')
        // The image now missing changes the board's reading file, which the load puts right (Slice 4, step 4c, point 4).
        await expectUnchanged(
          place,
          async () => {
            const loaded = await tab.load()
            expect(loaded).not.toBeNull()
            expect(loaded!.doc).toEqual(expectedDoc(doc))
            expect(tokensMatch(loaded!.token, t1)).toBe(true)
            expect(loaded!.assets.has('a1')).toBe(false)
            expectAssetEqual(loaded!.assets.get('a2'), a2)
          },
          { besideReadingFiles: true },
        )
      })

      cell('a board naming an image with no bytes / save: refused with MissingAssetError without bytes, succeeds when supplied', async (place, ctx) => {
        const dropImageBytes = requireArrange(place, 'dropImageBytes', ctx)
        const tab = place.open()
        const t1 = await tab.save(fullDoc('Initial', ['a1', 'a2']), ABSENT, having(a1, a2))
        await dropImageBytes('a1')

        await expectUnchanged(place, async () => {
          await expect(tab.save(fullDoc('Still needs a1', ['a1', 'a2']), t1, none)).rejects.toBeInstanceOf(MissingAssetError)
        })
        const t2 = await tab.save(fullDoc('Restored a1', ['a1', 'a2']), t1, having(a1))
        expect(tokensMatch(t2, t1)).toBe(false)
        expectLoadedEqual(await tab.load(), fullDoc('Restored a1', ['a1', 'a2']), [a1, a2])
      })

      cell('a board naming an image with no bytes / save: refuses a new referenced image with no bytes and writes nothing', async (place) => {
        const tab = place.open()
        const t1 = await tab.save(plainDoc('Base'), ABSENT, none)
        await expectUnchanged(place, async () => {
          await expect(tab.save(fullDoc('Ghost image', ['ghost', 'a2']), t1, having(a2))).rejects.toBeInstanceOf(MissingAssetError)
        })
      })

      cell('a board naming an image with no bytes / save (second of two new images missing): refused with MissingAssetError, writes nothing, and old token still saves', async (place) => {
        const tab = place.open()
        const base = plainDoc('Saved base', ['a1'])
        const t1 = await tab.save(base, ABSENT, having(a1))

        await expectUnchanged(place, async () => {
          await expect(tab.save(plainDoc('Adds a2 and missing a3', ['a1', 'a2', 'a3']), t1, having(a2))).rejects.toBeInstanceOf(MissingAssetError)
        })
        const loaded = await place.open().load()
        expectLoadedEqual(loaded, base, [a1])
        expect(tokensMatch(loaded!.token, t1)).toBe(true)

        const t2 = await tab.save(plainDoc('Still saves with old token', ['a1']), t1, none)
        expect(tokensMatch(t2, t1)).toBe(false)
        expect((await tab.load())?.doc.title).toBe('Still saves with old token')
      })

      cell('a board naming an image with no bytes / clean up unused images: removes other unused bytes without failing', async (place, ctx) => {
        const dropImageBytes = requireArrange(place, 'dropImageBytes', ctx)
        const tab = place.open()
        const t1 = await tab.save(plainDoc('Both', ['a1', 'a2']), ABSENT, having(a1, a2))
        const t2 = await tab.save(plainDoc('Only a1', ['a1']), t1, none)
        await dropImageBytes('a1')

        if (differs.keepsUnusedImages) {
          await expectUnchanged(place, async () => {
            await tab.pruneAssets(new Set(['a1']), t2)
          })
          expect((await tab.load())?.assets.has('a1')).toBe(false)
          await tab.save(plainDoc('Use a2 again', ['a2']), t2, none)
          expectAssetEqual((await tab.load())?.assets.get('a2'), a2)
        } else {
          await tab.pruneAssets(new Set(['a1']), t2)
          expect((await tab.load())?.assets.has('a1')).toBe(false)
          await expectUnchanged(place, async () => {
            await expect(tab.save(plainDoc('Use a2 again', ['a2']), t2, none)).rejects.toBeInstanceOf(MissingAssetError)
          })
        }
      })
    })

    describe('storage held by something else', () => {
      cell('storage held by something else / load: fails with StorageBusyError, writes nothing, and recovers', async (place, ctx) => {
        const hold = requireArrange(place, 'hold', ctx)
        await place.open().save(plainDoc('Held'), ABSENT, none)
        await expectUnchanged(place, async () => {
          const release = await hold()
          try {
            if (differs.holdBlocksOnlyWrites) {
              expect((await place.open().load())?.doc.title).toBe('Held')
            } else {
              await expect(place.open().load()).rejects.toBeInstanceOf(StorageBusyError)
            }
          } finally {
            await release()
          }
        })
        expect((await place.open().load())?.doc.title).toBe('Held')
      })

      cell(
        'storage held by something else / save: fails with StorageBusyError, writes nothing, and succeeds after release',
        async (place, ctx) => {
          const hold = requireArrange(place, 'hold', ctx)
          const tab = place.open()
          const t1 = await tab.save(plainDoc('Before hold', ['a1']), ABSENT, having(a1))
          if (differs.keepsUnusedImages) {
            // Rules 13 & 15: images are written first and never removed, so the busy save may leave only `a2` in
            // `assets/`, while the board file, history, and all previously stored image files stay byte-identical.
            const opts = { allowNewAssets: new Set(['a2']) }
            const before = await place.fingerprint(opts)
            const release = await hold()
            try {
              await expect(tab.save(fullDoc('During hold', ['a1', 'a2']), t1, having(a2))).rejects.toBeInstanceOf(StorageBusyError)
            } finally {
              await release()
            }
            expect(await place.fingerprint(opts)).toBe(before)
          } else {
            await expectUnchanged(place, async () => {
              const release = await hold()
              try {
                await expect(tab.save(fullDoc('During hold', ['a1', 'a2']), t1, having(a2))).rejects.toBeInstanceOf(StorageBusyError)
              } finally {
                await release()
              }
            })
          }
          const t2 = await tab.save(fullDoc('After hold', ['a1', 'a2']), t1, having(a2))
          expect(tokensMatch(t2, t1)).toBe(false)
          expectLoadedEqual(await tab.load(), fullDoc('After hold', ['a1', 'a2']), [a1, a2])
        },
        15_000,
      )

      cell('storage held by something else / clean up unused images: fails with StorageBusyError and writes nothing', async (place, ctx) => {
        const hold = requireArrange(place, 'hold', ctx)
        const tab = place.open()
        const t1 = await tab.save(plainDoc('Two', ['a1', 'a2']), ABSENT, having(a1, a2))
        const t2 = await tab.save(plainDoc('One', ['a1']), t1, none)
        await expectUnchanged(place, async () => {
          const release = await hold()
          try {
            if (differs.holdBlocksOnlyWrites || differs.keepsUnusedImages) {
              await tab.pruneAssets(new Set(['a1']), t2)
            } else {
              await expect(tab.pruneAssets(new Set(['a1']), t2)).rejects.toBeInstanceOf(StorageBusyError)
            }
          } finally {
            await release()
          }
        })
        await tab.save(plainDoc('Still has a2', ['a1', 'a2']), t2, none)
        expectAssetEqual((await tab.load())?.assets.get('a2'), a2)
      })
    })

    describe('a board that would not load again', () => {
      cell('a board that would not load again / save: refused with UnstorableBoardError on empty and saved boards, writing nothing', async (place) => {
        const tab = place.open()
        await expectUnchanged(place, async () => {
          for (const bad of unstorableDocs()) await expect(tab.save(bad, ABSENT, having(a1, a2))).rejects.toBeInstanceOf(UnstorableBoardError)
        })
        const t1 = await tab.save(plainDoc('Safe'), ABSENT, none)
        await expectUnchanged(place, async () => {
          for (const bad of unstorableDocs()) await expect(tab.save(bad, t1, having(a1, a2))).rejects.toBeInstanceOf(UnstorableBoardError)
        })
        await tab.save(plainDoc('Still works'), t1, none)
        expect((await tab.load())?.doc.title).toBe('Still works')
      })

      cell('a board that would not load again / save: refuses before opening storage (beats NewerBoardError)', async (place, ctx) => {
        await requireArrange(place, 'newerBuild', ctx)()
        await expectUnchanged(place, async () => {
          await expect(place.open().save(unstorableDocs()[0]!, ABSENT, having(a1, a2))).rejects.toBeInstanceOf(UnstorableBoardError)
        })
      })
    })

    describe('milestone 1 (legacy) row', () => {
      cell('milestone 1 (legacy) row / load: loads with a legacy token (timed and untimed) and writes nothing', async (place, ctx) => {
        const legacyRow = requireArrange(place, 'legacyRow', ctx)
        for (const updatedAt of [12_345, null]) {
          const doc = plainDoc(updatedAt === null ? 'Legacy untimed' : 'Legacy timed')
          await legacyRow(serializeDoc(doc), updatedAt)
          await expectUnchanged(place, async () => {
            const loaded = await place.open().load()
            expect(loaded?.doc).toEqual(expectedDoc(doc))
            expect(loaded?.token.kind).toBe('legacy')
            if (loaded?.token.kind === 'legacy') expect(loaded.token.updatedAt).toBe(updatedAt)
          })
        }
      })

      for (const updatedAt of [12_345, null] as const) {
        const label = updatedAt === null ? 'untimed' : 'timed'
        cell(`milestone 1 (legacy) row / save (${label}): saves with matching legacy token, returns rev token, and conflicts on mismatch`, async (place, ctx) => {
          const legacyRow = requireArrange(place, 'legacyRow', ctx)
          await legacyRow(serializeDoc(plainDoc(`Legacy ${label}`)), updatedAt)
          const tab = place.open()
          const loaded = await tab.load()
          expect(loaded?.token.kind).toBe('legacy')

          await expectUnchanged(place, async () => {
            await expect(tab.save(plainDoc('Wrong ABSENT'), ABSENT, none)).rejects.toBeInstanceOf(BoardConflictError)
            await expect(tab.save(plainDoc('Wrong rev'), { kind: 'rev', rev: 'r1' }, none)).rejects.toBeInstanceOf(BoardConflictError)
          })

          await legacyRow(serializeDoc(plainDoc('Changed underneath')), updatedAt)
          await expectUnchanged(place, async () => {
            await expect(tab.save(plainDoc('Stale save'), loaded!.token, none)).rejects.toBeInstanceOf(BoardConflictError)
          })

          const fresh = await tab.load()
          const updated = fullDoc('Upgraded from legacy', ['a1', 'a2'])
          const next = await tab.save(updated, fresh!.token, having(a1, a2))
          expect(next.kind).toBe('rev')
          expect(tokensMatch(next, fresh!.token)).toBe(false)
          expectLoadedEqual(await tab.load(), updated, [a1, a2])

          await expectUnchanged(place, async () => {
            await expect(tab.save(plainDoc('Retired'), fresh!.token, none)).rejects.toBeInstanceOf(BoardConflictError)
          })
        })
      }

      cell('milestone 1 (legacy) row / clean up unused images: removes unused bytes on matching token, does nothing on stale token', async (place, ctx) => {
        const legacyRow = requireArrange(place, 'legacyRow', ctx)
        const tab = place.open()
        await tab.save(plainDoc('Seed assets', ['a1', 'a2']), ABSENT, having(a1, a2))
        await legacyRow(serializeDoc(plainDoc('Legacy keeps a1', ['a1'])), 12_345)

        const loaded = await tab.load()
        expect(loaded?.token.kind).toBe('legacy')
        await expectUnchanged(place, async () => {
          await tab.pruneAssets(new Set(['a1']), ABSENT)
          await tab.pruneAssets(new Set(['a1']), { kind: 'rev', rev: 'wrong' })
        })

        if (differs.keepsUnusedImages) {
          await expectUnchanged(place, async () => {
            await tab.pruneAssets(new Set(['a1']), loaded!.token)
          })
          expectAssetEqual((await tab.load())?.assets.get('a1'), a1)
          await tab.save(plainDoc('Legacy brings back a2', ['a1', 'a2']), loaded!.token, none)
          expectAssetEqual((await tab.load())?.assets.get('a2'), a2)
        } else {
          await tab.pruneAssets(new Set(['a1']), loaded!.token)
          expectAssetEqual((await tab.load())?.assets.get('a1'), a1)
          await expectUnchanged(place, async () => {
            await expect(tab.save(plainDoc('Legacy brings back a2', ['a1', 'a2']), loaded!.token, none)).rejects.toBeInstanceOf(MissingAssetError)
          })
        }
      })
    })
  })
}
