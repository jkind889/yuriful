import { describe, expect, it } from 'vitest'
import { applyOps, diffBoards, invertOps, OpError } from './ops.ts'
import type { BoardState, Op } from './ops.ts'
import { compactOps, expandOps } from './opsCompact.ts'
import type { CompactOp } from './opsCompact.ts'
import {
  assertValidBoard, boardStateEqual, clone, generateSequence, loadFrozenReferencePairs,
  makeBlocksText, makeBoard, makeCompactText, makeFullBoard,
} from './opsRules.testkit.ts'
import type { FrozenPair, SeededSequence } from './opsRules.testkit.ts'
import { plainTextOf } from './textDoc.ts'
import type { BlockNode, TextRecord } from './types.ts'

const SEED_COUNT = 200
const STEPS_PER_SEED = 25

let cachedSequences: SeededSequence[] | undefined
const getSeededSequences = (): SeededSequence[] =>
  (cachedSequences ??= Array.from({ length: SEED_COUNT }, (_, s) => generateSequence(s + 1, STEPS_PER_SEED)))

let cachedFrozenPairs: Promise<FrozenPair[]> | undefined
const getFrozenPairs = (): Promise<FrozenPair[]> => (cachedFrozenPairs ??= loadFrozenReferencePairs())

const VOCAB = ['paper', 'grain', 'sleeve', 'chord', 'studio', 'warmth', 'layout', 'margin', 'canvas', 'spread'] as const

function wordsRun(count: number, offset = 0): string {
  const out: string[] = []
  for (let i = 0; i < count; i++) out.push(`${VOCAB[(i + offset) % VOCAB.length]!}${i + offset}`)
  return out.join(' ')
}

function buildPlainCardBoard(wordCount: number): BoardState {
  const paragraphs: string[] = []
  let done = 0
  while (done < wordCount) {
    const chunk = Math.min(100, wordCount - done)
    paragraphs.push(wordsRun(chunk, done))
    done += chunk
  }
  const board = makeBoard({ objects: [makeCompactText('tLong', { text: paragraphs.join('\n') })] })
  assertValidBoard(board, `plain-${wordCount}`)
  return board
}

function buildRichCardBoard(wordCount: number): BoardState {
  // Headings, a bulletList (keeps canonical `blocks` form), and paragraphs with bold runs.
  const blocks: BlockNode[] = [
    { type: 'heading', level: 1, content: [{ text: 'Studio Notes Overview' }] },
    {
      type: 'bulletList',
      items: [
        { blocks: [{ type: 'paragraph', content: [{ text: 'First ' }, { text: 'important', bold: true }, { text: ' reference point' }] }] },
        { blocks: [{ type: 'paragraph', content: [{ text: 'Second palette note' }] }] },
      ],
    },
  ]
  let remaining = wordCount - 10
  let pIndex = 0
  while (remaining > 0) {
    if (pIndex % 15 === 0) {
      blocks.push({ type: 'heading', level: 2, content: [{ text: `Section ${pIndex / 15 + 1} Notes` }] })
      remaining -= 3
    }
    const chunk = Math.min(100, remaining)
    const boldPart = Math.min(8, chunk)
    const restPart = chunk - boldPart
    const content = restPart > 0
      ? [{ text: `${wordsRun(boldPart, pIndex * 100)} `, bold: true as const }, { text: wordsRun(restPart, pIndex * 100 + boldPart) }]
      : [{ text: wordsRun(boldPart, pIndex * 100), bold: true as const }]
    blocks.push({ type: 'paragraph', content })
    remaining -= chunk
    pIndex++
  }
  const board = makeBoard({ objects: [makeBlocksText('bLong', blocks)] })
  assertValidBoard(board, `rich-${wordCount}`)
  return board
}

