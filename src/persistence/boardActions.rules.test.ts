// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 3b ("rename, delete, restore, duplicate on the server", docs/agent-canvas-slice-3-plan.md),
 * part 1 (sections 1 to 4 and 9: save-time rename, rename route, delete route, restore route, and B40 empty-except-bin).
 * Part 2 (sections 5 to 8, 10, 11) lives in `boardActions.more.rules.test.ts`.
 *
 * Runs inside the recording (`OTHER_BOARDS_FILES`) so every action on one board is also verified
 * to leave two other boards and their photo untouched in both `'after'` and `'before'` placements.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import { createEmptyDoc, normalizeTitle } from '../model/doc.ts'
import { boardStateEqual, clone, makeCompactText } from '../model/opsRules.testkit.ts'
import type { BoardDoc } from '../model/types.ts'
import { ABSENT } from './boardStore.ts'
import type { BoardStore } from './boardStore.ts'
import { chooseStore } from './chooseStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import { createViewStore } from './viewStore.ts'
import {
  fakeHoldByRefusingRename,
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
  listBoards,
  loadBoard,
  makeSampleBoard,
  rawLoopbackRequest,
  readBoardBytes,
  replayHistory,
  saveBoard,
  saveNewBoard,
  seedAssetFile,
  seedBoardFile,
  seedNewerBoardFile,
  seedUnreadableBoardFile,
  serializeBoardOrThrow,
  setFileMtime,
  withNamedPreparedVault,
  withPreparedVault,
} from './manyBoards.testkit.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import {
  binDirPath,
  deleteBoard,
  expectAssetsUnchanged,
  expectChangedCloseTo,
  expectedBinFileName,
  fakeHoldFileForMove,
  fakeRefuseDirMutations,
  fakeRefuseRenameFrom,
  formatBinTime,
  listBinEntries,
  listHistoryFiles,
  listLocalCopyFiles,
  makeManualClock,
  ownBoardRows,
  readHistoryIndex,
  renameBoard,
  restoreBoard,
  snapshotAssetsDir,
  startVaultWithClock,
  withClockVault,
  withNamedClockVault,
} from './boardActions.testkit.ts'

// Whole-second UTC timestamps so `<time>` in `bin/<time> <file>` equals the timestamp to the ms.
const T_BASE = Date.UTC(2026, 11, 6, 22, 10, 5, 0) // 2026-12-06T22-10-05Z
const T_OLDER = Date.UTC(2026, 11, 1, 10, 0, 0, 0)
const T_WEEK_LATER = T_BASE + 7 * 24 * 60 * 60 * 1000

const IMG_A = makeAsset('aaaa1111bbbb2222cccc3333dddd4444', 'cover.png', 'image/png', 1, 64)
const IMG_B = makeAsset('bbbb1111cccc2222dddd3333eeee5555', 'detail.jpg', 'image/jpeg', 2, 96)
const IMG_NEW = makeAsset('cccc1111dddd2222eeee3333ffff6666', 'added.png', 'image/png', 3, 64)

// =================================================================================================
// 1. Saving a board renames its file to follow the title (B19, B20, B21, B24, B25, B26)
// =================================================================================================

