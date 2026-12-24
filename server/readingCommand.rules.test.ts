// @vitest-environment node
/// <reference types="node" />
/**
 * Rules for the `npm run yuriful` reading command (agent canvas, Slice 4 step 4b:
 * docs/agent-canvas-slice-4-plan.md, rules R20 to R30 and "Outline, part, find and the command").
 *
 * Every test uses its own temporary folder and removes it afterwards.
 * Boards placed on disk keep frames and cards in one vertical column, well apart (or one card per
 * frame), so no expectation depends on the temporary stand-in reading order.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import WebSocket from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import { referencedAssetIds } from '../src/model/doc.ts'
import { boardToMarkdown } from '../src/model/reading/boardToMarkdown.ts'
import { findIn, hitsToMarkdown } from '../src/model/reading/find.ts'
import {
  asGivenOrder, makeCaption, makeDoc, makeFrame, makeImage, makeText, makeWire,
} from '../src/model/reading/reading.testkit.ts'
import { assertExactBoxes } from '../src/model/reading/order.testkit.ts'
import { ORDER_BOARD_ASSETS, ORDER_BOARD_CARDS, ORDER_BOARD_FILE, orderBoardDoc } from '../src/model/reading/orderSurfaces.testkit.ts'
import { boardsToMarkdown, countsOf, outlineOf, partOf, whichBoard } from '../src/model/reading/readingViews.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { findImageFiles, imageFileName } from '../src/model/vaultNames.ts'
import { run } from './readingCommand.ts'
import {
  createTempDir, removeDirQuietly, runInProcess, snapshotFolderWithMtimes,
  spawnYuriful, writeRawBoardFile, writeVaultAsset, writeVaultBoard,
} from './readingCommand.testkit.ts'
import { createVaultHandler, vaultKey } from './handler.ts'
import { createLiveHub } from './liveHub.ts'
import { wholeSave } from './testing.ts'
import { Vault } from './vault.ts'

const tempDirs: string[] = []

function makeTempDir(prefix = 'yuriful-read-cmd-'): string {
  const dir = createTempDir(prefix)
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0).reverse()) removeDirQuietly(dir)
})

/** Maps a board's asset ids to the real files in `<vaultDir>/assets/`. */
function assetMapOf(vaultDir: string, doc: BoardDoc): Map<string, string | null> {
  const assetsDir = path.join(vaultDir, 'assets')
  const names = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : []
  return findImageFiles(referencedAssetIds(doc.objects), names)
}

/** Builds a realistic two-board vault whose frames and cards sit in one column, well apart. */
function makeColumnVault(vaultDir: string) {
  const coverFile = imageFileName({ id: 'asset-cover', name: 'blonde-cover.jpg', type: 'image/jpeg' })
  writeVaultAsset(vaultDir, coverFile)

  const docA = makeDoc({
    title: 'Blonde review',
    frames: [
      makeFrame('f-sleeves', { name: 'Sleeves', left: 0, top: 0, width: 420, height: 460 }),
      makeFrame('f-notes', { name: 'Notes', left: 0, top: 700, width: 420, height: 320 }),
    ],
    objects: [
      makeImage('im-cover', { assetId: 'asset-cover', frameId: 'f-sleeves', left: 20, top: 20 }),
      makeCaption('cp-cover', 'im-cover', 'Warm grain on the sleeve', { frameId: 'f-sleeves', left: 20, top: 200 }),
      makeText('tx-sleeve', 'No title on the front', { frameId: 'f-sleeves', left: 20, top: 340 }),
      makeText('tx-note', 'Quiet orange\nmatte grain', { frameId: 'f-notes', left: 20, top: 740 }),
      makeText('tx-loose', 'Loose grain note', { left: 20, top: 1200 }),
    ],
    wires: [makeWire('w-1', 'f-sleeves', 'f-notes')],
  })

  const docB = makeDoc({
    title: 'Autumn sleeves',
    frames: [makeFrame('f-ref', { name: 'References', left: 0, top: 0, width: 420, height: 320 })],
    objects: [
      makeText('tx-autumn', 'Warm grain in autumn light', { frameId: 'f-ref', left: 20, top: 20 }),
      makeText('tx-reversed', 'grain warm reversed order', { frameId: 'f-ref', left: 20, top: 240 }),
    ],
  })

  const tA = Date.UTC(2026, 11, 6, 15, 0, 0)
  const tB = Date.UTC(2026, 11, 6, 12, 0, 0)
  const boardA = writeVaultBoard(vaultDir, 'Blonde review.board.jsonl', docA, { id: 'board-a', mtimeMs: tA })
  const boardB = writeVaultBoard(vaultDir, 'Autumn sleeves.board.jsonl', docB, { id: 'board-b', mtimeMs: tB })
  return { boardA, boardB, coverFile }
}

function expectOneErrorSentence(res: { code: number; out: string; err: string }, label: string): void {
  expect(res.code, `${label}: exit code 1`).toBe(1)
  expect(res.out, `${label}: empty stdout`).toBe('')
  expect(res.err.endsWith('\n'), `${label}: stderr ends with LF`).toBe(true)
  const trimmed = res.err.slice(0, -1)
  expect(trimmed.length, `${label}: non-empty error`).toBeGreaterThan(0)
  expect(trimmed.includes('\n'), `${label}: single line`).toBe(false)
  expect(trimmed.endsWith('.'), `${label}: ends with period`).toBe(true)
}

// ---- 1. R21–R24, R27: Core reading commands match the pure functions -----------------------

