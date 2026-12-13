// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 3a ("the server holds many boards", docs/agent-canvas-slice-3-plan.md):
 * rules B4 and B4a (server first save), B8 to B10 (list data), B24, B25, B37 to B40, Slice 2 rules 7
 * to 25 and 28 for each board, the routes fixed for the tests, and the points settled while these
 * tests were written (a board file that is not there is a board changed outside: 409 `conflict`,
 * `outside: true`; the `deleted` answer and HTTP 410 begin with the bin in step 3b).
 *
 * Every request goes directly over HTTP to the real vault server started via `startVault`, without
 * depending on `HttpBoardStore` or modifications to `vaultHarness.ts`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import { applyOps, invertOps } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import { boardStateEqual, clone, makeBoard, makeCompactText } from '../model/opsRules.testkit.ts'
import { boardFileName, findImageFile, imageFileName, pastedImageName } from '../model/vaultNames.ts'
import { snapshotFolderWithMtimes } from '../../server/readingCommand.testkit.ts'
import { textRevision } from './sha256.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import { TOKEN_COOKIE, VAULT_API_FORMAT, VAULT_HEADER, vaultTokenCookieName } from './vaultApi.ts'
import type { SaveRequest } from './vaultApi.ts'
import {
  fakeHoldByRefusingRename,
  fakeRefusingWrites,
  listBoardFiles,
  listDirEntries,
  makeAsset,
  snapshotTree,
} from './vaultRules.testkit.ts'
import {
  assertBoardHistoryMatchesFile,
  bearerHeaders,
  buildImageUploadBody,
  buildOpsSave,
  buildWholeSave,
  expectBoardsUnchanged,
  fakeHoldForReadAndWrite,
  fakeHoldRenameWithSignal,
  getAsset,
  getVaultInfo,
  getVaultKey,
  listBoards,
  loadBoard,
  makeSampleBoard,
  putAsset,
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
  snapshotBoardsDir,
  totalLocalHistoryBytes,
  withNamedPreparedVault,
  withPreparedVault,
} from './manyBoards.testkit.ts'
import type { BoardRow } from './manyBoards.testkit.ts'

const T_BASE = 1_700_000_000_000
const T_OLDER = 1_700_000_000_000 // 2023-11-14T22:13:20Z
const T_MIDDLE = 1_700_010_000_000 // +10,000 s
const T_NEWEST = 1_700_020_000_000 // +20,000 s
const T_LATEST = 1_700_030_000_000 // +30,000 s

function expectChangedCloseTo(actual: unknown, expectedMs: number, ctx: string): void {
  // Settled: `changed` is the time the file was last written, in milliseconds since the epoch, in every state.
  expect(typeof actual, `${ctx}: changed is numeric epoch ms`).toBe('number')
  expect(Number.isFinite(actual), `${ctx}: changed is finite`).toBe(true)
  expect(Math.abs((actual as number) - expectedMs), `${ctx}: changed matches file mtime`).toBeLessThanOrEqual(1000)
}

// =================================================================================================
// 1. GET /api/vault no longer answers with a board
// =================================================================================================

describe('1. GET /api/vault (Fixed for the tests: no board field)', () => {
  it('Fixed routes: GET /api/vault returns format, folder, device, and vault key without a board property on an empty folder', async () => {
    await withNamedPreparedVault('Studio folder', undefined, { device: 'naky' }, async (harness) => {
      const res = await getVaultInfo(harness)
      expect(res.status).toBe(200)
      expect(res.json).not.toBeNull()
      expect(res.json).toMatchObject({
        format: VAULT_API_FORMAT,
        folder: 'Studio folder',
        device: 'naky',
      })
      expect(typeof res.json!.vault).toBe('string')
      expect((res.json!.vault as string).length).toBeGreaterThan(0)
      expect('board' in res.json!).toBe(false)
      expect(res.json!.board).toBeUndefined()
    })
  })

  it('Fixed routes: GET /api/vault still omits board when the folder holds readable, newer, and unreadable boards', async () => {
    await withPreparedVault(
      'yuriful-3a-vault-info-',
      (folder) => {
        seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A note'), { id: 'id-a', savedBy: 'naky' }, T_OLDER)
        seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-future', title: 'Future', mtimeMs: T_MIDDLE })
        seedUnreadableBoardFile(folder, 'Broken.board.jsonl', T_NEWEST)
      },
      { device: 'naky' },
      async (harness) => {
        const res = await getVaultInfo(harness)
        expect(res.status).toBe(200)
        expect(res.json).not.toBeNull()
        expect(res.json).toMatchObject({
          format: VAULT_API_FORMAT,
          folder: path.basename(harness.folder),
          device: 'naky',
        })
        expect(typeof res.json!.vault).toBe('string')
        expect('board' in res.json!).toBe(false)
      },
    )
  })
})

// =================================================================================================
// 2. The list (GET /api/boards, B8 to B10)
// =================================================================================================

