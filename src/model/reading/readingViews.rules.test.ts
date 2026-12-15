import { describe, expect, it } from 'vitest'
import type { ObjectRecord, TextRecord } from '../types.ts'
import { boardToMarkdown } from './boardToMarkdown.ts'
import {
  anchorOf, asGivenOrder, assertLoadableDoc, bulletList, byIdAscOrder, byIdDescOrder,
  deepFreeze, generateSeededBoard, makeBlocksText, makeCaption, makeDoc, makeFrame,
  makeImage, makeText, makeWire, para, quote, reverseGivenOrder, standaloneAnchors,
} from './reading.testkit.ts'
import {
  escapedFrameViaBoardToMarkdown, escapedTitleViaBoardToMarkdown, findWholeLineBlock,
} from './reading4b.testkit.ts'
import { boardsToMarkdown, countsOf, outlineOf, partOf, whichBoard } from './readingViews.ts'

const FILE = 'Test.board.jsonl'
const NO_IMAGES = new Map<string, string | null>()

// ---- 1. R21, R22: countsOf -----------------------------------------------------------------

describe('R21, R22: countsOf', () => {
  it('R21, R22: counts 0, 1 and 2 of frames, images and texts across framed and loose cards', () => {
    for (const frames of [0, 1, 2] as const) {
      for (const images of [0, 1, 2] as const) {
        for (const texts of [0, 1, 2] as const) {
          const frameList = Array.from({ length: frames }, (_, i) => makeFrame(`f${i}`, { name: `Frame ${i}` }))
          const objects: ObjectRecord[] = [
            ...Array.from({ length: images }, (_, i) =>
              makeImage(`i${i}`, { assetId: `a${i}`, ...(frames > 0 && i === 0 ? { frameId: 'f0' } : {}) }),
            ),
            ...Array.from({ length: texts }, (_, i) =>
              makeText(`t${i}`, `Note ${i}`, frames > 0 && i === 0 ? { frameId: 'f0' } : {}),
            ),
          ]
          const doc = makeDoc({ title: 'Counts', frames: frameList, objects })
          assertLoadableDoc(doc, `counts ${frames}/${images}/${texts}`)
          expect(countsOf(doc), `${frames}f ${images}i ${texts}t`).toEqual({ frames, images, texts })
        }
      }
    }
  })

  it('R21, R22: never counts a caption as a text', () => {
    const doc = makeDoc({
      title: 'Captioned',
      frames: [makeFrame('f1', { name: 'Photos' })],
      objects: [
        makeImage('i1', { assetId: 'a1', frameId: 'f1' }),
        makeCaption('c1', 'i1', 'Caption inside frame', { frameId: 'f1' }),
        makeImage('i2', { assetId: 'a2' }),
        makeCaption('c2', 'i2', 'Loose caption'),
      ],
    })
    assertLoadableDoc(doc, 'captions excluded from text count')
    expect(countsOf(doc)).toEqual({ frames: 1, images: 2, texts: 0 })

    const withOneText = makeDoc({
      ...doc,
      objects: [...doc.objects, makeText('t1', 'Real note', { frameId: 'f1' })],
    })
    assertLoadableDoc(withOneText, 'captions plus one text')
    expect(countsOf(withOneText)).toEqual({ frames: 1, images: 2, texts: 1 })
  })

  it('R21, R22: counts empty texts as texts and never mutates the board', () => {
    const doc = deepFreeze(makeDoc({
      title: 'Empty note',
      objects: [makeText('t-empty', '')],
    }))
    expect(countsOf(doc)).toEqual({ frames: 0, images: 0, texts: 1 })
  })
})

// ---- 2. R20, R21: boardsToMarkdown ---------------------------------------------------------

