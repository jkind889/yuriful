// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 4 step 4c ("the file beside each board", docs/agent-canvas-slice-4-plan.md):
 * rules R8, R31 to R37, and points 1 to 8 and 10 under "Settled before the tests of 4c were written".
 *
 * Runs through the real vault server started by `vaultHarness.ts` and runs in all three shapes of
 * the recording (`OTHER_BOARDS_FILES`), so every assertion inspects its own board's files by name
 * rather than assuming `boards/` holds no other boards.
 *
 * The rule's definition of what a reading file holds: exact UTF-8 bytes of
 * `answer(folder, { command: 'read', board: '<name>.board.jsonl' })`, plus literal tests of the
 * R8 header and of a whole single-card board so that a file and a command wrong together are caught.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { snapshotFolderWithMtimes } from '../../server/readingCommand.testkit.ts'
import { answer } from '../../server/readingFolder.ts'
import { Vault } from '../../server/vault.ts'
import { readBoardFile } from '../model/boardFile.ts'
import { clone, makeCompactText, makeImage } from '../model/opsRules.testkit.ts'
import { ORDER_BOARD_ASSETS, ORDER_BOARD_FILE, orderBoardDoc } from '../model/reading/orderSurfaces.testkit.ts'
import {
  deleteBoard,
  duplicateBoard,
  expectedBinFileName,
  fakeHoldFileForMove,
  fakeRefuseRenameFrom,
  listBinEntries,
  listHistoryFiles,
  listLocalCopyFiles,
  makeManualClock,
  readHistoryIndex,
  renameBoard,
  restoreBoard,
  withClockVault,
} from './boardActions.testkit.ts'
import {
  buildOpsSave,
  buildWholeSave,
  loadBoard,
  readBoardBytes,
  saveBoard,
  saveNewBoard,
  seedAssetFile,
  seedBoardFile,
  seedNewerBoardFile,
  seedUnreadableBoardFile,
  withPreparedVault,
} from './manyBoards.testkit.ts'
import {
  expectReadingMatchesCommand,
  expectedReading,
  keepCopyByHand,
  listOwnMdFiles,
  listStrayTempFiles,
  makeColumnBoard,
  mdFilesNaming,
  placeMdByHand,
  prepareReadingFileState,
  readingFilePath,
  setPastMtime,
  UTF8_BOM,
  yurifulOpeningLine,
} from './readingFiles.testkit.ts'
import type { ReadingFileState } from './readingFiles.testkit.ts'
import { startVault } from './testing/vaultHarness.ts'
import {
  createTempVaultDir,
  fakeHoldByRefusingRename,
  makeAsset,
  removeDirQuietly,
  withVault,
} from './vaultRules.testkit.ts'

const T_BASE = Date.UTC(2026, 11, 7, 14, 0, 0)
const IMG_COVER = makeAsset('aaaa1111bbbb2222cccc3333dddd4444', 'cover.png', 'image/png', 1, 64)
const IMG_MISSING = makeAsset('eeee5555ffff6666aaaa7777bbbb8888', 'missing.png', 'image/png', 2, 64)

