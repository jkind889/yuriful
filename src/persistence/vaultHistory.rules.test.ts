// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../model/boardFile.ts'
import { applyOps, invertOps } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import {
  boardStateEqual,
  clone,
  makeBlocksText,
  makeBoard,
  makeCompactText,
  toBoardDoc,
} from '../model/opsRules.testkit.ts'
import { findImageFile } from '../model/vaultNames.ts'
import { plainTextOf } from '../model/textDoc.ts'
import type { BlockNode } from '../model/types.ts'
import { otherBoardsPlace } from './testing/otherBoards.ts'
import { ABSENT, tokensMatch } from './boardStore.ts'
import {
  assertHistoryInvariant,
  runVaultHistorySeeds,
  totalHistoryBytes,
  totalHistoryLines,
  UNRELATED_OPS,
} from './vaultHistory.testkit.ts'
import {
  expectSaveDidNotResolve,
  firstBoardFilePath,
  having,
  listBoardFiles,
  listBoardsDirEntries,
  listDirEntries,
  makeAsset,
  makeEntry,
  none,
  plainDoc,
  withVault,
} from './vaultRules.testkit.ts'

// Seeds 1..50 run here in single-board mode (seeds 51..200 run in vaultHistory.sweep{2,3,4}.rules.test.ts
// so the 200-seed sweep fans out across 4 workers). The first 20 exercise every step kind in each
// sibling order as well. The explicit interruption cases below run in all three.
const SEED_COUNT = otherBoardsPlace() === null ? 50 : 20

describe('rules 20 to 22: history invariant across seeded sequences', () => {
  it(
    `keeps history exact, chained, and matching the file after every step across seeds 1..${SEED_COUNT}`,
    () => runVaultHistorySeeds(1, SEED_COUNT),
    120_000,
  )
})