describe('R20, R21: boardsToMarkdown', () => {
  it('R21: formats singular and plural words for 0, 1 and 2 frames, images and texts', () => {
    const t0 = Date.UTC(2026, 11, 6, 21, 14, 5)
    const rows = [
      { file: 'Zero.board.jsonl', changed: t0 + 2000, state: 'ok' as const, title: 'Zero', frames: 0, images: 0, texts: 0 },
      { file: 'One.board.jsonl', changed: t0 + 1000, state: 'ok' as const, title: 'One', frames: 1, images: 1, texts: 1 },
      { file: 'Two.board.jsonl', changed: t0, state: 'ok' as const, title: 'Two', frames: 2, images: 2, texts: 2 },
    ]
    expect(boardsToMarkdown(rows)).toBe([
      '# Boards',
      '',
      '- **Zero** (`Zero.board.jsonl`): 0 frames, 0 images, 0 texts. Changed 2026-12-06T21:14:07Z.',
      '- **One** (`One.board.jsonl`): 1 frame, 1 image, 1 text. Changed 2026-12-06T21:14:06Z.',
      '- **Two** (`Two.board.jsonl`): 2 frames, 2 images, 2 texts. Changed 2026-12-06T21:14:05Z.',
      '',
    ].join('\n'))
  })

  it('R21: orders rows most recently changed first, breaking same-millisecond ties by file name, whatever order they arrive in', () => {
    const older = Date.UTC(2026, 11, 5, 10, 0, 0)
    const tied = Date.UTC(2026, 11, 6, 12, 30, 0)
    const newest = Date.UTC(2026, 11, 6, 18, 45, 12)

    const alpha = { file: 'Alpha.board.jsonl', changed: tied, state: 'ok' as const, title: 'Alpha', frames: 0, images: 1, texts: 0 }
    const beta = { file: 'Beta.board.jsonl', changed: tied, state: 'ok' as const, title: 'Beta', frames: 1, images: 0, texts: 2 }
    const gamma = { file: 'Gamma.board.jsonl', changed: tied, state: 'ok' as const, title: 'Gamma', frames: 0, images: 0, texts: 1 }
    const latest = { file: 'Latest.board.jsonl', changed: newest, state: 'ok' as const, title: 'Latest', frames: 2, images: 3, texts: 4 }
    const earliest = { file: 'Earliest.board.jsonl', changed: older, state: 'ok' as const, title: 'Earliest', frames: 0, images: 0, texts: 0 }

    const expected = [
      '# Boards',
      '',
      '- **Latest** (`Latest.board.jsonl`): 2 frames, 3 images, 4 texts. Changed 2026-12-06T18:45:12Z.',
      '- **Alpha** (`Alpha.board.jsonl`): 0 frames, 1 image, 0 texts. Changed 2026-12-06T12:30:00Z.',
      '- **Beta** (`Beta.board.jsonl`): 1 frame, 0 images, 2 texts. Changed 2026-12-06T12:30:00Z.',
      '- **Gamma** (`Gamma.board.jsonl`): 0 frames, 0 images, 1 text. Changed 2026-12-06T12:30:00Z.',
      '- **Earliest** (`Earliest.board.jsonl`): 0 frames, 0 images, 0 texts. Changed 2026-12-05T10:00:00Z.',
      '',
    ].join('\n')

    const inputA = deepFreeze([earliest, gamma, beta, latest, alpha])
    const inputB = deepFreeze([beta, latest, alpha, earliest, gamma])
    expect(boardsToMarkdown(inputA)).toBe(expected)
    expect(boardsToMarkdown(inputB)).toBe(expected)
  })

  it('R20, R21: lists unreadable and newer-Yuriful boards among readable ones in changed-time order', () => {
    const t1 = Date.UTC(2026, 11, 6, 8, 0, 0)
    const t2 = Date.UTC(2026, 11, 6, 9, 0, 0)
    const t3 = Date.UTC(2026, 11, 6, 10, 0, 0)
    const rows = [
      { file: 'Broken.board.jsonl', changed: t2, state: 'unreadable' as const },
      { file: 'Older.board.jsonl', changed: t1, state: 'ok' as const, title: 'Older', frames: 1, images: 0, texts: 1 },
      { file: 'Future.board.jsonl', changed: t3, state: 'newer' as const },
    ]
    expect(boardsToMarkdown(rows)).toBe([
      '# Boards',
      '',
      '- `Future.board.jsonl`: written by a newer Yuriful.',
      '- `Broken.board.jsonl`: cannot be read.',
      '- **Older** (`Older.board.jsonl`): 1 frame, 0 images, 1 text. Changed 2026-12-06T08:00:00Z.',
      '',
    ].join('\n'))
  })

  it('R21: writes *(no boards)* when there are no boards', () => {
    expect(boardsToMarkdown([])).toBe('# Boards\n\n*(no boards)*\n')
  })

  it('R21: escapes a title holding Markdown characters the same way boardToMarkdown escapes it', () => {
    const rawTitle = '*Draft* [v2] <b> &amp; ~x~ \\ `y` _z_'
    const escaped = escapedTitleViaBoardToMarkdown(rawTitle)
    const changed = Date.UTC(2026, 11, 6, 21, 14, 5)
    expect(boardsToMarkdown([
      { file: 'Draft.board.jsonl', changed, state: 'ok', title: rawTitle, frames: 0, images: 0, texts: 0 },
    ])).toBe([
      '# Boards',
      '',
      `- **${escaped}** (\`Draft.board.jsonl\`): 0 frames, 0 images, 0 texts. Changed 2026-12-06T21:14:05Z.`,
      '',
    ].join('\n'))
  })

  it('R21: writes changed times in UTC to the second regardless of local time zone', () => {
    // Both near-midnight boundaries cross into another calendar date in every non-UTC offset.
    const justAfterMidnightUtc = Date.UTC(2026, 11, 6, 0, 5, 9, 450)
    const justBeforeMidnightUtc = Date.UTC(2026, 11, 6, 23, 59, 59, 0)
    // The computer's own zone, then two set here, so that the test also bites on a computer set to UTC.
    const own = process.env.TZ
    try {
      for (const zone of [own, 'Asia/Tokyo', 'America/Los_Angeles']) {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
        expect(boardsToMarkdown([
          { file: 'Early.board.jsonl', changed: justAfterMidnightUtc, state: 'ok', title: 'Early', frames: 0, images: 0, texts: 0 },
          { file: 'Late.board.jsonl', changed: justBeforeMidnightUtc, state: 'ok', title: 'Late', frames: 0, images: 0, texts: 0 },
        ]), `zone ${zone ?? '(own)'}`).toBe([
          '# Boards',
          '',
          '- **Late** (`Late.board.jsonl`): 0 frames, 0 images, 0 texts. Changed 2026-12-06T23:59:59Z.',
          '- **Early** (`Early.board.jsonl`): 0 frames, 0 images, 0 texts. Changed 2026-12-06T00:05:09Z.',
          '',
        ].join('\n'))
      }
    } finally {
      if (own === undefined) delete process.env.TZ
      else process.env.TZ = own
    }
  })
})

// ---- 3. R22: outlineOf ---------------------------------------------------------------------

