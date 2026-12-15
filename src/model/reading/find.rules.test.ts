import { describe, expect, it } from 'vitest'
import { findIn, hitsToMarkdown, parseQuery } from './find.ts'
import {
  asGivenOrder, assertLoadableDoc, bulletList, byIdAscOrder, byIdDescOrder, codeBlock,
  deepFreeze, divider, heading, makeBlocksText, makeCaption, makeDoc, makeFrame, makeImage,
  makeText, orderedList, para, quote, run, taskList,
} from './reading.testkit.ts'
import { escapedFrameViaBoardToMarkdown, escapedTitleViaBoardToMarkdown } from './reading4b.testkit.ts'

const NO_IMAGES = new Map<string, string | null>()
const ALWAYS_AS_GIVEN = () => asGivenOrder

// ---- 1. R24: parseQuery --------------------------------------------------------------------

describe('R24: parseQuery', () => {
  it('R24: splits plain words on spaces and lower-cases them (including non-English letters)', () => {
    expect(parseQuery('sleeve')).toEqual(['sleeve'])
    expect(parseQuery('Warm Grain SLEEVE')).toEqual(['warm', 'grain', 'sleeve'])
    expect(parseQuery('Café ОБЛОЖКИ')).toEqual(['café', 'обложки'])
  })

  it('R24: keeps straight and curly double-quoted stretches as single terms with internal spaces preserved', () => {
    expect(parseQuery('"warm grain"')).toEqual(['warm grain'])
    expect(parseQuery('sleeve "warm grain" orange')).toEqual(['sleeve', 'warm grain', 'orange'])
    expect(parseQuery('\u201Cwarm grain\u201D \u201Cquiet orange\u201D')).toEqual(['warm grain', 'quiet orange'])
    expect(parseQuery('Note \u201CCafé Sleeve\u201D "TWO  SPACES"')).toEqual(['note', 'café sleeve', 'two  spaces'])
  })

  it('R24: runs an unclosed straight or curly quote to the end of the query', () => {
    expect(parseQuery('sleeve "warm grain')).toEqual(['sleeve', 'warm grain'])
    expect(parseQuery('"unclosed phrase here')).toEqual(['unclosed phrase here'])
    expect(parseQuery('notes \u201Copen curly phrase')).toEqual(['notes', 'open curly phrase'])
  })

  it('R24: collapses extra spaces and returns an empty list for empty, whitespace-only or empty-quoted queries', () => {
    expect(parseQuery('')).toEqual([])
    expect(parseQuery('     ')).toEqual([])
    expect(parseQuery('   warm    grain   ')).toEqual(['warm', 'grain'])
    // Settled: a pair of quotes with nothing between them is no term.
    expect(parseQuery('""')).toEqual([])
    expect(parseQuery('\u201C\u201D')).toEqual([])
    expect(parseQuery('  ""  sleeve  ')).toEqual(['sleeve'])
  })
})

// ---- 2. R24: findIn matching grid across all five item kinds -------------------------------

