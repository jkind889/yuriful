import { describe, expect, it } from 'vitest'
import { sortedJson } from './boardFile.ts'
import { diffBoards, OpError } from './ops.ts'
import type { BoardState } from './ops.ts'
import { compactOps, expandOps } from './opsCompact.ts'
import type { CompactDelta } from './opsCompact.ts'
import { clone, generateSequence, loadFrozenReferencePairs, makeBlocksText, makeBoard, makeCompactText, makeFrame, makeFullBoard, makeImage } from './opsRules.testkit.ts'
import { canonicalTextContent } from './textDoc.ts'
import type { BlockNode, InlineRun, TextRecord } from './types.ts'

const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const bytes = (v: unknown): number => JSON.stringify(v).length

function expectExact(a: BoardState, b: BoardState, label: string): void {
  const ops = diffBoards(a, b)
  const small = compactOps(ops)
  expect(json(small), `${label}: survives JSON`).toEqual(small)
  expect(expandOps(json(small), clone(a)), `${label}: expands`).toEqual(ops)
  expect(bytes(small), `${label}: never larger`).toBeLessThanOrEqual(bytes(ops))
}

// --- Long cards ------------------------------------------------------------------------------

const VOCAB = 'the a grain paper sleeve warm vinyl colour light shadow press cover type ink room tone line study bright quiet layer edge fold note track side wide close open soft hard print matte gloss frame spread'.split(' ')
const wordsFrom = (seed: number, n: number): string[] => Array.from({ length: n }, (_, i) => VOCAB[(i * 7 + seed * 13 + ((i * i) % 11)) % VOCAB.length]!)
/** Paragraphs of 80 words. */
const paragraphs = (words: string[]): string[] => Array.from({ length: Math.ceil(words.length / 80) }, (_, i) => `${words.slice(i * 80, i * 80 + 80).join(' ')}.`)

function plainCard(text: string): BoardState {
  return makeBoard({ objects: [makeImage('i1'), makeCompactText('t1', { text }), makeImage('i2')] })
}

/** A rich card: an h1, an h2 per section, a bullet list of five items, a bold run in every paragraph. */
function richBlocks(words: string[]): BlockNode[] {
  const paras = paragraphs(words)
  const para = (p: string): BlockNode => {
    const cut = p.indexOf(' ', 20)
    const content: InlineRun[] = [{ text: p.slice(0, cut) }, { text: p.slice(cut, cut + 12), bold: true }, { text: p.slice(cut + 12) }]
    return { type: 'paragraph', content }
  }
  const blocks: BlockNode[] = [{ type: 'heading', level: 1, content: [{ text: 'A long writeup' }] }]
  paras.forEach((p, i) => {
    if (i % 8 === 0) blocks.push({ type: 'heading', level: 2, content: [{ text: `Section ${i / 8 + 1}` }] })
    if (i === 3) blocks.push({ type: 'bulletList', items: [1, 2, 3, 4, 5].map((n) => ({ blocks: [{ type: 'paragraph', content: [{ text: `Point ${n}` }] }] })) })
    blocks.push(para(p))
  })
  return blocks
}

function richCard(blocks: BlockNode[]): BoardState {
  const rec = makeBlocksText('t1', blocks)
  const content = canonicalTextContent(rec as unknown as Record<string, unknown>)
  if (!content?.blocks) throw new Error('not a rich card')
  return makeBoard({ objects: [makeImage('i1'), { ...rec, ...content } as TextRecord] })
}

/** The rich card with its last paragraph's last run changed by `edit`. */
function editRich(blocks: BlockNode[], index: number, edit: (s: string) => string): BlockNode[] {
  const next = clone(blocks)
  const block = next[index] as { content: InlineRun[] }
  const last = block.content[block.content.length - 1]!
  last.text = edit(last.text)
  return next
}

const FIVE = ' and five more words here'
const words = wordsFrom(1, 5000)
const plainText = paragraphs(words).join('\n')
const blocks = richBlocks(words)