describe('R22: outlineOf', () => {
  it('R22: writes *(empty board)* for a board with no frames and no cards', () => {
    const doc = makeDoc({ title: 'Blank' })
    assertLoadableDoc(doc, 'empty outline')
    expect(outlineOf(doc, { order: asGivenOrder })).toBe('# Blank\n\n*(empty board)*\n')
  })

  it('R22: puts Not in a frame directly under the title when a board has no frames, excluding captions from text counts', () => {
    const doc = makeDoc({
      title: 'Loose notes',
      objects: [
        makeImage('i1', { assetId: 'a1' }),
        makeCaption('c1', 'i1', 'Photo note'),
        makeText('t1', 'First'),
        makeText('t2', 'Second'),
      ],
    })
    assertLoadableDoc(doc, 'frameless outline')
    expect(outlineOf(doc, { order: asGivenOrder })).toBe('# Loose notes\n\nNot in a frame: 1 image, 2 texts\n')
  })

  it('R22: keeps Not in a frame even when all cards belong to frames (0 images, 0 texts)', () => {
    const doc = makeDoc({
      title: 'Framed only',
      frames: [makeFrame('f1', { name: 'Sleeves' }), makeFrame('f2', { name: 'Empty spread' })],
      objects: [
        makeImage('i1', { assetId: 'a1', frameId: 'f1' }),
        makeCaption('c1', 'i1', 'Cover caption', { frameId: 'f1' }),
        makeImage('i2', { assetId: 'a2', frameId: 'f1' }),
        makeText('t1', 'Note', { frameId: 'f1' }),
      ],
    })
    assertLoadableDoc(doc, 'frames with no loose cards')
    expect(outlineOf(doc, { order: asGivenOrder })).toBe([
      '# Framed only',
      '',
      '- Sleeves (^f1): 2 images, 1 text',
      '- Empty spread (^f2): 0 images, 0 texts',
      '',
      'Not in a frame: 0 images, 0 texts',
      '',
    ].join('\n'))
  })

  it('R22: lists frames in the order handed in, giving different text for two different orders', () => {
    const doc = deepFreeze(makeDoc({
      title: 'Ordered',
      frames: [makeFrame('f-a', { name: 'Alpha' }), makeFrame('f-b', { name: 'Beta' })],
      objects: [
        makeImage('i1', { assetId: 'a1', frameId: 'f-a' }),
        makeText('t1', 'one', { frameId: 'f-b' }),
        makeText('t2', 'loose'),
      ],
    }))
    const asc = outlineOf(doc, { order: byIdAscOrder })
    const desc = outlineOf(doc, { order: byIdDescOrder })

    expect(asc).toBe([
      '# Ordered',
      '',
      '- Alpha (^f-a): 1 image, 0 texts',
      '- Beta (^f-b): 0 images, 1 text',
      '',
      'Not in a frame: 0 images, 1 text',
      '',
    ].join('\n'))
    expect(desc).toBe([
      '# Ordered',
      '',
      '- Beta (^f-b): 0 images, 1 text',
      '- Alpha (^f-a): 1 image, 0 texts',
      '',
      'Not in a frame: 0 images, 1 text',
      '',
    ].join('\n'))
    expect(asc).not.toBe(desc)
  })

  it('R22: escapes the title and frame names the same way boardToMarkdown does, and sanitizes frame anchors', () => {
    const rawTitle = '*Draft* [v2] &amp; _x_'
    const rawFrame = '#1 *Sleeves* [ref] ~a~'
    const doc = makeDoc({
      title: rawTitle,
      frames: [makeFrame('fr_1.a/2-x', { name: rawFrame })],
    })
    assertLoadableDoc(doc, 'escaped outline')
    const escapedTitle = escapedTitleViaBoardToMarkdown(rawTitle)
    const escapedFrame = escapedFrameViaBoardToMarkdown(rawFrame)
    expect(outlineOf(doc, { order: asGivenOrder })).toBe([
      `# ${escapedTitle}`,
      '',
      `- ${escapedFrame} (^fr1a2-x): 0 images, 0 texts`,
      '',
      'Not in a frame: 0 images, 0 texts',
      '',
    ].join('\n'))
  })
})

// ---- 4. R23: partOf ------------------------------------------------------------------------

