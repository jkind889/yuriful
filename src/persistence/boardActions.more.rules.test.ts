// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 3b ("rename, delete, restore, duplicate on the server", docs/agent-canvas-slice-3-plan.md),
 * part 2 (sections 5 to 8, 10, 11: 30-day bin expiry, tab on deleted board, duplicate route, concurrency,
 * rule 28/28d on 3b routes, and save-by-id).
 * Part 1 (sections 1 to 4 and 9) lives in `boardActions.rules.test.ts`.
 *
 * Runs inside the recording (`OTHER_BOARDS_FILES`) so every action on one board is also verified
 * to leave two other boards and their photo untouched in both `'after'` and `'before'` placements.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import type { BoardState } from '../model/ops.ts'
import { boardStateEqual, clone, makeCompactText, makeFullBoard } from '../model/opsRules.testkit.ts'
import type { BoardDoc } from '../model/types.ts'
import { Autosaver, OUTSIDE_CHANGE_MESSAGE } from './autosave.ts'
import { ABSENT, StorageBusyError, VaultUnreachableError } from './boardStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import { createViewStore } from './viewStore.ts'
import { TOKEN_COOKIE, VAULT_HEADER, vaultTokenCookieName } from './vaultApi.ts'
import {
  delay,
  fakeRefusingWrites,
  having,
  listBoardFiles,
  makeAsset,
  none,
  plainDoc,
  snapshotTree,
} from './vaultRules.testkit.ts'
import {
  assertBoardHistoryMatchesFile,
  bearerHeaders,
  buildOpsSave,
  buildWholeSave,
  fakeHoldForReadAndWrite,
  fakeHoldRenameWithSignal,
  getVaultInfo,
  getVaultKey,
  listBoards,
  loadBoard,
  makeSampleBoard,
  putAsset,
  rawLoopbackRequest,
  readBoardBytes,
  saveBoard,
  saveNewBoard,
  seedAssetFile,
  seedBoardFile,
  seedNewerBoardFile,
  seedUnreadableBoardFile,
  setFileMtime,
  withNamedPreparedVault,
  withPreparedVault,
} from './manyBoards.testkit.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import {
  binDirPath,
  buildOpsSaveWithId,
  buildWholeSaveWithId,
  deleteBoard,
  DELETED_BOARD_MESSAGE,
  duplicateBoard,
  expectAssetsUnchanged,
  expectChangedCloseTo,
  formatBinTime,
  listBinEntries,
  listHistoryFiles,
  makeManualClock,
  ownBoardRows,
  putAssetWithId,
  renameBoard,
  restoreBoard,
  saveBoardWithId,
  snapshotAssetsDir,
  THIRTY_DAYS_MS,
  withClockVault,
  withNamedClockVault,
} from './boardActions.testkit.ts'

// Whole-second UTC timestamps so `<time>` in `bin/<time> <file>` equals the timestamp to the ms.
const T_BASE = Date.UTC(2026, 11, 6, 22, 10, 5, 0) // 2026-12-06T22-10-05Z
const T_OLDER = Date.UTC(2026, 11, 1, 10, 0, 0, 0)

const IMG_A = makeAsset('aaaa1111bbbb2222cccc3333dddd4444', 'cover.png', 'image/png', 1, 64)
const IMG_B = makeAsset('bbbb1111cccc2222dddd3333eeee5555', 'detail.jpg', 'image/jpeg', 2, 96)
const IMG_NEW = makeAsset('cccc1111dddd2222eeee3333ffff6666', 'added.png', 'image/png', 3, 64)

const stateOf = (doc: BoardDoc): BoardState => ({
  title: doc.title,
  frames: doc.frames,
  objects: doc.objects,
  ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
  ...(doc.appearance && { appearance: doc.appearance }),
})

// =================================================================================================
// 5. The 30 days with the stand-in clock (rule B31, Deleting row 4)
// =================================================================================================

describe('5. The 30-day bin expiry with the stand-in clock (rule B31)', () => {
  it('B31 (Deleting row 4, list load): one millisecond short of 30 days stays; at exactly 30 days GET /api/boards removes the entry and all its companion files while leaving assets and newer bin entries intact', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-b31-list-',
      (folder) => {
        seedAssetFile(folder, IMG_A)
        // A folder holding only assets/ is not a Yuriful folder (rule 2): boards/ marks it as one.
        fs.mkdirSync(path.join(folder, 'boards'), { recursive: true })
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const b1 = makeSampleBoard('OldDeleted', 'Has history', { assetIds: [IMG_A.id] })
        const req1 = buildWholeSave(b1, { id: 'id-exp-1', savedBy: 'naky' }, null, { at: T_BASE - 1000 })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        const b2 = makeSampleBoard('NewerDeleted', 'Deleted an hour later')
        const req2 = buildWholeSave(b2, { id: 'id-exp-2', savedBy: 'naky' }, null, { at: T_BASE - 500 })
        expect((await saveNewBoard(harness, req2)).status).toBe(200)
        const assetsBefore = snapshotAssetsDir(harness.folder)

        const bin1 = ((await deleteBoard(harness, 'OldDeleted.board.jsonl')).json as { ok: true; file: string }).file
        clock.advance(3_600_000) // +1 hour
        const t2 = clock.current()
        const bin2 = ((await deleteBoard(harness, 'NewerDeleted.board.jsonl')).json as { ok: true; file: string }).file

        // 1 millisecond short of 30 days for bin1 -> BOTH stay.
        clock.set(T_BASE + THIRTY_DAYS_MS - 1)
        const beforeExpiry = await listBoards(harness)
        expect(beforeExpiry.status).toBe(200)
        expect(beforeExpiry.json!.deleted).toEqual([
          { bin: bin2, title: 'NewerDeleted', deleted: t2 },
          { bin: bin1, title: 'OldDeleted', deleted: T_BASE },
        ])
        expect(listBinEntries(harness.folder, 'naky')).toContain(bin1)

        // Exactly 30 days for bin1 -> bin1 and ALL its companion files are removed; bin2 stays!
        clock.set(T_BASE + THIRTY_DAYS_MS)
        const atExpiry = await listBoards(harness)
        expect(atExpiry.status).toBe(200)
        expect(atExpiry.json!.deleted).toEqual([{ bin: bin2, title: 'NewerDeleted', deleted: t2 }])

        const remainingBin = listBinEntries(harness.folder, 'naky')
        const bin1Prefix = `${formatBinTime(T_BASE)} OldDeleted`
        expect(remainingBin.some((n) => n.startsWith(bin1Prefix))).toBe(false)
        expect(remainingBin).toContain(bin2)
        expectAssetsUnchanged(harness.folder, assetsBefore, 'B31 list expiry leaves assets alone')

        // Once expired and removed, saving to OldDeleted gets 409 conflict (not 410 deleted), and restore gets 409 conflict.
        const staleSave = buildWholeSave(makeSampleBoard('OldDeleted', 'Late'), { id: 'id-exp-1', savedBy: 'naky' }, req1.rev)
        const saveRes = await saveBoard(harness, 'OldDeleted.board.jsonl', staleSave)
        expect(saveRes.status).toBe(409)
        expect(saveRes.json).toEqual({ ok: false, error: 'conflict', outside: true })
        const restoreRes = await restoreBoard(harness, bin1)
        expect(restoreRes.status).toBe(409)
        expect(restoreRes.json).toEqual({ ok: false, error: 'conflict', outside: true })

        // Newer entry is still restorable.
        expect((await restoreBoard(harness, bin2)).status).toBe(200)
      },
    )
  })

  it('B31 (Deleting row 4, Yuriful starting): one millisecond short stays across restart; at exactly 30 days starting removes the entry and all its companion files before any request', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-b31-start-',
      (folder) => {
        seedAssetFile(folder, IMG_A)
        // A folder holding only assets/ is not a Yuriful folder (rule 2): boards/ marks it as one.
        fs.mkdirSync(path.join(folder, 'boards'), { recursive: true })
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const b1 = makeSampleBoard('StartExpire', 'With history', { assetIds: [IMG_A.id] })
        const req1 = buildWholeSave(b1, { id: 'id-start-exp', savedBy: 'naky' }, null, { at: T_BASE - 1000 })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        const assetsBefore = snapshotAssetsDir(harness.folder)

        const binName = ((await deleteBoard(harness, 'StartExpire.board.jsonl')).json as { ok: true; file: string }).file
        expect(listBinEntries(harness.folder, 'naky')).toContain(binName)

        // Restart at 30 days - 1 ms: stays on disk.
        await harness.stop()
        clock.set(T_BASE + THIRTY_DAYS_MS - 1)
        await harness.start()
        expect(listBinEntries(harness.folder, 'naky')).toContain(binName)

        // Restart at exactly 30 days: removed DURING start, before any HTTP call (no GET /api/boards yet!).
        await harness.stop()
        clock.set(T_BASE + THIRTY_DAYS_MS)
        await harness.start()
        expect(listBinEntries(harness.folder, 'naky')).toEqual([])
        expectAssetsUnchanged(harness.folder, assetsBefore, 'B31 start expiry leaves assets alone')
      },
    )
  })

  it('B31: nothing other than starting and listing empties the bin — saving, loading, renaming, duplicating, creating a new board, uploading an image, or GET /api/vault leave an expired entry untouched until GET /api/boards runs', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-b31-nothing-else-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const doomed = makeSampleBoard('Doomed', 'Will expire')
      const reqDoomed = buildWholeSave(doomed, { id: 'id-doomed', savedBy: 'naky' }, null, { at: T_BASE - 2000 })
      expect((await saveNewBoard(harness, reqDoomed)).status).toBe(200)

      const other1 = makeSampleBoard('Other', 'Active board')
      const reqOther1 = buildWholeSave(other1, { id: 'id-other', savedBy: 'naky' }, null, { at: T_BASE - 1000 })
      expect((await saveNewBoard(harness, reqOther1)).status).toBe(200)

      const binName = ((await deleteBoard(harness, 'Doomed.board.jsonl')).json as { ok: true; file: string }).file
      const binFilesBefore = listBinEntries(harness.folder, 'naky')
      expect(binFilesBefore).toContain(binName)

      // Advance past 30 days without restarting or listing.
      clock.set(T_BASE + THIRTY_DAYS_MS + 60_000)

      // Exercise every other route on the server.
      expect((await getVaultInfo(harness)).status).toBe(200)
      expect((await loadBoard(harness, 'Other.board.jsonl')).status).toBe(200)
      expect((await putAsset(harness, IMG_NEW, { board: 'Other.board.jsonl', base: reqOther1.rev })).status).toBe(200)
      const other2 = makeSampleBoard('Other', 'Edited after 30 days', { assetIds: [IMG_NEW.id] })
      const reqOther2 = buildWholeSave(other2, { id: 'id-other', savedBy: 'naky' }, reqOther1.rev, { at: clock.current() })
      expect((await saveBoard(harness, 'Other.board.jsonl', reqOther2)).status).toBe(200)
      expect((await duplicateBoard(harness, 'Other.board.jsonl')).status).toBe(200)
      expect((await renameBoard(harness, 'Other.board.jsonl', { title: 'Other Renamed' })).status).toBe(200)
      const freshReq = buildWholeSave(makeSampleBoard('Fresh', 'New board'), { id: 'id-fresh', savedBy: 'naky' }, null, { at: clock.current() })
      expect((await saveNewBoard(harness, freshReq)).status).toBe(200)

      // The expired bin entry and all its companion files MUST still be in bin/.
      expect(listBinEntries(harness.folder, 'naky')).toEqual(binFilesBefore)

      // Now GET /api/boards runs -> the expired bin entry is removed.
      const listed = await listBoards(harness)
      expect(listed.status).toBe(200)
      expect(listed.json!.deleted).toEqual([])
      expect(listBinEntries(harness.folder, 'naky')).toEqual([])
    })
  })
})

