/** T56: the agent and Proposals panel share the same descriptions of each change. */
import { describe, expect, it } from 'vitest'
import type { ObjectRecord } from '../types.ts'
import { changeRefs, itemWords } from './index.ts'
import type { PositionSaw, Proposal, ProposalItem } from './index.ts'

const textSaw: PositionSaw = { kind: 'text', left: 10, top: 20, angle: 0, width: 200, fontSize: 18 }
const frameSaw: PositionSaw = { kind: 'frame', left: 40, top: 60, width: 420, height: 320 }
const imageSaw: PositionSaw = { kind: 'image', left: 70, top: 90, angle: 0, scaleX: 1, scaleY: 1 }
const deleteObj: ObjectRecord = {
  type: 'text',
  id: 'tx-del',
  code: 'D7',
  text: 'Old draft',
  left: 70,
  top: 440,
  angle: 0,
  width: 220,
  fontSize: 18,
}

const CASES: ReadonlyArray<{ name: string; item: ProposalItem; expected: string }> = [
  // add-text: plain text with every place variant and name fallback
  {
    name: 'add-text plain wherever it fits',
    item: { n: 1, kind: 'add-text', words: 'Hello world' },
    expected: 'adds text wherever it fits',
  },
  {
    name: 'add-text plain in frame',
    item: { n: 2, kind: 'add-text', words: 'Hello', place: { in: 'f-sleeves' }, labels: { 'f-sleeves': '“Sleeves” (F3)' } },
    expected: 'adds text in “Sleeves” (F3)',
  },
  {
    name: 'add-text plain in frame after item',
    item: {
      n: 3,
      kind: 'add-text',
      words: 'Hello',
      place: { in: 'f-sleeves', after: 'im-cover' },
      labels: { 'f-sleeves': '“Sleeves” (F3)', 'im-cover': '“First pressing sleeve” (K4)' },
    },
    expected: 'adds text in “Sleeves” (F3), after “First pressing sleeve” (K4)',
  },
  {
    name: 'add-text plain below item',
    item: { n: 4, kind: 'add-text', words: 'Hello', place: { below: 'tx-loose' }, labels: { 'tx-loose': '“Gatefold stock” (X9)' } },
    expected: 'adds text below “Gatefold stock” (X9)',
  },
  {
    name: 'add-text plain beside #name',
    item: { n: 5, kind: 'add-text', words: 'Hello', place: { beside: '#card1' } },
    expected: 'adds text beside #card1',
  },
  {
    name: 'add-text plain below raw id without label',
    item: { n: 6, kind: 'add-text', words: 'Hello', place: { below: 'tx-no_label!9' } },
    expected: 'adds text below ^tx-nolabel9',
  },

  {
    name: 'paper on new text',
    item: { n: 1, kind: 'add-text', words: 'Hello', surface: 'card' },
    expected: 'adds text wherever it fits, on paper',
  },
  {
    name: 'paper on existing text',
    item: { n: 2, kind: 'style', item: 't', target: 'text', style: { surface: 'card' }, saw: { surface: 'bare' } },
    expected: 'styles ^t with paper',
  },

  // add-text: existing note, with and without place
  {
    name: 'add-text note wherever it fits',
    item: { n: 7, kind: 'add-text', note: 'Liner notes.md' },
    expected: 'adds the note “notes/Liner notes.md” wherever it fits',
  },
  {
    name: 'add-text note in frame',
    item: {
      n: 8,
      kind: 'add-text',
      note: 'album/Track list.md',
      place: { in: 'f-notes' },
      labels: { 'f-notes': '“Notes” (F4)' },
    },
    expected: 'adds the note “notes/album/Track list.md” in “Notes” (F4)',
  },

  // add-image: with and without caption, with and without place
  {
    name: 'add-image without caption wherever it fits',
    item: { n: 9, kind: 'add-image', asset: 'img1', sourceWidth: 400, sourceHeight: 300 },
    expected: 'adds an image wherever it fits',
  },
  {
    name: 'add-image without caption below item',
    item: {
      n: 10,
      kind: 'add-image',
      asset: 'img2',
      sourceWidth: 400,
      sourceHeight: 300,
      place: { below: 'tx-notes' },
      labels: { 'tx-notes': '“Pressing notes” (GQ)' },
    },
    expected: 'adds an image below “Pressing notes” (GQ)',
  },
  {
    name: 'add-image with caption wherever it fits',
    item: { n: 11, kind: 'add-image', asset: 'img3', sourceWidth: 400, sourceHeight: 300, caption: 'Front proof' },
    expected: 'adds an image with a caption wherever it fits',
  },
  {
    name: 'add-image with caption in #name after #name',
    item: {
      n: 12,
      kind: 'add-image',
      asset: 'img4',
      sourceWidth: 400,
      sourceHeight: 300,
      caption: 'Back proof',
      place: { in: '#spread', after: '#first' },
    },
    expected: 'adds an image with a caption in #spread, after #first',
  },

  // add-frame: plain, placed, and titles needing escapeWords
  {
    name: 'add-frame plain wherever it fits',
    item: { n: 13, kind: 'add-frame', title: 'Tour' },
    expected: 'adds the frame “Tour” wherever it fits',
  },
  {
    name: 'add-frame beside frame',
    item: { n: 14, kind: 'add-frame', title: 'Side B', place: { beside: 'f-notes' }, labels: { 'f-notes': '“Notes” (F4)' } },
    expected: 'adds the frame “Side B” beside “Notes” (F4)',
  },
  {
    name: 'add-frame title needing escapeWords (markdown chars, named entity, newline)',
    item: { n: 15, kind: 'add-frame', title: 'A*b_c[d]<e>~f`g\\h &amp; &plain\nline2' },
    expected: 'adds the frame “A\\*b\\_c\\[d\\]\\<e>\\~f\\`g\\\\h \\&amp; &plain line2” wherever it fits',
  },
  {
    name: 'add-frame title needing escapeWords (numeric entities and CRLF) with place',
    item: {
      n: 16,
      kind: 'add-frame',
      title: 'Rock&#38;Roll &#x26; Roll\r\nSide A',
      place: { below: 'f-sleeves' },
      labels: { 'f-sleeves': '“Sleeves” (F3)' },
    },
    expected: 'adds the frame “Rock\\&#38;Roll \\&#x26; Roll Side A” below “Sleeves” (F3)',
  },

  // add-wire: without and with arrow, labels / #name / fallback anchors
  {
    name: 'add-wire without arrow',
    item: { n: 17, kind: 'add-wire', from: 'f-sleeves', to: 'f-notes', labels: { 'f-sleeves': '“Sleeves” (F3)', 'f-notes': '“Notes” (F4)' } },
    expected: 'joins “Sleeves” (F3) to “Notes” (F4) with a wire',
  },
  {
    name: 'add-wire with arrow to #name',
    item: { n: 18, kind: 'add-wire', from: 'f-notes', to: '#tour', arrow: true, labels: { 'f-notes': '“Notes” (F4)' } },
    expected: 'joins “Notes” (F4) to #tour with a wire that ends in an arrow',
  },
  {
    name: 'add-wire with arrow and fallback anchors',
    item: { n: 19, kind: 'add-wire', from: 'f-1', to: 'f-2', arrow: true },
    expected: 'joins ^f-1 to ^f-2 with a wire that ends in an arrow',
  },

  // move: single and multiple items across place variants
  {
    name: 'move one item in frame',
    item: {
      n: 20,
      kind: 'move',
      items: ['tx-loose'],
      place: { in: 'f-notes' },
      saw: { 'tx-loose': textSaw },
      labels: { 'tx-loose': '“Gatefold stock” (X9)', 'f-notes': '“Notes” (F4)' },
    },
    expected: 'moves “Gatefold stock” (X9) in “Notes” (F4)',
  },
  {
    name: 'move one item in frame after another',
    item: {
      n: 21,
      kind: 'move',
      items: ['tx-loose'],
      place: { in: 'f-sleeves', after: 'im-cover' },
      saw: { 'tx-loose': textSaw },
      labels: { 'tx-loose': '“Gatefold stock” (X9)', 'f-sleeves': '“Sleeves” (F3)', 'im-cover': '“First pressing sleeve” (K4)' },
    },
    expected: 'moves “Gatefold stock” (X9) in “Sleeves” (F3), after “First pressing sleeve” (K4)',
  },
  {
    name: 'move several items below target',
    item: {
      n: 22,
      kind: 'move',
      items: ['tx-loose', 'im-cover', 'f-sleeves'],
      place: { below: 'tx-notes' },
      saw: { 'tx-loose': textSaw, 'im-cover': imageSaw, 'f-sleeves': frameSaw },
      labels: {
        'tx-loose': '“Gatefold stock” (X9)',
        'im-cover': '“First pressing sleeve” (K4)',
        'f-sleeves': '“Sleeves” (F3)',
        'tx-notes': '“Pressing notes” (GQ)',
      },
    },
    expected: 'moves “Gatefold stock” (X9), “First pressing sleeve” (K4), “Sleeves” (F3) below “Pressing notes” (GQ)',
  },
  {
    name: 'move several items beside target without labels',
    item: {
      n: 23,
      kind: 'move',
      items: ['item-a', 'item-b'],
      place: { beside: 'item-c' },
      saw: { 'item-a': textSaw, 'item-b': textSaw },
    },
    expected: 'moves ^item-a, ^item-b beside ^item-c',
  },

  // resize: by times and by width
  {
    name: 'resize by times',
    item: { n: 24, kind: 'resize', item: 'im-cover', times: 1.5, saw: imageSaw, labels: { 'im-cover': '“First pressing sleeve” (K4)' } },
    expected: 'resizes “First pressing sleeve” (K4) to 1.5 times its size',
  },
  {
    name: 'resize by width',
    item: { n: 25, kind: 'resize', item: 'tx-notes', width: 320, saw: textSaw, labels: { 'tx-notes': '“Pressing notes” (GQ)' } },
    expected: 'resizes “Pressing notes” (GQ) to 320 wide',
  },
  {
    name: 'resize without label',
    item: { n: 26, kind: 'resize', item: 'tx-1', width: 280, saw: textSaw },
    expected: 'resizes ^tx-1 to 280 wide',
  },

  // words
  {
    name: 'words with label',
    item: { n: 27, kind: 'words', item: 'tx-notes', words: 'New notes', saw: 'Pressing notes', labels: { 'tx-notes': '“Pressing notes” (GQ)' } },
    expected: 'changes the words of “Pressing notes” (GQ)',
  },
  {
    name: 'words without label',
    item: { n: 28, kind: 'words', item: 'tx-notes', words: 'New notes', saw: 'Pressing notes' },
    expected: 'changes the words of ^tx-notes',
  },

  // delete
  {
    name: 'delete with label',
    item: { n: 29, kind: 'delete', item: 'tx-del', saw: deleteObj, labels: { 'tx-del': '“Old draft” (D7)' } },
    expected: 'deletes “Old draft” (D7)',
  },
  {
    name: 'delete without label',
    item: { n: 30, kind: 'delete', item: 'tx-del', saw: deleteObj },
    expected: 'deletes ^tx-del',
  },

  // caption
  {
    name: 'caption with label',
    item: {
      n: 31,
      kind: 'caption',
      image: 'im-cover',
      words: 'Revised sleeve',
      saw: 'First pressing sleeve',
      labels: { 'im-cover': '“First pressing sleeve” (K4)' },
    },
    expected: 'changes the caption of “First pressing sleeve” (K4)',
  },
  {
    name: 'caption without label',
    item: { n: 32, kind: 'caption', image: 'im-cover', words: 'Revised sleeve', saw: null },
    expected: 'changes the caption of ^im-cover',
  },
]