describe('R23: partOf', () => {
  it('R23: finds frames, texts, images and captions by stored id and by anchor id, with and without a leading ^', () => {
    const doc = makeDoc({
      title: 'Lookup',
      frames: [makeFrame('fr_1.a-2', { name: 'Spread' })],
      objects: [
        makeText('tx_3:b-4', 'A note', { frameId: 'fr_1.a-2' }),
        makeImage('im_5/c-6', { assetId: 'a1', frameId: 'fr_1.a-2' }),
        makeCaption('cp_7!d-8', 'im_5/c-6', 'Under photo', { frameId: 'fr_1.a-2' }),
      ],
    })
    assertLoadableDoc(doc, 'id lookups')
    const imageFiles = new Map<string, string | null>([['a1', 'pic-a1.png']])
    const opts = { file: FILE, imageFiles, order: asGivenOrder }

    const expectedText = 'A note\n^tx3b-4\n'
    for (const wanted of ['tx_3:b-4', '^tx_3:b-4', 'tx3b-4', '^tx3b-4']) {
      expect(partOf(doc, wanted, opts), `text wanted=${wanted}`).toEqual({ found: true, markdown: expectedText })
    }

    const expectedImage = '![pic.png](<../assets/pic-a1.png>)\n^im5c-6\n\n*Caption:*\nUnder photo\n^cp7d-8\n'
    for (const wanted of ['im_5/c-6', '^im_5/c-6', 'im5c-6', '^im5c-6']) {
      expect(partOf(doc, wanted, opts), `image wanted=${wanted}`).toEqual({ found: true, markdown: expectedImage })
    }

    const expectedCaption = '*Caption:*\nUnder photo\n^cp7d-8\n'
    for (const wanted of ['cp_7!d-8', '^cp_7!d-8', 'cp7d-8', '^cp7d-8']) {
      expect(partOf(doc, wanted, opts), `caption wanted=${wanted}`).toEqual({ found: true, markdown: expectedCaption })
    }

    const expectedFrame = `## Spread\n^fr1a-2\n\n${expectedText}\n${expectedImage}`
    for (const wanted of ['fr_1.a-2', '^fr_1.a-2', 'fr1a-2', '^fr1a-2']) {
      expect(partOf(doc, wanted, opts), `frame wanted=${wanted}`).toEqual({ found: true, markdown: expectedFrame })
    }
  })

  it('R23: finds a frame by name whatever the case (including non-English letters), and lets an id win over a frame of that name', () => {
    const doc = makeDoc({
      title: 'Precedence',
      frames: [
        makeFrame('f1', { name: 'Café Обложки' }),
        makeFrame('f2', { name: 'Sleeves' }),
        makeFrame('Notes', { name: 'First frame' }),
        makeFrame('f4', { name: 'Notes' }),
      ],
      objects: [
        makeText('Sleeves', 'Card whose id is Sleeves', { frameId: 'f1' }),
        makeText('t-in-f2', 'Inside Sleeves frame', { frameId: 'f2' }),
        makeText('t-in-notes', 'Inside First frame', { frameId: 'Notes' }),
      ],
    })
    assertLoadableDoc(doc, 'name and id precedence')
    const opts = { file: FILE, imageFiles: NO_IMAGES, order: asGivenOrder }

    // Case-insensitive frame name with accented and Cyrillic letters.
    const expectedCafe = '## Café Обложки\n^f1\n\nCard whose id is Sleeves\n^Sleeves\n'
    expect(partOf(doc, 'café обложки', opts)).toEqual({ found: true, markdown: expectedCafe })
    expect(partOf(doc, 'CAFÉ ОБЛОЖКИ', opts)).toEqual({ found: true, markdown: expectedCafe })

    // Text card id 'Sleeves' beats frame named 'Sleeves'.
    expect(partOf(doc, 'Sleeves', opts)).toEqual({ found: true, markdown: 'Card whose id is Sleeves\n^Sleeves\n' })
    expect(partOf(doc, '^Sleeves', opts)).toEqual({ found: true, markdown: 'Card whose id is Sleeves\n^Sleeves\n' })

    // Frame id 'Notes' beats another frame named 'Notes'.
    expect(partOf(doc, 'Notes', opts)).toEqual({ found: true, markdown: '## First frame\n^Notes\n\nInside First frame\n^t-in-notes\n' })
  })

  it('R23: returns exact Markdown for an empty frame, a frame with wires only, and a frame with wires and cards', () => {
    const doc = makeDoc({
      title: 'Frames',
      frames: [
        makeFrame('f-empty', { name: 'Empty' }),
        makeFrame('f-wired', { name: 'Wired only' }),
        makeFrame('f-full', { name: 'Full' }),
      ],
      objects: [
        makeText('t1', 'Lead note', { frameId: 'f-full' }),
        makeImage('i1', { assetId: 'a1', frameId: 'f-full' }),
        makeCaption('c1', 'i1', 'Caption at end', { frameId: 'f-full' }),
      ],
      wires: [
        makeWire('w1', 'f-wired', 'f-empty'),
        makeWire('w2', 'f-full', 'f-empty'),
      ],
    })
    assertLoadableDoc(doc, 'frame part variants')
    const imageFiles = new Map<string, string | null>([['a1', 'cover-a1.jpg']])
    const opts = { file: FILE, imageFiles, order: asGivenOrder }

    expect(partOf(doc, 'f-empty', opts)).toEqual({
      found: true,
      markdown: '## Empty\n^f-empty\n',
    })
    expect(partOf(doc, 'Wired only', opts)).toEqual({
      found: true,
      markdown: '## Wired only\n^f-wired\n\nWire to \u201CEmpty\u201D (^f-empty)\n',
    })
    expect(partOf(doc, 'Full', opts)).toEqual({
      found: true,
      markdown: [
        '## Full',
        '^f-full',
        '',
        'Wire to \u201CEmpty\u201D (^f-empty)',
        '',
        'Lead note',
        '^t1',
        '',
        '![cover.jpg](<../assets/cover-a1.jpg>)',
        '^i1',
        '',
        '*Caption:*',
        'Caption at end',
        '^c1',
        '',
      ].join('\n'),
    })
  })

  it('R23: returns exact Markdown for texts, images (with and without caption, and missing file) and captions by id', () => {
    const doc = makeDoc({
      title: 'Cards',
      objects: [
        makeText('t-plain', 'Simple words'),
        makeText('t-empty', ''),
        makeBlocksText('t-list', [bulletList([para('one')], [para('two')])]),
        makeBlocksText('t-quote', [quote(para('quoted'))]),
        makeImage('i-plain', { assetId: 'a1' }),
        makeImage('i-cap', { assetId: 'a2' }),
        makeCaption('c-cap', 'i-cap', 'Caption words'),
        makeImage('i-miss', { assetId: 'missing' }),
        makeImage('i-miss-cap', { assetId: 'missing-2' }),
        makeCaption('c-miss-cap', 'i-miss-cap', 'Still captioned'),
      ],
    })
    assertLoadableDoc(doc, 'card part variants')
    const imageFiles = new Map<string, string | null>([
      ['a1', 'solo-a1.png'],
      ['a2', 'pair-a2.jpg'],
      ['missing', null],
    ])
    const opts = { file: FILE, imageFiles, order: asGivenOrder }

    expect(partOf(doc, 't-plain', opts)).toEqual({ found: true, markdown: 'Simple words\n^t-plain\n' })
    expect(partOf(doc, 't-empty', opts)).toEqual({ found: true, markdown: '*(empty text)*\n^t-empty\n' })
    expect(partOf(doc, 't-list', opts)).toEqual({ found: true, markdown: '- one\n- two\n\n^t-list\n' })
    expect(partOf(doc, 't-quote', opts)).toEqual({ found: true, markdown: '> quoted\n\n^t-quote\n' })
    expect(partOf(doc, 'i-plain', opts)).toEqual({ found: true, markdown: '![solo.png](<../assets/solo-a1.png>)\n^i-plain\n' })
    expect(partOf(doc, 'i-cap', opts)).toEqual({
      found: true,
      markdown: '![pair.jpg](<../assets/pair-a2.jpg>)\n^i-cap\n\n*Caption:*\nCaption words\n^c-cap\n',
    })
    expect(partOf(doc, 'c-cap', opts)).toEqual({ found: true, markdown: '*Caption:*\nCaption words\n^c-cap\n' })
    expect(partOf(doc, 'i-miss', opts)).toEqual({ found: true, markdown: '*(image: file missing)*\n^i-miss\n' })
    expect(partOf(doc, 'i-miss-cap', opts)).toEqual({
      found: true,
      markdown: '*(image: file missing)*\n^i-miss-cap\n\n*Caption:*\nStill captioned\n^c-miss-cap\n',
    })
    expect(partOf(doc, 'c-miss-cap', opts)).toEqual({ found: true, markdown: '*Caption:*\nStill captioned\n^c-miss-cap\n' })
  })

  it('R23: for every item of 100 seeded random boards, its part is found whole line-for-line inside boardToMarkdown and starts and ends where the plan says', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { doc, file, imageFiles } = generateSeededBoard(seed)
      const order = seed % 2 === 0 ? byIdAscOrder : byIdDescOrder
      const opts = { file, imageFiles, order }
      const full = boardToMarkdown(doc, opts)
      const fullLines = full.slice(0, -1).split('\n')

      const images = new Set(doc.objects.flatMap((o) => (o.type === 'image' ? [o.id] : [])))
      const captionOf = new Map<string, TextRecord>()
      for (const o of doc.objects) {
        if (o.type === 'text' && o.captionOf !== undefined && images.has(o.captionOf) && !captionOf.has(o.captionOf)) {
          captionOf.set(o.captionOf, o)
        }
      }
      const captionIds = new Set([...captionOf.values()].map((c) => c.id))
      const frameById = new Map(doc.frames.map((f) => [f.id, f]))

      const assertContained = (markdown: string, label: string): string[] => {
        expect(markdown.endsWith('\n'), `${label}: ends with LF`).toBe(true)
        expect(markdown.endsWith('\n\n'), `${label}: single trailing LF`).toBe(false)
        expect(markdown.includes('\r'), `${label}: no CR`).toBe(false)
        const lines = markdown.slice(0, -1).split('\n')
        expect(findWholeLineBlock(fullLines, lines), `${label}: whole line-for-line slice of boardToMarkdown`).toBeGreaterThanOrEqual(0)
        return lines
      }

      for (const frame of doc.frames) {
        const res = partOf(doc, frame.id, opts)
        expect(res.found, `seed=${seed} frame=${frame.id}`).toBe(true)
        if (!res.found) continue
        const lines = assertContained(res.markdown, `seed=${seed} frame=${frame.id}`)
        expect(lines[0]).toBe(`## ${escapedFrameViaBoardToMarkdown(frame.name)}`)
        expect(lines[1]).toBe(anchorOf(frame.id))

        const frameBlocks = doc.objects.filter((o) => !captionIds.has(o.id) && o.frameId === frame.id)
        const orderedBlocks = order(frameBlocks.map((b) => b.id))
        const lastBlockId = orderedBlocks[orderedBlocks.length - 1]
        if (lastBlockId !== undefined) {
          const lastCap = captionOf.get(lastBlockId)
          expect(lines[lines.length - 1]).toBe(anchorOf(lastCap ? lastCap.id : lastBlockId))
        } else {
          const wires = (doc.wires ?? []).filter((w) => w.fromFrameId === frame.id && frameById.has(w.toFrameId))
          const lastWire = wires[wires.length - 1]
          if (lastWire) {
            const target = frameById.get(lastWire.toFrameId)!
            expect(lines[lines.length - 1]).toBe(
              `Wire to \u201C${escapedFrameViaBoardToMarkdown(target.name)}\u201D (${anchorOf(target.id)})`,
            )
          } else {
            expect(lines[lines.length - 1]).toBe(anchorOf(frame.id))
          }
        }
      }

      for (const obj of doc.objects) {
        const res = partOf(doc, obj.id, opts)
        expect(res.found, `seed=${seed} object=${obj.id}`).toBe(true)
        if (!res.found) continue
        const lines = assertContained(res.markdown, `seed=${seed} object=${obj.id}`)

        if (captionIds.has(obj.id)) {
          expect(lines[0]).toBe('*Caption:*')
          expect(lines[lines.length - 1]).toBe(anchorOf(obj.id))
          expect(standaloneAnchors(res.markdown)).toEqual([anchorOf(obj.id)])
        } else if (obj.type === 'image') {
          const hasFile = (imageFiles.get(obj.assetId) ?? null) !== null
          expect(lines[0]!.startsWith(hasFile ? '![' : '*(image: file missing)*')).toBe(true)
          const cap = captionOf.get(obj.id)
          if (cap) {
            expect(lines[1]).toBe(anchorOf(obj.id))
            expect(lines[3]).toBe('*Caption:*')
            expect(lines[lines.length - 1]).toBe(anchorOf(cap.id))
            expect(standaloneAnchors(res.markdown)).toEqual([anchorOf(obj.id), anchorOf(cap.id)])
          } else {
            expect(lines).toHaveLength(2)
            expect(lines[1]).toBe(anchorOf(obj.id))
          }
        } else {
          expect(lines[lines.length - 1]).toBe(anchorOf(obj.id))
          expect(standaloneAnchors(res.markdown)).toEqual([anchorOf(obj.id)])
        }
      }
    }
  })

  it('R23: returns the three exact refusals, with frames listed in the handed-in order and names unescaped', () => {
    // Settled: a refusal's message has no line feed at its end, its list follows the sentence directly,
    // and with several frames of one name the list is every frame of the board, in reading order.
    const withFrames = makeDoc({
      title: 'Blonde *review*',
      frames: [
        makeFrame('f1', { name: 'Sleeves' }),
        makeFrame('f2', { name: '*Notes*' }),
        makeFrame('f3', { name: 'sleeves' }),
      ],
    })
    assertLoadableDoc(withFrames, 'refusals with frames')

    // 1. Nothing matches on a board with frames (listed in handed-in order, unescaped).
    expect(partOf(withFrames, 'missing', { file: FILE, imageFiles: NO_IMAGES, order: asGivenOrder })).toEqual({
      found: false,
      message: [
        'Nothing on \u201CBlonde *review*\u201D has the id or the frame name \u201Cmissing\u201D. Its frames:',
        '- Sleeves (^f1)',
        '- *Notes* (^f2)',
        '- sleeves (^f3)',
      ].join('\n'),
    })
    expect(partOf(withFrames, 'missing', { file: FILE, imageFiles: NO_IMAGES, order: reverseGivenOrder })).toEqual({
      found: false,
      message: [
        'Nothing on \u201CBlonde *review*\u201D has the id or the frame name \u201Cmissing\u201D. Its frames:',
        '- sleeves (^f3)',
        '- *Notes* (^f2)',
        '- Sleeves (^f1)',
      ].join('\n'),
    })

    // 2. Nothing matches on a board with no frames.
    const frameless = makeDoc({ title: 'Loose *board*', objects: [makeText('t1', 'hello')] })
    assertLoadableDoc(frameless, 'refusal frameless')
    expect(partOf(frameless, 'nope', { file: FILE, imageFiles: NO_IMAGES, order: asGivenOrder })).toEqual({
      found: false,
      message: 'Nothing on \u201CLoose *board*\u201D has the id \u201Cnope\u201D, and it has no frames.',
    })

    // 3. Several frames share the name (case-insensitively), listing every frame in handed-in order.
    expect(partOf(withFrames, 'SLEEVES', { file: FILE, imageFiles: NO_IMAGES, order: reverseGivenOrder })).toEqual({
      found: false,
      message: [
        '2 frames on \u201CBlonde *review*\u201D are named \u201CSLEEVES\u201D. Name one by its id:',
        '- sleeves (^f3)',
        '- *Notes* (^f2)',
        '- Sleeves (^f1)',
      ].join('\n'),
    })
  })
})

