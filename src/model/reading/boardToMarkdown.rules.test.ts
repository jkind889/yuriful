import { describe, expect, it } from 'vitest'
import { BUILTIN_APPEARANCES } from '../appearance.ts'
import { LITERAL_CASES } from '../testing/literalCases.ts'
import type { BoardDoc } from '../types.ts'
import { parseDoc, serializeDoc } from '../doc.ts'
import { boardToMarkdown } from './boardToMarkdown.ts'
import {
  anchorOf, asGivenOrder, assertLoadableDoc, bulletList, byIdAscOrder, byIdDescOrder, codeBlock,
  deepFreeze, divider, explicitOrder, generateSeededBoard, heading, makeBlocksText, makeCaption,
  makeDoc, makeFrame, makeImage, makeText, makeWire, openingHeader, orderedList, para, quote,
  reverseGivenOrder, run, standaloneAnchors, taskList, unescapeMarkdown,
} from './reading.testkit.ts'
import type { BlockOrder } from './reading.testkit.ts'

const FILE = 'Test.board.jsonl'
const TITLE = 'Test'
const NO_IMAGES = new Map<string, string | null>()

function render(doc: BoardDoc, opts: { file?: string; imageFiles?: ReadonlyMap<string, string | null>; order?: BlockOrder } = {}): string {
  return boardToMarkdown(doc, {
    file: opts.file ?? FILE,
    imageFiles: opts.imageFiles ?? NO_IMAGES,
    order: opts.order ?? asGivenOrder,
  })
}

/** Extracts the exact body of a single loose card on a frameless board, asserting header and direct anchor. */
function singleCardBody(doc: BoardDoc, id: string, imageFiles: ReadonlyMap<string, string | null> = NO_IMAGES): string {
  const md = render(doc, { imageFiles })
  const prefix = `${openingHeader(FILE, doc.title)}\n\n`
  const suffix = `\n${anchorOf(id)}\n`
  expect(md.startsWith(prefix), `expected opening header for ${id}`).toBe(true)
  expect(md.endsWith(suffix), `expected direct anchor ${anchorOf(id)} for ${id}`).toBe(true)
  return md.slice(prefix.length, md.length - suffix.length)
}

/**
 * Extracts the exact body of a single loose card that ends with a list or a quote, asserting the
 * one blank line before its anchor ("The Markdown itself": the anchor must not be read as part of
 * the last list item or of the quote).
 */
function singleListOrQuoteCardBody(doc: BoardDoc, id: string): string {
  const md = render(doc)
  const prefix = `${openingHeader(FILE, doc.title)}\n\n`
  const suffix = `\n\n${anchorOf(id)}\n`
  expect(md.startsWith(prefix), `expected opening header for ${id}`).toBe(true)
  expect(md.endsWith(suffix), `expected one blank line before anchor ${anchorOf(id)} of ${id}`).toBe(true)
  return md.slice(prefix.length, md.length - suffix.length)
}

// ---- 1. Worked board of the plan -----------------------------------------------------------

describe('worked example: a board as Markdown', () => {
  it('R8–R19: reproduces the worked board "Blonde review" record for record', () => {
    const doc = makeDoc({
      title: 'Blonde review',
      frames: [
        makeFrame('f7c1a2', { name: 'Sleeves', left: 0, top: 0, width: 640, height: 520 }),
        makeFrame('f90b3d', { name: 'Notes', left: 720, top: 0, width: 420, height: 520 }),
      ],
      objects: [
        makeImage('a41e77', { assetId: '3f2a9c1e', frameId: 'f7c1a2', left: 20, top: 20 }),
        makeCaption('c5d210', 'a41e77', 'The orange. Everything else on the sleeve is quiet.', {
          frameId: 'f7c1a2', left: 20, top: 240, spans: [{ start: 45, end: 50, bold: true }],
        }),
        makeImage('b72f09', { assetId: '8b1d44fa', frameId: 'f7c1a2', left: 320, top: 20 }),
        makeBlocksText('d0e5a8', [
          heading(1, 'Why the cover works'),
          bulletList([para('no title on the front')], [para('the hair is the only colour')]),
          para('See ', run('the notes', { link: 'f90b3d' }), '.'),
        ], { frameId: 'f7c1a2', left: 20, top: 340 }),
        makeBlocksText('e913c4', [
          orderedList(1, [para('Nikes: pitched vocal until 3:00')], [para('Ivy')]),
        ], { frameId: 'f90b3d', left: 740, top: 20 }),
        makeText('0a7b6c', '', { left: 20, top: 620 }),
      ],
      wires: [makeWire('w-sleeves-notes', 'f7c1a2', 'f90b3d')],
    })
    assertLoadableDoc(doc, 'worked board')

    const imageFiles = new Map<string, string | null>([
      ['3f2a9c1e', 'blonde-cover-3f2a9c1e.jpg'],
      ['8b1d44fa', 'blonde-review-sleeves-8b1d44fa.png'],
    ])
    const order = explicitOrder(['f7c1a2', 'f90b3d', 'a41e77', 'b72f09', 'd0e5a8', 'e913c4', '0a7b6c'])
    const actual = boardToMarkdown(doc, { file: 'Blonde review.board.jsonl', imageFiles, order })

    const expected = [
      '<!-- Written by Yuriful from "Blonde review.board.jsonl". Changes made to this file are not read. -->',
      '',
      '# Blonde review',
      '',
      '## Sleeves',
      '^f7c1a2',
      '',
      'Wire to \u201CNotes\u201D (^f90b3d)',
      '',
      '![blonde-cover.jpg](<../assets/blonde-cover-3f2a9c1e.jpg>)',
      '^a41e77',
      '',
      '*Caption:*',
      'The orange. Everything else on the sleeve is **quiet**.',
      '^c5d210',
      '',
      '![blonde-review-sleeves.png](<../assets/blonde-review-sleeves-8b1d44fa.png>)',
      '^b72f09',
      '',
      '### Why the cover works',
      '',
      '- no title on the front',
      '- the hair is the only colour',
      '',
      'See [the notes](#^f90b3d).',
      '^d0e5a8',
      '',
      '## Notes',
      '^f90b3d',
      '',
      '1. Nikes: pitched vocal until 3:00',
      '2. Ivy',
      '',
      '^e913c4',
      '',
      '## Not in a frame',
      '',
      '*(empty text)*',
      '^0a7b6c',
      '',
    ].join('\n')

    expect(actual).toBe(expected)
  })
})

// ---- 2. R8, R9, R11: opening line, title, frames, "Not in a frame", no frames, empty board --