const ALL_NON_HELD_STATES: readonly ReadingFileState[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
const NON_YURIFUL_STATES: readonly ReadingFileState[] = ['e', 'f', 'g']
const OVERWRITABLE_STATES: readonly ReadingFileState[] = ['a', 'c', 'd', 'h']

// =================================================================================================
// 0. Literal reading-file tests (R8 to R11, R31)
// =================================================================================================

describe('0. Literal reading-file format (R8 to R11, R31)', () => {
  it('R8, R11, R31: a board with a title, one text, and no frame produces the exact literal reading file (no BOM, LF only, trailing LF)', async () => {
    await withVault('yuriful-4c-literal-whole-', { device: 'naky' }, async (harness) => {
      const board = makeColumnBoard('Morning notes', ['Warm grain on the sleeve.'], { noteIdPrefix: 'txt-morning' })
      const req = buildWholeSave(board, { id: 'id-morning', savedBy: 'naky' }, null, { at: T_BASE })
      const saved = await saveNewBoard(harness, req)
      expect(saved.status).toBe(200)
      expect(saved.json).toEqual({ ok: true, rev: req.rev, file: 'Morning notes.board.jsonl' })

      const expectedLiteral = [
        '<!-- Written by Yuriful from "Morning notes.board.jsonl". Changes made to this file are not read. -->',
        '',
        '# Morning notes',
        '',
        'Warm grain on the sleeve.',
        '^txt-morning-1',
        '',
      ].join('\n')

      const mdPath = readingFilePath(harness.folder, 'Morning notes.board.jsonl')
      expect(fs.existsSync(mdPath)).toBe(true)
      const raw = fs.readFileSync(mdPath)
      expect(raw.subarray(0, 3).equals(UTF8_BOM)).toBe(false)
      expect(raw.includes(0x0d)).toBe(false)
      expect(raw.toString('utf8')).toBe(expectedLiteral)
      expect(raw.equals(Buffer.from(expectedLiteral, 'utf8'))).toBe(true)

      // Also matches what `answer(read)` gives.
      expect(await expectedReading(harness.folder, 'Morning notes.board.jsonl')).toBe(expectedLiteral)
    })
  })

  it('R8, R31: opening lines of a reading file are literally the Yuriful comment, an empty line, and # <title>, matching answer(read)', async () => {
    await withPreparedVault(
      'yuriful-4c-literal-head-',
      (folder) => {
        seedAssetFile(folder, IMG_COVER)
        fs.mkdirSync(path.join(folder, 'boards'), { recursive: true })
      },
      { device: 'naky' },
      async (harness) => {
        const board = makeColumnBoard('Blonde review', ['No title on the front', 'Quiet orange'], {
          frameName: 'Sleeves',
          assetIds: [IMG_COVER.id],
        })
        const req = buildWholeSave(board, { id: 'id-blonde', savedBy: 'naky' }, null, { at: T_BASE })
        const saved = await saveNewBoard(harness, req)
        expect(saved.status).toBe(200)
        expect(saved.json).toEqual({ ok: true, rev: req.rev, file: 'Blonde review.board.jsonl' })

        const text = await expectReadingMatchesCommand(harness.folder, 'Blonde review.board.jsonl', 'framed board')
        const lines = text.split('\n')
        expect(lines[0]).toBe(
          '<!-- Written by Yuriful from "Blonde review.board.jsonl". Changes made to this file are not read. -->',
        )
        expect(lines[1]).toBe('')
        expect(lines[2]).toBe('# Blonde review')
      },
    )
  })
})

// =================================================================================================
// 1. Event 1: A save that is written and changes the Markdown (R31, R32, R34, R37, points 1–5, 10)
// =================================================================================================

describe('1. Written save that changes the Markdown (R31, R32, R34, R37, points 1–5, 10)', () => {
  for (const state of OVERWRITABLE_STATES) {
    it(`R31, R37, points 1, 2, 4, 10: a written save puts state "${state}" right before the answer arrives`, async () => {
      await withVault(`yuriful-4c-save-${state}-`, { device: 'naky' }, async (harness) => {
        const b1 = makeColumnBoard('Studio', ['First draft'])
        const req1 = buildWholeSave(b1, { id: `id-save-${state}`, savedBy: 'naky' }, null, { at: T_BASE })
        const created = await saveNewBoard(harness, req1)
        expect(created.status).toBe(200)
        const file = 'Studio.board.jsonl'

        await prepareReadingFileState(harness.folder, file, state)

        const b2 = makeColumnBoard('Studio', ['Second draft', 'Added card'])
        const req2 = buildOpsSave(b1, b2, { id: `id-save-${state}`, savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
        const saved = await saveBoard(harness, file, req2)
        expect(saved.status).toBe(200)
        expect(saved.json).toEqual({ ok: true, rev: req2.rev, file })

        // Immediately after the promise settles (point 4, point 10): no waiting or polling.
        await expectReadingMatchesCommand(harness.folder, file, `after save from state ${state}`)
        expect(listStrayTempFiles(harness.folder)).toEqual([])
      })
    })
  }

  for (const state of NON_YURIFUL_STATES) {
    it(`R34, point 1, point 2: a written save leaves non-Yuriful state "${state}" byte-for-byte and entry-for-entry untouched and still answers ok`, async () => {
      // Passes before 4c exists; catches an implementation that overwrites a person's notes, treats
      // an empty file or directory as Yuriful's, or fails the save when the .md path is occupied.
      await withVault(`yuriful-4c-save-r34-${state}-`, { device: 'naky' }, async (harness) => {
        const b1 = makeColumnBoard('Journal', ['Board version 1'])
        const req1 = buildWholeSave(b1, { id: `id-r34-${state}`, savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        const file = 'Journal.board.jsonl'

        const { mdPath, snapshotBefore } = await prepareReadingFileState(harness.folder, file, state)

        const b2 = makeColumnBoard('Journal', ['Board version 2'])
        const req2 = buildWholeSave(b2, { id: `id-r34-${state}`, savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
        const saved = await saveBoard(harness, file, req2)
        expect(saved.status).toBe(200)
        expect(saved.json).toEqual({ ok: true, rev: req2.rev, file })

        expect(snapshotFolderWithMtimes(mdPath)).toBe(snapshotBefore)
        expect(listStrayTempFiles(harness.folder)).toEqual([])
        // The command still reads the updated board (R34).
        const readText = await expectedReading(harness.folder, file)
        expect(readText).toContain('Board version 2')
      })
    })
  }

  it('R34, point 1: a .md file that has the Yuriful comment on line 2 (not at the start) is not Yuriful’s and is left untouched on save', async () => {
    // Passes before 4c exists; catches an implementation that uses `.includes(...)` instead of checking the start of the file.
    await withVault('yuriful-4c-save-line2-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Notes', ['First'])
      const req1 = buildWholeSave(b1, { id: 'id-line2', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'Notes.board.jsonl'
      const mdPath = readingFilePath(harness.folder, file)
      fs.writeFileSync(mdPath, `My heading first\n${yurifulOpeningLine(file)}\n`, 'utf8')
      setPastMtime(mdPath)
      const snapshotBefore = snapshotFolderWithMtimes(mdPath)

      const b2 = makeColumnBoard('Notes', ['Second'])
      const req2 = buildWholeSave(b2, { id: 'id-line2', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      const saved = await saveBoard(harness, file, req2)
      expect(saved.status).toBe(200)
      expect(saved.json).toEqual({ ok: true, rev: req2.rev, file })
      expect(snapshotFolderWithMtimes(mdPath)).toBe(snapshotBefore)
    })
  })

  it('R34, point 1: creating a new board when states e, f, or g already sit at boards/<name>.md succeeds and leaves them untouched', async () => {
    // Passes before 4c exists; catches an implementation that writes a new board's reading file without checking R34 first.
    for (const state of NON_YURIFUL_STATES) {
      await withPreparedVault(
        `yuriful-4c-new-r34-${state}-`,
        async (folder) => {
          await prepareReadingFileState(folder, 'Drafts.board.jsonl', state)
        },
        { device: 'naky' },
        async (harness) => {
          const mdPath = readingFilePath(harness.folder, 'Drafts.board.jsonl')
          const snapshotBefore = snapshotFolderWithMtimes(mdPath)

          const board = makeColumnBoard('Drafts', ['New board beside user file'])
          const req = buildWholeSave(board, { id: `id-new-${state}`, savedBy: 'naky' }, null, { at: T_BASE })
          const saved = await saveNewBoard(harness, req)
          expect(saved.status).toBe(200)
          expect(saved.json).toEqual({ ok: true, rev: req.rev, file: 'Drafts.board.jsonl' })
          expect(snapshotFolderWithMtimes(mdPath)).toBe(snapshotBefore)
        },
      )
    }
  })

  it('R32, point 3, point 5: state "i" (held reading file) returns the exact same save answer field-for-field, leaves the file as it was, and the next written save after release puts it right', async () => {
    await withVault('yuriful-4c-save-held-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Held', ['Version 1'])
      const req1 = buildWholeSave(b1, { id: 'id-held', savedBy: 'naky' }, null, { at: T_BASE })
      const res1 = await saveNewBoard(harness, req1)
      expect(res1.status).toBe(200)
      const file = 'Held.board.jsonl'
      const mdPath = readingFilePath(harness.folder, file)
      await expectReadingMatchesCommand(harness.folder, file, 'initial save')

      // Reference unheld save shape for field-for-field comparison.
      const bRef = makeColumnBoard('Held', ['Version 1b'])
      const reqRef = buildWholeSave(bRef, { id: 'id-held', savedBy: 'naky' }, req1.rev, { at: T_BASE + 500 })
      const unheldRes = await saveBoard(harness, file, reqRef)
      expect(unheldRes.status).toBe(200)
      await expectReadingMatchesCommand(harness.folder, file, 'after unheld reference save')

      setPastMtime(mdPath)
      const snapshotWhileHeld = snapshotFolderWithMtimes(mdPath)

      const releaseHold = fakeHoldByRefusingRename(mdPath)
      const b2 = makeColumnBoard('Held', ['Version 2 while md held'])
      const req2 = buildWholeSave(b2, { id: 'id-held', savedBy: 'naky' }, reqRef.rev, { at: T_BASE + 1000 })
      try {
        const heldRes = await saveBoard(harness, file, req2)
        expect(heldRes.status).toBe(unheldRes.status)
        expect(heldRes.json).toEqual({ ok: true, rev: req2.rev, file })
        expect(Object.keys(heldRes.json!).sort()).toEqual(Object.keys(unheldRes.json!).sort())
        expect(snapshotFolderWithMtimes(mdPath)).toBe(snapshotWhileHeld)
      } finally {
        await releaseHold()
      }

      // After releasing the hold, the next written save puts the reading file right.
      const b3 = makeColumnBoard('Held', ['Version 3 after release'])
      const req3 = buildWholeSave(b3, { id: 'id-held', savedBy: 'naky' }, req2.rev, { at: T_BASE + 2000 })
      const afterRelease = await saveBoard(harness, file, req3)
      expect(afterRelease.status).toBe(200)
      expect(afterRelease.json).toEqual({ ok: true, rev: req3.rev, file })
      await expectReadingMatchesCommand(harness.folder, file, 'after release and next save')
      expect(listStrayTempFiles(harness.folder)).toEqual([])
    })
  })
})

// =================================================================================================
// 2. Event 2: A written save that leaves the Markdown the same (R31, point 2)
// =================================================================================================

describe('2. Written save that leaves the Markdown unchanged (R31, point 2)', () => {
  it('R31, point 2: moving a card sideways in a single column writes the board but does not rewrite a reading file that is already right (state b), verified by mtime', async () => {
    await withVault('yuriful-4c-same-md-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Column', ['Top card', 'Bottom card'])
      const req1 = buildWholeSave(b1, { id: 'id-col', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'Column.board.jsonl'
      const mdPath = readingFilePath(harness.folder, file)
      const textBefore = await expectReadingMatchesCommand(harness.folder, file, 'initial save')
      const bytesBefore = fs.readFileSync(mdPath)
      const mtimeBefore = setPastMtime(mdPath)

      // Move card 1 sideways (left: 40 -> 120): order in the vertical column cannot change, Markdown is identical.
      const b2 = clone(b1)
      b2.objects[0]!.left += 80
      const req2 = buildOpsSave(b1, b2, { id: 'id-col', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      expect(req2.rev).not.toBe(req1.rev)

      const res2 = await saveBoard(harness, file, req2)
      expect(res2.status).toBe(200)
      expect(res2.json).toEqual({ ok: true, rev: req2.rev, file })

      expect(await expectedReading(harness.folder, file)).toBe(textBefore)
      expect(fs.readFileSync(mdPath).equals(bytesBefore)).toBe(true)
      expect(fs.statSync(mdPath).mtimeMs).toBe(mtimeBefore)

      // Converse check: if the reading file is stale (state c) before another sideways move, it IS put right.
      await prepareReadingFileState(harness.folder, file, 'c')
      const b3 = clone(b2)
      b3.objects[0]!.left += 40
      const req3 = buildOpsSave(b2, b3, { id: 'id-col', savedBy: 'naky' }, req2.rev, { at: T_BASE + 2000 })
      const res3 = await saveBoard(harness, file, req3)
      expect(res3.status).toBe(200)
      await expectReadingMatchesCommand(harness.folder, file, 'sideways move mends stale state c')
    })
  })
})

// =================================================================================================
// 3. Event 3: No-op saves and refused saves leave every state untouched (point 4)
// =================================================================================================

describe('3. No-op and refused saves leave every reading-file state untouched (point 4)', () => {
  it('point 4: a save that writes nothing (same revision already on disk) leaves every state (a through h) untouched, including c and d', async () => {
    // Passes before 4c exists; catches an implementation that runs "put reading file right" on a no-op save.
    await withVault('yuriful-4c-noop-save-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Steady', ['Unchanged note'])
      const req1 = buildWholeSave(b1, { id: 'id-steady', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'Steady.board.jsonl'
      const rightText = await expectedReading(harness.folder, file)

      for (const state of ALL_NON_HELD_STATES) {
        const { mdPath, snapshotBefore } = await prepareReadingFileState(harness.folder, file, state, { rightText })

        // Re-sending the exact current revision writes nothing (rule 19).
        const noopReq = buildWholeSave(b1, { id: 'id-steady', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
        const res = await saveBoard(harness, file, noopReq)
        expect(res.status, `state ${state}: no-op save status`).toBe(200)
        expect(res.json, `state ${state}: no-op save answer`).toEqual({ ok: true, rev: req1.rev, file })
        expect(snapshotFolderWithMtimes(mdPath), `state ${state}: unchanged after no-op save`).toBe(snapshotBefore)

        // Same-title rename route also writes nothing (B23) and must leave the reading file untouched.
        const noopRename = await renameBoard(harness, file, { title: 'Steady' })
        expect(noopRename.status, `state ${state}: no-op rename status`).toBe(200)
        expect(noopRename.json, `state ${state}: no-op rename answer`).toEqual({ ok: true, file })
        expect(snapshotFolderWithMtimes(mdPath), `state ${state}: unchanged after no-op rename`).toBe(snapshotBefore)
      }
    })
  })

  it('point 4: a refused save (conflict, or board naming an image missing from assets/) leaves every state (a through h) untouched, including c and d', async () => {
    // Passes before 4c exists; catches an implementation that touches reading files before checking conflicts or missing assets.
    await withVault('yuriful-4c-refused-save-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Protected', ['Original note'])
      const req1 = buildWholeSave(b1, { id: 'id-prot', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'Protected.board.jsonl'
      const rightText = await expectedReading(harness.folder, file)

      const staleBase = '0'.repeat(64)
      const bConflict = makeColumnBoard('Protected', ['Conflicting edit'])
      const reqConflict = buildWholeSave(bConflict, { id: 'id-prot', savedBy: 'naky' }, staleBase, { at: T_BASE + 1000 })

      const bMissingImg = clone(b1)
      bMissingImg.objects.push(makeImage('img-missing', { assetId: IMG_MISSING.id, left: 40, top: 360 }))
      const reqMissingImg = buildWholeSave(bMissingImg, { id: 'id-prot', savedBy: 'naky' }, req1.rev, { at: T_BASE + 2000 })

      for (const state of ALL_NON_HELD_STATES) {
        const { mdPath, snapshotBefore } = await prepareReadingFileState(harness.folder, file, state, { rightText })

        const resConflict = await saveBoard(harness, file, reqConflict)
        expect(resConflict.status, `state ${state}: conflict status`).toBe(409)
        expect(resConflict.json?.error, `state ${state}: conflict error`).toBe('conflict')
        expect(snapshotFolderWithMtimes(mdPath), `state ${state}: unchanged after conflict`).toBe(snapshotBefore)

        const resMissing = await saveBoard(harness, file, reqMissingImg)
        expect(resMissing.status, `state ${state}: missing image status`).toBe(422)
        expect(resMissing.json?.error, `state ${state}: missing image error`).toBe('missing')
        expect(snapshotFolderWithMtimes(mdPath), `state ${state}: unchanged after missing image`).toBe(snapshotBefore)
      }
    })
  })
})

// =================================================================================================
// 4. Event 4: Reading file is in place before the answer settles (point 4, point 10)
// =================================================================================================

describe('4. Reading file is in place before the answer settles (point 4, point 10)', () => {
  it('point 4, point 10: save, load, rename, duplicate, restore, and Vault.open each have the reading file on disk the instant their promise settles', async () => {
    const folder = createTempVaultDir('yuriful-4c-sync-')
    let vault: Vault | undefined
    try {
      seedBoardFile(folder, 'Preloaded.board.jsonl', makeColumnBoard('Preloaded', ['Ready at start']), {
        id: 'id-pre',
        savedBy: 'elsewhere',
      })
      // Vault.open settles only after the start's pass (point 10).
      vault = await Vault.open(folder, { device: 'naky' })
      expect(fs.existsSync(readingFilePath(folder, 'Preloaded.board.jsonl'))).toBe(true)
      await expectReadingMatchesCommand(folder, 'Preloaded.board.jsonl', 'immediately after Vault.open')
      vault.close()
      vault = undefined

      const harness = await startVault(folder, { device: 'naky' })
      try {
        // Save (new board)
        const b1 = makeColumnBoard('Fresh', ['Line one'])
        const req1 = buildWholeSave(b1, { id: 'id-fresh', savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        expect(fs.existsSync(readingFilePath(folder, 'Fresh.board.jsonl'))).toBe(true)
        await expectReadingMatchesCommand(folder, 'Fresh.board.jsonl', 'immediately after saveNewBoard')

        // Load (after deleting reading file)
        fs.rmSync(readingFilePath(folder, 'Fresh.board.jsonl'))
        expect((await loadBoard(harness, 'Fresh.board.jsonl')).status).toBe(200)
        expect(fs.existsSync(readingFilePath(folder, 'Fresh.board.jsonl'))).toBe(true)
        await expectReadingMatchesCommand(folder, 'Fresh.board.jsonl', 'immediately after loadBoard')

        // Rename
        const renamed = await renameBoard(harness, 'Fresh.board.jsonl', { title: 'Renamed' })
        expect(renamed.status).toBe(200)
        expect(fs.existsSync(readingFilePath(folder, 'Renamed.board.jsonl'))).toBe(true)
        expect(fs.existsSync(readingFilePath(folder, 'Fresh.board.jsonl'))).toBe(false)
        await expectReadingMatchesCommand(folder, 'Renamed.board.jsonl', 'immediately after renameBoard')

        // Duplicate
        const dup = await duplicateBoard(harness, 'Renamed.board.jsonl')
        expect(dup.status).toBe(200)
        expect(fs.existsSync(readingFilePath(folder, 'Renamed copy.board.jsonl'))).toBe(true)
        await expectReadingMatchesCommand(folder, 'Renamed copy.board.jsonl', 'immediately after duplicateBoard')

        // Delete & Restore
        const del = await deleteBoard(harness, 'Renamed copy.board.jsonl')
        expect(del.status).toBe(200)
        expect(fs.existsSync(readingFilePath(folder, 'Renamed copy.board.jsonl'))).toBe(false)

        const restored = await restoreBoard(harness, del.json!.file as string)
        expect(restored.status).toBe(200)
        expect(fs.existsSync(readingFilePath(folder, 'Renamed copy.board.jsonl'))).toBe(true)
        await expectReadingMatchesCommand(folder, 'Renamed copy.board.jsonl', 'immediately after restoreBoard')
      } finally {
        await harness.stop()
      }
    } finally {
      vault?.close()
      removeDirQuietly(folder)
    }
  })
})

// =================================================================================================
// 5. Event 5: Title changes & rename route (B20, B21, R34, R35, point 6)
// =================================================================================================

describe('5. Save changing title and the rename route (B20, B21, R34, R35, point 6)', () => {
  it('R35, B20, point 6: a save that changes the title writes the new reading file, removes Yuriful’s old one, and handles case-only renames', async () => {
    await withVault('yuriful-4c-save-rename-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Moodboard', ['Initial note'])
      const req1 = buildWholeSave(b1, { id: 'id-ren', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).json).toEqual({ ok: true, rev: req1.rev, file: 'Moodboard.board.jsonl' })
      await expectReadingMatchesCommand(harness.folder, 'Moodboard.board.jsonl', 'before title change')

      // Rename Moodboard -> "Album: rev 2?" -> Album rev 2.board.jsonl
      const b2 = clone(b1)
      b2.title = 'Album: rev 2?'
      const req2 = buildOpsSave(b1, b2, { id: 'id-ren', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      const res2 = await saveBoard(harness, 'Moodboard.board.jsonl', req2)
      expect(res2.status).toBe(200)
      expect(res2.json).toEqual({ ok: true, rev: req2.rev, file: 'Album rev 2.board.jsonl' })

      expect(fs.existsSync(readingFilePath(harness.folder, 'Moodboard.board.jsonl'))).toBe(false)
      const md2 = await expectReadingMatchesCommand(harness.folder, 'Album rev 2.board.jsonl', 'after title change')
      expect(md2.split('\n')[0]).toBe(yurifulOpeningLine('Album rev 2.board.jsonl'))

      // Case-only rename: "Album rev 2" -> "album rev 2" -> check exact directory entry (NTFS-safe).
      const b3 = clone(b2)
      b3.title = 'album rev 2'
      const req3 = buildWholeSave(b3, { id: 'id-ren', savedBy: 'naky' }, req2.rev, { at: T_BASE + 2000 })
      const res3 = await saveBoard(harness, 'Album rev 2.board.jsonl', req3)
      expect(res3.status).toBe(200)
      expect(res3.json).toEqual({ ok: true, rev: req3.rev, file: 'album rev 2.board.jsonl' })

      expect(listOwnMdFiles(harness.folder)).toEqual(['album rev 2.md'])
      const md3 = await expectReadingMatchesCommand(harness.folder, 'album rev 2.board.jsonl', 'after case-only rename')
      expect(md3.split('\n')[0]).toBe(yurifulOpeningLine('album rev 2.board.jsonl'))
    })
  })

  it('R34, R35, point 6 (save): non-Yuriful file under old name stays; non-Yuriful file under new name stays with no extra reading file; left-over Yuriful file under new name is replaced', async () => {
    await withVault('yuriful-4c-save-rename-cases-', { device: 'naky' }, async (harness) => {
      // Case A: old name holds non-Yuriful state e -> old stays unchanged, new reading file is written right.
      const a1 = makeColumnBoard('Old User File', ['Card A'])
      const reqA1 = buildWholeSave(a1, { id: 'id-case-a', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, reqA1)).status).toBe(200)
      const oldUser = await prepareReadingFileState(harness.folder, 'Old User File.board.jsonl', 'e')

      const a2 = clone(a1)
      a2.title = 'New Clean Name'
      const reqA2 = buildWholeSave(a2, { id: 'id-case-a', savedBy: 'naky' }, reqA1.rev, { at: T_BASE + 1000 })
      const resA2 = await saveBoard(harness, 'Old User File.board.jsonl', reqA2)
      expect(resA2.status).toBe(200)
      expect(resA2.json).toEqual({ ok: true, rev: reqA2.rev, file: 'New Clean Name.board.jsonl' })
      expect(snapshotFolderWithMtimes(oldUser.mdPath)).toBe(oldUser.snapshotBefore)
      await expectReadingMatchesCommand(harness.folder, 'New Clean Name.board.jsonl', 'case A new reading file')

      // Case B: new name already holds non-Yuriful state e -> old Yuriful file removed, new user file stays, no other reading file appears.
      const newUser = await prepareReadingFileState(harness.folder, 'Taken By User.board.jsonl', 'e')
      const a3 = clone(a2)
      a3.title = 'Taken By User'
      const reqA3 = buildWholeSave(a3, { id: 'id-case-a', savedBy: 'naky' }, reqA2.rev, { at: T_BASE + 2000 })
      const resA3 = await saveBoard(harness, 'New Clean Name.board.jsonl', reqA3)
      expect(resA3.status).toBe(200)
      expect(resA3.json).toEqual({ ok: true, rev: reqA3.rev, file: 'Taken By User.board.jsonl' })
      expect(fs.existsSync(readingFilePath(harness.folder, 'New Clean Name.board.jsonl'))).toBe(false)
      expect(snapshotFolderWithMtimes(newUser.mdPath)).toBe(newUser.snapshotBefore)
      // Only the two user-owned .md files exist among our own .md files (no extra reading file like "Taken By User 2.md").
      expect(listOwnMdFiles(harness.folder)).toEqual(['Old User File.md', 'Taken By User.md'])

      // Case C: new name already holds a left-over Yuriful reading file -> replaced by the right one.
      await prepareReadingFileState(harness.folder, 'Leftover Target.board.jsonl', 'c')
      const a4 = clone(a3)
      a4.title = 'Leftover Target'
      const reqA4 = buildWholeSave(a4, { id: 'id-case-a', savedBy: 'naky' }, reqA3.rev, { at: T_BASE + 3000 })
      const resA4 = await saveBoard(harness, 'Taken By User.board.jsonl', reqA4)
      expect(resA4.status).toBe(200)
      expect(resA4.json).toEqual({ ok: true, rev: reqA4.rev, file: 'Leftover Target.board.jsonl' })
      expect(snapshotFolderWithMtimes(newUser.mdPath)).toBe(newUser.snapshotBefore)
      await expectReadingMatchesCommand(harness.folder, 'Leftover Target.board.jsonl', 'case C replaced leftover')
    })
  })

  it('R34, R35, B23, point 6 (rename route): rename route removes Yuriful’s old file, respects non-Yuriful old/new files, and replaces a left-over Yuriful file at the new name', async () => {
    await withVault('yuriful-4c-rename-route-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Alpha', ['Note on Alpha'])
      const req1 = buildWholeSave(b1, { id: 'id-r-route', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      await expectReadingMatchesCommand(harness.folder, 'Alpha.board.jsonl', 'initial Alpha')

      // 1. Plain rename: Alpha -> Beta (Yuriful's Alpha.md removed, Beta.md written right).
      const r1 = await renameBoard(harness, 'Alpha.board.jsonl', { title: 'Beta' })
      expect(r1.status).toBe(200)
      expect(r1.json).toEqual({ ok: true, file: 'Beta.board.jsonl' })
      expect(fs.existsSync(readingFilePath(harness.folder, 'Alpha.board.jsonl'))).toBe(false)
      await expectReadingMatchesCommand(harness.folder, 'Beta.board.jsonl', 'rename route Beta')

      // 2. Old name is non-Yuriful (state e), new name has a left-over Yuriful file (state c).
      const oldUser = await prepareReadingFileState(harness.folder, 'Beta.board.jsonl', 'e')
      await prepareReadingFileState(harness.folder, 'Gamma.board.jsonl', 'c')
      const r2 = await renameBoard(harness, 'Beta.board.jsonl', { title: 'Gamma' })
      expect(r2.status).toBe(200)
      expect(r2.json).toEqual({ ok: true, file: 'Gamma.board.jsonl' })
      expect(snapshotFolderWithMtimes(oldUser.mdPath)).toBe(oldUser.snapshotBefore)
      await expectReadingMatchesCommand(harness.folder, 'Gamma.board.jsonl', 'rename route replaced leftover Gamma')

      // 3. New name is non-Yuriful (state e): old Yuriful Gamma.md removed, new user Delta.md untouched, no other reading file created.
      const newUser = await prepareReadingFileState(harness.folder, 'Delta.board.jsonl', 'e')
      const r3 = await renameBoard(harness, 'Gamma.board.jsonl', { title: 'Delta' })
      expect(r3.status).toBe(200)
      expect(r3.json).toEqual({ ok: true, file: 'Delta.board.jsonl' })
      expect(fs.existsSync(readingFilePath(harness.folder, 'Gamma.board.jsonl'))).toBe(false)
      expect(snapshotFolderWithMtimes(newUser.mdPath)).toBe(newUser.snapshotBefore)
      expect(listOwnMdFiles(harness.folder)).toEqual(['Beta.md', 'Delta.md'])
    })
  })

  it('R32, R35, point 5, point 7 (rename route): a held old reading file does not fail rename, the new reading file is written right, and the next start removes the left-over old file', async () => {
    await withVault('yuriful-4c-rename-held-md-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Origin', ['Held md on rename'])
      const req1 = buildWholeSave(b1, { id: 'id-held-ren', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const oldMd = readingFilePath(harness.folder, 'Origin.board.jsonl')
      await expectReadingMatchesCommand(harness.folder, 'Origin.board.jsonl', 'initial Origin')

      const release = fakeHoldFileForMove(oldMd, 'EBUSY')
      try {
        const renamed = await renameBoard(harness, 'Origin.board.jsonl', { title: 'Moved' })
        expect(renamed.status).toBe(200)
        expect(renamed.json).toEqual({ ok: true, file: 'Moved.board.jsonl' })
        expect(fs.existsSync(oldMd)).toBe(true)
        await expectReadingMatchesCommand(harness.folder, 'Moved.board.jsonl', 'new reading file after held old md')
      } finally {
        await release()
      }

      // Next start removes the left-over Origin.md (point 7).
      await harness.stop()
      await harness.start()
      expect(fs.existsSync(oldMd)).toBe(false)
      await expectReadingMatchesCommand(harness.folder, 'Moved.board.jsonl', 'Moved.md after restart')
    })
  })

  it('R35, B21, point 6: when the board file’s own rename cannot be made (save and rename route), the reading file under the old name is put right and none appears under the new name', async () => {
    await withVault('yuriful-4c-b21-', { device: 'naky' }, async (harness) => {
      // Part 1: save changing title when board rename fails (B21).
      const b1 = makeColumnBoard('Moodboard', ['Before B21'])
      const req1 = buildWholeSave(b1, { id: 'id-b21-save', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)

      const releaseSaveRename = fakeRefuseRenameFrom(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'), 'EBUSY')
      const b2 = clone(b1)
      b2.title = 'Album'
      const req2 = buildWholeSave(b2, { id: 'id-b21-save', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      try {
        const res2 = await saveBoard(harness, 'Moodboard.board.jsonl', req2)
        expect(res2.status).toBe(200)
        expect(res2.json).toEqual({ ok: true, rev: req2.rev, file: 'Moodboard.board.jsonl' })
      } finally {
        await releaseSaveRename()
      }

      const mdAfterB21 = await expectReadingMatchesCommand(harness.folder, 'Moodboard.board.jsonl', 'save B21 old name')
      expect(mdAfterB21).toContain('# Album')
      expect(mdAfterB21.split('\n')[0]).toBe(yurifulOpeningLine('Moodboard.board.jsonl'))
      expect(fs.existsSync(readingFilePath(harness.folder, 'Album.board.jsonl'))).toBe(false)

      // Once released, the next save completes the rename and moves the reading file.
      const b3 = clone(b2)
      b3.objects.push(makeCompactText('txt-col-2', { text: 'After release', left: 40, top: 360, width: 240 }))
      const req3 = buildOpsSave(b2, b3, { id: 'id-b21-save', savedBy: 'naky' }, req2.rev, { at: T_BASE + 2000 })
      const res3 = await saveBoard(harness, 'Moodboard.board.jsonl', req3)
      expect(res3.status).toBe(200)
      expect(res3.json).toEqual({ ok: true, rev: req3.rev, file: 'Album.board.jsonl' })
      expect(fs.existsSync(readingFilePath(harness.folder, 'Moodboard.board.jsonl'))).toBe(false)
      await expectReadingMatchesCommand(harness.folder, 'Album.board.jsonl', 'save B21 recovered')

      // Part 2: rename route when board rename fails (B21).
      const releaseRouteRename = fakeRefuseRenameFrom(path.join(harness.folder, 'boards', 'Album.board.jsonl'), 'EBUSY')
      try {
        const resRoute = await renameBoard(harness, 'Album.board.jsonl', { title: 'Sleeves' })
        expect(resRoute.status).toBe(200)
        expect(resRoute.json).toEqual({ ok: true, file: 'Album.board.jsonl' })
      } finally {
        await releaseRouteRename()
      }

      const mdAfterRouteB21 = await expectReadingMatchesCommand(harness.folder, 'Album.board.jsonl', 'rename route B21')
      expect(mdAfterRouteB21).toContain('# Sleeves')
      expect(mdAfterRouteB21.split('\n')[0]).toBe(yurifulOpeningLine('Album.board.jsonl'))
      expect(fs.existsSync(readingFilePath(harness.folder, 'Sleeves.board.jsonl'))).toBe(false)
    })
  })
})

// =================================================================================================
// 6. Event 6: Delete (R32, R34, R35, points 5, 6, 7)
// =================================================================================================

describe('6. Delete (R32, R34, R35, points 5, 6, 7)', () => {
  it('R35, point 6: deleting a board removes Yuriful’s reading file and puts no .md in the bin', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-4c-del-yuriful-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const b1 = makeColumnBoard('Sleeves', ['Will be deleted'])
      const req1 = buildWholeSave(b1, { id: 'id-del-1', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      await expectReadingMatchesCommand(harness.folder, 'Sleeves.board.jsonl', 'before delete')

      const del = await deleteBoard(harness, 'Sleeves.board.jsonl')
      expect(del.status).toBe(200)
      expect(del.json).toEqual({ ok: true, file: expectedBinFileName(T_BASE, 'Sleeves.board.jsonl') })

      expect(fs.existsSync(readingFilePath(harness.folder, 'Sleeves.board.jsonl'))).toBe(false)
      expect(listBinEntries(harness.folder, 'naky').some((name) => name.endsWith('.md'))).toBe(false)
    })
  })

  it('R34, R35, point 6: deleting a board whose .md is not Yuriful’s (states e, f, g) leaves that .md untouched and puts no .md in the bin', async () => {
    // Passes before 4c exists; catches an implementation that deletes boards/<name>.md without checking R34.
    for (const state of NON_YURIFUL_STATES) {
      await withVault(`yuriful-4c-del-r34-${state}-`, { device: 'naky' }, async (harness) => {
        const b1 = makeColumnBoard('KeepNotes', ['Board to delete'])
        const req1 = buildWholeSave(b1, { id: `id-del-r34-${state}`, savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        const { mdPath, snapshotBefore } = await prepareReadingFileState(harness.folder, 'KeepNotes.board.jsonl', state)

        const del = await deleteBoard(harness, 'KeepNotes.board.jsonl')
        expect(del.status).toBe(200)
        expect(del.json?.ok).toBe(true)
        expect(snapshotFolderWithMtimes(mdPath)).toBe(snapshotBefore)
        expect(listBinEntries(harness.folder, 'naky').some((name) => name.endsWith('.md'))).toBe(false)
      })
    }
  })

  it('R32, point 5, point 7: a held reading file that cannot be removed does not change delete’s answer field-for-field, and is gone after the next start', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-4c-del-held-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      // Reference unheld delete for exact answer shape comparison.
      const bRef = makeColumnBoard('RefDel', ['Ref'])
      const reqRef = buildWholeSave(bRef, { id: 'id-del-ref', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, reqRef)).status).toBe(200)
      const unheldDel = await deleteBoard(harness, 'RefDel.board.jsonl')
      expect(unheldDel.status).toBe(200)

      clock.advance(5000)
      const bHeld = makeColumnBoard('HeldDel', ['Held md on delete'])
      const reqHeld = buildWholeSave(bHeld, { id: 'id-del-held', savedBy: 'naky' }, null, { at: clock.current() })
      expect((await saveNewBoard(harness, reqHeld)).status).toBe(200)
      const mdPath = readingFilePath(harness.folder, 'HeldDel.board.jsonl')
      await expectReadingMatchesCommand(harness.folder, 'HeldDel.board.jsonl', 'before held delete')

      const release = fakeHoldFileForMove(mdPath, 'EBUSY')
      try {
        const heldDel = await deleteBoard(harness, 'HeldDel.board.jsonl')
        expect(heldDel.status).toBe(unheldDel.status)
        expect(heldDel.json).toEqual({ ok: true, file: expectedBinFileName(clock.current(), 'HeldDel.board.jsonl') })
        expect(Object.keys(heldDel.json!).sort()).toEqual(Object.keys(unheldDel.json!).sort())
        expect(fs.existsSync(mdPath)).toBe(true)
      } finally {
        await release()
      }

      // After the next start, the left-over reading file is removed (point 7).
      await harness.stop()
      await harness.start()
      expect(fs.existsSync(mdPath)).toBe(false)
    })
  })
})

// =================================================================================================
// 7. Event 7: Restore and Duplicate (R32, R34, R35, points 4, 5, 6)
// =================================================================================================

describe('7. Restore and Duplicate (R32, R34, R35, points 4, 5, 6)', () => {
  it('R35, point 4, point 6: restore writes the reading file under the restored name, including when the restored name gets a number', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-4c-restore-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      // 1. Plain delete + restore under original name.
      const b1 = makeColumnBoard('Sleeves', ['Original sleeves card'])
      const req1 = buildWholeSave(b1, { id: 'id-rest-1', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const del1 = await deleteBoard(harness, 'Sleeves.board.jsonl')
      expect(del1.status).toBe(200)
      expect(fs.existsSync(readingFilePath(harness.folder, 'Sleeves.board.jsonl'))).toBe(false)

      clock.advance(1000)
      const rest1 = await restoreBoard(harness, del1.json!.file as string)
      expect(rest1.status).toBe(200)
      expect(rest1.json).toEqual({ ok: true, file: 'Sleeves.board.jsonl' })
      await expectReadingMatchesCommand(harness.folder, 'Sleeves.board.jsonl', 'restored under original name')

      // 2. Delete again, create another "Sleeves", then restore -> gets "Sleeves 2.board.jsonl" and "Sleeves 2.md".
      clock.advance(1000)
      const del2 = await deleteBoard(harness, 'Sleeves.board.jsonl')
      expect(del2.status).toBe(200)

      clock.advance(1000)
      const bNew = makeColumnBoard('Sleeves', ['Newer Sleeves board'])
      const reqNew = buildWholeSave(bNew, { id: 'id-rest-2', savedBy: 'naky' }, null, { at: clock.current() })
      expect((await saveNewBoard(harness, reqNew)).status).toBe(200)
      const newerMdPath = readingFilePath(harness.folder, 'Sleeves.board.jsonl')
      await expectReadingMatchesCommand(harness.folder, 'Sleeves.board.jsonl', 'newer Sleeves')
      setPastMtime(newerMdPath)
      const newerSnapshot = snapshotFolderWithMtimes(newerMdPath)

      clock.advance(1000)
      const rest2 = await restoreBoard(harness, del2.json!.file as string)
      expect(rest2.status).toBe(200)
      expect(rest2.json).toEqual({ ok: true, file: 'Sleeves 2.board.jsonl' })
      const md2 = await expectReadingMatchesCommand(harness.folder, 'Sleeves 2.board.jsonl', 'restored numbered')
      expect(md2.split('\n')[0]).toBe(yurifulOpeningLine('Sleeves 2.board.jsonl'))
      expect(md2).toContain('Original sleeves card')
      // The existing "Sleeves.md" was untouched.
      expect(snapshotFolderWithMtimes(newerMdPath)).toBe(newerSnapshot)
    })
  })

  it('R32, R34, point 5: restore respects non-Yuriful .md and succeeds with the exact same answer when its reading file is held', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-4c-restore-edge-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const b1 = makeColumnBoard('Posters', ['Poster note'])
      const req1 = buildWholeSave(b1, { id: 'id-rest-e', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const del = await deleteBoard(harness, 'Posters.board.jsonl')
      expect(del.status).toBe(200)

      // Non-Yuriful file occupies Posters.md when restoring.
      const userFile = await prepareReadingFileState(harness.folder, 'Posters.board.jsonl', 'e')
      clock.advance(1000)
      const restUser = await restoreBoard(harness, del.json!.file as string)
      expect(restUser.status).toBe(200)
      expect(restUser.json).toEqual({ ok: true, file: 'Posters.board.jsonl' })
      expect(snapshotFolderWithMtimes(userFile.mdPath)).toBe(userFile.snapshotBefore)

      // Held target path when restoring: answer matches field-for-field.
      fs.rmSync(userFile.mdPath)
      clock.advance(1000)
      const del2 = await deleteBoard(harness, 'Posters.board.jsonl')
      expect(del2.status).toBe(200)
      const release = fakeHoldByRefusingRename(readingFilePath(harness.folder, 'Posters.board.jsonl'))
      try {
        clock.advance(1000)
        const restHeld = await restoreBoard(harness, del2.json!.file as string)
        expect(restHeld.status).toBe(200)
        expect(restHeld.json).toEqual({ ok: true, file: 'Posters.board.jsonl' })
      } finally {
        await release()
      }
    })
  })

  it('R35, R34, R32, points 4, 5, 6: duplicate writes the copy’s reading file right and leaves the original’s untouched (bytes and mtime), respecting R34 and held files', async () => {
    await withVault('yuriful-4c-dup-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Covers', ['First cover', 'Second cover'])
      const req1 = buildWholeSave(b1, { id: 'id-dup-orig', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const origMd = readingFilePath(harness.folder, 'Covers.board.jsonl')
      await expectReadingMatchesCommand(harness.folder, 'Covers.board.jsonl', 'original before duplicate')
      const origBytes = fs.readFileSync(origMd)
      const origMtime = setPastMtime(origMd)

      // 1. Plain duplicate -> Covers copy.md is right; Covers.md has exact same bytes and mtime.
      const dup1 = await duplicateBoard(harness, 'Covers.board.jsonl')
      expect(dup1.status).toBe(200)
      expect(dup1.json).toEqual({ ok: true, file: 'Covers copy.board.jsonl' })
      const copyMd = await expectReadingMatchesCommand(harness.folder, 'Covers copy.board.jsonl', 'duplicate 1')
      expect(copyMd.split('\n')[0]).toBe(yurifulOpeningLine('Covers copy.board.jsonl'))
      expect(fs.readFileSync(origMd).equals(origBytes)).toBe(true)
      expect(fs.statSync(origMd).mtimeMs).toBe(origMtime)

      // 2. Duplicate when "Covers copy 2.md" already holds a person's own notes (R34).
      const userCopy = await prepareReadingFileState(harness.folder, 'Covers copy 2.board.jsonl', 'e')
      const dup2 = await duplicateBoard(harness, 'Covers.board.jsonl')
      expect(dup2.status).toBe(200)
      expect(dup2.json).toEqual({ ok: true, file: 'Covers copy 2.board.jsonl' })
      expect(snapshotFolderWithMtimes(userCopy.mdPath)).toBe(userCopy.snapshotBefore)
      expect(fs.readFileSync(origMd).equals(origBytes)).toBe(true)
      expect(fs.statSync(origMd).mtimeMs).toBe(origMtime)

      // 3. Duplicate when "Covers copy 3.md" is held (R32): exact same answer shape.
      const release = fakeHoldByRefusingRename(readingFilePath(harness.folder, 'Covers copy 3.board.jsonl'))
      try {
        const dup3 = await duplicateBoard(harness, 'Covers.board.jsonl')
        expect(dup3.status).toBe(dup1.status)
        expect(dup3.json).toEqual({ ok: true, file: 'Covers copy 3.board.jsonl' })
        expect(Object.keys(dup3.json!).sort()).toEqual(Object.keys(dup1.json!).sort())
      } finally {
        await release()
      }
      expect(fs.readFileSync(origMd).equals(origBytes)).toBe(true)
      expect(fs.statSync(origMd).mtimeMs).toBe(origMtime)
    })
  })
})

// =================================================================================================
// 8. Event 8: Load (R33, R34, R36, points 1, 2, 4, 5, 10)
// =================================================================================================

describe('8. Load (R33, R34, R36, points 1, 2, 4, 5, 10)', () => {
  for (const state of OVERWRITABLE_STATES) {
    it(`point 4, point 1, point 2: after a load, state "${state}" is put right before the load answers`, async () => {
      await withVault(`yuriful-4c-load-${state}-`, { device: 'naky' }, async (harness) => {
        const b1 = makeColumnBoard('Loaded', ['Card on loaded board'])
        const req1 = buildWholeSave(b1, { id: `id-load-${state}`, savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        const file = 'Loaded.board.jsonl'

        // For state `h`, place BOM in front of the current right text too so we verify BOM is stripped.
        await prepareReadingFileState(harness.folder, file, state, { bomWithRightText: state === 'h' })

        const loaded = await loadBoard(harness, file)
        expect(loaded.status).toBe(200)
        expect(loaded.json?.state).toBe('ok')
        await expectReadingMatchesCommand(harness.folder, file, `after load from state ${state}`)
      })
    })
  }

  it('point 2, point 4: after a load, state "b" (already right) is not written again, verified by mtime', async () => {
    await withVault('yuriful-4c-load-b-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('SteadyLoad', ['No rewrite needed'])
      const req1 = buildWholeSave(b1, { id: 'id-load-b', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'SteadyLoad.board.jsonl'
      const mdPath = readingFilePath(harness.folder, file)
      await expectReadingMatchesCommand(harness.folder, file, 'initial')
      const bytesBefore = fs.readFileSync(mdPath)
      const mtimeBefore = setPastMtime(mdPath)

      const loaded = await loadBoard(harness, file)
      expect(loaded.status).toBe(200)
      expect(loaded.json?.state).toBe('ok')
      expect(fs.readFileSync(mdPath).equals(bytesBefore)).toBe(true)
      expect(fs.statSync(mdPath).mtimeMs).toBe(mtimeBefore)
    })
  })

  for (const state of NON_YURIFUL_STATES) {
    it(`R34, point 1, point 4: after a load, non-Yuriful state "${state}" is left untouched and load still answers ok`, async () => {
      // Passes before 4c exists; catches an implementation that overwrites non-Yuriful .md on load.
      await withVault(`yuriful-4c-load-r34-${state}-`, { device: 'naky' }, async (harness) => {
        const b1 = makeColumnBoard('UserMdLoad', ['Card'])
        const req1 = buildWholeSave(b1, { id: `id-load-r34-${state}`, savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        const file = 'UserMdLoad.board.jsonl'
        const { mdPath, snapshotBefore } = await prepareReadingFileState(harness.folder, file, state)

        const loaded = await loadBoard(harness, file)
        expect(loaded.status).toBe(200)
        expect(loaded.json?.state).toBe('ok')
        expect(snapshotFolderWithMtimes(mdPath)).toBe(snapshotBefore)
      })
    })
  }

  it('R32, point 5: load with a held reading file (state i) returns the exact same answer field-for-field', async () => {
    await withVault('yuriful-4c-load-held-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('HeldLoad', ['Card'])
      const req1 = buildWholeSave(b1, { id: 'id-load-held', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'HeldLoad.board.jsonl'
      const unheld = await loadBoard(harness, file)
      expect(unheld.status).toBe(200)

      const { mdPath, snapshotBefore } = await prepareReadingFileState(harness.folder, file, 'c')
      const release = fakeHoldByRefusingRename(mdPath)
      try {
        const held = await loadBoard(harness, file)
        expect(held.status).toBe(unheld.status)
        expect(held.json).toEqual(unheld.json)
        expect(snapshotFolderWithMtimes(mdPath)).toBe(snapshotBefore)
      } finally {
        await release()
      }
    })
  })

  it('R33, point 4: a board file changed outside Yuriful and then loaded updates its reading file to the outside board', async () => {
    await withVault('yuriful-4c-load-outside-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Synced', ['Version from this computer'])
      const req1 = buildWholeSave(b1, { id: 'id-sync', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'Synced.board.jsonl'
      await expectReadingMatchesCommand(harness.folder, file, 'before outside change')

      // Replace the board file on disk by hand with another valid board (as from another computer).
      const bOutside = makeColumnBoard('Synced', ['Arrived from another computer', 'Second outside card'])
      seedBoardFile(harness.folder, file, bOutside, { id: 'id-sync', savedBy: 'yoru' })

      const loaded = await loadBoard(harness, file)
      expect(loaded.status).toBe(200)
      expect(loaded.json?.state).toBe('ok')
      const md = await expectReadingMatchesCommand(harness.folder, file, 'after loading outside change')
      expect(md).toContain('Arrived from another computer')
      expect(md).not.toContain('Version from this computer')
    })
  })

  it('R36, point 2: loading a board that became unreadable removes Yuriful’s reading file and leaves a non-Yuriful one; loading a newer board leaves its reading file untouched', async () => {
    await withVault('yuriful-4c-load-bad-newer-', { device: 'naky' }, async (harness) => {
      // Unreadable board with Yuriful's .md -> removed on load.
      const b1 = makeColumnBoard('CorruptSoon', ['Valid first'])
      const req1 = buildWholeSave(b1, { id: 'id-corr-1', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      await expectReadingMatchesCommand(harness.folder, 'CorruptSoon.board.jsonl', 'valid before corruption')
      seedUnreadableBoardFile(harness.folder, 'CorruptSoon.board.jsonl')

      const loadBad1 = await loadBoard(harness, 'CorruptSoon.board.jsonl')
      expect(loadBad1.status).toBe(200)
      expect(loadBad1.json?.state).toBe('unreadable')
      expect(fs.existsSync(readingFilePath(harness.folder, 'CorruptSoon.board.jsonl'))).toBe(false)

      // Unreadable board with non-Yuriful .md -> kept untouched on load.
      seedUnreadableBoardFile(harness.folder, 'CorruptUser.board.jsonl')
      const userBad = await prepareReadingFileState(harness.folder, 'CorruptUser.board.jsonl', 'e')
      const loadBad2 = await loadBoard(harness, 'CorruptUser.board.jsonl')
      expect(loadBad2.status).toBe(200)
      expect(loadBad2.json?.state).toBe('unreadable')
      expect(snapshotFolderWithMtimes(userBad.mdPath)).toBe(userBad.snapshotBefore)

      // Newer board with Yuriful .md -> untouched on load; newer board with no .md -> none written.
      seedNewerBoardFile(harness.folder, 'FutureLoad.board.jsonl', { id: 'id-future-load' })
      const newerMd = await prepareReadingFileState(harness.folder, 'FutureLoad.board.jsonl', 'c')
      const loadNewer = await loadBoard(harness, 'FutureLoad.board.jsonl')
      expect(loadNewer.status).toBe(200)
      expect(loadNewer.json?.state).toBe('newer')
      expect(snapshotFolderWithMtimes(newerMd.mdPath)).toBe(newerMd.snapshotBefore)

      seedNewerBoardFile(harness.folder, 'FutureLoadNone.board.jsonl', { id: 'id-future-load-none' })
      const loadNewerNone = await loadBoard(harness, 'FutureLoadNone.board.jsonl')
      expect(loadNewerNone.status).toBe(200)
      expect(loadNewerNone.json?.state).toBe('newer')
      expect(fs.existsSync(readingFilePath(harness.folder, 'FutureLoadNone.board.jsonl'))).toBe(false)
    })
  })
})

// =================================================================================================
// 9. Event 9: Start (R32, R33, R34, R36, points 1, 2, 4, 5, 7, 8, 10)
// =================================================================================================

describe('9. Start (R32, R33, R34, R36, points 1, 2, 4, 5, 7, 8, 10)', () => {
  it('R33, point 4, point 8: starting on a hand-prepared folder writes reading files for every unopened board and records no history, no own copy, and leaves board files untouched (bytes and mtime)', async () => {
    const folder = createTempVaultDir('yuriful-4c-start-unopened-')
    let harness: Awaited<ReturnType<typeof startVault>> | undefined
    try {
      const asset = seedAssetFile(folder, IMG_COVER)
      const assetMtime = setPastMtime(asset.filePath)
      const assetBytes = fs.readFileSync(asset.filePath)

      const s1 = seedBoardFile(
        folder,
        'From elsewhere.board.jsonl',
        makeColumnBoard('From elsewhere', ['Synced note 1', 'Synced note 2'], {
          frameName: 'Arrival',
          assetIds: [IMG_COVER.id],
        }),
        { id: 'id-elsewhere-1', savedBy: 'yoru' },
      )
      const s2 = seedBoardFile(
        folder,
        'Quick notes.board.jsonl',
        makeColumnBoard('Quick notes', ['Never opened on this computer']),
        { id: 'id-elsewhere-2', savedBy: 'yoru' },
      )
      const mtime1 = setPastMtime(s1.filePath)
      const mtime2 = setPastMtime(s2.filePath)
      const bytes1 = readBoardBytes(folder, s1.file)
      const bytes2 = readBoardBytes(folder, s2.file)

      harness = await startVault(folder, { device: 'naky' })

      // Both boards get exact reading files immediately after start settles.
      await expectReadingMatchesCommand(folder, s1.file, 'start unopened 1')
      await expectReadingMatchesCommand(folder, s2.file, 'start unopened 2')

      // Board files and our asset are completely untouched (bytes and mtime).
      expect(readBoardBytes(folder, s1.file).equals(bytes1)).toBe(true)
      expect(fs.statSync(s1.filePath).mtimeMs).toBe(mtime1)
      expect(readBoardBytes(folder, s2.file).equals(bytes2)).toBe(true)
      expect(fs.statSync(s2.filePath).mtimeMs).toBe(mtime2)
      expect(fs.readFileSync(asset.filePath).equals(assetBytes)).toBe(true)
      expect(fs.statSync(asset.filePath).mtimeMs).toBe(assetMtime)

      // Nothing was recorded about either unopened board: no history, no local copy, empty index.
      expect(listHistoryFiles(folder, 'naky')).toEqual([])
      expect(listLocalCopyFiles(folder, 'naky')).toEqual([])
      expect(readHistoryIndex(folder, 'naky')).toEqual({})
    } finally {
      try {
        if (harness) await harness.stop()
      } finally {
        removeDirQuietly(folder)
      }
    }
  })

  it('R33, R34, point 1, point 2: start puts states a, c, d, h right, does not rewrite state b (mtime), and leaves states e, f, g untouched', async () => {
    const snapshots = new Map<ReadingFileState, { file: string; mdPath: string; snapshotBefore: string }>()
    await withPreparedVault(
      'yuriful-4c-start-states-',
      async (folder) => {
        for (const state of ALL_NON_HELD_STATES) {
          const file = `State ${state}.board.jsonl`
          seedBoardFile(folder, file, makeColumnBoard(`State ${state}`, [`Card for state ${state}`]), {
            id: `id-start-${state}`,
            savedBy: 'yoru',
          })
          const prep = await prepareReadingFileState(folder, file, state, { bomWithRightText: state === 'h' })
          snapshots.set(state, { file, mdPath: prep.mdPath, snapshotBefore: prep.snapshotBefore })
        }
      },
      { device: 'naky' },
      async (harness) => {
        for (const state of OVERWRITABLE_STATES) {
          const { file } = snapshots.get(state)!
          await expectReadingMatchesCommand(harness.folder, file, `start state ${state}`)
        }

        // State b: not written again (exact bytes and past mtime preserved).
        const stateB = snapshots.get('b')!
        expect(snapshotFolderWithMtimes(stateB.mdPath)).toBe(stateB.snapshotBefore)

        // States e, f, g: untouched (byte-for-byte, entry-for-entry, mtime).
        for (const state of NON_YURIFUL_STATES) {
          const { mdPath, snapshotBefore } = snapshots.get(state)!
          expect(snapshotFolderWithMtimes(mdPath), `start state ${state}`).toBe(snapshotBefore)
        }
      },
    )
  })

  it('R36, R34, point 2: at start, an unreadable board loses Yuriful’s reading file, keeps a non-Yuriful one, and gets none when missing', async () => {
    let userSnap = ''
    let userMdPath = ''
    await withPreparedVault(
      'yuriful-4c-start-unreadable-',
      async (folder) => {
        seedUnreadableBoardFile(folder, 'Broken Yuriful.board.jsonl')
        await prepareReadingFileState(folder, 'Broken Yuriful.board.jsonl', 'c')

        seedUnreadableBoardFile(folder, 'Broken User.board.jsonl')
        const userPrep = await prepareReadingFileState(folder, 'Broken User.board.jsonl', 'e')
        userSnap = userPrep.snapshotBefore
        userMdPath = userPrep.mdPath

        seedUnreadableBoardFile(folder, 'Broken None.board.jsonl')
      },
      { device: 'naky' },
      async (harness) => {
        expect(fs.existsSync(readingFilePath(harness.folder, 'Broken Yuriful.board.jsonl'))).toBe(false)
        expect(snapshotFolderWithMtimes(userMdPath)).toBe(userSnap)
        expect(fs.existsSync(readingFilePath(harness.folder, 'Broken None.board.jsonl'))).toBe(false)
      },
    )
  })

  it('point 2: at start, a board written by a newer Yuriful keeps its reading file exactly as it was (right, wrong, or non-Yuriful) and gets none when absent', async () => {
    // Passes before 4c exists; catches an implementation that treats a newer board like an unreadable one (deleting its .md) or tries to write one.
    const savedSnaps: Array<{ label: string; mdPath: string; before: string }> = []
    await withPreparedVault(
      'yuriful-4c-start-newer-',
      async (folder) => {
        // 1. Newer board with no reading file -> none written.
        seedNewerBoardFile(folder, 'Newer None.board.jsonl', { id: 'id-newer-none' })

        // 2. Newer board with a matching-header Yuriful reading file -> untouched.
        seedNewerBoardFile(folder, 'Newer Right.board.jsonl', { id: 'id-newer-right' })
        const pRight = readingFilePath(folder, 'Newer Right.board.jsonl')
        fs.writeFileSync(pRight, `${yurifulOpeningLine('Newer Right.board.jsonl')}\n\n# Future board\n\nFrom newer.\n^f1\n`, 'utf8')
        setPastMtime(pRight)
        savedSnaps.push({ label: 'newer right', mdPath: pRight, before: snapshotFolderWithMtimes(pRight) })

        // 3. Newer board with a stale/wrong Yuriful reading file -> untouched.
        seedNewerBoardFile(folder, 'Newer Wrong.board.jsonl', { id: 'id-newer-wrong' })
        const wrongPrep = await prepareReadingFileState(folder, 'Newer Wrong.board.jsonl', 'c')
        savedSnaps.push({ label: 'newer wrong', mdPath: wrongPrep.mdPath, before: wrongPrep.snapshotBefore })

        // 4. Newer board with a non-Yuriful reading file -> untouched.
        seedNewerBoardFile(folder, 'Newer User.board.jsonl', { id: 'id-newer-user' })
        const userPrep = await prepareReadingFileState(folder, 'Newer User.board.jsonl', 'e')
        savedSnaps.push({ label: 'newer user', mdPath: userPrep.mdPath, before: userPrep.snapshotBefore })
      },
      { device: 'naky' },
      async (harness) => {
        expect(fs.existsSync(readingFilePath(harness.folder, 'Newer None.board.jsonl'))).toBe(false)
        for (const { label, mdPath, before } of savedSnaps) {
          expect(snapshotFolderWithMtimes(mdPath), label).toBe(before)
        }
      },
    )
  })

  it('point 7: at start, a left-over X.md whose first line is R8 for X.board.jsonl is removed; a copy naming another board, a person’s .md, and .md files outside boards/ stay untouched', async () => {
    const preserved: Array<{ label: string; fullPath: string; before: string }> = []
    let orphanPath = ''
    await withPreparedVault(
      'yuriful-4c-start-leftover-',
      (folder) => {
        const boardsDir = path.join(folder, 'boards')
        const assetsDir = path.join(folder, 'assets')
        fs.mkdirSync(boardsDir, { recursive: true })
        fs.mkdirSync(assetsDir, { recursive: true })

        seedBoardFile(folder, 'Real.board.jsonl', makeColumnBoard('Real', ['Real card']), {
          id: 'id-real',
          savedBy: 'yoru',
        })

        // 1. Left-over X.md with exact R8 first line for X.board.jsonl and no X.board.jsonl -> REMOVED.
        orphanPath = path.join(boardsDir, 'Orphan.md')
        fs.writeFileSync(orphanPath, `${yurifulOpeningLine('Orphan.board.jsonl')}\n\n# Orphan\n\nGone board.\n^o1\n`, 'utf8')

        // 2. "Moodboard - Copy.md" whose first line names "Moodboard.board.jsonl", with no board of its own name -> STAYS.
        const copyPath = path.join(boardsDir, 'Moodboard - Copy.md')
        fs.writeFileSync(copyPath, `${yurifulOpeningLine('Moodboard.board.jsonl')}\n\n# Moodboard\n\nCopied by user.\n^m1\n`, 'utf8')
        setPastMtime(copyPath)
        preserved.push({ label: 'Moodboard - Copy.md', fullPath: copyPath, before: snapshotFolderWithMtimes(copyPath) })

        // 3. A person's own .md in boards/ with no board -> STAYS; a near-miss first line (not exact R8) -> STAYS.
        const userMd = path.join(boardsDir, 'Personal notes.md')
        fs.writeFileSync(userMd, '# Personal notes\n\nNot written by Yuriful.\n', 'utf8')
        setPastMtime(userMd)
        preserved.push({ label: 'Personal notes.md', fullPath: userMd, before: snapshotFolderWithMtimes(userMd) })

        const nearMissMd = path.join(boardsDir, 'Near miss.md')
        fs.writeFileSync(
          nearMissMd,
          '<!-- Written by Yuriful from "Near miss.board.jsonl". Kept by hand. -->\n\n# Near miss\n',
          'utf8',
        )
        setPastMtime(nearMissMd)
        preserved.push({ label: 'Near miss.md', fullPath: nearMissMd, before: snapshotFolderWithMtimes(nearMissMd) })

        // 4. Empty .md and directory .md with no board -> STAY.
        const emptyMd = path.join(boardsDir, 'Empty orphan.md')
        fs.writeFileSync(emptyMd, '', 'utf8')
        setPastMtime(emptyMd)
        preserved.push({ label: 'Empty orphan.md', fullPath: emptyMd, before: snapshotFolderWithMtimes(emptyMd) })

        const dirMd = path.join(boardsDir, 'Folder orphan.md')
        fs.mkdirSync(dirMd, { recursive: true })
        const insideDir = path.join(dirMd, 'note.txt')
        fs.writeFileSync(insideDir, 'keep\n', 'utf8')
        setPastMtime(insideDir)
        setPastMtime(dirMd)
        preserved.push({ label: 'Folder orphan.md', fullPath: dirMd, before: snapshotFolderWithMtimes(dirMd) })

        // 5. .md files outside boards/ (top of vault and assets/), even if starting with an R8 line -> NEVER TOUCHED.
        const topMd = path.join(folder, 'Top level.md')
        fs.writeFileSync(topMd, `${yurifulOpeningLine('Top level.board.jsonl')}\n\n# Top\n`, 'utf8')
        setPastMtime(topMd)
        preserved.push({ label: 'top-level .md', fullPath: topMd, before: snapshotFolderWithMtimes(topMd) })

        const assetMd = path.join(assetsDir, 'Asset note.md')
        fs.writeFileSync(assetMd, `${yurifulOpeningLine('Asset note.board.jsonl')}\n\n# In assets\n`, 'utf8')
        setPastMtime(assetMd)
        preserved.push({ label: 'assets/ .md', fullPath: assetMd, before: snapshotFolderWithMtimes(assetMd) })
      },
      { device: 'naky' },
      async (harness) => {
        expect(fs.existsSync(orphanPath)).toBe(false)
        await expectReadingMatchesCommand(harness.folder, 'Real.board.jsonl', 'Real board reading file')
        for (const { label, fullPath, before } of preserved) {
          expect(snapshotFolderWithMtimes(fullPath), label).toBe(before)
        }
      },
    )
  })

  it('R32, point 5: a start is not refused when one board’s reading file cannot be written (state i), and the other boards’ reading files are put right', async () => {
    const folder = createTempVaultDir('yuriful-4c-start-held-')
    let harness: Awaited<ReturnType<typeof startVault>> | undefined
    try {
      seedBoardFile(folder, 'Blocked.board.jsonl', makeColumnBoard('Blocked', ['Blocked card']), {
        id: 'id-blk',
        savedBy: 'yoru',
      })
      seedBoardFile(folder, 'Healthy.board.jsonl', makeColumnBoard('Healthy', ['Healthy card']), {
        id: 'id-hlth',
        savedBy: 'yoru',
      })
      const blockedPrep = await prepareReadingFileState(folder, 'Blocked.board.jsonl', 'c')

      const release = fakeHoldByRefusingRename(blockedPrep.mdPath)
      try {
        harness = await startVault(folder, { device: 'naky' })
        await expectReadingMatchesCommand(folder, 'Healthy.board.jsonl', 'Healthy.md written despite Blocked.md hold')
        expect(snapshotFolderWithMtimes(blockedPrep.mdPath)).toBe(blockedPrep.snapshotBefore)
      } finally {
        await release()
      }

      // After releasing the hold, the next start puts Blocked.md right.
      await harness.stop()
      await harness.start()
      await expectReadingMatchesCommand(folder, 'Blocked.board.jsonl', 'Blocked.md put right after restart')
    } finally {
      try {
        if (harness) await harness.stop()
      } finally {
        removeDirQuietly(folder)
      }
    }
  })
})

// =================================================================================================
// 10. Event 10: A save cut short with stopAfter('history') (R31, R33, point 4)
// =================================================================================================

describe('10. Save cut short after history (R31, R33, point 4)', () => {
  it('R31, R33: a save cut short with stopAfter("history") leaves the reading file put right at the next start', async () => {
    await withVault('yuriful-4c-cut-history-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('CutShort', ['Before crash'])
      const req1 = buildWholeSave(b1, { id: 'id-cut', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'CutShort.board.jsonl'
      await expectReadingMatchesCommand(harness.folder, file, 'before crash')

      // Arm stopAfter('history') so the server dies after the board and history line are on disk.
      const b2 = makeColumnBoard('CutShort', ['After crash'])
      const req2 = buildWholeSave(b2, { id: 'id-cut', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      harness.stopAfter('history')
      await expect(saveBoard(harness, file, req2)).rejects.toThrow()

      // Confirm the board file already holds the new board on disk before restart.
      const parsedOnDisk = readBoardFile(fs.readFileSync(path.join(harness.folder, 'boards', file), 'utf8'))
      expect(parsedOnDisk.ok).toBe(true)
      expect(await expectedReading(harness.folder, file)).toContain('After crash')

      // Next start puts the reading file right immediately.
      await harness.start()
      const mdAfterStart = await expectReadingMatchesCommand(harness.folder, file, 'after restart following cut save')
      expect(mdAfterStart).toContain('After crash')
    })
  })
})

// =================================================================================================
// 11. Event 11: Point 8 — putting right records nothing; reading command writes nothing
// =================================================================================================

describe('11. Putting right records nothing and reading command writes nothing (point 8, R28)', () => {
  it('point 8: putting reading files right at load and at start appends no history line, writes no own copy, and leaves board files and assets/ untouched', async () => {
    await withPreparedVault(
      'yuriful-4c-point8-',
      (folder) => {
        seedAssetFile(folder, IMG_COVER)
        seedBoardFile(folder, 'Unopened.board.jsonl', makeColumnBoard('Unopened', ['Never opened']), {
          id: 'id-p8-unopened',
          savedBy: 'yoru',
        })
      },
      { device: 'naky' },
      async (harness) => {
        // Save one board so this computer has 1 history line and 1 local copy for it.
        const b1 = makeColumnBoard('Opened', ['Saved once'], { assetIds: [IMG_COVER.id] })
        const req1 = buildWholeSave(b1, { id: 'id-p8-opened', savedBy: 'naky' }, null, { at: T_BASE })
        expect((await saveNewBoard(harness, req1)).status).toBe(200)
        expect(await harness.history('Opened.board.jsonl')).toHaveLength(1)

        const openedPath = path.join(harness.folder, 'boards', 'Opened.board.jsonl')
        const unopenedPath = path.join(harness.folder, 'boards', 'Unopened.board.jsonl')
        const localDir = path.join(harness.folder, '.yuriful', 'local', 'naky')
        const historyDir = path.join(localDir, 'history')
        const copiesDir = path.join(localDir, 'boards')
        const assetsDir = path.join(harness.folder, 'assets')

        // 1. Putting right at load records nothing.
        setPastMtime(openedPath)
        const openedBoardBeforeLoad = snapshotFolderWithMtimes(openedPath)
        const historyBeforeLoad = snapshotFolderWithMtimes(historyDir)
        const copiesBeforeLoad = snapshotFolderWithMtimes(copiesDir)
        const assetsBeforeLoad = snapshotFolderWithMtimes(assetsDir)

        fs.rmSync(readingFilePath(harness.folder, 'Opened.board.jsonl'))
        const loaded = await loadBoard(harness, 'Opened.board.jsonl')
        expect(loaded.status).toBe(200)
        await expectReadingMatchesCommand(harness.folder, 'Opened.board.jsonl', 'load mended missing md')

        expect(await harness.history('Opened.board.jsonl')).toHaveLength(1)
        expect(snapshotFolderWithMtimes(historyDir)).toBe(historyBeforeLoad)
        expect(snapshotFolderWithMtimes(copiesDir)).toBe(copiesBeforeLoad)
        expect(snapshotFolderWithMtimes(openedPath)).toBe(openedBoardBeforeLoad)
        expect(snapshotFolderWithMtimes(assetsDir)).toBe(assetsBeforeLoad)

        // 2. Putting right at start records nothing (for both opened and unopened boards).
        await harness.stop()
        fs.rmSync(readingFilePath(harness.folder, 'Opened.board.jsonl'))
        fs.rmSync(readingFilePath(harness.folder, 'Unopened.board.jsonl'))
        setPastMtime(openedPath)
        setPastMtime(unopenedPath)
        const openedBoardBeforeStart = snapshotFolderWithMtimes(openedPath)
        const unopenedBoardBeforeStart = snapshotFolderWithMtimes(unopenedPath)
        const historyBeforeStart = snapshotFolderWithMtimes(historyDir)
        const copiesBeforeStart = snapshotFolderWithMtimes(copiesDir)
        const assetsBeforeStart = snapshotFolderWithMtimes(assetsDir)
        const indexBeforeStart = readHistoryIndex(harness.folder, 'naky')

        await harness.start()
        await expectReadingMatchesCommand(harness.folder, 'Opened.board.jsonl', 'start mended Opened.md')
        await expectReadingMatchesCommand(harness.folder, 'Unopened.board.jsonl', 'start mended Unopened.md')

        expect(await harness.history('Opened.board.jsonl')).toHaveLength(1)
        expect(snapshotFolderWithMtimes(historyDir)).toBe(historyBeforeStart)
        expect(snapshotFolderWithMtimes(copiesDir)).toBe(copiesBeforeStart)
        expect(snapshotFolderWithMtimes(openedPath)).toBe(openedBoardBeforeStart)
        expect(snapshotFolderWithMtimes(unopenedPath)).toBe(unopenedBoardBeforeStart)
        expect(snapshotFolderWithMtimes(assetsDir)).toBe(assetsBeforeStart)
        expect(readHistoryIndex(harness.folder, 'naky')).toEqual(indexBeforeStart)
      },
    )
  })

  it('point 8, R28: answer(boards, outline, read, find) on a folder with missing, stale, and left-over reading files and no AGENTS.md changes nothing in the folder', { tags: ['base-only'] }, async () => {
    // Passes before 4c exists; catches an implementation where readingFolder.ts creates or mends reading files or AGENTS.md.
    const folder = createTempVaultDir('yuriful-4c-cmd-readonly-')
    try {
      const asset = seedAssetFile(folder, IMG_COVER)
      const b1 = seedBoardFile(folder, 'Missing md.board.jsonl', makeColumnBoard('Missing md', ['Warm note'], { assetIds: [IMG_COVER.id] }), {
        id: 'id-ro-1',
        savedBy: 'yoru',
      })
      const b2 = seedBoardFile(folder, 'Stale md.board.jsonl', makeColumnBoard('Stale md', ['Fresh warm note']), {
        id: 'id-ro-2',
        savedBy: 'yoru',
      })
      const stalePrep = await prepareReadingFileState(folder, 'Stale md.board.jsonl', 'c')
      const leftoverPath = path.join(folder, 'boards', 'Leftover.md')
      fs.writeFileSync(leftoverPath, `${yurifulOpeningLine('Leftover.board.jsonl')}\n\n# Leftover\n`, 'utf8')

      setPastMtime(asset.filePath)
      setPastMtime(b1.filePath)
      setPastMtime(b2.filePath)
      setPastMtime(stalePrep.mdPath)
      setPastMtime(leftoverPath)
      expect(fs.existsSync(path.join(folder, 'AGENTS.md'))).toBe(false)

      const before = snapshotFolderWithMtimes(folder)

      expect((await answer(folder, { command: 'boards' })).ok).toBe(true)
      expect((await answer(folder, { command: 'outline', board: 'Missing md.board.jsonl' })).ok).toBe(true)
      expect((await answer(folder, { command: 'read', board: 'Stale md.board.jsonl' })).ok).toBe(true)
      expect((await answer(folder, { command: 'find', query: 'warm' })).ok).toBe(true)

      expect(snapshotFolderWithMtimes(folder)).toBe(before)
    } finally {
      removeDirQuietly(folder)
    }
  })
})

// =================================================================================================
// 12. Event 12: R37 — Hand edits to a reading file are never read
// =================================================================================================

describe('12. Hand edits to a reading file are never read (R37)', () => {
  it('R37: editing a reading file by hand changes nothing in a load, in what answer prints, or in what the next save writes into the board file', async () => {
    await withVault('yuriful-4c-r37-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Studio notes', ['Original board words'])
      const req1 = buildWholeSave(b1, { id: 'id-r37', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const file = 'Studio notes.board.jsonl'
      const mdPath = readingFilePath(harness.folder, file)
      await expectReadingMatchesCommand(harness.folder, file, 'initial')

      const writeHandEdit = () => {
        fs.writeFileSync(
          mdPath,
          `${yurifulOpeningLine(file)}\n\n# Edited in Markdown\n\nSecret hand edit that must never enter the board.\n^fake-id\n`,
          'utf8',
        )
      }

      // 1. Reading command ignores the hand-edited reading file.
      writeHandEdit()
      const readAns = await answer(harness.folder, { command: 'read', board: file })
      expect(readAns.ok).toBe(true)
      if (readAns.ok) {
        expect(readAns.text).toContain('# Studio notes')
        expect(readAns.text).toContain('Original board words')
        expect(readAns.text).not.toContain('Secret hand edit')
      }
      const findAns = await answer(harness.folder, { command: 'find', query: 'Secret' })
      expect(findAns.ok).toBe(true)
      if (findAns.ok) expect(findAns.text).toContain('*(nothing found)*')

      // 2. Load ignores the hand-edited reading file (returns exact board stored in .board.jsonl).
      writeHandEdit()
      const loaded = await loadBoard(harness, file)
      expect(loaded.status).toBe(200)
      expect(loaded.json?.state).toBe('ok')
      expect(loaded.json?.rev).toBe(req1.rev)
      const parsedLoaded = readBoardFile(loaded.json!.text as string)
      expect(parsedLoaded.ok).toBe(true)
      if (parsedLoaded.ok) {
        expect(parsedLoaded.board.title).toBe('Studio notes')
        expect(parsedLoaded.board.objects.map((o) => (o.type === 'text' ? o.text : ''))).toEqual(['Original board words'])
      }

      // 3. Next save ignores the hand-edited reading file and writes over it.
      writeHandEdit()
      const b2 = makeColumnBoard('Studio notes', ['Original board words', 'Second saved card'])
      const req2 = buildOpsSave(b1, b2, { id: 'id-r37', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      const saved2 = await saveBoard(harness, file, req2)
      expect(saved2.status).toBe(200)
      expect(saved2.json).toEqual({ ok: true, rev: req2.rev, file })

      const boardTextOnDisk = fs.readFileSync(path.join(harness.folder, 'boards', file), 'utf8')
      expect(boardTextOnDisk).not.toContain('Secret hand edit')
      expect(boardTextOnDisk).not.toContain('Edited in Markdown')
      const parsedAfterSave = readBoardFile(boardTextOnDisk)
      expect(parsedAfterSave.ok).toBe(true)
      if (parsedAfterSave.ok) {
        expect(parsedAfterSave.board.title).toBe('Studio notes')
        expect(parsedAfterSave.board.objects.map((o) => (o.type === 'text' ? o.text : ''))).toEqual([
          'Original board words',
          'Second saved card',
        ])
      }

      const mdAfterSave = await expectReadingMatchesCommand(harness.folder, file, 'hand edit overwritten by save')
      expect(mdAfterSave).not.toContain('Secret hand edit')
      expect(mdAfterSave).toContain('Second saved card')
    })
  })
})

// =================================================================================================
// 13. Point 1, as corrected after the review of 4c: a .md is Yuriful's only when its first line is
//     exactly the line of R8 for its own name. A copy of another board's reading file kept under a
//     board's name is never written, moved or removed, whichever event reaches that name.
// =================================================================================================

describe('13. Point 1: a .md is Yuriful’s only when its first line is R8 for its own name', () => {
  const COPY = 'Archive copy.md'
  const COPY_BOARD = 'Archive copy.board.jsonl'

  /** Saves the board "Bench", whose reading file the person copies to "Archive copy.md". */
  async function saveBench(harness: Awaited<ReturnType<typeof startVault>>) {
    const bench = makeColumnBoard('Bench', ['Bench card'])
    const req = buildWholeSave(bench, { id: 'id-p1-bench', savedBy: 'naky' }, null, { at: T_BASE })
    expect((await saveNewBoard(harness, req)).json).toEqual({ ok: true, rev: req.rev, file: 'Bench.board.jsonl' })
    await expectReadingMatchesCommand(harness.folder, 'Bench.board.jsonl', 'Bench before the copy')
  }

  it('point 1: a save that retitles a board "Archive copy" leaves the person’s copy of Bench.md as it was, and the board has no other reading file', async () => {
    await withVault('yuriful-4c-p1-save-retitle-', { device: 'naky' }, async (harness) => {
      await saveBench(harness)
      const d1 = makeColumnBoard('Draft', ['Draft card'])
      const req1 = buildWholeSave(d1, { id: 'id-p1-draft', savedBy: 'naky' }, null, { at: T_BASE + 1000 })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const copy = keepCopyByHand(harness.folder, 'Bench.board.jsonl', COPY)

      const d2 = clone(d1)
      d2.title = 'Archive copy'
      const req2 = buildOpsSave(d1, d2, { id: 'id-p1-draft', savedBy: 'naky' }, req1.rev, { at: T_BASE + 2000 })
      const res2 = await saveBoard(harness, 'Draft.board.jsonl', req2)
      expect(res2.status).toBe(200)
      expect(res2.json).toEqual({ ok: true, rev: req2.rev, file: COPY_BOARD })

      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)
      expect(fs.existsSync(readingFilePath(harness.folder, 'Draft.board.jsonl'))).toBe(false)
      expect(mdFilesNaming(harness.folder, COPY_BOARD)).toEqual([])
      expect(listOwnMdFiles(harness.folder)).toEqual([COPY, 'Bench.md'])
      await expectReadingMatchesCommand(harness.folder, 'Bench.board.jsonl', 'Bench after the retitle')
    })
  })

  it('point 1: the rename route onto "Archive copy" leaves the person’s copy as it was, and the board has no other reading file', async () => {
    await withVault('yuriful-4c-p1-rename-route-', { device: 'naky' }, async (harness) => {
      await saveBench(harness)
      const d1 = makeColumnBoard('Draft', ['Draft card'])
      const req1 = buildWholeSave(d1, { id: 'id-p1-draft-r', savedBy: 'naky' }, null, { at: T_BASE + 1000 })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const copy = keepCopyByHand(harness.folder, 'Bench.board.jsonl', COPY)

      const renamed = await renameBoard(harness, 'Draft.board.jsonl', { title: 'Archive copy' })
      expect(renamed.status).toBe(200)
      expect(renamed.json).toEqual({ ok: true, file: COPY_BOARD })

      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)
      expect(fs.existsSync(readingFilePath(harness.folder, 'Draft.board.jsonl'))).toBe(false)
      expect(mdFilesNaming(harness.folder, COPY_BOARD)).toEqual([])
      expect(listOwnMdFiles(harness.folder)).toEqual([COPY, 'Bench.md'])
    })
  })

  it('point 1: a new board saved with the title "Archive copy" leaves the person’s copy as it was, and the board has no other reading file', async () => {
    await withVault('yuriful-4c-p1-new-', { device: 'naky' }, async (harness) => {
      await saveBench(harness)
      const copy = keepCopyByHand(harness.folder, 'Bench.board.jsonl', COPY)

      const board = makeColumnBoard('Archive copy', ['New board card'])
      const req = buildWholeSave(board, { id: 'id-p1-new', savedBy: 'naky' }, null, { at: T_BASE + 1000 })
      const res = await saveNewBoard(harness, req)
      expect(res.status).toBe(200)
      expect(res.json).toEqual({ ok: true, rev: req.rev, file: COPY_BOARD })

      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)
      expect(mdFilesNaming(harness.folder, COPY_BOARD)).toEqual([])
      expect(listOwnMdFiles(harness.folder)).toEqual([COPY, 'Bench.md'])
    })
  })

  it('point 1: restoring a board titled "Archive copy" from the bin leaves the person’s copy as it was, and the board has no other reading file', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-4c-p1-restore-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      await saveBench(harness)
      clock.advance(1000)
      const board = makeColumnBoard('Archive copy', ['Restored card'])
      const req = buildWholeSave(board, { id: 'id-p1-restore', savedBy: 'naky' }, null, { at: clock.current() })
      expect((await saveNewBoard(harness, req)).status).toBe(200)
      clock.advance(1000)
      const del = await deleteBoard(harness, COPY_BOARD)
      expect(del.status).toBe(200)
      expect(fs.existsSync(readingFilePath(harness.folder, COPY_BOARD))).toBe(false)

      const copy = keepCopyByHand(harness.folder, 'Bench.board.jsonl', COPY)
      clock.advance(1000)
      const rest = await restoreBoard(harness, del.json!.file as string)
      expect(rest.status).toBe(200)
      expect(rest.json).toEqual({ ok: true, file: COPY_BOARD })

      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)
      expect(mdFilesNaming(harness.folder, COPY_BOARD)).toEqual([])
      expect(listOwnMdFiles(harness.folder)).toEqual([COPY, 'Bench.md'])
    })
  })

  it('point 1: a duplicate of "Archive" landing on "Archive copy" leaves the person’s copy of Archive.md as it was, and the duplicate has no other reading file', async () => {
    await withVault('yuriful-4c-p1-dup-', { device: 'naky' }, async (harness) => {
      const archive = makeColumnBoard('Archive', ['Archive card'])
      const req = buildWholeSave(archive, { id: 'id-p1-archive', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req)).status).toBe(200)
      await expectReadingMatchesCommand(harness.folder, 'Archive.board.jsonl', 'Archive before the copy')
      const origMd = readingFilePath(harness.folder, 'Archive.board.jsonl')
      setPastMtime(origMd)
      const origBefore = snapshotFolderWithMtimes(origMd)
      const copy = keepCopyByHand(harness.folder, 'Archive.board.jsonl', COPY)

      const dup = await duplicateBoard(harness, 'Archive.board.jsonl')
      expect(dup.status).toBe(200)
      expect(dup.json).toEqual({ ok: true, file: COPY_BOARD })

      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)
      expect(snapshotFolderWithMtimes(origMd)).toBe(origBefore)
      expect(mdFilesNaming(harness.folder, COPY_BOARD)).toEqual([])
      expect(listOwnMdFiles(harness.folder)).toEqual(['Archive copy.md', 'Archive.md'])
    })
  })

  it('point 1: loading a board file named "Archive copy" leaves the person’s copy as it was, answers as it does without the copy, and the board has no other reading file', async () => {
    await withVault('yuriful-4c-p1-load-', { device: 'naky' }, async (harness) => {
      await saveBench(harness)
      seedBoardFile(harness.folder, COPY_BOARD, makeColumnBoard('Archive copy', ['Arrived by hand']), {
        id: 'id-p1-load',
        savedBy: 'yoru',
      })
      const copy = keepCopyByHand(harness.folder, 'Bench.board.jsonl', COPY)

      const loaded = await loadBoard(harness, COPY_BOARD)
      expect(loaded.status).toBe(200)
      expect(loaded.json?.state).toBe('ok')
      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)
      expect(mdFilesNaming(harness.folder, COPY_BOARD)).toEqual([])
      expect(listOwnMdFiles(harness.folder)).toEqual([COPY, 'Bench.md'])

      // Without the copy, the same load answers the same, and its reading file is then written.
      fs.rmSync(copy.mdPath)
      const without = await loadBoard(harness, COPY_BOARD)
      expect(without.status).toBe(loaded.status)
      expect(without.json).toEqual(loaded.json)
      await expectReadingMatchesCommand(harness.folder, COPY_BOARD, 'once the copy is gone')
    })
  })

  it('point 1: starting on a folder with a board file named "Archive copy" leaves the person’s copy as it was, and the board has no other reading file', async () => {
    let copy: ReturnType<typeof keepCopyByHand> | undefined
    await withPreparedVault(
      'yuriful-4c-p1-start-',
      (folder) => {
        seedBoardFile(folder, 'Bench.board.jsonl', makeColumnBoard('Bench', ['Bench card']), { id: 'id-p1-s-bench', savedBy: 'yoru' })
        seedBoardFile(folder, COPY_BOARD, makeColumnBoard('Archive copy', ['Archive card']), { id: 'id-p1-s-copy', savedBy: 'yoru' })
        copy = keepCopyByHand(folder, 'Bench.board.jsonl', COPY, {
          sourceText: `${yurifulOpeningLine('Bench.board.jsonl')}\n\n# Bench\n\nBench card\n^txt-col-1\n`,
        })
      },
      { device: 'naky' },
      async (harness) => {
        expect(snapshotFolderWithMtimes(copy!.mdPath)).toBe(copy!.snapshotBefore)
        expect(mdFilesNaming(harness.folder, COPY_BOARD)).toEqual([])
        expect(listOwnMdFiles(harness.folder)).toEqual([COPY, 'Bench.md'])
        await expectReadingMatchesCommand(harness.folder, 'Bench.board.jsonl', 'Bench at start')
        const loaded = await loadBoard(harness, COPY_BOARD)
        expect(loaded.status).toBe(200)
        expect(loaded.json?.state).toBe('ok')
        expect(snapshotFolderWithMtimes(copy!.mdPath)).toBe(copy!.snapshotBefore)
      },
    )
  })

  it('point 1: a rename away from "Archive copy" and a delete of "Archive copy" leave the person’s copy there as it was, and put no .md in the bin', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-4c-p1-remove-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      await saveBench(harness)
      const copy = keepCopyByHand(harness.folder, 'Bench.board.jsonl', COPY)
      clock.advance(1000)
      const b1 = makeColumnBoard('Archive copy', ['Card'])
      const req1 = buildWholeSave(b1, { id: 'id-p1-away', savedBy: 'naky' }, null, { at: clock.current() })
      expect((await saveNewBoard(harness, req1)).json).toEqual({ ok: true, rev: req1.rev, file: COPY_BOARD })

      // The rename route away: the copy is not this board's reading file, so it stays.
      clock.advance(1000)
      const renamed = await renameBoard(harness, COPY_BOARD, { title: 'Elsewhere' })
      expect(renamed.json).toEqual({ ok: true, file: 'Elsewhere.board.jsonl' })
      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)
      await expectReadingMatchesCommand(harness.folder, 'Elsewhere.board.jsonl', 'after renaming away')

      // A save retitling away.
      clock.advance(1000)
      const b2 = makeColumnBoard('Archive copy', ['Second card'])
      const req2 = buildWholeSave(b2, { id: 'id-p1-away-2', savedBy: 'naky' }, null, { at: clock.current() })
      expect((await saveNewBoard(harness, req2)).json).toEqual({ ok: true, rev: req2.rev, file: COPY_BOARD })
      const b3 = clone(b2)
      b3.title = 'Further'
      const req3 = buildWholeSave(b3, { id: 'id-p1-away-2', savedBy: 'naky' }, req2.rev, { at: clock.current() })
      expect((await saveBoard(harness, COPY_BOARD, req3)).json).toEqual({ ok: true, rev: req3.rev, file: 'Further.board.jsonl' })
      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)

      // A delete of a board named "Archive copy".
      clock.advance(1000)
      const b4 = makeColumnBoard('Archive copy', ['Third card'])
      const req4 = buildWholeSave(b4, { id: 'id-p1-del', savedBy: 'naky' }, null, { at: clock.current() })
      expect((await saveNewBoard(harness, req4)).json).toEqual({ ok: true, rev: req4.rev, file: COPY_BOARD })
      clock.advance(1000)
      const del = await deleteBoard(harness, COPY_BOARD)
      expect(del.json).toEqual({ ok: true, file: expectedBinFileName(clock.current(), COPY_BOARD) })
      expect(snapshotFolderWithMtimes(copy.mdPath)).toBe(copy.snapshotBefore)
      expect(listBinEntries(harness.folder, 'naky').some((name) => name.endsWith('.md'))).toBe(false)
      expect(listOwnMdFiles(harness.folder)).toEqual([COPY, 'Bench.md', 'Elsewhere.md', 'Further.md'])
    })
  })

  it('point 1: a first line that names its own board in other capitals, or has anything after the -->, is not Yuriful’s at a save, a delete or a start', async () => {
    const lowerText = `${yurifulOpeningLine('archive copy.board.jsonl')}\n\n# archive copy\n\nMy notes.\n`
    const tailText = `${yurifulOpeningLine('Tail.board.jsonl')} kept by hand\n\n# Tail\n\nMy notes.\n`
    await withVault('yuriful-4c-p1-near-', { device: 'naky' }, async (harness) => {
      const lower = placeMdByHand(harness.folder, COPY, lowerText)
      const tail = placeMdByHand(harness.folder, 'Tail.md', tailText)

      const a = makeColumnBoard('Archive copy', ['Card'])
      const reqA = buildWholeSave(a, { id: 'id-p1-lower', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, reqA)).json).toEqual({ ok: true, rev: reqA.rev, file: COPY_BOARD })
      const t = makeColumnBoard('Tail', ['Card'])
      const reqT = buildWholeSave(t, { id: 'id-p1-tail', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, reqT)).json).toEqual({ ok: true, rev: reqT.rev, file: 'Tail.board.jsonl' })
      expect(snapshotFolderWithMtimes(lower.mdPath)).toBe(lower.snapshotBefore)
      expect(snapshotFolderWithMtimes(tail.mdPath)).toBe(tail.snapshotBefore)
      expect(mdFilesNaming(harness.folder, COPY_BOARD)).toEqual([])
      expect(mdFilesNaming(harness.folder, 'Tail.board.jsonl')).toEqual([])

      // At a start with their boards, and again once the boards are deleted (as left-overs).
      await harness.stop()
      await harness.start()
      expect(snapshotFolderWithMtimes(lower.mdPath)).toBe(lower.snapshotBefore)
      expect(snapshotFolderWithMtimes(tail.mdPath)).toBe(tail.snapshotBefore)
      expect((await deleteBoard(harness, COPY_BOARD)).json?.ok).toBe(true)
      expect((await deleteBoard(harness, 'Tail.board.jsonl')).json?.ok).toBe(true)
      expect(snapshotFolderWithMtimes(lower.mdPath)).toBe(lower.snapshotBefore)
      expect(snapshotFolderWithMtimes(tail.mdPath)).toBe(tail.snapshotBefore)
      await harness.stop()
      await harness.start()
      expect(snapshotFolderWithMtimes(lower.mdPath)).toBe(lower.snapshotBefore)
      expect(snapshotFolderWithMtimes(tail.mdPath)).toBe(tail.snapshotBefore)
    })
  })

  it('point 1: Yuriful’s line for its own name ending in CRLF, or making the whole file, is Yuriful’s: put right at a save and a load, removed at a delete and as a left-over at start', async () => {
    const clock = makeManualClock(T_BASE)
    await withClockVault('yuriful-4c-p1-endings-', undefined, { device: 'naky', now: clock.now }, async (harness) => {
      const crlf = (file: string) => `${yurifulOpeningLine(file)}\r\n\r\n# Old\r\n\r\nOld words.\r\n`
      const whole = (file: string) => yurifulOpeningLine(file)

      for (const [title, text] of [
        ['Crlf save', crlf('Crlf save.board.jsonl')],
        ['Whole save', whole('Whole save.board.jsonl')],
      ] as const) {
        placeMdByHand(harness.folder, `${title}.md`, text)
        const b = makeColumnBoard(title, ['Card'])
        const req = buildWholeSave(b, { id: `id-p1-${title}`, savedBy: 'naky' }, null, { at: clock.current() })
        expect((await saveNewBoard(harness, req)).json).toEqual({ ok: true, rev: req.rev, file: `${title}.board.jsonl` })
        await expectReadingMatchesCommand(harness.folder, `${title}.board.jsonl`, `${title}: put right at save`)
      }

      // Behind a byte-order mark and ending in CRLF: put right at a load.
      seedBoardFile(harness.folder, 'Bom load.board.jsonl', makeColumnBoard('Bom load', ['Card']), { id: 'id-p1-bom', savedBy: 'yoru' })
      placeMdByHand(harness.folder, 'Bom load.md', Buffer.concat([UTF8_BOM, Buffer.from(crlf('Bom load.board.jsonl'), 'utf8')]))
      expect((await loadBoard(harness, 'Bom load.board.jsonl')).json?.state).toBe('ok')
      await expectReadingMatchesCommand(harness.folder, 'Bom load.board.jsonl', 'BOM and CRLF put right at load')

      // Removed at a delete.
      placeMdByHand(harness.folder, 'Crlf save.md', crlf('Crlf save.board.jsonl'))
      clock.advance(1000)
      expect((await deleteBoard(harness, 'Crlf save.board.jsonl')).json?.ok).toBe(true)
      expect(fs.existsSync(readingFilePath(harness.folder, 'Crlf save.board.jsonl'))).toBe(false)

      // Left-overs with no board, CRLF and the whole file: removed at start.
      placeMdByHand(harness.folder, 'Gone crlf.md', crlf('Gone crlf.board.jsonl'))
      placeMdByHand(harness.folder, 'Gone whole.md', whole('Gone whole.board.jsonl'))
      await harness.stop()
      await harness.start()
      expect(fs.existsSync(path.join(harness.folder, 'boards', 'Gone crlf.md'))).toBe(false)
      expect(fs.existsSync(path.join(harness.folder, 'boards', 'Gone whole.md'))).toBe(false)
    })
  })

  it('point 1: a change of capitals only by the rename route ends with one reading file, right, under the new spelling', async () => {
    await withVault('yuriful-4c-p1-case-route-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Album rev 2', ['Card'])
      const req1 = buildWholeSave(b1, { id: 'id-p1-case-r', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const renamed = await renameBoard(harness, 'Album rev 2.board.jsonl', { title: 'album rev 2' })
      expect(renamed.json).toEqual({ ok: true, file: 'album rev 2.board.jsonl' })
      expect(listOwnMdFiles(harness.folder)).toEqual(['album rev 2.md'])
      await expectReadingMatchesCommand(harness.folder, 'album rev 2.board.jsonl', 'after the case-only rename route')
    })
  })

  it('point 1, point 5, point 7: a change of capitals only whose old reading file is held answers as usual, and the next start ends with one reading file, right, under the new spelling', async () => {
    await withVault('yuriful-4c-p1-case-held-', { device: 'naky' }, async (harness) => {
      const b1 = makeColumnBoard('Album rev 2', ['Card'])
      const req1 = buildWholeSave(b1, { id: 'id-p1-case-h', savedBy: 'naky' }, null, { at: T_BASE })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      const oldMd = readingFilePath(harness.folder, 'Album rev 2.board.jsonl')

      const b2 = clone(b1)
      b2.title = 'album rev 2'
      const req2 = buildWholeSave(b2, { id: 'id-p1-case-h', savedBy: 'naky' }, req1.rev, { at: T_BASE + 1000 })
      const release = fakeHoldFileForMove(oldMd, 'EBUSY')
      try {
        const res2 = await saveBoard(harness, 'Album rev 2.board.jsonl', req2)
        expect(res2.status).toBe(200)
        expect(res2.json).toEqual({ ok: true, rev: req2.rev, file: 'album rev 2.board.jsonl' })
      } finally {
        await release()
      }

      await harness.stop()
      await harness.start()
      expect(listOwnMdFiles(harness.folder)).toEqual(['album rev 2.md'])
      await expectReadingMatchesCommand(harness.folder, 'album rev 2.board.jsonl', 'after the next start')
    })
  })
})

// =================================================================================================
// 14. The file holds the board in the reading order (R1 to R6, R31)
// =================================================================================================

/**
 * The tests above hold the file byte for byte against `answer(read)`, on boards whose cards stand in
 * one column, so they would pass if the file and the command both stopped using `readingOrderOf`, or
 * if the file were written in an order of its own. This one saves the board of
 * `orderSurfaces.testkit.ts`, which the reading order, the stand-in it replaced (top edge, then left
 * edge) and the order the board stores its records in each read differently, and holds the file it
 * writes against a text written out by hand from R2 and R4.
 */
describe('14. The file beside a board holds it in the reading order (R1 to R6, R31)', () => {
  it('R2, R4, R5, R31: a save writes the frames in rows, and in a frame and in no frame a photo, the note under it, then the photo level with it', async () => {
    await withPreparedVault(
      'yuriful-4c-order-',
      (folder) => {
        ORDER_BOARD_ASSETS.forEach((asset, i) => seedAssetFile(folder, makeAsset(asset.id, asset.name, asset.type, 10 + i, 64)))
        fs.mkdirSync(path.join(folder, 'boards'), { recursive: true })
      },
      { device: 'naky' },
      async (harness) => {
        const { title, frames, objects } = orderBoardDoc()
        const req = buildWholeSave({ title, frames, objects }, { id: 'id-grain', savedBy: 'naky' }, null, { at: T_BASE })
        const saved = await saveNewBoard(harness, req)
        expect(saved.status).toBe(200)
        expect(saved.json).toEqual({ ok: true, rev: req.rev, file: ORDER_BOARD_FILE })

        const expected = [
          '<!-- Written by Yuriful from "Grain study.board.jsonl". Changes made to this file are not read. -->',
          '',
          '# Grain study',
          '',
          '## Sleeves',
          '^fr-left',
          '',
          '![grain-sleeve-front.png](<../assets/grain-sleeve-front-aaaa0001aaaa0001aaaa0001aaaa0001.png>)',
          '*(no description yet)*',
          '^im-a',
          '',
          'Grain on the front, warm under the lamp',
          '^tx-a',
          '',
          '![grain-back-print.png](<../assets/grain-back-print-bbbb0002bbbb0002bbbb0002bbbb0002.png>)',
          '*(no description yet)*',
          '^im-b',
          '',
          '## Scans',
          '^fr-right',
          '',
          'Grain left visible in the scan',
          '^tx-right',
          '',
          '## Notes',
          '^fr-below',
          '',
          'Matte grain, no gloss',
          '^tx-below',
          '',
          '## Not in a frame',
          '',
          '![grain-poster.png](<../assets/grain-poster-cccc0003cccc0003cccc0003cccc0003.png>)',
          '*(no description yet)*',
          '^im-c',
          '',
          'Poster grain, coarser than the sleeve',
          '^tx-c',
          '',
          '![grain-ticket.png](<../assets/grain-ticket-dddd0004dddd0004dddd0004dddd0004.png>)',
          '*(no description yet)*',
          '^im-d',
          '',
        ].join('\n')
        expect(fs.readFileSync(readingFilePath(harness.folder, ORDER_BOARD_FILE), 'utf8')).toBe(expected)
      },
    )
  })
})