// =================================================================================================
// 6. A tab on a deleted board (rule B32, Deleting row 5, HTTP + HttpBoardStore + Autosaver)
// =================================================================================================

describe('6. A tab on a deleted board (rule B32, Deleting row 5)', () => {
  it('B32 (HTTP): while a board lies in this computer’s bin and absent from boards/, save and image upload answer HTTP 410 { ok: false, error: "deleted" } writing nothing, and load answers 200 { state: "gone" }', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-b32-http-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const b1 = makeSampleBoard('Sleeves', 'Open in tab')
      const req1 = buildWholeSave(b1, { id: 'id-b32-http', savedBy: 'naky' }, null, { at: T_BASE - 1000 })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Sleeves.board.jsonl')

      expect((await deleteBoard(harness, 'Sleeves.board.jsonl')).status).toBe(200)
      const afterDelete = snapshotTree(harness.folder)
      const assetsBefore = snapshotAssetsDir(harness.folder)

      // Save without title change (ops-only) -> 410 deleted.
      const b2 = clone(b1)
      b2.objects.push(makeCompactText('txt-lost', { text: 'Unsaved edit' }))
      const opsReq = buildOpsSave(b1, b2, { id: 'id-b32-http', savedBy: 'naky' }, req1.rev)
      const rOps = await saveBoard(harness, 'Sleeves.board.jsonl', opsReq)
      expect(rOps.status).toBe(410)
      expect(rOps.json).toEqual({ ok: false, error: 'deleted' })

      // Save with title change (whole board) -> 410 deleted.
      const b3 = clone(b2)
      b3.title = 'Retitled after delete'
      const wholeReq = buildWholeSave(b3, { id: 'id-b32-http', savedBy: 'naky' }, req1.rev)
      const rWhole = await saveBoard(harness, 'Sleeves.board.jsonl', wholeReq)
      expect(rWhole.status).toBe(410)
      expect(rWhole.json).toEqual({ ok: false, error: 'deleted' })

      // Image upload -> 410 deleted, image NOT written to assets/.
      const rImg = await putAsset(harness, IMG_NEW, { board: 'Sleeves.board.jsonl', base: req1.rev })
      expect(rImg.status).toBe(410)
      expect(rImg.json).toEqual({ ok: false, error: 'deleted' })

      // Load -> 200 { state: 'gone', device }.
      const rLoad = await loadBoard(harness, 'Sleeves.board.jsonl')
      expect(rLoad.status).toBe(200)
      expect(rLoad.json).toEqual({ state: 'gone', device: 'naky' })

      expectAssetsUnchanged(harness.folder, assetsBefore, 'B32 writes no image')
      expect(snapshotTree(harness.folder)).toBe(afterDelete)
    })
  })

  it('B32 / save-by-id (point 4): if a new board takes the same file name while the old one is still in the bin, a save/image with the old id answers 410 deleted, without id answers 409 conflict, and the new board saves normally', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-b32-recreated-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const oldBoard = makeSampleBoard('Sleeves', 'Old')
      const reqOld = buildWholeSave(oldBoard, { id: 'id-old', savedBy: 'naky' }, null, { at: T_BASE - 1000 })
      expect((await saveNewBoard(harness, reqOld)).json?.file).toBe('Sleeves.board.jsonl')
      expect((await deleteBoard(harness, 'Sleeves.board.jsonl')).status).toBe(200)

      // A new board takes Sleeves.board.jsonl.
      const newBoard = makeSampleBoard('Sleeves', 'New')
      const reqNew = buildWholeSave(newBoard, { id: 'id-new', savedBy: 'naky' }, null, { at: T_BASE + 1000 })
      expect((await saveNewBoard(harness, reqNew)).json?.file).toBe('Sleeves.board.jsonl')
      const beforeOldAttempts = snapshotTree(harness.folder)

      // With `id: 'id-old'`: Sleeves.board.jsonl holds 'id-new', not 'id-old'; 'id-old' is in the bin -> 410 deleted.
      const oldEditWithId = buildWholeSaveWithId(makeSampleBoard('Sleeves', 'Old edit with id'), { id: 'id-old', savedBy: 'naky' }, reqOld.rev)
      const oldResWithId = await saveBoardWithId(harness, 'Sleeves.board.jsonl', oldEditWithId)
      expect(oldResWithId.status).toBe(410)
      expect(oldResWithId.json).toEqual({ ok: false, error: 'deleted' })

      const oldImgWithId = await putAssetWithId(harness, IMG_NEW, { board: 'Sleeves.board.jsonl', base: reqOld.rev, id: 'id-old' })
      expect(oldImgWithId.status).toBe(410)
      expect(oldImgWithId.json).toEqual({ ok: false, error: 'deleted' })

      // Without `id`: resolved by file name alone -> Sleeves.board.jsonl exists -> 409 conflict (not 410 deleted).
      const oldEditNoId = buildWholeSave(makeSampleBoard('Sleeves', 'Old edit no id'), { id: 'id-old', savedBy: 'naky' }, reqOld.rev)
      const oldResNoId = await saveBoard(harness, 'Sleeves.board.jsonl', oldEditNoId)
      expect(oldResNoId.status).toBe(409)
      expect(oldResNoId.json?.error).toBe('conflict')
      expect(snapshotTree(harness.folder)).toBe(beforeOldAttempts)

      // New tab saving against new rev (with its own id) succeeds.
      const newEdit = buildWholeSaveWithId(makeSampleBoard('Sleeves', 'New edit'), { id: 'id-new', savedBy: 'naky' }, reqNew.rev)
      const newRes = await saveBoardWithId(harness, 'Sleeves.board.jsonl', newEdit)
      expect(newRes.status).toBe(200)
    })
  })

  it('B32 (Deleting row 5, HttpBoardStore): saving (with or without a new image) after the board was deleted is refused, writes nothing, and rejects with the exact deleted sentence', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-b32-store-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const store = new HttpBoardStore({
        baseUrl: harness.url,
        token: harness.token,
        views: createViewStore(() => undefined),
        board: null,
      })
      const d1 = plainDoc('Sleeves')
      const t1 = await store.save(d1, ABSENT, none)
      expect(listBoardFiles(harness.folder)).toEqual(['Sleeves.board.jsonl'])

      // Delete the board while this store stays open on it.
      expect((await deleteBoard(harness, 'Sleeves.board.jsonl')).status).toBe(200)
      const afterDelete = snapshotTree(harness.folder)
      const assetsBefore = snapshotAssetsDir(harness.folder)

      // 1. Plain edit save.
      const d2: BoardDoc = { ...clone(d1), objects: [...d1.objects, makeCompactText('txt-after-del', { text: 'Edit after delete' })] }
      const err1 = await store.save(d2, t1, none).catch((e: unknown) => e)
      expect(err1).toBeInstanceOf(Error)
      expect(err1).not.toBeInstanceOf(VaultUnreachableError)
      expect(err1).not.toBeInstanceOf(StorageBusyError)
      expect((err1 as Error).message).toBe(DELETED_BOARD_MESSAGE)

      // 2. Edit adding a new image (hits PUT /api/assets first -> 410 deleted -> same exact sentence, no image written).
      const d3 = plainDoc('Sleeves', [IMG_NEW.id])
      const err2 = await store.save(d3, t1, having(IMG_NEW)).catch((e: unknown) => e)
      expect(err2).toBeInstanceOf(Error)
      expect(err2).not.toBeInstanceOf(VaultUnreachableError)
      expect(err2).not.toBeInstanceOf(StorageBusyError)
      expect((err2 as Error).message).toBe(DELETED_BOARD_MESSAGE)

      expectAssetsUnchanged(harness.folder, assetsBefore, 'B32 store writes no image')
      expect(snapshotTree(harness.folder)).toBe(afterDelete)
    })
  })

  it('B32 (Deleting row 5, Autosaver): an open tab goes read-only with the exact deleted sentence and schedules no retry, contrasting with a board removed by hand (rule 35)', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-b32-autosaver-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      function makeTab(boardFile: string | null) {
        const store = new HttpBoardStore({
          baseUrl: harness.url,
          token: harness.token,
          views: createViewStore(() => undefined),
          board: boardFile,
        })
        let doc = plainDoc('Initial')
        const conflicts: string[] = []
        const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
        const saver = new Autosaver({
          store,
          getDoc: () => doc,
          bytes: none,
          onStatus: () => {},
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
        return {
          store,
          saver,
          conflicts,
          liveTimers: () => timers.filter((t) => t.live),
          setDoc: (next: BoardDoc) => {
            doc = next
          },
          edit: (next: BoardDoc) => {
            doc = next
            saver.markDirty()
          },
        }
      }

      // Case A: Deleted via Yuriful into this computer's bin -> B32 deleted sentence.
      const tabDeleted = makeTab(null)
      const docA = plainDoc('Sleeves')
      const tokA = await tabDeleted.store.save(docA, ABSENT, none)
      tabDeleted.setDoc(docA)
      tabDeleted.saver.markLoaded(tokA, stateOf(docA))

      expect((await deleteBoard(harness, 'Sleeves.board.jsonl')).status).toBe(200)
      const afterDelete = snapshotTree(harness.folder)

      tabDeleted.edit(plainDoc('Sleeves edited'))
      await tabDeleted.saver.flush()
      expect(tabDeleted.conflicts).toEqual([DELETED_BOARD_MESSAGE])
      expect(tabDeleted.saver.state).toEqual({ kind: 'unavailable', message: DELETED_BOARD_MESSAGE })
      expect(tabDeleted.liveTimers()).toEqual([])
      expect(snapshotTree(harness.folder)).toBe(afterDelete)
      tabDeleted.saver.dispose()

      // Case B: Removed by hand from boards/ (NOT in bin) -> rule 35 outside-change sentence.
      const tabOutside = makeTab(null)
      const docB = plainDoc('ManualRemove')
      const tokB = await tabOutside.store.save(docB, ABSENT, none)
      tabOutside.setDoc(docB)
      tabOutside.saver.markLoaded(tokB, stateOf(docB))

      fs.rmSync(path.join(harness.folder, 'boards', 'ManualRemove.board.jsonl'))
      tabOutside.edit(plainDoc('ManualRemove edited'))
      await tabOutside.saver.flush()
      expect(tabOutside.conflicts).toEqual([OUTSIDE_CHANGE_MESSAGE])
      expect(tabOutside.conflicts).not.toContain(DELETED_BOARD_MESSAGE)
      expect(tabOutside.saver.state).toEqual({ kind: 'unavailable', message: OUTSIDE_CHANGE_MESSAGE })
      expect(tabOutside.liveTimers()).toEqual([])
      tabOutside.saver.dispose()
    })
  })
})