function expectCompactRoundTrip(a: BoardState, b: BoardState, ctx: string, maxBytes?: number): CompactOp[] {
  const ops = diffBoards(a, b)
  const opsSnap = clone(ops)
  const aSnap = clone(a)
  const compact = compactOps(ops)
  expect(ops, `${ctx}: compactOps does not mutate ops`).toEqual(opsSnap)

  const compactJson = JSON.stringify(compact)
  const jsonRoundTripped = JSON.parse(compactJson) as CompactOp[]
  expect(jsonRoundTripped, `${ctx}: compact form survives JSON round-trip`).toEqual(compact)
  expect(compactJson.length, `${ctx}: compact size never exceeds full ops`).toBeLessThanOrEqual(JSON.stringify(ops).length)
  if (maxBytes !== undefined) expect(compactJson.length, `${ctx}: compact size < ${maxBytes}`).toBeLessThan(maxBytes)

  const expanded = expandOps(jsonRoundTripped, a)
  expect(a, `${ctx}: expandOps does not mutate board`).toEqual(aSnap)
  expect(expanded, `${ctx}: expandOps deep-equals original ops`).toEqual(ops)
  expect(boardStateEqual(applyOps(clone(a), expanded), b), `${ctx}: applyOps(a, expanded) === b`).toBe(true)
  expect(boardStateEqual(applyOps(clone(b), invertOps(expanded)), a), `${ctx}: invertOps reverses back to a`).toBe(true)
  return compact
}

function expectOpError(fn: () => unknown, ctx: string, expectedIndex?: number): void {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    if (!(err instanceof OpError)) throw err
    caught = err
  }
  expect(caught, `${ctx}: throws OpError`).toBeInstanceOf(OpError)
  if (caught instanceof OpError) {
    if (expectedIndex !== undefined) expect(caught.index, `${ctx}: OpError.index`).toBe(expectedIndex)
    expect(caught.message.trim().length, `${ctx}: OpError.message non-empty`).toBeGreaterThan(0)
  }
}

describe('rule 23: compactOps / expandOps round-trip and size bound across sweeps', () => {
  it('round-trips an empty operation list', () => {
    const board = makeFullBoard()
    const compact = compactOps([])
    expect(JSON.parse(JSON.stringify(compact))).toEqual(compact)
    expect(expandOps(compact, board)).toEqual([])
  })

  it('round-trips every frozen reference pair with compact size <= full', async () => {
    const pairs = await getFrozenPairs()
    expect(pairs.length).toBeGreaterThan(1000)
    for (const p of pairs) expectCompactRoundTrip(p.a, p.b, `frozen:${p.label}`)
  })

  it(`round-trips every step across ${SEED_COUNT} seeds with compact size <= full`, () => {
    for (const seq of getSeededSequences()) {
      for (let i = 0; i < seq.steps.length; i++) {
        const s = seq.steps[i]!
        expectCompactRoundTrip(s.before, s.after, `seed=${seq.seed} step=${i} (${s.kinds.join(', ')})`)
      }
    }
  }, 20_000) // Same 5,000 transitions as the board-file sweep, including concurrent browser runs.
})

describe('rule 23: pass lines for 5,000-word plain and rich cards (< 1,000 chars)', () => {
  it('keeps five words added at the end of a 5,000-word plain text card under 1,000 chars', () => {
    const a = buildPlainCardBoard(5_000)
    const b = clone(a)
    const t = b.objects[0] as TextRecord
    t.text = `${t.text} five extra words at end`
    assertValidBoard(b, 'plain-append')
    expectCompactRoundTrip(a, b, '5000w plain append 5 words', 1_000)
  })

  it('keeps five words inserted in the middle and five words deleted in a 5,000-word plain card under 1,000 chars', () => {
    const a = buildPlainCardBoard(5_000)
    const orig = (a.objects[0] as TextRecord).text
    const mid = Math.floor(orig.length / 2)
    const spaceAt = orig.indexOf(' ', mid)

    const inserted = clone(a)
    ;(inserted.objects[0] as TextRecord).text = `${orig.slice(0, spaceAt)} inserted five crisp new words${orig.slice(spaceAt)}`
    assertValidBoard(inserted, 'plain-middle-insert')
    expectCompactRoundTrip(a, inserted, '5000w plain insert 5 words in middle', 1_000)

    const words = orig.slice(spaceAt + 1).split(' ')
    const fiveWordsLen = words.slice(0, 5).join(' ').length + 1
    const deleted = clone(a)
    ;(deleted.objects[0] as TextRecord).text = `${orig.slice(0, spaceAt)}${orig.slice(spaceAt + fiveWordsLen)}`
    assertValidBoard(deleted, 'plain-delete')
    expectCompactRoundTrip(a, deleted, '5000w plain delete 5 words', 1_000)
  })

  it('keeps five words added at end, inserted in middle, or deleted in a 5,000-word rich card (blocks + text) under 1,000 chars', () => {
    const a = buildRichCardBoard(5_000)

    const mutateRichParagraph = (paragraphPick: 'last' | 'middle', edit: (s: string) => string, label: string): BoardState => {
      const b = clone(a)
      const rec = b.objects[0] as TextRecord
      const blocks = rec.blocks!
      const paraIndexes = blocks.flatMap((blk, idx) => (blk.type === 'paragraph' && blk.content && blk.content.length > 0 ? [idx] : []))
      const targetIdx = paragraphPick === 'last' ? paraIndexes[paraIndexes.length - 1]! : paraIndexes[Math.floor(paraIndexes.length / 2)]!
      const blk = blocks[targetIdx]!
      if (blk.type !== 'paragraph' || !blk.content) throw new Error('expected paragraph block')
      const lastRun = blk.content[blk.content.length - 1]!
      if ('type' in lastRun) throw new Error('expected text run')
      lastRun.text = edit(lastRun.text)
      rec.text = plainTextOf(blocks)
      assertValidBoard(b, label)
      const ops = diffBoards(a, b)
      expect(ops).toHaveLength(1)
      if (ops[0]?.op === 'set') {
        expect(ops[0].set?.blocks, `${label}: blocks changed`).toBeDefined()
        expect(ops[0].set?.text, `${label}: text changed`).toBeDefined()
      }
      return b
    }

    const appended = mutateRichParagraph('last', (s) => `${s} five extra rich end words`, 'rich-append')
    expectCompactRoundTrip(a, appended, '5000w rich append 5 words', 1_000)

    const inserted = mutateRichParagraph('middle', (s) => {
      const cut = s.indexOf(' ', Math.floor(s.length / 2))
      return `${s.slice(0, cut)} inserted five crisp rich words${s.slice(cut)}`
    }, 'rich-middle-insert')
    expectCompactRoundTrip(a, inserted, '5000w rich insert 5 words in middle', 1_000)

    const deleted = mutateRichParagraph('middle', (s) => {
      const parts = s.split(' ')
      const mid = Math.floor(parts.length / 2)
      return [...parts.slice(0, mid), ...parts.slice(mid + 5)].join(' ')
    }, 'rich-delete')
    expectCompactRoundTrip(a, deleted, '5000w rich delete 5 words', 1_000)
  })
})