describe('R8, R9, R11: opening line, title, frames and loose cards', () => {
  it('R8: opens with the generated-file comment naming the board file, a blank line, and the title as # <title>', () => {
    const doc = makeDoc({ title: 'Autumn sleeves', objects: [makeText('t1', 'hello')] })
    const lines = render(doc, { file: 'Autumn sleeves.board.jsonl' }).split('\n')
    expect(lines[0]).toBe('<!-- Written by Yuriful from "Autumn sleeves.board.jsonl". Changes made to this file are not read. -->')
    expect(lines[1]).toBe('')
    expect(lines[2]).toBe('# Autumn sleeves')
  })

  it('R9: writes each named frame as ## <name> followed by its anchor, in the order returned by the order function', () => {
    const doc = makeDoc({ title: TITLE, frames: [makeFrame('f1', { name: 'Alpha' }), makeFrame('f2', { name: 'Beta' })] })
    assertLoadableDoc(doc, 'named frames')
    expect(render(doc, { order: byIdDescOrder })).toBe(`${openingHeader(FILE, TITLE)}\n\n## Beta\n^f2\n\n## Alpha\n^f1\n`)
  })

  it('R9: a frame’s heading is its stored name, including the name the loader gives a frame saved without one', () => {
    const stored = makeDoc({
      title: TITLE,
      frames: [makeFrame('f-empty', { name: '' }), makeFrame('f-space', { name: '   ' }), makeFrame('f-default', { name: 'Frame' }), makeFrame('f-spaced', { name: ' Two  spaces ' })],
    })
    const doc = parseDoc(serializeDoc(stored))!
    expect(doc.frames.map((f) => f.name)).toEqual(['Frame', 'Frame', 'Frame', ' Two  spaces '])
    expect(render(doc)).toBe(
      `${openingHeader(FILE, TITLE)}\n\n## Frame\n^f-empty\n\n## Frame\n^f-space\n\n## Frame\n^f-default\n\n## ${' Two  spaces '}\n^f-spaced\n`,
    )
    expect(render(doc)).not.toContain('Untitled')
  })

  it('R8, R9, R10: escapes the title, a frame’s name and a wire’s target as words are', () => {
    const doc = makeDoc({
      title: '*Draft* [v2] <b> &amp; ~x~ \\ `y` _z_',
      frames: [makeFrame('f1', { name: '#1 *Sleeves*' }), makeFrame('f2', { name: '-> [Notes] & more_x' })],
      wires: [makeWire('w1', 'f1', 'f2')],
    })
    assertLoadableDoc(doc, 'escaped title, names and wire target')
    expect(render(doc)).toBe([
      '<!-- Written by Yuriful from "Test.board.jsonl". Changes made to this file are not read. -->',
      '',
      '# \\*Draft\\* \\[v2\\] \\<b> \\&amp; \\~x\\~ \\\\ \\`y\\` \\_z\\_',
      '',
      '## #1 \\*Sleeves\\*',
      '^f1',
      '',
      'Wire to “-> \\[Notes\\] & more\\_x” (^f2)',
      '',
      '## -> \\[Notes\\] & more\\_x',
      '^f2',
      '',
    ].join('\n'))
  })

  it('R11: writes ## Not in a frame only when the board has both frames and cards in no frame', () => {
    const withLoose = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Spread' })],
      objects: [makeText('t-in', 'inside', { frameId: 'f1' }), makeText('t-out', 'outside')],
    })
    assertLoadableDoc(withLoose, 'frames + loose')
    expect(render(withLoose)).toBe(`${openingHeader(FILE, TITLE)}\n\n## Spread\n^f1\n\ninside\n^t-in\n\n## Not in a frame\n\noutside\n^t-out\n`)

    const allFramed = makeDoc({ title: TITLE, frames: [makeFrame('f1', { name: 'Spread' })], objects: [makeText('t-in', 'inside', { frameId: 'f1' })] })
    assertLoadableDoc(allFramed, 'all framed')
    const allFramedMd = render(allFramed)
    expect(allFramedMd).toBe(`${openingHeader(FILE, TITLE)}\n\n## Spread\n^f1\n\ninside\n^t-in\n`)
    expect(allFramedMd).not.toContain('## Not in a frame')

    const onlyEmptyFrame = makeDoc({ title: TITLE, frames: [makeFrame('f1', { name: 'Empty spread' })], objects: [] })
    assertLoadableDoc(onlyEmptyFrame, 'only empty frame')
    const onlyEmptyFrameMd = render(onlyEmptyFrame)
    expect(onlyEmptyFrameMd).toBe(`${openingHeader(FILE, TITLE)}\n\n## Empty spread\n^f1\n`)
    expect(onlyEmptyFrameMd).not.toContain('## Not in a frame')
    expect(onlyEmptyFrameMd).not.toContain('*(empty board)*')
  })

  it('R11: omits ## Not in a frame on a board with no frames, putting cards directly after the title', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeText('t1', 'first note'), makeText('t2', 'second note')] })
    assertLoadableDoc(doc, 'no frames')
    const md = render(doc)
    expect(md).toBe(`${openingHeader(FILE, TITLE)}\n\nfirst note\n^t1\n\nsecond note\n^t2\n`)
    expect(md).not.toContain('## Not in a frame')
  })

  it('R11: writes *(empty board)* when the board has no frames and no cards', () => {
    const doc = makeDoc({ title: 'Blank' })
    assertLoadableDoc(doc, 'empty board')
    expect(render(doc, { file: 'Blank.board.jsonl' })).toBe(`${openingHeader('Blank.board.jsonl', 'Blank')}\n\n*(empty board)*\n`)
  })
})

// ---- 3. R10: wires -------------------------------------------------------------------------

describe('R10: frame wires', () => {
  it('R10: writes a wire under the frame it leaves from, naming the target frame and its anchor, and not on the target frame', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Intro' }), makeFrame('f2', { name: 'Gallery' })],
      objects: [makeText('t1', 'cover note', { frameId: 'f1' })],
      wires: [makeWire('w1', 'f1', 'f2', { arrow: true })],
    })
    assertLoadableDoc(doc, 'single wire')
    const md = render(doc)
    expect(md).toBe(
      `${openingHeader(FILE, TITLE)}\n\n## Intro\n^f1\n\nWire to \u201CGallery\u201D (^f2)\n\ncover note\n^t1\n\n## Gallery\n^f2\n`,
    )
    expect(md).not.toContain('^w1')
  })

  it('R10: writes one line per wire when a frame has two outgoing wires, on lines that follow each other in stored order, before its cards', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Hub' }), makeFrame('f2', { name: 'Tracklist' }), makeFrame('f3', { name: 'Credits' })],
      objects: [makeText('t1', 'summary', { frameId: 'f1' })],
      wires: [
        makeWire('w1', 'f1', 'f2', { fromEdge: 'right', toEdge: 'left' }),
        makeWire('w2', 'f1', 'f3', { fromEdge: 'bottom', toEdge: 'top' }),
      ],
    })
    assertLoadableDoc(doc, 'two wires')
    expect(render(doc)).toBe(
      `${openingHeader(FILE, TITLE)}\n\n## Hub\n^f1\n\nWire to \u201CTracklist\u201D (^f2)\nWire to \u201CCredits\u201D (^f3)\n\nsummary\n^t1\n\n## Tracklist\n^f2\n\n## Credits\n^f3\n`,
    )
  })

  it('R10: names a wire’s target by its stored name, including the name the loader gives a frame saved without one', () => {
    const doc = parseDoc(serializeDoc(makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Source' }), makeFrame('f2', { name: '' })],
      wires: [makeWire('w1', 'f1', 'f2')],
    })))!
    expect(render(doc)).toBe(`${openingHeader(FILE, TITLE)}\n\n## Source\n^f1\n\nWire to \u201CFrame\u201D (^f2)\n\n## Frame\n^f2\n`)
  })

  it('R10: uses the sanitized anchor id for the target frame in a wire line', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('from_1', { name: 'Source' }), makeFrame('to_2.x/9-a', { name: 'Target' })],
      wires: [makeWire('w1', 'from_1', 'to_2.x/9-a')],
    })
    assertLoadableDoc(doc, 'wire target anchor sanitized')
    expect(render(doc)).toContain('Wire to \u201CTarget\u201D (^to2x9-a)')
  })
})