describe('the small form (rule 23)', () => {
  it('turns every list of 200 seeded sequences back exactly', () => {
    for (let s = 1; s <= 200; s++) for (const [i, step] of generateSequence(s, 25).steps.entries()) expectExact(step.before, step.after, `seed=${s} step=${i}`)
  })

  it('turns every list of the frozen references back exactly', async () => {
    for (const p of await loadFrozenReferencePairs()) expectExact(p.a, p.b, p.label)
  })

  const passLine = (name: string, a: BoardState, b: BoardState) => {
    expectExact(a, b, name)
    const n = bytes(compactOps(diffBoards(a, b)))
    expect(n, name).toBeLessThan(1000)
  }

  it('five words added at the end of a 5,000-word plain card cost under 1,000 bytes', () => {
    expect(plainText.split(/\s+/).length).toBe(5000)
    passLine('plain, end', plainCard(plainText), plainCard(plainText + FIVE))
  })

  it('five words inserted in the middle, and deleted from the middle, of a plain card', () => {
    const mid = plainText.indexOf(' ', plainText.length / 2)
    passLine('plain, middle insert', plainCard(plainText), plainCard(plainText.slice(0, mid) + FIVE + plainText.slice(mid)))
    let end = mid
    for (let w = 0; w < 5; w++) end = plainText.indexOf(' ', end + 1)
    const cut = plainText.slice(mid, end)
    expect(cut.trim().split(' ')).toHaveLength(5)
    passLine('plain, middle delete', plainCard(plainText), plainCard(plainText.slice(0, mid) + plainText.slice(end)))
  })

  it('the same for a 5,000-word rich card with headings, a list and bold runs: text and blocks change in one operation', () => {
    const a = richCard(blocks)
    const lastPara = blocks.length - 1
    const midPara = Math.floor(blocks.length / 2) + (blocks[Math.floor(blocks.length / 2)]!.type === 'paragraph' ? 0 : 1)
    const ops = diffBoards(a, richCard(editRich(blocks, lastPara, (s) => s + FIVE)))
    expect(ops).toHaveLength(1)
    expect(Object.keys((ops[0] as { set: object }).set).sort()).toEqual(['text', 'blocks'].sort())
    const small = compactOps(ops)[0] as { d: Record<string, CompactDelta> }
    expect(Object.keys(small.d).sort()).toEqual(['blocks', 'text'])
    expect(small.d.text![0]).toBe('s')
    expect(small.d.blocks![0]).toBe('j')
    passLine('rich, end', a, richCard(editRich(blocks, lastPara, (s) => s + FIVE)))
    passLine('rich, middle insert', a, richCard(editRich(blocks, midPara, (s) => FIVE.trim() + ' ' + s)))
    passLine('rich, middle delete', a, richCard(editRich(blocks, midPara, (s) => s.replace(/^\s*(\S+\s+){5}/, ''))))
  })

  it('an hour of writing in a 2,000-word card stays under 2 MB (1,200 saves of two words)', () => {
    let text = paragraphs(wordsFrom(2, 2000)).join('\n')
    let total = 0
    for (let n = 0; n < 1200; n++) {
      const next = `${text} ${VOCAB[n % VOCAB.length]} ${VOCAB[(n * 3) % VOCAB.length]}`
      total += bytes(compactOps(diffBoards(plainCard(text), plainCard(next)))) + 120 // the rest of a history line
      text = next
    }
    expect(total).toBeLessThan(2_000_000)
  })

  it('stores the value whole when the changed part is most of it', () => {
    const a = plainCard('one two three four five six seven')
    const b = plainCard('completely different words in place')
    const ops = diffBoards(a, b)
    expect(compactOps(ops)).toEqual(ops)
    expectExact(a, b, 'whole')
  })

  it('passes operations with no long value through unchanged', () => {
    const full = makeFullBoard()
    const moved = clone(full)
    moved.objects[0]!.left += 10
    moved.objects.reverse()
    moved.frames.pop()
    moved.wires = moved.wires!.filter((w) => w.fromFrameId !== 'f3' && w.toFrameId !== 'f3')
    moved.objects.push(makeImage('n1'))
    moved.title = 'Renamed'
    const ops = diffBoards(full, moved)
    expect(new Set(ops.map((o) => o.op))).toEqual(new Set(['board', 'remove', 'set', 'add', 'restack']))
    expect(compactOps(ops)).toEqual(ops)
  })

  it('keeps a removed long card whole, so a line can be taken back from the board after it', () => {
    const a = plainCard(plainText)
    const b = makeBoard({ objects: [makeImage('i1'), makeImage('i2')] })
    const ops = diffBoards(a, b)
    expect(compactOps(ops)).toEqual(ops)
  })

  it('never changes its argument', () => {
    const ops = diffBoards(plainCard(plainText), plainCard(plainText + FIVE))
    const before = clone(ops)
    compactOps(ops)
    expect(ops).toEqual(before)
  })
})

