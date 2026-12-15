import { describe, expect, it } from 'vitest'
import { parseDoc, serializeDoc } from './doc.ts'
import { Scene } from './proposals/scene.ts'
import { boardToMarkdown } from './reading/boardToMarkdown.ts'
import { asGivenOrder, makeCaption, makeDoc, makeFrame, makeImage, makeText, makeWire } from './reading/reading.testkit.ts'
import { partOf } from './reading/readingViews.ts'
import type { BoardDoc } from './types.ts'
import { cardNameOf, pruneWires, wireJoins, wiresWithout } from './wires.ts'

/**
 * Agent canvas spec X3: the wire tool also joins two cards. The rules tested here:
 *
 * C1. A wire's stored ends are both frames or both cards (pictures or texts, note cards included); a
 *     frame joined to a card, a missing end or a self-wire is not a wire, and is dropped on reading.
 * C2. A board with wires between cards is stored and read back exactly, with or without frames (version 4,
 *     `frames: []` when it has none), and the wires between frames are unchanged.
 * C3. A wire goes with either of its ends.
 * C4. A card's name at a wire's end: a note by its note's name, a text by its first line, a picture by its
 *     caption or description, else "Picture".
 * C5. The reading form writes a card's wires straight after the card, naming the card each goes to, and a
 *     card's part brings them; the words of either card are unchanged.
 * C6. A proposal that deletes a card takes its wires, so no wire is left dangling.
 */

const roundTrip = (doc: BoardDoc) => parseDoc(JSON.parse(JSON.stringify(serializeDoc(doc))))

describe('C1: what a wire may join', () => {
  const frames = new Set(['f1', 'f2'])
  const cards = new Set(['t1', 't2', 'i1'])
  it.each([
    ['two frames', 'f1', 'f2', 'frames'],
    ['two texts', 't1', 't2', 'cards'],
    ['a picture and a text', 'i1', 't1', 'cards'],
    ['a frame and a card', 'f1', 't1', null],
    ['a card and a frame', 't1', 'f2', null],
    ['itself (card)', 't1', 't1', null],
    ['itself (frame)', 'f1', 'f1', null],
    ['a missing card', 't1', 'gone', null],
  ] as const)('%s', (_, from, to, joins) => {
    expect(wireJoins(makeWire('w', from, to), frames, cards)).toBe(joins)
  })

  it('without card ids only frames are joined, as before', () => {
    expect(wireJoins(makeWire('w', 't1', 't2'), frames)).toBeNull()
    expect(pruneWires([makeWire('w', 't1', 't2'), makeWire('v', 'f1', 'f2')], frames).map((w) => w.id)).toEqual(['v'])
  })

  it('keeps one of two wires with the same ends and edges', () => {
    const kept = pruneWires([makeWire('a', 't1', 't2'), makeWire('b', 't1', 't2'), makeWire('c', 't2', 't1')], frames, cards)
    expect(kept.map((w) => w.id)).toEqual(['a', 'c'])
  })

  it('drops a mixed, dangling or self wire on reading, keeping the rest of the board', () => {
    const doc = makeDoc({
      frames: [makeFrame('f1'), makeFrame('f2', { left: 600 })],
      objects: [makeText('t1', 'One'), makeText('t2', 'Two', { left: 400 })],
      wires: [makeWire('ok', 't1', 't2'), makeWire('frames', 'f1', 'f2'), makeWire('mixed', 'f1', 't1'), makeWire('dangling', 't1', 'nope'), makeWire('self', 't2', 't2')],
    })
    const stored = { ...(serializeDoc(doc) as unknown as Record<string, unknown>), wires: doc.wires }
    const read = parseDoc(JSON.parse(JSON.stringify(stored)))
    expect(read?.wires?.map((w) => w.id)).toEqual(['ok', 'frames'])
    expect(read?.objects).toHaveLength(2)
  })
})

describe('C2: stored and read back', () => {
  it('a frameless board with a wire between two texts is version 4 with no frames, read back exactly', () => {
    const doc = makeDoc({ objects: [makeText('t1', 'Pressing notes'), makeText('t2', 'Proof schedule', { left: 400 })], wires: [makeWire('w1', 't1', 't2', { arrow: true })] })
    const stored = serializeDoc(doc)
    expect(stored.version).toBe(4)
    expect((stored as { frames: unknown[] }).frames).toEqual([])
    expect(roundTrip(doc)).toEqual(doc)
  })

  it('cards inside frames, wires between frames and between cards side by side', () => {
    const doc = makeDoc({
      frames: [makeFrame('f1'), makeFrame('f2', { left: 600 })],
      objects: [makeText('t1', 'In f1', { frameId: 'f1' }), makeImage('i1', { frameId: 'f2', left: 620 }), makeText('loose', 'Loose', { top: 500 })],
      wires: [makeWire('wf', 'f1', 'f2'), makeWire('wc', 't1', 'i1', { fromEdge: 'bottom', toEdge: 'top' }), makeWire('wl', 'i1', 'loose')],
    })
    expect(roundTrip(doc)).toEqual(doc)
  })

  it('a card that is gone takes its wire when the board is written', () => {
    const doc = makeDoc({ objects: [makeText('t1', 'One')], wires: [makeWire('w1', 't1', 't2')] })
    expect(serializeDoc(doc).version).toBe(1)
  })
})