describe('R21–R24, R27: boards, outline, read and find match the pure functions', () => {
  it('R21, R27: boards prints exactly what boardsToMarkdown gives (ignoring non-board files in boards/) and ends with 0', async () => {
    const dir = makeTempDir('yuriful-cmd-boards-')
    const { boardA, boardB } = makeColumnVault(dir)
    // Settled: in `boards/`, only files ending in `.board.jsonl` whose names do not start with a dot are boards.
    fs.writeFileSync(path.join(dir, 'boards', 'Blonde review.md'), '# ignored reading file\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'boards', '.hidden.board.jsonl'), 'ignored\n', 'utf8')

    const expected = boardsToMarkdown([
      { file: boardA.file, changed: boardA.changed, state: 'ok', title: boardA.doc.title, ...countsOf(boardA.doc) },
      { file: boardB.file, changed: boardB.changed, state: 'ok', title: boardB.doc.title, ...countsOf(boardB.doc) },
    ])

    const res = await runInProcess(run, [dir, 'boards'])
    expect(res).toEqual({ code: 0, out: expected, err: '' })
  })

  it('R22, R27: outline <board> prints exactly what outlineOf gives and ends with 0', async () => {
    const dir = makeTempDir('yuriful-cmd-outline-')
    const { boardA } = makeColumnVault(dir)

    const expected = outlineOf(boardA.doc, { order: asGivenOrder })
    const res = await runInProcess(run, [dir, 'outline', 'Blonde review'])
    expect(res).toEqual({ code: 0, out: expected, err: '' })
  })

  it('R23, R27: read <board> prints boardToMarkdown whole and read <board> <part> prints partOf, ending with 0', async () => {
    const dir = makeTempDir('yuriful-cmd-read-')
    const { boardA } = makeColumnVault(dir)
    const opts = { details: () => ({owner:'',agent:'',source:'',colours:[]}), file: boardA.file, imageFiles: assetMapOf(dir, boardA.doc), order: asGivenOrder }

    const wholeExpected = boardToMarkdown(boardA.doc, opts)
    expect(await runInProcess(run, [dir, 'read', 'Blonde review'])).toEqual({ code: 0, out: wholeExpected, err: '' })

    for (const wanted of ['Sleeves', 'sleeves', 'tx-sleeve', '^tx-sleeve', 'im-cover', 'cp-cover']) {
      const part = partOf(boardA.doc, wanted, opts)
      expect(part.found, `expected part ${wanted}`).toBe(true)
      if (!part.found) continue
      expect(await runInProcess(run, [dir, 'read', 'Blonde review', wanted]), `read part ${wanted}`).toEqual({
        code: 0,
        out: part.markdown,
        err: '',
      })
    }
  })

  it('R24, R27: find <words…> prints exactly what hitsToMarkdown(findIn(…)) gives, joining words and quoting arguments that hold a space', async () => {
    const dir = makeTempDir('yuriful-cmd-find-')
    const { boardA, boardB } = makeColumnVault(dir)
    const pureBoards = [
      { file: boardA.file, id: 'board-a', changed: boardA.changed, doc: boardA.doc, imageFiles: assetMapOf(dir, boardA.doc) },
      { file: boardB.file, id: 'board-b', changed: boardB.changed, doc: boardB.doc, imageFiles: assetMapOf(dir, boardB.doc) },
    ]

    // Two words given as two arguments: matches in either order and across lines.
    const twoWordsQ = 'warm grain'
    const twoWordsExpected = hitsToMarkdown(twoWordsQ, findIn(pureBoards, twoWordsQ, { orderOf: () => asGivenOrder }), [])
    const twoWordsRes = await runInProcess(run, [dir, 'find', 'warm', 'grain'])
    expect(twoWordsRes).toEqual({ code: 0, out: twoWordsExpected, err: '' })
    expect(twoWordsRes.out).toContain('tx-reversed')

    // One argument holding a space is taken as quoted: matches "warm grain" together on one line only,
    // NOT "grain warm" (tx-reversed) and NOT words split across two lines.
    // Settled: a word that holds a space is put between straight double quotes, in the heading too.
    const quotedQ = '"warm grain"'
    const quotedExpected = hitsToMarkdown(quotedQ, findIn(pureBoards, quotedQ, { orderOf: () => asGivenOrder }), [])
    const quotedRes = await runInProcess(run, [dir, 'find', 'warm grain'])
    expect(quotedRes).toEqual({ code: 0, out: quotedExpected, err: '' })
    expect(quotedRes.out).toContain('cp-cover')
    expect(quotedRes.out).toContain('tx-autumn')
    expect(quotedRes.out).not.toContain('tx-reversed')
  })
})

// ---- 1b. R1–R6 through the command: read, outline and find follow the reading order --------

/**
 * The board of `orderSurfaces.testkit.ts`, which the reading order, the stand-in it replaced (top edge,
 * then left edge) and the order the board stores its records in each read differently: in one frame,
 * among the cards in no frame, and in the frames themselves. The tests above compare the command with
 * the pure functions given a stand-in order, so they would pass if the command stopped using
 * `readingOrderOf`; these do not. Every expected text is written out by hand from R2 and R4.
 */
describe('R1–R6, R22–R24: the command reads a board in the reading order', () => {
  function makeOrderVault(): string {
    const dir = makeTempDir('yuriful-cmd-order-')
    for (const asset of ORDER_BOARD_ASSETS) writeVaultAsset(dir, imageFileName(asset))
    const board = writeVaultBoard(dir, ORDER_BOARD_FILE, orderBoardDoc(), { id: 'board-grain' })
    assertExactBoxes(board.doc, ORDER_BOARD_CARDS, 'order board on disk')
    return dir
  }

  it('R2, R4, R5, R23: read <board> gives the frames in rows, and in a frame and in no frame a photo, the note under it, then the photo level with it', async () => {
    const dir = makeOrderVault()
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
    expect(await runInProcess(run, [dir, 'read', 'Grain study'])).toEqual({ code: 0, out: expected, err: '' })
  })

  it('R2, R4, R23: read <board> <frame> gives the frame’s cards in the reading order', async () => {
    const dir = makeOrderVault()
    const expected = [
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
    ].join('\n')
    expect(await runInProcess(run, [dir, 'read', 'Grain study', 'Sleeves'])).toEqual({ code: 0, out: expected, err: '' })
  })

  it('R5, R22: outline <board> lists the frames in rows: the left-hand frame before the slightly higher right-hand one, then the frame below', async () => {
    const dir = makeOrderVault()
    const expected = [
      '# Grain study',
      '',
      '- Sleeves (^fr-left): 2 images, 1 text',
      '- Scans (^fr-right): 0 images, 1 text',
      '- Notes (^fr-below): 0 images, 1 text',
      '',
      'Not in a frame: 2 images, 1 text',
      '',
    ].join('\n')
    expect(await runInProcess(run, [dir, 'outline', 'Grain study'])).toEqual({ code: 0, out: expected, err: '' })
  })

  it('R2, R4, R5, R24: find lists its hits inside a board in the reading order', async () => {
    const dir = makeOrderVault()
    const expected = [
      '# Find: grain',
      '',
      '## Grain study (`Grain study.board.jsonl`)',
      '',
      '- Title: Grain study',
      '- Image in “Sleeves” (^im-a): grain-sleeve-front.png',
      '- Text in “Sleeves” (^tx-a): Grain on the front, warm under the lamp',
      '- Image in “Sleeves” (^im-b): grain-back-print.png',
      '- Text in “Scans” (^tx-right): Grain left visible in the scan',
      '- Text in “Notes” (^tx-below): Matte grain, no gloss',
      '- Image in no frame (^im-c): grain-poster.png',
      '- Text in no frame (^tx-c): Poster grain, coarser than the sleeve',
      '- Image in no frame (^im-d): grain-ticket.png',
      '',
    ].join('\n')
    expect(await runInProcess(run, [dir, 'find', 'grain'])).toEqual({ code: 0, out: expected, err: '' })
  })
})

// ---- 2. R25: Naming a board from the command line ------------------------------------------

describe('R25: naming a board on the command line', () => {
  it('R25: finds a board by exact file name, stem, case-insensitive file name and title in any case (including spaces and non-English letters)', async () => {
    const dir = makeTempDir('yuriful-cmd-r25-')
    const doc = makeDoc({
      title: 'Обложки Café',
      objects: [makeText('t1', 'hello', { left: 20, top: 20 })],
    })
    const written = writeVaultBoard(dir, 'Café Notes.board.jsonl', doc, { id: 'b-cafe', mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0) })
    const expected = outlineOf(written.doc, { order: asGivenOrder })

    for (const name of [
      'Café Notes.board.jsonl',
      'Café Notes',
      'café notes.board.jsonl',
      'CAFÉ NOTES',
      'Обложки Café',
      'обложки café',
      'ОБЛОЖКИ CAFÉ',
    ]) {
      expect(await runInProcess(run, [dir, 'outline', name]), `outline ${name}`).toEqual({
        code: 0,
        out: expected,
        err: '',
      })
    }
  })

  it('R25: two new boards both titled “Untitled board”: the shared name is refused listing both files; the whole file name, or the second file name without its ending, picks one', async () => {
    const dir = makeTempDir('yuriful-cmd-r25-untitled-')
    const first = writeVaultBoard(dir, 'Untitled board.board.jsonl', makeDoc({ title: 'Untitled board', objects: [makeText('t1', 'first board', { left: 20, top: 20 })] }), { id: 'b-1', mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0) })
    const second = writeVaultBoard(dir, 'Untitled board 2.board.jsonl', makeDoc({ title: 'Untitled board', objects: [makeText('t2', 'second board', { left: 20, top: 20 })] }), { id: 'b-2', mtimeMs: Date.UTC(2026, 11, 6, 13, 0, 0) })
    const refusal = [
      '2 boards fit the name “Untitled board”. Name one by its whole file name:',
      '- `Untitled board 2.board.jsonl`',
      '- `Untitled board.board.jsonl`',
    ].join('\n')

    for (const command of ['read', 'outline'] as const) {
      expect(await runInProcess(run, [dir, command, 'Untitled board']), `${command} Untitled board`).toEqual({ code: 1, out: '', err: `${refusal}\n` })
    }
    const readOf = (board: typeof first) => boardToMarkdown(board.doc, { file: board.file, imageFiles: new Map(), order: asGivenOrder })
    for (const [name, written] of [
      ['Untitled board.board.jsonl', first],
      ['Untitled board 2', second],
      ['untitled BOARD 2.BOARD.JSONL', second],
    ] as const) {
      expect(await runInProcess(run, [dir, 'read', name]), `read ${name}`).toEqual({ code: 0, out: readOf(written), err: '' })
      expect(await runInProcess(run, [dir, 'outline', name]), `outline ${name}`).toEqual({ code: 0, out: outlineOf(written.doc, { order: asGivenOrder }), err: '' })
    }
  })

  it('R25, R27: prints whichBoard refusals (unknown board and duplicate title) on err and ends with 1', async () => {
    const dir = makeTempDir('yuriful-cmd-r25-refusal-')
    const doc1 = makeDoc({ title: 'Moodboard', objects: [makeText('t1', 'one', { left: 20, top: 20 })] })
    const doc2 = makeDoc({ title: 'moodboard', objects: [makeText('t2', 'two', { left: 20, top: 20 })] })
    writeVaultBoard(dir, 'Alpha.board.jsonl', doc1, { id: 'b1', mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0) })
    writeVaultBoard(dir, 'Beta.board.jsonl', doc2, { id: 'b2', mtimeMs: Date.UTC(2026, 11, 6, 11, 0, 0) })

    const rows = [
      { file: 'Alpha.board.jsonl', title: 'Moodboard' },
      { file: 'Beta.board.jsonl', title: 'moodboard' },
    ]
    const missing = whichBoard(rows, 'Ghost')
    const dup = whichBoard(rows, 'MOODBOARD')
    if (missing.found || dup.found) throw new Error('expected refusals from whichBoard')

    expect(await runInProcess(run, [dir, 'read', 'Ghost'])).toEqual({ code: 1, out: '', err: `${missing.message}\n` })
    expect(await runInProcess(run, [dir, 'outline', 'MOODBOARD'])).toEqual({ code: 1, out: '', err: `${dup.message}\n` })
  })
})