// ---- 4. R12: anchors and spacing -----------------------------------------------------------

describe('R12: anchors and blank-line separation', () => {
  it('R12: puts the anchor directly under every frame, text, image and caption with one blank line between items', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Photos' })],
      objects: [
        makeText('t1', 'First line\nSecond line', { frameId: 'f1' }),
        makeImage('i1', { assetId: 'a1', frameId: 'f1' }),
        makeCaption('c1', 'i1', 'Under the photo', { frameId: 'f1' }),
      ],
    })
    assertLoadableDoc(doc, 'R12 spacing')
    const imageFiles = new Map<string, string | null>([['a1', 'photo-a1.png']])
    expect(render(doc, { imageFiles })).toBe(
      `${openingHeader(FILE, TITLE)}\n\n## Photos\n^f1\n\nFirst line\n\nSecond line\n^t1\n\n![photo.png](<../assets/photo-a1.png>)\n^i1\n\n*Caption:*\nUnder the photo\n^c1\n`,
    )
  })

  it('R12: keeps letters and digits of any alphabet, and hyphens, in an anchor and leaves out everything else', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('främe_名-٢.x', { name: 'Spread' })],
      objects: [makeText('κάρτα 7!', 'words', { frameId: 'främe_名-٢.x' })],
      wires: [],
    })
    assertLoadableDoc(doc, 'non-ASCII anchors')
    const md = render(doc)
    expect(standaloneAnchors(md)).toEqual(['^främe名-٢x', '^κάρτα7'])
    expect(md).toBe(`${openingHeader(FILE, TITLE)}\n\n## Spread\n^främe名-٢x\n\nwords\n^κάρτα7\n`)
  })

  it('R12: strips every character other than letters, digits and hyphens when building anchors', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('frame_01.a/b c!@#-9', { name: 'Spread' })],
      objects: [
        makeText('text:2*3[4]-x', 'words', { frameId: 'frame_01.a/b c!@#-9' }),
        makeImage('img#5$6-y', { assetId: 'a1', frameId: 'frame_01.a/b c!@#-9' }),
        makeCaption('cap~7+8-z', 'img#5$6-y', 'cap', { frameId: 'frame_01.a/b c!@#-9' }),
      ],
    })
    assertLoadableDoc(doc, 'sanitized anchors')
    const imageFiles = new Map<string, string | null>([['a1', 'pic-a1.png']])
    expect(standaloneAnchors(render(doc, { imageFiles }))).toEqual(['^frame01abc-9', '^text234-x', '^img56-y', '^cap78-z'])
  })
})

// ---- 5. R13 & "The Markdown itself": blocks, nesting, marks, spaces, code fences, links ----