describe('grid: a save cut short (rules 15 to 21)', () => {
  it('row 1 (stops after writing a new image): folder holds old board and unused image; next start keeps both and adds no history line', async () => {
    await withVault('yuriful-cut-image-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const a1 = makeAsset('img-old-0001', 'first.png', 'image/png', 1)
      const a2 = makeAsset('img-new-0002', 'orphan.png', 'image/png', 2)
      const b1 = plainDoc('Board 1', [a1.id])
      const t1 = await store.save(b1, ABSENT, having(a1), makeEntry(makeBoard(), b1, ABSENT, harness.device))
      const linesBefore = totalHistoryLines(harness.folder)

      const b2 = plainDoc('Board 2', [a1.id, a2.id])
      harness.stopAfter('image')
      await expectSaveDidNotResolve(store.save(b2, t1, having(a2), makeEntry(b1, b2, t1, harness.device)))

      // While stopped: old board is intact and new image file is already in assets/.
      const boardPath = firstBoardFilePath(harness.folder)!
      const parsedStopped = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      expect(parsedStopped.ok).toBe(true)
      if (parsedStopped.ok) expect(boardStateEqual(parsedStopped.board, b1)).toBe(true)
      expect(findImageFile(a2.id, listDirEntries(path.join(harness.folder, 'assets')))).not.toBeNull()
      expect(totalHistoryLines(harness.folder)).toBe(linesBefore)

      // Next start: nothing to do; board is still b1, image file remains, and history has no extra line.
      await harness.start()
      const loaded = await harness.store().load()
      expect(loaded).not.toBeNull()
      expect(boardStateEqual(loaded!.doc, b1)).toBe(true)
      expect(tokensMatch(loaded!.token, t1)).toBe(true)
      expect(findImageFile(a2.id, listDirEntries(path.join(harness.folder, 'assets')))).not.toBeNull()
      const lines = await assertHistoryInvariant(harness, true, 'row 1 after start')
      expect(lines).toHaveLength(1)
    })
  })

  it('row 2 (stops after writing the temporary board file): folder has old board and stray temp file; next start removes the temp file', async () => {
    await withVault('yuriful-cut-temp-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Before temp stop')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))
      const b2 = plainDoc('Never moved')

      harness.stopAfter('temp')
      await expectSaveDidNotResolve(store.save(b2, t1, none, makeEntry(b1, b2, t1, harness.device)))

      // While stopped: board file is still b1 and a stray temporary file sits beside it in boards/.
      const boardsDir = path.join(harness.folder, 'boards')
      const entriesWhileStopped = listBoardsDirEntries(harness.folder)
      const boardFiles = listBoardFiles(harness.folder)
      expect(boardFiles).toHaveLength(1)
      expect(entriesWhileStopped.length).toBeGreaterThan(boardFiles.length)

      const parsedStopped = readBoardFile(fs.readFileSync(path.join(boardsDir, boardFiles[0]!), 'utf8'))
      expect(parsedStopped.ok).toBe(true)
      if (parsedStopped.ok) expect(boardStateEqual(parsedStopped.board, b1)).toBe(true)

      // Next start: the stray temporary file is gone and the old board is untouched, its reading file beside it (Slice 4, step 4c).
      await harness.start()
      expect(listBoardsDirEntries(harness.folder)).toEqual([...boardFiles, ...boardFiles.map((f) => f.replace(/\.board\.jsonl$/, '.md'))])
      const loaded = await harness.store().load()
      expect(loaded).not.toBeNull()
      expect(boardStateEqual(loaded!.doc, b1)).toBe(true)
      expect(tokensMatch(loaded!.token, t1)).toBe(true)
      const lines = await assertHistoryInvariant(harness, true, 'row 2 after start')
      expect(lines).toHaveLength(1)
    })
  })

  it('row 3 (stops after moving the board into place): folder has new board with history one line short; next start records the missing line as unrecorded', async () => {
    await withVault('yuriful-cut-move-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('First board')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))
      const linesBefore = totalHistoryLines(harness.folder)

      const b2 = plainDoc('Moved into place')
      harness.stopAfter('move')
      await expectSaveDidNotResolve(store.save(b2, t1, none, makeEntry(b1, b2, t1, harness.device)))

      // While stopped: new board is on disk, history file is still one line short.
      const boardPath = firstBoardFilePath(harness.folder)!
      const parsedStopped = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      expect(parsedStopped.ok).toBe(true)
      if (parsedStopped.ok) expect(boardStateEqual(parsedStopped.board, b2)).toBe(true)
      expect(totalHistoryLines(harness.folder)).toBe(linesBefore)

      // Next start: missing line is recorded with author { kind: 'unrecorded' }.
      await harness.start()
      const linesAfterStart = await harness.history()
      expect(linesAfterStart).toHaveLength(2)
      expect(linesAfterStart[1]!.author).toEqual({ kind: 'unrecorded' })

      const lines = await assertHistoryInvariant(harness, true, 'row 3 after start')
      expect(lines).toHaveLength(2)
      expect(lines[1]!.author).toEqual({ kind: 'unrecorded' })
    })
  })

  it('row 4 (stops after writing the history line): folder has new board and complete history; next start refreshes its own copy without duplicating history', async () => {
    await withVault('yuriful-cut-history-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Save 1')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))
      const linesAfterFirst = totalHistoryLines(harness.folder)

      const b2 = plainDoc('Save 2')
      harness.stopAfter('history')
      await expectSaveDidNotResolve(store.save(b2, t1, none, makeEntry(b1, b2, t1, harness.device)))

      // While stopped: new board and complete history are already on disk.
      const boardPath = firstBoardFilePath(harness.folder)!
      const parsedStopped = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      expect(parsedStopped.ok).toBe(true)
      if (parsedStopped.ok) expect(boardStateEqual(parsedStopped.board, b2)).toBe(true)
      expect(totalHistoryLines(harness.folder)).toBe(linesAfterFirst + 1)

      // Next start: history stays at 2 lines (no duplicate), and the server's own copy is refreshed to b2.
      await harness.start()
      const linesAfterStart = await assertHistoryInvariant(harness, true, 'row 4 after start')
      expect(linesAfterStart).toHaveLength(2)
      expect(linesAfterStart[1]!.author).toEqual({ kind: 'person', device: harness.device })

      // Prove the server's own copy was refreshed from b2 (not left at b1): an outside edit to b3 appends a diff from b2 -> b3.
      const b3 = plainDoc('Outside edit after refresh')
      const parsedCurrent = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      expect(parsedCurrent.ok).toBe(true)
      const rewritten = writeBoardFile(b3, parsedCurrent.ok ? parsedCurrent.meta : { id: 'b', savedBy: harness.device })
      expect(rewritten).not.toBeNull()
      fs.writeFileSync(boardPath, rewritten!, 'utf8')

      const linesAfterOutside = await assertHistoryInvariant(harness, true, 'row 4 after outside edit')
      expect(linesAfterOutside).toHaveLength(3)
      expect(linesAfterOutside[2]!.author).toEqual({ kind: 'unrecorded' })
      expect(boardStateEqual(applyOps(b2, linesAfterOutside[2]!.ops), b3)).toBe(true)
    })
  })

  it('row 5 and rule 19 (stops before answering): save rejects or never answers; after restart the same store carries on without conflict and history holds both changes', async () => {
    await withVault('yuriful-cut-answer-rule19-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Base board')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))

      const b2 = clone(b1)
      b2.title = 'Lost answer edit'
      b2.objects.push(makeCompactText('txt-lost', { text: 'Saved before drop' }))

      harness.stopAfter('answer')
      await expectSaveDidNotResolve(store.save(b2, t1, none, makeEntry(b1, b2, t1, harness.device)))

      // While stopped: board file is already b2 and history is complete (2 lines).
      const boardPath = firstBoardFilePath(harness.folder)!
      const parsedStopped = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      expect(parsedStopped.ok).toBe(true)
      if (parsedStopped.ok) expect(boardStateEqual(parsedStopped.board, b2)).toBe(true)
      expect(totalHistoryLines(harness.folder)).toBe(2)

      // Start again: the SAME store saves b2 + one more edit against the stale pre-save token t1 (no conflict).
      await harness.start()
      const b3 = clone(b2)
      b3.objects.push(makeCompactText('txt-next', { text: 'Edit after restart' }))

      const t3 = await store.save(b3, t1, none, makeEntry(b1, b3, t1, harness.device))
      expect(tokensMatch(t3, t1)).toBe(false)

      const loaded = await store.load()
      expect(loaded).not.toBeNull()
      expect(boardStateEqual(loaded!.doc, b3)).toBe(true)
      expect(tokensMatch(loaded!.token, t3)).toBe(true)

      const lines = await assertHistoryInvariant(harness, true, 'rule 19 after follow-up save')
      expect(lines).toHaveLength(3)
      // History holds both changes separately: empty -> b1 -> b2 -> b3.
      const afterB1 = applyOps(makeBoard(), lines[0]!.ops)
      const afterB2 = applyOps(afterB1, lines[1]!.ops)
      const afterB3 = applyOps(afterB2, lines[2]!.ops)
      expect(boardStateEqual(afterB1, b1)).toBe(true)
      expect(boardStateEqual(afterB2, b2)).toBe(true)
      expect(boardStateEqual(afterB3, b3)).toBe(true)
    })
  })
})