describe('1. Save renaming the file to follow the title (rules B19, B20, B21, B24, B25, B26)', () => {
  it('B19 / B20 / B24 (Renaming row 1): saving Moodboard.board.jsonl with title "Album: rev 2?" renames it to "Album rev 2.board.jsonl", carries history on with no second file, and leaves siblings and assets untouched', async () => {
    await withPreparedVault(
      'yuriful-3b-save-row1-',
      (folder) => {
        seedAssetFile(folder, IMG_A)
        seedBoardFile(folder, 'Sibling.board.jsonl', makeSampleBoard('Sibling', 'Untouched sibling'), { id: 'id-sib', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky' },
      async (harness) => {
        const sibBefore = readBoardBytes(harness.folder, 'Sibling.board.jsonl')
        const assetsBefore = snapshotAssetsDir(harness.folder)

        const b1 = makeSampleBoard('Moodboard', 'First version', { assetIds: [IMG_A.id] })
        const req1 = buildWholeSave(b1, { id: 'id-mood', savedBy: 'naky' }, null, { at: T_BASE })
        const created = await saveNewBoard(harness, req1)
        expect(created.status).toBe(200)
        expect(created.json).toEqual({ ok: true, rev: req1.rev, file: 'Moodboard.board.jsonl' })

        const histBefore = await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'before rename')
        expect(histBefore).toHaveLength(1)
        const histFilesBefore = listHistoryFiles(harness.folder, 'naky')

        // Save changing title to "Album: rev 2?" (ops-only save, rule 14a).
        const b2 = clone(b1)
        b2.title = 'Album: rev 2?'
        const req2 = buildOpsSave(b1, b2, { id: 'id-mood', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
        const saved = await saveBoard(harness, 'Moodboard.board.jsonl', req2)
        expect(saved.status).toBe(200)
        expect(saved.json).toEqual({ ok: true, rev: req2.rev, file: 'Album rev 2.board.jsonl' })

        expect(listBoardFiles(harness.folder)).toEqual(['Album rev 2.board.jsonl', 'Sibling.board.jsonl'])
        expect(readBoardBytes(harness.folder, 'Sibling.board.jsonl').equals(sibBefore)).toBe(true)
        expectAssetsUnchanged(harness.folder, assetsBefore, 'save rename row 1')

        // History carried on under the new file name with one added line and no second history file.
        const histAfter = await assertBoardHistoryMatchesFile(harness, 'Album rev 2.board.jsonl', 'after rename')
        expect(histAfter).toHaveLength(2)
        expect(histAfter[0]).toEqual(histBefore[0])
        expect(histAfter[1]!.base).toBe(req1.rev)
        expect(histAfter[1]!.rev).toBe(req2.rev)
        expect(listHistoryFiles(harness.folder, 'naky')).toEqual(histFilesBefore)

        const index = readHistoryIndex(harness.folder, 'naky')
        expect(Object.values(index).filter((e) => e.id === 'id-mood')).toEqual([{ id: 'id-mood', file: 'Album rev 2.board.jsonl' }])

        // List shows the renamed file and title.
        const listed = ownBoardRows((await listBoards(harness)).json!.boards)
        expect(listed.find((r) => r.id === 'id-mood')).toMatchObject({
          file: 'Album rev 2.board.jsonl',
          title: 'Album: rev 2?',
          state: 'ok',
        })

        // Persists across restart.
        await harness.stop()
        await harness.start()
        const histRestart = await assertBoardHistoryMatchesFile(harness, 'Album rev 2.board.jsonl', 'after restart')
        expect(histRestart).toEqual(histAfter)
      },
    )
  })

  it('B20 (Renaming row 2): a case-only title change ("Moodboard" -> "moodboard") renames the file to exact lowercase "moodboard.board.jsonl" without colliding with itself', async () => {
    await withPreparedVault('yuriful-3b-save-row2-case-', undefined, { device: 'naky' }, async (harness) => {
      const b1 = makeSampleBoard('Moodboard', 'Case test')
      const req1 = buildWholeSave(b1, { id: 'id-case', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json).toEqual({ ok: true, rev: req1.rev, file: 'Moodboard.board.jsonl' })

      const b2 = clone(b1)
      b2.title = 'moodboard'
      const req2 = buildWholeSave(b2, { id: 'id-case', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      const saved = await saveBoard(harness, 'Moodboard.board.jsonl', req2)
      expect(saved.status).toBe(200)
      expect(saved.json).toEqual({ ok: true, rev: req2.rev, file: 'moodboard.board.jsonl' })

      // Check actual directory listing (readdirSync) so NTFS case-insensitivity cannot mask a missed rename.
      expect(listBoardFiles(harness.folder)).toEqual(['moodboard.board.jsonl'])
      const hist = await assertBoardHistoryMatchesFile(harness, 'moodboard.board.jsonl', 'case-only rename')
      expect(hist).toHaveLength(2)
      expect(listHistoryFiles(harness.folder, 'naky')).toHaveLength(1)
    })
  })

  it('B19 / B20 / B9 (Renaming row 3): saving Sleeves.board.jsonl with taken title "Moodboard" renames it to "Moodboard 2.board.jsonl", leaves Moodboard.board.jsonl untouched, and the list shows both', async () => {
    await withPreparedVault(
      'yuriful-3b-save-row3-taken-',
      (folder) => {
        seedBoardFile(folder, 'Moodboard.board.jsonl', makeSampleBoard('Moodboard', 'Existing'), { id: 'id-mood', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky' },
      async (harness) => {
        const existingBefore = readBoardBytes(harness.folder, 'Moodboard.board.jsonl')
        const sleeves1 = makeSampleBoard('Sleeves', 'Soon Moodboard')
        const req1 = buildWholeSave(sleeves1, { id: 'id-sleeves', savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).json).toEqual({ ok: true, rev: req1.rev, file: 'Sleeves.board.jsonl' })

        const sleeves2 = clone(sleeves1)
        sleeves2.title = 'Moodboard'
        const req2 = buildWholeSave(sleeves2, { id: 'id-sleeves', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
        const saved = await saveBoard(harness, 'Sleeves.board.jsonl', req2)
        expect(saved.status).toBe(200)
        expect(saved.json).toEqual({ ok: true, rev: req2.rev, file: 'Moodboard 2.board.jsonl' })

        expect(listBoardFiles(harness.folder)).toEqual(['Moodboard 2.board.jsonl', 'Moodboard.board.jsonl'])
        expect(readBoardBytes(harness.folder, 'Moodboard.board.jsonl').equals(existingBefore)).toBe(true)

        const rows = ownBoardRows((await listBoards(harness)).json!.boards)
        expect(rows.map((r) => ({ file: r.file, title: r.title, id: r.id }))).toEqual([
          { file: 'Moodboard 2.board.jsonl', title: 'Moodboard', id: 'id-sleeves' },
          { file: 'Moodboard.board.jsonl', title: 'Moodboard', id: 'id-mood' },
        ])
        expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard 2.board.jsonl', 'row 3 history')).toHaveLength(2)
      },
    )
  })

  it('B20 (Renaming row 4): "Moodboard 2.board.jsonl" (title "Moodboard") stays "Moodboard 2.board.jsonl" after a save even when "Moodboard.board.jsonl" is gone, while retitling "Moodboard.board.jsonl" to "Moodboard 2" renames it', async () => {
    await withPreparedVault('yuriful-3b-save-row4-num-', undefined, { device: 'naky' }, async (harness) => {
      const m1 = makeSampleBoard('Moodboard', 'First')
      const reqM1 = buildWholeSave(m1, { id: 'id-m1', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, reqM1)).json?.file).toBe('Moodboard.board.jsonl')

      const m2 = makeSampleBoard('Moodboard', 'Second')
      const reqM2 = buildWholeSave(m2, { id: 'id-m2', savedBy: 'naky' }, null, { at: T_BASE + 10 })
      expect((await saveNewBoard(harness, reqM2)).json?.file).toBe('Moodboard 2.board.jsonl')

      // Delete the first Moodboard so "Moodboard.board.jsonl" becomes free.
      const del = await deleteBoard(harness, 'Moodboard.board.jsonl')
      expect(del.status).toBe(200)

      // Save an edit to Moodboard 2 (title still "Moodboard"): its numbered name counts as right.
      const m2Edit = clone(m2)
      m2Edit.objects.push(makeCompactText('txt-stay', { text: 'Still Moodboard 2' }))
      const reqStay = buildOpsSave(m2, m2Edit, { id: 'id-m2', savedBy: 'naky' }, reqM2.rev, { at: T_BASE + 20 })
      const stayRes = await saveBoard(harness, 'Moodboard 2.board.jsonl', reqStay)
      expect(stayRes.status).toBe(200)
      expect(stayRes.json).toEqual({ ok: true, rev: reqStay.rev, file: 'Moodboard 2.board.jsonl' })
      expect(listBoardFiles(harness.folder)).toEqual(['Moodboard 2.board.jsonl'])

      // By contrast, a board in "Alpha.board.jsonl" retitled to "Alpha 2" IS renamed to "Alpha 2.board.jsonl".
      const a1 = makeSampleBoard('Alpha', 'One')
      const reqA1 = buildWholeSave(a1, { id: 'id-a1', savedBy: 'naky' }, null, { at: T_BASE + 30 })
      expect((await saveNewBoard(harness, reqA1)).json?.file).toBe('Alpha.board.jsonl')
      const a2 = clone(a1)
      a2.title = 'Alpha 2'
      const reqA2 = buildWholeSave(a2, { id: 'id-a1', savedBy: 'naky' }, reqA1.rev, { at: T_BASE + 40 })
      const renamedNum = await saveBoard(harness, 'Alpha.board.jsonl', reqA2)
      expect(renamedNum.status).toBe(200)
      expect(renamedNum.json).toEqual({ ok: true, rev: reqA2.rev, file: 'Alpha 2.board.jsonl' })
    })
  })

  it('B19 / B20 (Renaming row 5): saving with an empty-ish title ("???" or reserved "CON") renames the file to "Board.board.jsonl" (or "Board 2.board.jsonl" if taken)', async () => {
    await withPreparedVault('yuriful-3b-save-row5-emptyish-', undefined, { device: 'naky' }, async (harness) => {
      const b1 = makeSampleBoard('Moodboard', 'Question marks')
      const req1 = buildWholeSave(b1, { id: 'id-q', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

      const b2 = clone(b1)
      b2.title = '???'
      const req2 = buildWholeSave(b2, { id: 'id-q', savedBy: 'naky' }, req1.rev, { at: T_BASE + 10 })
      const res2 = await saveBoard(harness, 'Moodboard.board.jsonl', req2)
      expect(res2.status).toBe(200)
      expect(res2.json).toEqual({ ok: true, rev: req2.rev, file: 'Board.board.jsonl' })

      const parsed = readBoardFile(readBoardBytes(harness.folder, 'Board.board.jsonl').toString('utf8'))
      expect(parsed.ok && parsed.board.title).toBe('???')

      // A second board retitled to Windows-reserved "CON" gets "Board 2.board.jsonl".
      const c1 = makeSampleBoard('Sleeves', 'Reserved name')
      const reqC1 = buildWholeSave(c1, { id: 'id-con', savedBy: 'naky' }, null, { at: T_BASE + 20 })
      expect((await saveNewBoard(harness, reqC1)).json?.file).toBe('Sleeves.board.jsonl')
      const c2 = clone(c1)
      c2.title = 'CON'
      const reqC2 = buildWholeSave(c2, { id: 'id-con', savedBy: 'naky' }, reqC1.rev, { at: T_BASE + 30 })
      const resC2 = await saveBoard(harness, 'Sleeves.board.jsonl', reqC2)
      expect(resC2.status).toBe(200)
      expect(resC2.json).toEqual({ ok: true, rev: reqC2.rev, file: 'Board 2.board.jsonl' })
    })
  })

  it(
    'B21 (Renaming row 6): when renaming the file fails after the save is written, the save still succeeds under the old name and the next save after the hold is released completes the rename',
    async () => {
      await withPreparedVault('yuriful-3b-save-row6-b21-', undefined, { device: 'naky' }, async (harness) => {
        const b1 = makeSampleBoard('Moodboard', 'Before hold')
        const req1 = buildWholeSave(b1, { id: 'id-b21', savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

        // Step 1 (write temp -> Moodboard.board.jsonl) succeeds; step 2 (rename Moodboard -> Album) throws EBUSY.
        const releaseRenameHold = fakeRefuseRenameFrom(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'), 'EBUSY')
        const b2 = clone(b1)
        b2.title = 'Album'
        const req2 = buildWholeSave(b2, { id: 'id-b21', savedBy: 'naky' }, req1.rev, { at: T_BASE + 10 })
        try {
          const res2 = await saveBoard(harness, 'Moodboard.board.jsonl', req2)
          expect(res2.status).toBe(200)
          expect(res2.json).toEqual({ ok: true, rev: req2.rev, file: 'Moodboard.board.jsonl' })
        } finally {
          await releaseRenameHold()
        }

        // File kept its old name, already holds the new title, and the list shows old file + new title.
        expect(listBoardFiles(harness.folder)).toEqual(['Moodboard.board.jsonl'])
        const listedWhileStuck = ownBoardRows((await listBoards(harness)).json!.boards)
        expect(listedWhileStuck).toHaveLength(1)
        expect(listedWhileStuck[0]).toMatchObject({ file: 'Moodboard.board.jsonl', id: 'id-b21', title: 'Album', state: 'ok' })
        expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'B21 after failed rename')).toHaveLength(2)

        // Now the hold is gone: the next save (even without changing the title) renames the file to Album.board.jsonl.
        const b3 = clone(b2)
        b3.objects.push(makeCompactText('txt-next', { text: 'Edit after release' }))
        const req3 = buildOpsSave(b2, b3, { id: 'id-b21', savedBy: 'naky' }, req2.rev, { at: T_BASE + 20 })
        const res3 = await saveBoard(harness, 'Moodboard.board.jsonl', req3)
        expect(res3.status).toBe(200)
        expect(res3.json).toEqual({ ok: true, rev: req3.rev, file: 'Album.board.jsonl' })

        expect(listBoardFiles(harness.folder)).toEqual(['Album.board.jsonl'])
        const hist = await assertBoardHistoryMatchesFile(harness, 'Album.board.jsonl', 'B21 after recovery')
        expect(hist).toHaveLength(3)
        expect(listHistoryFiles(harness.folder, 'naky')).toHaveLength(1)
      })
    },
    15_000,
  )

  it('B26 / B20 (Renaming row 7): a file renamed by hand to "refs.board.jsonl" keeps its title "Moodboard" and renames back to "Moodboard.board.jsonl" at its next edit', async () => {
    await withPreparedVault(
      'yuriful-3b-save-row7-b26-',
      (folder) => {
        seedAssetFile(folder, IMG_A)
        // A folder holding only assets/ is not a Yuriful folder (rule 2): boards/ marks it as one.
        fs.mkdirSync(path.join(folder, 'boards'), { recursive: true })
      },
      { device: 'naky' },
      async (harness) => {
        const b1 = makeSampleBoard('Moodboard', 'Hand rename test', { assetIds: [IMG_A.id] })
        const req1 = buildWholeSave(b1, { id: 'id-b26', savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

        // Rename by hand on disk while Yuriful is stopped.
        await harness.stop()
        fs.renameSync(
          path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'),
          path.join(harness.folder, 'boards', 'refs.board.jsonl'),
        )
        await harness.start()

        // Title is still "Moodboard", file is still "refs.board.jsonl" until an edit is saved.
        const loaded = await loadBoard(harness, 'refs.board.jsonl')
        expect(loaded.status).toBe(200)
        expect(loaded.json?.state).toBe('ok')
        const parsed = readBoardFile(loaded.json!.text as string)
        expect(parsed.ok && parsed.board.title).toBe('Moodboard')
        expect(listBoardFiles(harness.folder)).toEqual(['refs.board.jsonl'])

        // Save a photo move (no title change): file becomes Moodboard.board.jsonl again.
        const b2 = clone(b1)
        b2.objects[0]!.left += 80
        const req2 = buildOpsSave(b1, b2, { id: 'id-b26', savedBy: 'naky' }, req1.rev, { at: T_BASE + 10 })
        const saved = await saveBoard(harness, 'refs.board.jsonl', req2)
        expect(saved.status).toBe(200)
        expect(saved.json).toEqual({ ok: true, rev: req2.rev, file: 'Moodboard.board.jsonl' })

        expect(listBoardFiles(harness.folder)).toEqual(['Moodboard.board.jsonl'])
        const hist = await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'B26 history')
        expect(hist).toHaveLength(2)
        expect(listHistoryFiles(harness.folder, 'naky')).toHaveLength(1)
      },
    )
  })

  it('B20: a save that does NOT change the title on a properly named file keeps its exact file name; a name in the bin is not in a rename’s way', async () => {
    await withPreparedVault('yuriful-3b-save-same-and-bin-', undefined, { device: 'naky' }, async (harness) => {
      // Put "Album.board.jsonl" into the bin first.
      const album = makeSampleBoard('Album', 'Soon binned')
      const reqAlb = buildWholeSave(album, { id: 'id-alb-old', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, reqAlb)).json?.file).toBe('Album.board.jsonl')
      expect((await deleteBoard(harness, 'Album.board.jsonl')).status).toBe(200)

      // Save an edit to Moodboard without changing title -> stays Moodboard.board.jsonl.
      const m1 = makeSampleBoard('Moodboard', 'v1')
      const req1 = buildWholeSave(m1, { id: 'id-m', savedBy: 'naky' }, null, { at: T_BASE + 10 })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

      const m2 = clone(m1)
      m2.objects.push(makeCompactText('t-same', { text: 'v2' }))
      const req2 = buildOpsSave(m1, m2, { id: 'id-m', savedBy: 'naky' }, req1.rev, { at: T_BASE + 20 })
      const res2 = await saveBoard(harness, 'Moodboard.board.jsonl', req2)
      expect(res2.status).toBe(200)
      expect(res2.json).toEqual({ ok: true, rev: req2.rev, file: 'Moodboard.board.jsonl' })

      // Retitling Moodboard to "Album" takes "Album.board.jsonl" (not "Album 2.board.jsonl") because the bin is not in the way.
      const m3 = clone(m2)
      m3.title = 'Album'
      const req3 = buildWholeSave(m3, { id: 'id-m', savedBy: 'naky' }, req2.rev, { at: T_BASE + 30 })
      const res3 = await saveBoard(harness, 'Moodboard.board.jsonl', req3)
      expect(res3.status).toBe(200)
      expect(res3.json).toEqual({ ok: true, rev: req3.rev, file: 'Album.board.jsonl' })
    })
  })

  it('B20: HttpBoardStore follows the new file name returned by a title-changing save on subsequent saves and image uploads', async () => {
    await withPreparedVault('yuriful-3b-store-follows-rename-', undefined, { device: 'naky' }, async (harness) => {
      const store = new HttpBoardStore({
        baseUrl: harness.url,
        token: harness.token,
        views: createViewStore(() => undefined),
        board: null,
      })
      const d1 = plainDoc('Moodboard')
      const t1 = await store.save(d1, ABSENT, none)
      expect(listBoardFiles(harness.folder)).toEqual(['Moodboard.board.jsonl'])

      // Save changing title -> server renames file to "Album rev 2.board.jsonl".
      const d2: BoardDoc = { ...clone(d1), title: 'Album: rev 2?' }
      const t2 = await store.save(d2, t1, none)
      expect(listBoardFiles(harness.folder)).toEqual(['Album rev 2.board.jsonl'])

      // Subsequent save with a new image uses the new file name cleanly.
      const d3: BoardDoc = { ...plainDoc('Album: rev 2?', [IMG_NEW.id]) }
      const t3 = await store.save(d3, t2, having(IMG_NEW))
      expect(t3.kind).toBe('rev')
      expect(listBoardFiles(harness.folder)).toEqual(['Album rev 2.board.jsonl'])

      const loaded = await new HttpBoardStore({
        baseUrl: harness.url,
        token: harness.token,
        views: createViewStore(() => undefined),
        board: 'Album rev 2.board.jsonl',
      }).load()
      expect(loaded?.doc.title).toBe('Album: rev 2?')
      expect(loaded?.assets.has(IMG_NEW.id)).toBe(true)
    })
  })

  it('B20 / B25: with two files holding one id, retitling one via save renames only that file and carries only its own history', async () => {
    await withPreparedVault('yuriful-3b-save-b25-', undefined, { device: 'naky' }, async (harness) => {
      const m1 = makeSampleBoard('Moodboard', 'Shared base')
      const req1 = buildWholeSave(m1, { id: 'shared-id', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

      // Simulate sync conflict copy with the same board id.
      await harness.stop()
      const conflictFile = 'Conflict copy.board.jsonl'
      fs.copyFileSync(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'), path.join(harness.folder, 'boards', conflictFile))
      await harness.start()

      const conflictHistBefore = await assertBoardHistoryMatchesFile(harness, conflictFile, 'B25 conflict init')
      const conflictBytesBefore = readBoardBytes(harness.folder, conflictFile)

      const m2 = clone(m1)
      m2.title = 'Album'
      const req2 = buildWholeSave(m2, { id: 'shared-id', savedBy: 'naky' }, req1.rev, { at: T_BASE + 10 })
      const saved = await saveBoard(harness, 'Moodboard.board.jsonl', req2)
      expect(saved.status).toBe(200)
      expect(saved.json).toEqual({ ok: true, rev: req2.rev, file: 'Album.board.jsonl' })

      expect(listBoardFiles(harness.folder)).toEqual(['Album.board.jsonl', conflictFile])
      expect(readBoardBytes(harness.folder, conflictFile).equals(conflictBytesBefore)).toBe(true)
      expect(await assertBoardHistoryMatchesFile(harness, 'Album.board.jsonl', 'B25 original renamed')).toHaveLength(2)
      expect(await assertBoardHistoryMatchesFile(harness, conflictFile, 'B25 conflict untouched')).toEqual(conflictHistBefore)
      expect(listHistoryFiles(harness.folder, 'naky')).toHaveLength(2)
    })
  })

  it(
    'B20 / rules 17, W1, W2: refused saves changing a board’s title (held, unwritable, newer, unreadable, missing) do not rename the file and leave everything unchanged',
    async () => {
      let seedGood!: ReturnType<typeof seedBoardFile>
      // These holds never release. The store contract tests cover the real retry window.
      await withNamedPreparedVault(
        'Studio save',
        (folder) => {
          seedGood = seedBoardFile(folder, 'Good.board.jsonl', makeSampleBoard('Good', 'Ok'), { id: 'id-good', savedBy: 'naky' }, T_OLDER)
          seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-fut', title: 'Future', format: 9 })
          seedUnreadableBoardFile(folder, 'Broken.board.jsonl')
        },
        { device: 'naky', busyWaitMs: 200 },
        async (harness) => {
          // Opened once first, so the line its first opening records (Slice 3 plan, "Settled while 3a was built", point 3) is in the snapshot.
          expect((await loadBoard(harness, 'Good.board.jsonl')).status).toBe(200)
          const before = snapshotTree(harness.folder)

          const retitleGood = buildWholeSave(makeSampleBoard('Renamed Good', 'Ok'), { id: 'id-good', savedBy: 'naky' }, seedGood.rev)

          // Held board file before step 1 -> 503 busy, file not renamed.
          const releaseHold = fakeHoldByRefusingRename(path.join(harness.folder, 'boards', 'Good.board.jsonl'))
          try {
            const rBusy = await saveBoard(harness, 'Good.board.jsonl', retitleGood)
            expect(rBusy.status).toBe(503)
            expect(rBusy.json).toEqual({ ok: false, error: 'busy', file: 'Good.board.jsonl' })
          } finally {
            await releaseHold()
          }

          // Unwritable boards/ -> 507 cannot-write, file not renamed.
          const releaseNoWrite = fakeRefusingWrites(path.join(harness.folder, 'boards'), 'EACCES')
          try {
            const rNw = await saveBoard(harness, 'Good.board.jsonl', retitleGood)
            expect(rNw.status).toBe(507)
            expect(rNw.json).toEqual({
              ok: false,
              error: 'cannot-write',
              reason: 'permission',
              place: 'Studio save/boards',
              code: 'EACCES',
            })
          } finally {
            await releaseNoWrite()
          }

          // Newer, unreadable, and missing -> refused, nothing renamed or written.
          const rNewer = await saveBoard(
            harness,
            'Future.board.jsonl',
            buildWholeSave(makeSampleBoard('Renamed Future', 'X'), { id: 'id-fut', savedBy: 'naky' }, seedGood.rev),
          )
          expect(rNewer.status).toBe(409)
          expect(rNewer.json?.error).toBe('newer')

          const rBroken = await saveBoard(
            harness,
            'Broken.board.jsonl',
            buildWholeSave(makeSampleBoard('Renamed Broken', 'X'), { id: 'id-br', savedBy: 'naky' }, seedGood.rev),
          )
          expect(rBroken.status).toBe(409)
          expect(rBroken.json).toEqual({ ok: false, error: 'conflict', outside: true })

          const rMissing = await saveBoard(
            harness,
            'Missing.board.jsonl',
            buildWholeSave(makeSampleBoard('Renamed Missing', 'X'), { id: 'id-ms', savedBy: 'naky' }, seedGood.rev),
          )
          expect(rMissing.status).toBe(409)
          expect(rMissing.json).toEqual({ ok: false, error: 'conflict', outside: true })

          expect(snapshotTree(harness.folder)).toBe(before)
        },
      )
    },
    15_000,
  )
})

// =================================================================================================
// 2. The rename route (POST /api/boards/<file>/rename, rules B19 to B26)
// =================================================================================================

describe('2. POST /api/boards/<file>/rename (rules B19 to B26, 17, W1, W2)', () => {
  it('B23 / B19 / B20 / B24 (Renaming row 1 via route): renaming Moodboard.board.jsonl to "Album: rev 2?" updates title, revision, history (1 line, no 2nd file), and file name, leaving siblings and assets untouched', async () => {
    await withPreparedVault(
      'yuriful-3b-rename-row1-',
      (folder) => {
        seedAssetFile(folder, IMG_A)
        seedBoardFile(folder, 'Sibling.board.jsonl', makeSampleBoard('Sibling', 'Keep me'), { id: 'id-sib', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky' },
      async (harness) => {
        const sibBefore = readBoardBytes(harness.folder, 'Sibling.board.jsonl')
        const assetsBefore = snapshotAssetsDir(harness.folder)

        const b1 = makeSampleBoard('Moodboard', 'Note stays', { assetIds: [IMG_A.id] })
        const req1 = buildWholeSave(b1, { id: 'id-mood', savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        const histFilesBefore = listHistoryFiles(harness.folder, 'naky')

        const res = await renameBoard(harness, 'Moodboard.board.jsonl', { title: 'Album: rev 2?' })
        expect(res.status).toBe(200)
        expect(res.json).toEqual({ ok: true, file: 'Album rev 2.board.jsonl' })

        expect(listBoardFiles(harness.folder)).toEqual(['Album rev 2.board.jsonl', 'Sibling.board.jsonl'])
        expect(readBoardBytes(harness.folder, 'Sibling.board.jsonl').equals(sibBefore)).toBe(true)
        expectAssetsUnchanged(harness.folder, assetsBefore, 'rename route row 1')

        const loaded = await loadBoard(harness, 'Album rev 2.board.jsonl')
        expect(loaded.status).toBe(200)
        expect(loaded.json?.rev).not.toBe(req1.rev)
        const parsed = readBoardFile(loaded.json!.text as string)
        expect(parsed.ok).toBe(true)
        if (parsed.ok) {
          expect(parsed.meta).toEqual({ id: 'id-mood', savedBy: 'naky' })
          expect(boardStateEqual(parsed.board, { ...b1, title: 'Album: rev 2?' })).toBe(true)
        }

        const hist = await assertBoardHistoryMatchesFile(harness, 'Album rev 2.board.jsonl', 'rename route history')
        expect(hist).toHaveLength(2)
        expect(hist[1]!.base).toBe(req1.rev)
        expect(hist[1]!.author).toEqual({ kind: 'person', device: 'naky' })
        expect(listHistoryFiles(harness.folder, 'naky')).toEqual(histFilesBefore)

        // Survives restart.
        await harness.stop()
        await harness.start()
        expect(await assertBoardHistoryMatchesFile(harness, 'Album rev 2.board.jsonl', 'rename route restart')).toEqual(hist)
      },
    )
  })

  it('B23 / B19 / B20 (Renaming rows 2, 3, 5 via route): case-only rename, taken name numbering, empty-ish titles, and normalizeTitle rules', async () => {
    await withPreparedVault(
      'yuriful-3b-rename-variants-',
      (folder) => {
        seedBoardFile(folder, 'Moodboard.board.jsonl', makeSampleBoard('Moodboard', 'Case target'), { id: 'id-1', savedBy: 'naky' }, T_OLDER)
        seedBoardFile(folder, 'Sleeves.board.jsonl', makeSampleBoard('Sleeves', 'Will collide'), { id: 'id-2', savedBy: 'naky' }, T_OLDER)
        seedBoardFile(folder, 'Other.board.jsonl', makeSampleBoard('Other', 'Empty-ish target'), { id: 'id-3', savedBy: 'naky' }, T_OLDER)
        seedBoardFile(folder, 'Long.board.jsonl', makeSampleBoard('Long', 'Normalize target'), { id: 'id-4', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky' },
      async (harness) => {
        // Row 2: case-only rename "Moodboard" -> "moodboard".
        const rCase = await renameBoard(harness, 'Moodboard.board.jsonl', { title: 'moodboard' })
        expect(rCase.status).toBe(200)
        expect(rCase.json).toEqual({ ok: true, file: 'moodboard.board.jsonl' })
        expect(listBoardFiles(harness.folder)).toContain('moodboard.board.jsonl')
        expect(listBoardFiles(harness.folder)).not.toContain('Moodboard.board.jsonl')

        // Row 3: taken name (case-insensitive collision with moodboard.board.jsonl) -> "Moodboard 2.board.jsonl".
        const rTaken = await renameBoard(harness, 'Sleeves.board.jsonl', { title: 'Moodboard' })
        expect(rTaken.status).toBe(200)
        expect(rTaken.json).toEqual({ ok: true, file: 'Moodboard 2.board.jsonl' })

        // Row 5: "???" -> "Board.board.jsonl", keeping title "???".
        const rEmptyish = await renameBoard(harness, 'Other.board.jsonl', { title: '???' })
        expect(rEmptyish.status).toBe(200)
        expect(rEmptyish.json).toEqual({ ok: true, file: 'Board.board.jsonl' })
        const pQ = readBoardFile(readBoardBytes(harness.folder, 'Board.board.jsonl').toString('utf8'))
        expect(pQ.ok && pQ.board.title).toBe('???')

        // Whitespace-only settles through normalizeTitle -> "Untitled board" -> "Untitled board.board.jsonl".
        const rBlank = await renameBoard(harness, 'Long.board.jsonl', { title: '   \t\n  ' })
        expect(rBlank.status).toBe(200)
        expect(rBlank.json).toEqual({ ok: true, file: 'Untitled board.board.jsonl' })
        const pBlank = readBoardFile(readBoardBytes(harness.folder, 'Untitled board.board.jsonl').toString('utf8'))
        expect(pBlank.ok && pBlank.board.title).toBe(normalizeTitle('   '))

        // Extra spaces collapse and >120 chars is cut to 120 by normalizeTitle.
        const rawLong = `  ${'A'.repeat(150)}   extra  `
        const expectedTitle = normalizeTitle(rawLong)
        expect(expectedTitle).toHaveLength(120)
        const rLong = await renameBoard(harness, 'Untitled board.board.jsonl', { title: rawLong })
        expect(rLong.status).toBe(200)
        const longFile = (rLong.json as { ok: true; file: string }).file
        const pLong = readBoardFile(readBoardBytes(harness.folder, longFile).toString('utf8'))
        expect(pLong.ok && pLong.board.title).toBe(expectedTitle)
      },
    )
  })

  it('B23: renaming a board to the title it already has (including whitespace-equivalent) writes nothing and answers { ok: true, file }', async () => {
    await withPreparedVault(
      'yuriful-3b-rename-noop-',
      (folder) => {
        seedBoardFile(folder, 'Moodboard.board.jsonl', makeSampleBoard('Moodboard', 'Unchanged'), { id: 'id-noop', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky' },
      async (harness) => {
        // Load once so history exists before checking that noop writes nothing.
        const loaded = await loadBoard(harness, 'Moodboard.board.jsonl')
        expect(loaded.status).toBe(200)
        const fullPath = path.join(harness.folder, 'boards', 'Moodboard.board.jsonl')
        setFileMtime(fullPath, T_OLDER)
        const mtimeBefore = fs.statSync(fullPath).mtimeMs
        const treeBefore = snapshotTree(harness.folder)

        for (const sameTitle of ['Moodboard', '  Moodboard  ']) {
          const res = await renameBoard(harness, 'Moodboard.board.jsonl', { title: sameTitle })
          expect(res.status, sameTitle).toBe(200)
          expect(res.json, sameTitle).toEqual({ ok: true, file: 'Moodboard.board.jsonl' })
        }

        expect(fs.statSync(fullPath).mtimeMs).toBe(mtimeBefore)
        expect(snapshotTree(harness.folder)).toBe(treeBefore)
      },
    )
  })

  it('B23 / rule 34: when a rename via the route bumps the board’s revision without changing its file name, an open tab saving against the old revision gets conflict (outside: false)', async () => {
    await withPreparedVault('yuriful-3b-rename-r34-', undefined, { device: 'naky' }, async (harness) => {
      // Create "Moodboard" and "Moodboard 2" (both titled "Moodboard").
      const first = buildWholeSave(makeSampleBoard('Moodboard', 'One'), { id: 'id-1', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, first)).json?.file).toBe('Moodboard.board.jsonl')
      const secondBoard = makeSampleBoard('Moodboard', 'Two')
      const second = buildWholeSave(secondBoard, { id: 'id-2', savedBy: 'naky' }, null, { at: T_BASE + 10 })
      expect((await saveNewBoard(harness, second)).json?.file).toBe('Moodboard 2.board.jsonl')

      // Rename "Moodboard 2.board.jsonl" to title "Moodboard 2": file stays "Moodboard 2.board.jsonl", revision changes.
      const renamed = await renameBoard(harness, 'Moodboard 2.board.jsonl', { title: 'Moodboard 2' })
      expect(renamed.status).toBe(200)
      expect(renamed.json).toEqual({ ok: true, file: 'Moodboard 2.board.jsonl' })

      // An open tab on "Moodboard 2.board.jsonl" saving against the old rev gets rule 34 (changed in another tab).
      const stale = buildWholeSave(makeSampleBoard('Moodboard', 'Stale tab edit'), { id: 'id-2', savedBy: 'naky' }, second.rev)
      const conflict = await saveBoard(harness, 'Moodboard 2.board.jsonl', stale)
      expect(conflict.status).toBe(409)
      expect(conflict.json).toEqual({ ok: false, error: 'conflict', outside: false })
    })
  })

  it(
    'B23 / B21: on the rename route, if writing the board succeeds and only renaming the file fails (EBUSY), it still answers 200 with the old file name and the new title saved',
    async () => {
      await withPreparedVault('yuriful-3b-rename-b21-', undefined, { device: 'naky' }, async (harness) => {
        const b1 = makeSampleBoard('Moodboard', 'Initial')
        const req1 = buildWholeSave(b1, { id: 'id-rb21', savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

        const release = fakeRefuseRenameFrom(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'), 'EBUSY')
        try {
          const res = await renameBoard(harness, 'Moodboard.board.jsonl', { title: 'Album' })
          expect(res.status).toBe(200)
          expect(res.json).toEqual({ ok: true, file: 'Moodboard.board.jsonl' })
        } finally {
          await release()
        }

        const parsed = readBoardFile(readBoardBytes(harness.folder, 'Moodboard.board.jsonl').toString('utf8'))
        expect(parsed.ok && parsed.board.title).toBe('Album')
        expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'rename route B21')).toHaveLength(2)
      })
    },
    15_000,
  )

  it('B24 (Renaming row 8): on naky Moodboard is renamed to Album; on yoru after sync, yoru lists "Album" once and its own history of the board carries on', async () => {
    await withPreparedVault('yuriful-3b-rename-row8-sync-', undefined, { device: 'naky' }, async (naky) => {
      // 1. naky creates Moodboard.
      const b1 = makeSampleBoard('Moodboard', 'Created on naky')
      const req1 = buildWholeSave(b1, { id: 'id-sync-b24', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(naky, req1)).json?.file).toBe('Moodboard.board.jsonl')
      await naky.stop()

      // 2. yoru opens the folder, loads Moodboard, and makes an edit (establishing yoru's own history).
      const yoru1 = await startVaultWithClock(naky.folder, { device: 'yoru' })
      let yoruRev!: string
      let yoruHistBefore!: Awaited<ReturnType<VaultHarness['history']>>
      let yoruHistFilesBefore!: string[]
      try {
        expect((await loadBoard(yoru1, 'Moodboard.board.jsonl')).status).toBe(200)
        const b2 = clone(b1)
        b2.objects.push(makeCompactText('txt-yoru', { text: 'Edited on yoru' }))
        const req2 = buildOpsSave(b1, b2, { id: 'id-sync-b24', savedBy: 'yoru' }, req1.rev, { at: T_BASE + 10 })
        expect((await saveBoard(yoru1, 'Moodboard.board.jsonl', req2)).status).toBe(200)
        yoruRev = req2.rev
        yoruHistBefore = await assertBoardHistoryMatchesFile(yoru1, 'Moodboard.board.jsonl', 'yoru before rename')
        expect(yoruHistBefore).toHaveLength(2)
        yoruHistFilesBefore = listHistoryFiles(naky.folder, 'yoru')
      } finally {
        await yoru1.stop()
      }

      // 3. naky starts again and renames Moodboard -> Album.
      await naky.start()
      const renamed = await renameBoard(naky, 'Moodboard.board.jsonl', { title: 'Album' })
      expect(renamed.status).toBe(200)
      expect(renamed.json).toEqual({ ok: true, file: 'Album.board.jsonl' })
      await naky.stop()

      // 4. yoru starts after sync: lists "Album" once, and yoru's own history carries on under Album.board.jsonl.
      const yoru2 = await startVaultWithClock(naky.folder, { device: 'yoru' })
      try {
        const rows = ownBoardRows((await listBoards(yoru2)).json!.boards)
        expect(rows.map((r) => ({ file: r.file, title: r.title, id: r.id }))).toEqual([
          { file: 'Album.board.jsonl', title: 'Album', id: 'id-sync-b24' },
        ])

        const yoruHistAfter = await assertBoardHistoryMatchesFile(yoru2, 'Album.board.jsonl', 'yoru after sync rename')
        expect(yoruHistAfter).toHaveLength(3)
        expect(yoruHistAfter.slice(0, 2)).toEqual(yoruHistBefore)
        expect(yoruHistAfter[2]!.base).toBe(yoruRev)
        expect(yoruHistAfter[2]!.author).toEqual({ kind: 'person', device: 'naky' })
        expect(listHistoryFiles(naky.folder, 'yoru')).toEqual(yoruHistFilesBefore)
      } finally {
        await yoru2.stop()
      }
    })
  })

  it('B23 / B25: with two files holding one id, renaming the second file via the route carries only the second history and leaves the first untouched', async () => {
    await withPreparedVault('yuriful-3b-rename-b25-', undefined, { device: 'naky' }, async (harness) => {
      const m1 = makeSampleBoard('Moodboard', 'Original')
      const req1 = buildWholeSave(m1, { id: 'b25-rename-id', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')
      const origHistBefore = await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'orig init')

      await harness.stop()
      const conflictFile = 'Sync conflict.board.jsonl'
      fs.copyFileSync(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'), path.join(harness.folder, 'boards', conflictFile))
      await harness.start()

      expect(await assertBoardHistoryMatchesFile(harness, conflictFile, 'conflict init')).toHaveLength(1)
      const origBytesBefore = readBoardBytes(harness.folder, 'Moodboard.board.jsonl')

      const res = await renameBoard(harness, conflictFile, { title: 'Resolved copy' })
      expect(res.status).toBe(200)
      expect(res.json).toEqual({ ok: true, file: 'Resolved copy.board.jsonl' })

      expect(listBoardFiles(harness.folder)).toEqual(['Moodboard.board.jsonl', 'Resolved copy.board.jsonl'])
      expect(readBoardBytes(harness.folder, 'Moodboard.board.jsonl').equals(origBytesBefore)).toBe(true)
      expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'orig untouched')).toEqual(origHistBefore)
      expect(await assertBoardHistoryMatchesFile(harness, 'Resolved copy.board.jsonl', 'conflict renamed')).toHaveLength(2)
      expect(listHistoryFiles(harness.folder, 'naky')).toHaveLength(2)
    })
  })

  it(
    'B23 / B10 / rules 17, W1, W2: rename refuses held, unwritable, newer, unreadable, missing, binned, bad-body, and bad-name requests without changing anything',
    async () => {
      await withNamedPreparedVault(
        'Studio rename',
        (folder) => {
          seedBoardFile(folder, 'Good.board.jsonl', makeSampleBoard('Good', 'Ok'), { id: 'id-good', savedBy: 'naky' }, T_OLDER)
          seedBoardFile(folder, 'ToBin.board.jsonl', makeSampleBoard('ToBin', 'Will be binned'), { id: 'id-bin', savedBy: 'naky' }, T_OLDER)
          seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-fut', title: 'Future', format: 9 })
          seedUnreadableBoardFile(folder, 'Broken.board.jsonl')
        },
        { device: 'naky', busyWaitMs: 200 },
        async (harness) => {
          expect((await deleteBoard(harness, 'ToBin.board.jsonl')).status).toBe(200)
          // Opened once first, so the line its first opening records (Slice 3 plan, "Settled while 3a was built", point 3) is in the snapshot.
          expect((await loadBoard(harness, 'Good.board.jsonl')).status).toBe(200)
          const before = snapshotTree(harness.folder)

          // Newer board -> 409 newer.
          const rNewer = await renameBoard(harness, 'Future.board.jsonl', { title: 'Tried' })
          expect(rNewer.status).toBe(409)
          expect(rNewer.json?.error).toBe('newer')

          // Unreadable board -> 409 conflict (outside: true), matching what a save to that board answers today.
          const rBroken = await renameBoard(harness, 'Broken.board.jsonl', { title: 'Tried' })
          expect(rBroken.status).toBe(409)
          expect(rBroken.json).toEqual({ ok: false, error: 'conflict', outside: true })

          // Missing board -> 409 conflict (outside: true).
          const rMissing = await renameBoard(harness, 'Missing.board.jsonl', { title: 'Tried' })
          expect(rMissing.status).toBe(409)
          expect(rMissing.json).toEqual({ ok: false, error: 'conflict', outside: true })

          // Board in the bin (absent from boards/) -> 410 deleted.
          const rBinned = await renameBoard(harness, 'ToBin.board.jsonl', { title: 'Tried' })
          expect(rBinned.status).toBe(410)
          expect(rBinned.json).toEqual({ ok: false, error: 'deleted' })

          // Bad bodies -> 400 bad-request.
          // A body with the board's id but no title, or a title that is not text, is still refused for its title.
          for (const badBody of ['not-json', '{}', '{"id":"id-good"}', '{"id":"id-good","title":123}', '{"title":123}', 'null']) {
            const rBad = await renameBoard(harness, 'Good.board.jsonl', badBody)
            expect(rBad.status, badBody).toBe(400)
            expect(rBad.json?.error, badBody).toBe('bad-request')
          }

          // Invalid file names -> 400 bad-request.
          for (const badName of ['plain.txt', '._Good.board.jsonl', 'new', '..\\Good.board.jsonl']) {
            const rName = await renameBoard(harness, badName, { title: 'Nope' })
            expect(rName.status, badName).toBe(400)
            expect(rName.json?.error, badName).toBe('bad-request')
          }

          // Held board file (step 1 replace refused with EBUSY) -> 503 busy after rule 17 wait.
          const releaseHold = fakeHoldByRefusingRename(path.join(harness.folder, 'boards', 'Good.board.jsonl'))
          try {
            const rBusy = await renameBoard(harness, 'Good.board.jsonl', { title: 'While held' })
            expect(rBusy.status).toBe(503)
            expect(rBusy.json).toEqual({ ok: false, error: 'busy', file: 'Good.board.jsonl' })
          } finally {
            await releaseHold()
          }

          // Unwritable boards/ (permission and disk full) -> 507 cannot-write.
          for (const [code, reason] of [
            ['EACCES', 'permission'],
            ['ENOSPC', 'full'],
          ] as const) {
            const releaseNoWrite = fakeRefusingWrites(path.join(harness.folder, 'boards'), code)
            try {
              const rNw = await renameBoard(harness, 'Good.board.jsonl', { title: 'No write' })
              expect(rNw.status, code).toBe(507)
              expect(rNw.json, code).toEqual({
                ok: false,
                error: 'cannot-write',
                reason,
                place: 'Studio rename/boards',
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
// 3. Deleting and the bin (POST /api/boards/<file>/delete, B10, B27, B28, B29, B33, B34)
// =================================================================================================

describe('3. POST /api/boards/<file>/delete (rules B10, B27, B28, B29, B33, B34)', () => {
  it('B27 / B28 / B29 (Deleting row 1): deleting "Sleeves" moves file and history into this computer’s bin, removes it from histories.json, leaves assets and sibling boards untouched, and lists it under deleted', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-del-row1-',
      (folder) => {
        seedAssetFile(folder, IMG_A)
        seedAssetFile(folder, IMG_B)
        seedBoardFile(folder, 'Sibling.board.jsonl', makeSampleBoard('Sibling', 'Keep', { assetIds: [IMG_B.id] }), { id: 'id-sib', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const sibBefore = readBoardBytes(harness.folder, 'Sibling.board.jsonl')
        const sibHistBefore = await assertBoardHistoryMatchesFile(harness, 'Sibling.board.jsonl', 'sibling before delete')

        // Create Sleeves with an image and two saves so it has history and a local copy.
        const s1 = makeSampleBoard('Sleeves', 'Line 1', { assetIds: [IMG_A.id] })
        const req1 = buildWholeSave(s1, { id: 'id-sleeves', savedBy: 'naky' }, null, { at: T_BASE - 2000 })
        expect((await saveNewBoard(harness, req1)).json?.file).toBe('Sleeves.board.jsonl')
        const s2 = clone(s1)
        s2.objects.push(makeCompactText('txt-2', { text: 'Line 2' }))
        const req2 = buildOpsSave(s1, s2, { id: 'id-sleeves', savedBy: 'naky' }, req1.rev, { at: T_BASE - 1000 })
        expect((await saveBoard(harness, 'Sleeves.board.jsonl', req2)).status).toBe(200)

        const sleevesBytesBefore = readBoardBytes(harness.folder, 'Sleeves.board.jsonl')
        const assetsBefore = snapshotAssetsDir(harness.folder)

        const res = await deleteBoard(harness, 'Sleeves.board.jsonl')
        const expectedBin = expectedBinFileName(T_BASE, 'Sleeves.board.jsonl')
        expect(res.status).toBe(200)
        expect(res.json).toEqual({ ok: true, file: expectedBin })

        // Gone from boards/, present byte-for-byte in .yuriful/local/naky/bin/.
        expect(listBoardFiles(harness.folder)).toEqual(['Sibling.board.jsonl'])
        const binEntries = listBinEntries(harness.folder, 'naky')
        expect(binEntries).toContain(expectedBin)
        const expectedPrefix = `${formatBinTime(T_BASE)} Sleeves`
        for (const entry of binEntries) {
          expect(entry.startsWith(expectedPrefix), `every bin file of one deletion starts with "${expectedPrefix}", got "${entry}"`).toBe(true)
        }
        expect(fs.readFileSync(path.join(binDirPath(harness.folder, 'naky'), expectedBin)).equals(sleevesBytesBefore)).toBe(true)

        // Nothing of Sleeves remains in history/, local boards/, or histories.json.
        const index = readHistoryIndex(harness.folder, 'naky')
        expect(Object.values(index).some((e) => e.id === 'id-sleeves' || e.file === 'Sleeves.board.jsonl')).toBe(false)
        expect(listHistoryFiles(harness.folder, 'naky')).toHaveLength(1) // sibling only
        expect(listLocalCopyFiles(harness.folder, 'naky')).toHaveLength(1) // sibling only

        // Assets (B28) and sibling board + sibling history untouched.
        expectAssetsUnchanged(harness.folder, assetsBefore, 'delete row 1')
        expect(readBoardBytes(harness.folder, 'Sibling.board.jsonl').equals(sibBefore)).toBe(true)
        expect(await assertBoardHistoryMatchesFile(harness, 'Sibling.board.jsonl', 'sibling after delete')).toEqual(sibHistBefore)

        // List drops Sleeves from boards and shows it in deleted.
        const listed = await listBoards(harness)
        expect(listed.status).toBe(200)
        expect(ownBoardRows(listed.json!.boards).map((r) => r.file)).toEqual(['Sibling.board.jsonl'])
        expect(listed.json!.deleted).toEqual([{ bin: expectedBin, title: 'Sleeves', deleted: T_BASE }])
      },
    )
  })

  it('B27 / B29: deleting a board never opened on this computer succeeds, and multiple deleted boards are listed most recently deleted first', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-del-order-',
      (folder) => {
        seedBoardFile(folder, 'First.board.jsonl', makeSampleBoard('First', 'Never opened'), { id: 'id-1', savedBy: 'yoru' }, T_OLDER)
        seedBoardFile(folder, 'Second.board.jsonl', makeSampleBoard('Second', 'Never opened'), { id: 'id-2', savedBy: 'yoru' }, T_OLDER)
        seedBoardFile(folder, 'Third.board.jsonl', makeSampleBoard('Third', 'Never opened'), { id: 'id-3', savedBy: 'yoru' }, T_OLDER)
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const r1 = await deleteBoard(harness, 'First.board.jsonl')
        expect(r1.status).toBe(200)
        const bin1 = (r1.json as { ok: true; file: string }).file

        clock.advance(10_000)
        const t2 = clock.current()
        const r2 = await deleteBoard(harness, 'Second.board.jsonl')
        expect(r2.status).toBe(200)
        const bin2 = (r2.json as { ok: true; file: string }).file

        clock.advance(10_000)
        const t3 = clock.current()
        const r3 = await deleteBoard(harness, 'Third.board.jsonl')
        expect(r3.status).toBe(200)
        const bin3 = (r3.json as { ok: true; file: string }).file

        expect(listBoardFiles(harness.folder)).toEqual([])
        const listed = await listBoards(harness)
        expect(listed.status).toBe(200)
        expect(ownBoardRows(listed.json!.boards)).toEqual([])
        expect(listed.json!.deleted).toEqual([
          { bin: bin3, title: 'Third', deleted: t3 },
          { bin: bin2, title: 'Second', deleted: t2 },
          { bin: bin1, title: 'First', deleted: T_BASE },
        ])
      },
    )
  })

  it('B10 / B27: delete refuses a newer-Yuriful board (409 newer, nothing changed) and accepts an unreadable board file (moved to bin and listed in deleted)', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-del-b10-',
      (folder) => {
        seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-fut', title: 'Future', format: 9 })
        seedUnreadableBoardFile(folder, 'Corrupt.board.jsonl')
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const beforeNewer = snapshotTree(harness.folder)
        const rNewer = await deleteBoard(harness, 'Future.board.jsonl')
        expect(rNewer.status).toBe(409)
        expect(rNewer.json?.error).toBe('newer')
        expect(snapshotTree(harness.folder)).toBe(beforeNewer)

        const corruptBytes = readBoardBytes(harness.folder, 'Corrupt.board.jsonl')
        const rCorrupt = await deleteBoard(harness, 'Corrupt.board.jsonl')
        const expectedBin = expectedBinFileName(T_BASE, 'Corrupt.board.jsonl')
        expect(rCorrupt.status).toBe(200)
        expect(rCorrupt.json).toEqual({ ok: true, file: expectedBin })
        expect(listBoardFiles(harness.folder)).toEqual(['Future.board.jsonl'])
        expect(fs.readFileSync(path.join(binDirPath(harness.folder, 'naky'), expectedBin)).equals(corruptBytes)).toBe(true)

        const listed = await listBoards(harness)
        expect(listed.status).toBe(200)
        expect(listed.json!.deleted).toEqual([{ bin: expectedBin, title: 'Corrupt', deleted: T_BASE }])
      },
    )
  })

  it('B27 / B25: with two files holding one id, deleting one moves only its file and history to the bin and leaves the other file and its history intact', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-del-b25-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const m1 = makeSampleBoard('Moodboard', 'Shared base')
      const req1 = buildWholeSave(m1, { id: 'b25-del-id', savedBy: 'naky' }, null, { at: T_BASE - 2000 })
      expect((await saveNewBoard(harness, req1)).json?.file).toBe('Moodboard.board.jsonl')

      await harness.stop()
      const conflictFile = 'Conflict copy.board.jsonl'
      fs.copyFileSync(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'), path.join(harness.folder, 'boards', conflictFile))
      await harness.start()

      const conflictHistBefore = await assertBoardHistoryMatchesFile(harness, conflictFile, 'conflict init')
      const conflictBytesBefore = readBoardBytes(harness.folder, conflictFile)

      const del = await deleteBoard(harness, 'Moodboard.board.jsonl')
      expect(del.status).toBe(200)

      expect(listBoardFiles(harness.folder)).toEqual([conflictFile])
      expect(readBoardBytes(harness.folder, conflictFile).equals(conflictBytesBefore)).toBe(true)
      expect(await assertBoardHistoryMatchesFile(harness, conflictFile, 'conflict survives delete')).toEqual(conflictHistBefore)

      const index = readHistoryIndex(harness.folder, 'naky')
      expect(Object.values(index).some((e) => e.file === 'Moodboard.board.jsonl')).toBe(false)
      expect(Object.values(index).some((e) => e.file === conflictFile)).toBe(true)
    })
  })

  it('B33 / B32: a board deleted on naky is in naky’s bin only — yoru sees empty deleted list and gets 409 conflict (outside: true), not 410 deleted', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-b33-other-pc-',
      (folder) => {
        seedBoardFile(folder, 'Sleeves.board.jsonl', makeSampleBoard('Sleeves', 'Shared'), { id: 'id-b33', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky', now: clock.now },
      async (naky) => {
        const rev = (await loadBoard(naky, 'Sleeves.board.jsonl')).json!.rev as string
        expect((await deleteBoard(naky, 'Sleeves.board.jsonl')).status).toBe(200)
        await naky.stop()

        const yoru = await startVaultWithClock(naky.folder, { device: 'yoru', now: clock.now })
        try {
          const listed = await listBoards(yoru)
          expect(listed.status).toBe(200)
          expect(ownBoardRows(listed.json!.boards)).toEqual([])
          expect(listed.json!.deleted).toEqual([])

          // A tab on yoru saving to Sleeves.board.jsonl gets rule 35 (409 outside: true), NOT 410 deleted.
          const staleSave = buildWholeSave(makeSampleBoard('Sleeves', 'Yoru edit'), { id: 'id-b33', savedBy: 'yoru' }, rev)
          const saved = await saveBoard(yoru, 'Sleeves.board.jsonl', staleSave)
          expect(saved.status).toBe(409)
          expect(saved.json).toEqual({ ok: false, error: 'conflict', outside: true })
        } finally {
          await yoru.stop()
        }
      },
    )
  })

  it(
    'B34 / rules 17, W1, W2: delete refuses held files (503 busy), unwritable bin (507 cannot-write), missing boards (409 conflict), binned boards (410 deleted), and bad names (400), leaving everything unchanged',
    async () => {
      await withNamedClockVault(
        'Studio delete',
        (folder) => {
          seedAssetFile(folder, IMG_A)
          seedBoardFile(folder, 'Sleeves.board.jsonl', makeSampleBoard('Sleeves', 'Protected', { assetIds: [IMG_A.id] }), { id: 'id-sl', savedBy: 'naky' }, T_OLDER)
        },
        { device: 'naky', busyWaitMs: 200, now: () => T_BASE },
        async (harness) => {
          // Establish history so we verify history is untouched on failure.
          expect(await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'before refused deletes')).toHaveLength(1)
          const before = snapshotTree(harness.folder)

          // 1. Held file (move refused with EBUSY) -> 503 busy.
          const releaseMoveHold = fakeHoldFileForMove(path.join(harness.folder, 'boards', 'Sleeves.board.jsonl'), 'EBUSY')
          try {
            const rBusy = await deleteBoard(harness, 'Sleeves.board.jsonl')
            expect(rBusy.status).toBe(503)
            expect(rBusy.json).toEqual({ ok: false, error: 'busy', file: 'Sleeves.board.jsonl' })
          } finally {
            await releaseMoveHold()
          }
          expect(snapshotTree(harness.folder)).toBe(before)

          // 2. Exclusively held file (read & move EBUSY) -> 503 busy.
          const releaseExcl = fakeHoldForReadAndWrite(path.join(harness.folder, 'boards', 'Sleeves.board.jsonl'))
          try {
            const rBusy2 = await deleteBoard(harness, 'Sleeves.board.jsonl')
            expect(rBusy2.status).toBe(503)
            expect(rBusy2.json).toEqual({ ok: false, error: 'busy', file: 'Sleeves.board.jsonl' })
          } finally {
            await releaseExcl()
          }
          expect(snapshotTree(harness.folder)).toBe(before)

          // 3. Folder refuses creating/writing bin/ (permission and disk full) -> 507 cannot-write.
          for (const [code, reason] of [
            ['EROFS', 'permission'],
            ['ENOSPC', 'full'],
          ] as const) {
            const releaseBinRefusal = fakeRefuseDirMutations(binDirPath(harness.folder, 'naky'), code)
            try {
              const rNw = await deleteBoard(harness, 'Sleeves.board.jsonl')
              expect(rNw.status, code).toBe(507)
              expect(rNw.json, code).toMatchObject({ ok: false, error: 'cannot-write', reason, code })
              expect((rNw.json as { place?: string }).place?.startsWith('Studio delete'), `place starts with folder name (${code})`).toBe(true)
            } finally {
              await releaseBinRefusal()
            }
          }
          expect(snapshotTree(harness.folder)).toBe(before)

          // 4. Missing board -> 409 conflict (outside: true).
          const rMissing = await deleteBoard(harness, 'Missing.board.jsonl')
          expect(rMissing.status).toBe(409)
          expect(rMissing.json).toEqual({ ok: false, error: 'conflict', outside: true })

          // 5. Invalid file names -> 400 bad-request.
          for (const badName of ['plain.txt', '._Sleeves.board.jsonl', 'new', '../Sleeves.board.jsonl']) {
            const rBad = await deleteBoard(harness, badName)
            expect(rBad.status, badName).toBe(400)
            expect(rBad.json?.error, badName).toBe('bad-request')
          }
          expect(snapshotTree(harness.folder)).toBe(before)

          // 6. Deleting an already-deleted board (in the bin, absent from boards/) -> 410 deleted.
          expect((await deleteBoard(harness, 'Sleeves.board.jsonl')).status).toBe(200)
          const afterFirstDelete = snapshotTree(harness.folder)
          const rSecond = await deleteBoard(harness, 'Sleeves.board.jsonl')
          expect(rSecond.status).toBe(410)
          expect(rSecond.json).toEqual({ ok: false, error: 'deleted' })
          expect(snapshotTree(harness.folder)).toBe(afterFirstDelete)
        },
      )
    },
    20_000,
  )
})

// =================================================================================================
// 4. Restoring (POST /api/bin/<bin>/restore, rules B30, B33)
// =================================================================================================

describe('4. POST /api/bin/<bin>/restore (rules B30, B33, 17, W1, W2)', () => {
  it('B30 (Deleting row 2): restoring "Sleeves" a week later puts file and history back with no extra history line, sets changed to restore time (first in list), clears bin, and leaves siblings and assets untouched', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-restore-row2-',
      (folder) => {
        seedAssetFile(folder, IMG_A)
        seedBoardFile(folder, 'Older.board.jsonl', makeSampleBoard('Older', 'Earlier sibling'), { id: 'id-old', savedBy: 'naky' }, T_OLDER)
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const olderBefore = readBoardBytes(harness.folder, 'Older.board.jsonl')
        const assetsBefore = snapshotAssetsDir(harness.folder)

        // Create Sleeves with two edits so history has 2 lines.
        const s1 = makeSampleBoard('Sleeves', 'Step 1', { assetIds: [IMG_A.id] })
        const req1 = buildWholeSave(s1, { id: 'id-sleeves', savedBy: 'naky' }, null, { at: T_OLDER + 1000 })
        expect((await saveNewBoard(harness, req1)).json?.file).toBe('Sleeves.board.jsonl')
        const s2 = clone(s1)
        s2.objects.push(makeCompactText('txt-2', { text: 'Step 2' }))
        const req2 = buildOpsSave(s1, s2, { id: 'id-sleeves', savedBy: 'naky' }, req1.rev, { at: T_OLDER + 2000 })
        expect((await saveBoard(harness, 'Sleeves.board.jsonl', req2)).status).toBe(200)
        setFileMtime(path.join(harness.folder, 'boards', 'Sleeves.board.jsonl'), T_OLDER + 2000)

        const sleevesBytesBefore = readBoardBytes(harness.folder, 'Sleeves.board.jsonl')
        const histBefore = await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'before delete')
        expect(histBefore).toHaveLength(2)

        // Delete at T_BASE.
        const del = await deleteBoard(harness, 'Sleeves.board.jsonl')
        expect(del.status).toBe(200)
        const binName = (del.json as { ok: true; file: string }).file

        // Advance clock 1 week and restore.
        clock.set(T_WEEK_LATER)
        const restored = await restoreBoard(harness, binName)
        expect(restored.status).toBe(200)
        expect(restored.json).toEqual({ ok: true, file: 'Sleeves.board.jsonl' })

        // File is back with exact bytes; bin is empty.
        expect(listBoardFiles(harness.folder)).toEqual(['Older.board.jsonl', 'Sleeves.board.jsonl'])
        expect(readBoardBytes(harness.folder, 'Sleeves.board.jsonl').equals(sleevesBytesBefore)).toBe(true)
        expect(listBinEntries(harness.folder, 'naky')).toEqual([])

        // List puts Sleeves first among our boards with changed === restore time, and deleted is empty.
        const listed = await listBoards(harness)
        expect(listed.status).toBe(200)
        expect(listed.json!.deleted).toEqual([])
        const rows = ownBoardRows(listed.json!.boards)
        expect(rows.map((r) => r.file)).toEqual(['Sleeves.board.jsonl', 'Older.board.jsonl'])
        expectChangedCloseTo(rows[0]!.changed, T_WEEK_LATER, 'restored Sleeves changed')

        // Earlier history lines are back verbatim (no line added by delete or restore) and replay to the file.
        const histAfter = await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'after restore')
        expect(histAfter).toEqual(histBefore)
        expect(boardStateEqual(replayHistory(histAfter, 'restored replay'), s2)).toBe(true)

        // Restored board is savable again (no longer 410 deleted).
        const s3 = clone(s2)
        s3.objects.push(makeCompactText('txt-3', { text: 'After restore' }))
        const req3 = buildOpsSave(s2, s3, { id: 'id-sleeves', savedBy: 'naky' }, req2.rev, { at: T_WEEK_LATER + 1000 })
        expect((await saveBoard(harness, 'Sleeves.board.jsonl', req3)).status).toBe(200)

        // Survives restart, and siblings + assets untouched.
        await harness.stop()
        await harness.start()
        expect(await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'after restart')).toHaveLength(3)
        expect(readBoardBytes(harness.folder, 'Older.board.jsonl').equals(olderBefore)).toBe(true)
        expectAssetsUnchanged(harness.folder, assetsBefore, 'restore row 2')
      },
    )
  })

  it('B30 / B9 (Deleting row 3): restoring "Sleeves" after making a new board called "Sleeves" restores it as "Sleeves 2.board.jsonl", keeps both histories separate, and lists both with their file names', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-restore-row3-collision-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const oldBoard = makeSampleBoard('Sleeves', 'Original sleeves')
      const reqOld = buildWholeSave(oldBoard, { id: 'id-old-sleeves', savedBy: 'naky' }, null, { at: T_OLDER })
      expect((await saveNewBoard(harness, reqOld)).json?.file).toBe('Sleeves.board.jsonl')
      const oldHistBefore = await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'old sleeves before delete')

      const del = await deleteBoard(harness, 'Sleeves.board.jsonl')
      expect(del.status).toBe(200)
      const binName = (del.json as { ok: true; file: string }).file

      // Make a brand-new board called "Sleeves" (takes Sleeves.board.jsonl).
      clock.advance(5_000)
      const newBoard = makeSampleBoard('Sleeves', 'New sleeves')
      const reqNew = buildWholeSave(newBoard, { id: 'id-new-sleeves', savedBy: 'naky' }, null, { at: clock.current() })
      expect((await saveNewBoard(harness, reqNew)).json?.file).toBe('Sleeves.board.jsonl')
      setFileMtime(path.join(harness.folder, 'boards', 'Sleeves.board.jsonl'), clock.current())
      const newBytesBefore = readBoardBytes(harness.folder, 'Sleeves.board.jsonl')
      const newHistBefore = await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'new sleeves')

      // Restore the deleted Sleeves later -> becomes "Sleeves 2.board.jsonl".
      clock.advance(5_000)
      const restored = await restoreBoard(harness, binName)
      expect(restored.status).toBe(200)
      expect(restored.json).toEqual({ ok: true, file: 'Sleeves 2.board.jsonl' })

      expect(listBoardFiles(harness.folder)).toEqual(['Sleeves 2.board.jsonl', 'Sleeves.board.jsonl'])
      expect(readBoardBytes(harness.folder, 'Sleeves.board.jsonl').equals(newBytesBefore)).toBe(true)

      const rows = ownBoardRows((await listBoards(harness)).json!.boards)
      expect(rows.map((r) => ({ file: r.file, title: r.title, id: r.id }))).toEqual([
        { file: 'Sleeves 2.board.jsonl', title: 'Sleeves', id: 'id-old-sleeves' },
        { file: 'Sleeves.board.jsonl', title: 'Sleeves', id: 'id-new-sleeves' },
      ])

      expect(await assertBoardHistoryMatchesFile(harness, 'Sleeves 2.board.jsonl', 'restored under numbered name')).toEqual(oldHistBefore)
      expect(await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'new sleeves untouched')).toEqual(newHistBefore)
    })
  })

  it('B30: restore names the file from the board’s title now (hand-renamed file, forbidden chars, empty-ish "???"), and restores an unreadable board under its own file name (numbered when taken)', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault(
      'yuriful-3b-restore-names-',
      (folder) => {
        seedBoardFile(folder, 'refs.board.jsonl', makeSampleBoard('Moodboard', 'Hand renamed'), { id: 'id-refs', savedBy: 'naky' }, T_OLDER)
        seedBoardFile(folder, 'odd.board.jsonl', makeSampleBoard('Album: rev 2?', 'Forbidden chars'), { id: 'id-odd', savedBy: 'naky' }, T_OLDER)
        seedBoardFile(folder, 'q.board.jsonl', makeSampleBoard('???', 'Emptyish'), { id: 'id-q', savedBy: 'naky' }, T_OLDER)
        seedUnreadableBoardFile(folder, 'Corrupt.board.jsonl', T_OLDER)
        seedUnreadableBoardFile(folder, 'TakenCorrupt.board.jsonl', T_OLDER)
      },
      { device: 'naky', now: clock.now },
      async (harness) => {
        const binRefs = ((await deleteBoard(harness, 'refs.board.jsonl')).json as { ok: true; file: string }).file
        clock.advance(1000)
        const binOdd = ((await deleteBoard(harness, 'odd.board.jsonl')).json as { ok: true; file: string }).file
        clock.advance(1000)
        const binQ = ((await deleteBoard(harness, 'q.board.jsonl')).json as { ok: true; file: string }).file
        clock.advance(1000)
        const binCorrupt = ((await deleteBoard(harness, 'Corrupt.board.jsonl')).json as { ok: true; file: string }).file
        clock.advance(1000)
        const binTakenCorrupt = ((await deleteBoard(harness, 'TakenCorrupt.board.jsonl')).json as { ok: true; file: string }).file

        // Another board takes TakenCorrupt.board.jsonl before restoring the unreadable one.
        seedBoardFile(harness.folder, 'TakenCorrupt.board.jsonl', makeSampleBoard('TakenCorrupt', 'New valid'), { id: 'id-tc', savedBy: 'naky' }, T_OLDER)

        clock.advance(5000)
        expect((await restoreBoard(harness, binRefs)).json).toEqual({ ok: true, file: 'Moodboard.board.jsonl' })
        expect((await restoreBoard(harness, binOdd)).json).toEqual({ ok: true, file: 'Album rev 2.board.jsonl' })
        expect((await restoreBoard(harness, binQ)).json).toEqual({ ok: true, file: 'Board.board.jsonl' })

        const rCorrupt = await restoreBoard(harness, binCorrupt)
        expect(rCorrupt.status).toBe(200)
        expect(rCorrupt.json).toEqual({ ok: true, file: 'Corrupt.board.jsonl' })

        const rTakenCorrupt = await restoreBoard(harness, binTakenCorrupt)
        expect(rTakenCorrupt.status).toBe(200)
        expect(rTakenCorrupt.json).toEqual({ ok: true, file: 'TakenCorrupt 2.board.jsonl' })

        const rows = ownBoardRows((await listBoards(harness)).json!.boards)
        expect(rows.find((r) => r.file === 'Corrupt.board.jsonl')?.state).toBe('unreadable')
        expect(rows.find((r) => r.file === 'TakenCorrupt 2.board.jsonl')?.state).toBe('unreadable')
      },
    )
  })

  it('B30 / B25 / B33: restoring when another file with the same id exists keeps both histories separate, and another computer sees the restored board again', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-restore-b25-b33-', undefined, { device: 'naky', now: clock.now }, async (naky) => {
      const m1 = makeSampleBoard('Moodboard', 'Original')
      const req1 = buildWholeSave(m1, { id: 'b25-restore-id', savedBy: 'naky' }, null, { at: T_OLDER })
      expect((await saveNewBoard(naky, req1)).json?.file).toBe('Moodboard.board.jsonl')
      const origHistBefore = await assertBoardHistoryMatchesFile(naky, 'Moodboard.board.jsonl', 'orig before delete')

      await naky.stop()
      const conflictFile = 'Conflict copy.board.jsonl'
      fs.copyFileSync(path.join(naky.folder, 'boards', 'Moodboard.board.jsonl'), path.join(naky.folder, 'boards', conflictFile))
      await naky.start()

      const conflictHistBefore = await assertBoardHistoryMatchesFile(naky, conflictFile, 'conflict init')
      const binName = ((await deleteBoard(naky, 'Moodboard.board.jsonl')).json as { ok: true; file: string }).file

      clock.advance(60_000)
      const restored = await restoreBoard(naky, binName)
      expect(restored.status).toBe(200)
      expect(restored.json).toEqual({ ok: true, file: 'Moodboard.board.jsonl' })

      expect(await assertBoardHistoryMatchesFile(naky, 'Moodboard.board.jsonl', 'orig restored')).toEqual(origHistBefore)
      expect(await assertBoardHistoryMatchesFile(naky, conflictFile, 'conflict kept')).toEqual(conflictHistBefore)
      expect(listHistoryFiles(naky.folder, 'naky')).toHaveLength(2)

      // B33: yoru sees the restored board again.
      await naky.stop()
      const yoru = await startVaultWithClock(naky.folder, { device: 'yoru', now: clock.now })
      try {
        const rows = ownBoardRows((await listBoards(yoru)).json!.boards)
        expect(rows.map((r) => r.file).sort()).toEqual([conflictFile, 'Moodboard.board.jsonl'])
      } finally {
        await yoru.stop()
      }
    })
  })

  it(
    'B30 / rules 17, W1, W2: restore refuses missing bin entries (409 conflict), bad/traversal bin names (400), held bin files (503 busy), and unwritable boards/ (507 cannot-write) without changing anything',
    async () => {
      const clock = makeManualClock(T_BASE)
      await withNamedClockVault(
        'Studio restore',
        (folder) => {
          seedBoardFile(folder, 'Sleeves.board.jsonl', makeSampleBoard('Sleeves', 'To bin'), { id: 'id-sl', savedBy: 'naky' }, T_OLDER)
          fs.writeFileSync(path.join(folder, 'Secret.board.jsonl'), serializeBoardOrThrow(makeSampleBoard('Secret', 'TOP_SECRET'), { id: 'id-sec', savedBy: 'naky' }), 'utf8')
        },
        { device: 'naky', busyWaitMs: 200, now: clock.now },
        async (harness) => {
          const binName = ((await deleteBoard(harness, 'Sleeves.board.jsonl')).json as { ok: true; file: string }).file
          const before = snapshotTree(harness.folder)

          // Missing bin entry -> 409 conflict (outside: true).
          const rMissing = await restoreBoard(harness, expectedBinFileName(T_BASE, 'NeverExisted.board.jsonl'))
          expect(rMissing.status).toBe(409)
          expect(rMissing.json).toEqual({ ok: false, error: 'conflict', outside: true })

          // Bad / path-traversal bin names -> 400 bad-request.
          const port = Number(new URL(harness.url).port)
          const headers = { Host: `127.0.0.1:${port}`, ...bearerHeaders(harness) }
          for (const badPath of [
            '/api/bin/..%2F..%2F..%2F..%2FSecret.board.jsonl/restore',
            '/api/bin/..%5CSecret.board.jsonl/restore',
            '/api/bin/sub%2Fentry.board.jsonl/restore',
            '/api/bin/not-a-board.txt/restore',
            '/api/bin/._hidden.board.jsonl/restore',
            '/api/bin/%E0%A4%A/restore',
          ]) {
            const rBad = await rawLoopbackRequest(port, badPath, 'POST', headers)
            expect(rBad.status, badPath).toBe(400)
            expect(rBad.json?.error, badPath).toBe('bad-request')
          }

          // Held bin file (EBUSY) -> 503 busy.
          const binFullPath = path.join(binDirPath(harness.folder, 'naky'), binName)
          const releaseHold = fakeHoldFileForMove(binFullPath, 'EBUSY')
          try {
            const rBusy = await restoreBoard(harness, binName)
            expect(rBusy.status).toBe(503)
            expect(rBusy.json?.error).toBe('busy')
          } finally {
            await releaseHold()
          }

          // Unwritable boards/ (EROFS and ENOSPC) -> 507 cannot-write.
          for (const [code, reason] of [
            ['EROFS', 'permission'],
            ['ENOSPC', 'full'],
          ] as const) {
            const releaseNoWrite = fakeRefuseDirMutations(path.join(harness.folder, 'boards'), code)
            try {
              const rNw = await restoreBoard(harness, binName)
              expect(rNw.status, code).toBe(507)
              expect(rNw.json, code).toEqual({
                ok: false,
                error: 'cannot-write',
                reason,
                place: 'Studio restore/boards',
                code,
              })
            } finally {
              await releaseNoWrite()
            }
          }

          expect(snapshotTree(harness.folder)).toBe(before)

          // Once restored, restoring the same bin entry a second time gets 409 conflict (outside: true).
          expect((await restoreBoard(harness, binName)).status).toBe(200)
          const afterRestore = snapshotTree(harness.folder)
          const rTwice = await restoreBoard(harness, binName)
          expect(rTwice.status).toBe(409)
          expect(rTwice.json).toEqual({ ok: false, error: 'conflict', outside: true })
          expect(snapshotTree(harness.folder)).toBe(afterRestore)
        },
      )
    },
    20_000,
  )
})

// =================================================================================================
// 9. B40: boards in the bin do not count as boards
// =================================================================================================

describe('9. B40: a folder whose only boards are in the bin has no board', () => {
  it('B40: after deleting the only board into the bin, GET /api/boards has no board rows and chooseStore offers the first copy', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-3b-b40-bin-only-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      // Save one board, then delete it into the bin.
      const only = makeSampleBoard('Only', 'Moved to bin')
      const req = buildWholeSave(only, { id: 'id-only', savedBy: 'naky' }, null, { at: T_BASE - 1000 })
      expect((await saveNewBoard(harness, req)).status).toBe(200)
      const del = await deleteBoard(harness, 'Only.board.jsonl')
      expect(del.status).toBe(200)
      const binName = (del.json as { ok: true; file: string }).file

      const listed = await listBoards(harness)
      expect(listed.status).toBe(200)
      expect(listed.json!.boards).toEqual([])
      expect(listed.json!.deleted).toEqual([{ bin: binName, title: 'Only', deleted: T_BASE }])

      // chooseStore sees no boards and runs the first copy from the browser store while keeping the bin intact.
      const browserDoc: BoardDoc = { ...createEmptyDoc(), title: 'Browser board', objects: [makeCompactText('b-txt', { text: 'From browser' })] }
      const fakeBrowserStore: BoardStore = {
        load: async () => ({ doc: browserDoc, assets: new Map(), token: { kind: 'rev', rev: 'browser-rev-1' } }),
        save: async () => {
          throw new Error('browser store must not be written')
        },
        pruneAssets: async () => {},
      }
      const vaultFetch: typeof globalThis.fetch = (input, init) => {
        const url = typeof input === 'string' && input.startsWith('/') ? `${harness.url}${input}` : input
        const headers = { ...bearerHeaders(harness), ...(init?.headers as Record<string, string> | undefined) }
        return globalThis.fetch(url, { ...init, headers })
      }
      const storageMap = new Map<string, string>()
      const fakeStorage = {
        get length() {
          return storageMap.size
        },
        clear: () => storageMap.clear(),
        getItem: (k: string) => storageMap.get(k) ?? null,
        key: (i: number) => [...storageMap.keys()][i] ?? null,
        removeItem: (k: string) => void storageMap.delete(k),
        setItem: (k: string, v: string) => void storageMap.set(k, String(v)),
      } as Storage

      const choice = await chooseStore({
        fetch: vaultFetch,
        vaultStore: (info) =>
          new HttpBoardStore({
            baseUrl: harness.url,
            token: harness.token,
            views: createViewStore(() => undefined),
            ...(typeof info.vault === 'string' && { vault: { key: info.vault, folder: info.folder } }),
          }),
        browserBoard: async () => fakeBrowserStore,
        storage: () => fakeStorage,
        now: clock.now,
      })

      expect(choice.kind).toBe('vault')
      if (choice.kind !== 'vault') return
      expect(choice.opening).toBeDefined()
      const opening = await choice.opening!(async () => {})
      expect(opening.kind).toBe('load')
      expect(listBoardFiles(harness.folder)).toEqual(['Browser board.board.jsonl'])
      expect(listBinEntries(harness.folder, 'naky')).toContain(binName)
    })
  })
})