describe('R13: blocks, nesting, inline marks and frame links', () => {
  it('R13: writes paragraphs as single lines separated by one blank line (compact and rich forms)', () => {
    const compact = makeDoc({ title: TITLE, objects: [makeText('t1', 'first paragraph\nsecond paragraph')] })
    assertLoadableDoc(compact, 'compact paragraphs')
    expect(singleCardBody(compact, 't1')).toBe('first paragraph\n\nsecond paragraph')

    const rich = makeDoc({ title: TITLE, objects: [makeBlocksText('t2', [para('alpha'), para('beta ', run('code', { code: true }))])] })
    assertLoadableDoc(rich, 'rich paragraphs')
    expect(singleCardBody(rich, 't2')).toBe('alpha\n\nbeta `code`')
  })

  it('R13: writes bulleted lists with "- " and no blank line between items', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeBlocksText('t1', [bulletList([para('one')], [para('two')], [para('three')])])] })
    assertLoadableDoc(doc, 'bullet list')
    expect(singleListOrQuoteCardBody(doc, 't1')).toBe('- one\n- two\n- three')
  })

  it('R13: writes numbered lists starting at 1 by default and counting up from start when set', () => {
    const fromOne = makeDoc({ title: TITLE, objects: [makeBlocksText('t1', [orderedList(undefined, [para('first')], [para('second')])])] })
    assertLoadableDoc(fromOne, 'ordered list default')
    expect(singleListOrQuoteCardBody(fromOne, 't1')).toBe('1. first\n2. second')

    const fromStart = makeDoc({ title: TITLE, objects: [makeBlocksText('t2', [orderedList(7, [para('seven')], [para('eight')], [para('nine')])])] })
    assertLoadableDoc(fromStart, 'ordered list start 7')
    expect(singleListOrQuoteCardBody(fromStart, 't2')).toBe('7. seven\n8. eight\n9. nine')
  })

  it('R13: writes unchecked and checked task lists with "- [ ] " and "- [x] "', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t1', [taskList([false, [para('scan cover')]], [true, [para('colour check')]])])],
    })
    assertLoadableDoc(doc, 'task list')
    expect(singleListOrQuoteCardBody(doc, 't1')).toBe('- [ ] scan cover\n- [x] colour check')
  })

  it('R13: writes blockquotes with "> " on each line and ">" on blank lines inside, including nested quotes', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t1', [quote(para('first thought'), para('second thought'), quote(para('inner one'), para('inner two')))])],
    })
    assertLoadableDoc(doc, 'blockquotes')
    expect(singleListOrQuoteCardBody(doc, 't1')).toBe('> first thought\n>\n> second thought\n>\n> > inner one\n> >\n> > inner two')
  })

  it('R13: fences code blocks with three backticks and no language, or one more than the longest run of backticks inside', () => {
    const cases: Array<[id: string, code: string, expected: string]> = [
      ['t1', 'line 1\nline 2', '```\nline 1\nline 2\n```'],
      ['t2', 'a `` b', '```\na `` b\n```'],
      ['t3', '```js\nhi\n```', '````\n```js\nhi\n```\n````'],
      ['t4', '````', '`````\n````\n`````'],
    ]
    for (const [id, text, expected] of cases) {
      const doc = makeDoc({ title: TITLE, objects: [makeBlocksText(id, [codeBlock(text)])] })
      assertLoadableDoc(doc, `codeBlock ${id}`)
      expect(singleCardBody(doc, id)).toBe(expected)
    }
  })

  it('R13: writes an empty code block as its two fence lines', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeBlocksText('t1', [para('before'), codeBlock('')])] })
    assertLoadableDoc(doc, 'empty code block')
    expect(singleCardBody(doc, 't1')).toBe('before\n\n```\n```')
  })

  it('R13: leaves out an empty paragraph among other blocks, at the top level, in a list item and in a quote', () => {
    const compact = makeDoc({ title: TITLE, objects: [makeText('t1', 'first\n\n\nsecond\n')] })
    assertLoadableDoc(compact, 'compact empty paragraphs')
    expect(singleCardBody(compact, 't1')).toBe('first\n\nsecond')

    const rich = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t2', [para(), para('a'), para(), divider, para(), bulletList([para('b'), para(), para('c')]), quote(para(), para('d'), para())])],
    })
    assertLoadableDoc(rich, 'rich empty paragraphs')
    expect(singleListOrQuoteCardBody(rich, 't2')).toBe('a\n\n***\n\n- b\n\n  c\n\n> d')
  })

  it('R13: writes a divider as "***"', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeBlocksText('t1', [para('above'), divider, para('below')])] })
    assertLoadableDoc(doc, 'divider')
    expect(singleCardBody(doc, 't1')).toBe('above\n\n***\n\nbelow')
  })

  it('R13: indents further blocks inside bullet, task and numbered list items by marker width (2, 2, 3 and 4 for "10. ")', () => {
    const bulletMulti = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t1', [bulletList([para('lead'), para('second paragraph'), quote(para('quoted'), para('again'))])])],
    })
    assertLoadableDoc(bulletMulti, 'bullet multi-block')
    expect(singleListOrQuoteCardBody(bulletMulti, 't1')).toBe('- lead\n\n  second paragraph\n\n  > quoted\n  >\n  > again')

    const taskMulti = makeDoc({ title: TITLE, objects: [makeBlocksText('t2', [taskList([true, [para('task lead'), codeBlock('x = 1')]])])] })
    assertLoadableDoc(taskMulti, 'task multi-block')
    expect(singleListOrQuoteCardBody(taskMulti, 't2')).toBe('- [x] task lead\n\n  ```\n  x = 1\n  ```')

    const orderedOne = makeDoc({ title: TITLE, objects: [makeBlocksText('t3', [orderedList(1, [para('one'), para('detail one')])])] })
    assertLoadableDoc(orderedOne, 'ordered 1 multi-block')
    expect(singleListOrQuoteCardBody(orderedOne, 't3')).toBe('1. one\n\n   detail one')

    const orderedTen = makeDoc({ title: TITLE, objects: [makeBlocksText('t4', [orderedList(10, [para('ten'), para('detail ten')])])] })
    assertLoadableDoc(orderedTen, 'ordered 10 multi-block')
    expect(singleListOrQuoteCardBody(orderedTen, 't4')).toBe('10. ten\n\n    detail ten')
  })

  it('R13: writes lists nested inside list items directly under the line above, indented by the outer marker width', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t1', [bulletList([para('outer'), orderedList(1, [para('middle'), taskList([false, [para('leaf')]])])])])],
    })
    assertLoadableDoc(doc, 'nested lists')
    expect(singleListOrQuoteCardBody(doc, 't1')).toBe('- outer\n  1. middle\n     - [ ] leaf')
  })

  it('R13: writes lists, headings, code blocks and dividers inside a blockquote', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t1', [quote(heading(2, 'Quoted title'), bulletList([para('a')], [para('b')]), codeBlock('hi\n\nthere'), divider)])],
    })
    assertLoadableDoc(doc, 'blocks in quote')
    expect(singleListOrQuoteCardBody(doc, 't1')).toBe('> #### Quoted title\n>\n> - a\n> - b\n>\n> ```\n> hi\n>\n> there\n> ```\n>\n> ***')
  })

  it('R13: writes each inline mark alone (bold, italic, strikethrough, code) and fences inline code with enough backticks', () => {
    const compact = makeDoc({
      title: TITLE,
      objects: [makeText('t1', 'bold italic strike', { spans: [{ start: 0, end: 4, bold: true }, { start: 5, end: 11, italic: true }, { start: 12, end: 18, strike: true }] })],
    })
    assertLoadableDoc(compact, 'compact single marks')
    expect(singleCardBody(compact, 't1')).toBe('**bold** *italic* ~~strike~~')

    const rich = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t2', [para(
        run('b', { bold: true }), ' ', run('i', { italic: true }), ' ', run('s', { strike: true }), ' ',
        run('c', { code: true }), ' ', run('a`b', { code: true }), ' ', run('a``b', { code: true }),
      )])],
    })
    assertLoadableDoc(rich, 'rich single marks')
    expect(singleCardBody(rich, 't2')).toBe('**b** *i* ~~s~~ `c` ``a`b`` ```a``b```')
  })

  it('R13 (implementer’s choice, the plan is silent): inline code that starts or ends with a backtick has a space inside each fence', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeBlocksText('t1', [para(run('`x', { code: true }), ' and ', run('y``', { code: true }), ' and ', run('`', { code: true }))])] })
    assertLoadableDoc(doc, 'code padding')
    expect(singleCardBody(doc, 't1')).toBe('`` `x `` and ``` y`` ``` and `` ` ``')
  })

  it('R13: nests combined marks from outside in as link, bold, italic, strikethrough, code', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Target' })],
      objects: [makeBlocksText('t1', [para(
        run('bi', { bold: true, italic: true }), ' ',
        run('bc', { bold: true, code: true }), ' ',
        run('is', { italic: true, strike: true }), ' ',
        run('bis', { bold: true, italic: true, strike: true }), ' ',
        run('lb', { link: 'f1', bold: true }), ' ',
        run('all', { link: 'f1', bold: true, italic: true, strike: true, code: true }),
      )])],
    })
    assertLoadableDoc(doc, 'combined marks')
    expect(render(doc)).toContain('***bi*** **`bc`** *~~is~~* ***~~bis~~*** [**lb**](#^f1) [***~~`all`~~***](#^f1)')
  })

  it('R13: writes spaces at the start or end of a marked run outside the marks', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t1', [
        para(
          'a', run(' bold ', { bold: true }),
          'b', run(' italic', { italic: true }),
          'c', run('strike ', { strike: true }),
          'd', run('  both  ', { bold: true, italic: true }),
          // A marked run that is only spaces is written as the spaces ("Settled while the tests of 4a-1 were written").
          'e', run('   ', { bold: true }), 'f',
        ),
        divider,
      ])],
    })
    assertLoadableDoc(doc, 'spaces on marked runs')
    expect(singleCardBody(doc, 't1')).toBe('a **bold** b *italic*c~~strike~~ d  ***both***  e   f\n\n***')
  })

  it('R13: writes frame links from both compact spans and rich runs as [words](#^<frame anchor>)', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('frame_1.a-2', { name: 'Notes' })],
      objects: [
        makeText('t-compact', 'See Notes here', { frameId: 'frame_1.a-2', spans: [{ start: 4, end: 9, link: 'frame_1.a-2' }] }),
        makeBlocksText('t-rich', [bulletList([para('Jump to ', run('Notes', { link: 'frame_1.a-2' }))])], { frameId: 'frame_1.a-2' }),
      ],
    })
    assertLoadableDoc(doc, 'frame links')
    const md = render(doc)
    expect(md).toContain('See [Notes](#^frame1a-2) here')
    expect(md).toContain('- Jump to [Notes](#^frame1a-2)')
  })
})

// ---- 6. R14: headings shifted two levels deeper --------------------------------------------