// ---- 3. R23, R27: Usage, bad arguments and part refusals -----------------------------------

describe('R23, R27: usage, argument errors and part refusals', () => {
  it('R27: prints usage naming boards, outline, read, find and mcp on out and exits 0 for no args, a folder alone and --help', async () => {
    const dir = makeTempDir('yuriful-cmd-help-')
    makeColumnVault(dir)

    for (const argv of [[], [dir], ['--help']] as const) {
      const res = await runInProcess(run, argv)
      expect(res.code, `usage for ${JSON.stringify(argv)}`).toBe(0)
      expect(res.err, `usage err for ${JSON.stringify(argv)}`).toBe('')
      expect(res.out.endsWith('\n'), `usage trailing LF for ${JSON.stringify(argv)}`).toBe(true)
      for (const word of ['boards', 'outline', 'read', 'find', 'mcp']) {
        expect(res.out, `usage mentions ${word}`).toContain(word)
      }
    }
  })

  it('R27: prints one sentence on err, nothing on out and exits 1 for an unknown command or missing required arguments', async () => {
    const dir = makeTempDir('yuriful-cmd-badargs-')
    makeColumnVault(dir)

    for (const [label, argv] of [
      ['unknown subcommand', [dir, 'delete', 'Blonde review']],
      ['outline without board', [dir, 'outline']],
      ['read without board', [dir, 'read']],
      ['find without words', [dir, 'find']],
    ] as const) {
      const res = await runInProcess(run, argv)
      expectOneErrorSentence(res, label)
    }
  })

  it('R23, R27: prints partOf refusals on err and exits 1', async () => {
    const dir = makeTempDir('yuriful-cmd-part-refusal-')
    const doc = makeDoc({
      title: 'Refusals',
      frames: [
        makeFrame('f1', { name: 'Dup', left: 0, top: 0, width: 300, height: 200 }),
        makeFrame('f2', { name: 'dup', left: 0, top: 400, width: 300, height: 200 }),
      ],
    })
    const written = writeVaultBoard(dir, 'Refusals.board.jsonl', doc, { id: 'b-ref', mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0) })
    const opts = { file: written.file, imageFiles: new Map<string, string | null>(), order: asGivenOrder }

    const notFound = partOf(written.doc, 'missing-id', opts)
    const duplicate = partOf(written.doc, 'DUP', opts)
    if (notFound.found || duplicate.found) throw new Error('expected partOf refusals')

    expect(await runInProcess(run, [dir, 'read', 'Refusals', 'missing-id'])).toEqual({
      code: 1,
      out: '',
      err: `${notFound.message}\n`,
    })
    expect(await runInProcess(run, [dir, 'read', 'Refusals', 'DUP'])).toEqual({
      code: 1,
      out: '',
      err: `${duplicate.message}\n`,
    })
  })
})