/**
 * Builds a ~5,000-word rich card (a heading, 80 paragraphs with bold runs, and a 12-item bullet list) so its
 * `blocks` survive `parseDoc` / `readBoardFile` instead of collapsing to the compact form. When `middleInsert`
 * is provided, those words are inserted in the middle of paragraph 40.
 */
function buildLongRichBlocks(middleInsert = ''): BlockNode[] {
  const words = (prefix: string, start: number, count: number) =>
    Array.from({ length: count }, (_, i) => `${prefix}${start + i}`).join(' ')

  const blocks: BlockNode[] = [{ type: 'heading', level: 1, content: [{ text: 'Studio listening notes' }] }]

  for (let p = 0; p < 80; p++) {
    const insert = p === 40 && middleInsert ? ` ${middleInsert}` : ''
    blocks.push({
      type: 'paragraph',
      content: [
        { text: `${words(`p${p}a`, 0, 20)} ` },
        { text: words(`p${p}b`, 0, 12), bold: true },
        { text: ` ${words(`p${p}c`, 0, 13)}${insert} ${words(`p${p}d`, 0, 13)}.` },
      ],
    })
  }

  blocks.push({
    type: 'bulletList',
    items: Array.from({ length: 12 }, (_, item) => ({
      blocks: [
        {
          type: 'paragraph',
          content: [
            { text: `Item ${item + 1}: `, bold: true },
            { text: `${words(`li${item}`, 0, 28)}.` },
          ],
        },
      ],
    })),
  })

  return blocks
}