describe('R14: headings inside a card shift two levels deeper', () => {
  it('R14: writes level 1, 2 and 3 headings as ###, #### and ##### in both compact and rich texts', () => {
    const compact = makeDoc({ title: TITLE, objects: [makeText('t1', 'First\nSecond\nThird', { headings: [1, 2, 3] })] })
    assertLoadableDoc(compact, 'compact headings')
    expect(singleCardBody(compact, 't1')).toBe('### First\n\n#### Second\n\n##### Third')

    const rich = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t2', [heading(1, 'One ', run('code', { code: true })), heading(2, 'Two'), heading(3, 'Three')])],
    })
    assertLoadableDoc(rich, 'rich headings')
    expect(singleCardBody(rich, 't2')).toBe('### One `code`\n\n#### Two\n\n##### Three')
  })

  it('R14: never emits # or ## for card headings, including inside quotes and list items', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeBlocksText('t1', [quote(heading(1, 'In quote')), bulletList([heading(1, 'In list')])])] })
    assertLoadableDoc(doc, 'nested headings')
    const body = singleListOrQuoteCardBody(doc, 't1')
    expect(body).toBe('> ### In quote\n\n- ### In list')
    expect(body).not.toMatch(/(^|\n)(> |- )?#{1,2} /)
  })
})

// ---- 7. R15: words preserved, unsupported styling dropped, escaping and code ---------------