// ---- 4. R28: Never writes anything; works whether or not Yuriful is running ----------------

describe('R28: read-only guarantee and live Vault coexistence', () => {
  it('R28: leaves every file, byte, directory and modification time identical across all commands and refusals, both with and without .yuriful/', async () => {
    // 1. Vault with NO `.yuriful/` folder at all (synced vault of only `boards/` and `assets/`).
    const bareVault = makeTempDir('yuriful-cmd-r28-bare-')
    makeColumnVault(bareVault)
    expect(fs.existsSync(path.join(bareVault, '.yuriful'))).toBe(false)

    // 2. Vault WITH a `.yuriful/` folder.
    const fullVault = makeTempDir('yuriful-cmd-r28-full-')
    makeColumnVault(fullVault)
    fs.mkdirSync(path.join(fullVault, '.yuriful', 'local', 'dev'), { recursive: true })
    fs.writeFileSync(path.join(fullVault, '.yuriful', 'local', '.gitignore'), '*\n', 'utf8')

    for (const [label, dir] of [['without .yuriful/', bareVault], ['with .yuriful/', fullVault]] as const) {
      const before = snapshotFolderWithMtimes(dir)
      const invocations: readonly (readonly string[])[] = [
        [dir],
        [dir, 'boards'],
        [dir, 'outline', 'Blonde review'],
        [dir, 'read', 'Blonde review'],
        [dir, 'read', 'Blonde review', 'Sleeves'],
        [dir, 'read', 'Blonde review', 'tx-sleeve'],
        [dir, 'find', 'warm', 'grain'],
        [dir, 'find', 'warm grain'],
        [dir, 'outline', 'No such board'],
        [dir, 'read', 'Blonde review', 'no-such-part'],
        [dir, 'bogus'],
        [dir, 'outline'],
        [dir, 'read'],
        [dir, 'find'],
      ]
      for (const argv of invocations) {
        await runInProcess(run, argv)
        expect(snapshotFolderWithMtimes(dir), `${label} unchanged after ${JSON.stringify(argv.slice(1))}`).toBe(before)
      }
    }
    expect(fs.existsSync(path.join(bareVault, '.yuriful'))).toBe(false)
  })

  it('R28: reads a folder cleanly while a Vault is open on it, leaving the folder and running mark untouched', async () => {
    const dir = makeTempDir('yuriful-cmd-r28-live-')
    const vault = await Vault.open(dir, { device: 'test-device' })
    try {
      vault.announce(59_999)
      const doc = makeDoc({
        title: 'Live board',
        frames: [makeFrame('f1', { name: 'Spread', left: 0, top: 0, width: 400, height: 300 })],
        objects: [makeText('t1', 'Saved while running', { frameId: 'f1', left: 20, top: 20 })],
      })
      const saved = await vault.save('new', wholeSave(doc, null, 'test-device', 'live-board-id'))
      expect(saved.ok).toBe(true)
      if (!saved.ok) return

      const boardPath = path.join(dir, 'boards', saved.file)
      const changed = fs.statSync(boardPath).mtimeMs
      const before = snapshotFolderWithMtimes(dir)

      const listRes = await runInProcess(run, [dir, 'boards'])
      expect(listRes).toEqual({
        code: 0,
        out: boardsToMarkdown([{ file: saved.file, changed, state: 'ok', title: 'Live board', ...countsOf(doc) }]),
        err: '',
      })

      const readRes = await runInProcess(run, [dir, 'read', 'Live board'])
      expect(readRes).toEqual({
        code: 0,
        out: boardToMarkdown(doc, { file: saved.file, imageFiles: new Map(), order: asGivenOrder }),
        err: '',
      })

      const findRes = await runInProcess(run, [dir, 'find', 'Saved', 'running'])
      expect(findRes.code).toBe(0)
      expect(findRes.err).toBe('')
      expect(findRes.out).toContain('Saved while running')

      expect(snapshotFolderWithMtimes(dir)).toBe(before)
    } finally {
      vault.close()
    }
  })
})