describe('rule 23: text change edges (Unicode, surrogate pairs, CJK, start/end, empty)', () => {
  it('round-trips every Unicode and boundary edge case, both short and inside long text', () => {
    const pad = `${wordsRun(80, 0)} `
    const tail = ` ${wordsRun(80, 100)}`
    const cjkPad = 'ジャケット写真と音楽レビューのレイアウト案を整理しています。'.repeat(20)

    const cases: Array<[string, string, string]> = [
      ['emoji next to emoji (different high surrogate), short', '😀', '😀🎉'],
      ['emoji next to emoji (shared high surrogate), short', '😀', '😀😃'],
      ['emoji next to emoji (shared high surrogate), long', `${pad}😀${tail}`, `${pad}😀😃${tail}`],
      ['emoji replaced by emoji sharing high surrogate, long', `${pad}😀😃${tail}`, `${pad}😀😄${tail}`],
      ['combining mark added after letter, short', 'cafe', 'cafe\u0301'],
      ['combining mark added after letter, long', `${pad}cafe${tail}`, `${pad}cafe\u0301${tail}`],
      ['change inside CJK text, short', 'ジャケット写真のレイアウト案を検討中', 'ジャケット写真の配色案を検討中'],
      ['change inside CJK text, long', `${cjkPad}レイアウト案${cjkPad}`, `${cjkPad}配色案${cjkPad}`],
      ['change at very start, short', 'hello world', 'say hello world'],
      ['change at very start, long', `${pad}${tail}`, `prefix ${pad}${tail}`],
      ['change at very end, short', 'hello world', 'hello world!'],
      ['change at very end, long', `${pad}${tail}`, `${pad}${tail} suffix`],
      ['whole text replaced, short', 'alpha beta', 'gamma delta'],
      ['whole text replaced, long', wordsRun(120, 0), 'completely different prose '.repeat(30).trim()],
      ['text made empty, short', 'some words', ''],
      ['text made empty, long', wordsRun(120, 0), ''],
      ['empty text filled, short', '', 'fresh words'],
      ['empty text filled, long', '', wordsRun(120, 0)],
    ]

    for (const [label, beforeText, afterText] of cases) {
      const a = makeBoard({ objects: [makeCompactText('tEdge', { text: beforeText })] })
      const b = makeBoard({ objects: [makeCompactText('tEdge', { text: afterText })] })
      expectCompactRoundTrip(a, b, label)
    }
  })
})