describe('the cut never falls inside a surrogate pair', () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  const deltaOf = (a: string, b: string): CompactDelta => {
    const small = compactOps(diffBoards(plainCard(a), plainCard(b)))[0] as { d?: { text: CompactDelta } }
    if (!small.d) throw new Error('stored whole')
    return small.d.text
  }
  const pad = 'x'.repeat(200)

  it.each([
    ['an emoji changed for one sharing its high half', `${pad}ab😀cd${pad}`, `${pad}ab😁cd${pad}`],
    ['an emoji changed for one sharing its low half', `${pad}🈀${pad}`, `${pad}😀${pad}`],
    ['an emoji added before one', `${pad}😀${pad}`, `${pad}😁😀${pad}`],
    ['an emoji added after one', `${pad}😀${pad}`, `${pad}😀😁${pad}`],
    ['a combining mark added', `${pad}e${pad}`, `${pad}e\u0301${pad}`],
    ['CJK at both edges', `${pad}漢字${pad}`, `${pad}漢かな字${pad}`],
    ['a flag (two pairs) changed', `${pad}🇯🇵${pad}`, `${pad}🇰🇷${pad}`],
  ])('%s', (_, a, b) => {
    const [, at, , , removed, inserted] = deltaOf(a, b)
    expect(lone.test(removed) || lone.test(inserted)).toBe(false)
    expect(a.slice(0, at) + removed + a.slice(at + removed.length)).toBe(a)
    expectExact(plainCard(a), plainCard(b), 'pair')
  })

  it('holds for random edits of text made of emoji, marks, CJK and letters', () => {
    const alphabet = ['a', 'b', ' ', '😀', '😁', '🈀', 'e\u0301', '\u0301', '漢', 'か', '\n']
    let s = 3
    const rnd = (n: number) => ((s = (s * 1103515245 + 12345) >>> 0) % n)
    const make = (n: number) => Array.from({ length: n }, () => alphabet[rnd(alphabet.length)]!)
    for (let k = 0; k < 400; k++) {
      const chars = make(300)
      const a = chars.join('')
      const at = rnd(chars.length)
      const b = [...chars.slice(0, at), ...make(rnd(6)), ...chars.slice(at + rnd(6))].join('')
      if (a === b) continue
      const small = compactOps(diffBoards(plainCard(a), plainCard(b)))[0] as { d?: { text: CompactDelta } }
      if (small.d) expect(lone.test(small.d.text[4]) || lone.test(small.d.text[5]), `${k}`).toBe(false)
      expectExact(plainCard(a), plainCard(b), `random ${k}`)
    }
  })
})