// ---- 5. R29: Non-vault folder refusals -----------------------------------------------------

describe('R29: non-vault folder refusals', () => {
  it('R29: refuses a folder of other files with "<name> is not a Yuriful folder.", exit 1, nothing on out, nothing written', async () => {
    const parent = makeTempDir('yuriful-cmd-r29-other-')
    const otherDir = path.join(parent, 'My Notes')
    fs.mkdirSync(otherDir)
    fs.writeFileSync(path.join(otherDir, 'readme.txt'), 'keep untouched\n', 'utf8')
    const before = snapshotFolderWithMtimes(otherDir)

    for (const subcmd of [['boards'], ['outline', 'Any'], ['read', 'Any'], ['find', 'hello']] as const) {
      const res = await runInProcess(run, [otherDir, ...subcmd])
      expect(res, `refusal for ${subcmd.join(' ')}`).toEqual({
        code: 1,
        out: '',
        err: 'My Notes is not a Yuriful folder.\n',
      })
      expect(snapshotFolderWithMtimes(otherDir)).toBe(before)
    }
  })

  it('R29: refuses a non-existent folder, an empty folder and a file given as the folder with exit 1 and nothing created or changed', async () => {
    const parent = makeTempDir('yuriful-cmd-r29-kinds-')

    // 1. Non-existent folder.
    const missingDir = path.join(parent, 'Does Not Exist')
    const missingRes = await runInProcess(run, [missingDir, 'boards'])
    expect(missingRes).toEqual({ code: 1, out: '', err: 'Does Not Exist is not a Yuriful folder.\n' })
    expect(fs.existsSync(missingDir)).toBe(false)

    // 2. Empty existing folder.
    const emptyDir = path.join(parent, 'Empty Folder')
    fs.mkdirSync(emptyDir)
    const emptyBefore = snapshotFolderWithMtimes(emptyDir)
    const emptyRes = await runInProcess(run, [emptyDir, 'boards'])
    expect(emptyRes).toEqual({ code: 1, out: '', err: 'Empty Folder is not a Yuriful folder.\n' })
    expect(snapshotFolderWithMtimes(emptyDir)).toBe(emptyBefore)

    // 3. A regular file given as the folder.
    // Settled: R29 has one sentence for every case, a file given as the folder too.
    const aFile = path.join(parent, 'just-a-file.txt')
    fs.writeFileSync(aFile, 'not a folder\n', 'utf8')
    const fileBefore = snapshotFolderWithMtimes(aFile)
    const fileRes = await runInProcess(run, [aFile, 'boards'])
    expect(fileRes).toEqual({ code: 1, out: '', err: 'just-a-file.txt is not a Yuriful folder.\n' })
    expect(snapshotFolderWithMtimes(aFile)).toBe(fileBefore)
  })
})

// ---- 6. R20: Unreadable and newer-format board files ---------------------------------------

describe('R20: unreadable and newer-Yuriful board files', () => {
  it('R20: names unreadable and newer boards in boards, refuses outline and read with exact sentences, and excludes them in find', async () => {
    const dir = makeTempDir('yuriful-cmd-r20-')
    const tGood = Date.UTC(2026, 11, 6, 15, 0, 0)
    const tBroken = Date.UTC(2026, 11, 6, 14, 0, 0)
    const tFuture = Date.UTC(2026, 11, 6, 13, 0, 0)

    const goodDoc = makeDoc({ title: 'Good board', objects: [makeText('t1', 'findable velvet', { left: 20, top: 20 })] })
    const good = writeVaultBoard(dir, 'Good.board.jsonl', goodDoc, { id: 'b-good', mtimeMs: tGood })
    // Broken.board.jsonl is newer than Future.board.jsonl AND sorts before it alphabetically.
    const broken = writeRawBoardFile(dir, 'Broken.board.jsonl', 'not json at all\n', tBroken)
    const future = writeRawBoardFile(
      dir,
      'Future.board.jsonl',
      '{"yuriful":"board","format":2,"id":"future-1","savedBy":"yoru","title":"Future"}\n',
      tFuture,
    )

    // 1. `boards` lists all three in changed-time order.
    const expectedList = boardsToMarkdown([
      { file: good.file, changed: good.changed, state: 'ok', title: good.doc.title, ...countsOf(good.doc) },
      { file: broken.file, changed: broken.changed, state: 'unreadable' },
      { file: future.file, changed: future.changed, state: 'newer' },
    ])
    expect(await runInProcess(run, [dir, 'boards'])).toEqual({ code: 0, out: expectedList, err: '' })

    // 2. `outline` and `read` refuse unreadable and newer boards with the plan's exact sentences.
    // Settled: the two refusals hold the file's name between backticks.
    const brokenErr = '`Broken.board.jsonl` cannot be read as a board.\n'
    const futureErr = '`Future.board.jsonl` was written by a newer Yuriful than this one.\n'

    expect(await runInProcess(run, [dir, 'outline', 'Broken'])).toEqual({ code: 1, out: '', err: brokenErr })
    expect(await runInProcess(run, [dir, 'outline', 'Broken.board.jsonl'])).toEqual({ code: 1, out: '', err: brokenErr })
    expect(await runInProcess(run, [dir, 'read', 'Broken'])).toEqual({ code: 1, out: '', err: brokenErr })
    expect(await runInProcess(run, [dir, 'read', 'Broken', 'f1'])).toEqual({ code: 1, out: '', err: brokenErr })

    expect(await runInProcess(run, [dir, 'outline', 'Future'])).toEqual({ code: 1, out: '', err: futureErr })
    expect(await runInProcess(run, [dir, 'read', 'Future'])).toEqual({ code: 1, out: '', err: futureErr })
    expect(await runInProcess(run, [dir, 'read', 'Future', 'f1'])).toEqual({ code: 1, out: '', err: futureErr })

    // 3. `find` searches Good.board.jsonl and appends the not-searched line for both bad files.
    const expectedFind = hitsToMarkdown(
      'velvet',
      findIn([{ file: good.file, id: 'b-good', changed: good.changed, doc: good.doc, imageFiles: new Map() }], 'velvet', { orderOf: () => asGivenOrder }),
      ['Broken.board.jsonl', 'Future.board.jsonl'],
    )
    expect(await runInProcess(run, [dir, 'find', 'velvet'])).toEqual({ code: 0, out: expectedFind, err: '' })
  })
})