describe('R15: words preserved, unsupported styling dropped, escaping and code', () => {
  it('R15: drops underline, inline font, box font, colour, alignment and paper while keeping words and supported marks', () => {
    const compact = makeDoc({
      title: TITLE,
      objects: [makeText('t1', 'plain under fonted both', {
        font: 'serif', align: 'center', color: '#2f5d8a', surface: 'card',
        spans: [
          { start: 6, end: 11, underline: true },
          { start: 12, end: 18, font: 'mono' },
          { start: 19, end: 23, bold: true, underline: true, font: 'hand' },
        ],
      })],
    })
    assertLoadableDoc(compact, 'dropped styling compact')
    expect(singleCardBody(compact, 't1')).toBe('plain under fonted **both**')

    // Runs next to each other whose marks are the same once underline and font are left out are written as one run.
    const merged = makeDoc({
      title: TITLE,
      objects: [makeBlocksText('t2', [para(run('foo', { bold: true }), run('bar', { bold: true, underline: true, font: 'mono' })), divider])],
    })
    assertLoadableDoc(merged, 'merged after dropping underline/font')
    expect(singleCardBody(merged, 't2')).toBe('**foobar**\n\n***')
  })

  it('R15: escapes every row of LITERAL_CASES so removing backslashes before punctuation restores the exact words', () => {
    let sawEscapedRow = false
    for (const literal of LITERAL_CASES) {
      const doc = makeDoc({ title: TITLE, objects: [makeText('t1', literal.text)] })
      assertLoadableDoc(doc, `literal case: ${literal.text}`)
      const body = singleCardBody(doc, 't1')
      const restored = body.split('\n\n').map(unescapeMarkdown).join('\n')
      expect(restored, `LITERAL_CASE ${JSON.stringify(literal.text)} (${literal.why})`).toBe(literal.text)
      if (body.includes('\\')) sawEscapedRow = true
    }
    expect(sawEscapedRow, 'at least one LITERAL_CASE must be escaped with a backslash').toBe(true)
    expect(singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', '2 * 3 * 4')] }), 't1')).toBe('2 \\* 3 \\* 4')
    expect(singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', '_underscore_ and __double__')] }), 't1')).toBe('\\_underscore\\_ and \\_\\_double\\_\\_')
    expect(singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', '<b>raw</b> <em>html</em>')] }), 't1')).toBe('\\<b>raw\\</b> \\<em>html\\</em>')
    expect(singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', '~~strike~~')] }), 't1')).toBe('\\~\\~strike\\~\\~')
  })

  it('R15: escapes each of the eight always-escaped characters alone, inside a word and at the start of a line', () => {
    for (const ch of ['\\', '`', '*', '_', '[', ']', '<', '~'] as const) {
      for (const [sample, expected] of [[ch, `\\${ch}`], [`a${ch}b`, `a\\${ch}b`], [`${ch}word`, `\\${ch}word`]] as const) {
        const body = singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', sample)] }), 't1')
        expect(body, `always-escaped ${JSON.stringify(sample)}`).toBe(expected)
        expect(unescapeMarkdown(body), `round-trip ${JSON.stringify(sample)}`).toBe(sample)
      }
    }
  })

  it('R15: across 100 seeded random paragraphs with Markdown punctuation, unescaping restores the exact words', () => {
    const alphabet = ['a', '1', ' ', '\\', '`', '*', '_', '[', ']', '<', '~', '&', ';', '#', '>', '+', '-', '=', '.', ')', '(', '!', '?', 'amp;']
    for (let seed = 1; seed <= 100; seed++) {
      let s = (seed * 2654435761) >>> 0
      const next = () => {
        s = (s + 0x6d2b79f5) >>> 0
        let t = Math.imul(s ^ (s >>> 15), 1 | s)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
      let raw = ''
      for (let i = 0, len = 4 + Math.floor(next() * 24); i < len; i++) raw += alphabet[Math.floor(next() * alphabet.length)]!
      if (raw.trim() === '') raw = `w${raw}`
      const body = singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', raw)] }), 't1')
      expect(unescapeMarkdown(body), `R15 random seed=${seed} raw=${JSON.stringify(raw)}`).toBe(raw)
    }
  })

  it('R15: escapes & only when it would start a character reference, leaving plain & unescaped', () => {
    const cases: Array<[raw: string, expected: string]> = [
      ['&amp;', '\\&amp;'], ['&#38;', '\\&#38;'], ['&#x26;', '\\&#x26;'], ['a&amp;b', 'a\\&amp;b'],
      ['A & B', 'A & B'], ['rock&roll', 'rock&roll'], ['&', '&'],
    ]
    for (const [raw, expected] of cases) {
      const body = singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', raw)] }), 't1')
      expect(body, `ampersand case ${JSON.stringify(raw)}`).toBe(expected)
      expect(unescapeMarkdown(body), `round-trip ${JSON.stringify(raw)}`).toBe(raw)
    }
  })

  it('R15: escapes #, >, +, -, =, ^ and leading-digit . or ) at the start of a line only, and escapes nothing else', () => {
    for (const ch of ['#', '>', '+', '-', '=', '^'] as const) {
      const alone = singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', ch)] }), 't1')
      expect(alone, `alone ${JSON.stringify(ch)}`).toBe(`\\${ch}`)
      expect(unescapeMarkdown(alone)).toBe(ch)

      const atStart = singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', `${ch}word`)] }), 't1')
      expect(atStart, `start ${JSON.stringify(`${ch}word`)}`).toBe(`\\${ch}word`)
      expect(unescapeMarkdown(atStart)).toBe(`${ch}word`)

      expect(singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', `a${ch}b`)] }), 't1')).toBe(`a${ch}b`)
      expect(singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', `a ${ch} b`)] }), 't1')).toBe(`a ${ch} b`)
    }

    const digitCases: Array<[raw: string, expected: string]> = [
      ['1. item', '1\\. item'], ['42) item', '42\\) item'], ['0. zero', '0\\. zero'],
      ['1.no space', '1\\.no space'], ['v1.2', 'v1.2'], ['see 1. here', 'see 1. here'], ['see 42) here', 'see 42) here'],
    ]
    for (const [raw, expected] of digitCases) {
      const body = singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', raw)] }), 't1')
      expect(body, `digit marker ${JSON.stringify(raw)}`).toBe(expected)
      expect(unescapeMarkdown(body)).toBe(raw)
    }

    const untouched = 'Hello! (a) : ; , \' " ? $ % ^ @ { } | /.'
    expect(singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', untouched)] }), 't1')).toBe(untouched)

    const indented: Array<[raw: string, expected: string]> = [
      ['   # three', '   \\# three'], ['  ^abc', '  \\^abc'], [' 7) seven', ' 7\\) seven'], ['    # four', '    # four'],
    ]
    for (const [raw, expected] of indented) {
      expect(singleCardBody(makeDoc({ title: TITLE, objects: [makeText('t1', raw)] }), 't1'), `indented ${JSON.stringify(raw)}`).toBe(expected)
    }
  })

  it('R12, R15: a card whose words look like an anchor is escaped, so it is never read as one', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [
        makeText('t1', '^abc\nsee ^def'),
        makeBlocksText('t2', [bulletList([para('^ghi')]), quote(para('^jkl'))]),
        makeCaption('c1', 'i1', '^mno'),
        makeImage('i1', { assetId: 'a1' }),
      ],
    })
    assertLoadableDoc(doc, 'anchor look-alikes')
    const md = render(doc, { imageFiles: new Map([['a1', 'pic-a1.png']]) })
    expect(md).toBe([
      openingHeader(FILE, TITLE),
      '',
      '\\^abc',
      '',
      'see ^def',
      '^t1',
      '',
      '- \\^ghi',
      '',
      '> \\^jkl',
      '',
      '^t2',
      '',
      '![pic.png](<../assets/pic-a1.png>)',
      '^i1',
      '',
      '*Caption:*',
      '\\^mno',
      '^c1',
      '',
    ].join('\n'))
    expect(standaloneAnchors(md)).toEqual(['^t1', '^t2', '^i1', '^c1'])
  })

  it('R15: never escapes characters inside inline code or code blocks', () => {
    const specialInline = '\\*_[]<>&amp;~ #>-+= 1. 2)'
    const specialBlock = '# heading?\n> quote?\n- bullet?\n1. list?\n\\*_[]<>&amp;~'
    const doc = makeDoc({ title: TITLE, objects: [makeBlocksText('t1', [para(run(specialInline, { code: true })), codeBlock(specialBlock)])] })
    assertLoadableDoc(doc, 'unescaped code')
    expect(singleCardBody(doc, 't1')).toBe(`\`${specialInline}\`\n\n\`\`\`\n${specialBlock}\n\`\`\``)
  })
})

// ---- 8. R16, R17: empty text, images, special filenames, captions, missing files -----------

describe('R16, R17: empty texts, images, captions and missing files', () => {
  it('R16: writes an empty text as *(empty text)* followed by its anchor, and keeps non-empty divider cards', () => {
    const empty = makeDoc({ title: TITLE, objects: [makeText('t-empty', '')] })
    assertLoadableDoc(empty, 'empty text')
    expect(singleCardBody(empty, 't-empty')).toBe('*(empty text)*')

    // A text that holds only spaces is an empty text ("Settled while the tests of 4a-1 were written").
    const whitespace = makeDoc({ title: TITLE, objects: [makeText('t-ws', '   \n  ')] })
    assertLoadableDoc(whitespace, 'whitespace text')
    expect(singleCardBody(whitespace, 't-ws')).toBe('*(empty text)*')

    const onlyDivider = makeDoc({ title: TITLE, objects: [makeBlocksText('t-hr', [divider])] })
    assertLoadableDoc(onlyDivider, 'divider-only text')
    expect(singleCardBody(onlyDivider, 't-hr')).toBe('***')
  })

  it('R17: writes an image with its name and angle-bracketed ../assets/<file> path, followed by its anchor', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeImage('i1', { assetId: '3f2a9c1e' })] })
    assertLoadableDoc(doc, 'basic image')
    const imageFiles = new Map<string, string | null>([['3f2a9c1e', 'blonde-cover-3f2a9c1e.jpg']])
    expect(singleCardBody(doc, 'i1', imageFiles)).toBe('![blonde-cover.jpg](<../assets/blonde-cover-3f2a9c1e.jpg>)')
  })

  it('R17: preserves spaces and brackets in the image path while escaping the image name as words', () => {
    const fileName = 'Spring [final] *1*-a1b2c3d4.png'
    const doc = makeDoc({ title: TITLE, objects: [makeImage('i1', { assetId: 'a1b2c3d4' })] })
    assertLoadableDoc(doc, 'image with spaces and brackets')
    const imageFiles = new Map<string, string | null>([['a1b2c3d4', fileName]])
    expect(singleCardBody(doc, 'i1', imageFiles)).toBe(`![Spring \\[final\\] \\*1\\*.png](<../assets/${fileName}>)`)
  })

  it('R17: writes a caption directly after its image with *Caption:* and its own anchor, and never repeats it as a separate card', () => {
    const seenOrderIds: string[][] = []
    const recordingOrder: BlockOrder = (ids) => {
      seenOrderIds.push([...ids])
      return [...ids]
    }
    const doc = makeDoc({
      title: TITLE,
      objects: [
        makeCaption('c1', 'i1', 'Warm grain', { spans: [{ start: 0, end: 4, italic: true }] }),
        makeImage('i1', { assetId: 'a1' }),
        makeText('t1', 'After'),
      ],
    })
    assertLoadableDoc(doc, 'image with caption')
    const imageFiles = new Map<string, string | null>([['a1', 'sleeve-a1.png']])
    const md = render(doc, { imageFiles, order: recordingOrder })
    expect(md).toBe(
      `${openingHeader(FILE, TITLE)}\n\n![sleeve.png](<../assets/sleeve-a1.png>)\n^i1\n\n*Caption:*\n*Warm* grain\n^c1\n\nAfter\n^t1\n`,
    )
    expect(standaloneAnchors(md)).toEqual(['^i1', '^c1', '^t1'])
    expect(seenOrderIds.find((ids) => ids.includes('i1'))).toEqual(['i1', 't1'])
  })

  it('R17: writes an image whose file the folder does not hold as *(image: file missing)*, keeping its anchor and caption', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [
        makeImage('i-miss', { assetId: 'missing-asset-99' }), makeCaption('c-miss', 'i-miss', 'Still captioned'),
        makeImage('i-absent', { assetId: 'not-in-the-map' }),
      ],
    })
    assertLoadableDoc(doc, 'missing image file')
    const imageFiles = new Map<string, string | null>([['missing-asset-99', null]])
    expect(render(doc, { imageFiles })).toBe(
      `${openingHeader(FILE, TITLE)}\n\n*(image: file missing)*\n^i-miss\n\n*Caption:*\nStill captioned\n^c-miss\n\n*(image: file missing)*\n^i-absent\n`,
    )
  })

  it('R16, R17: an empty caption and a caption that ends in a list are written as texts are', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [
        makeImage('i1', { assetId: 'a1' }), makeCaption('c1', 'i1', ''),
        makeImage('i2', { assetId: 'a2' }), makeCaption('c2', 'i2', 'Shot on\nfilm', { blocks: [para('Shot on'), bulletList([para('film')])] }),
      ],
    })
    assertLoadableDoc(doc, 'empty and list captions')
    const imageFiles = new Map<string, string | null>([['a1', 'one-a1.png'], ['a2', 'two-a2.png']])
    expect(render(doc, { imageFiles })).toBe([
      openingHeader(FILE, TITLE),
      '',
      '![one.png](<../assets/one-a1.png>)',
      '^i1',
      '',
      '*Caption:*',
      '*(empty text)*',
      '^c1',
      '',
      '![two.png](<../assets/two-a2.png>)',
      '^i2',
      '',
      '*Caption:*',
      'Shot on',
      '',
      '- film',
      '',
      '^c2',
      '',
    ].join('\n'))
  })
})