describe('C3: a wire goes with either end', () => {
  it('removes every wire touching a removed id', () => {
    const wires = [makeWire('a', 't1', 't2'), makeWire('b', 't2', 't3'), makeWire('c', 't3', 't1')]
    expect(wiresWithout(wires, new Set(['t2'])).map((w) => w.id)).toEqual(['c'])
  })
})

describe('C4: a card’s name at a wire’s end', () => {
  it.each([
    ['note card by its note’s name', makeText('n', 'Some words', { noteFile: 'Pressing notes.md' }), undefined, 'Pressing notes'],
    ['note card in a folder', makeText('n', 'Words', { noteFile: 'print/Proof schedule.md' }), undefined, 'Proof schedule'],
    ['text by its first line', makeText('t', '\n  Ink swatches \nsecond line'), undefined, 'Ink swatches'],
    ['blank text', makeText('t', '   '), undefined, 'Text'],
    ['long text shortened', makeText('t', 'x'.repeat(80)), undefined, `${'x'.repeat(47)}…`],
    ['picture by caption', makeImage('i'), 'Riso test print', 'Riso test print'],
    ['picture by description', makeImage('i', { agentDescription: 'A blue zine cover' }), undefined, 'A blue zine cover'],
    ['picture with nothing', makeImage('i'), undefined, 'Picture'],
  ] as const)('%s', (_, card, picture, name) => {
    expect(cardNameOf(card, picture)).toBe(name)
  })
})

describe('C5: the reading form', () => {
  const doc = makeDoc({
    frames: [makeFrame('f1')],
    objects: [
      makeText('t1', 'Pressing notes', { noteFile: 'Pressing notes.md', frameId: 'f1' }),
      makeText('t2', 'Proof schedule\nWeek 1', { left: 600 }),
      makeImage('i1', { left: 900 }),
      makeCaption('c1', 'i1', 'Riso test'),
    ],
    wires: [makeWire('w1', 't1', 't2'), makeWire('w2', 't2', 'i1'), makeWire('w3', 'c1', 't1')],
  })
  const files = new Map<string, string | null>([['asset-i1', 'riso print-a1b2c3.png']])
  const md = boardToMarkdown(doc, { file: 'B.board.jsonl', imageFiles: files, order: asGivenOrder })

  it('writes each wire under the card it leaves, naming the card it goes to', () => {
    expect(md).toContain('Note: notes/Pressing notes.md, "Pressing notes"\n^t1\n\nWire to “Proof schedule” (^t2)')
    expect(md).toContain('^t2\n\nWire to “riso print.png” (^i1)')
    expect(md).toContain('*Caption:*\nRiso test\n^c1\n\nWire to “Pressing notes” (^t1)')
  })

  it('a card’s part brings its wires', () => {
    const part = partOf(doc, 't2', { file: 'B.board.jsonl', imageFiles: files, order: asGivenOrder })
    expect(part.found && part.markdown).toContain('Wire to “riso print.png” (^i1)')
    const image = partOf(doc, 'i1', { file: 'B.board.jsonl', imageFiles: files, order: asGivenOrder })
    expect(image.found && image.markdown).toContain('Wire to “Pressing notes” (^t1)')
  })

  it('leaves the words of both cards unchanged', () => {
    expect(roundTrip(doc)?.objects).toEqual(doc.objects)
  })
})

describe('C6: a proposal that deletes a card', () => {
  it('takes the card’s wires and its caption’s, and leaves the rest', () => {
    const board = {
      title: 'B',
      frames: [makeFrame('f1'), makeFrame('f2', { left: 600 })],
      objects: [makeText('t1', 'One'), makeImage('i1', { left: 400 }), makeCaption('c1', 'i1', 'Cap'), makeText('t2', 'Two', { left: 800 })],
      wires: [makeWire('wf', 'f1', 'f2'), makeWire('a', 't1', 'i1'), makeWire('b', 'c1', 't2'), makeWire('c', 't1', 't2')],
    }
    const scene = new Scene(board)
    expect(scene.remove('i1')).toBeNull()
    expect(scene.wires.map((w) => w.id)).toEqual(['wf', 'c'])
  })
})