// ---- 7. R30: Reads what is on disk ---------------------------------------------------------

describe('R30: reads the boards as saved on disk', () => {
  it('R30: read reflects a card written to disk between two invocations', async () => {
    const dir = makeTempDir('yuriful-cmd-r30-')
    const docV1 = makeDoc({
      title: 'Evolving',
      objects: [makeText('t1', 'First card', { left: 20, top: 20 })],
    })
    const v1 = writeVaultBoard(dir, 'Evolving.board.jsonl', docV1, { id: 'b-evolve', mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0) })
    const res1 = await runInProcess(run, [dir, 'read', 'Evolving'])
    expect(res1).toEqual({
      code: 0,
      out: boardToMarkdown(v1.doc, { file: v1.file, imageFiles: new Map(), order: asGivenOrder }),
      err: '',
    })
    expect(res1.out).not.toContain('Second card')

    const docV2 = makeDoc({
      title: 'Evolving',
      objects: [
        makeText('t1', 'First card', { left: 20, top: 20 }),
        makeText('t2', 'Second card', { left: 20, top: 240 }),
      ],
    })
    const v2 = writeVaultBoard(dir, 'Evolving.board.jsonl', docV2, { id: 'b-evolve', mtimeMs: Date.UTC(2026, 11, 6, 12, 5, 0) })
    const res2 = await runInProcess(run, [dir, 'read', 'Evolving'])
    expect(res2).toEqual({
      code: 0,
      out: boardToMarkdown(v2.doc, { file: v2.file, imageFiles: new Map(), order: asGivenOrder }),
      err: '',
    })
    expect(res2.out).toContain('Second card')
  })
})

// ---- 8. Real child process: node server/yuriful.mjs ----------------------------------------

describe('child process: node server/yuriful.mjs', () => {
  it('R19, R27: boards exits with code 0 and prints UTF-8 LF-only Markdown on stdout only, ending with one LF', async () => {
    const dir = makeTempDir('yuriful-cli-boards-')
    const { boardA, boardB } = makeColumnVault(dir)
    const expected = boardsToMarkdown([
      { file: boardA.file, changed: boardA.changed, state: 'ok', title: boardA.doc.title, ...countsOf(boardA.doc) },
      { file: boardB.file, changed: boardB.changed, state: 'ok', title: boardB.doc.title, ...countsOf(boardB.doc) },
    ])

    const res = await spawnYuriful([dir, 'boards'])
    expect(res.timedOut).toBe(false)
    expect(res.code).toBe(0)
    expect(res.stderr).toBe('')
    expect(res.stdout).toBe(expected)
    expect(res.stdout.includes('\r')).toBe(false)
    expect(res.stdout.endsWith('\n')).toBe(true)
    expect(res.stdout.endsWith('\n\n')).toBe(false)
  }, 30_000)

  it('R27, R29: a refusal exits with code 1 and prints only on stderr', async () => {
    const parent = makeTempDir('yuriful-cli-refusal-')
    const notVault = path.join(parent, 'Plain Folder')
    fs.mkdirSync(notVault)
    fs.writeFileSync(path.join(notVault, 'notes.txt'), 'hello\n', 'utf8')

    const res = await spawnYuriful([notVault, 'boards'])
    expect(res.timedOut).toBe(false)
    expect(res.code).toBe(1)
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('Plain Folder is not a Yuriful folder.\n')
    expect(res.stderr.includes('\r')).toBe(false)
  }, 30_000)

  it('R19, R25, R27: non-English letters survive in CLI arguments, board names, frame names and card text', async () => {
    const dir = makeTempDir('yuriful-cli-utf8-')
    const doc = makeDoc({
      title: 'Обложки Café 日本語',
      frames: [makeFrame('f-jp', { name: '秋のジャケット', left: 0, top: 0, width: 400, height: 300 })],
      objects: [makeText('t-utf8', 'Crème brûlée — Привет — 音楽メモ', { frameId: 'f-jp', left: 20, top: 20 })],
    })
    const written = writeVaultBoard(dir, 'Café Обложки.board.jsonl', doc, {
      id: 'b-utf8',
      mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0),
    })
    const expected = boardToMarkdown(written.doc, { file: written.file, imageFiles: new Map(), order: asGivenOrder })

    const res = await spawnYuriful([dir, 'read', 'обложки café 日本語'])
    expect(res.timedOut).toBe(false)
    expect(res.code).toBe(0)
    expect(res.stderr).toBe('')
    expect(res.stdout).toBe(expected)
    expect(res.stdout.includes('\r')).toBe(false)
    expect(res.stdout.endsWith('\n')).toBe(true)
    expect(res.stdout.endsWith('\n\n')).toBe(false)
  }, 30_000)

  it('R27: --help exits with code 0 and prints usage on stdout only', async () => {
    const res = await spawnYuriful(['--help'])
    expect(res.timedOut).toBe(false)
    expect(res.code).toBe(0)
    expect(res.stderr).toBe('')
    expect(res.stdout.includes('\r')).toBe(false)
    expect(res.stdout.endsWith('\n')).toBe(true)
    for (const word of ['boards', 'outline', 'read', 'find', 'mcp']) {
      expect(res.stdout).toContain(word)
    }
  }, 30_000)
})

// ---- 9. Added by the implementer: the command's settled and chosen answers -----------------