// ---- 5. R25: whichBoard --------------------------------------------------------------------

describe('R25: whichBoard', () => {
  /** The refusal of a name more than one board fits: the sentence, then each whole file name in name order. */
  const fitsSeveral = (wanted: string, files: readonly string[]) => ({
    found: false,
    message: [`${files.length} boards fit the name “${wanted}”. Name one by its whole file name:`, ...files.map((f) => `- \`${f}\``)].join('\n'),
  })

  // The worked cases of the follow-up to the review of step 4d.
  const untitled = [
    { file: 'Untitled board.board.jsonl', title: 'Untitled board' },
    { file: 'Untitled board 2.board.jsonl', title: 'Untitled board' },
  ]

  it('R25: a name two new boards share (one by file and title, one by title) picks neither and lists both files', () => {
    expect(whichBoard(untitled, 'Untitled board')).toEqual(fitsSeveral('Untitled board', ['Untitled board 2.board.jsonl', 'Untitled board.board.jsonl']))
  })

  it('R25: a whole file name, ending included, names that file and nothing else, whatever the case', () => {
    expect(whichBoard(untitled, 'Untitled board.board.jsonl')).toEqual({ found: true, file: 'Untitled board.board.jsonl' })
    expect(whichBoard(untitled, 'untitled BOARD 2.BOARD.JSONL')).toEqual({ found: true, file: 'Untitled board 2.board.jsonl' })
    expect(whichBoard(untitled, 'Untitled board 2.board.jsonl')).toEqual({ found: true, file: 'Untitled board 2.board.jsonl' })
  })

  it('R25: a file name without its ending that only one board fits is that board', () => {
    expect(whichBoard(untitled, 'Untitled board 2')).toEqual({ found: true, file: 'Untitled board 2.board.jsonl' })
    expect(whichBoard(untitled, 'UNTITLED BOARD 2')).toEqual({ found: true, file: 'Untitled board 2.board.jsonl' })
  })

  it('R25: a name that is one board’s file and another board’s title picks neither; the whole file name picks one', () => {
    const rows = [
      { file: 'Zine.board.jsonl', title: 'Summer' },
      { file: 'Summer.board.jsonl', title: 'Zine' },
    ]
    expect(whichBoard(rows, 'Zine')).toEqual(fitsSeveral('Zine', ['Summer.board.jsonl', 'Zine.board.jsonl']))
    expect(whichBoard(rows, 'summer')).toEqual(fitsSeveral('summer', ['Summer.board.jsonl', 'Zine.board.jsonl']))
    expect(whichBoard(rows, 'Zine.board.jsonl')).toEqual({ found: true, file: 'Zine.board.jsonl' })
    expect(whichBoard(rows, 'Summer.board.jsonl')).toEqual({ found: true, file: 'Summer.board.jsonl' })
  })

  it('R25: a board that fits both by file and by title counts once', () => {
    expect(whichBoard([{ file: 'Notes.board.jsonl', title: 'Notes' }], 'notes')).toEqual({ found: true, file: 'Notes.board.jsonl' })
    expect(whichBoard([
      { file: 'Notes.board.jsonl', title: 'Notes' },
      { file: 'Other.board.jsonl', title: 'Something else' },
    ], 'NOTES')).toEqual({ found: true, file: 'Notes.board.jsonl' })
  })

  it('R25: a title two of three boards share lists those two, in name order', () => {
    const rows = [
      { file: 'C.board.jsonl', title: 'Other' },
      { file: 'B.board.jsonl', title: 'Essay' },
      { file: 'A.board.jsonl', title: 'Essay' },
    ]
    expect(whichBoard(rows, 'essay')).toEqual(fitsSeveral('essay', ['A.board.jsonl', 'B.board.jsonl']))
    expect(whichBoard(rows, 'other')).toEqual({ found: true, file: 'C.board.jsonl' })
  })

  it('R25: accents match however they are stored, in the file name and in the title', () => {
    const decomposed = 'Été' // "Été" with each accent as a separate mark
    const composed = 'Été' // "Été" typed with one character a letter
    const rows = [{ file: `${decomposed}.board.jsonl`, title: decomposed }]
    expect(whichBoard(rows, composed)).toEqual({ found: true, file: `${decomposed}.board.jsonl` })
    expect(whichBoard(rows, `${composed}.board.jsonl`)).toEqual({ found: true, file: `${decomposed}.board.jsonl` })
    expect(whichBoard(rows, composed.toLowerCase())).toEqual({ found: true, file: `${decomposed}.board.jsonl` })
    // The file alone (an unreadable board) and the title alone each match too.
    expect(whichBoard([{ file: `${decomposed}.board.jsonl`, title: null }], composed)).toEqual({ found: true, file: `${decomposed}.board.jsonl` })
    expect(whichBoard([{ file: 'Summer.board.jsonl', title: decomposed }], composed)).toEqual({ found: true, file: 'Summer.board.jsonl' })
  })

  it('R25: two files whose names differ only in case: the whole file name spelt exactly picks it, anything looser picks neither', () => {
    // Settled by the implementer: possible only on a disk that tells case apart.
    const rows = [
      { file: 'Moodboard.board.jsonl', title: 'Autumn sleeves' },
      { file: 'moodboard.board.jsonl', title: 'Lower file' },
      { file: 'Work.board.jsonl', title: 'Design Notes' },
    ]
    expect(whichBoard(rows, 'Moodboard.board.jsonl')).toEqual({ found: true, file: 'Moodboard.board.jsonl' })
    expect(whichBoard(rows, 'moodboard.board.jsonl')).toEqual({ found: true, file: 'moodboard.board.jsonl' })
    expect(whichBoard(rows, 'MOODBOARD.board.jsonl')).toEqual(fitsSeveral('MOODBOARD.board.jsonl', ['Moodboard.board.jsonl', 'moodboard.board.jsonl']))
    expect(whichBoard(rows, 'Moodboard')).toEqual(fitsSeveral('Moodboard', ['Moodboard.board.jsonl', 'moodboard.board.jsonl']))
    expect(whichBoard(rows, 'moodboard')).toEqual(fitsSeveral('moodboard', ['Moodboard.board.jsonl', 'moodboard.board.jsonl']))

    // The other boards are found by file, with or without its ending, and by title, whatever the case.
    expect(whichBoard(rows, 'WORK.BOARD.JSONL')).toEqual({ found: true, file: 'Work.board.jsonl' })
    expect(whichBoard(rows, 'work')).toEqual({ found: true, file: 'Work.board.jsonl' })
    expect(whichBoard(rows, 'design notes')).toEqual({ found: true, file: 'Work.board.jsonl' })
    expect(whichBoard(rows, 'AUTUMN SLEEVES')).toEqual({ found: true, file: 'Moodboard.board.jsonl' })
  })

  it('R25: refuses when two boards share a title (in any case), listing their files in name order', () => {
    // Settled: no line feed at the end, and the list follows the sentence directly.
    const rows = [
      { file: 'Beta.board.jsonl', title: 'moodboard' },
      { file: 'Unrelated.board.jsonl', title: 'Other' },
      { file: 'Alpha.board.jsonl', title: 'Moodboard' },
    ]
    expect(whichBoard(rows, 'MOODBOARD')).toEqual({
      found: false,
      message: [
        '2 boards fit the name “MOODBOARD”. Name one by its whole file name:',
        '- `Alpha.board.jsonl`',
        '- `Beta.board.jsonl`',
      ].join('\n'),
    })
  })

  it('R25: matches an unreadable board (title null) by its file name and never by title', () => {
    const rows = [
      { file: 'Corrupt.board.jsonl', title: null },
      { file: 'Good.board.jsonl', title: 'Good' },
    ]
    expect(whichBoard(rows, 'Corrupt.board.jsonl')).toEqual({ found: true, file: 'Corrupt.board.jsonl' })
    expect(whichBoard(rows, 'Corrupt')).toEqual({ found: true, file: 'Corrupt.board.jsonl' })
    expect(whichBoard(rows, 'corrupt')).toEqual({ found: true, file: 'Corrupt.board.jsonl' })
    expect(whichBoard(rows, 'null')).toEqual({ found: false, message: 'No board here is named “null”.' })
  })

  it('R25: refuses when nothing matches with the exact sentence', () => {
    expect(whichBoard([], 'Missing')).toEqual({ found: false, message: 'No board here is named “Missing”.' })
    expect(whichBoard([{ file: 'One.board.jsonl', title: 'One' }], 'Two')).toEqual({
      found: false,
      message: 'No board here is named “Two”.',
    })
    expect(whichBoard(untitled, 'Ghost')).toEqual({ found: false, message: 'No board here is named “Ghost”.' })
    // A whole file name that is no board's is compared as any other name, and fits none.
    expect(whichBoard(untitled, 'Ghost.board.jsonl')).toEqual({ found: false, message: 'No board here is named “Ghost.board.jsonl”.' })
  })

  it('R25: matches names with spaces, non-English letters and mixed case', () => {
    const rows = [
      { file: 'Blonde review.board.jsonl', title: 'Blonde Review' },
      { file: 'Café notes.board.jsonl', title: 'Обложки альбомов' },
      { file: '日本語 ボード.board.jsonl', title: '秋のジャケット' },
    ]
    expect(whichBoard(rows, 'blonde review')).toEqual({ found: true, file: 'Blonde review.board.jsonl' })
    expect(whichBoard(rows, 'CAFÉ NOTES')).toEqual({ found: true, file: 'Café notes.board.jsonl' })
    expect(whichBoard(rows, 'обложки альбомов')).toEqual({ found: true, file: 'Café notes.board.jsonl' })
    expect(whichBoard(rows, 'ОБЛОЖКИ АЛЬБОМОВ')).toEqual({ found: true, file: 'Café notes.board.jsonl' })
    expect(whichBoard(rows, '秋のジャケット')).toEqual({ found: true, file: '日本語 ボード.board.jsonl' })
  })
})