function assertHasBlocks(board: BoardState, id: string, label: string): void {
  const rec = board.objects.find((o) => o.id === id)
  expect(rec?.type, `${label}: text record`).toBe('text')
  if (rec?.type === 'text') {
    expect(Array.isArray(rec.blocks) && rec.blocks.length > 0, `${label}: retains blocks`).toBe(true)
  }
}

describe('rules 21, 22, 22d, 22f, 23: authors, line endings, and compact history', () => {
  it('rules 21 and 22: ordinary saves record person + device (with entry, no entry, or wrong entry); outside edit records unrecorded', async () => {
    await withVault('yuriful-authors-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Step 1')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))

      const b2 = plainDoc('Step 2 no entry')
      const t2 = await store.save(b2, t1, none)

      const b3 = plainDoc('Step 3 wrong entry')
      const t3 = await store.save(b3, t2, none, {
        ops: UNRELATED_OPS,
        author: { kind: 'person', device: harness.device },
        at: 1_700_000_000_300,
        base: t2,
      })
      expect(tokensMatch(t3, t2)).toBe(false)

      const linesAfterSaves = await assertHistoryInvariant(harness, true, 'ordinary saves')
      expect(linesAfterSaves).toHaveLength(3)
      for (const line of linesAfterSaves) {
        expect(line.author).toEqual({ kind: 'person', device: harness.device })
      }

      // Outside edit naming this same device is recorded as { kind: 'unrecorded' }.
      const boardPath = firstBoardFilePath(harness.folder)!
      const parsed = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      expect(parsed.ok).toBe(true)
      const b4 = plainDoc('Outside edit')
      const text = writeBoardFile(b4, { id: parsed.ok ? parsed.meta.id : 'b', savedBy: harness.device })
      expect(text).not.toBeNull()
      fs.writeFileSync(boardPath, text!, 'utf8')

      const linesAfterOutside = await assertHistoryInvariant(harness, true, 'after outside edit')
      expect(linesAfterOutside).toHaveLength(4)
      expect(linesAfterOutside[3]!.author).toEqual({ kind: 'unrecorded' })
    })
  })

  it('rule 22f: rewriting the board file with CRLF line endings changes the revision, loads normally, adds no history line, and allows the next save', async () => {
    await withVault('yuriful-crlf-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Line endings')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))
      expect(t1.kind).toBe('rev')

      const boardPath = firstBoardFilePath(harness.folder)!
      const lfText = fs.readFileSync(boardPath, 'utf8')
      expect(lfText.includes('\r\n')).toBe(false)

      const crlfText = lfText.replace(/\n/g, '\r\n')
      expect(crlfText).not.toBe(lfText)
      fs.writeFileSync(boardPath, crlfText, 'utf8')

      const loaded = await store.load()
      expect(loaded).not.toBeNull()
      expect(boardStateEqual(loaded!.doc, b1)).toBe(true)
      expect(loaded!.token.kind).toBe('rev')
      expect(tokensMatch(loaded!.token, t1)).toBe(false)

      const histAfterReload = await harness.history()
      expect(histAfterReload).toHaveLength(1)

      const b2 = plainDoc('Saved after CRLF')
      const t2 = await store.save(b2, loaded!.token, none, makeEntry(b1, b2, loaded!.token, harness.device))
      expect(tokensMatch(t2, loaded!.token)).toBe(false)

      // B20: the save retitles the board, so its file follows the new title.
      const savedPath = firstBoardFilePath(harness.folder)!
      expect(path.basename(savedPath)).toBe('Saved after CRLF.board.jsonl')
      const rewrittenText = fs.readFileSync(savedPath, 'utf8')
      expect(rewrittenText.includes('\r\n')).toBe(false)

      const histAfterSave = await assertHistoryInvariant(harness, true, 'rule 22f after save following CRLF')
      expect(histAfterSave).toHaveLength(2)
      const prevRev = t1.kind === 'rev' ? t1.rev : ''
      const crlfRev = loaded!.token.kind === 'rev' ? loaded!.token.rev : ''
      expect(histAfterSave[0]!.base).toBeNull()
      // Strict chaining: base is the previous history line's rev (t1.rev), not the CRLF file hash.
      expect(histAfterSave[1]!.base).toBe(prevRev)
      expect(histAfterSave[1]!.base).not.toBe(crlfRev)
      expect(histAfterSave[1]!.rev).toBe(t2.kind === 'rev' ? t2.rev : '')
      const replayed = applyOps(applyOps(makeBoard(), histAfterSave[0]!.ops), histAfterSave[1]!.ops)
      expect(boardStateEqual(replayed, b2)).toBe(true)
    })
  })

  it('rule 23: adding five words to a 5,000-word plain or rich card costs under 1 KB in history and stays reversible', async () => {
    await withVault('yuriful-rule23-small-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const plainWords = Array.from({ length: 5000 }, (_, i) => `word${i}`)
      const plainBefore = plainWords.join(' ')
      const plainAfter = [...plainWords.slice(0, 2500), 'five', 'extra', 'words', 'added', 'here', ...plainWords.slice(2500)].join(' ')

      const richBeforeBlocks = buildLongRichBlocks()
      const richAfterBlocks = buildLongRichBlocks('five more rich words added')
      const plainCard = makeCompactText('long-plain', { text: plainBefore, width: 480 })
      const richCard = makeBlocksText('long-rich', richBeforeBlocks, { left: 560, width: 480 })

      const b1 = toBoardDoc(makeBoard({ title: 'Long notes', objects: [plainCard, richCard] }))
      // Confirm the rich fixture survives board-file serialization and reload with its `blocks` intact.
      const b1Text = writeBoardFile(b1, { id: 'rule23-check', savedBy: harness.device })
      expect(b1Text).not.toBeNull()
      const b1RoundTrip = readBoardFile(b1Text!)
      expect(b1RoundTrip.ok).toBe(true)
      if (b1RoundTrip.ok) assertHasBlocks(b1RoundTrip.board, 'long-rich', 'b1 round-trip')

      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))
      const storedB1 = (await store.load())!.doc
      assertHasBlocks(storedB1, 'long-rich', 'stored b1')

      const bytesAfterB1 = totalHistoryBytes(harness.folder)
      const b2 = clone(storedB1)
      const p2 = b2.objects.find((o) => o.id === 'long-plain')!
      if (p2.type === 'text') p2.text = plainAfter
      const t2 = await store.save(b2, t1, none, makeEntry(storedB1, b2, t1, harness.device))
      const plainGrowth = totalHistoryBytes(harness.folder) - bytesAfterB1
      expect(plainGrowth).toBeGreaterThan(0)
      expect(plainGrowth).toBeLessThan(1024)
      const storedB2 = (await store.load())!.doc

      const bytesAfterB2 = totalHistoryBytes(harness.folder)
      const b3 = clone(storedB2)
      const r3 = b3.objects.find((o) => o.id === 'long-rich')!
      if (r3.type === 'text') {
        r3.blocks = richAfterBlocks
        r3.text = plainTextOf(richAfterBlocks)
      }
      const b3Text = writeBoardFile(b3, { id: 'rule23-check', savedBy: harness.device })
      expect(b3Text).not.toBeNull()
      const b3RoundTrip = readBoardFile(b3Text!)
      expect(b3RoundTrip.ok).toBe(true)
      if (b3RoundTrip.ok) assertHasBlocks(b3RoundTrip.board, 'long-rich', 'b3 round-trip')

      await store.save(b3, t2, none, makeEntry(storedB2, b3, t2, harness.device))
      const richGrowth = totalHistoryBytes(harness.folder) - bytesAfterB2
      expect(richGrowth).toBeGreaterThan(0)
      expect(richGrowth).toBeLessThan(1024)
      const storedB3 = (await store.load())!.doc
      assertHasBlocks(storedB3, 'long-rich', 'stored b3')

      const lines = await assertHistoryInvariant(harness, true, 'rule 23 compact history')
      expect(lines).toHaveLength(3)
      // Forward and reverse must match the boards as stored in the vault for both edits.
      expect(boardStateEqual(applyOps(storedB1, lines[1]!.ops), storedB2)).toBe(true)
      expect(boardStateEqual(applyOps(storedB2, invertOps(lines[1]!.ops)), storedB1)).toBe(true)
      expect(boardStateEqual(applyOps(storedB2, lines[2]!.ops), storedB3)).toBe(true)
      expect(boardStateEqual(applyOps(storedB3, invertOps(lines[2]!.ops)), storedB2)).toBe(true)
    })
  })
})