// =================================================================================================
// 7. Duplicating (POST /api/boards/<file>/duplicate, rules B35, B36)
// =================================================================================================

describe('7. POST /api/boards/<file>/duplicate (rules B35, B36, 17, W1, W2)', () => {
  it('B35 / B36: duplicating a full board copies every line after the first (same item/frame/wire/asset ids and appearance), gives a new board id and "<title> copy", writes 1 Yuriful history line (base null), puts copy first in list, and leaves original, its history, and assets untouched', async () => {
    const clock = makeManualClock(T_BASE)
    const fullAsset1 = makeAsset('asset-i1', 'hero.png', 'image/png', 10, 64)
    const fullAsset2 = makeAsset('asset-i2', 'side.jpg', 'image/jpeg', 20, 96)
    const fullBoard = { ...makeFullBoard(), title: 'Sleeves' }

    await withClockVault(
      'yuriful-3b-dup-full-',
      (folder) => {
        seedAssetFile(folder, fullAsset1)
        seedAssetFile(folder, fullAsset2)
        seedBoardFile(folder, 'Older.board.jsonl', makeSampleBoard('Older', 'Sibling'), { id: 'id-old', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const req1 = buildWholeSave(fullBoard, { id: 'id-orig-sleeves', savedBy: 'naky' }, null, { at: T_OLDER + 1000 })
        expect((await saveNewBoard(harness, req1)).json?.file).toBe('Sleeves.board.jsonl')
        setFileMtime(path.join(harness.folder, 'boards', 'Sleeves.board.jsonl'), T_OLDER + 1000)

        const origBytesBefore = readBoardBytes(harness.folder, 'Sleeves.board.jsonl')
        const origHistBefore = await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'orig before dup')
        const olderBytesBefore = readBoardBytes(harness.folder, 'Older.board.jsonl')
        const assetsBefore = snapshotAssetsDir(harness.folder)

        // Duplicate at T_BASE.
        const res = await duplicateBoard(harness, 'Sleeves.board.jsonl')
        expect(res.status).toBe(200)
        expect(res.json).toEqual({ ok: true, file: 'Sleeves copy.board.jsonl' })

        // Original, sibling, original history, and assets are completely untouched.
        expect(readBoardBytes(harness.folder, 'Sleeves.board.jsonl').equals(origBytesBefore)).toBe(true)
        expect(readBoardBytes(harness.folder, 'Older.board.jsonl').equals(olderBytesBefore)).toBe(true)
        expect(await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'orig after dup')).toEqual(origHistBefore)
        expectAssetsUnchanged(harness.folder, assetsBefore, 'B35 duplicate touches no asset')

        // Copy has the EXACT same lines after the first, same appearance, new board id, title "Sleeves copy".
        const origLines = origBytesBefore.toString('utf8').split('\n')
        const copyText = readBoardBytes(harness.folder, 'Sleeves copy.board.jsonl').toString('utf8')
        const copyLines = copyText.split('\n')
        expect(copyLines.slice(1)).toEqual(origLines.slice(1))

        const parsedCopy = readBoardFile(copyText)
        expect(parsedCopy.ok).toBe(true)
        if (parsedCopy.ok) {
          expect(parsedCopy.meta.id).not.toBe('id-orig-sleeves')
          expect(parsedCopy.meta.id).not.toBe('id-old')
          expect(parsedCopy.meta.id.length).toBeGreaterThan(0)
          expect(parsedCopy.meta.savedBy).toBe('naky')
          expect(boardStateEqual(parsedCopy.board, { ...fullBoard, title: 'Sleeves copy' })).toBe(true)
        }

        // Copy's history: 1 line, author { kind: 'yuriful', why: 'duplicate' }, base null, replay matches file.
        const copyHist = await assertBoardHistoryMatchesFile(harness, 'Sleeves copy.board.jsonl', 'copy history')
        expect(copyHist).toHaveLength(1)
        expect(copyHist[0]!.base).toBeNull()
        expect(copyHist[0]!.author).toEqual({ kind: 'yuriful', why: 'duplicate' })

        // Copy appears first in list (B36).
        const rows = ownBoardRows((await listBoards(harness)).json!.boards)
        expect(rows.map((r) => r.file)).toEqual(['Sleeves copy.board.jsonl', 'Sleeves.board.jsonl', 'Older.board.jsonl'])
        expectChangedCloseTo(rows[0]!.changed, T_BASE, 'duplicate changed time')
      },
    )
  })

  it('B35: copy title numbering ("copy", "copy 2", "copy 3"), case-insensitive taken-title check, bin excluded, "copy copy", special titles, and separate file-name collision', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-dup-naming-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const seed = async (title: string, id: string) => {
        const req = buildWholeSave(makeSampleBoard(title, `Body ${id}`), { id, savedBy: 'naky' }, null, { at: clock.current() })
        const res = await saveNewBoard(harness, req)
        expect(res.status).toBe(200)
        return res.json!.file as string
      }

      await seed('Sleeves', 'id-sl')
      const r1 = await duplicateBoard(harness, 'Sleeves.board.jsonl')
      expect(r1.json).toEqual({ ok: true, file: 'Sleeves copy.board.jsonl' })

      const r2 = await duplicateBoard(harness, 'Sleeves.board.jsonl')
      expect(r2.json).toEqual({ ok: true, file: 'Sleeves copy 2.board.jsonl' })

      const r3 = await duplicateBoard(harness, 'Sleeves.board.jsonl')
      expect(r3.json).toEqual({ ok: true, file: 'Sleeves copy 3.board.jsonl' })

      // Duplicate of "Sleeves copy" is "Sleeves copy copy".
      const rCopyCopy = await duplicateBoard(harness, 'Sleeves copy.board.jsonl')
      expect(rCopyCopy.json).toEqual({ ok: true, file: 'Sleeves copy copy.board.jsonl' })
      const pCC = readBoardFile(readBoardBytes(harness.folder, 'Sleeves copy copy.board.jsonl').toString('utf8'))
      expect(pCC.ok && pCC.board.title).toBe('Sleeves copy copy')

      // Delete "Sleeves copy" into the bin -> bin does NOT count as taken -> next duplicate gets "Sleeves copy" again!
      expect((await deleteBoard(harness, 'Sleeves copy.board.jsonl')).status).toBe(200)
      const rAfterBin = await duplicateBoard(harness, 'Sleeves.board.jsonl')
      expect(rAfterBin.json).toEqual({ ok: true, file: 'Sleeves copy.board.jsonl' })

      // Case-insensitive title check across a differently-named file:
      // "CaseRef" with another file holding title "caseref copy" -> duplicate gets "CaseRef copy 2".
      await seed('CaseRef', 'id-cr')
      seedBoardFile(harness.folder, 'unrelated-name.board.jsonl', makeSampleBoard('caseref copy', 'Different case'), { id: 'id-cr-taken', savedBy: 'naky' }, T_OLDER)
      const rCaseTaken = await duplicateBoard(harness, 'CaseRef.board.jsonl')
      expect(rCaseTaken.json).toEqual({ ok: true, file: 'CaseRef copy 2.board.jsonl' })
      const pCaseTaken = readBoardFile(readBoardBytes(harness.folder, 'CaseRef copy 2.board.jsonl').toString('utf8'))
      expect(pCaseTaken.ok && pCaseTaken.board.title).toBe('CaseRef copy 2')

      // Forbidden chars ("Album: rev 2?"), empty-ish ("???"), and numbered title ("Moodboard 2").
      const albFile = await seed('Album: rev 2?', 'id-alb')
      const rAlb = await duplicateBoard(harness, albFile)
      expect(rAlb.json).toEqual({ ok: true, file: 'Album rev 2 copy.board.jsonl' })
      const pAlb = readBoardFile(readBoardBytes(harness.folder, 'Album rev 2 copy.board.jsonl').toString('utf8'))
      expect(pAlb.ok && pAlb.board.title).toBe('Album: rev 2? copy')

      const qFile = await seed('???', 'id-q')
      const rQ = await duplicateBoard(harness, qFile)
      expect(rQ.json).toEqual({ ok: true, file: 'copy.board.jsonl' })
      const pQ = readBoardFile(readBoardBytes(harness.folder, 'copy.board.jsonl').toString('utf8'))
      expect(pQ.ok && pQ.board.title).toBe('??? copy')

      const numFile = await seed('Moodboard 2', 'id-m2')
      const rNum = await duplicateBoard(harness, numFile)
      expect(rNum.json).toEqual({ ok: true, file: 'Moodboard 2 copy.board.jsonl' })

      // File name taken by a board with a DIFFERENT title: title is "Poster copy", file gets "Poster copy 2.board.jsonl" (B19).
      await seed('Poster', 'id-poster')
      seedBoardFile(harness.folder, 'Poster copy.board.jsonl', makeSampleBoard('Not Poster Copy', 'Occupying file name'), { id: 'id-occupier', savedBy: 'naky' }, T_OLDER)
      const rFileCol = await duplicateBoard(harness, 'Poster.board.jsonl')
      expect(rFileCol.json).toEqual({ ok: true, file: 'Poster copy 2.board.jsonl' })
      const pFileCol = readBoardFile(readBoardBytes(harness.folder, 'Poster copy 2.board.jsonl').toString('utf8'))
      expect(pFileCol.ok && pFileCol.board.title).toBe('Poster copy')
    })
  })

  it('B35 / B25: duplicating one of two files holding the same id gives a new id distinct from both and leaves both files and histories untouched', async () => {
    await withPreparedVault('yuriful-3b-dup-b25-', undefined, { device: 'naky' }, async (harness) => {
      const m1 = makeSampleBoard('Moodboard', 'Shared')
      const req1 = buildWholeSave(m1, { id: 'shared-dup-id', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      await harness.stop()
      const conflictFile = 'Conflict.board.jsonl'
      fs.copyFileSync(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'), path.join(harness.folder, 'boards', conflictFile))
      await harness.start()

      const origHist = await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'orig')
      const confHist = await assertBoardHistoryMatchesFile(harness, conflictFile, 'conflict')

      const res = await duplicateBoard(harness, conflictFile)
      expect(res.status).toBe(200)
      const copyFile = (res.json as { ok: true; file: string }).file
      const parsed = readBoardFile(readBoardBytes(harness.folder, copyFile).toString('utf8'))
      expect(parsed.ok).toBe(true)
      if (parsed.ok) expect(parsed.meta.id).not.toBe('shared-dup-id')

      expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'orig untouched')).toEqual(origHist)
      expect(await assertBoardHistoryMatchesFile(harness, conflictFile, 'conflict untouched')).toEqual(confHist)
      expect(await assertBoardHistoryMatchesFile(harness, copyFile, 'copy history')).toHaveLength(1)
    })
  })

  it(
    'B35 / B10 / rules 17, W1, W2: duplicate refuses held, unwritable, newer, unreadable, missing, binned, and bad-name requests without changing anything',
    async () => {
      await withNamedPreparedVault(
        'Studio dup',
        (folder) => {
          seedBoardFile(folder, 'Good.board.jsonl', makeSampleBoard('Good', 'Ok'), { id: 'id-good', savedBy: 'naky' }, T_OLDER)
          seedBoardFile(folder, 'ToBin.board.jsonl', makeSampleBoard('ToBin', 'Binned'), { id: 'id-bin', savedBy: 'naky' }, T_OLDER)
          seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-fut', title: 'Future', format: 9 })
          seedUnreadableBoardFile(folder, 'Broken.board.jsonl')
        },
        { device: 'naky', busyWaitMs: 200 },
        async (harness) => {
          expect((await deleteBoard(harness, 'ToBin.board.jsonl')).status).toBe(200)
          // Opened once first, so the line its first opening records (Slice 3 plan, "Settled while 3a was built", point 3) is in the snapshot.
          expect((await loadBoard(harness, 'Good.board.jsonl')).status).toBe(200)
          const before = snapshotTree(harness.folder)

          // Newer -> 409 newer.
          const rNewer = await duplicateBoard(harness, 'Future.board.jsonl')
          expect(rNewer.status).toBe(409)
          expect(rNewer.json?.error).toBe('newer')

          // Unreadable -> 409 conflict (outside: true).
          const rBroken = await duplicateBoard(harness, 'Broken.board.jsonl')
          expect(rBroken.status).toBe(409)
          expect(rBroken.json).toEqual({ ok: false, error: 'conflict', outside: true })

          // Missing -> 409 conflict (outside: true).
          const rMissing = await duplicateBoard(harness, 'Missing.board.jsonl')
          expect(rMissing.status).toBe(409)
          expect(rMissing.json).toEqual({ ok: false, error: 'conflict', outside: true })

          // In the bin -> 410 deleted.
          const rBinned = await duplicateBoard(harness, 'ToBin.board.jsonl')
          expect(rBinned.status).toBe(410)
          expect(rBinned.json).toEqual({ ok: false, error: 'deleted' })

          // Invalid names -> 400 bad-request.
          for (const badName of ['plain.txt', '._Good.board.jsonl', 'new', '../Good.board.jsonl']) {
            const rBad = await duplicateBoard(harness, badName)
            expect(rBad.status, badName).toBe(400)
            expect(rBad.json?.error, badName).toBe('bad-request')
          }

          // Held source file -> 503 busy.
          const releaseHold = fakeHoldForReadAndWrite(path.join(harness.folder, 'boards', 'Good.board.jsonl'))
          try {
            const rBusy = await duplicateBoard(harness, 'Good.board.jsonl')
            expect(rBusy.status).toBe(503)
            expect(rBusy.json).toEqual({ ok: false, error: 'busy', file: 'Good.board.jsonl' })
          } finally {
            await releaseHold()
          }

          // Unwritable boards/ -> 507 cannot-write.
          for (const [code, reason] of [
            ['EACCES', 'permission'],
            ['ENOSPC', 'full'],
          ] as const) {
            const releaseNoWrite = fakeRefusingWrites(path.join(harness.folder, 'boards'), code)
            try {
              const rNw = await duplicateBoard(harness, 'Good.board.jsonl')
              expect(rNw.status, code).toBe(507)
              expect(rNw.json, code).toEqual({
                ok: false,
                error: 'cannot-write',
                reason,
                place: 'Studio dup/boards',
                code,
              })
            } finally {
              await releaseNoWrite()
            }
          }

          expect(snapshotTree(harness.folder)).toBe(before)
        },
      )
    },
    15_000,
  )
})