// ---- 6. Added by the implementer: the counts and parts follow the reading form -------------

describe('R21 to R23: counts, outline and parts follow what the reading form writes', () => {
  it('R21, R22: a second caption of one image is written as a card and counted as a text; a card of a frame that is not there is counted in no frame', () => {
    const doc = makeDoc({
      title: 'Odd cards',
      frames: [makeFrame('f1', { name: 'Photos' })],
      objects: [
        makeImage('i1', { assetId: 'a1', frameId: 'f1' }),
        makeCaption('c1', 'i1', 'First caption', { frameId: 'f1' }),
        makeCaption('c2', 'i1', 'Second caption', { frameId: 'f1' }),
        makeText('t-gone', 'Its frame was deleted', { frameId: 'f-gone' }),
      ],
    })
    const md = boardToMarkdown(doc, { file: FILE, imageFiles: NO_IMAGES, order: asGivenOrder })
    expect(md).toContain('*Caption:*\nFirst caption\n^c1')
    expect(md).toContain('\n\nSecond caption\n^c2')
    expect(md).toContain('## Not in a frame\n\nIts frame was deleted\n^t-gone')

    expect(countsOf(doc)).toEqual({ frames: 1, images: 1, texts: 2 })
    expect(outlineOf(doc, { order: asGivenOrder })).toBe([
      '# Odd cards',
      '',
      '- Photos (^f1): 1 image, 1 text',
      '',
      'Not in a frame: 0 images, 1 text',
      '',
    ].join('\n'))
    expect(partOf(doc, 'c2', { file: FILE, imageFiles: NO_IMAGES, order: asGivenOrder })).toEqual({ found: true, markdown: 'Second caption\n^c2\n' })
  })

  it('R23: an item whose stored id is wanted wins over another whose anchor writes the same id, whichever comes first', () => {
    for (const objects of [
      [makeText('a_1', 'Anchor form'), makeText('a1', 'Stored form')],
      [makeText('a1', 'Stored form'), makeText('a_1', 'Anchor form')],
    ]) {
      const doc = makeDoc({ title: 'Ids', objects })
      expect(partOf(doc, 'a1', { file: FILE, imageFiles: NO_IMAGES, order: asGivenOrder })).toEqual({ found: true, markdown: 'Stored form\n^a1\n' })
      expect(partOf(doc, 'a_1', { file: FILE, imageFiles: NO_IMAGES, order: asGivenOrder })).toEqual({ found: true, markdown: 'Anchor form\n^a1\n' })
    }
  })

  it('R23: a frame part leaves out a card in no frame and the heading "Not in a frame"', () => {
    const doc = makeDoc({
      title: 'Edges',
      frames: [makeFrame('f1', { name: 'Only' })],
      objects: [makeText('t1', 'Inside', { frameId: 'f1' }), makeText('t2', 'Outside')],
    })
    expect(partOf(doc, 'Only', { file: FILE, imageFiles: NO_IMAGES, order: asGivenOrder })).toEqual({ found: true, markdown: '## Only\n^f1\n\nInside\n^t1\n' })
  })
})