describe('R24: findIn matching grid', () => {
  const kindCases = [
    {
      kind: 'board' as const,
      label: 'board title',
      build: (phrase: string) => ({
        doc: makeDoc({ title: phrase }),
        imageFiles: NO_IMAGES,
      }),
    },
    {
      kind: 'frame' as const,
      label: 'frame name',
      build: (phrase: string) => ({
        doc: makeDoc({ title: 'Other', frames: [makeFrame('f1', { name: phrase })] }),
        imageFiles: NO_IMAGES,
      }),
    },
    {
      kind: 'text' as const,
      label: 'text card',
      build: (phrase: string) => ({
        doc: makeDoc({ title: 'Other', objects: [makeText('t1', phrase)] }),
        imageFiles: NO_IMAGES,
      }),
    },
    {
      kind: 'caption' as const,
      label: 'image caption',
      build: (phrase: string) => ({
        doc: makeDoc({
          title: 'Other',
          objects: [makeImage('i1', { assetId: 'a1' }), makeCaption('c1', 'i1', phrase)],
        }),
        imageFiles: new Map<string, string | null>([['a1', 'unrelated-a1.png']]),
      }),
    },
    {
      kind: 'image' as const,
      label: 'image name',
      build: (phrase: string) => ({
        doc: makeDoc({ title: 'Other', objects: [makeImage('i1', { assetId: 'a1' })] }),
        imageFiles: new Map<string, string | null>([['a1', `${phrase}-a1.png`]]),
      }),
    },
  ]

  it('R24: matches every kind (title, frame, text, caption, image) on one word, two words in either order, different case, part of a word and a quoted phrase', () => {
    const sample = 'Autumn sleeves matte grain'
    const queries: Array<[label: string, q: string, shouldMatch: boolean]> = [
      ['one word', 'sleeves', true],
      ['two words in order', 'autumn grain', true],
      ['two words reversed', 'grain autumn', true],
      ['different case', 'AUTUMN GrAiN', true],
      ['part of a word', 'sleeve mat', true],
      ['quoted phrase present', '"sleeves matte"', true],
      ['quoted phrase different case', '"SLEEVES MATTE"', true],
      ['quoted phrase wrong order', '"matte sleeves"', false],
      ['missing second word', 'sleeves vinyl', false],
    ]

    for (const item of kindCases) {
      const { doc, imageFiles } = item.build(sample)
      assertLoadableDoc(doc, `grid ${item.label}`)
      const boards = [{ file: 'Grid.board.jsonl', id: 'board-Grid', changed: 1_000, doc, imageFiles }]

      for (const [qLabel, q, shouldMatch] of queries) {
        const res = findIn(boards, q, { orderOf: ALWAYS_AS_GIVEN })
        if (shouldMatch) {
          expect(res.hits, `${item.label} vs ${qLabel} (${q})`).toHaveLength(1)
          expect(res.hits[0]!.kind, `${item.label} kind`).toBe(item.kind)
        } else {
          expect(res.hits, `${item.label} should not match ${qLabel} (${q})`).toEqual([])
        }
      }
    }
  })

  it('R24: finds two words on two lines of one card, rejects a quoted phrase split across two lines, and rejects words split across two cards', () => {
    const doc = makeDoc({
      title: 'Split checks',
      frames: [makeFrame('f1', { name: 'Alpha' })],
      objects: [
        makeText('t-multi', 'warm\ngrain', { frameId: 'f1' }),
        makeImage('i1', { assetId: 'a1', frameId: 'f1' }),
        makeCaption('c-multi', 'i1', 'quiet\norange', { frameId: 'f1' }),
        makeText('t-left', 'cobalt', { frameId: 'f1' }),
        makeText('t-right', 'ochre', { frameId: 'f1' }),
      ],
    })
    assertLoadableDoc(doc, 'split checks')
    const imageFiles = new Map<string, string | null>([['a1', 'sunset-a1.jpg']])
    const boards = [{ file: 'Split.board.jsonl', id: 'board-Split', changed: 1_000, doc, imageFiles }]

    // Two words on two lines of one card -> found (for both text and caption).
    expect(findIn(boards, 'warm grain', { orderOf: ALWAYS_AS_GIVEN }).hits.map((h) => h.id)).toEqual(['t-multi'])
    expect(findIn(boards, 'grain warm', { orderOf: ALWAYS_AS_GIVEN }).hits.map((h) => h.id)).toEqual(['t-multi'])
    expect(findIn(boards, 'quiet orange', { orderOf: ALWAYS_AS_GIVEN }).hits.map((h) => h.id)).toEqual(['c-multi'])

    // A quoted phrase split across two lines of one card -> NOT found.
    expect(findIn(boards, '"warm grain"', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, '"quiet orange"', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])

    // Two words split across two different cards (or image name + caption, or frame + card) -> NOT found.
    expect(findIn(boards, 'cobalt ochre', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, 'sunset orange', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, 'alpha warm', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
  })

  it('R24: finds words inside every kind of block (heading, list three deep, task, quote, code line, inline code) with no Markdown in line', () => {
    const doc = makeDoc({
      title: 'Blocks',
      frames: [makeFrame('f-target', { name: 'Target' })],
      objects: [
        makeBlocksText('t-blocks', [
          heading(1, 'Heading beacon'),
          bulletList([
            para('Level one'),
            orderedList(1, [
              para('Level two'),
              bulletList([para('Level three lantern')]),
            ]),
          ]),
          taskList(
            [false, [para('Unchecked compass')]],
            [true, [para('Checked sextant')]],
          ),
          quote(para('Quoted lighthouse')),
          codeBlock('const first = 1\nconst harbour = 2\nconst third = 3'),
          para('Inline ', run('anchor_token', { code: true }), ' and ', run('visible link', { link: 'f-target' })),
          divider,
        ]),
      ],
    })
    assertLoadableDoc(doc, 'all block kinds')
    const boards = [{ file: 'Blocks.board.jsonl', id: 'board-Blocks', changed: 1_000, doc, imageFiles: NO_IMAGES }]

    const expectedLines: Array<[query: string, expectedLine: string]> = [
      ['beacon', 'Heading beacon'],
      ['lantern', 'Level three lantern'],
      ['compass', 'Unchecked compass'],
      ['sextant', 'Checked sextant'],
      ['lighthouse', 'Quoted lighthouse'],
      ['harbour', 'const harbour = 2'],
      ['anchor_token', 'Inline anchor_token and visible link'],
      ['visible link', 'Inline anchor_token and visible link'],
    ]
    for (const [q, expectedLine] of expectedLines) {
      const res = findIn(boards, q, { orderOf: ALWAYS_AS_GIVEN })
      expect(res.hits, `block query ${q}`).toHaveLength(1)
      expect(res.hits[0]!.id).toBe('t-blocks')
      expect(res.hits[0]!.line).toBe(expectedLine)
    }

    // A phrase split across two lines of a code block is not found, while two unquoted words are.
    expect(findIn(boards, '"first = 1 const harbour"', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, 'first harbour', { orderOf: ALWAYS_AS_GIVEN }).hits.map((h) => h.id)).toEqual(['t-blocks'])

    // Markdown syntax for dividers or link targets is not in a card's words.
    expect(findIn(boards, '***', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, 'f-target', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
  })

  it('R24: finds literal Markdown characters as typed (*bold* finds *bold*) and formatted words by the word alone', () => {
    const doc = makeDoc({
      title: 'Literal vs formatted',
      objects: [
        makeText('t-literal', 'typed *bold* and [brackets] literally'),
        makeText('t-formatted', 'a strong and slanted word', {
          spans: [
            { start: 2, end: 8, bold: true },
            { start: 13, end: 20, italic: true },
          ],
        }),
      ],
    })
    assertLoadableDoc(doc, 'literal vs formatted')
    const boards = [{ file: 'Marks.board.jsonl', id: 'board-Marks', changed: 1_000, doc, imageFiles: NO_IMAGES }]

    const litHit = findIn(boards, '*bold*', { orderOf: ALWAYS_AS_GIVEN }).hits
    expect(litHit).toHaveLength(1)
    expect(litHit[0]!.id).toBe('t-literal')
    expect(litHit[0]!.line).toBe('typed *bold* and [brackets] literally')

    expect(findIn(boards, '[brackets]', { orderOf: ALWAYS_AS_GIVEN }).hits.map((h) => h.id)).toEqual(['t-literal'])

    // A bold or italic word is found by the word alone, not by its Markdown markers.
    const boldHit = findIn(boards, 'strong', { orderOf: ALWAYS_AS_GIVEN }).hits
    expect(boldHit).toHaveLength(1)
    expect(boldHit[0]!.id).toBe('t-formatted')
    expect(boldHit[0]!.line).toBe('a strong and slanted word')
    expect(findIn(boards, '**strong**', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, '*slanted*', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
  })
})

// ---- 3. R24: hit fields, missing images, ordering, snippet length, limit & more ------------

describe('R24: findIn hit shape, missing images, ordering, line cutting and limits', () => {
  it('R24: populates file, title, frame, id, kind and line accurately in a frame, outside a frame and for captions', () => {
    const doc = makeDoc({
      title: 'Quartz study',
      frames: [
        makeFrame('fr_1.a', { name: 'Quartz frame' }),
        makeFrame('fr_other', { name: 'Other frame' }),
      ],
      objects: [
        makeText('tx_in.1', 'quartz inside', { frameId: 'fr_1.a' }),
        makeImage('im_in.1', { assetId: 'a1', frameId: 'fr_1.a' }),
        // Caption's own frameId intentionally points elsewhere; in the reading form it sits under its image's frame.
        makeCaption('cp_in.1', 'im_in.1', 'quartz caption framed', { frameId: 'fr_other' }),
        makeText('tx_out.1', 'quartz loose'),
        makeImage('im_out.1', { assetId: 'a2' }),
        makeCaption('cp_out.1', 'im_out.1', 'quartz caption loose', { frameId: 'fr_1.a' }),
      ],
    })
    assertLoadableDoc(doc, 'hit fields')
    const imageFiles = new Map<string, string | null>([
      ['a1', 'quartz-framed-a1.jpg'],
      ['a2', 'quartz-loose-a2.png'],
    ])
    const boards = [{ file: 'Quartz.board.jsonl', id: 'board-Quartz', changed: 1_000, doc, imageFiles }]

    const { hits, more } = findIn(boards, 'quartz', { orderOf: ALWAYS_AS_GIVEN })
    expect(more).toBe(false)
    expect(hits).toHaveLength(8)

    // Settled: find is handed each board's own id, and a title's hit carries it.
    expect(hits[0]).toEqual({
      file: 'Quartz.board.jsonl',
      title: 'Quartz study',
      frame: null,
      id: 'board-Quartz',
      kind: 'board',
      line: 'Quartz study',
    })

    expect(hits.slice(1)).toEqual([
      { file: 'Quartz.board.jsonl', title: 'Quartz study', frame: 'Quartz frame', id: 'fr_1.a', kind: 'frame', line: 'Quartz frame' },
      { file: 'Quartz.board.jsonl', title: 'Quartz study', frame: 'Quartz frame', id: 'tx_in.1', kind: 'text', line: 'quartz inside' },
      { file: 'Quartz.board.jsonl', title: 'Quartz study', frame: 'Quartz frame', id: 'im_in.1', kind: 'image', line: 'quartz-framed.jpg' },
      { file: 'Quartz.board.jsonl', title: 'Quartz study', frame: 'Quartz frame', id: 'cp_in.1', kind: 'caption', line: 'quartz caption framed' },
      { file: 'Quartz.board.jsonl', title: 'Quartz study', frame: null, id: 'tx_out.1', kind: 'text', line: 'quartz loose' },
      { file: 'Quartz.board.jsonl', title: 'Quartz study', frame: null, id: 'im_out.1', kind: 'image', line: 'quartz-loose.png' },
      { file: 'Quartz.board.jsonl', title: 'Quartz study', frame: null, id: 'cp_out.1', kind: 'caption', line: 'quartz caption loose' },
    ])
  })

  it('R24: never finds an image whose file is missing, while still finding its caption', () => {
    const doc = makeDoc({
      title: 'Empty shelf',
      frames: [makeFrame('f1', { name: 'Shelf' })],
      objects: [
        makeImage('i-null', { assetId: 'missing-asset', frameId: 'f1' }),
        makeCaption('c-null', 'i-null', 'caption for an absent photo', { frameId: 'f1' }),
        makeImage('i-absent', { assetId: 'not-in-map', frameId: 'f1' }),
      ],
    })
    assertLoadableDoc(doc, 'missing images in find')
    const imageFiles = new Map<string, string | null>([['missing-asset', null]])
    const boards = [{ file: 'Missing.board.jsonl', id: 'board-Missing', changed: 1_000, doc, imageFiles }]

    expect(findIn(boards, 'missing-asset', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, 'not-in-map', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, 'image', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(findIn(boards, 'file missing', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])

    const capHits = findIn(boards, 'caption', { orderOf: ALWAYS_AS_GIVEN }).hits
    expect(capHits).toEqual([
      { file: 'Missing.board.jsonl', title: 'Empty shelf', frame: 'Shelf', id: 'c-null', kind: 'caption', line: 'caption for an absent photo' },
    ])
  })

  it('R24: orders hits across boards most recently changed first (ties by file name), and inside a board with title first then reading order', () => {
    const tTie = Date.UTC(2026, 11, 6, 12, 0, 0)
    const tNew = Date.UTC(2026, 11, 6, 14, 0, 0)
    const tOld = Date.UTC(2026, 11, 6, 10, 0, 0)

    const docNew = deepFreeze(makeDoc({
      title: 'Amber title',
      frames: [makeFrame('f-a', { name: 'Amber A' }), makeFrame('f-b', { name: 'Amber B' })],
      objects: [
        makeText('t-a1', 'amber a1', { frameId: 'f-a' }),
        makeText('t-a2', 'amber a2', { frameId: 'f-a' }),
        makeText('t-b1', 'amber b1', { frameId: 'f-b' }),
        makeText('t-l1', 'amber loose 1'),
        makeText('t-l2', 'amber loose 2'),
      ],
    }))
    const docAlpha = makeDoc({ title: 'Other', objects: [makeText('t-alpha', 'amber alpha')] })
    const docBeta = makeDoc({ title: 'Other', objects: [makeText('t-beta', 'amber beta')] })
    const docOld = makeDoc({ title: 'Other', objects: [makeText('t-old', 'amber old')] })

    const boards = [
      { file: 'Old.board.jsonl', id: 'board-Old', changed: tOld, doc: docOld, imageFiles: NO_IMAGES },
      { file: 'Beta.board.jsonl', id: 'board-Beta', changed: tTie, doc: docBeta, imageFiles: NO_IMAGES },
      { file: 'New.board.jsonl', id: 'board-New', changed: tNew, doc: docNew, imageFiles: NO_IMAGES },
      { file: 'Alpha.board.jsonl', id: 'board-Alpha', changed: tTie, doc: docAlpha, imageFiles: NO_IMAGES },
    ]

    const ascHits = findIn(boards, 'amber', { orderOf: () => byIdAscOrder }).hits
    expect(ascHits.map((h) => `${h.file}:${h.kind}:${h.kind === 'board' ? 'board' : h.id}`)).toEqual([
      'New.board.jsonl:board:board',
      'New.board.jsonl:frame:f-a',
      'New.board.jsonl:text:t-a1',
      'New.board.jsonl:text:t-a2',
      'New.board.jsonl:frame:f-b',
      'New.board.jsonl:text:t-b1',
      'New.board.jsonl:text:t-l1',
      'New.board.jsonl:text:t-l2',
      'Alpha.board.jsonl:text:t-alpha',
      'Beta.board.jsonl:text:t-beta',
      'Old.board.jsonl:text:t-old',
    ])

    const descHits = findIn(boards, 'amber', { orderOf: () => byIdDescOrder }).hits
    expect(descHits.map((h) => `${h.file}:${h.kind}:${h.kind === 'board' ? 'board' : h.id}`)).toEqual([
      'New.board.jsonl:board:board',
      'New.board.jsonl:frame:f-b',
      'New.board.jsonl:text:t-b1',
      'New.board.jsonl:frame:f-a',
      'New.board.jsonl:text:t-a2',
      'New.board.jsonl:text:t-a1',
      'New.board.jsonl:text:t-l2',
      'New.board.jsonl:text:t-l1',
      'Alpha.board.jsonl:text:t-alpha',
      'Beta.board.jsonl:text:t-beta',
      'Old.board.jsonl:text:t-old',
    ])
  })

  it('R24: returns line whole at 160 chars or fewer, and cuts longer lines to at most 162 chars holding the term with … only at each cut end', () => {
    const exact160 = `${'a'.repeat(75)}NEEDLE${'b'.repeat(79)}`
    expect(exact160).toHaveLength(160)

    const exact161 = `${'a'.repeat(75)}NEEDLE${'b'.repeat(80)}`
    expect(exact161).toHaveLength(161)

    const nearStart = `Lead NEEDLE ${'x'.repeat(320)}`
    const inMiddle = `${'l'.repeat(200)} NEEDLE ${'r'.repeat(200)}`
    const nearEnd = `${'y'.repeat(320)} NEEDLE tail`

    const doc = makeDoc({
      title: 'Lengths',
      objects: [
        makeText('t-160', exact160),
        makeText('t-161', exact161),
        makeText('t-start', nearStart),
        makeText('t-mid', inMiddle),
        makeText('t-end', nearEnd),
      ],
    })
    assertLoadableDoc(doc, 'snippet lengths')
    const boards = [{ file: 'Lengths.board.jsonl', id: 'board-Lengths', changed: 1_000, doc, imageFiles: NO_IMAGES }]

    const hits = new Map(findIn(boards, 'needle', { orderOf: ALWAYS_AS_GIVEN }).hits.map((h) => [h.id, h.line]))

    // 160 chars: whole, no ellipsis.
    expect(hits.get('t-160')).toBe(exact160)
    expect(hits.get('t-160')!.includes('\u2026')).toBe(false)

    // 161 chars: cut, at most 162 chars, holds the term, has ellipsis at cut end(s).
    const line161 = hits.get('t-161')!
    expect(line161.length).toBeLessThanOrEqual(162)
    expect(line161).toContain('NEEDLE')
    expect(line161.startsWith('\u2026') || line161.endsWith('\u2026')).toBe(true)

    // Term near start: cut at end only.
    const lineStart = hits.get('t-start')!
    expect(lineStart.length).toBeLessThanOrEqual(162)
    expect(lineStart).toContain('NEEDLE')
    expect(lineStart.startsWith('\u2026')).toBe(false)
    expect(lineStart.endsWith('\u2026')).toBe(true)

    // Term in middle: cut at both ends.
    const lineMid = hits.get('t-mid')!
    expect(lineMid.length).toBeLessThanOrEqual(162)
    expect(lineMid).toContain('NEEDLE')
    expect(lineMid.startsWith('\u2026')).toBe(true)
    expect(lineMid.endsWith('\u2026')).toBe(true)

    // Term near end: cut at start only.
    const lineEnd = hits.get('t-end')!
    expect(lineEnd.length).toBeLessThanOrEqual(162)
    expect(lineEnd).toContain('NEEDLE')
    expect(lineEnd.startsWith('\u2026')).toBe(true)
    expect(lineEnd.endsWith('\u2026')).toBe(false)
  })

  it('R24: picks the first line of the card that holds any of the terms', () => {
    const doc = makeDoc({
      title: 'Line choice',
      objects: [
        makeText('t1', 'nothing here\nholds second word\nholds first word'),
      ],
    })
    assertLoadableDoc(doc, 'first matching line')
    const boards = [{ file: 'Lines.board.jsonl', id: 'board-Lines', changed: 1_000, doc, imageFiles: NO_IMAGES }]

    // Query puts "first" before "second", yet line 2 comes before line 3.
    const { hits } = findIn(boards, 'first second', { orderOf: ALWAYS_AS_GIVEN })
    expect(hits).toHaveLength(1)
    expect(hits[0]!.line).toBe('holds second word')
  })

  it('R24: returns no hits for an empty query and enforces default limit 200 and custom limit with accurate more flag', () => {
    const makeManyBoard = (count: number) => {
      const objects = Array.from({ length: count }, (_, i) => makeText(`t-${String(i).padStart(3, '0')}`, `token card ${i}`))
      return [{ file: 'Many.board.jsonl', id: 'board-Many', changed: 1_000, doc: makeDoc({ title: 'Many', objects }), imageFiles: NO_IMAGES }]
    }

    // Empty / whitespace query -> no hits.
    expect(findIn(makeManyBoard(3), '', { orderOf: ALWAYS_AS_GIVEN })).toEqual({ hits: [], more: false })
    expect(findIn(makeManyBoard(3), '   ', { orderOf: ALWAYS_AS_GIVEN })).toEqual({ hits: [], more: false })

    // Custom limit: below, exact, and over.
    const five = makeManyBoard(5)
    expect(findIn(five, 'token', { orderOf: ALWAYS_AS_GIVEN, limit: 6 }).hits).toHaveLength(5)
    expect(findIn(five, 'token', { orderOf: ALWAYS_AS_GIVEN, limit: 6 }).more).toBe(false)
    expect(findIn(five, 'token', { orderOf: ALWAYS_AS_GIVEN, limit: 5 }).hits).toHaveLength(5)
    expect(findIn(five, 'token', { orderOf: ALWAYS_AS_GIVEN, limit: 5 }).more).toBe(false)
    const limited = findIn(five, 'token', { orderOf: ALWAYS_AS_GIVEN, limit: 3 })
    expect(limited.hits).toHaveLength(3)
    expect(limited.more).toBe(true)

    // Default limit is 200: 200 matches -> more false; 201 matches -> 200 hits, more true.
    const exact200 = findIn(makeManyBoard(200), 'token', { orderOf: ALWAYS_AS_GIVEN })
    expect(exact200.hits).toHaveLength(200)
    expect(exact200.more).toBe(false)

    const over200 = findIn(makeManyBoard(201), 'token', { orderOf: ALWAYS_AS_GIVEN })
    expect(over200.hits).toHaveLength(200)
    expect(over200.more).toBe(true)
  })
})

// ---- 4. R24, R26: hitsToMarkdown -----------------------------------------------------------

describe('R24, R26: hitsToMarkdown', () => {
  it('R24, R26: renders per-board headings and all eight hit line forms, escaping title and frame while leaving line unescaped', () => {
    const rawTitle = 'Blonde *review*'
    const rawFrame = 'Sleeves [v1]'
    const escapedTitle = escapedTitleViaBoardToMarkdown(rawTitle)
    const escapedFrame = escapedFrameViaBoardToMarkdown(rawFrame)

    const found = {
      hits: [
        { file: 'Blonde.board.jsonl', title: rawTitle, frame: null, id: 'board-1', kind: 'board' as const, line: 'Blonde *review*' },
        { file: 'Blonde.board.jsonl', title: rawTitle, frame: rawFrame, id: 'fr_1.a', kind: 'frame' as const, line: 'Sleeves [v1]' },
        { file: 'Blonde.board.jsonl', title: rawTitle, frame: rawFrame, id: 'tx_1.a', kind: 'text' as const, line: 'Keep *stars* & [raw]' },
        { file: 'Blonde.board.jsonl', title: rawTitle, frame: null, id: 'tx_2', kind: 'text' as const, line: 'Loose note' },
        { file: 'Blonde.board.jsonl', title: rawTitle, frame: rawFrame, id: 'cp_1', kind: 'caption' as const, line: 'Framed caption' },
        { file: 'Blonde.board.jsonl', title: rawTitle, frame: null, id: 'cp_2', kind: 'caption' as const, line: 'Loose caption' },
        { file: 'Blonde.board.jsonl', title: rawTitle, frame: rawFrame, id: 'im_1', kind: 'image' as const, line: 'cover.jpg' },
        { file: 'Blonde.board.jsonl', title: rawTitle, frame: null, id: 'im_2', kind: 'image' as const, line: 'loose.png' },
        { file: 'Autumn.board.jsonl', title: 'Autumn', frame: null, id: 'tx_3', kind: 'text' as const, line: 'Second board hit' },
      ],
      more: false,
    }

    expect(hitsToMarkdown('sleeve', found, [])).toBe([
      '# Find: sleeve',
      '',
      `## ${escapedTitle} (\`Blonde.board.jsonl\`)`,
      '',
      '- Title: Blonde *review*',
      '- Frame (^fr1a): Sleeves [v1]',
      `- Text in \u201C${escapedFrame}\u201D (^tx1a): Keep *stars* & [raw]`,
      '- Text in no frame (^tx2): Loose note',
      `- Caption in \u201C${escapedFrame}\u201D (^cp1): Framed caption`,
      '- Caption in no frame (^cp2): Loose caption',
      `- Image in \u201C${escapedFrame}\u201D (^im1): cover.jpg`,
      '- Image in no frame (^im2): loose.png',
      '',
      '## Autumn (`Autumn.board.jsonl`)',
      '',
      '- Text in no frame (^tx3): Second board hit',
      '',
    ].join('\n'))
  })

  it('R24: renders *(nothing found)* when there are no hits', () => {
    expect(hitsToMarkdown('absent', { hits: [], more: false }, [])).toBe('# Find: absent\n\n*(nothing found)*\n')
  })

  it('R24: renders the overflow sentence when more is true', () => {
    // Settled: the sentence names the limit that was used, which is how many hits are given.
    const hits = Array.from({ length: 200 }, (_, i) => ({
      file: 'Many.board.jsonl',
      title: 'Many',
      frame: null,
      id: `t${i}`,
      kind: 'text' as const,
      line: `hit ${i}`,
    }))
    const md = hitsToMarkdown('hit', { hits, more: true }, [])
    expect(md.endsWith('\n- Text in no frame (^t199): hit 199\n\nMore than 200 found. Add a word to narrow it.\n')).toBe(true)
  })

  it('R20, R24: appends the unreadable boards notice when notSearched is non-empty, with hits and without hits', () => {
    // Settled: a blank line before it, the files in name order, the same words for one file as for several.
    const oneHit = {
      hits: [{ file: 'Good.board.jsonl', title: 'Good', frame: null, id: 't1', kind: 'text' as const, line: 'found word' }],
      more: false,
    }
    expect(hitsToMarkdown('found', oneHit, ['Broken.board.jsonl', 'Future.board.jsonl'])).toBe([
      '# Find: found',
      '',
      '## Good (`Good.board.jsonl`)',
      '',
      '- Text in no frame (^t1): found word',
      '',
      'Not searched, because they cannot be read: `Broken.board.jsonl`, `Future.board.jsonl`.',
      '',
    ].join('\n'))

    expect(hitsToMarkdown('absent', { hits: [], more: false }, ['Broken.board.jsonl'])).toBe([
      '# Find: absent',
      '',
      '*(nothing found)*',
      '',
      'Not searched, because they cannot be read: `Broken.board.jsonl`.',
      '',
    ].join('\n'))
  })
})

// ---- 5. Added by the implementer: points the plan settled that had no test -----------------

describe('R24: settled points of the hits as text', () => {
  it('R24: the overflow sentence names the limit that was used, not 200', () => {
    const hits = Array.from({ length: 3 }, (_, i) => ({
      file: 'Few.board.jsonl', title: 'Few', frame: null, id: `t${i}`, kind: 'text' as const, line: `hit ${i}`,
    }))
    expect(hitsToMarkdown('hit', { hits, more: true }, [])).toBe([
      '# Find: hit',
      '',
      '## Few (`Few.board.jsonl`)',
      '',
      '- Text in no frame (^t0): hit 0',
      '- Text in no frame (^t1): hit 1',
      '- Text in no frame (^t2): hit 2',
      '',
      'More than 3 found. Add a word to narrow it.',
      '',
    ].join('\n'))
  })

  it('R24: names the boards not searched in name order, whatever order they are handed in', () => {
    expect(hitsToMarkdown('absent', { hits: [], more: false }, ['Zeta.board.jsonl', 'Alpha.board.jsonl', 'Mid.board.jsonl'])).toBe([
      '# Find: absent',
      '',
      '*(nothing found)*',
      '',
      'Not searched, because they cannot be read: `Alpha.board.jsonl`, `Mid.board.jsonl`, `Zeta.board.jsonl`.',
      '',
    ].join('\n'))
  })

  it('R24: findIn and its text together: the limit used by findIn is the number named', () => {
    const doc = makeDoc({ title: 'Many', objects: Array.from({ length: 6 }, (_, i) => makeText(`t${i}`, `token ${i}`)) })
    const found = findIn([{ file: 'Many.board.jsonl', id: 'board-Many', changed: 1_000, doc, imageFiles: NO_IMAGES }], 'token', { orderOf: ALWAYS_AS_GIVEN, limit: 4 })
    expect(found.more).toBe(true)
    expect(hitsToMarkdown('token', found, []).endsWith('\n\nMore than 4 found. Add a word to narrow it.\n')).toBe(true)
  })
})
