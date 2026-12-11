/**
 * Rule tests for Step 7a draft intake and strict proposal parsing (docs/agent-canvas-slice-7-plan.md,
 * rules A1 to A5, P12). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import { MAX_FONT_SIZE, MIN_FONT_SIZE } from '../doc.ts'
import { MIN_FRAME_SIZE } from '../frames.ts'
import { clone, createRng, generateSequence, makeBoard, makeCaption, makeCompactText, makeFrame, makeImage } from '../opsRules.testkit.ts'
import { MAX_TEXT_LENGTH } from '../textDoc.ts'
import { paperPad } from '../paper.ts'
import type { ObjectRecord, TextRecord } from '../types.ts'
import { parseProposal, readDraft } from './draft.ts'
import type { DraftImage } from './draft.ts'
import { generateT15BreakingDraft, generateValidDraft, makeDraftContext, makeProposal, makeProposalBoard, markdownOfText, positionSawOf, rubbish, withRubbishAt } from './proposals.testkit.ts'
import type { DraftChange, Proposal } from './types.ts'

// ---- A1: strict stored proposal parsing (`parseProposal`) ----------------------------------

describe('A1: stored proposal shape and strict parsing', () => {
  it('A1: parseProposal reads back a valid proposal containing all nine item kinds and outcomes', () => {
    const { board, notes, images } = makeProposalBoard()
    const i1 = board.objects.find((o) => o.id === 'i1')!
    const i2 = board.objects.find((o) => o.id === 'i2')!
    const t1 = board.objects.find((o) => o.id === 't1')!
    const tNote = board.objects.find((o) => o.id === 'tNote')!
    const f1 = board.frames.find((f) => f.id === 'f1')!
    const imgInfo = images.get('/tmp/hero.png')!

    const proposal = makeProposal([
      { n: 1, kind: 'add-frame', title: 'References', width: 500, height: 400, name: 'refs' },
      { n: 2, kind: 'add-text', words: '# Heading\n\nSome **bold** words', place: { in: '#refs' }, name: 'note1' },
      { n: 3, kind: 'add-text', note: 'Existing note.md', place: { below: '#note1' } },
      { n: 4, kind: 'add-image', asset: imgInfo.asset, sourceWidth: imgInfo.width, sourceHeight: imgInfo.height, caption: 'Hero', place: { beside: 'i1' } },
      { n: 5, kind: 'add-wire', from: 'f1', to: '#refs', arrow: true },
      { n: 6, kind: 'move', items: ['i2'], place: { in: 'f1' }, saw: { i2: positionSawOf(i2) }, outcome: { state: 'accepted', at: 1_765_000_010_000 } },
      { n: 7, kind: 'resize', item: f1.id, times: 1.5, saw: positionSawOf(f1), outcome: { state: 'rejected', at: 1_765_000_020_000 } },
      { n: 8, kind: 'words', item: t1.id, words: 'Pressing notes\nUpdated line', saw: markdownOfText(t1 as Extract<typeof t1, { type: 'text' }>) },
      { n: 9, kind: 'delete', item: tNote.id, saw: clone(tNote), sawNoteWords: notes.get('Liner draft.md')! },
      { n: 10, kind: 'caption', image: i1.id, words: 'New caption', saw: 'Blue sleeve' },
    ])

    const raw: unknown = JSON.parse(JSON.stringify(proposal))
    expect(parseProposal(raw)).toEqual(proposal)
  })

  it('A1: parseProposal returns null for non-objects, wrong version, bad header fields, bad reason or bad items', () => {
    const valid = makeProposal([{ n: 1, kind: 'add-text', words: 'Hello' }])
    const badInputs: Array<[string, unknown]> = [
      ['null', null],
      ['string', 'proposal'],
      ['array', []],
      ['wrong version', { ...valid, v: 2 }],
      ['missing id', { ...valid, id: '' }],
      ['missing board', { ...valid, board: '' }],
      ['wrong author kind', { ...valid, author: { kind: 'human', name: 'Mars' } }],
      ['empty author name', { ...valid, author: { kind: 'agent', name: '  ' } }],
      ['empty run', { ...valid, run: '' }],
      ['non-finite at', { ...valid, at: Number.NaN }],
      ['empty reason', { ...valid, reason: '   ' }],
      ['multiline reason', { ...valid, reason: 'Line 1\nLine 2' }],
      ['reason over 200 chars', { ...valid, reason: 'a'.repeat(201) }],
      ['empty items', { ...valid, items: [] }],
      ['more than 100 items', { ...valid, items: Array.from({ length: 101 }, (_, i) => ({ n: i + 1, kind: 'add-text', words: 'x' })) }],
      ['n starts at 0', { ...valid, items: [{ n: 0, kind: 'add-text', words: 'x' }] }],
      ['n skips a number', { ...valid, items: [{ n: 1, kind: 'add-text', words: 'a' }, { n: 3, kind: 'add-text', words: 'b' }] }],
      ['unknown item kind', { ...valid, items: [{ n: 1, kind: 'rotate', item: 'i1', angle: 90 }] }],
      ['add-text with neither words nor note', { ...valid, items: [{ n: 1, kind: 'add-text' }] }],
      ['add-text with both words and note', { ...valid, items: [{ n: 1, kind: 'add-text', words: 'a', note: 'a.md' }] }],
      ['add-image with zero sourceWidth', { ...valid, items: [{ n: 1, kind: 'add-image', asset: 'a.png', sourceWidth: 0, sourceHeight: 100 }] }],
      ['move missing saw', { ...valid, items: [{ n: 1, kind: 'move', items: ['i1'], place: { in: 'f1' } }] }],
      ['invalid outcome state', { ...valid, items: [{ n: 1, kind: 'add-text', words: 'a', outcome: { state: 'maybe', at: 1 } }] }],
      ['invalid outcome at', { ...valid, items: [{ n: 1, kind: 'add-text', words: 'a', outcome: { state: 'accepted', at: 'now' } }] }],
    ]
    for (const [label, bad] of badInputs) {
      expect(parseProposal(bad), label).toBeNull()
    }
  })

  it('A1: parseProposal accepts a reason of exactly 200 characters and 100 items', () => {
    const maxProposal: Proposal = makeProposal(
      Array.from({ length: 100 }, (_, i) => ({ n: i + 1, kind: 'add-text' as const, words: `Card ${i + 1}` })),
      { reason: 'r'.repeat(200) },
    )
    expect(parseProposal(JSON.parse(JSON.stringify(maxProposal)))).toEqual(maxProposal)
  })
})

// ---- A2 & A4: valid drafts for all nine kinds and target lookups ---------------------------

describe('A2/A4: reading valid drafts into stored proposal items', () => {
  it('A2: reads each of the nine kinds from a valid draft into its stored form with exact saw snapshots', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const tMissing = board.objects.find((o) => o.id === 'tMissing')!
    const tNote = board.objects.find((o) => o.id === 'tNote')!
    const b1 = board.objects.find((o) => o.id === 'b1')!
    const t1 = board.objects.find((o) => o.id === 't1') as TextRecord
    const f1 = board.frames.find((f) => f.id === 'f1')!

    // T15: one change per thing, so each row changes a different thing.
    const draft: DraftChange[] = [
      { kind: 'add-frame', title: 'New Spread', width: 520, height: 360, name: 'spread' },
      { kind: 'add-text', words: '## Idea\n\nCheck **paper** stock', place: { in: '#spread' }, name: 'idea' },
      { kind: 'add-text', note: 'Existing note.md', place: { below: '#idea' } },
      { kind: 'add-image', file: '/tmp/hero.png', caption: 'Front sleeve', place: { beside: 'i1' }, name: 'hero' },
      { kind: 'add-wire', from: 'f1', to: '#spread', arrow: true },
      { kind: 'move', items: ['tMissing'], place: { in: 'f1' } },
      { kind: 'resize', item: 'f1', times: 1.25 },
      { kind: 'resize', item: 'b1', width: 320 },
      { kind: 'words', item: 't1', words: 'Pressing notes\nUpdated sleeve weight' },
      { kind: 'delete', item: 'tNote' },
      { kind: 'caption', image: 'i1', words: 'Updated blue sleeve' },
      { kind: 'caption', image: 'i2', words: 'Brand new caption' },
    ]

    const res = readDraft(draft, ctx)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.items.map((it) => it.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(res.items[0]).toMatchObject({ n: 1, kind: 'add-frame', title: 'New Spread', width: 520, height: 360, name: 'spread' })
    expect(res.items[1]).toMatchObject({ n: 2, kind: 'add-text', words: '## Idea\n\nCheck **paper** stock', place: { in: '#spread' }, name: 'idea' })
    expect(res.items[2]).toMatchObject({ n: 3, kind: 'add-text', note: 'Existing note.md', place: { below: '#idea' } })
    expect(res.items[3]).toMatchObject({
      n: 4,
      kind: 'add-image',
      asset: 'hero-a1b2.png',
      sourceWidth: 1200,
      sourceHeight: 800,
      caption: 'Front sleeve',
      place: { beside: 'i1' },
      name: 'hero',
    })
    expect(res.items[4]).toMatchObject({ n: 5, kind: 'add-wire', from: 'f1', to: '#spread', arrow: true })
    expect(res.items[5]).toMatchObject({ n: 6, kind: 'move', items: ['tMissing'], place: { in: 'f1' }, saw: { tMissing: positionSawOf(tMissing) } })
    expect(res.items[6]).toMatchObject({ n: 7, kind: 'resize', item: 'f1', times: 1.25, saw: positionSawOf(f1) })
    expect(res.items[7]).toMatchObject({ n: 8, kind: 'resize', item: 'b1', width: 320, saw: positionSawOf(b1) })
    expect(res.items[8]).toMatchObject({ n: 9, kind: 'words', item: 't1', words: 'Pressing notes\nUpdated sleeve weight', saw: markdownOfText(t1) })
    expect(res.items[9]).toMatchObject({ n: 10, kind: 'delete', item: 'tNote', saw: tNote, sawNoteWords: notes.get('Liner draft.md') })
    expect(res.items[10]).toMatchObject({ n: 11, kind: 'caption', image: 'i1', words: 'Updated blue sleeve', saw: 'Blue sleeve' })
    expect(res.items[11]).toMatchObject({ n: 12, kind: 'caption', image: 'i2', words: 'Brand new caption', saw: null })

    // Every stored proposal built from readDraft passes strict parseProposal.
    expect(parseProposal(makeProposal(res.items))).not.toBeNull()
  })

  it('A2: words on a note card captures the note file words as saw', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const res = readDraft([{ kind: 'words', item: 'tNote', words: 'Liner draft\n\nRevised paragraph' }], ctx)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.items[0]).toMatchObject({
      n: 1,
      kind: 'words',
      item: 'tNote',
      words: 'Liner draft\n\nRevised paragraph',
      saw: notes.get('Liner draft.md'),
    })
  })

  it('A4: resolves targets by stored id, ^id, label code (any case), unique frame name (any case) and #name', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const draft: DraftChange[] = [
      { kind: 'add-frame', title: 'Drafts', name: 'drafts' },
      { kind: 'move', items: ['^tMissing'], place: { in: 'sleeves' } }, // ^id + frame name (lowercase)
      { kind: 'resize', item: 'k4', times: 1.2 }, // label code lowercase -> i1
      { kind: 'words', item: 'gq', words: 'Pressing notes\nEdited by code' }, // label code -> t1
      { kind: 'caption', image: 'M7', words: 'Back cover' }, // label code uppercase -> i2
      { kind: 'add-wire', from: 'F3', to: '#drafts' }, // frame code + #name
      { kind: 'add-text', words: 'Under K4', place: { below: 'k4' } }, // place ref by code
    ]
    const res = readDraft(draft, ctx)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.items[1]).toMatchObject({ kind: 'move', items: ['tMissing'], place: { in: 'f1' } })
    expect(res.items[2]).toMatchObject({ kind: 'resize', item: 'i1' })
    expect(res.items[3]).toMatchObject({ kind: 'words', item: 't1' })
    expect(res.items[4]).toMatchObject({ kind: 'caption', image: 'i2' })
    expect(res.items[5]).toMatchObject({ kind: 'add-wire', from: 'f1', to: '#drafts' })
    expect(res.items[6]).toMatchObject({ kind: 'add-text', place: { below: 'i1' } })
  })

  it('A4: target lookup precedence matches partOf (stored id wins over code, code wins over frame name)', () => {
    const board = makeBoard({
      frames: [
        makeFrame('fx', { name: 'M7', left: 0, top: 0 }),
        makeFrame('fy', { name: 'Other', code: 'M7', left: 500, top: 0 }),
      ],
      objects: [
        makeCompactText('K4', { text: 'By id' }),
        makeCompactText('t9', { text: 'By code', code: 'K4' }),
      ],
    })
    const res = readDraft(
      [
        { kind: 'words', item: 'K4', words: 'Updated by id' },
        { kind: 'move', items: ['t9'], place: { in: 'M7' } },
      ],
      makeDraftContext(board),
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.items[0]).toMatchObject({ kind: 'words', item: 'K4' })
    expect(res.items[1]).toMatchObject({ kind: 'move', items: ['t9'], place: { in: 'fy' } })
  })

  it('A3: readDraft never mutates the board or the draft input', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const boardSnap = clone(ctx.board)
    const draft: DraftChange[] = [{ kind: 'move', items: ['i2'], place: { in: 'f1' } }]
    const draftSnap = clone(draft)
    readDraft(draft, ctx)
    expect(ctx.board).toEqual(boardSnap)
    expect(draft).toEqual(draftSnap)
  })
})

// ---- A4: every refusal case ----------------------------------------------------------------

describe('A4: draft refusals', () => {
  it('A4: refuses a non-array or an empty draft (no changes)', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    for (const bad of [null, undefined, 'move', {}, []]) {
      const res = readDraft(bad, ctx)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.refusals.length).toBeGreaterThan(0)
    }
  })

  it('A4: refuses a draft with more than 100 changes', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const changes = Array.from({ length: 101 }, (_, i) => ({ kind: 'add-text', words: `Note ${i}` }))
    const res = readDraft(changes, ctx)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.refusals.length).toBeGreaterThan(0)
  })

  it('A4: refuses an unknown kind', () => {
    const { board, notes, images } = makeProposalBoard()
    const res = readDraft([{ kind: 'rotate', item: 'i1', angle: 45 }], makeDraftContext(board, notes, images))
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.refusals.length).toBeGreaterThan(0)
  })

  it('A4: refuses an unknown field on an otherwise valid item', () => {
    const { board, notes, images } = makeProposalBoard()
    const res = readDraft([{ kind: 'add-text', words: 'Hello', extraField: true }], makeDraftContext(board, notes, images))
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.refusals.length).toBeGreaterThan(0)
  })

  it('A4: refuses a target that is not on the board', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    for (const draft of [
      [{ kind: 'move', items: ['no-such-id'], place: { in: 'f1' } }],
      [{ kind: 'move', items: ['i2'], place: { in: 'no-such-frame' } }],
      [{ kind: 'resize', item: 'no-such-id', times: 1.5 }],
      [{ kind: 'words', item: 'no-such-id', words: 'hi' }],
      [{ kind: 'delete', item: 'no-such-id' }],
      [{ kind: 'caption', image: 'no-such-id', words: 'cap' }],
      [{ kind: 'add-wire', from: 'f1', to: 'no-such-frame' }],
      [{ kind: 'add-text', words: 'hi', place: { below: 'no-such-id' } }],
    ]) {
      const res = readDraft(draft, ctx)
      expect(res.ok, JSON.stringify(draft)).toBe(false)
      if (!res.ok) expect(res.refusals.length).toBeGreaterThan(0)
    }
  })

  it('A4: refuses a frame name that fits two frames', () => {
    const board = makeBoard({
      frames: [
        makeFrame('f1', { name: 'Sleeves', left: 0, top: 0 }),
        makeFrame('f2', { name: 'sleeves', left: 600, top: 0 }),
      ],
      objects: [makeImage('i1')],
    })
    const res = readDraft([{ kind: 'move', items: ['i1'], place: { in: 'Sleeves' } }], makeDraftContext(board))
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.refusals.length).toBeGreaterThan(0)
  })

  it('A4: refuses a locked target on move, resize, words, delete and caption', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    for (const draft of [
      [{ kind: 'move', items: ['iLocked'], place: { in: 'f1' } }],
      [{ kind: 'move', items: ['f3'], place: { beside: 'f1' } }],
      [{ kind: 'resize', item: 'iLocked', times: 1.5 }],
      [{ kind: 'resize', item: 'f3', times: 1.2 }],
      [{ kind: 'words', item: 'tLocked', words: 'Changed' }],
      [{ kind: 'delete', item: 'iLocked' }],
      [{ kind: 'delete', item: 'tLocked' }],
      [{ kind: 'caption', image: 'iLocked', words: 'New cap' }],
    ]) {
      const res = readDraft(draft, ctx)
      expect(res.ok, JSON.stringify(draft)).toBe(false)
      if (!res.ok) expect(res.refusals.length).toBeGreaterThan(0)
    }
  })

  it('A4: refuses caption when the image’s existing caption is locked', () => {
    const board = makeBoard({
      objects: [makeImage('i1'), makeCaption('c1', 'i1', { locked: true })],
    })
    const res = readDraft([{ kind: 'caption', image: 'i1', words: 'Changed' }], makeDraftContext(board))
    expect(res.ok).toBe(false)
  })

  it('A4: refuses move of a caption alone with exact sentence', () => {
    const { board, notes, images } = makeProposalBoard()
    const res = readDraft([{ kind: 'move', items: ['c1'], place: { in: 'f2' } }], makeDraftContext(board, notes, images))
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.refusals.some((r) => r.includes('A caption moves with its picture.'))).toBe(true)
    }
  })

  it('A4: refuses resize of a caption', () => {
    const { board, notes, images } = makeProposalBoard()
    const res = readDraft([{ kind: 'resize', item: 'c1', times: 1.5 }], makeDraftContext(board, notes, images))
    expect(res.ok).toBe(false)
  })

  it('A4: refuses resize outside 0.1..10 or past editor size limits (MIN_FONT_SIZE, MAX_FONT_SIZE, MIN_FRAME_SIZE)', () => {
    const board = makeBoard({
      frames: [makeFrame('f1', { width: 100, height: 100 })],
      objects: [
        makeCompactText('tSmall', { fontSize: 10 }),
        makeCompactText('tBig', { fontSize: 200 }),
        makeImage('i1', { sourceWidth: 400, sourceHeight: 300 }),
      ],
    })
    const ctx = makeDraftContext(board)
    for (const draft of [
      [{ kind: 'resize', item: 'i1', times: 0.05 }], // < 0.1
      [{ kind: 'resize', item: 'i1', times: 12 }], // > 10
      [{ kind: 'resize', item: 'tSmall', times: (MIN_FONT_SIZE - 1) / 10 }], // fontSize < MIN_FONT_SIZE
      [{ kind: 'resize', item: 'tBig', times: (MAX_FONT_SIZE + 10) / 200 }], // fontSize > MAX_FONT_SIZE
      [{ kind: 'resize', item: 'f1', times: (MIN_FRAME_SIZE - 4) / 100 }], // frame < MIN_FRAME_SIZE
      [{ kind: 'resize', item: 'f1', width: MIN_FRAME_SIZE - 4 }], // frame width < MIN_FRAME_SIZE
      [{ kind: 'resize', item: 'i1', times: 2, width: 200 }], // both times and width
      [{ kind: 'resize', item: 'i1' }], // neither times nor width
    ]) {
      const res = readDraft(draft, ctx)
      expect(res.ok, JSON.stringify(draft)).toBe(false)
    }
  })

  it('A4: refuses words on something that is not a text (image or frame)', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    expect(readDraft([{ kind: 'words', item: 'i1', words: 'Nope' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'words', item: 'f1', words: 'Nope' }], ctx).ok).toBe(false)
  })

  it('A4/P12: refuses words on a missing note with the missing-file sentence', () => {
    const { board, notes, images } = makeProposalBoard()
    const res = readDraft([{ kind: 'words', item: 'tMissing', words: 'Try edit' }], makeDraftContext(board, notes, images))
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.refusals.some((r) => r.includes('Missing note.md is missing, so its words cannot be changed.'))).toBe(true)
    }
  })

  it('A4: refuses words over MAX_TEXT_LENGTH on both words and add-text', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const huge = 'x'.repeat(MAX_TEXT_LENGTH + 1)
    expect(readDraft([{ kind: 'words', item: 't1', words: huge }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'add-text', words: huge }], ctx).ok).toBe(false)
  })

  it('A4: refuses delete of a frame or a wire', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    expect(readDraft([{ kind: 'delete', item: 'f1' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'delete', item: 'w1' }], ctx).ok).toBe(false)
  })

  it('A4: refuses caption on something that is not an image (text or frame)', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    expect(readDraft([{ kind: 'caption', image: 't1', words: 'Nope' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'caption', image: 'f1', words: 'Nope' }], ctx).ok).toBe(false)
  })

  it('A4: refuses a wire joining a frame to itself or one that already exists', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    // Self-wire (by id and by code + name pointing to the same frame)
    expect(readDraft([{ kind: 'add-wire', from: 'f1', to: 'f1' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'add-wire', from: 'F3', to: 'Sleeves' }], ctx).ok).toBe(false)
    // Already exists (w1 joins f1 -> f2)
    expect(readDraft([{ kind: 'add-wire', from: 'f1', to: 'f2' }], ctx).ok).toBe(false)
    // Non-frame endpoint
    expect(readDraft([{ kind: 'add-wire', from: 'f1', to: 'i1' }], ctx).ok).toBe(false)
  })

  it('A4: refuses add-image whose file is missing from ctx.images or has invalid dimensions', () => {
    const { board, notes, images } = makeProposalBoard()
    const badImages = new Map(images)
    badImages.set('/tmp/broken.png', { asset: 'broken.png', width: 0, height: 100 })
    const ctx = makeDraftContext(board, notes, badImages)
    expect(readDraft([{ kind: 'add-image', file: '/tmp/not-uploaded.png' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'add-image', file: '/tmp/broken.png' }], ctx).ok).toBe(false)
  })

  it('A4: refuses add-text with a missing or invalid note file, or with both/neither words and note', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    expect(readDraft([{ kind: 'add-text', note: 'Does not exist.md' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'add-text', note: '../secret.md' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'add-text', words: 'a', note: 'Existing note.md' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'add-text' }], ctx).ok).toBe(false)
  })

  it('A4: refuses unknown #name, forward #name reference, or non-frame in place.in', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    // Unknown #name
    expect(readDraft([{ kind: 'add-text', words: 'hi', place: { in: '#ghost' } }], ctx).ok).toBe(false)
    // Forward reference (#later is added by item 2, referenced by item 1)
    expect(
      readDraft(
        [
          { kind: 'add-text', words: 'hi', place: { in: '#later' } },
          { kind: 'add-frame', title: 'Later', name: 'later' },
        ],
        ctx,
      ).ok,
    ).toBe(false)
    // Non-frame in place.in
    expect(readDraft([{ kind: 'add-text', words: 'hi', place: { in: 'i1' } }], ctx).ok).toBe(false)
    expect(
      readDraft(
        [
          { kind: 'add-text', words: 'card', name: 'c' },
          { kind: 'add-text', words: 'inside card', place: { in: '#c' } },
        ],
        ctx,
      ).ok,
    ).toBe(false)
  })

  it('A4: one bad item refuses the whole proposal and names every bad item', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const res = readDraft(
      [
        { kind: 'add-text', words: 'Valid first' }, // item 1: ok
        { kind: 'delete', item: 'f1' }, // item 2: bad (cannot delete frame)
        { kind: 'caption', image: 'i2', words: 'Valid third' }, // item 3: ok
        { kind: 'words', item: 'i1', words: 'Not a text' }, // item 4: bad (image is not text)
        { kind: 'move', items: ['c1'], place: { in: 'f2' } }, // item 5: bad (caption alone)
      ],
      ctx,
    )
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.refusals.length).toBeGreaterThanOrEqual(3)
    const joined = res.refusals.join('\n')
    expect(joined).toContain('2')
    expect(joined).toContain('4')
    expect(joined).toContain('5')
    expect(joined).toContain('A caption moves with its picture.')
  })
})

// ---- T1–T5: settled by the tests of Step 7a; never throwing on rubbish ---------------------

describe('T1–T5: labels, image files, made, image refusals and "after"', () => {
  it('T1: readDraft keeps the name of every existing thing an item refers to, as it was when the proposal arrived', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft(
      [
        { kind: 'move', items: ['i1', 'GQ'], place: { below: 'b1' } },
        { kind: 'add-text', words: 'Inside', place: { in: 'Sleeves' } },
        { kind: 'delete', item: 'tNote' },
        { kind: 'add-wire', from: 'f2', to: 'f1' },
        { kind: 'caption', image: 'i2', words: 'New words' },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.items[0]!.labels).toEqual({
      i1: '“Blue sleeve” (K4)',
      t1: '“Pressing notes” (GQ)',
      b1: '“First point” (R6)',
    })
    expect(read.items[1]!.labels).toEqual({ f1: '“Sleeves” (F3)' })
    expect(read.items[2]!.labels).toEqual({ tNote: '“Liner draft” (N3)' })
    expect(read.items[3]!.labels).toEqual({ f2: '“Notes” (F4)', f1: '“Sleeves” (F3)' })
    expect(read.items[4]!.labels).toEqual({ i2: 'back.jpg (M7)' })
  })

  it('T1: an addition placed beside a #name of this draft keeps no label for it', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft(
      [
        { kind: 'add-frame', title: 'Moodboard', name: 'mood' },
        { kind: 'add-text', words: 'Inside', place: { in: '#mood' } },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.items[1]!.labels).toBeUndefined()
  })

  it('T2: with DraftContext.imageFiles, an uncaptioned image is labelled by its file; without it, by its asset id', () => {
    const { board, notes, images } = makeProposalBoard()
    const draft: DraftChange[] = [{ kind: 'delete', item: 'i2' }]
    const files = new Map<string, string | null>([['back.jpg', 'Back cover.jpg']])
    const withFiles = readDraft(draft, makeDraftContext(board, notes, images, files))
    const without = readDraft(draft, makeDraftContext(board, notes, images))
    expect(withFiles.ok && withFiles.items[0]!.labels).toEqual({ i2: 'Back cover.jpg (M7)' })
    expect(without.ok && without.items[0]!.labels).toEqual({ i2: 'back.jpg (M7)' })
  })

  it('T3: parseProposal accepts made only on an accepted add-text, add-image or add-frame', () => {
    const base = (item: Record<string, unknown>) => JSON.parse(JSON.stringify(makeProposal([item as never]))) as unknown
    const at = 1_765_000_000_500
    expect(parseProposal(base({ n: 1, kind: 'add-text', words: 'Hi', outcome: { state: 'accepted', at, made: 'x1' } }))?.items[0]!.outcome).toEqual({
      state: 'accepted',
      at,
      made: 'x1',
    })
    expect(parseProposal(base({ n: 1, kind: 'add-frame', title: 'F', outcome: { state: 'accepted', at, made: 'fx' } }))).not.toBeNull()
    expect(
      parseProposal(base({ n: 1, kind: 'add-image', asset: 'a.png', sourceWidth: 10, sourceHeight: 10, outcome: { state: 'accepted', at, made: 'ix' } })),
    ).not.toBeNull()
    // Not on a rejected addition, not on a change to an existing thing, never empty or a non-string
    expect(parseProposal(base({ n: 1, kind: 'add-text', words: 'Hi', outcome: { state: 'rejected', at, made: 'x1' } }))).toBeNull()
    expect(parseProposal(base({ n: 1, kind: 'delete', item: 'i2', saw: {}, outcome: { state: 'accepted', at, made: 'x1' } }))).toBeNull()
    expect(parseProposal(base({ n: 1, kind: 'add-wire', from: 'f1', to: 'f2', outcome: { state: 'accepted', at, made: 'w9' } }))).toBeNull()
    expect(parseProposal(base({ n: 1, kind: 'add-text', words: 'Hi', outcome: { state: 'accepted', at, made: '' } }))).toBeNull()
    expect(parseProposal(base({ n: 1, kind: 'add-text', words: 'Hi', outcome: { state: 'accepted', at, made: 7 } }))).toBeNull()
  })

  it('T4: an image the server refuses joins the other refusals, so one answer names every bad item', () => {
    const { board, notes } = makeProposalBoard()
    const images = new Map<string, DraftImage>([
      ['/tmp/huge.tiff', { refusal: 'huge.tiff is not a kind of picture Yuriful can add.' }],
      ['/tmp/ok.png', { asset: 'ok-1.png', width: 100, height: 100 }],
    ])
    const read = readDraft(
      [
        { kind: 'add-image', file: '/tmp/ok.png' },
        { kind: 'add-image', file: '/tmp/huge.tiff' },
        { kind: 'delete', item: 'ZZ' },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.refusals).toHaveLength(2)
    expect(read.refusals[0]).toBe('Change 2: huge.tiff is not a kind of picture Yuriful can add.')
    expect(read.refusals[1]).toMatch(/^Change 3: /)
  })

  it('T5: readDraft refuses "after X" when X is not in the frame, naming both', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const refused = readDraft([{ kind: 'add-text', words: 'Late', place: { in: 'f2', after: 'K4' } }], ctx)
    expect(refused).toEqual({ ok: false, refusals: ['Change 1: “Blue sleeve” (K4) is not in “Notes” (F4).'] })
    const kept = readDraft([{ kind: 'add-text', words: 'Late', place: { in: 'f1', after: 'K4' } }], ctx)
    expect(kept.ok && kept.items[0]).toMatchObject({ place: { in: 'f1', after: 'i1' } })
  })
})

describe('Never throws: readDraft and parseProposal on rubbish (seeded)', () => {
  it('readDraft and parseProposal return a refusal or null, and never throw, on 600 seeded rubbish inputs', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const good = readDraft(
      [
        { kind: 'add-frame', title: 'Moodboard', name: 'mood' },
        { kind: 'add-text', words: 'Hi', place: { in: '#mood' } },
        { kind: 'move', items: ['i1'], place: { beside: 'b1' } },
        { kind: 'delete', item: 'tNote' },
        { kind: 'caption', image: 'i2', words: 'x' },
      ],
      ctx,
    )
    if (!good.ok) throw new Error(good.refusals.join('; '))
    const proposal = makeProposal(good.items)
    const fixed: unknown[] = [
      null,
      undefined,
      [],
      [[]],
      [[[null]]],
      [null],
      {},
      'items',
      JSON.parse('{"__proto__":{"polluted":true},"kind":"add-text","words":"x"}'),
      [JSON.parse('{"__proto__":{"polluted":true},"kind":"add-text","words":"x"}')],
      [JSON.parse('{"kind":"move","items":["i1"],"place":{"__proto__":{"in":"f1"}}}')],
      [{ kind: 'constructor' }],
      [{ kind: 'add-text', words: 'x', constructor: 1 }],
    ]
    for (const v of fixed) {
      expect(() => readDraft(v, ctx)).not.toThrow()
      expect(readDraft(v, ctx).ok).toBe(false)
      expect(() => parseProposal(v)).not.toThrow()
      expect(parseProposal(v)).toBeNull()
    }
    const asJson = JSON.parse(JSON.stringify(proposal)) as unknown
    for (let seed = 1; seed <= 300; seed++) {
      const rng = createRng(seed + 70_000)
      const a = rubbish(rng)
      const b = withRubbishAt(rng, asJson)
      const c = withRubbishAt(rng, JSON.parse(JSON.stringify(proposal.items.map(() => ({ kind: 'add-text', words: 'x' })))))
      for (const v of [a, c]) {
        expect(() => readDraft(v, ctx), `seed=${seed}`).not.toThrow()
        const r = readDraft(v, ctx)
        if (!r.ok) for (const s of r.refusals) expect(typeof s, `seed=${seed}`).toBe('string')
      }
      for (const v of [a, b]) {
        expect(() => parseProposal(v), `seed=${seed}`).not.toThrow()
        const p = parseProposal(v)
        // Anything parseProposal accepts is a proposal it would accept again unchanged
        if (p) expect(parseProposal(JSON.parse(JSON.stringify(p))), `seed=${seed}`).toEqual(p)
      }
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

// ---- Fix round: F7 size limits, F8 wires -----------------------------------------------------

describe('F7/F8: the editor’s size limits, and wires', () => {
  const one = (board: Parameters<typeof makeDraftContext>[0], change: DraftChange) => readDraft([change], makeDraftContext(board))

  it('F7: a frame’s sides are at least MIN_FRAME_SIZE, by times and by width, at the boundary', () => {
    const board = makeBoard({ frames: [makeFrame('f', { name: 'Wide', left: 0, top: 0, width: 100, height: 50 })] })
    expect(one(board, { kind: 'resize', item: 'f', times: MIN_FRAME_SIZE / 50 }).ok).toBe(true)
    expect(one(board, { kind: 'resize', item: 'f', times: (MIN_FRAME_SIZE - 0.5) / 50 })).toEqual({
      ok: false,
      refusals: [`Change 1: “Wide” cannot be made that small: a frame's sides are at least ${MIN_FRAME_SIZE}.`],
    })
    expect(one(board, { kind: 'resize', item: 'f', width: 2 * MIN_FRAME_SIZE }).ok).toBe(true) // height 24
    expect(one(board, { kind: 'resize', item: 'f', width: 2 * MIN_FRAME_SIZE - 1 })).toEqual({
      ok: false,
      refusals: [`Change 1: “Wide” cannot be made that small: a frame's sides are at least ${MIN_FRAME_SIZE}.`],
    })
  })

  it('F7: a text’s size stays from MIN_FONT_SIZE to MAX_FONT_SIZE and its width holds a word, at each boundary', () => {
    const t = makeCompactText('t', { text: 'Words', fontSize: 20, width: 240 })
    const big = makeCompactText('big', { text: 'Big', fontSize: 40, width: 240, left: 600 })
    const board = makeBoard({ objects: [t, big] })
    expect(one(board, { kind: 'resize', item: 't', times: MIN_FONT_SIZE / 20 }).ok).toBe(true)
    expect(one(board, { kind: 'resize', item: 't', times: (MIN_FONT_SIZE - 0.2) / 20 })).toEqual({
      ok: false,
      refusals: [`Change 1: “Words” cannot be made that small: text is at least ${MIN_FONT_SIZE} in size.`],
    })
    expect(one(board, { kind: 'resize', item: 'big', times: MAX_FONT_SIZE / 40 }).ok).toBe(true)
    const bigger = makeBoard({ objects: [{ ...big, fontSize: 41 }] })
    expect(one(bigger, { kind: 'resize', item: 'big', times: 10 })).toEqual({
      ok: false,
      refusals: [`Change 1: “Big” cannot be made that large: text is at most ${MAX_FONT_SIZE} in size.`],
    })
    const least = 20 + 2 * paperPad(t).x
    expect(one(board, { kind: 'resize', item: 't', width: least }).ok).toBe(true)
    expect(one(board, { kind: 'resize', item: 't', width: least - 0.5 })).toEqual({
      ok: false,
      refusals: [`Change 1: “Words” cannot be made that narrow: it needs at least ${least} for a word.`],
    })
  })

  it('F7: a picture is refused a size the board could not keep; the editor has no other limit for pictures', () => {
    const board = makeBoard({ objects: [makeImage('im', { sourceWidth: 300, sourceHeight: 200 })] })
    expect(one(board, { kind: 'resize', item: 'im', width: 5e-324 })).toEqual({
      ok: false,
      refusals: ['Change 1: asset-im cannot be made that small: a picture that small could not be saved.'],
    })
    expect(one(board, { kind: 'resize', item: 'im', width: 1 }).ok).toBe(true)
    expect(one(board, { kind: 'resize', item: 'im', times: 0.1 }).ok).toBe(true)
    expect(one(board, { kind: 'resize', item: 'im', width: 1_000_000 }).ok).toBe(true)
  })

  it('F8: a change aimed at a wire says what a wire cannot do', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const cases: Array<[DraftChange, string]> = [
      [{ kind: 'delete', item: 'w1' }, 'A wire cannot be deleted in a proposal.'],
      [{ kind: 'move', items: ['w1'], place: { in: 'f1' } }, 'A wire cannot be moved in a proposal.'],
      [{ kind: 'resize', item: 'w1', times: 2 }, 'A wire cannot be resized in a proposal.'],
      [{ kind: 'words', item: 'w1', words: 'Hello' }, 'A wire has no words.'],
      [{ kind: 'caption', image: 'w1', words: 'Hello' }, 'A wire cannot have a caption.'],
      [{ kind: 'add-text', words: 'Hello', place: { below: 'w1' } }, 'Nothing can be placed against a wire.'],
      [{ kind: 'add-text', words: 'Hello', place: { in: 'w1' } }, 'A wire is not a frame.'],
      [{ kind: 'add-wire', from: 'w1', to: 'f1' }, 'A wire is not a frame.'],
    ]
    for (const [change, sentence] of cases) {
      expect(readDraft([change], ctx), change.kind).toEqual({ ok: false, refusals: [`Change 1: ${sentence}`] })
    }
  })
})

// ---- S1 (T15): one change per thing ----------------------------------------------------------

describe('S1/T15: a proposal changes a thing once', () => {
  const ctxOf = () => {
    const { board, notes, images } = makeProposalBoard()
    return makeDraftContext(board, notes, images)
  }
  const refusals = (draft: DraftChange[]) => {
    const res = readDraft(draft, ctxOf())
    return res.ok ? [] : res.refusals
  }
  const accepted = (draft: DraftChange[]) => {
    const res = readDraft(draft, ctxOf())
    expect(res.ok ? [] : res.refusals, JSON.stringify(draft)).toEqual([])
  }
  const ONCE = 'One proposal changes a thing once.'

  it('T15a: two rows on one thing are refused, the later naming the earlier; a picture and its caption are one thing', () => {
    expect(refusals([
      { kind: 'move', items: ['t1'], place: { below: 'i2' } },
      { kind: 'words', item: 't1', words: 'Pressing notes' },
    ])).toEqual([`Change 2: “Pressing notes” (GQ) is already changed by change 1. ${ONCE}`])
    expect(refusals([
      { kind: 'delete', item: 'i1' },
      { kind: 'caption', image: 'i1', words: 'Green sleeve' },
    ])).toEqual([`Change 2: “Blue sleeve” (K4) is already changed by change 1. ${ONCE}`])
    expect(refusals([
      { kind: 'words', item: 'c1', words: 'Green sleeve' },
      { kind: 'resize', item: 'i1', times: 2 },
    ])).toEqual([`Change 2: “Blue sleeve” (K4) is already changed by change 1. ${ONCE}`])
    expect(refusals([
      { kind: 'caption', image: 'i1', words: 'One' },
      { kind: 'add-text', words: 'Between' },
      { kind: 'caption', image: 'i1', words: 'Two' },
    ])).toEqual([`Change 3: “Blue sleeve” (K4) is already changed by change 1. ${ONCE}`])
    expect(refusals([
      { kind: 'resize', item: 'i1', times: 2 },
      { kind: 'resize', item: 'i1', times: 0.5 },
      { kind: 'move', items: ['i2', 'i1'], place: { in: 'f2' } },
    ])).toEqual([`Change 2: “Blue sleeve” (K4) is already changed by change 1. ${ONCE}`, `Change 3: “Blue sleeve” (K4) is already changed by change 1. ${ONCE}`])
  })

  it('T15b: a thing moved while its frame is moved, in one row or in two, is refused on the row that moves the thing', () => {
    expect(refusals([{ kind: 'move', items: ['f1', 'i1'], place: { beside: 'i2' } }])).toEqual(['Change 1: “Blue sleeve” (K4) is in “Sleeves” (F3) and moves with it.'])
    expect(refusals([
      { kind: 'move', items: ['i1'], place: { below: 'i2' } },
      { kind: 'move', items: ['f1'], place: { beside: 'f2' } },
    ])).toEqual(['Change 1: “Blue sleeve” (K4) is in “Sleeves” (F3) and moves with it.'])
    expect(refusals([
      { kind: 'move', items: ['f1'], place: { beside: 'f2' } },
      { kind: 'move', items: ['b1', 'i2'], place: { below: 't1' } },
    ])).toEqual(['Change 2: “First point” (R6) is in “Sleeves” (F3) and moves with it.'])
  })

  it('T15c: a row placed against, or wired to, a thing another row deletes is refused, before or after the delete', () => {
    expect(refusals([
      { kind: 'delete', item: 'i2' },
      { kind: 'add-text', words: 'Under it', place: { below: 'i2' } },
    ])).toEqual(['Change 2: back.jpg (M7) is deleted by change 1.'])
    expect(refusals([
      { kind: 'move', items: ['t1'], place: { beside: 'i2' } },
      { kind: 'delete', item: 'i2' },
    ])).toEqual(['Change 1: back.jpg (M7) is deleted by change 2.'])
    expect(refusals([
      { kind: 'add-text', words: 'After it', place: { in: 'f1', after: 'b1' } },
      { kind: 'delete', item: 'b1' },
    ])).toEqual(['Change 1: “First point” (R6) is deleted by change 2.'])
    // The caption goes with its picture, so it is deleted too.
    expect(refusals([
      { kind: 'delete', item: 'i1' },
      { kind: 'add-image', file: '/tmp/hero.png', place: { below: 'c1' } },
    ])).toEqual(['Change 2: “Blue sleeve” (C7) is deleted by change 1.'])
  })

  it('T15: referring to a thing another row changes without deleting it, wires to moved or resized frames, shared places and #name chains are accepted', () => {
    accepted([
      { kind: 'resize', item: 'i1', times: 2 },
      { kind: 'add-text', words: 'Below the bigger sleeve', place: { below: 'i1' } },
    ])
    accepted([
      { kind: 'move', items: ['f1'], place: { beside: 'f2' } },
      { kind: 'add-wire', from: 'f2', to: 'f1' },
      { kind: 'resize', item: 'f2', times: 1.5 },
    ])
    accepted([
      { kind: 'add-text', words: 'One', place: { below: 'i2' } },
      { kind: 'add-text', words: 'Two', place: { below: 'i2' } },
      { kind: 'add-image', file: '/tmp/square.jpg', place: { below: 'i2' } },
    ])
    accepted([
      { kind: 'add-frame', title: 'Refs', name: 'refs' },
      { kind: 'add-text', words: 'First', place: { in: '#refs' }, name: 'first' },
      { kind: 'add-text', words: 'Second', place: { below: '#first' }, name: 'second' },
      { kind: 'add-text', words: 'Third', place: { in: '#refs', after: '#first' } },
      { kind: 'add-text', words: 'Fourth', place: { beside: '#second' } },
    ])
    // Moving a frame with a change to something inside it
    accepted([
      { kind: 'move', items: ['f1'], place: { beside: 'f2' } },
      { kind: 'words', item: 'b1', words: '- First point\n- Third' },
      { kind: 'caption', image: 'i1', words: 'Green sleeve' },
    ])
    accepted([{ kind: 'move', items: ['f1'], place: { beside: 'f2' } }, { kind: 'delete', item: 'i1' }])
    accepted([{ kind: 'resize', item: 'b1', times: 1.2 }, { kind: 'move', items: ['f1'], place: { beside: 'f2' } }])
  })

  it('T15: the six examples the owner was shown', () => {
    // (1) move card A + words on card B
    accepted([{ kind: 'move', items: ['b1'], place: { below: 'i2' } }, { kind: 'words', item: 't1', words: 'Pressing notes' }])
    // (2) add a frame, three cards in it, a wire from it
    accepted([
      { kind: 'add-frame', title: 'Tracklist', name: 'tl' },
      { kind: 'add-text', words: 'Side A', place: { in: '#tl' } },
      { kind: 'add-text', words: 'Side B', place: { in: '#tl' } },
      { kind: 'add-text', words: 'Credits', place: { in: '#tl' } },
      { kind: 'add-wire', from: '#tl', to: 'f2' },
    ])
    // (3) add a card below picture K + resize K
    accepted([{ kind: 'add-text', words: 'Note on K4', place: { below: 'i1' } }, { kind: 'resize', item: 'i1', times: 1.5 }])
    // (4) move card A + words on card A
    expect(refusals([{ kind: 'move', items: ['t1'], place: { below: 'i2' } }, { kind: 'words', item: 't1', words: 'Pressing notes' }])).toEqual([
      `Change 2: “Pressing notes” (GQ) is already changed by change 1. ${ONCE}`,
    ])
    // (5) delete picture K + change K's caption
    expect(refusals([{ kind: 'delete', item: 'i1' }, { kind: 'words', item: 'c1', words: 'Green sleeve' }])).toEqual([
      `Change 2: “Blue sleeve” (K4) is already changed by change 1. ${ONCE}`,
    ])
    // (6) move frame F and picture K which is in F
    expect(refusals([{ kind: 'move', items: ['f1'], place: { beside: 'f2' } }, { kind: 'move', items: ['i1'], place: { below: 'i2' } }])).toEqual([
      'Change 2: “Blue sleeve” (K4) is in “Sleeves” (F3) and moves with it.',
    ])
  })

  it('A4/T15: every bad row is named in one answer, with the rows refused for other reasons', () => {
    expect(refusals([
      { kind: 'delete', item: 'i2' }, // 1: ok
      { kind: 'words', item: 't1', words: 'Pressing notes' }, // 2: ok
      { kind: 'resize', item: 't1', times: 1.2 }, // 3: (a)
      { kind: 'delete', item: 'f1' }, // 4: refused on its own
      { kind: 'add-text', words: 'Under', place: { beside: 'i2' } }, // 5: (c)
      { kind: 'move', items: ['f1'], place: { beside: 'f2' } }, // 6: ok
      { kind: 'move', items: ['b1'], place: { below: 't1' } }, // 7: (b)
    ])).toEqual([
      `Change 3: “Pressing notes” (GQ) is already changed by change 2. ${ONCE}`,
      'Change 4: A frame cannot be deleted in a proposal.',
      'Change 5: back.jpg (M7) is deleted by change 1.',
      'Change 7: “First point” (R6) is in “Sleeves” (F3) and moves with it.',
    ])
  })

  it('T15: parseProposal returns null for a stored proposal that changes a thing twice or refers to a thing it deletes', () => {
    const { board } = makeProposalBoard()
    const rec = (id: string) => clone([...board.frames, ...board.objects].find((x) => x.id === id)!)
    const t1 = rec('t1') as TextRecord
    const i2 = rec('i2') as ObjectRecord
    const i1 = rec('i1') as ObjectRecord
    const c1 = rec('c1') as TextRecord
    const words = { kind: 'words' as const, item: 't1', words: 'Hello', saw: markdownOfText(t1) }
    const twice = makeProposal([
      { n: 1, ...words },
      { n: 2, kind: 'resize', item: 't1', times: 1.2, saw: positionSawOf(t1) },
    ])
    expect(parseProposal(JSON.parse(JSON.stringify(twice)))).toBeNull()
    const againstDeleted = makeProposal([
      { n: 1, kind: 'delete', item: 'i2', saw: i2, sawCaption: null },
      { n: 2, kind: 'add-text', words: 'Under', place: { below: 'i2' } },
    ])
    expect(parseProposal(JSON.parse(JSON.stringify(againstDeleted)))).toBeNull()
    // The delete stores the caption it saw, so a later row on that caption is the same thing.
    const onDeletedCaption = makeProposal([
      { n: 1, kind: 'delete', item: 'i1', saw: i1, sawCaption: c1 },
      { n: 2, kind: 'words', item: 'c1', words: 'Green', saw: markdownOfText(c1) },
    ])
    expect(parseProposal(JSON.parse(JSON.stringify(onDeletedCaption)))).toBeNull()
    const fine = makeProposal([
      { n: 1, ...words },
      { n: 2, kind: 'add-text', words: 'Under', place: { below: 't1' } },
    ])
    expect(parseProposal(JSON.parse(JSON.stringify(fine)))).toEqual(fine)
  })
})

describe('S1/T15 over generated drafts (seeded)', () => {
  const images = new Map([['/tmp/a.png', { asset: 'a-1234.png', width: 800, height: 600 }]])

  it('T15: every generated valid draft is accepted, with and without rows that refer to things other rows change (200 seeds)', () => {
    let referring = 0
    for (let seed = 1; seed <= 200; seed++) {
      const board = generateSequence(seed, 4).steps.at(-1)!.after
      for (const overlap of [false, true]) {
        const draft = generateValidDraft(createRng(seed + 70_000), board, images, { overlap })
        const res = readDraft(draft, makeDraftContext(board, new Map(), images))
        expect(res.ok ? [] : res.refusals, `seed=${seed} overlap=${overlap}`).toEqual([])
        if (!res.ok || !overlap) continue
        const changed = new Set(res.items.flatMap((it) => (it.kind === 'move' ? it.items : it.kind === 'resize' || it.kind === 'words' ? [it.item] : it.kind === 'caption' ? [it.image] : [])))
        const against = res.items.flatMap((it) => ('place' in it && it.place ? Object.values(it.place) : it.kind === 'add-wire' ? [it.from, it.to] : []))
        if (against.some((id) => changed.has(id as string))) referring++
      }
    }
    expect(referring, 'overlap drafts that refer to a thing another row changes').toBeGreaterThan(100)
  })

  it('T15: every generated draft that breaks T15 is refused, naming exactly the rows that break it (300 seeds)', () => {
    let made = 0
    for (let seed = 1; seed <= 300; seed++) {
      const board = generateSequence(seed, 4).steps.at(-1)!.after
      const broken = generateT15BreakingDraft(createRng(seed + 80_000), board, images)
      if (!broken) continue
      made++
      const res = readDraft(broken.draft, makeDraftContext(board, new Map(), images))
      expect(res.ok, `seed=${seed}`).toBe(false)
      if (res.ok) continue
      const named = res.refusals.map((r) => Number(/^Change (\d+):/.exec(r)![1]))
      expect(named, `seed=${seed}: ${res.refusals.join(' | ')}`).toEqual(broken.offending)
    }
    expect(made).toBeGreaterThan(200)
  })
})

describe('N4.5: the sentences of a note the board shows, or a note added twice', () => {
  // Holds N4.5 as built: the second change adding a note names the change that adds it first; the first change stands.
  it('names the change that adds the note first, and refuses only the second', () => {
    const { board, notes, images } = makeProposalBoard()
    const res = readDraft(
      [
        { kind: 'add-text', note: 'Existing note.md' },
        { kind: 'add-text', words: 'Between' },
        { kind: 'add-text', note: 'Existing note.md' },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(res).toEqual({ ok: false, refusals: ['Change 3: Existing note.md is added by change 1.'] })
  })

  it('a note the board shows is refused with the sentence the proposals use', () => {
    const { board, notes, images } = makeProposalBoard()
    expect(readDraft([{ kind: 'add-text', note: 'Liner draft.md' }], makeDraftContext(board, notes, images))).toEqual({ ok: false, refusals: ['Change 1: Liner draft.md is already on this board.'] })
  })
})