describe('T56: itemWords exported from src/model/proposals/index.ts matches server/agentProposals.ts', () => {
  it('exports itemWords as a function', () => {
    expect(itemWords, 'itemWords must be exported from src/model/proposals/index.ts').toBeTypeOf('function')
  })

  for (const c of CASES) {
    it(c.name, () => {
      expect(itemWords, 'itemWords must be exported from src/model/proposals/index.ts').toBeTypeOf('function')
      expect(itemWords(c.item)).toBe(c.expected)
    })
  }
})

/**
 * T67: in the panel's sentence, a reference to something the same proposal adds is written `change N`, N being
 * the row that adds it. `itemWords` takes how to write such a reference (`changeRefs(proposal)` is the panel's);
 * without it the sentence is the one an agent reads, `#name` byte for byte, as recorded above.
 */
describe('T67: the panel writes a reference to what the same proposal adds as change N', () => {
  const items: ProposalItem[] = [
    { n: 1, kind: 'add-frame', title: 'Batch A', name: 'batch-a' },
    { n: 2, kind: 'add-text', words: 'First', name: 'first', place: { in: '#batch-a' } },
    { n: 3, kind: 'add-image', asset: 'img-a', sourceWidth: 400, sourceHeight: 300, name: 'cover' },
    { n: 4, kind: 'add-frame', title: 'Side', name: 'side', place: { beside: '#batch-a' } },
  ]
  const proposal = { id: 'p-67', items } as unknown as Proposal
  const cases: ReadonlyArray<{ name: string; item: ProposalItem; agent: string; panel: string }> = [
    { name: 'place in', item: items[1]!, agent: 'adds text in #batch-a', panel: 'adds text in change 1' },
    {
      name: 'place in … after',
      item: { n: 5, kind: 'add-image', asset: 'img-b', sourceWidth: 400, sourceHeight: 300, caption: 'Proof', place: { in: '#batch-a', after: '#first' } },
      agent: 'adds an image with a caption in #batch-a, after #first',
      panel: 'adds an image with a caption in change 1, after change 2',
    },
    { name: 'place below', item: { n: 6, kind: 'add-text', words: 'Under', place: { below: '#cover' } }, agent: 'adds text below #cover', panel: 'adds text below change 3' },
    { name: 'place beside', item: items[3]!, agent: 'adds the frame “Side” beside #batch-a', panel: 'adds the frame “Side” beside change 1' },
    { name: 'a wire’s two ends', item: { n: 7, kind: 'add-wire', from: '#batch-a', to: '#side', arrow: true }, agent: 'joins #batch-a to #side with a wire that ends in an arrow', panel: 'joins change 1 to change 4 with a wire that ends in an arrow' },
    {
      name: 'a wire from a frame on the board to one the proposal adds',
      item: { n: 8, kind: 'add-wire', from: 'f-sleeves', to: '#batch-a', labels: { 'f-sleeves': '“Sleeves” (F3)' } },
      agent: 'joins “Sleeves” (F3) to #batch-a with a wire',
      panel: 'joins “Sleeves” (F3) to change 1 with a wire',
    },
    {
      name: 'a move’s place in … after',
      item: { n: 9, kind: 'move', items: ['tx-loose'], place: { in: '#batch-a', after: '#first' }, saw: { 'tx-loose': textSaw }, labels: { 'tx-loose': '“Gatefold stock” (X9)' } },
      agent: 'moves “Gatefold stock” (X9) in #batch-a, after #first',
      panel: 'moves “Gatefold stock” (X9) in change 1, after change 2',
    },
    {
      name: 'a move’s place below',
      item: { n: 10, kind: 'move', items: ['tx-loose'], place: { below: '#cover' }, saw: { 'tx-loose': textSaw }, labels: { 'tx-loose': '“Gatefold stock” (X9)' } },
      agent: 'moves “Gatefold stock” (X9) below #cover',
      panel: 'moves “Gatefold stock” (X9) below change 3',
    },
  ]

  for (const c of cases) {
    it(`T67: ${c.name}: change N in the panel, #name for the agent`, () => {
      expect(itemWords(c.item, changeRefs(proposal))).toBe(c.panel)
      expect(itemWords(c.item)).toBe(c.agent)
    })
  }

  it('T67: the recorded sentences are the same with the panel’s way when they name nothing the proposal adds', () => {
    for (const c of CASES.filter((x) => !JSON.stringify(x.item).includes('"#'))) expect(itemWords(c.item, changeRefs(proposal)), c.name).toBe(c.expected)
  })
})