// ---- 9. R18, R19: excluded properties, determinism, LF line endings, non-mutation ----------

describe('R18, R19: excluded properties, determinism and line endings', () => {
  it('R18: gives identical Markdown for two boards differing only in rotation, size, crop, lock, viewport, appearance or stacking order', () => {
    const imageFiles = new Map<string, string | null>([['a1', 'cover-a1.jpg'], ['a2', 'back-a2.png']])
    const boardA = makeDoc({
      title: 'Same content',
      frames: [makeFrame('f1', { name: 'Front', left: 0, top: 0 }), makeFrame('f2', { name: 'Back', left: 500, top: 0 })],
      objects: [
        makeImage('i1', { assetId: 'a1', frameId: 'f1', left: 10, top: 10 }),
        makeCaption('c1', 'i1', 'Front caption', { frameId: 'f1', left: 10, top: 200 }),
        makeText('t1', 'Some words', { frameId: 'f1', left: 200, top: 10 }),
        makeImage('i2', { assetId: 'a2', left: 10, top: 400 }),
      ],
      wires: [makeWire('w1', 'f1', 'f2')],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    })
    const boardB = makeDoc({
      title: 'Same content',
      frames: [
        makeFrame('f2', { name: 'Back', left: 500, top: 0, width: 900, height: 750, locked: true }),
        makeFrame('f1', { name: 'Front', left: 0, top: 0, width: 120, height: 90, locked: true }),
      ],
      objects: [
        makeImage('i2', { assetId: 'a2', left: 10, top: 400, angle: -33.5, scaleX: 2.5, scaleY: 2.5, crop: { x: 10, y: 20, width: 80, height: 60 }, locked: true }),
        makeText('t1', 'Some words', {
          frameId: 'f1', left: 200, top: 10, angle: 45, fontSize: 42, width: 600, height: 300, minHeight: 100,
          font: 'display', align: 'right', color: '#8c3b2b', surface: 'card', locked: true,
        }),
        makeCaption('c1', 'i1', 'Front caption', {
          frameId: 'f1', left: 10, top: 200, captionSide: 'top', captionPosition: 0.75, captionBackground: '#f4e6d8', locked: true,
        }),
        makeImage('i1', { assetId: 'a1', frameId: 'f1', left: 10, top: 10, angle: 17, scaleX: 0.4, scaleY: 0.4, crop: { x: 0, y: 0, width: 50, height: 50 }, locked: true }),
      ],
      wires: [makeWire('w1', 'f1', 'f2', { fromEdge: 'bottom', toEdge: 'top', arrow: true })],
      viewport: { zoom: 2.5, panX: -400, panY: 180 },
      appearance: { style: { ...BUILTIN_APPEARANCES[1]!.style } },
    })
    assertLoadableDoc(boardA, 'R18 boardA')
    assertLoadableDoc(boardB, 'R18 boardB')

    const mdA = render(boardA, { imageFiles, order: byIdAscOrder })
    const mdB = render(boardB, { imageFiles, order: byIdAscOrder })
    expect(mdA).toContain('# Same content')
    expect(mdA).toContain('^f1')
    expect(mdA).toContain('^i1')
    expect(mdA).toContain('^c1')
    expect(mdA).toBe(mdB)
  })

  it('R19: returns the same bytes on repeated calls, uses only LF with one trailing LF, and does not mutate the board', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'One' })],
      objects: [makeText('t1', 'line one\r\nline two', { frameId: 'f1' }), makeImage('i1', { assetId: 'a1' })],
    })
    const snapshot = structuredClone(doc)
    deepFreeze(doc)
    const imageFiles = new Map<string, string | null>([['a1', 'pic-a1.png']])

    const first = render(doc, { imageFiles, order: byIdAscOrder })
    const second = render(doc, { imageFiles, order: byIdAscOrder })
    expect(first).toContain('line one')
    expect(first).toContain('line two')
    expect(first).toBe(second)
    expect(first.endsWith('\n')).toBe(true)
    expect(first.endsWith('\n\n')).toBe(false)
    expect(first.includes('\r')).toBe(false)
    expect(doc).toEqual(snapshot)
  })
})

// ---- 10. R7: stored ownership overrides visual overlap -------------------------------------

describe('R7: stored frameId and captionOf override spatial position', () => {
  it('R7: writes a card under the frame its frameId names even when its box sits inside another frame or far outside', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Owner', left: 0, top: 0, width: 300, height: 300 }), makeFrame('f2', { name: 'Visual', left: 500, top: 0, width: 300, height: 300 })],
      objects: [
        makeText('t-in-f2-box', 'belongs to Owner', { frameId: 'f1', left: 550, top: 80, width: 120 }),
        makeText('t-far', 'also Owner', { frameId: 'f1', left: 5000, top: 5000, width: 120 }),
      ],
    })
    assertLoadableDoc(doc, 'R7 frameId beats overlap')
    expect(render(doc)).toBe(
      `${openingHeader(FILE, TITLE)}\n\n## Owner\n^f1\n\nbelongs to Owner\n^t-in-f2-box\n\nalso Owner\n^t-far\n\n## Visual\n^f2\n`,
    )
  })

  it('R7: writes a card with no frameId under Not in a frame even when its box lies completely inside a frame', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Box', left: 0, top: 0, width: 600, height: 600 })],
      objects: [makeText('t-loose', 'sitting inside Box but unowned', { left: 50, top: 50, width: 120 })],
    })
    assertLoadableDoc(doc, 'R7 loose inside frame')
    expect(render(doc)).toBe(
      `${openingHeader(FILE, TITLE)}\n\n## Box\n^f1\n\n## Not in a frame\n\nsitting inside Box but unowned\n^t-loose\n`,
    )
  })

  it('R7: keeps a caption attached to its image even when the caption box sits inside another frame', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f1', { name: 'Left', left: 0, top: 0, width: 300, height: 300 }), makeFrame('f2', { name: 'Right', left: 500, top: 0, width: 300, height: 300 })],
      objects: [
        makeImage('i1', { assetId: 'a1', frameId: 'f1', left: 20, top: 20 }),
        makeCaption('c1', 'i1', 'attached caption', { frameId: 'f1', left: 600, top: 100 }),
      ],
    })
    assertLoadableDoc(doc, 'R7 caption follows image')
    const imageFiles = new Map<string, string | null>([['a1', 'shot-a1.png']])
    expect(render(doc, { imageFiles })).toBe(
      `${openingHeader(FILE, TITLE)}\n\n## Left\n^f1\n\n![shot.png](<../assets/shot-a1.png>)\n^i1\n\n*Caption:*\nattached caption\n^c1\n\n## Right\n^f2\n`,
    )
  })
})