describe('expanding a small form that does not fit, or is not one', () => {
  const a = plainCard(plainText)
  const b = plainCard(plainText + FIVE)
  const small = compactOps(diffBoards(a, b)) as Array<Record<string, unknown>>
  const lead = { op: 'set', stack: 'object', id: 'i1', set: { left: 1 }, was: { set: { left: 80 } } }

  const expectOpError = (fn: () => unknown, index: number) => {
    let caught: unknown
    try {
      fn()
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(OpError)
    expect((caught as OpError).index).toBe(index)
    expect((caught as OpError).message.length).toBeGreaterThan(0)
  }

  it('throws at the index of the operation when the record is missing', () => {
    expectOpError(() => expandOps([lead, ...small], makeBoard({ objects: [makeImage('i1')] })), 1)
  })

  it('throws when the field does not hold what the change replaces, or is not the same length', () => {
    expectOpError(() => expandOps([lead, ...small], plainCard(plainText.replace(/.$/, '!'))), 1)
    expectOpError(() => expandOps([lead, ...small], plainCard(`${plainText} `)), 1)
    expectOpError(() => expandOps([lead, ...small], plainCard(`X${plainText.slice(1)}`)), 1)
    // A deletion whose place has moved: what it says it removed is not there.
    const del = compactOps(diffBoards(a, plainCard(plainText.slice(0, 2000) + plainText.slice(2031))))[0] as { d: { text: CompactDelta } }
    expect(del.d.text[4]).toHaveLength(31)
    const shifted = clone(del)
    shifted.d.text[1] -= 1
    expectOpError(() => expandOps([lead, shifted], a), 1)
  })

  it('throws when the field is not text, or not a list, where the change says it is', () => {
    const asJson = clone(small[0]!) as { d: { text: CompactDelta } }
    asJson.d.text[0] = 'j'
    expectOpError(() => expandOps([asJson], a), 0)
  })

  it('throws when an operation it passes through does not apply', () => {
    const ops = diffBoards(makeBoard({ frames: [makeFrame('f1')] }), makeBoard({ frames: [makeFrame('f1', { left: 3 })] }))
    expectOpError(() => expandOps([lead, ...compactOps(ops)], makeBoard({ objects: [makeImage('i1')] })), 1)
    expectOpError(() => expandOps([...small, { op: 'restack', stack: 'object', id: 'nope', after: null, was: { after: null } }], a), 1)
  })

  it('applies as it goes: a delta reads the board the operations before it leave', () => {
    const one = diffBoards(plainCard(plainText), plainCard(plainText + FIVE))
    const two = diffBoards(plainCard(plainText + FIVE), plainCard(plainText + FIVE + FIVE))
    const list = [...one, ...two]
    expect(expandOps(json(compactOps(list)), a)).toEqual(list)
  })

  const cyclic: Record<string, unknown> = { op: 'add' }
  cyclic.self = cyclic
  let deep: unknown = 'x'
  for (let i = 0; i < 100_000; i++) deep = [deep]
  const throwing = Object.defineProperty({ op: 'set' }, 'stack', { get: () => { throw new Error('no') }, enumerable: true })

  it.each([
    ['null', null],
    ['an object', {}],
    ['text', 'ops'],
    ['a number', 5],
  ])('throws an OpError, not anything else, for %s in place of a list', (_, junk) => {
    expectOpError(() => expandOps(junk as unknown as unknown[], a), 0)
  })

  it.each([
    ['a null item', [null]],
    ['a number', [5]],
    ['a hole', Object.assign([], { 1: lead, length: 2 })],
    ['a set whose d is not a list of fields', [{ ...lead, d: 5 }]],
    ['a delta of the wrong shape', [{ ...small[0], d: { text: ['s', 0] } }]],
    ['a delta of wrong types', [{ ...small[0], d: { text: ['s', '0', 1, 'x', 2, 3] } }]],
    ['a delta past the end', [{ ...small[0], d: { text: ['s', 10, 5, 'x', 'abcdef', ''] } }]],
    ['a delta changing the id', [{ ...small[0], d: { id: ['s', 0, 2, 'x', 't1', 'x'] } }]],
    ['a field changed twice', [{ ...small[0], set: { text: 'x' } }]],
    ['an unknown stack', [{ ...small[0], stack: 'layer' }]],
    ['a very deep value', [{ op: 'add', stack: 'object', record: { id: 'z', deep }, after: null }]],
    ['a value that contains itself', [cyclic]],
    ['a field that throws when read', [throwing]],
    ['a big number', [{ op: 'add', stack: 'object', record: { id: 'z', n: 10n }, after: null }]],
    ['a key named __proto__', [JSON.parse('{"op":"add","stack":"object","record":{"id":"z","__proto__":{"x":1}},"after":null}')]],
    ['__proto__ in d', [JSON.parse(`{"op":"set","stack":"object","id":"t1","was":{},"d":{"__proto__":["s",0,0,"x","",""]}}`)]],
  ])('throws an OpError at the index of %s', (_, list) => {
    expectOpError(() => expandOps(list as unknown[], a), (list as unknown[]).length === 2 ? 0 : 0)
  })
})

describe('a change that gives back something no record holds', () => {
  const caught = (fn: () => unknown): unknown => {
    try {
      fn()
    } catch (e) {
      return e
    }
    return undefined
  }

  it('throws an OpError for a JSON change that gives a key named __proto__', () => {
    const a = richCard(blocks)
    const small = compactOps(diffBoards(a, richCard(editRich(blocks, blocks.length - 1, (s) => s + FIVE))))[0] as { d: { blocks: CompactDelta } }
    expect(small.d.blocks[0]).toBe('j')
    const old = sortedJson((a.objects[1] as TextRecord).blocks)
    small.d.blocks = ['j', 0, old.length, small.d.blocks[3], old, '[{"__proto__":1}]']
    const e = caught(() => expandOps([small], a))
    expect(e).toBeInstanceOf(OpError)
    expect((e as OpError).index).toBe(0)
  })

  it('throws an OpError for a ranges change that gives something other than ranges, or meets a field that is not ranges', () => {
    const spans = Array.from({ length: 60 }, (_, i) => ({ start: i * 10, end: i * 10 + 4, bold: true as const }))
    const text = 'x'.repeat(700)
    const a = makeBoard({ objects: [makeCompactText('t1', { text, spans })] })
    const b = makeBoard({ objects: [makeCompactText('t1', { text, spans: spans.map((s, i) => (i === 30 ? { ...s, italic: true as const } : s)) })] })
    const small = compactOps(diffBoards(a, b))[0] as { d: { spans: CompactDelta } }
    expect(small.d.spans[0]).toBe('o')
    expect(expandOps(json([small]), a)).toEqual(diffBoards(a, b))
    const broken = clone(small)
    broken.d.spans[5] = broken.d.spans[5] + '{'
    expect(caught(() => expandOps([broken], a))).toBeInstanceOf(OpError)
    const notRanges = makeBoard({ objects: [makeCompactText('t1', { text, spans: undefined, headings: [1] })] })
    expect(caught(() => expandOps([small], notRanges))).toBeInstanceOf(OpError)
  })
})

describe('a long card in the compact form (headings and bold runs, no list)', () => {
  /** 63 paragraphs of 80 words, a heading every eighth, a bold run in each. */
  const paras = paragraphs(wordsFrom(3, 5000))
  const text = paras.join('\n')
  const spansOf = (t: string, at: number, shift: number) => {
    const out: Array<{ start: number; end: number; bold: true }> = []
    let off = 0
    for (const p of paras) {
      const start = off + 10
      out.push({ start: start >= at ? start + shift : start, end: start + 10 >= at ? start + 10 + shift : start + 10, bold: true })
      off += p.length + 1
    }
    expect(out.every((s) => s.end <= t.length)).toBe(true)
    return out
  }
  const headings = paras.map((_, i) => (i % 8 === 0 ? 2 : 0))
  const card = (t: string, at: number, shift: number) => makeBoard({ objects: [makeCompactText('t1', { text: t, spans: spansOf(t, at, shift), headings })] })

  it.each([
    ['at the end', text.length],
    ['in the middle', text.indexOf(' ', text.length / 2)],
  ])('five words added %s cost under 1,000 bytes', (_, at) => {
    const a = card(text, 0, 0)
    const b = card(text.slice(0, at) + FIVE + text.slice(at), at, FIVE.length)
    expectExact(a, b, 'compact rich')
    const n = bytes(compactOps(diffBoards(a, b)))
    expect(n).toBeLessThan(1000)
  })
})