// =================================================================================================
// 8. Per-board waiting lines (rule B38)
// =================================================================================================

describe('8. Concurrency and per-board waiting lines (rule B38)', () => {
  it(
    'B38: rename, duplicate, delete, and restore on other boards all complete without waiting for a held save on Alpha',
    async () => {
      let seedA!: ReturnType<typeof seedBoardFile>
      await withPreparedVault(
        'yuriful-3b-b38-other-',
        (folder) => {
          seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A1'), { id: 'id-a', savedBy: 'naky' })
          seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'B1'), { id: 'id-b', savedBy: 'naky' })
          seedBoardFile(folder, 'Gamma.board.jsonl', makeSampleBoard('Gamma', 'G1'), { id: 'id-g', savedBy: 'naky' })
          seedBoardFile(folder, 'Delta.board.jsonl', makeSampleBoard('Delta', 'D1'), { id: 'id-d', savedBy: 'naky' })
        },
        { device: 'naky' },
        async (harness) => {
          const hold = fakeHoldRenameWithSignal(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'))
          try {
            const reqA = buildWholeSave(makeSampleBoard('Alpha', 'A2 held'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
            let aSettled = false
            const saveAPromise = saveBoard(harness, 'Alpha.board.jsonl', reqA).finally(() => {
              aSettled = true
            })
            await hold.firstAttempt

            const rRen = await renameBoard(harness, 'Beta.board.jsonl', { title: 'Beta Renamed' })
            expect(rRen.status).toBe(200)
            expect(rRen.json).toEqual({ ok: true, file: 'Beta Renamed.board.jsonl' })
            expect(aSettled, 'rename on Beta finished while Alpha was still held').toBe(false)

            const rDup = await duplicateBoard(harness, 'Gamma.board.jsonl')
            expect(rDup.status).toBe(200)
            expect(rDup.json).toEqual({ ok: true, file: 'Gamma copy.board.jsonl' })
            expect(aSettled, 'duplicate on Gamma finished while Alpha was still held').toBe(false)

            const rDel = await deleteBoard(harness, 'Delta.board.jsonl')
            expect(rDel.status).toBe(200)
            expect(aSettled, 'delete on Delta finished while Alpha was still held').toBe(false)
            const binDelta = (rDel.json as { ok: true; file: string }).file

            const rRest = await restoreBoard(harness, binDelta)
            expect(rRest.status).toBe(200)
            expect(rRest.json).toEqual({ ok: true, file: 'Delta.board.jsonl' })
            expect(aSettled, 'restore of Delta finished while Alpha was still held').toBe(false)

            hold.release()
            const resA = await saveAPromise
            expect(resA.status).toBe(200)
          } finally {
            hold.release()
          }
        },
      )
    },
    15_000,
  )

  it(
    'B38: rename, duplicate, and delete on Alpha each wait their turn behind a held save on Alpha and observe the saved board',
    async () => {
      // 1. Rename waits behind save on the same board.
      let seed1!: ReturnType<typeof seedBoardFile>
      await withPreparedVault(
        'yuriful-3b-b38-same-rename-',
        (folder) => {
          seed1 = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Before save'), { id: 'id-a1', savedBy: 'naky' })
        },
        { device: 'naky' },
        async (harness) => {
          const hold = fakeHoldRenameWithSignal(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'))
          try {
            const reqA = buildWholeSave(makeSampleBoard('Alpha', 'Saved before rename'), { id: 'id-a1', savedBy: 'naky' }, seed1.rev)
            const saveP = saveBoard(harness, 'Alpha.board.jsonl', reqA)
            await hold.firstAttempt

            let actionSettled = false
            const renameP = renameBoard(harness, 'Alpha.board.jsonl', { title: 'Alpha Renamed' }).finally(() => {
              actionSettled = true
            })
            await delay(150)
            expect(actionSettled, 'rename waits while save on Alpha is held').toBe(false)

            hold.release()
            const [resSave, resRen] = await Promise.all([saveP, renameP])
            expect(resSave.status).toBe(200)
            expect(resRen.status).toBe(200)
            expect(resRen.json).toEqual({ ok: true, file: 'Alpha Renamed.board.jsonl' })

            const text = readBoardBytes(harness.folder, 'Alpha Renamed.board.jsonl').toString('utf8')
            expect(text).toContain('Saved before rename')
            expect(text).toContain('"title":"Alpha Renamed"')
            await assertBoardHistoryMatchesFile(harness, 'Alpha Renamed.board.jsonl', 'B38 save then rename')
          } finally {
            hold.release()
          }
        },
      )

      // 2. Duplicate waits behind save on the same board.
      let seed2!: ReturnType<typeof seedBoardFile>
      await withPreparedVault(
        'yuriful-3b-b38-same-dup-',
        (folder) => {
          seed2 = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Before save'), { id: 'id-a2', savedBy: 'naky' })
        },
        { device: 'naky' },
        async (harness) => {
          const hold = fakeHoldRenameWithSignal(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'))
          try {
            const reqA = buildWholeSave(makeSampleBoard('Alpha', 'Saved before dup'), { id: 'id-a2', savedBy: 'naky' }, seed2.rev)
            const saveP = saveBoard(harness, 'Alpha.board.jsonl', reqA)
            await hold.firstAttempt

            let actionSettled = false
            const dupP = duplicateBoard(harness, 'Alpha.board.jsonl').finally(() => {
              actionSettled = true
            })
            await delay(150)
            expect(actionSettled, 'duplicate waits while save on Alpha is held').toBe(false)

            hold.release()
            const [resSave, resDup] = await Promise.all([saveP, dupP])
            expect(resSave.status).toBe(200)
            expect(resDup.status).toBe(200)
            expect(resDup.json).toEqual({ ok: true, file: 'Alpha copy.board.jsonl' })
            expect(readBoardBytes(harness.folder, 'Alpha copy.board.jsonl').toString('utf8')).toContain('Saved before dup')
          } finally {
            hold.release()
          }
        },
      )

      // 3. Delete waits behind save on the same board.
      let seed3!: ReturnType<typeof seedBoardFile>
      await withPreparedVault(
        'yuriful-3b-b38-same-del-',
        (folder) => {
          seed3 = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Before save'), { id: 'id-a3', savedBy: 'naky' })
        },
        { device: 'naky' },
        async (harness) => {
          const hold = fakeHoldRenameWithSignal(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'))
          try {
            const reqA = buildWholeSave(makeSampleBoard('Alpha', 'Saved before delete'), { id: 'id-a3', savedBy: 'naky' }, seed3.rev)
            const saveP = saveBoard(harness, 'Alpha.board.jsonl', reqA)
            await hold.firstAttempt

            let actionSettled = false
            const delP = deleteBoard(harness, 'Alpha.board.jsonl').finally(() => {
              actionSettled = true
            })
            await delay(150)
            expect(actionSettled, 'delete waits while save on Alpha is held').toBe(false)

            hold.release()
            const [resSave, resDel] = await Promise.all([saveP, delP])
            expect(resSave.status).toBe(200)
            expect(resDel.status).toBe(200)
            const binFile = (resDel.json as { ok: true; file: string }).file
            expect(fs.readFileSync(path.join(binDirPath(harness.folder, 'naky'), binFile), 'utf8')).toContain('Saved before delete')
          } finally {
            hold.release()
          }
        },
      )
    },
    20_000,
  )
})

// =================================================================================================
// 10. Rule 28 and 28d on the four new routes
// =================================================================================================

interface ActionRouteSpec {
  label: string
  method: string
  path: string
  headers?: Record<string, string>
  body?: Buffer
}

/** The four routes, each with the body the list sends: the board's id is `boardId` (every caller seeds `id-a`). */
function buildAll3bRoutes(boardFile: string, binFile: string, boardId = 'id-a'): ActionRouteSpec[] {
  return [
    {
      label: 'POST /api/boards/<file>/rename',
      method: 'POST',
      path: `/api/boards/${encodeURIComponent(boardFile)}/rename`,
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from(JSON.stringify({ id: boardId, title: 'Unauthorized Rename' }), 'utf8'),
    },
    {
      label: 'POST /api/boards/<file>/duplicate',
      method: 'POST',
      path: `/api/boards/${encodeURIComponent(boardFile)}/duplicate`,
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from(JSON.stringify({ id: boardId }), 'utf8'),
    },
    {
      label: 'POST /api/boards/<file>/delete',
      method: 'POST',
      path: `/api/boards/${encodeURIComponent(boardFile)}/delete`,
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from(JSON.stringify({ id: boardId }), 'utf8'),
    },
    {
      label: 'POST /api/bin/<bin>/restore',
      method: 'POST',
      path: `/api/bin/${encodeURIComponent(binFile)}/restore`,
    },
  ]
}

async function expectRefusedAndFolderUnchanged(
  harness: VaultHarness,
  port: number,
  route: ActionRouteSpec,
  extraHeaders: Record<string, string>,
  expectedStatus: number,
  label: string,
): Promise<void> {
  const before = snapshotTree(harness.folder)
  const headers: Record<string, string> = {
    Host: `127.0.0.1:${port}`,
    ...(route.headers ?? {}),
    ...extraHeaders,
  }
  const res = await rawLoopbackRequest(port, route.path, route.method, headers, route.body)
  expect(res.status, `${route.label} (${label}): expected ${expectedStatus}`).toBe(expectedStatus)
  expect(snapshotTree(harness.folder), `${route.label} (${label}): folder unchanged`).toBe(before)
}

describe('10. Rule 28 and 28d on the four new 3b routes', () => {
  it('rule 28 (row 1): from the app page with cookie, vault-key cookie, or bearer token, all four 3b routes are answered', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-r28-row1-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const key = await getVaultKey(harness)
      const authModes: Array<[string, Record<string, string>]> = [
        ['cookie', { Origin: harness.url, Cookie: `${TOKEN_COOKIE}=${harness.token}` }],
        ['vault-key cookie', { Origin: harness.url, Cookie: `${vaultTokenCookieName(key)}=${harness.token}` }],
        ['bearer', { Origin: harness.url, Authorization: `Bearer ${harness.token}` }],
      ]

      let idx = 1
      for (const [label, auth] of authModes) {
        const startName = `Auth ${idx}`
        const req = buildWholeSave(makeSampleBoard(startName, `Body ${label}`), { id: `id-auth-${idx}`, savedBy: 'naky' }, null, { at: clock.current() })
        expect((await saveNewBoard(harness, req)).status).toBe(200)
        const file = `${startName}.board.jsonl`

        const rDup = await duplicateBoard(harness, file, auth)
        expect(rDup.status, `duplicate (${label})`).toBe(200)

        const rRen = await renameBoard(harness, file, { title: `Renamed ${idx}` }, { ...auth, 'Content-Type': 'application/json' })
        expect(rRen.status, `rename (${label})`).toBe(200)
        const renamedFile = (rRen.json as { ok: true; file: string }).file

        clock.advance(2000)
        const rDel = await deleteBoard(harness, renamedFile, auth)
        expect(rDel.status, `delete (${label})`).toBe(200)
        const binName = (rDel.json as { ok: true; file: string }).file

        const rRest = await restoreBoard(harness, binName, auth)
        expect(rRest.status, `restore (${label})`).toBe(200)
        idx++
      }
    })
  })

  it('rule 28 (row 2): from the app page without a token or with a wrong token, all four 3b routes are refused (401) and change nothing', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-r28-row2-',
      (folder) => {
        seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Protected'), { id: 'id-a', savedBy: 'naky' })
        seedBoardFile(folder, 'Binned.board.jsonl', makeSampleBoard('Binned', 'In bin'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const binFile = ((await deleteBoard(harness, 'Binned.board.jsonl')).json as { ok: true; file: string }).file
        const port = Number(new URL(harness.url).port)
        const routes = buildAll3bRoutes('Alpha.board.jsonl', binFile)
        const badAuth: Array<[string, Record<string, string>]> = [
          ['no token', { Origin: harness.url }],
          ['wrong cookie token', { Origin: harness.url, Cookie: `${TOKEN_COOKIE}=wrong-token` }],
          ['wrong bearer token', { Origin: harness.url, Authorization: 'Bearer wrong-token' }],
        ]
        for (const route of routes) {
          for (const [label, headers] of badAuth) {
            await expectRefusedAndFolderUnchanged(harness, port, route, headers, 401, label)
          }
        }
      },
    )
  })

  it('rule 28 (row 3): from another site Origin, Referer, or Sec-Fetch-Site (with or without token), all four 3b routes are refused (403) and change nothing', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-r28-row3-',
      (folder) => {
        seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Protected'), { id: 'id-a', savedBy: 'naky' })
        seedBoardFile(folder, 'Binned.board.jsonl', makeSampleBoard('Binned', 'In bin'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const binFile = ((await deleteBoard(harness, 'Binned.board.jsonl')).json as { ok: true; file: string }).file
        const port = Number(new URL(harness.url).port)
        const otherPort = port === 65534 ? 65533 : port + 1
        const routes = buildAll3bRoutes('Alpha.board.jsonl', binFile)
        const crossSiteCases: Array<[string, Record<string, string>]> = [
          ['evil Origin, no token', { Origin: 'https://evil.example' }],
          ['evil Origin, cookie token', { Origin: 'https://evil.example', Cookie: `${TOKEN_COOKIE}=${harness.token}` }],
          ['evil Origin, bearer token', { Origin: 'https://evil.example', Authorization: `Bearer ${harness.token}` }],
          ['other port Origin, bearer token', { Origin: `http://127.0.0.1:${otherPort}`, Authorization: `Bearer ${harness.token}` }],
          ['evil Referer, bearer token', { Referer: 'https://evil.example/page', Authorization: `Bearer ${harness.token}` }],
          ['cross-site Sec-Fetch-Site, bearer token', { 'Sec-Fetch-Site': 'cross-site', Authorization: `Bearer ${harness.token}` }],
        ]
        for (const route of routes) {
          for (const [label, headers] of crossSiteCases) {
            await expectRefusedAndFolderUnchanged(harness, port, route, headers, 403, label)
          }
        }
      },
    )
  })

  it('rule 28 (row 4): from no page (script), all four 3b routes are refused without token (401) and answered with bearer or cookie token', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-r28-row4-',
      (folder) => {
        seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Script'), { id: 'id-a', savedBy: 'naky' })
        seedBoardFile(folder, 'Binned.board.jsonl', makeSampleBoard('Binned', 'In bin'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const binFile = ((await deleteBoard(harness, 'Binned.board.jsonl')).json as { ok: true; file: string }).file
        const port = Number(new URL(harness.url).port)
        const routes = buildAll3bRoutes('Alpha.board.jsonl', binFile)
        for (const route of routes) {
          await expectRefusedAndFolderUnchanged(harness, port, route, {}, 401, 'no origin, no token')
        }

        let currentFile = 'Alpha.board.jsonl'
        let n = 1
        for (const [label, auth] of [
          ['bearer', { Authorization: `Bearer ${harness.token}` }],
          ['cookie', { Cookie: `${TOKEN_COOKIE}=${harness.token}` }],
        ] as const) {
          expect((await duplicateBoard(harness, currentFile, auth)).status, `dup (${label})`).toBe(200)
          const ren = await renameBoard(harness, currentFile, { title: `Script ${n}` }, { ...auth, 'Content-Type': 'application/json' })
          expect(ren.status, `rename (${label})`).toBe(200)
          currentFile = (ren.json as { ok: true; file: string }).file
          clock.advance(2000)
          const del = await deleteBoard(harness, currentFile, auth)
          expect(del.status, `delete (${label})`).toBe(200)
          const rest = await restoreBoard(harness, (del.json as { ok: true; file: string }).file, auth)
          expect(rest.status, `restore (${label})`).toBe(200)
          currentFile = (rest.json as { ok: true; file: string }).file
          n++
        }
      },
    )
  })

  it('rule 28 (row 5): addressed by another Host or port, all four 3b routes are refused (403) even with valid token; loopback Hosts succeed', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-r28-row5-',
      (folder) => {
        seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Host guarded'), { id: 'id-a', savedBy: 'naky' })
        seedBoardFile(folder, 'Binned.board.jsonl', makeSampleBoard('Binned', 'In bin'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const binFile = ((await deleteBoard(harness, 'Binned.board.jsonl')).json as { ok: true; file: string }).file
        const port = Number(new URL(harness.url).port)
        const wrongPort = port === 65534 ? 65533 : port + 1
        const routes = buildAll3bRoutes('Alpha.board.jsonl', binFile)
        const badHosts = [`evil.example:${port}`, 'evil.example', `127.0.0.1:${wrongPort}`, `192.168.1.50:${port}`]

        for (const route of routes) {
          for (const badHost of badHosts) {
            await expectRefusedAndFolderUnchanged(
              harness,
              port,
              route,
              { Host: badHost, Authorization: `Bearer ${harness.token}` },
              403,
              `Host=${badHost}`,
            )
          }
        }

        for (const goodHost of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
          const dupRes = await rawLoopbackRequest(
            port,
            '/api/boards/Alpha.board.jsonl/duplicate',
            'POST',
            { Host: goodHost, Authorization: `Bearer ${harness.token}`, 'Content-Type': 'application/json' },
            JSON.stringify({ id: 'id-a' }),
          )
          expect(dupRes.status, `duplicate Host=${goodHost}`).toBe(200)
        }
      },
    )
  })

  it('rule 28d: all four 3b routes refuse another folder’s X-Yuriful-Vault key with HTTP 409 other-vault and change nothing, accept their own key, and answer 405 for GET', async () => {
    const clock = makeManualClock(T_BASE)
    await withNamedClockVault(
      'Morning Vault',
      (folder) => {
        seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Morning'), { id: 'id-a', savedBy: 'naky' })
        seedBoardFile(folder, 'Binned.board.jsonl', makeSampleBoard('Binned', 'In bin'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky', now: clock.now },
      async (morning) => {
        const binFile = ((await deleteBoard(morning, 'Binned.board.jsonl')).json as { ok: true; file: string }).file
        await withNamedPreparedVault('Afternoon Vault', undefined, { device: 'naky' }, async (afternoon) => {
          const morningKey = await getVaultKey(morning)
          const afternoonKey = await getVaultKey(afternoon)
          expect(morningKey).not.toBe(afternoonKey)

          const port = Number(new URL(morning.url).port)
          const routes = buildAll3bRoutes('Alpha.board.jsonl', binFile)

          for (const route of routes) {
            const before = snapshotTree(morning.folder)
            const res = await rawLoopbackRequest(
              port,
              route.path,
              route.method,
              {
                Host: `127.0.0.1:${port}`,
                ...(route.headers ?? {}),
                Authorization: `Bearer ${morning.token}`,
                [VAULT_HEADER]: afternoonKey,
              },
              route.body,
            )
            expect(res.status, `${route.label} with other vault key`).toBe(409)
            expect(res.json, `${route.label} other-vault body`).toMatchObject({
              ok: false,
              error: 'other-vault',
              folder: 'Morning Vault',
            })
            expect(snapshotTree(morning.folder), `${route.label} leaves folder unchanged`).toBe(before)

            // GET on each POST-only 3b route answers 405 and leaves folder unchanged.
            const wrongMethod = await rawLoopbackRequest(port, route.path, 'GET', {
              Host: `127.0.0.1:${port}`,
              Authorization: `Bearer ${morning.token}`,
              [VAULT_HEADER]: morningKey,
            })
            expect(wrongMethod.status, `GET ${route.label}`).toBe(405)
            expect(snapshotTree(morning.folder), `GET ${route.label} leaves folder unchanged`).toBe(before)
          }

          // With Morning Vault's own key, all four routes succeed.
          const ownAuth = bearerHeaders(morning, { [VAULT_HEADER]: morningKey })
          expect((await duplicateBoard(morning, 'Alpha.board.jsonl', ownAuth)).status).toBe(200)
          const ren = await renameBoard(morning, 'Alpha.board.jsonl', { title: 'Morning Renamed' }, { ...ownAuth, 'Content-Type': 'application/json' })
          expect(ren.status).toBe(200)
          expect((await restoreBoard(morning, binFile, ownAuth)).status).toBe(200)
          expect((await deleteBoard(morning, 'Morning Renamed.board.jsonl', ownAuth)).status).toBe(200)
        })
      },
    )
  })
})

// =================================================================================================
// 11. "A save says which board it is for" (points 1 to 4; load unchanged)
// =================================================================================================

describe('11. A save says which board it is for (points 1 to 4, B23, B25, B26, B32, rule 34)', () => {
  it('B23 / save-by-id (points 1, 2, 3): after another tab’s title-changing save renames the file, a save or image upload to the old name carrying id and old base answers 409 conflict (outside: false) and writes nothing', async () => {
    await withPreparedVault('yuriful-3b-id-after-save-rename-', undefined, { device: 'naky' }, async (harness) => {
      const b1 = makeSampleBoard('Moodboard', 'Shared start')
      const req1 = buildWholeSave(b1, { id: 'id-tab-rename', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json).toEqual({ ok: true, rev: req1.rev, file: 'Moodboard.board.jsonl' })

      // Tab 1 changes the title, renaming Moodboard.board.jsonl -> Album.board.jsonl.
      const b2 = clone(b1)
      b2.title = 'Album'
      const req2 = buildOpsSaveWithId(b1, b2, { id: 'id-tab-rename', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      const saved = await saveBoardWithId(harness, 'Moodboard.board.jsonl', req2)
      expect(saved.status).toBe(200)
      expect(saved.json).toEqual({ ok: true, rev: req2.rev, file: 'Album.board.jsonl' })

      const before = snapshotTree(harness.folder)
      const assetsBefore = snapshotAssetsDir(harness.folder)

      // Tab 2 still targets Moodboard.board.jsonl with id and old base -> found by id -> rule 34 (outside: false).
      const tab2Edit = buildWholeSaveWithId(makeSampleBoard('Moodboard', 'Tab 2 edit'), { id: 'id-tab-rename', savedBy: 'naky' }, req1.rev)
      const rSave = await saveBoardWithId(harness, 'Moodboard.board.jsonl', tab2Edit)
      expect(rSave.status).toBe(409)
      expect(rSave.json).toEqual({ ok: false, error: 'conflict', outside: false })

      const rImg = await putAssetWithId(harness, IMG_NEW, { board: 'Moodboard.board.jsonl', base: req1.rev, id: 'id-tab-rename' })
      expect(rImg.status).toBe(409)
      expect(rImg.json).toEqual({ ok: false, error: 'conflict', outside: false })

      expectAssetsUnchanged(harness.folder, assetsBefore, 'tab 2 image after save rename')
      expect(snapshotTree(harness.folder)).toBe(before)
    })
  })

  it('B23 / save-by-id (points 1, 2, 3): after the rename route renames the file, a save or image upload to the old name carrying id and old base answers 409 conflict (outside: false) and writes nothing', async () => {
    await withPreparedVault('yuriful-3b-id-after-route-rename-', undefined, { device: 'naky' }, async (harness) => {
      const b1 = makeSampleBoard('Moodboard', 'Shared start')
      const req1 = buildWholeSave(b1, { id: 'id-route-rename', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json).toEqual({ ok: true, rev: req1.rev, file: 'Moodboard.board.jsonl' })

      const renamed = await renameBoard(harness, 'Moodboard.board.jsonl', { title: 'Album: rev 2?' })
      expect(renamed.status).toBe(200)
      expect(renamed.json).toEqual({ ok: true, file: 'Album rev 2.board.jsonl' })

      const before = snapshotTree(harness.folder)
      const assetsBefore = snapshotAssetsDir(harness.folder)

      const staleSave = buildWholeSaveWithId(makeSampleBoard('Moodboard', 'Stale tab'), { id: 'id-route-rename', savedBy: 'naky' }, req1.rev)
      const rSave = await saveBoardWithId(harness, 'Moodboard.board.jsonl', staleSave)
      expect(rSave.status).toBe(409)
      expect(rSave.json).toEqual({ ok: false, error: 'conflict', outside: false })

      const rImg = await putAssetWithId(harness, IMG_NEW, { board: 'Moodboard.board.jsonl', base: req1.rev, id: 'id-route-rename' })
      expect(rImg.status).toBe(409)
      expect(rImg.json).toEqual({ ok: false, error: 'conflict', outside: false })

      expectAssetsUnchanged(harness.folder, assetsBefore, 'stale image after route rename')
      expect(snapshotTree(harness.folder)).toBe(before)
    })
  })

  it('B26 / save-by-id (points 1, 2, 3): after a rename by hand with nothing in the file changed, an image upload and a save to the old name carrying id land, answer with the board’s name afterwards (B20/B26), and carry history on with no second file', async () => {
    await withPreparedVault('yuriful-3b-id-hand-rename-', undefined, { device: 'naky' }, async (harness) => {
      const b1 = makeSampleBoard('Moodboard', 'Before hand rename')
      const req1 = buildWholeSave(b1, { id: 'id-hand', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json).toEqual({ ok: true, rev: req1.rev, file: 'Moodboard.board.jsonl' })
      const histFilesBefore = listHistoryFiles(harness.folder, 'naky')

      // Rename by hand to refs.board.jsonl without changing file bytes.
      fs.renameSync(
        path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'),
        path.join(harness.folder, 'boards', 'refs.board.jsonl'),
      )

      // Image upload to the old name with id succeeds.
      const rImg = await putAssetWithId(harness, IMG_NEW, { board: 'Moodboard.board.jsonl', base: req1.rev, id: 'id-hand' })
      expect(rImg.status).toBe(200)
      expect(rImg.json?.ok).toBe(true)

      // Save to the old name with id lands and B20/B26 names it after its title ("Moodboard.board.jsonl").
      const b2 = makeSampleBoard('Moodboard', 'After hand rename', { assetIds: [IMG_NEW.id] })
      const req2 = buildWholeSaveWithId(b2, { id: 'id-hand', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      const rSave = await saveBoardWithId(harness, 'Moodboard.board.jsonl', req2)
      expect(rSave.status).toBe(200)
      expect(rSave.json).toEqual({ ok: true, rev: req2.rev, file: 'Moodboard.board.jsonl' })
      expect(listBoardFiles(harness.folder)).toEqual(['Moodboard.board.jsonl'])

      const hist1 = await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'hand rename back to title')
      expect(hist1).toHaveLength(2)
      expect(listHistoryFiles(harness.folder, 'naky')).toEqual(histFilesBefore)

      // Rename by hand to "Moodboard 2.board.jsonl" (which counts as right by B20) -> answer carries "Moodboard 2.board.jsonl".
      fs.renameSync(
        path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'),
        path.join(harness.folder, 'boards', 'Moodboard 2.board.jsonl'),
      )
      const b3 = clone(b2)
      b3.objects.push(makeCompactText('txt-hand-2', { text: 'Stays Moodboard 2' }))
      const req3 = buildOpsSaveWithId(b2, b3, { id: 'id-hand', savedBy: 'naky' }, req2.rev, { at: T_BASE + 2000 })
      const rSave2 = await saveBoardWithId(harness, 'Moodboard.board.jsonl', req3)
      expect(rSave2.status).toBe(200)
      expect(rSave2.json).toEqual({ ok: true, rev: req3.rev, file: 'Moodboard 2.board.jsonl' })
      expect(listBoardFiles(harness.folder)).toEqual(['Moodboard 2.board.jsonl'])

      const hist2 = await assertBoardHistoryMatchesFile(harness, 'Moodboard 2.board.jsonl', 'hand rename stays Moodboard 2')
      expect(hist2).toHaveLength(3)
      expect(listHistoryFiles(harness.folder, 'naky')).toEqual(histFilesBefore)
    })
  })

  it('save-by-id (points 2, 3): when the old file name has been taken by a different board, a save and image upload carrying the first board’s id land on the first board under its new name and leave the board at the old name untouched in bytes, history, and mtime', async () => {
    await withPreparedVault('yuriful-3b-id-old-name-taken-', undefined, { device: 'naky' }, async (harness) => {
      // Board 1 starts at Moodboard.board.jsonl.
      const first1 = makeSampleBoard('Moodboard', 'First board v1')
      const reqFirst1 = buildWholeSave(first1, { id: 'id-first', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, reqFirst1)).json?.file).toBe('Moodboard.board.jsonl')

      // Board 1 is moved on disk to refs.board.jsonl, and Board 2 takes Moodboard.board.jsonl.
      fs.renameSync(
        path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'),
        path.join(harness.folder, 'boards', 'refs.board.jsonl'),
      )
      const second1 = makeSampleBoard('Moodboard', 'Different board occupying old name')
      const reqSecond1 = buildWholeSave(second1, { id: 'id-second', savedBy: 'naky' }, null, { at: T_BASE + 1000 })
      expect((await saveNewBoard(harness, reqSecond1)).json?.file).toBe('Moodboard.board.jsonl')

      const secondPath = path.join(harness.folder, 'boards', 'Moodboard.board.jsonl')
      setFileMtime(secondPath, T_OLDER)
      const secondBytesBefore = readBoardBytes(harness.folder, 'Moodboard.board.jsonl')
      const secondMtimeBefore = fs.statSync(secondPath).mtimeMs
      const secondHistBefore = await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'second board before')

      // Tab on Board 1 uploads an image and saves to old name "Moodboard.board.jsonl" carrying id 'id-first'.
      const rImg = await putAssetWithId(harness, IMG_NEW, { board: 'Moodboard.board.jsonl', base: reqFirst1.rev, id: 'id-first' })
      expect(rImg.status).toBe(200)

      const first2 = makeSampleBoard('Moodboard', 'First board v2', { assetIds: [IMG_NEW.id] })
      const reqFirst2 = buildWholeSaveWithId(first2, { id: 'id-first', savedBy: 'naky' }, reqFirst1.rev, { at: T_BASE + 2000 })
      const rSave = await saveBoardWithId(harness, 'Moodboard.board.jsonl', reqFirst2)
      expect(rSave.status).toBe(200)
      // Board 1 is renamed from refs.board.jsonl to Moodboard 2.board.jsonl (since Moodboard.board.jsonl is taken).
      expect(rSave.json).toEqual({ ok: true, rev: reqFirst2.rev, file: 'Moodboard 2.board.jsonl' })

      // Board 2 at Moodboard.board.jsonl kept its exact bytes, mtime, and history.
      expect(readBoardBytes(harness.folder, 'Moodboard.board.jsonl').equals(secondBytesBefore)).toBe(true)
      expect(fs.statSync(secondPath).mtimeMs).toBe(secondMtimeBefore)
      expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'second board after')).toEqual(secondHistBefore)

      // Board 1 at Moodboard 2.board.jsonl holds the edit and carried its history on.
      const parsedFirst = readBoardFile(readBoardBytes(harness.folder, 'Moodboard 2.board.jsonl').toString('utf8'))
      expect(parsedFirst.ok && boardStateEqual(parsedFirst.board, first2)).toBe(true)
      expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard 2.board.jsonl', 'first board after')).toHaveLength(2)
    })
  })

  it('B25 / save-by-id (point 2): with two files holding one id, a save carrying that id goes to the file this computer last wrote and leaves the conflict copy untouched', async () => {
    await withPreparedVault('yuriful-3b-id-b25-two-files-', undefined, { device: 'naky' }, async (harness) => {
      const m1 = makeSampleBoard('Moodboard', 'Written here')
      const req1 = buildWholeSave(m1, { id: 'id-b25-target', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

      // Conflict copy sorting BEFORE Moodboard.board.jsonl so name order would pick the wrong file.
      const conflictFile = 'A conflict copy.board.jsonl'
      await harness.stop()
      fs.copyFileSync(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'), path.join(harness.folder, 'boards', conflictFile))
      await harness.start()

      const conflictPath = path.join(harness.folder, 'boards', conflictFile)
      setFileMtime(conflictPath, T_OLDER)
      const conflictBytesBefore = readBoardBytes(harness.folder, conflictFile)
      const conflictMtimeBefore = fs.statSync(conflictPath).mtimeMs
      const conflictHistBefore = await assertBoardHistoryMatchesFile(harness, conflictFile, 'conflict before')

      // Save addressed to an absent name carrying id 'id-b25-target' -> lands on Moodboard.board.jsonl (last written here).
      const m2 = makeSampleBoard('Moodboard', 'Updated via id')
      const req2 = buildWholeSaveWithId(m2, { id: 'id-b25-target', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      const res = await saveBoardWithId(harness, 'OldName.board.jsonl', req2)
      expect(res.status).toBe(200)
      expect(res.json).toEqual({ ok: true, rev: req2.rev, file: 'Moodboard.board.jsonl' })

      expect(readBoardBytes(harness.folder, 'Moodboard.board.jsonl').toString('utf8')).toBe(req2.text)
      expect(readBoardBytes(harness.folder, conflictFile).equals(conflictBytesBefore)).toBe(true)
      expect(fs.statSync(conflictPath).mtimeMs).toBe(conflictMtimeBefore)
      expect(await assertBoardHistoryMatchesFile(harness, conflictFile, 'conflict untouched')).toEqual(conflictHistBefore)
      expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'original updated')).toHaveLength(2)
    })
  })

  it('B32 / save-by-id (point 4): a save or image upload carrying id answers 410 deleted when the board is in the bin by id, even if it was renamed before being deleted so the tab’s old name never lay in the bin', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-id-renamed-then-deleted-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const b1 = makeSampleBoard('Original', 'Tab opened as Original')
      const req1 = buildWholeSave(b1, { id: 'id-ren-del', savedBy: 'naky' }, null, { at: T_BASE - 2000 })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Original.board.jsonl')

      // Renamed to "Renamed.board.jsonl", then deleted (so bin holds `<time> Renamed.board.jsonl`, never `Original.board.jsonl`).
      expect((await renameBoard(harness, 'Original.board.jsonl', { title: 'Renamed' })).json).toEqual({ ok: true, file: 'Renamed.board.jsonl' })
      expect((await deleteBoard(harness, 'Renamed.board.jsonl')).status).toBe(200)

      const before = snapshotTree(harness.folder)
      const assetsBefore = snapshotAssetsDir(harness.folder)

      const rSave = await saveBoardWithId(
        harness,
        'Original.board.jsonl',
        buildWholeSaveWithId(makeSampleBoard('Original', 'Edit after rename+delete'), { id: 'id-ren-del', savedBy: 'naky' }, req1.rev),
      )
      expect(rSave.status).toBe(410)
      expect(rSave.json).toEqual({ ok: false, error: 'deleted' })

      const rImg = await putAssetWithId(harness, IMG_NEW, { board: 'Original.board.jsonl', base: req1.rev, id: 'id-ren-del' })
      expect(rImg.status).toBe(410)
      expect(rImg.json).toEqual({ ok: false, error: 'deleted' })

      expectAssetsUnchanged(harness.folder, assetsBefore, 'renamed then deleted image')
      expect(snapshotTree(harness.folder)).toBe(before)
    })
  })

  it('save-by-id (point 4): when neither boards/ nor this computer’s bin holds the board’s id, a save or image upload carrying id answers 409 conflict (outside: true) and writes nothing', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-id-nowhere-',
      (folder) => {
        seedBoardFile(folder, 'Other.board.jsonl', makeSampleBoard('Other', 'Unrelated'), { id: 'id-other', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const b1 = makeSampleBoard('Vanished', 'Removed by hand')
        const req1 = buildWholeSave(b1, { id: 'id-vanished', savedBy: 'naky' }, null, { at: T_BASE - 1000 })
        expect((await saveNewBoard(harness, req1)).json?.file).toBe('Vanished.board.jsonl')
        fs.rmSync(path.join(harness.folder, 'boards', 'Vanished.board.jsonl'))

        const before = snapshotTree(harness.folder)
        const assetsBefore = snapshotAssetsDir(harness.folder)

        const rSave = await saveBoardWithId(
          harness,
          'Vanished.board.jsonl',
          buildWholeSaveWithId(makeSampleBoard('Vanished', 'Edit'), { id: 'id-vanished', savedBy: 'naky' }, req1.rev),
        )
        expect(rSave.status).toBe(409)
        expect(rSave.json).toEqual({ ok: false, error: 'conflict', outside: true })

        const rImg = await putAssetWithId(harness, IMG_NEW, { board: 'Vanished.board.jsonl', base: req1.rev, id: 'id-vanished' })
        expect(rImg.status).toBe(409)
        expect(rImg.json).toEqual({ ok: false, error: 'conflict', outside: true })

        expectAssetsUnchanged(harness.folder, assetsBefore, 'nowhere image')
        expect(snapshotTree(harness.folder)).toBe(before)
      },
    )
  })

  it('save-by-id (point 1): without id, saves and image uploads resolve by file name alone in every case', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-no-id-legacy-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      // 1. Renamed by hand: without id, save and image to old name are 409 conflict (outside: true).
      const a1 = makeSampleBoard('HandMoved', 'v1')
      const reqA1 = buildWholeSave(a1, { id: 'id-hm', savedBy: 'naky' }, null, { at: T_BASE - 3000 })
      expect((await saveNewBoard(harness, reqA1)).json?.file).toBe('HandMoved.board.jsonl')
      fs.renameSync(
        path.join(harness.folder, 'boards', 'HandMoved.board.jsonl'),
        path.join(harness.folder, 'boards', 'Elsewhere.board.jsonl'),
      )

      const rHandSave = await saveBoard(harness, 'HandMoved.board.jsonl', buildWholeSave(makeSampleBoard('HandMoved', 'v2'), { id: 'id-hm', savedBy: 'naky' }, reqA1.rev))
      expect(rHandSave.status).toBe(409)
      expect(rHandSave.json).toEqual({ ok: false, error: 'conflict', outside: true })

      const rHandImg = await putAsset(harness, IMG_NEW, { board: 'HandMoved.board.jsonl', base: reqA1.rev })
      expect(rHandImg.status).toBe(409)
      expect(rHandImg.json).toEqual({ ok: false, error: 'conflict', outside: true })

      // 2. Old name taken by a different board: without id, save against old board's rev conflicts against the file there (never writes to Elsewhere.board.jsonl).
      const other1 = makeSampleBoard('HandMoved', 'Occupier')
      const reqOther1 = buildWholeSave(other1, { id: 'id-occ', savedBy: 'naky' }, null, { at: T_BASE - 2000 })
      expect((await saveNewBoard(harness, reqOther1)).json?.file).toBe('HandMoved.board.jsonl')
      const elsewhereBefore = readBoardBytes(harness.folder, 'Elsewhere.board.jsonl')

      const rTaken = await saveBoard(harness, 'HandMoved.board.jsonl', buildWholeSave(makeSampleBoard('HandMoved', 'v3'), { id: 'id-hm', savedBy: 'naky' }, reqA1.rev))
      expect(rTaken.status).toBe(409)
      expect(rTaken.json?.error).toBe('conflict')
      expect(readBoardBytes(harness.folder, 'Elsewhere.board.jsonl').equals(elsewhereBefore)).toBe(true)

      // 3. Renamed then deleted into bin: without id, old name was never in the bin -> 409 conflict (outside: true).
      const b1 = makeSampleBoard('OldTitle', 'v1')
      const reqB1 = buildWholeSave(b1, { id: 'id-rd', savedBy: 'naky' }, null, { at: T_BASE - 1000 })
      expect((await saveNewBoard(harness, reqB1)).json?.file).toBe('OldTitle.board.jsonl')
      expect((await renameBoard(harness, 'OldTitle.board.jsonl', { title: 'NewTitle' })).json).toEqual({ ok: true, file: 'NewTitle.board.jsonl' })
      expect((await deleteBoard(harness, 'NewTitle.board.jsonl')).status).toBe(200)

      const rOldDel = await saveBoard(harness, 'OldTitle.board.jsonl', buildWholeSave(makeSampleBoard('OldTitle', 'v2'), { id: 'id-rd', savedBy: 'naky' }, reqB1.rev))
      expect(rOldDel.status).toBe(409)
      expect(rOldDel.json).toEqual({ ok: false, error: 'conflict', outside: true })

      // 4. Binned under its own name: without id, answers 410 deleted by file name.
      const rNewDel = await saveBoard(harness, 'NewTitle.board.jsonl', buildWholeSave(makeSampleBoard('NewTitle', 'v2'), { id: 'id-rd', savedBy: 'naky' }, reqB1.rev))
      expect(rNewDel.status).toBe(410)
      expect(rNewDel.json).toEqual({ ok: false, error: 'deleted' })
    })
  })

  it('save-by-id (points 1, 3): HttpBoardStore sends id on every save and image upload (new board and loaded board), lands after a rename by hand while open, and uses the new file name on the following save', async () => {
    await withPreparedVault('yuriful-3b-store-sends-id-', undefined, { device: 'naky' }, async (harness) => {
      const seenSaves: Array<{ url: string; body: Record<string, unknown> }> = []
      const seenImages: Array<{ url: string; head: Record<string, unknown> }> = []
      const realFetch = globalThis.fetch
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input)
        if ((init?.method ?? 'GET') === 'POST' && url.endsWith('/save') && typeof init?.body === 'string') {
          seenSaves.push({ url, body: JSON.parse(init.body) as Record<string, unknown> })
        } else if ((init?.method ?? 'GET') === 'PUT' && url.includes('/api/assets/') && init?.body instanceof Uint8Array) {
          const buf = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength)
          const nl = buf.indexOf(0x0a)
          if (nl >= 0) seenImages.push({ url, head: JSON.parse(buf.subarray(0, nl).toString('utf8')) as Record<string, unknown> })
        }
        return realFetch(input, init)
      })

      try {
        // 1. New board: both PUT /api/assets/...?board=new and POST /api/boards/new/save carry the new board's id.
        const creator = new HttpBoardStore({
          baseUrl: harness.url,
          token: harness.token,
          views: createViewStore(() => undefined),
          board: null,
        })
        const d1 = plainDoc('Moodboard', [IMG_A.id])
        await creator.save(d1, ABSENT, having(IMG_A))
        const parsedCreated = readBoardFile(readBoardBytes(harness.folder, 'Moodboard.board.jsonl').toString('utf8'))
        expect(parsedCreated.ok).toBe(true)
        const boardId = parsedCreated.ok ? parsedCreated.meta.id : ''
        expect(boardId.length).toBeGreaterThan(0)

        expect(seenImages).toHaveLength(1)
        expect(seenImages[0]!.url).toContain('?board=new')
        expect(seenImages[0]!.head.id).toBe(boardId)
        expect(seenSaves).toHaveLength(1)
        expect(seenSaves[0]!.url).toContain('/api/boards/new/save')
        expect(seenSaves[0]!.body.id).toBe(boardId)

        // 2. Loaded board: save and image upload carry the loaded board's id.
        const store = new HttpBoardStore({
          baseUrl: harness.url,
          token: harness.token,
          views: createViewStore(() => undefined),
          board: 'Moodboard.board.jsonl',
        })
        const loaded = await store.load()
        expect(loaded).not.toBeNull()

        const d2 = plainDoc('Moodboard', [IMG_A.id, IMG_B.id])
        const t2 = await store.save(d2, loaded!.token, having(IMG_A, IMG_B))
        expect(seenImages[seenImages.length - 1]!.url).toContain('?board=Moodboard.board.jsonl')
        expect(seenImages[seenImages.length - 1]!.head.id).toBe(boardId)
        expect(seenSaves[seenSaves.length - 1]!.url).toContain('/api/boards/Moodboard.board.jsonl/save')
        expect(seenSaves[seenSaves.length - 1]!.body.id).toBe(boardId)

        // 3. Rename by hand on disk to "Moodboard 2.board.jsonl" (counts as right by B20) while `store` stays open.
        fs.renameSync(
          path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'),
          path.join(harness.folder, 'boards', 'Moodboard 2.board.jsonl'),
        )

        // Next save lands via id and updates `store`'s file name to "Moodboard 2.board.jsonl".
        const d3: BoardDoc = { ...clone(d2), objects: [...d2.objects, makeCompactText('txt-after-hand', { text: 'Landed via id' })] }
        const t3 = await store.save(d3, t2, having(IMG_A, IMG_B))
        expect(t3.kind).toBe('rev')
        expect(seenSaves[seenSaves.length - 1]!.url).toContain('/api/boards/Moodboard.board.jsonl/save')
        expect(seenSaves[seenSaves.length - 1]!.body.id).toBe(boardId)
        expect(listBoardFiles(harness.folder)).toEqual(['Moodboard 2.board.jsonl'])

        // Following save (with a new image) now addresses "Moodboard 2.board.jsonl" directly and carries id.
        const d4 = plainDoc('Moodboard', [IMG_A.id, IMG_B.id, IMG_NEW.id])
        const t4 = await store.save(d4, t3, having(IMG_A, IMG_B, IMG_NEW))
        expect(t4.kind).toBe('rev')
        expect(seenImages[seenImages.length - 1]!.url).toContain('?board=Moodboard%202.board.jsonl')
        expect(seenImages[seenImages.length - 1]!.head.id).toBe(boardId)
        expect(seenSaves[seenSaves.length - 1]!.url).toContain('/api/boards/Moodboard%202.board.jsonl/save')
        expect(seenSaves[seenSaves.length - 1]!.body.id).toBe(boardId)
      } finally {
        vi.restoreAllMocks()
      }
    })
  })

  it('B5 / save-by-id (load unchanged in 3b): GET /api/boards/<old file> still answers 200 { state: "gone" } after Yuriful renamed the file', async () => {
    await withPreparedVault('yuriful-3b-load-old-name-gone-', undefined, { device: 'naky' }, async (harness) => {
      const b1 = makeSampleBoard('Moodboard', 'Will be renamed')
      const req1 = buildWholeSave(b1, { id: 'id-load-gone', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

      expect((await renameBoard(harness, 'Moodboard.board.jsonl', { title: 'Album' })).json).toEqual({
        ok: true,
        file: 'Album.board.jsonl',
      })

      const loadedOld = await loadBoard(harness, 'Moodboard.board.jsonl')
      expect(loadedOld.status).toBe(200)
      expect(loadedOld.json).toEqual({ state: 'gone', device: 'naky' })
    })
  })
})