// ---- 11. Every item once across 200 seeded random boards -----------------------------------

describe('seeded property check: 200 random boards', () => {
  it('R12, R19: across 200 seeded boards, every frame and object id appears as a standalone anchor once, output is deterministic and LF-only', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { doc, file, imageFiles } = generateSeededBoard(seed)
      const ctx = `seed=${seed}`
      const first = boardToMarkdown(doc, { file, imageFiles, order: byIdAscOrder })
      const second = boardToMarkdown(doc, { file, imageFiles, order: byIdAscOrder })

      expect(first, `${ctx}: deterministic`).toBe(second)
      expect(first.startsWith(openingHeader(file, doc.title)), `${ctx}: opening header`).toBe(true)
      expect(first.endsWith('\n'), `${ctx}: ends with LF`).toBe(true)
      expect(first.endsWith('\n\n'), `${ctx}: single trailing LF`).toBe(false)
      expect(first.includes('\r'), `${ctx}: no CR`).toBe(false)

      const expectedAnchors = [...doc.frames.map((f) => anchorOf(f.id)), ...doc.objects.map((o) => anchorOf(o.id))].sort()
      expect(standaloneAnchors(first).sort(), `${ctx}: every frame and card anchored once`).toEqual(expectedAnchors)

      const frameById = new Map(doc.frames.map((f) => [f.id, f]))
      for (const wire of doc.wires ?? []) {
        const target = frameById.get(wire.toFrameId)!
        expect(first, `${ctx}: wire ${wire.id} to ${target.id}`).toContain(`Wire to \u201C${target.name}\u201D (${anchorOf(target.id)})`)
      }
    }
  })
})

// ---- 12. The order function is used and nothing else; invalid outputs throw ----------------

describe('order function: respected strictly and validated', () => {
  it('orders frames, each frame’s blocks and loose blocks strictly according to the supplied order function', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('f-a', { name: 'Alpha', left: 0, top: 0 }), makeFrame('f-b', { name: 'Beta', left: 500, top: 0 })],
      objects: [
        makeText('t-a1', 'alpha one', { frameId: 'f-a', left: 10, top: 10 }),
        makeImage('i-a2', { assetId: 'a1', frameId: 'f-a', left: 200, top: 10 }),
        makeCaption('c-a2', 'i-a2', 'alpha cap', { frameId: 'f-a', left: 200, top: 140 }),
        makeText('t-b1', 'beta one', { frameId: 'f-b', left: 510, top: 10 }),
        makeText('t-b2', 'beta two', { frameId: 'f-b', left: 510, top: 100 }),
        makeText('t-l1', 'loose one', { left: 10, top: 500 }),
        makeText('t-l2', 'loose two', { left: 200, top: 500 }),
      ],
    })
    assertLoadableDoc(doc, 'order respected')
    const imageFiles = new Map<string, string | null>([['a1', 'pic-a1.png']])

    const recordedCalls: string[][] = []
    const trackingAsc: BlockOrder = (ids) => {
      recordedCalls.push([...ids])
      return byIdAscOrder(ids)
    }

    const mdAsc = render(doc, { imageFiles, order: trackingAsc })
    const mdDesc = render(doc, { imageFiles, order: byIdDescOrder })

    // Once for the frames, once for each frame's blocks, once for the blocks in no frame; the caption is never handed in.
    const callIdSets = recordedCalls.map((ids) => [...ids].sort())
    expect(callIdSets).toHaveLength(4)
    expect(callIdSets).toContainEqual(['f-a', 'f-b'])
    expect(callIdSets).toContainEqual(['i-a2', 't-a1'])
    expect(callIdSets).toContainEqual(['t-b1', 't-b2'])
    expect(callIdSets).toContainEqual(['t-l1', 't-l2'])

    expect(standaloneAnchors(mdAsc)).toEqual(['^f-a', '^i-a2', '^c-a2', '^t-a1', '^f-b', '^t-b1', '^t-b2', '^t-l1', '^t-l2'])
    expect(standaloneAnchors(mdDesc)).toEqual(['^f-b', '^t-b2', '^t-b1', '^f-a', '^t-a1', '^i-a2', '^c-a2', '^t-l2', '^t-l1'])
    expect(render(doc, { imageFiles, order: reverseGivenOrder })).not.toBe(mdAsc)
  })

  it('throws an error naming the missing id when the order function omits an id', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('frame-keep', { name: 'Keep' }), makeFrame('frame-drop', { name: 'Drop' })],
      objects: [
        makeText('card-keep', 'keep', { frameId: 'frame-keep' }),
        makeText('card-drop', 'drop', { frameId: 'frame-keep' }),
        makeText('loose-keep', 'keep loose'),
        makeText('loose-drop', 'drop loose'),
      ],
    })
    assertLoadableDoc(doc, 'omitted id validation')

    const omit = (targetId: string): BlockOrder => (ids) => ids.filter((id) => id !== targetId)
    expect(() => render(doc, { order: omit('frame-drop') })).toThrow(/frame-drop/)
    expect(() => render(doc, { order: omit('card-drop') })).toThrow(/card-drop/)
    expect(() => render(doc, { order: omit('loose-drop') })).toThrow(/loose-drop/)
  })

  it('throws an error naming the repeated id when the order function returns an id twice', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('frame-dup', { name: 'Dup' }), makeFrame('frame-other', { name: 'Other' })],
      objects: [
        makeText('card-dup', 'dup', { frameId: 'frame-dup' }),
        makeText('card-other', 'other', { frameId: 'frame-dup' }),
        makeText('loose-dup', 'dup loose'),
        makeText('loose-other', 'other loose'),
      ],
    })
    assertLoadableDoc(doc, 'duplicate id validation')

    const duplicate = (targetId: string): BlockOrder => (ids) => (ids.includes(targetId) ? [...ids, targetId] : [...ids])
    expect(() => render(doc, { order: duplicate('frame-dup') })).toThrow(/frame-dup/)
    expect(() => render(doc, { order: duplicate('card-dup') })).toThrow(/card-dup/)
    expect(() => render(doc, { order: duplicate('loose-dup') })).toThrow(/loose-dup/)
  })

  it('throws an error naming the id when the order function returns one it was not given, including a caption or a card of another group', () => {
    const doc = makeDoc({
      title: TITLE,
      frames: [makeFrame('frame-a', { name: 'A' })],
      objects: [
        makeText('card-a', 'in A', { frameId: 'frame-a' }),
        makeImage('img-a', { assetId: 'a1', frameId: 'frame-a' }),
        makeCaption('cap-a', 'img-a', 'caption', { frameId: 'frame-a' }),
        makeText('loose-a', 'loose'),
      ],
    })
    assertLoadableDoc(doc, 'foreign id validation')

    const adding = (when: string, extra: string): BlockOrder => (ids) => (ids.includes(when) ? [...ids, extra] : [...ids])
    expect(() => render(doc, { order: adding('frame-a', 'stranger-1') })).toThrow(/stranger-1/)
    expect(() => render(doc, { order: adding('card-a', 'cap-a') })).toThrow(/cap-a/)
    expect(() => render(doc, { order: adding('loose-a', 'card-a') })).toThrow(/card-a/)
  })
})