describe('R27: answers the plan settled or left to the implementer', () => {
  it('R27, R29, R40: mcp with a word after it, or on a folder that is not Yuriful’s, is one sentence on err and 1, and speaks no protocol', async () => {
    const dir = makeTempDir('yuriful-cmd-mcp-')
    makeColumnVault(dir)
    const cases = [
      { argv: [dir, 'mcp', 'extra'], err: 'mcp takes nothing after it.\n' },
      { argv: [path.join(dir, 'missing'), 'mcp'], err: 'missing is not a Yuriful folder.\n' },
      { argv: [path.join(dir, 'boards'), 'mcp'], err: 'boards is not a Yuriful folder.\n' },
    ]
    for (const c of cases) {
      const input = new PassThrough()
      const output = new PassThrough()
      let spoken = ''
      output.on('data', (chunk: Buffer) => {
        spoken += chunk.toString('utf8')
      })
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`)
      let out = ''
      let err = ''
      const code = await run(c.argv, { out: (t) => (out += t), err: (t) => (err += t), input, output })
      expect({ code, out, err, spoken }, c.argv.join(' ')).toEqual({ code: 1, out: '', err: c.err, spoken: '' })
    }
  })

  it('R40: mcp serves on the streams it is given until its input ends, then gives 0, with nothing on out or err', async () => {
    const dir = makeTempDir('yuriful-cmd-mcp-serve-')
    makeColumnVault(dir)
    const before = snapshotFolderWithMtimes(dir)
    const input = new PassThrough()
    const output = new PassThrough()
    let spoken = ''
    output.on('data', (chunk: Buffer) => {
      spoken += chunk.toString('utf8')
    })
    let out = ''
    let err = ''
    const ended = run([dir, 'mcp'], { out: (t) => (out += t), err: (t) => (err += t), input, output })
    const send = (message: Record<string, unknown>) => input.write(`${JSON.stringify(message)}\n`)
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } } })
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'board_outline', arguments: { board: 'Blonde review' } } })
    input.end()
    expect(await ended).toBe(0)
    expect({ out, err }).toEqual({ out: '', err: '' })

    // Both answers were written before it gave back: the call that came in just before the end too.
    const messages = spoken.split('\n').slice(0, -1).map((line) => JSON.parse(line) as { id: number; result: Record<string, unknown> })
    expect(spoken.endsWith('\n')).toBe(true)
    expect(messages.map((m) => m.id)).toEqual([1, 2])
    const outline = await runInProcess(run, [dir, 'outline', 'Blonde review'])
    expect(messages[1]!.result.isError).toBe(false)
    expect((messages[1]!.result.content as Array<{ text: string }>)[0]!.text.endsWith(`\n\n${outline.out}`)).toBe(true)
    expect(snapshotFolderWithMtimes(dir)).toBe(before)
  })

  it('R27: more words than a command takes, or an option for a folder, is one sentence on err and 1', async () => {
    const dir = makeTempDir('yuriful-cmd-extra-')
    makeColumnVault(dir)
    for (const [label, argv] of [
      ['boards with a word', [dir, 'boards', 'extra']],
      ['outline with two words', [dir, 'outline', 'Blonde', 'review']],
      ['read with three words', [dir, 'read', 'Blonde review', 'Sleeves', 'more']],
      ['an option first', ['--port', '5000', dir, 'boards']],
    ] as const) {
      expectOneErrorSentence(await runInProcess(run, argv), label)
    }
  })

  it('R24, R27: a word after find that already holds its own quotes is not quoted a second time', async () => {
    const dir = makeTempDir('yuriful-cmd-find-quoted-')
    makeColumnVault(dir)
    const plain = await runInProcess(run, [dir, 'find', 'warm grain'])
    expect(plain.out.startsWith('# Find: "warm grain"\n')).toBe(true)
    expect(await runInProcess(run, [dir, 'find', '"warm grain"'])).toEqual(plain)
    expect(await runInProcess(run, [dir, 'find', '“warm grain”'])).toEqual({ ...plain, out: plain.out.replace('"warm grain"', '“warm grain”') })
  })

  it('R21, R29: a folder holding only .yuriful/ is a Yuriful folder with no boards', async () => {
    const dir = makeTempDir('yuriful-cmd-only-local-')
    fs.mkdirSync(path.join(dir, '.yuriful'))
    expect(await runInProcess(run, [dir, 'boards'])).toEqual({ code: 0, out: '# Boards\n\n*(no boards)*\n', err: '' })
    expect(await runInProcess(run, [dir, 'find', 'anything'])).toEqual({ code: 0, out: '# Find: anything\n\n*(nothing found)*\n', err: '' })
  })
})

// ---- 10. L11: live and picture ----------------------------------------------------------------

describe('L11: live and picture', () => {
  it('usage names live and picture with its options; wrong words are one sentence on err and 1', async () => {
    const dir = makeTempDir('yuriful-cmd-live-args-')
    makeColumnVault(dir)
    const help = await runInProcess(run, ['--help'])
    for (const word of ['live', 'picture <target>', '--board', '--no-labels', '--width', '--out', 'undescribed', 'claim-images [<limit>]', 'describe-image <asset>', 'similar <board> <item>']) expect(help.out).toContain(word)
    const cases: Array<[string[], string]> = [
      [[dir, 'live', 'now'], 'live takes nothing after it.\n'],
      [[dir, 'picture'], 'picture needs a target: viewport, selection, a frame, or ids and label codes separated by commas.\n'],
      [[dir, 'picture', 'K4', 'B2'], 'picture takes one target. Put a name that holds spaces in quotes, and separate ids with commas.\n'],
      [[dir, 'picture', 'K4', '--width', '100'], '--width needs a number from 256 to 2048.\n'],
      [[dir, 'picture', 'K4', '--width', 'wide'], '--width needs a number from 256 to 2048.\n'],
      [[dir, 'picture', 'K4', '--board'], '--board needs a value.\n'],
      [[dir, 'picture', 'K4', '--colour'], '--colour is not an option of picture.\n'],
      [[dir, 'undescribed', 'now'], 'undescribed takes nothing after it.\n'],
      [[dir, 'claim-images', '0'], 'claim-images takes a number from 1 to 10.\n'],
      [[dir, 'claim-images', '11'], 'claim-images takes a number from 1 to 10.\n'],
      [[dir, 'claim-images', 'few'], 'claim-images takes a number from 1 to 10.\n'],
      [[dir, 'claim-images', '2', '3'], 'claim-images takes at most one number.\n'],
      [[dir, 'claim-images', '--all'], '--all is not an option of claim-images.\n'],
      [[dir, 'describe-image'], 'describe-image needs the image’s asset, as claim-images gives it.\n'],
      [[dir, 'describe-image', 'a.png'], 'describe-image needs --file: a JSON file holding the description.\n'],
      [[dir, 'describe-image', 'a.png', 'b.png', '--file', 'x.json'], 'describe-image takes one asset.\n'],
      [[dir, 'describe-image', 'a.png', '--file'], '--file needs a value.\n'],
      [[dir, 'describe-image', 'a.png', '--file', path.join(dir, 'missing.json')], `${path.join(dir, 'missing.json')} was not found.\n`],
      [[dir, 'similar'], 'similar needs a board: its file or its title.\n'],
      [[dir, 'similar', 'Blonde review'], 'similar needs a picture of the board: its id or label code.\n'],
      [[dir, 'similar', 'Blonde review', 'K4', 'K5'], 'similar takes a board and one picture. Put a name that holds spaces in quotes.\n'],
      [[dir, 'paint'], 'paint is not a command. The commands are boards, outline, read, find, live, picture, propose, proposals, follow-up, drop, create-board, rename-board, requests, claim, answer, ask, replies, undescribed, claim-images, describe-image, similar, stash, capture, sort-stash, propose-capture and mcp.\n'],
    ]
    for (const [argv, err] of cases) expect(await runInProcess(run, argv), argv.join(' ')).toEqual({ code: 1, out: '', err })
  })

  it('live on a folder Yuriful is not running on: one sentence, code 1, nothing written', async () => {
    const dir = makeTempDir('yuriful-cmd-live-off-')
    makeColumnVault(dir)
    const before = snapshotFolderWithMtimes(dir)
    expect(await runInProcess(run, [dir, 'live'])).toEqual({ code: 1, out: '', err: `Yuriful is not running on ${path.basename(dir)}. Start it to read live context.\n` })
    expect(snapshotFolderWithMtimes(dir)).toBe(before)
  })

  it('beside a running Yuriful with an open tab: live prints the tab’s board, selection and view; picture writes the tab’s picture to --out', async () => {
    const dir = makeTempDir('yuriful-cmd-live-on-')
    const vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 200 })
    const hub = createLiveHub({ token: vault.token, key: vaultKey(vault.folder, vault.token) })
    const handler = createVaultHandler(vault, undefined, hub)
    const server = http.createServer((req, res) => handler(req, res))
    server.on('upgrade', (req, socket, head) => void (hub.upgrade(req, socket, head) || socket.destroy()))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    vault.announce(port)
    const tab = new WebSocket(`ws://127.0.0.1:${port}/api/live?role=tab&board=Live.board.jsonl&tabId=t`, { headers: { Authorization: `Bearer ${vault.token}` } })
    try {
      const doc = makeDoc({
        title: 'Live board',
        frames: [{ ...makeFrame('f-a', { name: 'Covers', left: 0, top: 0, width: 400, height: 300 }), code: 'K4' }],
        objects: [{ ...makeText('t-a', 'Warm grain', { frameId: 'f-a', left: 20, top: 20 }), code: 'Q7' }, makeText('t-b', 'Far away', { left: 5000, top: 5000 })],
      })
      writeVaultBoard(dir, 'Live.board.jsonl', doc, { id: 'b-live' })
      await new Promise<void>((resolve, reject) => {
        tab.once('open', () => resolve())
        tab.once('error', reject)
      })
      tab.on('message', (data) => {
        const m = JSON.parse(String(data)) as { type: string; requestId?: string; width?: number }
        if (m.type === 'render-request') tab.send(JSON.stringify({ type: 'render-response', requestId: m.requestId, ok: true, mimeType: 'image/webp', dataBase64: Buffer.from('RIFFpicture').toString('base64'), width: m.width, height: 300, legend: [{ code: 'K4', id: 'f-a', kind: 'frame' }] }))
      })
      tab.send(JSON.stringify({ type: 'context', boardFile: 'Live.board.jsonl', boardId: 'b-live', selectedIds: ['t-a', 't-new'], visibleIds: ['f-a', 't-a'], viewport: { zoom: 1, panX: 0, panY: 0 }, canvasSize: { width: 800, height: 600 }, active: true, at: Date.now() }))
      let live = await runInProcess(run, [dir, 'live'])
      for (let i = 0; i < 50 && live.code !== 0; i++) live = await runInProcess(run, [dir, 'live'])
      expect(live).toEqual({
        code: 0,
        err: '',
        out: [
          'Board: “Live board” (`Live.board.jsonl`)',
          '',
          '## Selected (2)',
          '',
          'Warm grain',
          '[Q7] ^t-a',
          '',
          '^t-new: not saved yet',
          '',
          '## In view (2)',
          '',
          '- frame “Covers” [K4] (^f-a)',
          '- text [Q7] (^t-a): Warm grain',
          '',
        ].join('\n'),
      })

      const out = path.join(makeTempDir('yuriful-cmd-pic-out-'), 'covers.webp')
      const pic = await runInProcess(run, [dir, 'picture', 'K4', '--width', '512', '--out', out])
      expect(pic.err).toBe('')
      expect(pic.code).toBe(0)
      expect(fs.readFileSync(out, 'utf8')).toBe('RIFFpicture')
      expect(pic.out).toBe(`Picture of “K4” on “Live board” (\`Live.board.jsonl\`), 512 × 300 pixels, drawn now by the open Yuriful tab.\n\nLabels drawn on it:\n- K4: frame “Covers” [K4] (^f-a)\n\nWritten to ${out}\n`)
    } finally {
      tab.terminate()
      hub.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      vault.close()
    }
  })
})