describe('2. GET /api/boards (rules B8 to B10)', () => {
  it('B8: an empty folder lists no boards and an empty deleted list', async () => {
    await withPreparedVault('yuriful-3a-list-empty-', undefined, { device: 'naky' }, async (harness) => {
      const res = await listBoards(harness)
      expect(res.status).toBe(200)
      expect(res.json).toEqual({ boards: [], deleted: [] })
    })
  })

  it('B8: one board is listed with its file, id, title, changed mtime, ok state, and empty deleted list', async () => {
    await withPreparedVault(
      'yuriful-3a-list-one-',
      (folder) => {
        seedBoardFile(
          folder,
          'Moodboard.board.jsonl',
          makeSampleBoard('Moodboard', 'Cover notes'),
          { id: 'board-mood-1', savedBy: 'naky' },
          T_MIDDLE,
        )
      },
      { device: 'naky' },
      async (harness) => {
        const res = await listBoards(harness)
        expect(res.status).toBe(200)
        expect(res.json?.deleted).toEqual([])
        expect(res.json?.boards).toHaveLength(1)
        const row = res.json!.boards[0]!
        expect(row.file).toBe('Moodboard.board.jsonl')
        expect(row.id).toBe('board-mood-1')
        expect(row.title).toBe('Moodboard')
        expect(row.state).toBe('ok')
        expectChangedCloseTo(row.changed, T_MIDDLE, 'Moodboard row')
      },
    )
  })

  it('B8: three boards are ordered newest first by file mtime and reorder when an older file is rewritten later', async () => {
    await withPreparedVault(
      'yuriful-3a-list-order-',
      (folder) => {
        // Choose filenames whose alphabetical order differs from mtime order so sorting by name fails.
        seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Oldest'), { id: 'id-alpha', savedBy: 'naky' }, T_OLDER)
        seedBoardFile(folder, 'Zeta.board.jsonl', makeSampleBoard('Zeta', 'Newest'), { id: 'id-zeta', savedBy: 'naky' }, T_NEWEST)
        seedBoardFile(folder, 'Middle.board.jsonl', makeSampleBoard('Middle', 'Mid'), { id: 'id-middle', savedBy: 'naky' }, T_MIDDLE)
      },
      { device: 'naky' },
      async (harness) => {
        const first = await listBoards(harness)
        expect(first.status).toBe(200)
        expect(first.json?.deleted).toEqual([])
        expect(first.json?.boards.map((r) => r.file)).toEqual([
          'Zeta.board.jsonl',
          'Middle.board.jsonl',
          'Alpha.board.jsonl',
        ])
        expect(first.json?.boards.map((r) => ({ file: r.file, id: r.id, title: r.title, state: r.state }))).toEqual([
          { file: 'Zeta.board.jsonl', id: 'id-zeta', title: 'Zeta', state: 'ok' },
          { file: 'Middle.board.jsonl', id: 'id-middle', title: 'Middle', state: 'ok' },
          { file: 'Alpha.board.jsonl', id: 'id-alpha', title: 'Alpha', state: 'ok' },
        ])
        expectChangedCloseTo(first.json!.boards[0]!.changed, T_NEWEST, 'Zeta')
        expectChangedCloseTo(first.json!.boards[1]!.changed, T_MIDDLE, 'Middle')
        expectChangedCloseTo(first.json!.boards[2]!.changed, T_OLDER, 'Alpha')

        // Move Alpha's mtime ahead of Zeta: Alpha must move to the top of the list.
        setFileMtime(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'), T_LATEST)
        const second = await listBoards(harness)
        expect(second.status).toBe(200)
        expect(second.json?.boards.map((r) => r.file)).toEqual([
          'Alpha.board.jsonl',
          'Zeta.board.jsonl',
          'Middle.board.jsonl',
        ])
        expectChangedCloseTo(second.json!.boards[0]!.changed, T_LATEST, 'Alpha after utimes')
      },
    )
  })

  it('B9: two boards sharing one title are both listed with their distinct file names and ids', async () => {
    await withPreparedVault(
      'yuriful-3a-list-duptitle-',
      (folder) => {
        seedBoardFile(
          folder,
          'Moodboard.board.jsonl',
          makeSampleBoard('Moodboard', 'First'),
          { id: 'id-mood-1', savedBy: 'naky' },
          T_OLDER,
        )
        seedBoardFile(
          folder,
          'Moodboard 2.board.jsonl',
          makeSampleBoard('Moodboard', 'Second'),
          { id: 'id-mood-2', savedBy: 'naky' },
          T_NEWEST,
        )
      },
      { device: 'naky' },
      async (harness) => {
        const res = await listBoards(harness)
        expect(res.status).toBe(200)
        expect(res.json?.deleted).toEqual([])
        expect(res.json?.boards).toHaveLength(2)
        expect(res.json?.boards.map((r) => ({ file: r.file, id: r.id, title: r.title, state: r.state }))).toEqual([
          { file: 'Moodboard 2.board.jsonl', id: 'id-mood-2', title: 'Moodboard', state: 'ok' },
          { file: 'Moodboard.board.jsonl', id: 'id-mood-1', title: 'Moodboard', state: 'ok' },
        ])
      },
    )
  })

  it('B10: a newer-format board file and an unreadable board file are listed with null id and title and their exact states', async () => {
    await withPreparedVault(
      'yuriful-3a-list-b10-',
      (folder) => {
        seedBoardFile(folder, 'Good.board.jsonl', makeSampleBoard('Good board', 'Healthy'), { id: 'id-good', savedBy: 'naky' }, T_OLDER)
        seedNewerBoardFile(folder, 'Future.board.jsonl', {
          id: 'id-should-stay-null',
          title: 'Title should stay null',
          format: 99,
          mtimeMs: T_MIDDLE,
        })
        seedUnreadableBoardFile(folder, 'Corrupt.board.jsonl', T_NEWEST)
      },
      { device: 'naky' },
      async (harness) => {
        const beforeBoards = snapshotBoardsDir(harness.folder)
        const res = await listBoards(harness)
        expect(res.status).toBe(200)
        expect(res.json?.deleted).toEqual([])
        expect(res.json?.boards.map((r) => ({ file: r.file, id: r.id, title: r.title, state: r.state }))).toEqual([
          { file: 'Corrupt.board.jsonl', id: null, title: null, state: 'unreadable' },
          { file: 'Future.board.jsonl', id: null, title: null, state: 'newer' },
          { file: 'Good.board.jsonl', id: 'id-good', title: 'Good board', state: 'ok' },
        ])
        expectChangedCloseTo(res.json!.boards[0]!.changed, T_NEWEST, 'Corrupt')
        expectChangedCloseTo(res.json!.boards[1]!.changed, T_MIDDLE, 'Future')
        expectChangedCloseTo(res.json!.boards[2]!.changed, T_OLDER, 'Good')
        expectBoardsUnchanged(harness.folder, beforeBoards, new Set(), 'GET /api/boards leaves files untouched')
      },
    )
  })

  it(
    'B10: a board file held by another program is listed with state busy and null id and title beside readable boards',
    async () => {
      await withPreparedVault(
        'yuriful-3a-list-busy-',
        (folder) => {
          seedBoardFile(folder, 'Good.board.jsonl', makeSampleBoard('Good', 'Readable'), { id: 'id-good', savedBy: 'naky' }, T_OLDER)
          seedBoardFile(folder, 'Held.board.jsonl', makeSampleBoard('Held', 'Locked'), { id: 'id-held', savedBy: 'naky' }, T_NEWEST)
        },
        { device: 'naky' },
        async (harness) => {
          const release = fakeHoldForReadAndWrite(path.join(harness.folder, 'boards', 'Held.board.jsonl'))
          try {
            // Settled: a held file is listed as `busy` at once (the list does not wait the two seconds of
            // rule 17), with `id` and `title` null and `changed` still the file's time.
            const started = Date.now()
            const res = await listBoards(harness)
            expect(Date.now() - started, 'the list does not wait for a held file').toBeLessThan(1500)
            expect(res.status).toBe(200)
            expect(res.json?.deleted).toEqual([])
            expect(res.json?.boards.map((r) => ({ file: r.file, id: r.id, title: r.title, state: r.state }))).toEqual([
              { file: 'Held.board.jsonl', id: null, title: null, state: 'busy' },
              { file: 'Good.board.jsonl', id: 'id-good', title: 'Good', state: 'ok' },
            ])
            expectChangedCloseTo(res.json!.boards[0]!.changed, T_NEWEST, 'Held row')
            expectChangedCloseTo(res.json!.boards[1]!.changed, T_OLDER, 'Good row')
          } finally {
            await release()
          }
        },
      )
    },
    15_000,
  )

  it('B8: files in boards/ that do not end in .board.jsonl are not listed', async () => {
    await withPreparedVault(
      'yuriful-3a-list-filter-',
      (folder) => {
        const boardsDir = path.join(folder, 'boards')
        fs.mkdirSync(boardsDir, { recursive: true })
        seedBoardFile(folder, 'Real.board.jsonl', makeSampleBoard('Real', 'Kept'), { id: 'id-real', savedBy: 'naky' }, T_MIDDLE)
        fs.writeFileSync(path.join(boardsDir, 'notes.txt'), 'not a board\n', 'utf8')
        fs.writeFileSync(path.join(boardsDir, 'draft.jsonl'), '{"yuriful":"board"}\n', 'utf8')
        fs.writeFileSync(path.join(boardsDir, 'Real.board.jsonl.bak'), 'backup\n', 'utf8')
        fs.writeFileSync(path.join(boardsDir, '.yuriful-tmp-other-0123456789ab.tmp'), 'temp\n', 'utf8')
        fs.mkdirSync(path.join(boardsDir, 'Nested.board.jsonl'), { recursive: true })
        // Settled: a file whose name starts with a dot is not a board (macOS writes `._Moodboard.board.jsonl`).
        fs.writeFileSync(path.join(boardsDir, '._Real.board.jsonl'), 'resource fork\n', 'utf8')
      },
      { device: 'naky' },
      async (harness) => {
        const res = await listBoards(harness)
        expect(res.status).toBe(200)
        expect(res.json?.deleted).toEqual([])
        expect(res.json?.boards.map((r) => r.file)).toEqual(['Real.board.jsonl'])
      },
    )
  })
})

// =================================================================================================
// 3. Load (GET /api/boards/<file>)
// =================================================================================================

describe('3. GET /api/boards/<file> (load, B1, B5, B37, rules 24 and 25)', () => {
  it('B37: each of three boards loads with its own text, revision, and images only', async () => {
    const imgA = makeAsset('aaaa1111bbbb2222cccc3333dddd4444', 'alpha.png', 'image/png', 1, 64)
    const imgB = makeAsset('bbbb1111cccc2222dddd3333eeee5555', 'beta.jpg', 'image/jpeg', 2, 96)
    const missingId = 'cccc1111dddd2222eeee3333ffff6666'

    let seededA!: ReturnType<typeof seedBoardFile>
    let seededB!: ReturnType<typeof seedBoardFile>
    let seededC!: ReturnType<typeof seedBoardFile>
    let assetFileA!: string
    let assetFileB!: string

    await withPreparedVault(
      'yuriful-3a-load-three-',
      (folder) => {
        assetFileA = seedAssetFile(folder, imgA).file
        assetFileB = seedAssetFile(folder, imgB).file
        seededA = seedBoardFile(
          folder,
          'Alpha.board.jsonl',
          makeSampleBoard('Alpha', 'Alpha only', { assetIds: [imgA.id] }),
          { id: 'id-a', savedBy: 'naky' },
          T_OLDER,
        )
        seededB = seedBoardFile(
          folder,
          'Beta.board.jsonl',
          makeSampleBoard('Beta', 'Beta only', { assetIds: [imgB.id] }),
          { id: 'id-b', savedBy: 'naky' },
          T_MIDDLE,
        )
        seededC = seedBoardFile(
          folder,
          'Gamma.board.jsonl',
          makeSampleBoard('Gamma', 'Gamma with missing image', { assetIds: [missingId] }),
          { id: 'id-c', savedBy: 'naky' },
          T_NEWEST,
        )
      },
      { device: 'naky' },
      async (harness) => {
        const resA = await loadBoard(harness, 'Alpha.board.jsonl')
        expect(resA.status).toBe(200)
        expect(resA.json).toEqual({
          state: 'ok',
          device: 'naky',
          file: 'Alpha.board.jsonl',
          rev: seededA.rev,
          text: seededA.text,
          images: [[imgA.id, assetFileA]],
        })

        const resB = await loadBoard(harness, 'Beta.board.jsonl')
        expect(resB.status).toBe(200)
        expect(resB.json).toEqual({
          state: 'ok',
          device: 'naky',
          file: 'Beta.board.jsonl',
          rev: seededB.rev,
          text: seededB.text,
          images: [[imgB.id, assetFileB]],
        })

        const resC = await loadBoard(harness, 'Gamma.board.jsonl')
        expect(resC.status).toBe(200)
        expect(resC.json).toEqual({
          state: 'ok',
          device: 'naky',
          file: 'Gamma.board.jsonl',
          rev: seededC.rev,
          text: seededC.text,
          images: [[missingId, null]],
        })
      },
    )
  })

  it('B1 / B37: a board file name with spaces and non-ASCII letters loads when URL-encoded', async () => {
    const fileName = 'Studio café — ジャケット.board.jsonl'
    let seeded!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-load-unicode-',
      (folder) => {
        seedBoardFile(folder, '00-First.board.jsonl', makeSampleBoard('First', 'Distractor'), { id: 'id-first', savedBy: 'naky' })
        seeded = seedBoardFile(
          folder,
          fileName,
          makeSampleBoard('Studio café — ジャケット', 'Unicode note'),
          { id: 'id-unicode', savedBy: 'naky' },
        )
      },
      { device: 'naky' },
      async (harness) => {
        const res = await loadBoard(harness, fileName)
        expect(res.status).toBe(200)
        expect(res.json).toEqual({
          state: 'ok',
          device: 'naky',
          file: fileName,
          rev: seeded.rev,
          text: seeded.text,
          images: [],
        })
      },
    )
  })

  // Hold through several retries. The store contract checks the full two-second window.
  it(
    'B37 / rule 24: loading a newer, unreadable, or held board answers with its state and leaves every file untouched',
    async () => {
      await withPreparedVault(
        'yuriful-3a-load-states-',
        (folder) => {
          seedBoardFile(folder, 'Good.board.jsonl', makeSampleBoard('Good', 'Ok'), { id: 'id-good', savedBy: 'naky' })
          seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-fut', title: 'Future', format: 7 })
          seedUnreadableBoardFile(folder, 'Corrupt.board.jsonl')
          seedBoardFile(folder, 'Held.board.jsonl', makeSampleBoard('Held', 'Locked'), { id: 'id-held', savedBy: 'naky' })
        },
        { device: 'naky', busyWaitMs: 150 },
        async (harness) => {
          const beforeBoards = snapshotBoardsDir(harness.folder)

          const newer = await loadBoard(harness, 'Future.board.jsonl')
          expect(newer.status).toBe(200)
          expect(newer.json).toMatchObject({ state: 'newer', device: 'naky' })
          expect(typeof newer.json?.detail).toBe('string')

          const unreadable = await loadBoard(harness, 'Corrupt.board.jsonl')
          expect(unreadable.status).toBe(200)
          expect(unreadable.json).toMatchObject({ state: 'unreadable', device: 'naky' })
          expect(typeof unreadable.json?.detail).toBe('string')

          const release = fakeHoldForReadAndWrite(path.join(harness.folder, 'boards', 'Held.board.jsonl'))
          try {
            const busy = await loadBoard(harness, 'Held.board.jsonl')
            expect(busy.status).toBe(200)
            expect(busy.json).toEqual({ state: 'busy', device: 'naky', file: 'Held.board.jsonl' })
          } finally {
            await release()
          }

          expectBoardsUnchanged(harness.folder, beforeBoards, new Set(), 'loading non-ok boards touches nothing')
        },
      )
    },
    15_000,
  )

  it('B5 / Fixed routes: loading a board file that does not exist answers { state: "gone" }', async () => {
    await withPreparedVault(
      'yuriful-3a-load-gone-',
      (folder) => {
        seedBoardFile(folder, 'Existing.board.jsonl', makeSampleBoard('Existing', 'Present'), { id: 'id-ex', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        // Settled: `{ state: 'gone' }` is answered with HTTP 200 and `device`, like every other state of a load.
        const res = await loadBoard(harness, 'Missing.board.jsonl')
        expect(res.status).toBe(200)
        expect(res.json).toEqual({ state: 'gone', device: 'naky' })
      },
    )

    // Also on an empty folder.
    await withPreparedVault('yuriful-3a-load-gone-empty-', undefined, { device: 'naky' }, async (harness) => {
      const res = await loadBoard(harness, 'Anything.board.jsonl')
      expect(res.status).toBe(200)
      expect(res.json).toEqual({ state: 'gone', device: 'naky' })
    })
  })

  it('B37 / rule 28: file names trying to leave boards/ (..%2F, slash, backslash, malformed encoding), or not board names, are refused with 400 and nothing outside is read', async () => {
    const secretText = serializeBoardOrThrow(makeSampleBoard('Secret Outside', 'TOP_SECRET_OUTSIDE'), {
      id: 'id-secret-outside',
      savedBy: 'naky',
    })
    const nestedText = serializeBoardOrThrow(makeSampleBoard('Nested Inside', 'TOP_SECRET_NESTED'), {
      id: 'id-secret-nested',
      savedBy: 'naky',
    })

    await withPreparedVault(
      'yuriful-3a-load-traversal-',
      (folder) => {
        seedBoardFile(folder, 'Normal.board.jsonl', makeSampleBoard('Normal', 'Public'), { id: 'id-norm', savedBy: 'naky' })
        fs.writeFileSync(path.join(folder, 'Secret.board.jsonl'), secretText, 'utf8')
        fs.mkdirSync(path.join(folder, 'boards', 'sub'), { recursive: true })
        fs.writeFileSync(path.join(folder, 'boards', 'sub', 'Nested.board.jsonl'), nestedText, 'utf8')
        fs.writeFileSync(path.join(folder, 'boards', 'plain.txt'), 'NOT_A_BOARD_FILE\n', 'utf8')
      },
      { device: 'naky' },
      async (harness) => {
        const port = Number(new URL(harness.url).port)
        const headers = { Host: `127.0.0.1:${port}`, ...bearerHeaders(harness) }
        const beforeTree = snapshotTree(harness.folder)

        const badPaths = [
          '/api/boards/..%2FSecret.board.jsonl',
          '/api/boards/..%5CSecret.board.jsonl',
          '/api/boards/..%2F..%2FSecret.board.jsonl',
          '/api/boards/sub%2FNested.board.jsonl',
          '/api/boards/sub%5CNested.board.jsonl',
          '/api/boards/sub/Nested.board.jsonl',
          '/api/boards/%2e%2e%2fSecret.board.jsonl',
          '/api/boards/%E0%A4%A',
          // Settled: a name that does not end in .board.jsonl, or starts with a dot, is not a board's name.
          '/api/boards/plain.txt',
          '/api/boards/._Normal.board.jsonl',
          '/api/boards/.board.jsonl',
        ]

        for (const badPath of badPaths) {
          // Settled: a board name that is not a plain file name is refused with HTTP 400 `bad-request`.
          const res = await rawLoopbackRequest(port, badPath, 'GET', headers)
          expect(res.status, `${badPath}: refused with 400`).toBe(400)
          expect(res.json?.error, `${badPath}: bad-request`).toBe('bad-request')
          expect(res.bodyText, `${badPath}: must not leak outside file`).not.toContain('TOP_SECRET_OUTSIDE')
          expect(res.bodyText, `${badPath}: must not leak nested file`).not.toContain('TOP_SECRET_NESTED')
        }

        // A file inside boards/ that does not end in .board.jsonl must never be read as a board.
        const nonBoard = await loadBoard(harness, 'plain.txt')
        expect(nonBoard.status).toBe(400)
        expect(nonBoard.text).not.toContain('NOT_A_BOARD_FILE')
        expect(nonBoard.json?.state).not.toBe('ok')

        expect(snapshotTree(harness.folder)).toBe(beforeTree)
      },
    )
  })
})

// =================================================================================================
// 4. Save (POST /api/boards/<file>/save, B37, B38, rules 14 to 19, W1, W2)
// =================================================================================================

describe('4. POST /api/boards/<file>/save (rules B37, B38, and Slice 2 rules 14 to 19, W1, W2)', () => {
  it('B37 / rule 14a: saving one board (whole board and ops-only) changes only that file and leaves sibling boards byte-for-byte identical', async () => {
    const boardA = makeSampleBoard('Alpha', 'Alpha original')
    const boardB1 = makeSampleBoard('Beta', 'Beta original')
    const boardC = makeSampleBoard('Gamma', 'Gamma original')
    let seedB!: ReturnType<typeof seedBoardFile>

    await withPreparedVault(
      'yuriful-3a-save-isolated-',
      (folder) => {
        seedBoardFile(folder, 'Alpha.board.jsonl', boardA, { id: 'id-a', savedBy: 'naky' })
        seedB = seedBoardFile(folder, 'Beta.board.jsonl', boardB1, { id: 'id-b', savedBy: 'naky' })
        seedBoardFile(folder, 'Gamma.board.jsonl', boardC, { id: 'id-c', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const beforeAlpha = readBoardBytes(harness.folder, 'Alpha.board.jsonl')
        const beforeGamma = readBoardBytes(harness.folder, 'Gamma.board.jsonl')
        // The siblings' reading files, written when Yuriful started (Slice 4, step 4c), are not touched by a save to Beta either.
        const siblingReadings = () => ['Alpha.md', 'Gamma.md'].map((n) => snapshotFolderWithMtimes(path.join(harness.folder, 'boards', n)))
        const beforeReadings = siblingReadings()

        // 1. Whole-board save to Beta.
        const boardB2 = makeSampleBoard('Beta', 'Beta whole edit')
        const reqWhole = buildWholeSave(boardB2, { id: 'id-b', savedBy: 'naky' }, seedB.rev, { at: T_BASE + 100 })
        const res1 = await saveBoard(harness, 'Beta.board.jsonl', reqWhole)
        expect(res1.status).toBe(200)
        expect(res1.json).toEqual({ ok: true, rev: reqWhole.rev, file: 'Beta.board.jsonl' })
        expect(readBoardBytes(harness.folder, 'Beta.board.jsonl').toString('utf8')).toBe(reqWhole.text)
        expect(readBoardBytes(harness.folder, 'Alpha.board.jsonl').equals(beforeAlpha)).toBe(true)
        expect(readBoardBytes(harness.folder, 'Gamma.board.jsonl').equals(beforeGamma)).toBe(true)

        // 2. Ops-only save (rule 14a) to Beta.
        const boardB3 = clone(boardB2)
        boardB3.objects.push(makeCompactText('txt-ops', { text: 'Added by ops' }))
        const reqOps = buildOpsSave(boardB2, boardB3, { id: 'id-b', savedBy: 'naky' }, reqWhole.rev, { at: T_BASE + 200 })
        expect(reqOps.text).toBeUndefined()
        const res2 = await saveBoard(harness, 'Beta.board.jsonl', reqOps)
        expect(res2.status).toBe(200)
        expect(res2.json).toEqual({ ok: true, rev: reqOps.rev, file: 'Beta.board.jsonl' })

        const parsedB3 = readBoardFile(readBoardBytes(harness.folder, 'Beta.board.jsonl').toString('utf8'))
        expect(parsedB3.ok).toBe(true)
        if (parsedB3.ok) expect(boardStateEqual(parsedB3.board, boardB3)).toBe(true)
        expect(readBoardBytes(harness.folder, 'Alpha.board.jsonl').equals(beforeAlpha)).toBe(true)
        expect(readBoardBytes(harness.folder, 'Gamma.board.jsonl').equals(beforeGamma)).toBe(true)
        expect(siblingReadings()).toEqual(beforeReadings)
        expect(listDirEntries(path.join(harness.folder, 'boards'))).toEqual([
          'Alpha.board.jsonl',
          'Alpha.md',
          'Beta.board.jsonl',
          'Beta.md',
          'Gamma.board.jsonl',
          'Gamma.md',
        ])
      },
    )
  })

  it('B37 / rule 14: each board has its own revision — saving A does not make B conflict, and saving A with B’s revision conflicts', async () => {
    let seedA!: ReturnType<typeof seedBoardFile>
    let seedB!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-save-revs-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A1'), { id: 'id-a', savedBy: 'naky' })
        seedB = seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'B1'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        // Save A against A's rev.
        const saveA = buildWholeSave(makeSampleBoard('Alpha', 'A2'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
        const resA = await saveBoard(harness, 'Alpha.board.jsonl', saveA)
        expect(resA.status).toBe(200)
        expect(resA.json).toEqual({ ok: true, rev: saveA.rev, file: 'Alpha.board.jsonl' })

        // Saving B against B's original rev still succeeds.
        const saveB = buildWholeSave(makeSampleBoard('Beta', 'B2'), { id: 'id-b', savedBy: 'naky' }, seedB.rev)
        const resB = await saveBoard(harness, 'Beta.board.jsonl', saveB)
        expect(resB.status).toBe(200)
        expect(resB.json).toEqual({ ok: true, rev: saveB.rev, file: 'Beta.board.jsonl' })

        // Saving A using B's current rev must be refused as a conflict and write nothing.
        const before = snapshotBoardsDir(harness.folder)
        const wrongRev = buildWholeSave(makeSampleBoard('Alpha', 'A3 wrong rev'), { id: 'id-a', savedBy: 'naky' }, saveB.rev)
        const resWrong = await saveBoard(harness, 'Alpha.board.jsonl', wrongRev)
        expect(resWrong.status).toBe(409)
        expect(resWrong.json).toMatchObject({ ok: false, error: 'conflict' })
        expectBoardsUnchanged(harness.folder, before)
      },
    )
  })

  it('B38: two saves made together to two different boards both succeed', async () => {
    let seedA!: ReturnType<typeof seedBoardFile>
    let seedB!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-b38-two-boards-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A1'), { id: 'id-a', savedBy: 'naky' })
        seedB = seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'B1'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const reqA = buildWholeSave(makeSampleBoard('Alpha', 'A2'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
        const reqB = buildWholeSave(makeSampleBoard('Beta', 'B2'), { id: 'id-b', savedBy: 'naky' }, seedB.rev)

        const [resA, resB] = await Promise.all([
          saveBoard(harness, 'Alpha.board.jsonl', reqA),
          saveBoard(harness, 'Beta.board.jsonl', reqB),
        ])

        expect(resA.status).toBe(200)
        expect(resA.json).toEqual({ ok: true, rev: reqA.rev, file: 'Alpha.board.jsonl' })
        expect(resB.status).toBe(200)
        expect(resB.json).toEqual({ ok: true, rev: reqB.rev, file: 'Beta.board.jsonl' })

        expect(readBoardBytes(harness.folder, 'Alpha.board.jsonl').toString('utf8')).toBe(reqA.text)
        expect(readBoardBytes(harness.folder, 'Beta.board.jsonl').toString('utf8')).toBe(reqB.text)
      },
    )
  })

  it(
    'B38: a save to board B completes without waiting for a blocked save on board A',
    async () => {
      let seedA!: ReturnType<typeof seedBoardFile>
      let seedB!: ReturnType<typeof seedBoardFile>
      await withPreparedVault(
        'yuriful-3a-b38-no-wait-',
        (folder) => {
          seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A1'), { id: 'id-a', savedBy: 'naky' })
          seedB = seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'B1'), { id: 'id-b', savedBy: 'naky' })
        },
        { device: 'naky' },
        async (harness) => {
          const hold = fakeHoldRenameWithSignal(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'))
          try {
            const reqA = buildWholeSave(makeSampleBoard('Alpha', 'A2 held'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
            const reqB = buildWholeSave(makeSampleBoard('Beta', 'B2 fast'), { id: 'id-b', savedBy: 'naky' }, seedB.rev)

            let aSettled = false
            const saveAPromise = saveBoard(harness, 'Alpha.board.jsonl', reqA).finally(() => {
              aSettled = true
            })

            // Wait until Alpha's save is actively inside its rename retry loop.
            await hold.firstAttempt

            // Beta's save must complete while Alpha is still waiting on its hold.
            const resB = await saveBoard(harness, 'Beta.board.jsonl', reqB)
            expect(resB.status).toBe(200)
            expect(resB.json).toEqual({ ok: true, rev: reqB.rev, file: 'Beta.board.jsonl' })
            expect(aSettled, 'Beta finished while Alpha was still blocked on its rename hold').toBe(false)

            // Releasing Alpha lets Alpha finish its retry and succeed too.
            hold.release()
            const resA = await saveAPromise
            expect(resA.status).toBe(200)
            expect(resA.json).toEqual({ ok: true, rev: reqA.rev, file: 'Alpha.board.jsonl' })
          } finally {
            hold.release()
          }
        },
      )
    },
    15_000,
  )

  it('B38 / rule 14b: two saves made together against the same revision of one board give one success and one conflict', async () => {
    let seedA!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-b38-same-board-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Base'), { id: 'id-a', savedBy: 'naky' })
        seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'Sibling'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const betaBefore = readBoardBytes(harness.folder, 'Beta.board.jsonl')
        const req1 = buildWholeSave(makeSampleBoard('Alpha', 'Tab 1 winner'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
        const req2 = buildWholeSave(makeSampleBoard('Alpha', 'Tab 2 winner'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)

        const [res1, res2] = await Promise.all([
          saveBoard(harness, 'Alpha.board.jsonl', req1),
          saveBoard(harness, 'Alpha.board.jsonl', req2),
        ])

        const ok = [res1, res2].filter((r) => r.status === 200)
        const conflicts = [res1, res2].filter((r) => r.status === 409)
        expect(ok).toHaveLength(1)
        expect(conflicts).toHaveLength(1)
        expect(conflicts[0]!.json).toEqual({ ok: false, error: 'conflict', outside: false })

        const winnerText = res1.status === 200 ? req1.text : req2.text
        expect(readBoardBytes(harness.folder, 'Alpha.board.jsonl').toString('utf8')).toBe(winnerText)
        expect(readBoardBytes(harness.folder, 'Beta.board.jsonl').equals(betaBefore)).toBe(true)
      },
    )
  })

  it('B37 / rules 14 and 19: stale revision is refused with nothing written; outside edit gives outside: true; lost revision in mine succeeds', async () => {
    await withPreparedVault('yuriful-3a-save-r14-r19-', undefined, { device: 'naky' }, async (harness) => {
      const a1 = makeSampleBoard('Alpha', 'Version 1')
      const initReq = buildWholeSave(a1, { id: 'id-a', savedBy: 'naky' }, null, { at: T_BASE })
      const created = await saveNewBoard(harness, initReq)
      expect(created.status).toBe(200)
      const file = created.json!.file as string

      // Save version 2 through Yuriful.
      const a2 = makeSampleBoard('Alpha', 'Version 2')
      const req2 = buildWholeSave(a2, { id: 'id-a', savedBy: 'naky' }, initReq.rev, { at: T_BASE + 100 })
      expect((await saveBoard(harness, file, req2)).status).toBe(200)

      // Stale save against version 1: refused with conflict (outside: false) and nothing written.
      const beforeStale = snapshotTree(harness.folder)
      const staleReq = buildWholeSave(makeSampleBoard('Alpha', 'Stale'), { id: 'id-a', savedBy: 'naky' }, initReq.rev)
      const staleRes = await saveBoard(harness, file, staleReq)
      expect(staleRes.status).toBe(409)
      expect(staleRes.json).toEqual({ ok: false, error: 'conflict', outside: false })
      expect(snapshotTree(harness.folder)).toBe(beforeStale)

      // Rule 19: save against version 1 naming version 2 in `mine` succeeds.
      const a3 = makeSampleBoard('Alpha', 'Version 3 via mine')
      const mineReq = buildWholeSave(a3, { id: 'id-a', savedBy: 'naky' }, initReq.rev, { mine: [req2.rev], at: T_BASE + 200 })
      const mineRes = await saveBoard(harness, file, mineReq)
      expect(mineRes.status).toBe(200)
      expect(mineRes.json).toEqual({ ok: true, rev: mineReq.rev, file })

      // Outside edit on disk: save against version 3 is refused with conflict (outside: true) and nothing written.
      const outsideBoard = makeSampleBoard('Alpha', 'Edited outside')
      const outsideText = serializeBoardOrThrow(outsideBoard, { id: 'id-a', savedBy: 'yoru' })
      fs.writeFileSync(path.join(harness.folder, 'boards', file), outsideText, 'utf8')
      const outsideBytes = readBoardBytes(harness.folder, file)

      const afterOutReq = buildWholeSave(makeSampleBoard('Alpha', 'Overwrites outside'), { id: 'id-a', savedBy: 'naky' }, mineReq.rev)
      const afterOutRes = await saveBoard(harness, file, afterOutReq)
      expect(afterOutRes.status).toBe(409)
      expect(afterOutRes.json).toEqual({ ok: false, error: 'conflict', outside: true })
      expect(readBoardBytes(harness.folder, file).equals(outsideBytes)).toBe(true)
    })
  })

  it('B37 / rule 14a: an ops-only save whose ops do not produce the named rev answers 412 need-board with nothing written', async () => {
    const b1 = makeSampleBoard('Alpha', 'Start')
    let seedA!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-save-needboard-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', b1, { id: 'id-a', savedBy: 'naky' })
        seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'Sibling'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const before = snapshotBoardsDir(harness.folder)
        const target = makeSampleBoard('Alpha', 'Expected board')
        const wrongOps = buildOpsSave(b1, makeSampleBoard('Alpha', 'Different board'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
        const mismatched: SaveRequest = {
          base: seedA.rev,
          rev: textRevision(serializeBoardOrThrow(target, { id: 'id-a', savedBy: 'naky' })),
          ops: wrongOps.ops,
        }
        const res = await saveBoard(harness, 'Alpha.board.jsonl', mismatched)
        expect(res.status).toBe(412)
        expect(res.json).toEqual({ ok: false, error: 'need-board' })
        expectBoardsUnchanged(harness.folder, before)
      },
    )
  })

  it(
    'B37 / rules 15, 17, W1, W2: refused saves to one board leave both that board and every sibling board untouched',
    async () => {
      let seedA!: ReturnType<typeof seedBoardFile>
      await withNamedPreparedVault(
        'Morning references',
        (folder) => {
          seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A1'), { id: 'id-a', savedBy: 'naky' })
          seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'B1'), { id: 'id-b', savedBy: 'naky' })
          seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-f', title: 'Future', format: 3 })
          seedUnreadableBoardFile(folder, 'Broken.board.jsonl')
        },
        { device: 'naky', busyWaitMs: 150 },
        async (harness) => {
          const before = snapshotBoardsDir(harness.folder)

          // Missing image (422).
          const missingReq = buildWholeSave(
            makeSampleBoard('Alpha', 'Missing img', { assetIds: ['ghost-asset-0001'] }),
            { id: 'id-a', savedBy: 'naky' },
            seedA.rev,
          )
          const missingRes = await saveBoard(harness, 'Alpha.board.jsonl', missingReq)
          expect(missingRes.status).toBe(422)
          expect(missingRes.json).toEqual({ ok: false, error: 'missing', ids: ['ghost-asset-0001'] })

          // Unstorable (non-canonical board text, 422).
          const nonCanonical = `${serializeBoardOrThrow(makeSampleBoard('Alpha', 'Space'), { id: 'id-a', savedBy: 'naky' })} `
          const unstorableRes = await saveBoard(harness, 'Alpha.board.jsonl', {
            base: seedA.rev,
            rev: textRevision(nonCanonical),
            text: nonCanonical,
          })
          expect(unstorableRes.status).toBe(422)
          expect(unstorableRes.json?.error).toBe('unstorable')

          // Bad request (400).
          const badRes = await saveBoard(harness, 'Alpha.board.jsonl', 'not-json')
          expect(badRes.status).toBe(400)
          expect(badRes.json?.error).toBe('bad-request')

          // Newer board file (409 newer).
          const newerSave = buildWholeSave(makeSampleBoard('Future', 'Overwrite'), { id: 'id-f', savedBy: 'naky' }, seedA.rev)
          const newerRes = await saveBoard(harness, 'Future.board.jsonl', newerSave)
          expect(newerRes.status).toBe(409)
          expect(newerRes.json?.error).toBe('newer')

          // Unreadable board file (409 conflict).
          const brokenSave = buildWholeSave(makeSampleBoard('Broken', 'Overwrite'), { id: 'id-x', savedBy: 'naky' }, seedA.rev)
          const brokenRes = await saveBoard(harness, 'Broken.board.jsonl', brokenSave)
          expect(brokenRes.status).toBe(409)
          expect(brokenRes.json?.error).toBe('conflict')

          // Busy board file (503 busy, rule 17).
          const releaseHold = fakeHoldByRefusingRename(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'))
          try {
            const busyReq = buildWholeSave(makeSampleBoard('Alpha', 'While held'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
            const busyRes = await saveBoard(harness, 'Alpha.board.jsonl', busyReq)
            expect(busyRes.status).toBe(503)
            expect(busyRes.json).toEqual({ ok: false, error: 'busy', file: 'Alpha.board.jsonl' })
          } finally {
            await releaseHold()
          }

          // Cannot-write boards/ (507, rules W1 & W2).
          const releaseNoWrite = fakeRefusingWrites(path.join(harness.folder, 'boards'), 'EACCES')
          try {
            const nwReq = buildWholeSave(makeSampleBoard('Alpha', 'Read-only dir'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
            const nwRes = await saveBoard(harness, 'Alpha.board.jsonl', nwReq)
            expect(nwRes.status).toBe(507)
            expect(nwRes.json).toEqual({
              ok: false,
              error: 'cannot-write',
              reason: 'permission',
              place: 'Morning references/boards',
              code: 'EACCES',
            })
          } finally {
            await releaseNoWrite()
          }

          // Path traversal on save (400, settled).
          const port = Number(new URL(harness.url).port)
          const travReq = buildWholeSave(makeSampleBoard('Escape', 'Nope'), { id: 'id-esc', savedBy: 'naky' }, seedA.rev)
          const travRes = await rawLoopbackRequest(
            port,
            '/api/boards/..%2FEscape.board.jsonl/save',
            'POST',
            { Host: `127.0.0.1:${port}`, ...bearerHeaders(harness, { 'Content-Type': 'application/json' }) },
            JSON.stringify(travReq),
          )
          expect(travRes.status).toBe(400)
          expect(travRes.json?.error).toBe('bad-request')
          expect(fs.existsSync(path.join(harness.folder, 'Escape.board.jsonl'))).toBe(false)

          expectBoardsUnchanged(harness.folder, before)
        },
      )
    },
    15_000,
  )
})

// =================================================================================================
// 5. A board whose file is not there (B32 as worded, and "Settled while the tests of 3a were written")
// =================================================================================================

// A missing board file is a board changed outside, not a deleted board, unless it lies in this
// computer's bin; step 3a has no bin, so every request here answers as rule 35 does today.
describe('5. A board whose file is not there: a board changed outside (B32, rule 35)', () => {
  it('B32 / rule 35: saving to a board file removed from boards/ answers HTTP 409 { ok: false, error: "conflict", outside: true } and writes nothing', async () => {
    const a1 = makeSampleBoard('Alpha', 'Before removal')
    let seedA!: ReturnType<typeof seedBoardFile>
    let seedB!: ReturnType<typeof seedBoardFile>

    await withPreparedVault(
      'yuriful-3a-b32-removed-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', a1, { id: 'id-a', savedBy: 'naky' })
        seedB = seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'Still here'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        // Load once so the server knows Alpha, then remove Alpha's file with fs.
        expect((await loadBoard(harness, 'Alpha.board.jsonl')).status).toBe(200)
        fs.unlinkSync(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'))
        const treeAfterRemoval = snapshotTree(harness.folder)

        // Whole-board save to the removed file -> 409 conflict, outside.
        const a2 = makeSampleBoard('Alpha', 'Edited after removal')
        const wholeRes = await saveBoard(harness, 'Alpha.board.jsonl', buildWholeSave(a2, { id: 'id-a', savedBy: 'naky' }, seedA.rev))
        expect(wholeRes.status).toBe(409)
        expect(wholeRes.json).toEqual({ ok: false, error: 'conflict', outside: true })
        expect(snapshotTree(harness.folder)).toBe(treeAfterRemoval)

        // Ops-only save to the removed file -> 409 conflict, outside.
        const opsRes = await saveBoard(harness, 'Alpha.board.jsonl', buildOpsSave(a1, a2, { id: 'id-a', savedBy: 'naky' }, seedA.rev))
        expect(opsRes.status).toBe(409)
        expect(opsRes.json).toEqual({ ok: false, error: 'conflict', outside: true })
        expect(snapshotTree(harness.folder)).toBe(treeAfterRemoval)

        // Sibling board Beta still loads and saves normally.
        const b2 = buildWholeSave(makeSampleBoard('Beta', 'Updated after Alpha gone'), { id: 'id-b', savedBy: 'naky' }, seedB.rev)
        const betaSave = await saveBoard(harness, 'Beta.board.jsonl', b2)
        expect(betaSave.status).toBe(200)
        expect(betaSave.json).toEqual({ ok: true, rev: b2.rev, file: 'Beta.board.jsonl' })
      },
    )
  })

  it('B32 / rule 35: saving to a file name that never existed in boards/ answers HTTP 409 conflict, outside, whatever base it names, and writes nothing', async () => {
    await withPreparedVault(
      'yuriful-3a-b32-never-',
      (folder) => {
        seedBoardFile(folder, 'Existing.board.jsonl', makeSampleBoard('Existing', 'Present'), { id: 'id-ex', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const before = snapshotTree(harness.folder)
        const fakeBase = textRevision('some-prior-board')
        const reqWithRev = buildWholeSave(makeSampleBoard('Ghost', 'Never there'), { id: 'id-ghost', savedBy: 'naky' }, fakeBase)
        const res1 = await saveBoard(harness, 'Ghost.board.jsonl', reqWithRev)
        expect(res1.status).toBe(409)
        expect(res1.json).toEqual({ ok: false, error: 'conflict', outside: true })
        expect(snapshotTree(harness.folder)).toBe(before)

        // Settled: also with `base: null`. A board is only ever created through `new`.
        const reqNullBase = buildWholeSave(makeSampleBoard('Ghost', 'Null base'), { id: 'id-ghost-2', savedBy: 'naky' }, null)
        const res2 = await saveBoard(harness, 'Ghost.board.jsonl', reqNullBase)
        expect(res2.status).toBe(409)
        expect(res2.json).toEqual({ ok: false, error: 'conflict', outside: true })
        expect(snapshotTree(harness.folder)).toBe(before)
      },
    )
  })

  it('B32 / B37: uploading an image for a board file that is not there answers HTTP 409 conflict, outside, and writes nothing to assets/', async () => {
    let seedA!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-b32-asset-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Going away'), { id: 'id-a', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        fs.unlinkSync(path.join(harness.folder, 'boards', 'Alpha.board.jsonl'))
        const before = snapshotTree(harness.folder)
        const img = makeAsset('11112222333344445555666677778888', 'orphan.png', 'image/png', 7, 64)

        // Settled: an image for a board whose file is not there answers as a save does (409, outside).
        const res = await putAsset(harness, img, { board: 'Alpha.board.jsonl', base: seedA.rev })
        expect(res.status).toBe(409)
        expect(res.json).toEqual({ ok: false, error: 'conflict', outside: true })
        const resNull = await putAsset(harness, img, { board: 'Alpha.board.jsonl', base: null })
        expect(resNull.status).toBe(409)
        expect(resNull.json).toEqual({ ok: false, error: 'conflict', outside: true })
        expect(listDirEntries(path.join(harness.folder, 'assets'))).toEqual([])
        expect(snapshotTree(harness.folder)).toBe(before)
      },
    )
  })
})

// =================================================================================================
// 6. A new board (POST /api/boards/new/save with base: null, B4)
// =================================================================================================

describe('6. POST /api/boards/new/save (rule B4)', () => {
  it('B4: creates a file named from the title by boardFileName and returns that name', async () => {
    await withPreparedVault('yuriful-3a-new-naming-', undefined, { device: 'naky' }, async (harness) => {
      const cases = [
        { title: 'Moodboard', id: 'new-1' },
        { title: 'Album: rev 2?', id: 'new-2' },
        { title: '???', id: 'new-3' },
      ]
      const taken = new Set<string>()

      for (const { title, id } of cases) {
        const expectedFile = boardFileName(title, taken)
        const board = makeSampleBoard(title, `Note on ${title}`)
        const req = buildWholeSave(board, { id, savedBy: 'naky' }, null, { at: T_BASE })
        const res = await saveNewBoard(harness, req)

        expect(res.status, title).toBe(200)
        expect(res.json, title).toEqual({ ok: true, rev: req.rev, file: expectedFile })
        expect(readBoardBytes(harness.folder, expectedFile).toString('utf8')).toBe(req.text)
        taken.add(expectedFile)

        const loaded = await loadBoard(harness, expectedFile)
        expect(loaded.status).toBe(200)
        expect(loaded.json).toMatchObject({ state: 'ok', file: expectedFile, rev: req.rev, text: req.text })
      }

      const listed = await listBoards(harness)
      expect(listed.status).toBe(200)
      expect(new Set(listed.json?.boards.map((r) => r.file))).toEqual(taken)
    })
  })

  it('B4: repeated titles (including case-insensitive and concurrent new-board saves) get numbered names without touching existing boards', async () => {
    await withPreparedVault('yuriful-3a-new-numbered-', undefined, { device: 'naky' }, async (harness) => {
      const req1 = buildWholeSave(makeSampleBoard('Moodboard', 'First'), { id: 'm-1', savedBy: 'naky' }, null)
      const res1 = await saveNewBoard(harness, req1)
      expect(res1.status).toBe(200)
      expect(res1.json).toEqual({ ok: true, rev: req1.rev, file: 'Moodboard.board.jsonl' })
      const bytes1 = readBoardBytes(harness.folder, 'Moodboard.board.jsonl')

      const req2 = buildWholeSave(makeSampleBoard('Moodboard', 'Second'), { id: 'm-2', savedBy: 'naky' }, null)
      const res2 = await saveNewBoard(harness, req2)
      expect(res2.status).toBe(200)
      expect(res2.json).toEqual({ ok: true, rev: req2.rev, file: 'Moodboard 2.board.jsonl' })
      expect(readBoardBytes(harness.folder, 'Moodboard.board.jsonl').equals(bytes1)).toBe(true)

      // Case-insensitive collision per rule 22f / boardFileName.
      const expected3 = boardFileName('moodboard', new Set(['Moodboard.board.jsonl', 'Moodboard 2.board.jsonl']))
      const req3 = buildWholeSave(makeSampleBoard('moodboard', 'Third'), { id: 'm-3', savedBy: 'naky' }, null)
      const res3 = await saveNewBoard(harness, req3)
      expect(res3.status).toBe(200)
      expect(res3.json).toEqual({ ok: true, rev: req3.rev, file: expected3 })

      // Two concurrent new-board saves with the same title both succeed with distinct files.
      const conc1 = buildWholeSave(makeSampleBoard('Parallel', 'P1'), { id: 'p-1', savedBy: 'naky' }, null)
      const conc2 = buildWholeSave(makeSampleBoard('Parallel', 'P2'), { id: 'p-2', savedBy: 'naky' }, null)
      const [cRes1, cRes2] = await Promise.all([saveNewBoard(harness, conc1), saveNewBoard(harness, conc2)])
      expect(cRes1.status).toBe(200)
      expect(cRes2.status).toBe(200)
      expect(new Set([cRes1.json?.file, cRes2.json?.file])).toEqual(new Set(['Parallel.board.jsonl', 'Parallel 2.board.jsonl']))
      expect(readBoardBytes(harness.folder, cRes1.json!.file as string).toString('utf8')).toBe(conc1.text)
      expect(readBoardBytes(harness.folder, cRes2.json!.file as string).toString('utf8')).toBe(conc2.text)
    })
  })

  it('B4: nothing is created in boards/ when POST /api/boards/new/save is refused', async () => {
    await withNamedPreparedVault('Morning references', undefined, { device: 'naky' }, async (harness) => {
      const before = snapshotTree(harness.folder)

      // Settled: a save to `new` that names a `base` is refused with HTTP 400 `bad-request`.
      const nonNullBase = buildWholeSave(makeSampleBoard('Non null', 'Nope'), { id: 'bad-1', savedBy: 'naky' }, textRevision('fake'))
      const resNonNull = await saveNewBoard(harness, nonNullBase)
      expect(resNonNull.status).toBe(400)
      expect(resNonNull.json).toMatchObject({ ok: false, error: 'bad-request' })

      // Missing image (422).
      const missingImg = buildWholeSave(
        makeSampleBoard('Missing', 'Needs image', { assetIds: ['absent-img-1234'] }),
        { id: 'bad-2', savedBy: 'naky' },
        null,
      )
      const resMissing = await saveNewBoard(harness, missingImg)
      expect(resMissing.status).toBe(422)
      expect(resMissing.json).toEqual({ ok: false, error: 'missing', ids: ['absent-img-1234'] })

      // Unstorable board text (422).
      const rawBad = `${serializeBoardOrThrow(makeSampleBoard('Unstorable', 'Bad'), { id: 'bad-3', savedBy: 'naky' })} `
      const resUnstorable = await saveNewBoard(harness, { base: null, rev: textRevision(rawBad), text: rawBad })
      expect(resUnstorable.status).toBe(422)
      expect(resUnstorable.json?.error).toBe('unstorable')

      // Bad request: invalid JSON and mismatched rev (400).
      expect((await saveNewBoard(harness, '{not json')).status).toBe(400)
      const validText = serializeBoardOrThrow(makeSampleBoard('Mismatch', 'Bad rev'), { id: 'bad-4', savedBy: 'naky' })
      expect((await saveNewBoard(harness, { base: null, rev: textRevision('other'), text: validText })).status).toBe(400)

      // Refused write in boards/ (507 cannot-write).
      const release = fakeRefusingWrites(path.join(harness.folder, 'boards'), 'ENOSPC')
      try {
        const req = buildWholeSave(makeSampleBoard('Disk full', 'Nope'), { id: 'bad-5', savedBy: 'naky' }, null)
        const resFull = await saveNewBoard(harness, req)
        expect(resFull.status).toBe(507)
        expect(resFull.json).toEqual({
          ok: false,
          error: 'cannot-write',
          reason: 'full',
          place: 'Morning references/boards',
          code: 'ENOSPC',
        })
      } finally {
        await release()
      }

      expect(listBoardFiles(harness.folder)).toEqual([])
      expect(snapshotTree(harness.folder)).toBe(before)
    })
  })

  it('B4: a board file literally named new.board.jsonl can be created, loaded, and saved by its own name', async () => {
    await withPreparedVault('yuriful-3a-new-literal-', undefined, { device: 'naky' }, async (harness) => {
      // Create a board titled "new" -> file is literally `new.board.jsonl`.
      const req1 = buildWholeSave(makeSampleBoard('new', 'First literal new'), { id: 'id-lit-new', savedBy: 'naky' }, null)
      const created = await saveNewBoard(harness, req1)
      expect(created.status).toBe(200)
      expect(created.json).toEqual({ ok: true, rev: req1.rev, file: 'new.board.jsonl' })

      // Load it by its own name `new.board.jsonl`.
      const loaded = await loadBoard(harness, 'new.board.jsonl')
      expect(loaded.status).toBe(200)
      expect(loaded.json).toMatchObject({ state: 'ok', file: 'new.board.jsonl', rev: req1.rev, text: req1.text })

      // Save an edit to `new.board.jsonl` by its own name.
      const req2 = buildWholeSave(makeSampleBoard('new', 'Edited literal new'), { id: 'id-lit-new', savedBy: 'naky' }, req1.rev)
      const saved = await saveBoard(harness, 'new.board.jsonl', req2)
      expect(saved.status).toBe(200)
      expect(saved.json).toEqual({ ok: true, rev: req2.rev, file: 'new.board.jsonl' })
      expect(readBoardBytes(harness.folder, 'new.board.jsonl').toString('utf8')).toBe(req2.text)

      // A second `POST /api/boards/new/save` titled "new" creates `new 2.board.jsonl` without overwriting `new.board.jsonl`.
      const req3 = buildWholeSave(makeSampleBoard('new', 'Second board named new'), { id: 'id-lit-new-2', savedBy: 'naky' }, null)
      const created2 = await saveNewBoard(harness, req3)
      expect(created2.status).toBe(200)
      expect(created2.json).toEqual({ ok: true, rev: req3.rev, file: 'new 2.board.jsonl' })
      expect(readBoardBytes(harness.folder, 'new.board.jsonl').toString('utf8')).toBe(req2.text)
    })
  })

  it('B4 / B37: a new board with an image can upload it via PUT /api/assets/<id>?board=new before its first save', async () => {
    await withPreparedVault(
      'yuriful-3a-new-with-img-',
      (folder) => {
        // Seed an existing board so `?board=new` is tested when the folder is NOT empty.
        seedBoardFile(folder, 'Existing.board.jsonl', makeSampleBoard('Existing', 'Already here'), { id: 'id-ex', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const cover = makeAsset('f1e2d3c4b5a697887766554433221100', 'cover.png', 'image/png', 12, 128)
        // Settled: a new board's image is put with `?board=new` and `base: null`, before the save that creates the board.
        const putRes = await putAsset(harness, cover, { board: 'new', base: null })
        expect(putRes.status).toBe(200)
        expect(putRes.json).toEqual({ ok: true, file: imageFileName(cover) })

        const board = makeSampleBoard('Fresh with photo', 'Has cover', { assetIds: [cover.id] })
        const req = buildWholeSave(board, { id: 'id-fresh-img', savedBy: 'naky' }, null)
        const saved = await saveNewBoard(harness, req)
        expect(saved.status).toBe(200)
        expect(saved.json).toEqual({ ok: true, rev: req.rev, file: 'Fresh with photo.board.jsonl' })

        const loaded = await loadBoard(harness, 'Fresh with photo.board.jsonl')
        expect(loaded.status).toBe(200)
        expect(loaded.json?.images).toEqual([[cover.id, imageFileName(cover)]])
      },
    )
  })
})

// =================================================================================================
// 7. Images (B37, B39, rules 12, 13, 15)
// =================================================================================================

describe('7. Images (rules B37, B39, and Slice 2 rules 12, 13, 15)', () => {
  it('B37: PUT /api/assets/<id>?board=<file> is checked against that board’s revision and not another’s', async () => {
    let seedA!: ReturnType<typeof seedBoardFile>
    let seedB!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-img-rev-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A1'), { id: 'id-a', savedBy: 'naky' })
        seedB = seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'B1'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const img1 = makeAsset('10000000000000000000000000000001', 'one.png', 'image/png', 1, 64)
        const img2 = makeAsset('20000000000000000000000000000002', 'two.png', 'image/png', 2, 64)
        const img3 = makeAsset('30000000000000000000000000000003', 'three.png', 'image/png', 3, 64)
        const img4 = makeAsset('40000000000000000000000000000004', 'four.png', 'image/png', 4, 64)

        // Matching Alpha's revision succeeds.
        const okA = await putAsset(harness, img1, { board: 'Alpha.board.jsonl', base: seedA.rev })
        expect(okA.status).toBe(200)
        expect(okA.json).toEqual({ ok: true, file: imageFileName(img1) })

        // Passing Beta's revision for Alpha is refused and writes nothing.
        const wrongRev = await putAsset(harness, img2, { board: 'Alpha.board.jsonl', base: seedB.rev })
        expect(wrongRev.status).toBe(409)
        expect(wrongRev.json).toMatchObject({ ok: false, error: 'conflict' })
        expect(findImageFile(img2.id, listDirEntries(path.join(harness.folder, 'assets')))).toBeNull()

        // Saving Beta advances Beta's rev; Alpha's rev is unaffected so PUT for Alpha against seedA.rev still succeeds.
        const saveB = buildWholeSave(makeSampleBoard('Beta', 'B2'), { id: 'id-b', savedBy: 'naky' }, seedB.rev)
        expect((await saveBoard(harness, 'Beta.board.jsonl', saveB)).status).toBe(200)

        const stillOkA = await putAsset(harness, img3, { board: 'Alpha.board.jsonl', base: seedA.rev })
        expect(stillOkA.status).toBe(200)
        expect(stillOkA.json).toEqual({ ok: true, file: imageFileName(img3) })

        // Stale Beta rev is refused for Beta and writes nothing.
        const staleB = await putAsset(harness, img4, { board: 'Beta.board.jsonl', base: seedB.rev })
        expect(staleB.status).toBe(409)
        expect(staleB.json).toMatchObject({ ok: false, error: 'conflict' })
        expect(findImageFile(img4.id, listDirEntries(path.join(harness.folder, 'assets')))).toBeNull()
      },
    )
  })

  it('B37 / rule 13: an image uploaded for one board can be named by a save to another board (assets/ is shared)', async () => {
    let seedA!: ReturnType<typeof seedBoardFile>
    let seedB!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-img-shared-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A1'), { id: 'id-a', savedBy: 'naky' })
        seedB = seedBoardFile(folder, 'Beta.board.jsonl', makeSampleBoard('Beta', 'B1'), { id: 'id-b', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const shared = makeAsset('55556666777788889999aaaabbbbcccc', 'sleeve.png', 'image/png', 15, 192)
        const putRes = await putAsset(harness, shared, { board: 'Alpha.board.jsonl', base: seedA.rev })
        expect(putRes.status).toBe(200)
        const expectedFile = imageFileName(shared)

        // Save Alpha referencing `shared`.
        const reqA = buildWholeSave(makeSampleBoard('Alpha', 'Has shared', { assetIds: [shared.id] }), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
        expect((await saveBoard(harness, 'Alpha.board.jsonl', reqA)).status).toBe(200)

        // Save Beta referencing `shared` WITHOUT uploading it again.
        const reqB = buildWholeSave(makeSampleBoard('Beta', 'Also has shared', { assetIds: [shared.id] }), { id: 'id-b', savedBy: 'naky' }, seedB.rev)
        const resB = await saveBoard(harness, 'Beta.board.jsonl', reqB)
        expect(resB.status).toBe(200)

        expect(listDirEntries(path.join(harness.folder, 'assets'))).toEqual([expectedFile])
        expect((await loadBoard(harness, 'Alpha.board.jsonl')).json?.images).toEqual([[shared.id, expectedFile]])
        expect((await loadBoard(harness, 'Beta.board.jsonl')).json?.images).toEqual([[shared.id, expectedFile]])
      },
    )
  })

  it('B39: pasted images uploaded for two different boards keep each board-and-frame name in assets/', async () => {
    let seedA!: ReturnType<typeof seedBoardFile>
    let seedB!: ReturnType<typeof seedBoardFile>
    await withPreparedVault(
      'yuriful-3a-b39-pasted-',
      (folder) => {
        seedA = seedBoardFile(folder, 'Moodboard.board.jsonl', makeSampleBoard('Moodboard', 'M', { frameName: 'Hero' }), {
          id: 'id-m',
          savedBy: 'naky',
        })
        seedB = seedBoardFile(
          folder,
          'Album review Blonde.board.jsonl',
          makeSampleBoard('Album review: Blonde', 'A', { frameName: 'Type & colour' }),
          { id: 'id-ar', savedBy: 'naky' },
        )
      },
      { device: 'naky' },
      async (harness) => {
        const pasteA = makeAsset(
          '51c09e7ff7e90c1551c09e7ff7e90c15',
          `${pastedImageName('Moodboard', 'Hero')}.png`,
          'image/png',
          21,
          96,
        )
        const pasteB = makeAsset(
          '9c44e0b33b0e44c99c44e0b33b0e44c9',
          `${pastedImageName('Album review: Blonde', 'Type & colour')}.png`,
          'image/png',
          22,
          96,
        )

        const r1 = await putAsset(harness, pasteA, { board: 'Moodboard.board.jsonl', base: seedA.rev })
        expect(r1.status).toBe(200)
        expect(r1.json).toEqual({ ok: true, file: 'moodboard-hero-51c09e7ff7e90c1551c09e7ff7e90c15.png' })

        const r2 = await putAsset(harness, pasteB, { board: 'Album review Blonde.board.jsonl', base: seedB.rev })
        expect(r2.status).toBe(200)
        expect(r2.json).toEqual({ ok: true, file: 'album-review-blonde-type-colour-9c44e0b33b0e44c99c44e0b33b0e44c9.png' })
      },
    )
  })

  it(
    'B37 / rules 17 and 24: PUT /api/assets/<id>?board=<file> refuses newer, unreadable, busy, missing-query, and traversal targets with nothing written',
    async () => {
      let seedGood!: ReturnType<typeof seedBoardFile>
      await withPreparedVault(
        'yuriful-3a-img-refusals-',
        (folder) => {
          seedGood = seedBoardFile(folder, 'Good.board.jsonl', makeSampleBoard('Good', 'Ok'), { id: 'id-g', savedBy: 'naky' })
          seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-f', title: 'Future', format: 5 })
          seedUnreadableBoardFile(folder, 'Broken.board.jsonl')
          seedBoardFile(folder, 'Held.board.jsonl', makeSampleBoard('Held', 'Locked'), { id: 'id-h', savedBy: 'naky' })
        },
        { device: 'naky', busyWaitMs: 150 },
        async (harness) => {
          const img = makeAsset('6666777788889999aaaabbbbccccdddd', 'refused.png', 'image/png', 9, 64)

          // Newer board -> 409 newer.
          const rNewer = await putAsset(harness, img, { board: 'Future.board.jsonl', base: seedGood.rev })
          expect(rNewer.status).toBe(409)
          expect(rNewer.json?.error).toBe('newer')

          // Unreadable board -> 409 conflict.
          const rBroken = await putAsset(harness, img, { board: 'Broken.board.jsonl', base: seedGood.rev })
          expect(rBroken.status).toBe(409)
          expect(rBroken.json?.error).toBe('conflict')

          // Held board -> 503 busy.
          const release = fakeHoldForReadAndWrite(path.join(harness.folder, 'boards', 'Held.board.jsonl'))
          try {
            const rBusy = await putAsset(harness, img, { board: 'Held.board.jsonl', base: seedGood.rev })
            expect(rBusy.status).toBe(503)
            expect(rBusy.json).toEqual({ ok: false, error: 'busy', file: 'Held.board.jsonl' })
          } finally {
            await release()
          }

          // Settled: an image put with no `?board=` is refused with HTTP 400 `bad-request`.
          const rMissingParam = await putAsset(harness, img, { base: seedGood.rev })
          expect(rMissingParam.status).toBe(400)
          expect(rMissingParam.json).toMatchObject({ ok: false, error: 'bad-request' })

          // Traversal in `?board=` -> 400 (settled).
          const rTrav = await putAsset(harness, img, { board: '../Good.board.jsonl', base: seedGood.rev })
          expect(rTrav.status).toBe(400)
          expect(rTrav.json).toMatchObject({ ok: false, error: 'bad-request' })

          // Settled: an image for `new` that names a `base` is refused as a save to `new` is (400).
          const rNewBase = await putAsset(harness, img, { board: 'new', base: seedGood.rev })
          expect(rNewBase.status).toBe(400)
          expect(rNewBase.json).toMatchObject({ ok: false, error: 'bad-request' })

          expect(listDirEntries(path.join(harness.folder, 'assets'))).toEqual([])
        },
      )
    },
    15_000,
  )

  it('B37 / rules 12 and 28: GET /api/assets/<file> returns exact bytes and security headers, and refuses missing or traversal names', async () => {
    const img = makeAsset('777788889999aaaabbbbccccddddeeee', 'Cover café 01.png', 'image/png', 31, 256)
    let fileName!: string
    await withPreparedVault(
      'yuriful-3a-img-get-',
      (folder) => {
        fileName = seedAssetFile(folder, img).file
        fs.mkdirSync(path.join(folder, 'boards')) // a Yuriful folder (rule 2), or the folder holding secret.png is refused
        fs.writeFileSync(path.join(folder, 'secret.png'), Buffer.from([1, 2, 3, 4]))
      },
      { device: 'naky' },
      async (harness) => {
        const res = await getAsset(harness, fileName)
        expect(res.status).toBe(200)
        expect(res.bytes.equals(Buffer.from(img.bytes))).toBe(true)
        expect(res.headers.get('content-type')).toBe('image/png')
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(res.headers.get('x-content-type-options')).toBe('nosniff')
        expect(res.headers.get('content-security-policy')).toContain('sandbox')

        const missing = await getAsset(harness, 'no-such-file-1234.png')
        expect(missing.status).toBe(404)

        const port = Number(new URL(harness.url).port)
        const trav = await rawLoopbackRequest(port, '/api/assets/..%2Fsecret.png', 'GET', {
          Host: `127.0.0.1:${port}`,
          ...bearerHeaders(harness),
        })
        expect(trav.status).toBe(404)
      },
    )
  })
})

// =================================================================================================
// 8. History (B24, B25, and Slice 2 rules 20 to 23 for each board)
// =================================================================================================

describe('8. History per board (rules B24, B25, and Slice 2 rules 20 to 23)', () => {
  it('B37 / rules 20 to 22: each board keeps its own history, saving one adds no line to another, and replaying each gives its board', async () => {
    await withPreparedVault('yuriful-3a-hist-per-board-', undefined, { device: 'naky' }, async (harness) => {
      const a1 = makeSampleBoard('Alpha', 'A step 1')
      const a2 = makeSampleBoard('Alpha', 'A step 2')
      const a3 = makeSampleBoard('Alpha', 'A step 3')
      const b1 = makeSampleBoard('Beta', 'B step 1')
      const b2 = makeSampleBoard('Beta', 'B step 2')

      // Create Alpha (1 line) and Beta (1 line).
      const reqA1 = buildWholeSave(a1, { id: 'hist-a', savedBy: 'naky' }, null, { at: T_BASE + 10 })
      const reqB1 = buildWholeSave(b1, { id: 'hist-b', savedBy: 'naky' }, null, { at: T_BASE + 20 })
      expect((await saveNewBoard(harness, reqA1)).status).toBe(200)
      expect((await saveNewBoard(harness, reqB1)).status).toBe(200)

      expect(await harness.history('Alpha.board.jsonl')).toHaveLength(1)
      expect(await harness.history('Beta.board.jsonl')).toHaveLength(1)

      // Save A2: Alpha grows to 2, Beta stays at 1.
      const reqA2 = buildOpsSave(a1, a2, { id: 'hist-a', savedBy: 'naky' }, reqA1.rev, { at: T_BASE + 30 })
      expect((await saveBoard(harness, 'Alpha.board.jsonl', reqA2)).status).toBe(200)
      expect(await harness.history('Alpha.board.jsonl')).toHaveLength(2)
      expect(await harness.history('Beta.board.jsonl')).toHaveLength(1)

      // Save B2: Beta grows to 2, Alpha stays at 2.
      const reqB2 = buildOpsSave(b1, b2, { id: 'hist-b', savedBy: 'naky' }, reqB1.rev, { at: T_BASE + 40 })
      expect((await saveBoard(harness, 'Beta.board.jsonl', reqB2)).status).toBe(200)
      expect(await harness.history('Alpha.board.jsonl')).toHaveLength(2)
      expect(await harness.history('Beta.board.jsonl')).toHaveLength(2)

      // Save A3: Alpha grows to 3, Beta stays at 2.
      const reqA3 = buildOpsSave(a2, a3, { id: 'hist-a', savedBy: 'naky' }, reqA2.rev, { at: T_BASE + 50 })
      expect((await saveBoard(harness, 'Alpha.board.jsonl', reqA3)).status).toBe(200)

      const linesA = await assertBoardHistoryMatchesFile(harness, 'Alpha.board.jsonl', 'Alpha')
      const linesB = await assertBoardHistoryMatchesFile(harness, 'Beta.board.jsonl', 'Beta')
      expect(linesA).toHaveLength(3)
      expect(linesB).toHaveLength(2)
      for (const l of [...linesA, ...linesB]) {
        expect(l.author).toEqual({ kind: 'person', device: 'naky' })
      }
    })
  })

  it('B37 / rules 21, 22d, 22f: outside edits and CRLF rewrites on one board affect only that board’s history', async () => {
    await withPreparedVault('yuriful-3a-hist-outside-', undefined, { device: 'naky' }, async (harness) => {
      const a1 = makeSampleBoard('Alpha', 'A1')
      const b1 = makeSampleBoard('Beta', 'B1')
      const reqA1 = buildWholeSave(a1, { id: 'out-a', savedBy: 'naky' }, null, { at: T_BASE + 10 })
      const reqB1 = buildWholeSave(b1, { id: 'out-b', savedBy: 'naky' }, null, { at: T_BASE + 20 })
      expect((await saveNewBoard(harness, reqA1)).status).toBe(200)
      expect((await saveNewBoard(harness, reqB1)).status).toBe(200)

      // Outside edit to Alpha from another device ("yoru") -> 1 line authored by yoru on Alpha, 0 on Beta.
      const a2 = makeSampleBoard('Alpha', 'From yoru')
      const alphaPath = path.join(harness.folder, 'boards', 'Alpha.board.jsonl')
      fs.writeFileSync(alphaPath, serializeBoardOrThrow(a2, { id: 'out-a', savedBy: 'yoru' }), 'utf8')
      const linesA1 = await assertBoardHistoryMatchesFile(harness, 'Alpha.board.jsonl', 'Alpha after yoru')
      expect(linesA1).toHaveLength(2)
      expect(linesA1[1]!.author).toEqual({ kind: 'person', device: 'yoru' })
      expect(await harness.history('Beta.board.jsonl')).toHaveLength(1)

      // Outside edit to Alpha naming this device ("naky") -> 1 line authored as unrecorded on Alpha, 0 on Beta.
      const a3 = makeSampleBoard('Alpha', 'Edited by hand')
      fs.writeFileSync(alphaPath, serializeBoardOrThrow(a3, { id: 'out-a', savedBy: 'naky' }), 'utf8')
      const linesA2 = await assertBoardHistoryMatchesFile(harness, 'Alpha.board.jsonl', 'Alpha after hand edit')
      expect(linesA2).toHaveLength(3)
      expect(linesA2[2]!.author).toEqual({ kind: 'unrecorded' })
      expect(await harness.history('Beta.board.jsonl')).toHaveLength(1)

      // CRLF rewrite on Alpha -> rev changes, 0 history lines added on Alpha or Beta.
      const lfText = fs.readFileSync(alphaPath, 'utf8')
      fs.writeFileSync(alphaPath, lfText.replace(/\n/g, '\r\n'), 'utf8')
      const linesA3 = await assertBoardHistoryMatchesFile(harness, 'Alpha.board.jsonl', 'Alpha after CRLF', {
        allowCrlfRevDrift: true,
      })
      expect(linesA3).toHaveLength(3)
      expect(await harness.history('Beta.board.jsonl')).toHaveLength(1)
    })
  })

  it('B37 / rule 23: adding five words to a 5,000-word card on one board adds under 1 KB to history and zero lines to another board', async () => {
    await withPreparedVault('yuriful-3a-hist-r23-', undefined, { device: 'naky' }, async (harness) => {
      const words = Array.from({ length: 5000 }, (_, i) => `word${i}`)
      const beforeText = words.join(' ')
      const afterText = [...words.slice(0, 2500), 'five', 'extra', 'words', 'added', 'here', ...words.slice(2500)].join(' ')

      const a1 = makeSampleBoard('Alpha', 'Short sibling')
      const b1 = makeBoard({
        title: 'Long Notes',
        objects: [makeCompactText('long-1', { text: beforeText, width: 480 })],
      })
      const reqA1 = buildWholeSave(a1, { id: 'r23-a', savedBy: 'naky' }, null, { at: T_BASE })
      const reqB1 = buildWholeSave(b1, { id: 'r23-b', savedBy: 'naky' }, null, { at: T_BASE + 10 })
      expect((await saveNewBoard(harness, reqA1)).status).toBe(200)
      expect((await saveNewBoard(harness, reqB1)).status).toBe(200)

      const bytesBefore = totalLocalHistoryBytes(harness.folder)
      const b2 = clone(b1)
      const rec = b2.objects[0]!
      if (rec.type === 'text') rec.text = afterText
      const reqB2 = buildOpsSave(b1, b2, { id: 'r23-b', savedBy: 'naky' }, reqB1.rev, { at: T_BASE + 20 })
      expect((await saveBoard(harness, 'Long Notes.board.jsonl', reqB2)).status).toBe(200)

      const growth = totalLocalHistoryBytes(harness.folder) - bytesBefore
      expect(growth).toBeGreaterThan(0)
      expect(growth).toBeLessThan(1024)
      expect(await harness.history('Alpha.board.jsonl')).toHaveLength(1)

      const linesB = await assertBoardHistoryMatchesFile(harness, 'Long Notes.board.jsonl', 'Long Notes')
      expect(linesB).toHaveLength(2)
      expect(boardStateEqual(applyOps(b1, linesB[1]!.ops), b2)).toBe(true)
      expect(boardStateEqual(applyOps(b2, invertOps(linesB[1]!.ops)), b1)).toBe(true)
    })
  })

  it('B24: a board file renamed with fs while Yuriful is stopped keeps its history with no "changed outside" line, then appends one line on the next save', async () => {
    await withPreparedVault('yuriful-3a-b24-rename-', undefined, { device: 'naky' }, async (harness) => {
      const a1 = makeSampleBoard('Alpha', 'Step 1')
      const a2 = makeSampleBoard('Alpha', 'Step 2')
      const a3 = makeSampleBoard('Alpha', 'Step 3')
      const b1 = makeSampleBoard('Beta', 'Sibling 1')
      const b2 = makeSampleBoard('Beta', 'Sibling 2')

      const reqA1 = buildWholeSave(a1, { id: 'b24-alpha-id', savedBy: 'naky' }, null, { at: T_BASE + 1 })
      const reqA2 = buildOpsSave(a1, a2, { id: 'b24-alpha-id', savedBy: 'naky' }, reqA1.rev, { at: T_BASE + 2 })
      const reqA3 = buildOpsSave(a2, a3, { id: 'b24-alpha-id', savedBy: 'naky' }, reqA2.rev, { at: T_BASE + 3 })
      const reqB1 = buildWholeSave(b1, { id: 'b24-beta-id', savedBy: 'naky' }, null, { at: T_BASE + 4 })
      const reqB2 = buildOpsSave(b1, b2, { id: 'b24-beta-id', savedBy: 'naky' }, reqB1.rev, { at: T_BASE + 5 })

      expect((await saveNewBoard(harness, reqA1)).status).toBe(200)
      expect((await saveBoard(harness, 'Alpha.board.jsonl', reqA2)).status).toBe(200)
      expect((await saveBoard(harness, 'Alpha.board.jsonl', reqA3)).status).toBe(200)
      expect((await saveNewBoard(harness, reqB1)).status).toBe(200)
      expect((await saveBoard(harness, 'Beta.board.jsonl', reqB2)).status).toBe(200)

      const alphaHistBefore = await harness.history('Alpha.board.jsonl')
      const betaHistBefore = await harness.history('Beta.board.jsonl')
      expect(alphaHistBefore).toHaveLength(3)
      expect(betaHistBefore).toHaveLength(2)

      // Stop Yuriful, rename Alpha.board.jsonl -> Renamed Alpha.board.jsonl (leaving no Alpha.board.jsonl), and start again.
      await harness.stop()
      fs.renameSync(
        path.join(harness.folder, 'boards', 'Alpha.board.jsonl'),
        path.join(harness.folder, 'boards', 'Renamed Alpha.board.jsonl'),
      )
      await harness.start()

      const listed = await listBoards(harness)
      expect(listed.status).toBe(200)
      expect(listed.json?.boards.map((r) => r.file).sort()).toEqual(['Beta.board.jsonl', 'Renamed Alpha.board.jsonl'])

      const loaded = await loadBoard(harness, 'Renamed Alpha.board.jsonl')
      expect(loaded.status).toBe(200)
      expect(loaded.json).toMatchObject({ state: 'ok', file: 'Renamed Alpha.board.jsonl', rev: reqA3.rev })

      // History carries on with the exact same 3 lines and NO "unrecorded" line for the rename.
      const alphaHistAfterRename = await harness.history('Renamed Alpha.board.jsonl')
      expect(alphaHistAfterRename).toHaveLength(3)
      expect(alphaHistAfterRename).toEqual(alphaHistBefore)
      expect(alphaHistAfterRename.some((l) => l.author.kind === 'unrecorded')).toBe(false)
      expect(await harness.history('Beta.board.jsonl')).toEqual(betaHistBefore)

      // One more save appends exactly one line (4 total) chained from line 3.
      const a4 = makeSampleBoard('Alpha', 'Step 4 after rename')
      const reqA4 = buildOpsSave(a3, a4, { id: 'b24-alpha-id', savedBy: 'naky' }, reqA3.rev, { at: T_BASE + 6 })
      const resA4 = await saveBoard(harness, 'Renamed Alpha.board.jsonl', reqA4)
      expect(resA4.status).toBe(200)
      const fileAfterSave = resA4.json!.file as string

      const alphaHistAfterSave = await assertBoardHistoryMatchesFile(harness, fileAfterSave, 'Renamed Alpha after save')
      expect(alphaHistAfterSave).toHaveLength(4)
      expect(alphaHistAfterSave.slice(0, 3)).toEqual(alphaHistBefore)
      expect(alphaHistAfterSave[3]!.base).toBe(reqA3.rev)
      expect(alphaHistAfterSave[3]!.rev).toBe(reqA4.rev)
      expect(alphaHistAfterSave[3]!.author).toEqual({ kind: 'person', device: 'naky' })
      expect(await harness.history('Beta.board.jsonl')).toEqual(betaHistBefore)
    })
  })

  it('B24: a board renamed and retitled on another computer while Yuriful is stopped keeps its history and appends one line authored by that device', async () => {
    await withPreparedVault('yuriful-3a-b24-other-pc-', undefined, { device: 'yoru' }, async (harness) => {
      const m1 = makeSampleBoard('Moodboard', 'Initial on yoru')
      const m2 = makeSampleBoard('Moodboard', 'Second on yoru')
      const req1 = buildWholeSave(m1, { id: 'b24-sync-id', savedBy: 'yoru' }, null, { at: T_BASE + 1 })
      const req2 = buildOpsSave(m1, m2, { id: 'b24-sync-id', savedBy: 'yoru' }, req1.rev, { at: T_BASE + 2 })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      expect((await saveBoard(harness, 'Moodboard.board.jsonl', req2)).status).toBe(200)
      const histBefore = await harness.history('Moodboard.board.jsonl')
      expect(histBefore).toHaveLength(2)

      // Simulate sync arriving from `naky`, where Moodboard was renamed to Album.
      await harness.stop()
      fs.unlinkSync(path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'))
      const album = makeSampleBoard('Album', 'Second on yoru')
      seedBoardFile(harness.folder, 'Album.board.jsonl', album, { id: 'b24-sync-id', savedBy: 'naky' })
      await harness.start()

      const listed = await listBoards(harness)
      expect(listed.json?.boards.map((r) => ({ file: r.file, title: r.title, id: r.id }))).toEqual([
        { file: 'Album.board.jsonl', title: 'Album', id: 'b24-sync-id' },
      ])

      const histAfter = await assertBoardHistoryMatchesFile(harness, 'Album.board.jsonl', 'Album after sync rename')
      expect(histAfter).toHaveLength(3)
      expect(histAfter.slice(0, 2)).toEqual(histBefore)
      expect(histAfter[2]!.author).toEqual({ kind: 'person', device: 'naky' })
    })
  })

  it('B25: a copy of a board file made with fs under another name while the first remains keeps the first’s history and starts a separate history for the copy', async () => {
    await withPreparedVault('yuriful-3a-b25-copy-', undefined, { device: 'naky' }, async (harness) => {
      const m1 = makeSampleBoard('Moodboard', 'Line 1')
      const m2 = makeSampleBoard('Moodboard', 'Line 2')
      const m3 = makeSampleBoard('Moodboard', 'Line 3')
      const req1 = buildWholeSave(m1, { id: 'b25-shared-id', savedBy: 'naky' }, null, { at: T_BASE + 1 })
      const req2 = buildOpsSave(m1, m2, { id: 'b25-shared-id', savedBy: 'naky' }, req1.rev, { at: T_BASE + 2 })
      const req3 = buildOpsSave(m2, m3, { id: 'b25-shared-id', savedBy: 'naky' }, req2.rev, { at: T_BASE + 3 })

      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      expect((await saveBoard(harness, 'Moodboard.board.jsonl', req2)).status).toBe(200)
      expect((await saveBoard(harness, 'Moodboard.board.jsonl', req3)).status).toBe(200)

      const origHistBefore = await harness.history('Moodboard.board.jsonl')
      expect(origHistBefore).toHaveLength(3)

      // Stop Yuriful and copy the board file to a name that sorts BEFORE `Moodboard.board.jsonl`
      // (so a server that picks the first file by name order for `b25-shared-id` fails).
      await harness.stop()
      const copyFile = 'A conflict copy.board.jsonl'
      fs.copyFileSync(
        path.join(harness.folder, 'boards', 'Moodboard.board.jsonl'),
        path.join(harness.folder, 'boards', copyFile),
      )
      await harness.start()

      const listed = await listBoards(harness)
      expect(listed.status).toBe(200)
      expect(listed.json?.boards.map((r) => r.file).sort()).toEqual([copyFile, 'Moodboard.board.jsonl'])
      for (const row of listed.json!.boards) {
        expect(row.id).toBe('b25-shared-id')
        expect(row.state).toBe('ok')
      }

      // Load both boards, then inspect their histories.
      expect((await loadBoard(harness, 'Moodboard.board.jsonl')).status).toBe(200)
      expect((await loadBoard(harness, copyFile)).status).toBe(200)

      const origHist = await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'B25 original')
      const copyHist = await assertBoardHistoryMatchesFile(harness, copyFile, 'B25 copy')

      expect(origHist).toHaveLength(3)
      expect(origHist).toEqual(origHistBefore)
      expect(copyHist).toHaveLength(1)
      expect(copyHist[0]!.base).toBeNull()
      expect(copyHist[0]!.author).toEqual({ kind: 'unrecorded' })

      // Save an edit to the original: original -> 4 lines, copy stays at 1.
      const m4 = makeSampleBoard('Moodboard', 'Line 4 on original')
      const reqOrig4 = buildOpsSave(m3, m4, { id: 'b25-shared-id', savedBy: 'naky' }, req3.rev, { at: T_BASE + 10 })
      expect((await saveBoard(harness, 'Moodboard.board.jsonl', reqOrig4)).status).toBe(200)
      expect(await harness.history('Moodboard.board.jsonl')).toHaveLength(4)
      expect(await harness.history(copyFile)).toHaveLength(1)

      // Save a distinct edit to the copy: copy -> 2 lines, original stays at 4.
      const copyEdited = makeSampleBoard('Moodboard', 'Diverged on copy')
      const reqCopy2 = buildOpsSave(m3, copyEdited, { id: 'b25-shared-id', savedBy: 'naky' }, req3.rev, { at: T_BASE + 20 })
      const resCopy2 = await saveBoard(harness, copyFile, reqCopy2)
      expect(resCopy2.status).toBe(200)
      const copyFileAfterSave = resCopy2.json!.file as string

      expect(await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'B25 original after both saves')).toHaveLength(4)
      expect(await assertBoardHistoryMatchesFile(harness, copyFileAfterSave, 'B25 copy after both saves')).toHaveLength(2)

      // Across another restart, both same-id files still keep their own separate histories.
      await harness.stop()
      await harness.start()
      const origAfterRestart = await assertBoardHistoryMatchesFile(harness, 'Moodboard.board.jsonl', 'B25 original after restart')
      const copyAfterRestart = await assertBoardHistoryMatchesFile(harness, copyFileAfterSave, 'B25 copy after restart')
      expect(origAfterRestart).toHaveLength(4)
      expect(copyAfterRestart).toHaveLength(2)
      expect(boardStateEqual(replayHistory(origAfterRestart, 'orig replay'), m4)).toBe(true)
      expect(boardStateEqual(replayHistory(copyAfterRestart, 'copy replay'), copyEdited)).toBe(true)
    })
  })

  it('B25 / rule 22d: a sync-conflict copy written by another device starts its own history authored by that device while the original keeps its history', async () => {
    await withPreparedVault('yuriful-3a-b25-other-pc-', undefined, { device: 'naky' }, async (harness) => {
      const m1 = makeSampleBoard('Sleeves', 'Naky 1')
      const m2 = makeSampleBoard('Sleeves', 'Naky 2')
      const req1 = buildWholeSave(m1, { id: 'b25-sync-id', savedBy: 'naky' }, null, { at: T_BASE + 1 })
      const req2 = buildOpsSave(m1, m2, { id: 'b25-sync-id', savedBy: 'naky' }, req1.rev, { at: T_BASE + 2 })
      expect((await saveNewBoard(harness, req1)).status).toBe(200)
      expect((await saveBoard(harness, 'Sleeves.board.jsonl', req2)).status).toBe(200)
      const origHistBefore = await harness.history('Sleeves.board.jsonl')

      await harness.stop()
      const conflictFile = 'A yoru conflict.board.jsonl'
      const yoruBoard = makeSampleBoard('Sleeves', 'Yoru diverged')
      seedBoardFile(harness.folder, conflictFile, yoruBoard, { id: 'b25-sync-id', savedBy: 'yoru' })
      await harness.start()

      const origHist = await assertBoardHistoryMatchesFile(harness, 'Sleeves.board.jsonl', 'B25 sync original')
      const conflictHist = await assertBoardHistoryMatchesFile(harness, conflictFile, 'B25 sync conflict copy')

      expect(origHist).toEqual(origHistBefore)
      expect(conflictHist).toHaveLength(1)
      expect(conflictHist[0]!.base).toBeNull()
      expect(conflictHist[0]!.author).toEqual({ kind: 'person', device: 'yoru' })
    })
  })
})

// =================================================================================================
// 9. The first copy and the offer (B40)
// =================================================================================================

describe('9. The first copy and the offer: what the server answers for "no board" (rule B40)', () => {
  it('B40: an empty folder, or one with only non-board files or bin files, answers an empty boards list ("no board")', async () => {
    await withPreparedVault(
      'yuriful-3a-b40-empty-',
      (folder) => {
        fs.mkdirSync(path.join(folder, 'boards'), { recursive: true })
        fs.writeFileSync(path.join(folder, 'boards', 'readme.txt'), 'not a board\n', 'utf8')
        // B40: boards in this computer's bin do not count as boards.
        const binDir = path.join(folder, '.yuriful', 'local', 'naky', 'bin')
        fs.mkdirSync(binDir, { recursive: true })
        const binnedText = serializeBoardOrThrow(makeSampleBoard('Deleted board', 'In bin'), {
          id: 'id-binned',
          savedBy: 'naky',
        })
        fs.writeFileSync(path.join(binDir, '2026-12-06T22-10-05Z Deleted board.board.jsonl'), binnedText, 'utf8')
      },
      { device: 'naky' },
      async (harness) => {
        // Settled: whether a folder has a board is told to the tab by the list: no rows means no board.
        const vaultRes = await getVaultInfo(harness)
        expect(vaultRes.status).toBe(200)
        expect('board' in vaultRes.json!).toBe(false)

        const listRes = await listBoards(harness)
        expect(listRes.status).toBe(200)
        expect(listRes.json?.boards).toEqual([])
      },
    )
  })

  it(
    'B40: a folder holding any board file (readable, newer, unreadable, or held) answers non-empty boards (not "no board")',
    async () => {
      const states: Array<{
        label: string
        expectedState: BoardRow['state']
        setup: (folder: string) => void
        holdFileName?: string
      }> = [
        {
          label: 'readable board',
          expectedState: 'ok',
          setup: (folder) => {
            seedBoardFile(folder, 'One.board.jsonl', makeSampleBoard('One', 'Ok'), { id: 'id-1', savedBy: 'naky' })
          },
        },
        {
          label: 'newer-format board',
          expectedState: 'newer',
          setup: (folder) => {
            seedNewerBoardFile(folder, 'Future.board.jsonl', { id: 'id-fut', title: 'Future', format: 4 })
          },
        },
        {
          label: 'unreadable board',
          expectedState: 'unreadable',
          setup: (folder) => {
            seedUnreadableBoardFile(folder, 'Corrupt.board.jsonl')
          },
        },
        {
          label: 'held board',
          expectedState: 'busy',
          setup: (folder) => {
            seedBoardFile(folder, 'Held.board.jsonl', makeSampleBoard('Held', 'Locked'), { id: 'id-held', savedBy: 'naky' })
          },
          holdFileName: 'Held.board.jsonl',
        },
      ]

      for (const entry of states) {
        await withPreparedVault(`yuriful-3a-b40-${entry.expectedState}-`, entry.setup, { device: 'naky' }, async (harness) => {
          const release = entry.holdFileName
            ? fakeHoldForReadAndWrite(path.join(harness.folder, 'boards', entry.holdFileName))
            : undefined
          try {
            const res = await listBoards(harness)
            expect(res.status, entry.label).toBe(200)
            expect(res.json?.boards, entry.label).toHaveLength(1)
            expect(res.json?.boards[0]!.state, entry.label).toBe(entry.expectedState)
          } finally {
            if (release) await release()
          }
        })
      }
    },
    15_000,
  )

  it('B40: a board file whose referenced image is missing still counts as a board in GET /api/boards', async () => {
    await withPreparedVault(
      'yuriful-3a-b40-missing-img-',
      (folder) => {
        seedBoardFile(
          folder,
          'MissingImage.board.jsonl',
          makeSampleBoard('Missing Image', 'Has missing img', { assetIds: ['deadbeef12345678deadbeef12345678'] }),
          { id: 'id-mi', savedBy: 'naky' },
        )
      },
      { device: 'naky' },
      async (harness) => {
        const res = await listBoards(harness)
        expect(res.status).toBe(200)
        expect(res.json?.boards).toHaveLength(1)
        expect(res.json?.boards[0]).toMatchObject({
          file: 'MissingImage.board.jsonl',
          id: 'id-mi',
          title: 'Missing Image',
          state: 'ok',
        })
      },
    )
  })
})

// =================================================================================================
// 10. Requests rule 28 allows (rules 28, 28a to 28d)
// =================================================================================================

interface RouteSpec {
  label: string
  method: string
  path: string
  headers?: Record<string, string>
  body?: Buffer
}

function buildAll3aRoutes(seedRev: string, assetFile: string): RouteSpec[] {
  const saveExisting = buildWholeSave(makeSampleBoard('Alpha', 'Authorized edit'), { id: 'id-a', savedBy: 'naky' }, seedRev)
  const saveNew = buildWholeSave(makeSampleBoard('Unauthorized new', 'Nope'), { id: 'id-new', savedBy: 'naky' }, null)
  const newImg = makeAsset('99998888777766665555444433332222', 'put.png', 'image/png', 40, 32)
  return [
    { label: 'GET /api/vault', method: 'GET', path: '/api/vault' },
    { label: 'GET /api/boards', method: 'GET', path: '/api/boards' },
    { label: 'GET /api/boards/<file>', method: 'GET', path: '/api/boards/Alpha.board.jsonl' },
    {
      label: 'POST /api/boards/<file>/save',
      method: 'POST',
      path: '/api/boards/Alpha.board.jsonl/save',
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from(JSON.stringify(saveExisting), 'utf8'),
    },
    {
      label: 'POST /api/boards/new/save',
      method: 'POST',
      path: '/api/boards/new/save',
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from(JSON.stringify(saveNew), 'utf8'),
    },
    {
      label: 'PUT /api/assets/<id>?board=<file>',
      method: 'PUT',
      path: `/api/assets/${encodeURIComponent(newImg.id)}?board=Alpha.board.jsonl`,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buildImageUploadBody(newImg, { base: seedRev }),
    },
    { label: 'GET /api/assets/<file>', method: 'GET', path: `/api/assets/${encodeURIComponent(assetFile)}` },
  ]
}

async function expectRefusedAndFolderUnchanged(
  harness: VaultHarness,
  port: number,
  route: RouteSpec,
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

describe('10. Rule 28 and 28d on every 3a route', () => {
  it('rule 28 (row 1): from the app page with cookie, vault-key cookie, or bearer token, every 3a route is answered', async () => {
    const existingImg = makeAsset('aaaa0000bbbb1111cccc2222dddd3333', 'cover.png', 'image/png', 1, 32)
    let seedA!: ReturnType<typeof seedBoardFile>
    let assetFile!: string

    await withPreparedVault(
      'yuriful-3a-r28-row1-',
      (folder) => {
        assetFile = seedAssetFile(folder, existingImg).file
        seedA = seedBoardFile(
          folder,
          'Alpha.board.jsonl',
          makeSampleBoard('Alpha', 'Start', { assetIds: [existingImg.id] }),
          { id: 'id-a', savedBy: 'naky' },
        )
      },
      { device: 'naky' },
      async (harness) => {
        const key = await getVaultKey(harness)
        const authModes: Array<[string, Record<string, string>]> = [
          ['cookie', { Origin: harness.url, Cookie: `${TOKEN_COOKIE}=${harness.token}` }],
          ['vault-key cookie', { Origin: harness.url, Cookie: `${vaultTokenCookieName(key)}=${harness.token}` }],
          ['bearer', { Origin: harness.url, Authorization: `Bearer ${harness.token}` }],
        ]

        let currentRev = seedA.rev
        let counter = 1
        for (const [label, auth] of authModes) {
          expect((await getVaultInfo(harness, auth)).status, `vault (${label})`).toBe(200)
          expect((await listBoards(harness, auth)).status, `boards (${label})`).toBe(200)
          expect((await loadBoard(harness, 'Alpha.board.jsonl', auth)).status, `load (${label})`).toBe(200)
          expect((await getAsset(harness, assetFile, auth)).status, `get asset (${label})`).toBe(200)

          const uploadImg = makeAsset(`a000000000000000000000000000000${counter}`, `u${counter}.png`, 'image/png', counter, 32)
          const putRes = await putAsset(harness, uploadImg, {
            board: 'Alpha.board.jsonl',
            base: currentRev,
            headers: { ...auth, 'Content-Type': 'application/octet-stream' },
          })
          expect(putRes.status, `put asset (${label})`).toBe(200)

          const editReq = buildWholeSave(
            makeSampleBoard('Alpha', `Edited with ${label}`, { assetIds: [existingImg.id] }),
            { id: 'id-a', savedBy: 'naky' },
            currentRev,
          )
          const saveRes = await saveBoard(harness, 'Alpha.board.jsonl', editReq, {
            ...auth,
            'Content-Type': 'application/json',
          })
          expect(saveRes.status, `save (${label})`).toBe(200)
          currentRev = editReq.rev

          const newReq = buildWholeSave(makeSampleBoard(`New ${counter}`, `Created with ${label}`), { id: `id-n-${counter}`, savedBy: 'naky' }, null)
          const newRes = await saveNewBoard(harness, newReq, { ...auth, 'Content-Type': 'application/json' })
          expect(newRes.status, `new save (${label})`).toBe(200)
          counter++
        }
      },
    )
  })

  it('rule 28 (row 2): from the app page without a token or with a wrong token, every 3a route is refused (401) and changes nothing', async () => {
    const existingImg = makeAsset('aaaa0000bbbb1111cccc2222dddd3333', 'cover.png', 'image/png', 1, 32)
    let seedA!: ReturnType<typeof seedBoardFile>
    let assetFile!: string

    await withPreparedVault(
      'yuriful-3a-r28-row2-',
      (folder) => {
        assetFile = seedAssetFile(folder, existingImg).file
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Protected'), { id: 'id-a', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const port = Number(new URL(harness.url).port)
        const routes = buildAll3aRoutes(seedA.rev, assetFile)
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

  it('rule 28 (row 3): from another site Origin, Referer, or Sec-Fetch-Site (with or without token), every 3a route is refused (403) and changes nothing', async () => {
    const existingImg = makeAsset('aaaa0000bbbb1111cccc2222dddd3333', 'cover.png', 'image/png', 1, 32)
    let seedA!: ReturnType<typeof seedBoardFile>
    let assetFile!: string

    await withPreparedVault(
      'yuriful-3a-r28-row3-',
      (folder) => {
        assetFile = seedAssetFile(folder, existingImg).file
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Origin guarded'), { id: 'id-a', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const port = Number(new URL(harness.url).port)
        const otherPort = port === 65534 ? 65533 : port + 1
        const routes = buildAll3aRoutes(seedA.rev, assetFile)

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

  it('rule 28 (row 4): from no page (script), every 3a route is refused without token and answered with bearer or cookie token', async () => {
    const existingImg = makeAsset('aaaa0000bbbb1111cccc2222dddd3333', 'cover.png', 'image/png', 1, 32)
    let seedA!: ReturnType<typeof seedBoardFile>
    let assetFile!: string

    await withPreparedVault(
      'yuriful-3a-r28-row4-',
      (folder) => {
        assetFile = seedAssetFile(folder, existingImg).file
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Script'), { id: 'id-a', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const port = Number(new URL(harness.url).port)
        const routes = buildAll3aRoutes(seedA.rev, assetFile)
        for (const route of routes) {
          await expectRefusedAndFolderUnchanged(harness, port, route, {}, 401, 'no origin, no token')
        }

        // No Origin, with bearer token and with cookie token -> answered on every route.
        let curRev = seedA.rev
        let idx = 1
        for (const [label, auth] of [
          ['bearer', { Authorization: `Bearer ${harness.token}` }],
          ['cookie', { Cookie: `${TOKEN_COOKIE}=${harness.token}` }],
        ] as const) {
          expect((await getVaultInfo(harness, auth)).status, `vault (${label})`).toBe(200)
          expect((await listBoards(harness, auth)).status, `list (${label})`).toBe(200)
          expect((await loadBoard(harness, 'Alpha.board.jsonl', auth)).status, `load (${label})`).toBe(200)
          expect((await getAsset(harness, assetFile, auth)).status, `get asset (${label})`).toBe(200)
          const scriptImg = makeAsset(`b000000000000000000000000000000${idx}`, `s${idx}.png`, 'image/png', idx + 50, 32)
          expect(
            (await putAsset(harness, scriptImg, { board: 'Alpha.board.jsonl', base: curRev, headers: { ...auth, 'Content-Type': 'application/octet-stream' } })).status,
            `put asset (${label})`,
          ).toBe(200)
          const edit = buildWholeSave(makeSampleBoard('Alpha', `Script ${label}`), { id: 'id-a', savedBy: 'naky' }, curRev)
          expect((await saveBoard(harness, 'Alpha.board.jsonl', edit, { ...auth, 'Content-Type': 'application/json' })).status).toBe(200)
          curRev = edit.rev
          const created = buildWholeSave(makeSampleBoard(`Script ${label}`, 'New'), { id: `id-sc-${label}`, savedBy: 'naky' }, null)
          expect((await saveNewBoard(harness, created, { ...auth, 'Content-Type': 'application/json' })).status).toBe(200)
          idx++
        }
      },
    )
  })

  it('rule 28 (row 5): addressed by another Host or port, every 3a route is refused (403) even with valid token; loopback Host headers succeed', async () => {
    const existingImg = makeAsset('aaaa0000bbbb1111cccc2222dddd3333', 'cover.png', 'image/png', 1, 32)
    let seedA!: ReturnType<typeof seedBoardFile>
    let assetFile!: string

    await withPreparedVault(
      'yuriful-3a-r28-row5-',
      (folder) => {
        assetFile = seedAssetFile(folder, existingImg).file
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Host guarded'), { id: 'id-a', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const port = Number(new URL(harness.url).port)
        const wrongPort = port === 65534 ? 65533 : port + 1
        const routes = buildAll3aRoutes(seedA.rev, assetFile)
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
          const listRes = await rawLoopbackRequest(port, '/api/boards', 'GET', {
            Host: goodHost,
            Authorization: `Bearer ${harness.token}`,
          })
          expect(listRes.status, `GET /api/boards Host=${goodHost}`).toBe(200)

          const loadRes = await rawLoopbackRequest(port, '/api/boards/Alpha.board.jsonl', 'GET', {
            Host: goodHost,
            Authorization: `Bearer ${harness.token}`,
          })
          expect(loadRes.status, `GET /api/boards/Alpha.board.jsonl Host=${goodHost}`).toBe(200)
        }
      },
    )
  })

  it('rule 28d: every new route refuses another folder’s X-Yuriful-Vault key with HTTP 409 other-vault and changes nothing, while accepting its own key', async () => {
    const existingImg = makeAsset('aaaa0000bbbb1111cccc2222dddd3333', 'cover.png', 'image/png', 1, 32)
    let seedA!: ReturnType<typeof seedBoardFile>
    let assetFile!: string

    await withNamedPreparedVault(
      'Morning Vault',
      (folder) => {
        assetFile = seedAssetFile(folder, existingImg).file
        seedA = seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'Morning'), { id: 'id-a', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (morning) => {
        await withNamedPreparedVault('Afternoon Vault', undefined, { device: 'naky' }, async (afternoon) => {
          const morningKey = await getVaultKey(morning)
          const afternoonKey = await getVaultKey(afternoon)
          expect(morningKey).not.toBe(afternoonKey)

          const port = Number(new URL(morning.url).port)
          const routes = buildAll3aRoutes(seedA.rev, assetFile)

          // Every route except GET /api/vault refuses another folder's vault key with 409 other-vault.
          for (const route of routes) {
            if (route.path === '/api/vault') {
              const res = await rawLoopbackRequest(port, route.path, route.method, {
                Host: `127.0.0.1:${port}`,
                Authorization: `Bearer ${morning.token}`,
                [VAULT_HEADER]: afternoonKey,
              })
              expect(res.status, 'GET /api/vault ignores X-Yuriful-Vault').toBe(200)
              expect(res.json?.vault).toBe(morningKey)
              continue
            }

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
          }

          // With Morning Vault's own key, every route succeeds.
          const ownAuth = bearerHeaders(morning, { [VAULT_HEADER]: morningKey })
          expect((await listBoards(morning, ownAuth)).status).toBe(200)
          expect((await loadBoard(morning, 'Alpha.board.jsonl', ownAuth)).status).toBe(200)
          expect((await getAsset(morning, assetFile, ownAuth)).status).toBe(200)
          const okEdit = buildWholeSave(makeSampleBoard('Alpha', 'With own key'), { id: 'id-a', savedBy: 'naky' }, seedA.rev)
          expect((await saveBoard(morning, 'Alpha.board.jsonl', okEdit, { ...ownAuth, 'Content-Type': 'application/json' })).status).toBe(200)
          const okNew = buildWholeSave(makeSampleBoard('Own key new', 'Created'), { id: 'id-own-new', savedBy: 'naky' }, null)
          expect((await saveNewBoard(morning, okNew, { ...ownAuth, 'Content-Type': 'application/json' })).status).toBe(200)

          // Wrong HTTP methods on new routes answer 405.
          expect((await rawLoopbackRequest(port, '/api/boards', 'POST', { Host: `127.0.0.1:${port}`, ...ownAuth }, '{}')).status).toBe(405)
          expect((await rawLoopbackRequest(port, '/api/boards/Alpha.board.jsonl', 'POST', { Host: `127.0.0.1:${port}`, ...ownAuth }, '{}')).status).toBe(405)
          expect((await rawLoopbackRequest(port, '/api/boards/Alpha.board.jsonl/save', 'GET', { Host: `127.0.0.1:${port}`, ...ownAuth })).status).toBe(405)
          expect((await rawLoopbackRequest(port, '/api/boards/new/save', 'GET', { Host: `127.0.0.1:${port}`, ...ownAuth })).status).toBe(405)
        })
      },
    )
  })
})

// =================================================================================================
// 11. What a board keeps to itself, as a table (B37)
// =================================================================================================

type BoardBState = 'readable' | 'newer' | 'unreadable' | 'busy' | 'gone'
type RequestToA = 'load' | 'saveWhole' | 'saveOps' | 'putImage' | 'getImage' | 'saveNew' | 'listRow'

const BOARD_B_FILE = '00-Other.board.jsonl' // sorts BEFORE Alpha.board.jsonl so first-file fallbacks fail
const BOARD_A_FILE = 'Alpha.board.jsonl'
const BOARD_A_IMG = makeAsset('aaaa1111222233334444555566667777', 'alpha-pic.png', 'image/png', 11, 64)
const NEW_IMG_FOR_A = makeAsset('bbbb1111222233334444555566668888', 'alpha-upload.png', 'image/png', 12, 64)
const BOARD_A_INITIAL: BoardState = makeSampleBoard('Alpha', 'Initial A', { assetIds: [BOARD_A_IMG.id] })
const BOARD_A_EDITED: BoardState = makeSampleBoard('Alpha', 'Edited A', { assetIds: [BOARD_A_IMG.id] })

function seedBoardA(folder: string) {
  seedAssetFile(folder, BOARD_A_IMG)
  return seedBoardFile(folder, BOARD_A_FILE, BOARD_A_INITIAL, { id: 'table-id-a', savedBy: 'naky' }, T_MIDDLE)
}

function seedBoardBInState(folder: string, state: BoardBState): void {
  switch (state) {
    case 'readable':
      seedBoardFile(folder, BOARD_B_FILE, makeSampleBoard('Other', 'Board B readable'), { id: 'table-id-b', savedBy: 'naky' }, T_OLDER)
      break
    case 'newer':
      seedNewerBoardFile(folder, BOARD_B_FILE, { id: 'table-id-b', title: 'Other future', format: 9, mtimeMs: T_OLDER })
      break
    case 'unreadable':
      seedUnreadableBoardFile(folder, BOARD_B_FILE, T_OLDER)
      break
    case 'busy':
      seedBoardFile(folder, BOARD_B_FILE, makeSampleBoard('Other', 'Board B held'), { id: 'table-id-b', savedBy: 'naky' }, T_OLDER)
      break
    case 'gone':
      // Create then remove before starting so B is absent.
      seedBoardFile(folder, BOARD_B_FILE, makeSampleBoard('Other', 'Board B gone'), { id: 'table-id-b', savedBy: 'naky' }, T_OLDER)
      fs.unlinkSync(path.join(folder, 'boards', BOARD_B_FILE))
      break
  }
}

async function runRequestForA(harness: VaultHarness, request: RequestToA, revA: string): Promise<unknown> {
  switch (request) {
    case 'load': {
      const res = await loadBoard(harness, BOARD_A_FILE)
      return { status: res.status, json: res.json }
    }
    case 'saveWhole': {
      const req = buildWholeSave(BOARD_A_EDITED, { id: 'table-id-a', savedBy: 'naky' }, revA, { at: T_NEWEST })
      const res = await saveBoard(harness, BOARD_A_FILE, req)
      return { status: res.status, json: res.json }
    }
    case 'saveOps': {
      const req = buildOpsSave(BOARD_A_INITIAL, BOARD_A_EDITED, { id: 'table-id-a', savedBy: 'naky' }, revA, { at: T_NEWEST })
      const res = await saveBoard(harness, BOARD_A_FILE, req)
      return { status: res.status, json: res.json }
    }
    case 'putImage': {
      const res = await putAsset(harness, NEW_IMG_FOR_A, { board: BOARD_A_FILE, base: revA })
      return { status: res.status, json: res.json }
    }
    case 'getImage': {
      const res = await getAsset(harness, imageFileName(BOARD_A_IMG))
      return {
        status: res.status,
        contentType: res.headers.get('content-type'),
        bytesHex: res.bytes.toString('hex'),
      }
    }
    case 'saveNew': {
      const req = buildWholeSave(makeSampleBoard('Fresh', 'Created cleanly'), { id: 'table-id-fresh', savedBy: 'naky' }, null, {
        at: T_NEWEST,
      })
      const res = await saveNewBoard(harness, req)
      return { status: res.status, json: res.json }
    }
    case 'listRow': {
      const res = await listBoards(harness)
      const rowA = res.json?.boards.find((r) => r.file === BOARD_A_FILE) ?? null
      return { status: res.status, deleted: res.json?.deleted ?? null, rowA }
    }
  }
}

const ALL_B_STATES: readonly BoardBState[] = ['readable', 'newer', 'unreadable', 'busy', 'gone']
const ALL_A_REQUESTS: readonly RequestToA[] = ['load', 'saveWhole', 'saveOps', 'putImage', 'getImage', 'saveNew', 'listRow']

describe('11. What a board keeps to itself: (request to A) × (state of B) matches baseline without B (rule B37)', () => {
  describe.each(ALL_A_REQUESTS)('B37 table: [%s]', (request) => {
    // Share only the reference response. Each state still gets a fresh folder and server.
    let baselineAnswer: unknown
    beforeAll(async () => {
      await withPreparedVault(
        `yuriful-3a-tbl-base-${request}-`,
        (folder) => {
          seedBoardA(folder)
        },
        { device: 'naky' },
        async (harness) => {
          const revA = textRevision(readBoardBytes(harness.folder, BOARD_A_FILE).toString('utf8'))
          baselineAnswer = await runRequestForA(harness, request, revA)
        },
      )
    }, 15_000)

    it.each(ALL_B_STATES)('Alpha gives the same answer with 00-Other [%s] as when absent', async (bState) => {
      await withPreparedVault(
        `yuriful-3a-tbl-${request}-${bState}-`,
        (folder) => {
          seedBoardBInState(folder, bState)
          seedBoardA(folder)
        },
        { device: 'naky' },
        async (harness) => {
          const bPath = path.join(harness.folder, 'boards', BOARD_B_FILE)
          const bBytesBefore = fs.existsSync(bPath) ? fs.readFileSync(bPath) : null
          const revA = textRevision(readBoardBytes(harness.folder, BOARD_A_FILE).toString('utf8'))

          const releaseHold = bState === 'busy' ? fakeHoldForReadAndWrite(bPath) : undefined
          try {
            const actualAnswer = await runRequestForA(harness, request, revA)
            expect(actualAnswer).toEqual(baselineAnswer)
          } finally {
            if (releaseHold) await releaseHold()
          }

          if (bBytesBefore !== null) {
            expect(fs.readFileSync(bPath).equals(bBytesBefore), `00-Other (${bState}) bytes untouched`).toBe(true)
          } else {
            expect(fs.existsSync(bPath), '00-Other (gone) stays absent').toBe(false)
          }
        },
      )
    }, 15_000)
  })
})

// =================================================================================================
// 12. Added by the implementer: points settled while these tests were written that no group covered
// =================================================================================================

describe('12. A new board whose answer was lost (B4a), ties in the list, and the routes that went', () => {
  it('B4a: a save to new carrying the id of a board already in a file is a save to that file, checked against mine, and never makes a second file', async () => {
    await withPreparedVault('yuriful-3a-b4a-', undefined, { device: 'naky' }, async (harness) => {
      const meta = { id: 'b4a-board', savedBy: 'naky' }
      const first = buildWholeSave(makeSampleBoard('Tour posters', 'First save'), meta, null, { at: T_BASE + 1 })
      const created = await saveNewBoard(harness, first)
      expect(created.json).toEqual({ ok: true, rev: first.rev, file: 'Tour posters.board.jsonl' })

      // The same save arriving again, as if sent twice: refused as any save that does not name the board there.
      const twice = await saveNewBoard(harness, first)
      expect(twice.status).toBe(409)
      expect(twice.json).toEqual({ ok: false, error: 'conflict', outside: false })
      expect(listBoardFiles(harness.folder)).toEqual(['Tour posters.board.jsonl'])

      // The tab never heard the first answer: its next save goes to new again, naming the first in mine (rule 19).
      const second = buildWholeSave(makeSampleBoard('Tour posters', 'Second save'), meta, null, { mine: [first.rev], at: T_BASE + 2 })
      const carried = await saveNewBoard(harness, second)
      expect(carried.status).toBe(200)
      expect(carried.json).toEqual({ ok: true, rev: second.rev, file: 'Tour posters.board.jsonl' })
      expect(listBoardFiles(harness.folder)).toEqual(['Tour posters.board.jsonl'])
      expect(readBoardBytes(harness.folder, 'Tour posters.board.jsonl').toString('utf8')).toBe(second.text)
      const lines = await assertBoardHistoryMatchesFile(harness, 'Tour posters.board.jsonl', 'B4a')
      expect(lines).toHaveLength(2)

      // A new board of another id with the same title is a second board, as B4 makes it.
      const other = buildWholeSave(makeSampleBoard('Tour posters', 'Another board'), { id: 'b4a-other', savedBy: 'naky' }, null)
      expect((await saveNewBoard(harness, other)).json).toEqual({ ok: true, rev: other.rev, file: 'Tour posters 2.board.jsonl' })
    })
  })

  it('B4a / B25: with two files holding the id, a lost first save carries on in the one this computer last wrote', async () => {
    await withPreparedVault('yuriful-3a-b4a-two-', undefined, { device: 'naky' }, async (harness) => {
      const meta = { id: 'b4a-twice', savedBy: 'naky' }
      const first = buildWholeSave(makeSampleBoard('Sleeves', 'Written here'), meta, null, { at: T_BASE + 1 })
      expect((await saveNewBoard(harness, first)).json).toEqual({ ok: true, rev: first.rev, file: 'Sleeves.board.jsonl' })
      // A sync tool's copy, sorting before the file this computer wrote.
      fs.copyFileSync(path.join(harness.folder, 'boards', 'Sleeves.board.jsonl'), path.join(harness.folder, 'boards', 'A copy of Sleeves.board.jsonl'))
      const copyBefore = readBoardBytes(harness.folder, 'A copy of Sleeves.board.jsonl')

      const second = buildWholeSave(makeSampleBoard('Sleeves', 'Carried on'), meta, null, { mine: [first.rev], at: T_BASE + 2 })
      const res = await saveNewBoard(harness, second)
      expect(res.json).toEqual({ ok: true, rev: second.rev, file: 'Sleeves.board.jsonl' })
      expect(readBoardBytes(harness.folder, 'A copy of Sleeves.board.jsonl').equals(copyBefore)).toBe(true)
      expect(listBoardFiles(harness.folder)).toEqual(['A copy of Sleeves.board.jsonl', 'Sleeves.board.jsonl'])
    })
  })

  it('B8, settled: two rows with the same time are in file-name order', async () => {
    await withPreparedVault(
      'yuriful-3a-list-ties-',
      (folder) => {
        seedBoardFile(folder, 'Zebra.board.jsonl', makeSampleBoard('Zebra', 'Z'), { id: 'id-z', savedBy: 'naky' }, T_MIDDLE)
        seedBoardFile(folder, 'Apple.board.jsonl', makeSampleBoard('Apple', 'A'), { id: 'id-ap', savedBy: 'naky' }, T_MIDDLE)
        seedBoardFile(folder, 'Mango.board.jsonl', makeSampleBoard('Mango', 'M'), { id: 'id-m', savedBy: 'naky' }, T_NEWEST)
        seedBoardFile(folder, 'Kiwi.board.jsonl', makeSampleBoard('Kiwi', 'K'), { id: 'id-k', savedBy: 'naky' }, T_MIDDLE)
      },
      { device: 'naky' },
      async (harness) => {
        const res = await listBoards(harness)
        expect(res.json?.boards.map((r) => r.file)).toEqual(['Mango.board.jsonl', 'Apple.board.jsonl', 'Kiwi.board.jsonl', 'Zebra.board.jsonl'])
      },
    )
  })

  it('settled: the old routes GET /api/board and POST /api/save answer "No such route", and a save to an ill-named board is refused with 400', async () => {
    await withPreparedVault(
      'yuriful-3a-old-routes-',
      (folder) => {
        seedBoardFile(folder, 'Alpha.board.jsonl', makeSampleBoard('Alpha', 'A1'), { id: 'id-a', savedBy: 'naky' })
      },
      { device: 'naky' },
      async (harness) => {
        const before = snapshotTree(harness.folder)
        const oldLoad = await globalThis.fetch(`${harness.url}/api/board`, { headers: bearerHeaders(harness) })
        expect(oldLoad.status).toBe(404)
        expect(await oldLoad.json()).toEqual({ ok: false, error: 'bad-request', detail: 'No such route.' })
        const save = buildWholeSave(makeSampleBoard('Alpha', 'Old route'), { id: 'id-a', savedBy: 'naky' }, null)
        const oldSave = await globalThis.fetch(`${harness.url}/api/save`, {
          method: 'POST',
          headers: bearerHeaders(harness, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(save),
        })
        expect(oldSave.status).toBe(404)
        expect(await oldSave.json()).toEqual({ ok: false, error: 'bad-request', detail: 'No such route.' })
        for (const name of ['Alpha.txt', '._Alpha.board.jsonl', 'sub\\Alpha.board.jsonl']) {
          const res = await saveBoard(harness, name, save)
          expect(res.status, name).toBe(400)
          expect(res.json?.error, name).toBe('bad-request')
        }
        expect(snapshotTree(harness.folder)).toBe(before)
      },
    )
  })
})