describe('rule 23: expandOps refusals', () => {
  // PLAN QUESTION: docs/agent-canvas-slice-2-plan.md says `expandOps` "Throws when the small form
  // does not fit that board" without explicitly naming `OpError` or an index for non-list inputs.
  // These tests expect `OpError` (with `index` for per-op failures and any `OpError` for non-lists),
  // matching the task contract and `applyOps`'s error type.
  it('throws OpError with the op index when expanded against a board whose text differs or whose record is gone', () => {
    const a = buildPlainCardBoard(2_000)
    const b = clone(a)
    const tB = b.objects[0] as TextRecord
    const words = tB.text.split(' ')
    tB.text = [...words.slice(0, -3), 'replaced', 'tail', 'words'].join(' ')
    const singleCompact = compactOps(diffBoards(a, b))

    const differentAtSite = clone(a)
    ;(differentAtSite.objects[0] as TextRecord).text = [...words.slice(0, -3), 'mismatch', 'other', 'words'].join(' ')
    expectOpError(() => expandOps(singleCompact, differentAtSite), 'mismatched replaced text at index 0', 0)

    const differentText = clone(a)
    ;(differentText.objects[0] as TextRecord).text = 'completely unrelated card content'
    expectOpError(() => expandOps(singleCompact, differentText), 'short mismatched text at index 0', 0)

    const missingRecord = makeBoard({ title: a.title })
    expectOpError(() => expandOps(singleCompact, missingRecord), 'missing record at index 0', 0)

    // With a preceding board op so the failing compacted op is at index 1
    const bWithTitle = clone(b)
    bWithTitle.title = 'Renamed Board'
    const multiOps = diffBoards(a, bWithTitle)
    const multiCompact = compactOps(multiOps)
    const textOpIndex = multiOps.findIndex((o) => o.op === 'set' && o.id === 'tLong')
    expect(textOpIndex).toBeGreaterThan(0)
    expectOpError(() => expandOps(multiCompact, differentText), 'mismatched text at index > 0', textOpIndex)
    expectOpError(() => expandOps(multiCompact, missingRecord), 'missing record at index > 0', textOpIndex)

    // Rich card whose blocks differ on the target board
    const richA = buildRichCardBoard(2_000)
    const richB = clone(richA)
    const recB = richB.objects[0] as TextRecord
    const lastBlock = recB.blocks![recB.blocks!.length - 1]!
    if (lastBlock.type === 'paragraph' && lastBlock.content) {
      const last = lastBlock.content[lastBlock.content.length - 1]!
      if (!('type' in last)) last.text += ' added rich tail words'
    }
    recB.text = plainTextOf(recB.blocks!)
    const richCompact = compactOps(diffBoards(richA, richB))
    const richWrong = makeBoard({ objects: [makeBlocksText('bLong', [{ type: 'codeBlock', text: 'different' }])] })
    expectOpError(() => expandOps(richCompact, richWrong), 'mismatched rich blocks at index 0', 0)
  })

  it('throws OpError (never RangeError or TypeError) for non-lists, bad list items, and 10,000-level deep values', () => {
    const board = makeFullBoard()
    const validOp: Op = { op: 'board', title: { to: 'Next', was: board.title } }
    const validCompact = compactOps([validOp])[0]!

    for (const [label, bad] of [
      ['null', null],
      ['undefined', undefined],
      ['number', 42],
      ['string', 'not-a-list'],
      ['plain object', { op: 'board' }],
    ] as const) {
      expectOpError(() => expandOps(bad as unknown as CompactOp[], board), `non-list: ${label}`)
    }

    expectOpError(() => expandOps([null], board), 'list holding null', 0)
    expectOpError(() => expandOps([123], board), 'list holding number', 0)
    expectOpError(() => expandOps(['bad'], board), 'list holding string', 0)
    expectOpError(() => expandOps([validCompact, null], board), 'list holding null at index 1', 1)

    let deepObj: Record<string, unknown> = { leaf: true }
    let deepArr: unknown[] = ['leaf']
    for (let i = 0; i < 10_000; i++) {
      deepObj = { nested: deepObj }
      deepArr = [deepArr]
    }
    expectOpError(() => expandOps([deepObj], board), '10,000-level deep object item', 0)
    expectOpError(() => expandOps([deepArr], board), '10,000-level deep array item', 0)
    expectOpError(() => expandOps(deepObj as unknown as CompactOp[], board), '10,000-level deep non-list')
  })
})
