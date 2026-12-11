/**
 * Rule tests for Step 7a accepting resolved items and A5 Markdown line preservation
 * (docs/agent-canvas-slice-7-plan.md, rules A3, A5, A18, A20, A24, A26). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import { parseDoc, serializeDoc, valuesEqual } from '../doc.ts'
import { blocksToNoteDoc, noteDocToBlocks, readNoteMarkdown, writeNoteMarkdown } from '../notes/index.ts'
import type { BoardState } from '../ops.ts'
import {
  assertValidBoard,
  boardStateEqual,
  clone,
  createRng,
  generateSequence,
  makeBlocksText,
  makeBoard,
  makeCaption,
  makeCompactText,
  makeFrame,
  makeImage,
  toBoardDoc,
} from '../opsRules.testkit.ts'
import { blocksOfText, blocksToMarkdown } from '../reading/blocksToMarkdown.ts'
import { lcsStringMatches } from '../notes/noteMerge.ts'
import { withBlocks } from '../textDoc.ts'
import type { ImageRecord, TextRecord } from '../types.ts'
import type { Rect } from '../viewport.ts'
import { acceptRows } from './accept.ts'
import { parseProposal, readDraft } from './draft.ts'
import {
  PLACE_GAP,
  placeAnywhere,
  placeBelow,
  placeBeside,
  placeInFrame,
  resolveItems,
  wireEdges,
} from './placement.ts'
import {
  generateValidDraft,
  makeDraftContext,
  makeIdGen,
  makeProposal,
  makeProposalBoard,
  makeSizer,
  markdownOfText,
  rectOf,
} from './proposals.testkit.ts'
import { nameOf, statusOf } from './status.ts'
import { additionNamed, captionOfImage as captionOf, findRecord, referencesOf } from './shared.ts'
import { ownerAfterManipulation } from '../frames.ts'
import { boxOf } from '../sizes.ts'
import type { DraftChange, Proposal, ProposalItem, ResolvedAddFrame, ResolvedAddText, ResolvedItem, ResolvedMove } from './types.ts'

/** Accepts `items` of `proposal` (all by default) as the editor does, and returns the next board. */
function acceptAll(board: BoardState, proposal: Proposal, items: readonly ProposalItem[] = proposal.items, sizer = makeSizer(), newId = makeIdGen()): BoardState {
  return acceptRows(board, proposal, items.map((i) => i.n), sizer, newId).board
}

function applyDraft(board: BoardState, draft: DraftChange[], notes: ReadonlyMap<string, string> = new Map(), images: ReadonlyMap<string, { asset: string; width: number; height: number }> = new Map()) {
  const read = readDraft(draft, makeDraftContext(board, notes, images))
  expect(read.ok).toBe(true)
  if (!read.ok) throw new Error(read.refusals.join('; '))
  const proposal = makeProposal(read.items)
  const resolved = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen())
  const next = acceptAll(board, proposal)
  assertValidBoard(next, 'acceptRows round-trip')
  return { proposal, resolved, next }
}

// ---- A5: words are Markdown; unchanged lines keep their blocks verbatim --------------------

describe('A5: words replacement preserves unchanged lines and parses changed lines as Markdown', () => {
  it('A5/T11: unchanged lines keep underline and inline font verbatim; a changed line keeps them word by word', () => {
    // Line 1: "First important line" with "important" underlined
    // Line 2: "Second typo line" with "typo" in serif font
    // Line 3: "Third mono kept" with "mono" in mono font and "kept" underlined
    const originalText = 'First important line\nSecond typo line\nThird mono kept'
    const t1 = makeCompactText('t1', {
      text: originalText,
      color: '#2f5d8a',
      align: 'center',
      surface: 'card',
      spans: [
        { start: 6, end: 15, underline: true }, // "important" on line 1
        { start: 28, end: 32, font: 'serif' }, // "typo" on line 2
        { start: 44, end: 48, font: 'mono' }, // "mono" on line 3
        { start: 49, end: 53, underline: true }, // "kept" on line 3
      ],
    })
    const board = makeBoard({ objects: [t1] })

    const proposedWords = 'First important line\n\nSecond **fixed** line\n\nThird mono kept'
    const { next } = applyDraft(board, [{ kind: 'words', item: 't1', words: proposedWords }])

    const updated = next.objects.find((o) => o.id === 't1') as TextRecord
    expect(updated).toBeDefined()
    // Look & position preserved
    expect(updated.color).toBe('#2f5d8a')
    expect(updated.align).toBe('center')
    expect(updated.surface).toBe('card')
    expect(updated.left).toBe(t1.left)
    expect(updated.width).toBe(t1.width)

    const blocks = blocksOfText(updated)
    expect(blocks).toHaveLength(3)

    // Line 1 untouched -> keeps underline on "important"
    expect(blocks[0]).toEqual({
      type: 'paragraph',
      content: [{ text: 'First ' }, { text: 'important', underline: true }, { text: ' line' }],
    })

    // Line 2 changed -> bold from the Markdown; "fixed" replaces "typo" and keeps its serif font (T11)
    const expectedLine2 = { type: 'paragraph', content: [{ text: 'Second ' }, { text: 'fixed', bold: true, font: 'serif' }, { text: ' line' }] }
    expect(blocks[1]).toEqual(expectedLine2)

    // Line 3 untouched -> keeps mono font and underline
    expect(blocks[2]).toEqual({
      type: 'paragraph',
      content: [
        { text: 'Third ' },
        { text: 'mono', font: 'mono' },
        { text: ' ' },
        { text: 'kept', underline: true },
      ],
    })
  })

  it('A5: preserves underline and inline font on untouched rich blocks while inserting and deleting lines', () => {
    const b1 = makeBlocksText('b1', [
      { type: 'paragraph', content: [{ text: 'Keep ', underline: true }, { text: 'style', font: 'display' }] },
      { type: 'paragraph', content: [{ text: 'Drop this line' }] },
      { type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Bullet ', font: 'mono' }, { text: 'item', underline: true }] }] }] },
    ])
    const board = makeBoard({ objects: [b1] })

    const { next } = applyDraft(board, [
      { kind: 'words', item: 'b1', words: 'Keep style\n\n- Bullet item\n\n### Added heading' },
    ])
    const updated = next.objects.find((o) => o.id === 'b1') as TextRecord
    const blocks = blocksOfText(updated)

    expect(blocks[0]).toEqual(b1.blocks![0])
    expect(blocks[1]).toEqual(b1.blocks![2])
    expect(blocks[2]).toEqual(noteDocToBlocks(readNoteMarkdown('### Added heading'))[0])
  })

  it('A5/A24: add-text parses Markdown with the note reader and puts the new text on paper', () => {
    const board = makeBoard()
    const md = '## Pressing notes\n\n- [x] Order test pressing\n- [ ] Approve **proof**'
    const { next } = applyDraft(board, [{ kind: 'add-text', words: md }])

    expect(next.objects).toHaveLength(1)
    const added = next.objects[0] as TextRecord
    expect(added.type).toBe('text')
    expect(added.surface).toBe('card')
    expect(blocksOfText(added)).toEqual(noteDocToBlocks(readNoteMarkdown(md)))
  })
})

// ---- A20, A24, A18, A26: every kind applied by acceptRows ---------------------------------

describe('A20/A24: acceptRows applies every proposal kind and round-trips through serializeDoc/parseDoc', () => {
  it('A20/A24: add-text with note creates a note card with noteFile on paper', () => {
    const { board, notes, images } = makeProposalBoard()
    const { next } = applyDraft(board, [{ kind: 'add-text', note: 'Existing note.md', place: { in: 'f2' } }], notes, images)
    const added = next.objects.find((o) => o.type === 'text' && o.noteFile === 'Existing note.md') as TextRecord | undefined
    expect(added).toBeDefined()
    expect(added?.surface).toBe('card')
    expect(added?.frameId).toBe('f2')
  })

  it('A20/A24: add-image adds the image (and optional caption below it with matching frameId)', () => {
    const { board, notes, images } = makeProposalBoard()
    const { next } = applyDraft(
      board,
      [{ kind: 'add-image', file: '/tmp/hero.png', caption: 'Front cover', place: { in: 'f1' } }],
      notes,
      images,
    )
    const addedImg = next.objects.find((o): o is ImageRecord => o.type === 'image' && o.assetId === 'hero-a1b2.png')
    expect(addedImg).toBeDefined()
    expect(addedImg!.sourceWidth).toBe(1200)
    expect(addedImg!.sourceHeight).toBe(800)
    expect(addedImg!.frameId).toBe('f1')

    const addedCap = next.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === addedImg!.id)
    expect(addedCap).toBeDefined()
    expect(addedCap!.text).toBe('Front cover')
    expect(addedCap!.captionSide).toBeUndefined() // default side: below
    expect(addedCap!.frameId).toBe(addedImg!.frameId)
  })

  it('A18/A20/A26: add-frame owns no pre-existing loose items, while a dependent card in #name lands inside and is owned by it', () => {
    const loose = makeCompactText('tLoose', { left: 100, top: 100, width: 160, drawnHeight: 60 })
    const board = makeBoard({ objects: [loose] })

    const read = readDraft(
      [
        { kind: 'add-frame', title: 'References', width: 500, height: 400, name: 'refs' },
        { kind: 'add-text', words: 'Belongs to refs', place: { in: '#refs' } },
      ],
      makeDraftContext(board),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)

    // Accept ONLY item 2 (dependent on #refs) -> pulls in item 1 (A26)
    const next = acceptAll(board, proposal, [proposal.items[1]!], makeSizer(60))
    assertValidBoard(next, 'dependent add-frame + add-text')

    const frame = next.frames.find((f) => f.name === 'References')!
    expect(frame).toBeDefined()
    // Pre-existing loose item stays loose
    expect(next.objects.find((o) => o.id === 'tLoose')!.frameId).toBeUndefined()
    // New card is owned by the newly added frame
    const card = next.objects.find((o) => o.type === 'text' && o.text === 'Belongs to refs')!
    expect(card.frameId).toBe(frame.id)
  })

  it('A20/A15: add-wire adds a valid wire with facing edges and optional arrowhead', () => {
    const { board, notes, images } = makeProposalBoard()
    const { next } = applyDraft(board, [{ kind: 'add-wire', from: 'f2', to: 'f3', arrow: true }], notes, images)
    const wire = (next.wires ?? []).find((w) => w.fromFrameId === 'f2' && w.toFrameId === 'f3')
    expect(wire).toBeDefined()
    expect(wire!.arrow).toBe(true)
  })

  it('A20/A24: move moves an image together with its caption and updates both frameIds', () => {
    const { board, notes, images } = makeProposalBoard()
    const c1Before = board.objects.find((o) => o.id === 'c1') as TextRecord

    const { next } = applyDraft(board, [{ kind: 'move', items: ['i1'], place: { in: 'f2' } }], notes, images)
    const i1After = next.objects.find((o) => o.id === 'i1') as ImageRecord
    const c1After = next.objects.find((o) => o.id === 'c1') as TextRecord

    expect(i1After.frameId).toBe('f2')
    expect(c1After.frameId).toBe('f2')
    // T17: the caption is laid out under the picture's new box by the editor's rule (captionPlacement)
    expect(c1Before.top).toBe(250)
    expect({ left: c1After.left, top: c1After.top, width: c1After.width }).toEqual({ left: i1After.left, top: i1After.top + 200 + 6, width: 300 })
  })

  it('A20/A24: resize updates image scale, text size/width, and frame size', () => {
    const { board, notes, images } = makeProposalBoard()
    const { next } = applyDraft(
      board,
      [
        { kind: 'resize', item: 'i2', times: 1.5 },
        { kind: 'resize', item: 't1', width: 340 },
        { kind: 'resize', item: 'f1', times: 1.25 },
      ],
      notes,
      images,
    )
    const i2 = next.objects.find((o) => o.id === 'i2') as ImageRecord
    expect(i2.scaleX).toBeCloseTo(1.5, 2)
    expect(i2.scaleY).toBeCloseTo(1.5, 2)
    const t1 = next.objects.find((o) => o.id === 't1') as TextRecord
    expect(t1.width).toBe(340)
    const f1 = next.frames.find((f) => f.id === 'f1')!
    expect(f1.width).toBeCloseTo(640 * 1.25, 1)
    expect(f1.height).toBeCloseTo(480 * 1.25, 1)
  })

  it('A20/A24: delete of an image removes its attached caption too; delete of a text removes only that text', () => {
    const { board, notes, images } = makeProposalBoard()
    const { next } = applyDraft(
      board,
      [
        { kind: 'delete', item: 'i1' },
        { kind: 'delete', item: 't1' },
      ],
      notes,
      images,
    )
    expect(next.objects.some((o) => o.id === 'i1')).toBe(false)
    expect(next.objects.some((o) => o.id === 'c1')).toBe(false) // caption removed with its image (A24)
    expect(next.objects.some((o) => o.id === 't1')).toBe(false)
    // Other records untouched
    expect(next.objects.some((o) => o.id === 'i2')).toBe(true)
    expect(next.objects.some((o) => o.id === 'b1')).toBe(true)
  })

  it('A20/A24: caption adds a caption below an uncaptioned image and updates an existing caption while keeping its side', () => {
    const board = makeBoard({
      frames: [makeFrame('f1', { left: 0, top: 0, width: 600, height: 500 })],
      objects: [
        makeImage('i1', { frameId: 'f1', left: 40, top: 40, sourceWidth: 200, sourceHeight: 150 }),
        makeCaption('c1', 'i1', { frameId: 'f1', text: 'Old cap', captionSide: 'top', captionPosition: 0.5, captionBackground: '#f4e6d8' }),
        makeImage('i2', { frameId: 'f1', left: 300, top: 40, sourceWidth: 200, sourceHeight: 150 }),
      ],
    })
    const { next } = applyDraft(board, [
      { kind: 'caption', image: 'i1', words: 'Updated cap' },
      { kind: 'caption', image: 'i2', words: 'Fresh cap' },
    ])

    const c1 = next.objects.find((o) => o.id === 'c1') as TextRecord
    expect(c1.text).toBe('Updated cap')
    expect(c1.captionSide).toBe('top')
    expect(c1.captionPosition).toBe(0.5)
    expect(c1.captionBackground).toBe('#f4e6d8')

    const c2 = next.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === 'i2')
    expect(c2).toBeDefined()
    expect(c2!.text).toBe('Fresh cap')
    expect(c2!.captionSide).toBeUndefined() // default side new captions take (below)
    expect(c2!.frameId).toBe('f1')
  })

  it('A3: acceptRows never mutates its input board or proposal', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft(
      [
        { kind: 'add-text', words: 'New' },
        { kind: 'move', items: ['i2'], place: { in: 'f1' } },
        { kind: 'delete', item: 't1' },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)
    const boardSnap = clone(board)
    const proposalSnap = clone(proposal)

    acceptAll(board, proposal)
    expect(board).toEqual(boardSnap)
    expect(proposal).toEqual(proposalSnap)
  })
})

// ---- Seeded properties 3 and 5 (200 seeds each) --------------------------------------------

/** Ids of existing records that `resolved` is permitted to change or delete (including captions of touched images and members of moved frames). */
function touchedExistingIds(board: BoardState, resolved: readonly ResolvedItem[]): Set<string> {
  const touched = new Set<string>()
  const captionOfImage = (imgId: string) => board.objects.find((o) => o.type === 'text' && o.captionOf === imgId)?.id
  const membersOfFrame = (frameId: string) => board.objects.filter((o) => o.frameId === frameId).map((o) => o.id)

  for (const r of resolved) {
    switch (r.kind) {
      case 'move':
        for (const m of r.moves) {
          touched.add(m.id)
          const cap = captionOfImage(m.id)
          if (cap) touched.add(cap)
          if (board.frames.some((f) => f.id === m.id)) {
            for (const memberId of membersOfFrame(m.id)) {
              touched.add(memberId)
              const mCap = captionOfImage(memberId)
              if (mCap) touched.add(mCap)
            }
          }
        }
        break
      case 'resize': {
        touched.add(r.id)
        const cap = captionOfImage(r.id)
        if (cap) touched.add(cap)
        // F4: a frame resized alone lets go of the members it no longer contains (O3), and their captions follow.
        if (board.frames.some((f) => f.id === r.id)) {
          for (const memberId of membersOfFrame(r.id)) {
            touched.add(memberId)
            const mCap = captionOfImage(memberId)
            if (mCap) touched.add(mCap)
          }
        }
        break
      }
      case 'words':
        touched.add(r.id)
        break
      case 'delete': {
        touched.add(r.id)
        const cap = captionOfImage(r.id)
        if (cap) touched.add(cap)
        break
      }
      case 'caption': {
        touched.add(r.imageId)
        const cap = captionOfImage(r.imageId)
        if (cap) touched.add(cap)
        break
      }
      case 'add-text':
      case 'add-image':
      case 'add-frame':
      case 'add-wire':
        break
    }
  }
  return touched
}

describe('Seeded properties (200 seeds): acceptRows round-trip, isolation and full determinism', () => {
  const images = new Map([['/tmp/a.png', { asset: 'a-1234.png', width: 800, height: 600 }]])

  it('A20/A24: acceptRows reads back through serializeDoc/parseDoc unchanged and changes no unreferenced record (200 seeds)', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 30_000)
      const seq = generateSequence(seed, 4)
      const board = seq.steps[seq.steps.length - 1]!.after
      const draft = generateValidDraft(rng, board, images)
      const read = readDraft(draft, makeDraftContext(board, new Map(), images))
      expect(read.ok, `seed=${seed}: readDraft`).toBe(true)
      if (!read.ok) continue

      const proposal = makeProposal(read.items)
      const resolved = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen(`s${seed}`))
      const next = acceptAll(board, proposal, proposal.items, makeSizer(), makeIdGen(`s${seed}`))

      // Reads back through serializeDoc -> parseDoc unchanged
      const roundTripped = parseDoc(serializeDoc(toBoardDoc(next)))
      expect(roundTripped, `seed=${seed}: parseDoc`).not.toBeNull()
      expect(boardStateEqual(roundTripped!, next), `seed=${seed}: round-trip equality`).toBe(true)

      // No unreferenced existing record was changed or dropped
      const touched = touchedExistingIds(board, resolved)
      for (const f of board.frames) {
        if (touched.has(f.id)) continue
        expect(next.frames.find((x) => x.id === f.id), `seed=${seed}: untouched frame ${f.id}`).toEqual(f)
      }
      for (const o of board.objects) {
        if (touched.has(o.id)) continue
        expect(next.objects.find((x) => x.id === o.id), `seed=${seed}: untouched object ${o.id}`).toEqual(o)
      }
      for (const w of board.wires ?? []) {
        expect((next.wires ?? []).find((x) => x.id === w.id), `seed=${seed}: untouched wire ${w.id}`).toEqual(w)
      }
      expect(next.title, `seed=${seed}: title`).toBe(board.title)
      expect(valuesEqual(next.appearance ?? null, board.appearance ?? null), `seed=${seed}: appearance`).toBe(true)
    }
  })

  it('A1–A26: every Step 7a function is deterministic across 200 seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 40_000)
      const seq = generateSequence(seed, 3)
      const board = seq.steps[seq.steps.length - 1]!.after
      const draft = generateValidDraft(rng, board, images)
      const ctx = makeDraftContext(board, new Map(), images)

      const r1 = readDraft(draft, ctx)
      const r2 = readDraft(draft, ctx)
      expect(r1, `seed=${seed}: readDraft`).toEqual(r2)
      if (!r1.ok) continue

      const prop = makeProposal(r1.items)
      const raw: unknown = JSON.parse(JSON.stringify(prop))
      expect(parseProposal(raw), `seed=${seed}: parseProposal`).toEqual(parseProposal(raw))

      for (const item of prop.items as ProposalItem[]) {
        expect(statusOf(item, prop, board, () => null), `seed=${seed}: statusOf ${item.n}`).toEqual(
          statusOf(item, prop, board, () => null),
        )
      }
      for (const rec of [...board.frames, ...board.objects]) {
        expect(nameOf(rec, board), `seed=${seed}: nameOf ${rec.id}`).toBe(nameOf(rec, board))
      }

      const a = rectOf(rng.int(-200, 400), rng.int(-200, 400), rng.int(100, 300), rng.int(80, 220))
      const b = rectOf(rng.int(-200, 400), rng.int(-200, 400), rng.int(100, 300), rng.int(80, 220))
      const sz = { width: 120, height: 80 }
      expect(placeBelow(a, sz, [a, b])).toEqual(placeBelow(a, sz, [a, b]))
      expect(placeBeside(a, sz, [a, b])).toEqual(placeBeside(a, sz, [a, b]))
      expect(placeInFrame(rectOf(0, 0, 500, 400), sz, [rectOf(24, 24, 160, 120)])).toEqual(
        placeInFrame(rectOf(0, 0, 500, 400), sz, [rectOf(24, 24, 160, 120)]),
      )
      expect(placeAnywhere(sz, [a, b])).toEqual(placeAnywhere(sz, [a, b]))
      expect(wireEdges(a, b)).toEqual(wireEdges(a, b))

      const res1 = resolveItems(prop.items, prop, board, makeSizer(), makeIdGen('det'))
      const res2 = resolveItems(prop.items, prop, board, makeSizer(), makeIdGen('det'))
      expect(res1, `seed=${seed}: resolveItems`).toEqual(res2)

      const acc1 = acceptRows(board, prop, prop.items.map((i) => i.n), makeSizer(), makeIdGen('det'))
      const acc2 = acceptRows(board, prop, prop.items.map((i) => i.n), makeSizer(), makeIdGen('det'))
      expect(acc1, `seed=${seed}: acceptRows`).toEqual(acc2)

      // Unused type check: confirm ResolvedAddFrame compiles cleanly when narrowed
      const framesAdded = res1.filter((x): x is ResolvedAddFrame => x.kind === 'add-frame')
      expect(framesAdded.length).toBe(res2.filter((x) => x.kind === 'add-frame').length)
    }
  })
})

// ---- A20 over subsets, and T3 when accepting --------------------------------------------------

describe('A20 over subsets (200 seeds) and T3: accepting part of a proposal', () => {
  const images = new Map([['/tmp/a.png', { asset: 'a-1234.png', width: 800, height: 600 }]])

  it('A20/T12: accepting any subset gives what a proposal holding only those rows gives; each row has its effect and no other row any (200 seeds)', () => {
    let referring = 0
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 50_000)
      const seq = generateSequence(seed, 4)
      const board = seq.steps[seq.steps.length - 1]!.after
      const read = readDraft(generateValidDraft(rng, board, images, { overlap: true }), makeDraftContext(board, new Map(), images))
      if (!read.ok) throw new Error(`seed=${seed}: ${read.refusals.join('; ')}`)
      const proposal = makeProposal(read.items)
      const sizer = makeSizer()
      const accept = proposal.items.map((i) => i.n).filter(() => rng.chance(0.5))
      const wanted = new Set<number>()
      const pull = (item: ProposalItem) => {
        if (wanted.has(item.n)) return
        wanted.add(item.n)
        for (const ref of referencesOf(item)) {
          const dep = additionNamed(proposal, ref)
          if (dep && !dep.outcome) pull(dep)
        }
      }
      for (const n of accept) pull(proposal.items.find((i) => i.n === n)!)
      const order = [...wanted].sort((a, b) => a - b)
      const ids = () => makeIdGen(`x${seed}`)
      const result = acceptRows(board, proposal, accept, sizer, ids())
      const at = `seed=${seed} accept=[${accept}]`

      // T12: the same as accepting everything of a proposal that holds only those rows and their dependencies
      const only = makeProposal(proposal.items.filter((i) => wanted.has(i.n)))
      const alone = acceptRows(board, only, only.items.map((i) => i.n), sizer, ids())
      expect(result.board, `${at}: the same board as the proposal of those rows alone`).toEqual(alone.board)
      expect(result.applied, `${at}: the same rows applied`).toEqual(alone.applied)
      // Every accepted row (and each #name addition it needs) is applied or reported; no other row is.
      expect([...result.applied, ...result.notApplied.map((x) => x.n)].sort((a, b) => a - b), `${at}: accounted`).toEqual(order)
      expect(result.notApplied, `${at}: every row applies`).toEqual([])

      const rows = resolveItems(proposal.items.filter((i) => wanted.has(i.n)), proposal, board, sizer, ids())
      const changed = new Set(rows.flatMap((r) => (r.kind === 'move' ? r.moves.map((m) => m.id) : r.kind === 'resize' || r.kind === 'words' ? [r.id] : r.kind === 'caption' ? [r.imageId] : [])))
      if (proposal.items.some((i) => wanted.has(i.n) && 'place' in i && i.place && Object.values(i.place).some((ref) => changed.has(ref as string)))) referring++
      const inFrameOf = (item: ProposalItem): string | undefined => {
        const place = 'place' in item ? item.place : undefined
        if (!place || !('in' in place)) return undefined
        if (!place.in.startsWith('#')) return place.in
        const added = additionNamed(proposal, place.in)
        const row = rows.find((r) => r.n === added?.n)
        return row?.kind === 'add-frame' ? row.record.id : undefined
      }

      // Each row's effect, on the board with the accepted rows before it applied
      let before = board
      for (const drawnRow of rows) {
        // T18: what is drawn is the board after every row, so a row's own effect is read with only the rows up to it resolved.
        const r = resolveItems(proposal.items.filter((i) => wanted.has(i.n) && i.n <= drawnRow.n), proposal, board, sizer, ids()).find((x) => x.n === drawnRow.n)!
        const item = proposal.items.find((i) => i.n === r.n)!
        const after = acceptRows(board, proposal, order.filter((n) => n <= r.n), sizer, ids()).board
        const obj = (id: string) => after.objects.find((o) => o.id === id)
        const live = (id: string | undefined) => id !== undefined && before.frames.some((f) => f.id === id)
        const ownerByHand = (current: string | undefined, box: { left: number; top: number; right: number; bottom: number }) =>
          ownerAfterManipulation(current, { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }, after.frames, new Set())
        const row = `${at} row ${r.n} (${r.kind})`
        switch (r.kind) {
          case 'add-text':
          case 'add-image': {
            const rec = obj(r.record.id)!
            expect(rec, `${row}: made`).toBeDefined()
            expect({ left: rec.left, top: rec.top }, `${row}: at its place`).toEqual({ left: r.record.left, top: r.record.top })
            const placedIn = inFrameOf(item)
            expect(rec.frameId, `${row}: owner`).toBe(live(placedIn) ? placedIn : ownerByHand(undefined, r.box))
            if (r.kind === 'add-text') expect(markdownOfText(rec as TextRecord), `${row}: words`).toBe(markdownOfText(r.record))
            if (r.kind === 'add-image' && r.caption) expect(captionOf(after, rec.id)?.text, `${row}: caption`).toBe(r.caption.text)
            break
          }
          case 'add-frame':
            expect(after.frames.find((f) => f.id === r.record.id), `${row}: made`).toEqual(r.record)
            break
          case 'add-wire':
            expect((after.wires ?? []).find((w) => w.id === r.record.id), `${row}: made`).toEqual(r.record)
            break
          case 'move': {
            for (const m of r.moves) {
              const rec = obj(m.id) ?? after.frames.find((f) => f.id === m.id)!
              expect({ left: rec.left, top: rec.top }, `${row}: ${m.id} at its place`).toEqual({ left: m.left, top: m.top })
              if (!('type' in rec)) continue
              const was = before.objects.find((o) => o.id === m.id)!
              const placedIn = inFrameOf(item)
              expect(rec.frameId, `${row}: ${m.id} owner`).toBe(live(placedIn) ? placedIn : ownerByHand(was.frameId, boxOf(rec, toBoardDoc(after))))
            }
            break
          }
          case 'resize': {
            const rec = obj(r.id) ?? after.frames.find((f) => f.id === r.id)!
            for (const [k, v] of Object.entries(r.patch)) expect((rec as unknown as Record<string, unknown>)[k], `${row}: ${k}`).toBe(v)
            break
          }
          case 'words':
            expect(markdownOfText(obj(r.id) as TextRecord).trim(), `${row}: words`).toBe(r.words.trim())
            break
          case 'delete':
            expect(obj(r.id), `${row}: gone`).toBeUndefined()
            break
          case 'caption':
            expect(markdownOfText(captionOf(after, r.imageId)!).trim(), `${row}: caption words`).toBe(r.words.trim())
            break
        }
        // A caption ends with its picture's owner (F4). Generated boards may hold a pair that already differs, which
        // the editor repairs on its next commit (`Editor.syncCaptions`); only pairs that agreed, or are new, are held to it.
        for (const o of after.objects) {
          if (o.type !== 'text' || o.captionOf === undefined) continue
          const was = before.objects.find((x) => x.id === o.id)
          const wasImage = before.objects.find((x) => x.id === o.captionOf)
          if (was && wasImage && was.frameId !== wasImage.frameId) continue
          expect(o.frameId, `${row}: caption ${o.id} owner`).toBe(after.objects.find((x) => x.id === o.captionOf)?.frameId)
        }
        before = after
      }

      // No unaccepted row had any effect: what it would make is absent, and records only accepted rows touch are unchanged.
      const next = result.board
      const madeBy = (r: ResolvedItem): string[] =>
        r.kind === 'add-text' || r.kind === 'add-frame' || r.kind === 'add-wire'
          ? [r.record.id]
          : r.kind === 'add-image'
            ? [r.record.id, ...(r.caption ? [r.caption.id] : [])]
            : r.kind === 'caption' && r.newCaptionId !== undefined
              ? [r.newCaptionId]
              : []
      const allowedNew = new Set(rows.flatMap(madeBy))
      for (const id of [...next.frames, ...next.objects, ...(next.wires ?? [])].map((x) => x.id)) {
        if (findRecord(board, id) || (board.wires ?? []).some((w) => w.id === id)) continue
        expect(allowedNew.has(id), `${at}: ${id} made only by an accepted row`).toBe(true)
      }
      const touched = touchedExistingIds(board, rows)
      for (const o of board.objects) if (!touched.has(o.id)) expect(next.objects.find((x) => x.id === o.id), `${at}: untouched ${o.id}`).toEqual(o)
      for (const f of board.frames) if (!touched.has(f.id)) expect(next.frames.find((x) => x.id === f.id), `${at}: untouched ${f.id}`).toEqual(f)

      const back = parseDoc(serializeDoc(toBoardDoc(next)))
      expect(back, `${at}: parseDoc`).not.toBeNull()
      expect(boardStateEqual(back!, next), `${at}: round-trip equality`).toBe(true)
    }
    expect(referring, 'accepted subsets with a row placed against a thing another accepted row changes').toBeGreaterThan(30)
  })

  it('T3: an item accepted after its #name frame was accepted lands in the frame that addition made', () => {
    const board = makeBoard({ objects: [makeImage('b', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })] })
    const read = readDraft(
      [
        { kind: 'add-frame', title: 'Moodboard', name: 'mood' },
        { kind: 'add-text', words: 'Inside', place: { in: '#mood' } },
      ],
      makeDraftContext(board),
    )
    if (!read.ok) throw new Error(read.refusals.join('; '))
    const proposal = makeProposal(read.items)
    const frameOnly = resolveItems([proposal.items[0]!], proposal, board, makeSizer(60), makeIdGen('a'))
    const afterFrame = acceptAll(board, proposal, [proposal.items[0]!], makeSizer(60), makeIdGen('a'))
    const made = (frameOnly[0] as ResolvedAddFrame).record.id
    const later = makeProposal(
      proposal.items.map((item) => (item.n === 1 ? { ...item, outcome: { state: 'accepted' as const, at: 1_765_000_001_000, made } } : item)),
    )
    const text = resolveItems([later.items[1]!], later, afterFrame, makeSizer(60), makeIdGen('b'))
    expect(text.map((r) => r.kind)).toEqual(['add-text'])
    const next = acceptAll(afterFrame, later, [later.items[1]!], makeSizer(60), makeIdGen('b'))
    expect(next.frames.map((f) => f.id)).toEqual([made])
    expect(next.objects.find((o) => o.type === 'text')!.frameId).toBe(made)
  })
})

// ---- T11: underline and a font on part of a line survive an agent's edit ---------------------

/** "Order the [test pressing]" / "{Courier: 350gsm}": a one-line compact text with underline (`[…]`) and mono (`{Courier: …}`) spans. */
function styledLine(id: string, notation: string, o: Partial<TextRecord> = {}): TextRecord {
  let text = ''
  const spans: NonNullable<TextRecord['spans']> = []
  const re = /\[([^\]]*)\]|\{Courier: ([^}]*)\}|([^[{]+)/g
  for (const m of notation.matchAll(re)) {
    const start = text.length
    if (m[1] !== undefined) {
      text += m[1]
      spans.push({ start, end: text.length, underline: true })
    } else if (m[2] !== undefined) {
      text += m[2]
      spans.push({ start, end: text.length, font: 'mono' })
    } else text += m[3]
  }
  return makeCompactText(id, { text, width: 400, ...(spans.length > 0 && { spans }), ...o })
}

/** The first paragraph of `rec` written back in the same notation, bold as `**…**` outermost. */
function notationOf(rec: TextRecord, line = 0): string {
  const block = blocksOfText(rec)[line]!
  if (block.type !== 'paragraph') throw new Error(`line ${line} is a ${block.type}`)
  let out = ''
  for (const node of block.content ?? []) {
    if ('type' in node) throw new Error('hard break')
    let s = node.text
    if (node.underline) s = `[${s}]`
    if (node.font === 'mono') s = `{Courier: ${s}}`
    else if (node.font) s = `{${node.font}: ${s}}`
    if (node.bold) s = `**${s}**`
    out += s
  }
  // Adjacent pieces of the same look written as one
  return out.replace(/\]\[/g, '').replace(/\}\{Courier: /g, '')
}

describe('T11: underline and a font on part of a line survive an agent’s edit', () => {
  const examples: Array<[number, string, string, string]> = [
    [1, 'Order the [test pressing] by Friday', 'Order the test pressing by Monday', 'Order the [test pressing] by Monday'],
    [2, 'Order the [test presing] by Friday', 'Order the test pressing by Friday', 'Order the [test pressing] by Friday'],
    [3, 'Order the [test pressing]', 'Order the trial pressing', 'Order the [trial pressing]'],
    [4, 'Order the [test pressing]', 'Order the first trial pressing', 'Order the [first trial pressing]'],
    [5, 'Sleeve: {Courier: 350gsm} board', 'Sleeve: 400gsm board', 'Sleeve: {Courier: 400gsm} board'],
    [6, 'Sleeve: {Courier: 350gsm} board', 'Sleeve: 350gsm reverse board', 'Sleeve: {Courier: 350gsm} reverse board'],
    [7, '[Approve proof]', 'Approve proof with Dana', '[Approve proof] with Dana'],
    [8, '[blue sleeve]', 'blue cotton sleeve', '[blue] cotton [sleeve]'],
    [9, '[Matte] {Courier: laminate}', 'Gloss finish', 'Gloss finish'],
    [10, 'Call the [plant]', 'Call the **plant** today', 'Call the **[plant]** today'],
  ]
  for (const [n, before, sent, after] of examples) {
    it(`T11 example ${n}: “${before}” + “${sent}” → “${after}”`, () => {
      const rec = styledLine('t', before, { font: 'serif', color: '#2f5d8a', align: 'center' })
      const { next } = applyDraft(makeBoard({ objects: [rec] }), [{ kind: 'words', item: 't', words: sent }])
      const out = next.objects.find((o) => o.id === 't') as TextRecord
      expect(notationOf(out)).toBe(after)
      // The card's own font, colour and alignment are never touched
      expect([out.font, out.color, out.align]).toEqual(['serif', '#2f5d8a', 'center'])
    })
  }

  it('T11: a text with no underline or font gets exactly what the note reader gives', () => {
    const rec = makeCompactText('t', { text: 'Order the test pressing\nby Friday', width: 400 })
    const words = 'Order the **trial** pressing\n\nby Monday'
    const { next } = applyDraft(makeBoard({ objects: [rec] }), [{ kind: 'words', item: 't', words }])
    const out = next.objects.find((o) => o.id === 't') as TextRecord
    // T19: the reworded text also stores the height measured for it.
    expect(out).toEqual({ ...withBlocks(rec, mergedBlocksPlain(rec, words)), drawnHeight: expect.any(Number) })
  })

  it('T11: in a list of three, changing the middle item keeps the underline of an untouched first item', () => {
    const rec = makeBlocksText('b', [
      {
        type: 'bulletList',
        items: [
          { blocks: [{ type: 'paragraph', content: [{ text: 'Book the ' }, { text: 'plant', underline: true }] }] },
          { blocks: [{ type: 'paragraph', content: [{ text: 'Check proofs' }] }] },
          { blocks: [{ type: 'paragraph', content: [{ text: 'Pay ' }, { text: 'Dana', font: 'mono' }] }] },
        ],
      },
    ], { width: 400 })
    const words = markdownOfText(rec).replace('Check proofs', 'Check the second proofs')
    const { next } = applyDraft(makeBoard({ objects: [rec] }), [{ kind: 'words', item: 'b', words }])
    const out = next.objects.find((o) => o.id === 'b') as TextRecord
    expect(blocksOfText(out)).toEqual([
      {
        type: 'bulletList',
        items: [
          { blocks: [{ type: 'paragraph', content: [{ text: 'Book the ' }, { text: 'plant', underline: true }] }] },
          { blocks: [{ type: 'paragraph', content: [{ text: 'Check the second proofs' }] }] },
          { blocks: [{ type: 'paragraph', content: [{ text: 'Pay ' }, { text: 'Dana', font: 'mono' }] }] },
        ],
      },
    ])
  })

  it('T11: when one line changes, every other block stays identical', () => {
    const rec = makeBlocksText('b', [
      { type: 'heading', level: 2, content: [{ text: 'Pressing ' }, { text: 'plan', underline: true }] },
      { type: 'paragraph', content: [{ text: 'Order the ' }, { text: 'test pressing', underline: true }, { text: ' by Friday' }] },
      { type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: 'Quoted ', font: 'hand' }, { text: 'note', italic: true }] }] },
      { type: 'codeBlock', text: 'gsm = 350' },
    ], { width: 400 })
    const before = blocksOfText(rec)
    const words = markdownOfText(rec).replace('by Friday', 'by Monday')
    const { next } = applyDraft(makeBoard({ objects: [rec] }), [{ kind: 'words', item: 'b', words }])
    const after = blocksOfText(next.objects.find((o) => o.id === 'b') as TextRecord)
    expect(after).toHaveLength(4)
    expect(after[0]).toEqual(before[0])
    expect(after[2]).toEqual(before[2])
    expect(after[3]).toEqual(before[3])
    expect(after[1]).toEqual({ type: 'paragraph', content: [{ text: 'Order the ' }, { text: 'test pressing', underline: true }, { text: ' by Monday' }] })
  })

  it('T11: a caption item carries underline and fonts on an existing caption the same way', () => {
    const image = makeImage('im', { left: 0, top: 0, sourceWidth: 300, sourceHeight: 200 })
    const caption = styledLine('cap', 'Sleeve: {Courier: 350gsm} board', { captionOf: 'im', left: 0, top: 220, width: 300, fontSize: 16 })
    const { next } = applyDraft(makeBoard({ objects: [image, caption] }), [{ kind: 'caption', image: 'im', words: 'Sleeve: 400gsm board' }])
    expect(notationOf(next.objects.find((o) => o.id === 'cap') as TextRecord)).toBe('Sleeve: {Courier: 400gsm} board')
  })

  it('T11: no identical, matched word loses its underline or font, and the text still round-trips (200 seeds)', () => {
    const vocab = ['test', 'pressing', 'sleeve', 'board', 'blue', 'Dana', 'proof', 'order', 'gloss', 'matte', 'by', 'the', 'Friday', '350gsm']
    const fonts = ['mono', 'serif', 'hand', 'display'] as const
    type Look = { underline: boolean; font: string | undefined }
    const looksOf = (rec: TextRecord, line: number): { tokens: string[]; looks: Look[][] } => {
      const block = blocksOfText(rec)[line]!
      const chars: Array<{ ch: string; look: Look }> = []
      if (block.type === 'paragraph') for (const n of block.content ?? []) if (!('type' in n)) for (const ch of n.text) chars.push({ ch, look: { underline: n.underline === true, font: n.font } })
      const tokens: string[] = []
      const looks: Look[][] = []
      for (const c of chars) {
        const space = /\s/.test(c.ch)
        const last = tokens.length - 1
        if (last >= 0 && /\s/.test(tokens[last]!) === space) {
          tokens[last] += c.ch
          looks[last]!.push(c.look)
        } else {
          tokens.push(c.ch)
          looks.push([c.look])
        }
      }
      return { tokens, looks }
    }
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 90_000)
      const lines = Array.from({ length: rng.int(1, 4) }, () => Array.from({ length: rng.int(1, 7) }, () => rng.pick(vocab)).join(' '))
      const text = lines.join('\n')
      const spans: NonNullable<TextRecord['spans']> = []
      for (let k = rng.int(0, 4); k > 0; k--) {
        const start = rng.int(0, text.length - 1)
        const end = rng.int(start + 1, text.length)
        spans.push(rng.chance(0.5) ? { start, end, underline: true } : { start, end, font: rng.pick(fonts) })
      }
      const parsed = parseDoc(serializeDoc(toBoardDoc(makeBoard({ objects: [makeCompactText('t', { text, width: 400, spans })] }))))
      const rec = parsed!.objects[0] as TextRecord
      // One line edited: replace, insert, delete, retype a letter or embolden a word
      const target = rng.int(0, lines.length - 1)
      const words = lines[target]!.split(' ')
      for (let e = rng.int(1, 3); e > 0; e--) {
        const at = rng.int(0, words.length - 1)
        const op = rng.int(0, 4)
        if (op === 0) words[at] = rng.pick(vocab)
        else if (op === 1) words.splice(at, 0, rng.pick(vocab))
        else if (op === 2 && words.length > 1) words.splice(at, 1)
        else if (op === 3) words[at] = `${words[at]!}s`
        else words[at] = `**${words[at]!.replace(/\*/g, '')}**`
      }
      const editedLines = lines.slice()
      editedLines[target] = words.join(' ')
      const sent = editedLines.join('\n\n')
      const read = readDraft([{ kind: 'words', item: 't', words: sent }], makeDraftContext(makeBoard({ objects: [rec] })))
      if (!read.ok) throw new Error(`seed=${seed}: ${read.refusals.join('; ')}`)
      const proposal = makeProposal(read.items)
      const board = makeBoard({ objects: [rec] })
      const next = acceptAll(board, proposal)
      const back = parseDoc(serializeDoc(toBoardDoc(next)))
      expect(back, `seed=${seed}: parseDoc`).not.toBeNull()
      expect(boardStateEqual(back!, next), `seed=${seed}: round trip`).toBe(true)
      const out = next.objects[0] as TextRecord
      for (let line = 0; line < lines.length; line++) {
        if (line !== target) {
          expect(blocksOfText(out)[line], `seed=${seed}: line ${line} untouched`).toEqual(blocksOfText(rec)[line])
          continue
        }
        const was = looksOf(rec, line)
        const now = looksOf(out, line)
        for (const [oi, ni] of lcsStringMatches(was.tokens, now.tokens)) {
          if (/\s/.test(was.tokens[oi]!)) continue
          expect(now.looks[ni], `seed=${seed}: word “${was.tokens[oi]}”`).toEqual(was.looks[oi])
        }
      }
    }
  })
})

/** What the code gave before T11 for a text with nothing to carry: kept blocks as they were, the rest from the note reader. */
function mergedBlocksPlain(rec: TextRecord, words: string) {
  const current = blocksOfText(rec)
  const proposed = noteDocToBlocks(readNoteMarkdown(words), rec.font)
  const key = (b: (typeof current)[number]) => blocksToMarkdown([b], { headingShift: 0 }).lines.join('\n')
  const out = proposed.slice()
  for (const [ci, pi] of lcsStringMatches(current.map(key), proposed.map(key))) out[pi] = current[ci]!
  return out
}

// ---- A24: deleting an image whose caption is locked does what the editor does ----------------

describe('A24: delete of an image whose caption is locked', () => {
  it('A24: the image goes and its locked caption stays where it was, detached, as Editor.removeSelection leaves it', () => {
    const image = makeImage('im', { left: 0, top: 0, sourceWidth: 300, sourceHeight: 200, frameId: 'f' })
    const caption = makeCaption('cap', 'im', { locked: true, captionSide: 'top', captionPosition: 0.25, captionBackground: '#f4e6d8', frameId: 'f', left: 0, top: -40 })
    const frame = makeFrame('f', { left: -40, top: -80, width: 500, height: 400 })
    const board = makeBoard({ frames: [frame], objects: [image, caption] })
    const { next } = applyDraft(board, [{ kind: 'delete', item: 'im' }])
    const expected: TextRecord = { ...caption }
    delete expected.captionOf
    delete expected.captionSide
    delete expected.captionPosition
    expect(next.objects).toEqual([expected])
  })

  it('A24: an unlocked caption still goes with its image; a locked image is still refused', () => {
    const image = makeImage('im', { left: 0, top: 0, sourceWidth: 300, sourceHeight: 200 })
    const caption = makeCaption('cap', 'im')
    const { next } = applyDraft(makeBoard({ objects: [image, caption] }), [{ kind: 'delete', item: 'im' }])
    expect(next.objects).toEqual([])
    const lockedImage = { ...image, locked: true as const }
    expect(readDraft([{ kind: 'delete', item: 'im' }], makeDraftContext(makeBoard({ objects: [lockedImage, caption] }))).ok).toBe(false)
  })

  it('A8/A24/F1: a caption locked after the proposal arrived puts the delete out of date; accepting anyway detaches the caption', () => {
    const image = makeImage('im', { left: 0, top: 0, sourceWidth: 300, sourceHeight: 200 })
    const caption = makeCaption('cap', 'im')
    const board = makeBoard({ objects: [image, caption] })
    const read = readDraft([{ kind: 'delete', item: 'im' }], makeDraftContext(board))
    if (!read.ok) throw new Error(read.refusals.join('; '))
    const proposal = makeProposal(read.items)
    const later = clone(board)
    ;(later.objects[1] as TextRecord).locked = true
    expect(statusOf(proposal.items[0]!, proposal, later, () => null)).toEqual({ state: 'out-of-date', why: "“Caption cap”'s caption was locked since." })
    const next = acceptAll(later, proposal)
    expect(next.objects.map((o) => [o.id, o.type === 'text' ? o.captionOf : 'image'])).toEqual([['cap', undefined]])
  })
})

// ---- Fix round: F3 links in an agent's words (blank paragraphs: S5/T16 below) ------------------

describe('F3: links survive an agent’s edit', () => {
  const frame = makeFrame('f1', { name: 'Sleeves', left: 0, top: 0, width: 400, height: 300 })
  const accept = (rec: TextRecord, words: string) => {
    const { next } = applyDraft(makeBoard({ frames: [frame], objects: [rec] }), [{ kind: 'words', item: rec.id, words }])
    return next.objects.find((o) => o.id === rec.id) as TextRecord
  }

  it('F3: in a list, an unchanged frame link stays a frame link when another item changes', () => {
    const rec = makeBlocksText('b', [{ type: 'bulletList', items: [
      { blocks: [{ type: 'paragraph', content: [{ text: 'See ' }, { text: 'Sleeves', link: 'f1' }] }] },
      { blocks: [{ type: 'paragraph', content: [{ text: 'Matrx' }] }] },
    ] }], { left: 600, width: 300 })
    const words = markdownOfText(rec)
    expect(words).toBe('- See [Sleeves](#^f1)\n- Matrx')
    expect(blocksOfText(accept(rec, words.replace('Matrx', 'Matrix')))).toEqual([{ type: 'bulletList', items: [
      { blocks: [{ type: 'paragraph', content: [{ text: 'See ' }, { text: 'Sleeves', link: 'f1' }] }] },
      { blocks: [{ type: 'paragraph', content: [{ text: 'Matrix' }] }] },
    ] }])
  })

  it('F3: a frame link in a changed paragraph stays a frame link', () => {
    const rec = makeCompactText('t', { text: 'See palette Friday', spans: [{ start: 4, end: 11, link: 'f1' }], left: 600, width: 300 })
    const words = markdownOfText(rec)
    expect(words).toBe('See [palette](#^f1) Friday')
    expect(blocksOfText(accept(rec, words.replace('Friday', 'Monday')))).toEqual([
      { type: 'paragraph', content: [{ text: 'See ' }, { text: 'palette', link: 'f1' }, { text: ' Monday' }] },
    ])
  })

  it('F3: a web link in a changed line stays a web link', () => {
    const rec = makeCompactText('t', { text: 'Ask the plant Friday', left: 600, width: 300 })
    const out = accept(rec, 'Ask [the plant](https://example.com/plant) Monday')
    expect(blocksOfText(out)).toEqual([
      { type: 'paragraph', content: [{ text: 'Ask ' }, { text: 'the plant', url: 'https://example.com/plant' }, { text: ' Monday' }] },
    ])
  })

  it('F3: a frame link the agent adds to a frame on the board becomes a frame link; one to nothing on the board is refused', () => {
    const rec = makeCompactText('t', { text: 'See the spread', left: 600, width: 300 })
    expect(blocksOfText(accept(rec, 'See [the spread](#^f1)'))).toEqual([
      { type: 'paragraph', content: [{ text: 'See ' }, { text: 'the spread', link: 'f1' }] },
    ])
    const board = makeBoard({ frames: [frame], objects: [rec] })
    expect(readDraft([{ kind: 'words', item: 't', words: 'See [the spread](#^nothing)' }], makeDraftContext(board))).toEqual({
      ok: false,
      refusals: ['Change 1: the link to “#^nothing” names no frame on the board.'],
    })
  })

})

// ---- Fix round: F4 one owner for a picture and its caption; F6 accepting some rows -------------

describe('F4: resizing keeps a picture and its caption with one owner, by the rule a hand resize follows', () => {
  it('F4: a frame resized so it no longer covers a picture releases the picture and its caption together', () => {
    const f = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 400, height: 300 })
    const im = makeImage('im', { frameId: 'f', left: 300, top: 200, sourceWidth: 80, sourceHeight: 60 })
    const cap = makeCaption('cap', 'im', { frameId: 'f', left: 300, top: 266, width: 80 })
    const { next } = applyDraft(makeBoard({ frames: [f], objects: [im, cap] }), [{ kind: 'resize', item: 'f', times: 0.5 }])
    expect(next.objects.find((o) => o.id === 'im')!.frameId).toBeUndefined()
    expect(next.objects.find((o) => o.id === 'cap')!.frameId).toBeUndefined()
  })

  it('F4: a picture resized so its centre leaves its frame is owned as by hand (ownerAfterManipulation), and its caption follows', () => {
    const f = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 400, height: 300 })
    const g = makeFrame('g', { name: 'Next', left: 380, top: 200, width: 300, height: 300 })
    const im = makeImage('im', { frameId: 'f', left: 300, top: 200, sourceWidth: 80, sourceHeight: 60 })
    const cap = makeCaption('cap', 'im', { frameId: 'f', left: 300, top: 266, width: 80 })
    const { next } = applyDraft(makeBoard({ frames: [f, g], objects: [im, cap] }), [{ kind: 'resize', item: 'im', times: 3 }])
    // 240 x 180 from (300, 200): centre (420, 290), outside f and inside g
    expect(next.objects.find((o) => o.id === 'im')!.frameId).toBe('g')
    expect(next.objects.find((o) => o.id === 'cap')!.frameId).toBe('g')
  })
})

describe('S2/T12: accepting some rows gives what a proposal holding only those rows would give', () => {
  const read = (board: BoardState, draft: DraftChange[]) => {
    const res = readDraft(draft, makeDraftContext(board))
    if (!res.ok) throw new Error(res.refusals.join('; '))
    return makeProposal(res.items)
  }

  it('T12: a card proposed below K, accepted without the resize of K, goes below K as K is, not below the bottom the resize would give it', () => {
    const k = makeImage('k', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })
    const board = makeBoard({ objects: [k] })
    const proposal = read(board, [
      { kind: 'resize', item: 'k', times: 2 },
      { kind: 'add-text', words: 'Under K', place: { below: 'k' } },
    ])
    const drawn = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen('d'))[1] as ResolvedAddText
    expect(drawn.record.top).toBe(200 + PLACE_GAP) // drawn below K as the resize would leave it
    const result = acceptRows(board, proposal, [2], makeSizer(), makeIdGen('a'))
    expect(result.applied).toEqual([2])
    expect(result.notApplied).toEqual([])
    const card = result.board.objects.find((o) => o.type === 'text')!
    expect({ left: card.left, top: card.top }).toEqual({ left: 0, top: 100 + PLACE_GAP })
  })

  it('T12: of two cards proposed below B, the second accepted alone goes straight below B', () => {
    const b = makeImage('b', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })
    const board = makeBoard({ objects: [b] })
    const proposal = read(board, [
      { kind: 'add-text', words: 'First under B', place: { below: 'b' } },
      { kind: 'add-text', words: 'Second under B', place: { below: 'b' } },
    ])
    const all = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen('d'))
    expect((all[1] as ResolvedAddText).record.top).toBeGreaterThan((all[0] as ResolvedAddText).box.bottom) // drawn below the first
    const result = acceptRows(board, proposal, [2], makeSizer(), makeIdGen('a'))
    const card = result.board.objects.find((o) => o.type === 'text')!
    expect(card.text).toBe('Second under B')
    expect({ left: card.left, top: card.top }).toEqual({ left: 0, top: 100 + PLACE_GAP })
  })

  it('T12: a card accepted without the row that moved a frame away is placed and owned as the board is', () => {
    const f = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 600, height: 400 })
    const inside = makeImage('a', { frameId: 'f', left: 40, top: 40, sourceWidth: 200, sourceHeight: 100 })
    const far = makeImage('far', { left: 2000, top: 0, sourceWidth: 100, sourceHeight: 100 })
    const board = makeBoard({ frames: [f], objects: [inside, far] })
    const proposal = read(board, [
      { kind: 'move', items: ['f'], place: { beside: 'far' } },
      { kind: 'add-text', words: 'Under the picture', place: { below: 'a' } },
    ])
    const result = acceptRows(board, proposal, [2], makeSizer(), makeIdGen('a'))
    const card = result.board.objects.find((o) => o.type === 'text')!
    expect({ left: card.left, top: card.top }).toEqual({ left: 40, top: 140 + PLACE_GAP })
    expect(card.frameId).toBe('f')
    expect(result.board.frames[0]).toEqual(f)
  })

  it('T12/A26: a #name addition an accepted row depends on is accepted with it', () => {
    const board = makeBoard({ objects: [makeImage('b', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })] })
    const proposal = read(board, [
      { kind: 'add-frame', title: 'Moodboard', name: 'mood' },
      { kind: 'add-text', words: 'Loose' },
      { kind: 'add-text', words: 'Inside', place: { in: '#mood' } },
    ])
    const result = acceptRows(board, proposal, [3], makeSizer(), makeIdGen('a'))
    expect(result.applied).toEqual([1, 3])
    expect(result.board.frames.map((fr) => fr.name)).toEqual(['Moodboard'])
    expect(result.board.objects.find((o) => o.type === 'text')!.frameId).toBe(result.board.frames[0]!.id)
  })

  it('T12: an accepted row that cannot be applied is reported, never dropped silently', () => {
    const im = makeImage('im', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })
    const t = makeCompactText('t', { left: 400, top: 0 })
    const board = makeBoard({ objects: [im, t] })
    const proposal = read(board, [
      { kind: 'delete', item: 't' },
      { kind: 'caption', image: 'im', words: 'Words' },
    ])
    const gone = clone(board)
    gone.objects = gone.objects.filter((o) => o.id !== 't')
    const result = acceptRows(gone, proposal, [1, 2, 7], makeSizer(), makeIdGen('a'))
    expect(result.applied).toEqual([2])
    expect(result.notApplied).toEqual([
      { n: 1, why: 'It is already gone.' },
      { n: 7, why: 'The proposal has no change 7.' },
    ])
  })
})

describe('S3/T17: a caption is laid out by the editor’s own rule', () => {
  const read = (board: BoardState, draft: DraftChange[]) => {
    const res = readDraft(draft, makeDraftContext(board))
    if (!res.ok) throw new Error(res.refusals.join('; '))
    return makeProposal(res.items)
  }

  it('T17: a caption above a picture that grows with new words keeps its bottom where it was and stays clear of the picture', () => {
    const im = makeImage('im', { left: 0, top: 40, sourceWidth: 200, sourceHeight: 100 })
    const cap = makeCaption('cap', 'im', { captionSide: 'top', left: 0, top: 14, width: 200, fontSize: 16, text: 'Short', drawnHeight: 20 })
    const board = makeBoard({ objects: [im, cap] })
    const sizer = { textHeight: (t: TextRecord) => (t.text.startsWith('Long') ? 215.6 : 20) }
    const proposal = read(board, [{ kind: 'caption', image: 'im', words: 'Long words about the sleeve' }])
    const next = acceptRows(board, proposal, [1], sizer, makeIdGen()).board
    const after = next.objects.find((o) => o.id === 'cap')!
    expect({ left: after.left, top: after.top }).toEqual({ left: 0, top: -181.6 })
    expect(after.top + 215.6 + 6).toBe(40) // its bottom, a caption gap above the picture
  })

  it('T17: a picture resized narrower rewraps its caption, measured again, and a card placed below the caption clears it', () => {
    const k = makeImage('k', { left: 0, top: 0, scaleX: 1, scaleY: 1, sourceWidth: 240, sourceHeight: 160 })
    const cap = makeCaption('cap', 'k', { left: 0, top: 166, width: 240, fontSize: 16, text: 'Matte blue and white cover with liner notes', drawnHeight: 40 })
    const board = makeBoard({ objects: [k, cap] })
    const sizer = { textHeight: (t: TextRecord) => (t.captionOf !== undefined ? (t.width <= 120 ? 160 : 40) : 30) }
    const proposal = read(board, [
      { kind: 'resize', item: 'k', width: 120 },
      { kind: 'add-text', words: 'Pressing notes', place: { below: 'cap' } },
    ])
    const next = acceptRows(board, proposal, [1, 2], sizer, makeIdGen()).board
    const after = next.objects.find((o) => o.id === 'cap') as TextRecord
    expect({ left: after.left, top: after.top, width: after.width }).toEqual({ left: 0, top: 80 + 6, width: 120 })
    const card = next.objects.find((o) => o.type === 'text' && o.captionOf === undefined)!
    expect(card.top).toBe(after.top + 160 + PLACE_GAP)
    // What the layer draws is the same
    const drawn = resolveItems(proposal.items, proposal, board, sizer, makeIdGen())[1] as ResolvedAddText
    expect(drawn.record.top).toBe(card.top)
  })

  it('T17: changing a caption’s words with a words row lays it out the same way', () => {
    const im = makeImage('im', { left: 0, top: 40, sourceWidth: 200, sourceHeight: 100 })
    const cap = makeCaption('cap', 'im', { captionSide: 'top', left: 0, top: 14, width: 200, fontSize: 16, text: 'Short', drawnHeight: 20 })
    const board = makeBoard({ objects: [im, cap] })
    const sizer = { textHeight: (t: TextRecord) => (t.text.startsWith('Long') ? 215.6 : 20) }
    const proposal = read(board, [{ kind: 'words', item: 'cap', words: 'Long words about the sleeve' }])
    const after = acceptRows(board, proposal, [1], sizer, makeIdGen()).board.objects.find((o) => o.id === 'cap')!
    expect(after.top).toBe(-181.6)
  })
})

describe('S4/T17: a note card’s words are read the way its file is read', () => {
  const frame = makeFrame('f1', { name: 'Sleeves', left: 0, top: 0, width: 400, height: 300 })
  const written = (rec: TextRecord) => writeNoteMarkdown(blocksToNoteDoc(blocksOfText(rec), rec.font))

  it('T17: on a note card a [text](#^id) link stays Obsidian’s block link, as the note reader without frame links reads it', () => {
    const card = makeCompactText('n', { text: 'Old words', noteFile: 'Liner.md', left: 600, width: 300 })
    const words = 'See [Sleeves](#^f1)'
    const { next } = applyDraft(makeBoard({ frames: [frame], objects: [card] }), [{ kind: 'words', item: 'n', words }], new Map([['Liner.md', 'Old words']]))
    const out = next.objects.find((o) => o.id === 'n') as TextRecord
    expect(out).toEqual({ ...withBlocks(card, noteDocToBlocks(readNoteMarkdown(words))), drawnHeight: expect.any(Number) }) // T19
    expect(JSON.stringify(blocksOfText(out))).not.toMatch(/"link":/)
    expect(written(out)).toBe(written(withBlocks(card, noteDocToBlocks(readNoteMarkdown(words)))))
    expect(written(out)).toBe(words)
  })

  it('T17: on a note card a #^ link that names no frame is accepted and kept as written', () => {
    const card = makeCompactText('n', { text: 'Old words', noteFile: 'Liner.md', left: 600, width: 300 })
    const words = 'Back to [the draft](#^x)'
    const { next } = applyDraft(makeBoard({ frames: [frame], objects: [card] }), [{ kind: 'words', item: 'n', words }], new Map([['Liner.md', 'Old words']]))
    expect(written(next.objects.find((o) => o.id === 'n') as TextRecord)).toBe(words)
  })

  it('T17: on a card that is not a note, the same two still make a frame link and are refused', () => {
    const card = makeCompactText('t', { text: 'Old words', left: 600, width: 300 })
    const { next } = applyDraft(makeBoard({ frames: [frame], objects: [card] }), [{ kind: 'words', item: 't', words: 'See [Sleeves](#^f1)' }])
    expect(blocksOfText(next.objects.find((o) => o.id === 't') as TextRecord)).toEqual([{ type: 'paragraph', content: [{ text: 'See ' }, { text: 'Sleeves', link: 'f1' }] }])
    expect(readDraft([{ kind: 'words', item: 't', words: 'Back to [the draft](#^x)' }], makeDraftContext(makeBoard({ frames: [frame], objects: [card] })))).toEqual({
      ok: false,
      refusals: ['Change 1: the link to “#^x” names no frame on the board.'],
    })
  })
})

describe('S5/T16: a blank line stays with the paragraph after it', () => {
  const accept = (text: string, words: string) => {
    const rec = makeCompactText('t', { text, left: 600, width: 300 })
    const { next } = applyDraft(makeBoard({ objects: [rec] }), [{ kind: 'words', item: 't', words }])
    return (next.objects.find((o) => o.id === 't') as TextRecord).text
  }

  it('T16: the blank line above a paragraph the agent changed stays above it', () => {
    expect(accept('Cover design\n\nMatte sleve\nUK issue', 'Cover design\n\nMatte sleeve\n\nUK issue')).toBe('Cover design\n\nMatte sleeve\nUK issue')
  })

  it('T16: last round’s case still holds', () => {
    expect(accept('One\n\nTwo\nThree', 'One\n\nTwo\n\nFour')).toBe('One\n\nTwo\nFour')
    expect(accept('One\n\nTwo\nThree', 'One\n\nThree')).toBe('One\nThree')
  })

  it('T16: two blank lines in a row stay above the changed paragraph after them', () => {
    expect(accept('Cover\n\n\nMatte sleve\nUK issue', 'Cover\n\nMatte sleeve\n\nUK issue')).toBe('Cover\n\n\nMatte sleeve\nUK issue')
  })

  it('T16: when the agent removes the paragraph after a blank line, the blank line goes with it', () => {
    expect(accept('Cover\nInsert\n\nUK issue', 'Cover\n\nInsert')).toBe('Cover\nInsert')
  })

  it('T16: a paragraph the agent adds before a blank-led paragraph gets no blank line; the blank stays with its paragraph', () => {
    expect(accept('Cover\n\nUK issue', 'Cover\n\nPressing plant\n\nUK issue')).toBe('Cover\nPressing plant\n\nUK issue')
  })

  it('T16: blank lines at the very end stay at the end', () => {
    expect(accept('Cover\nUK issue\n\n', 'Cover art\n\nUK issue')).toBe('Cover art\nUK issue\n\n')
    expect(accept('Cover\nUK issue\n\n', 'Cover')).toBe('Cover\n\n')
  })

  it('T16: a blank line before a list whose middle item changes stays above the list', () => {
    const rec = makeBlocksText('b', [
      { type: 'paragraph', content: [{ text: 'Tracks' }] },
      { type: 'paragraph' },
      { type: 'bulletList', items: [
        { blocks: [{ type: 'paragraph', content: [{ text: 'Intro' }] }] },
        { blocks: [{ type: 'paragraph', content: [{ text: 'Midle' }] }] },
        { blocks: [{ type: 'paragraph', content: [{ text: 'Outro' }] }] },
      ] },
    ], { left: 600, width: 300 })
    const { next } = applyDraft(makeBoard({ objects: [rec] }), [{ kind: 'words', item: 'b', words: 'Tracks\n\n- Intro\n- Middle\n- Outro' }])
    expect(blocksOfText(next.objects[0] as TextRecord)).toEqual([
      { type: 'paragraph', content: [{ text: 'Tracks' }] },
      { type: 'paragraph' },
      { type: 'bulletList', items: [
        { blocks: [{ type: 'paragraph', content: [{ text: 'Intro' }] }] },
        { blocks: [{ type: 'paragraph', content: [{ text: 'Middle' }] }] },
        { blocks: [{ type: 'paragraph', content: [{ text: 'Outro' }] }] },
      ] },
    ])
  })

  it('T16: for any text with blank lines and any edit that keeps paragraph P, changed or not, the blank lines directly above P are as many as before (300 seeds)', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rng = createRng(seed + 90_000)
      const count = rng.int(2, 7)
      const blanks = Array.from({ length: count }, () => (rng.chance(0.5) ? rng.int(1, 2) : 0))
      const trailing = rng.chance(0.3) ? rng.int(1, 2) : 0
      // Each paragraph is kept, changed or removed, and a new one may follow it; no two of these touch, so each
      // change stands between paragraphs the agent left alone.
      type Op = { kind: 'keep' | 'change' | 'remove'; i: number } | { kind: 'add'; label: string }
      const ops: Op[] = []
      for (let i = 0; i < count; i++) {
        const last = ops[ops.length - 1]
        const free = !last || last.kind === 'keep'
        const roll = rng.int(0, 9)
        ops.push({ kind: free && roll < 2 ? 'change' : free && roll < 3 ? 'remove' : 'keep', i })
        if (ops[ops.length - 1]!.kind === 'keep' && rng.chance(0.15)) ops.push({ kind: 'add', label: `Added ${i}` })
      }
      // An add must be followed by a paragraph left alone, or by nothing.
      for (let k = 0; k + 1 < ops.length; k++) if (ops[k]!.kind === 'add' && ops[k + 1]!.kind !== 'keep') ops[k + 1] = { kind: 'keep', i: (ops[k + 1] as { i: number }).i }
      const lines: string[] = []
      for (let i = 0; i < count; i++) {
        for (let b = 0; b < blanks[i]!; b++) lines.push('')
        lines.push(`Line ${i} of the sleeve`)
      }
      for (let b = 0; b < trailing; b++) lines.push('')
      const sent = ops.flatMap((op) => (op.kind === 'add' ? [op.label] : op.kind === 'keep' ? [`Line ${op.i} of the sleeve`] : op.kind === 'change' ? [`Line ${op.i} of the cover`] : []))
      if (sent.length === 0) continue
      const out = accept(lines.join('\n'), sent.join('\n\n')).split('\n')
      const at = `seed=${seed} text=${JSON.stringify(lines)} sent=${JSON.stringify(sent)}`
      for (const op of ops) {
        if (op.kind !== 'keep' && op.kind !== 'change') continue
        const line = op.kind === 'keep' ? `Line ${op.i} of the sleeve` : `Line ${op.i} of the cover`
        const k = out.indexOf(line)
        expect(k, `${at}: ${line} kept`).toBeGreaterThanOrEqual(0)
        let above = 0
        while (k - above - 1 >= 0 && out[k - above - 1] === '') above++
        expect(above, `${at}: blank lines above ${line}`).toBe(blanks[op.i])
      }
      for (const op of ops) if (op.kind === 'add') {
        const k = out.indexOf(op.label)
        expect(k > 0 ? out[k - 1] : 'start', `${at}: no blank line above ${op.label}`).not.toBe('')
      }
      let end = 0
      while (end < out.length && out[out.length - 1 - end] === '') end++
      expect(end, `${at}: blank lines at the end`).toBe(trailing)
    }
  })
})

// ---- Fix round 3: T18 the layer draws the end board, T19 a laid-out caption's height, T20 made ---------

describe('T18: what the layer draws for a row is read from the board after every row', () => {
  const read = (board: BoardState, draft: DraftChange[]) => {
    const res = readDraft(draft, makeDraftContext(board))
    if (!res.ok) throw new Error(res.refusals.join('; '))
    return makeProposal(res.items)
  }
  const both = (board: BoardState, proposal: Proposal) => {
    const all = proposal.items.map((i) => i.n)
    return {
      drawn: resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen('e')),
      accepted: acceptRows(board, proposal, all, makeSizer(), makeIdGen('e')).board,
    }
  }
  const recordIn = (board: BoardState, id: string) => [...board.frames, ...board.objects].find((r) => r.id === id)!
  const frameF = () => makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 600, height: 400 })
  const far = () => makeCompactText('far', { text: 'Far away', left: 1300, top: 0, width: 200, drawnHeight: 40 })

  it('T18: a card added in a frame that a later row moves is drawn where Accept all lands it', () => {
    const board = makeBoard({ frames: [frameF()], objects: [far()] })
    const { drawn, accepted } = both(board, read(board, [
      { kind: 'add-text', words: 'Stock samples', place: { in: 'f' } },
      { kind: 'move', items: ['f'], place: { beside: 'far' } },
    ]))
    const card = drawn[0] as ResolvedAddText
    const landed = recordIn(accepted, card.record.id)
    expect(card.record).toEqual(landed)
    expect({ left: card.box.left, top: card.box.top }).toEqual({ left: landed.left, top: landed.top })
    expect(card.record.left).toBeGreaterThan(1300)
  })

  it('T18: a card added below K, which is in a frame a later row moves, is drawn where it lands', () => {
    const k = makeImage('k', { frameId: 'f', left: 40, top: 40, sourceWidth: 200, sourceHeight: 100 })
    const board = makeBoard({ frames: [frameF()], objects: [k, far()] })
    const { drawn, accepted } = both(board, read(board, [
      { kind: 'add-text', words: 'Under K', place: { below: 'k' } },
      { kind: 'move', items: ['f'], place: { beside: 'far' } },
    ]))
    const card = drawn[0] as ResolvedAddText
    expect(card.record.frameId).toBe('f')
    expect(card.record).toEqual(recordIn(accepted, card.record.id))
    expect(card.box.top).toBe(recordIn(accepted, 'k').top + 100 + PLACE_GAP)
  })

  it('T18: a loose card moved into a frame that a later row moves is drawn where it lands', () => {
    const loose = makeCompactText('loose', { text: 'Loose', left: 800, top: 600, width: 200, drawnHeight: 40 })
    const board = makeBoard({ frames: [frameF()], objects: [loose, far()] })
    const { drawn, accepted } = both(board, read(board, [
      { kind: 'move', items: ['loose'], place: { in: 'f' } },
      { kind: 'move', items: ['f'], place: { beside: 'far' } },
    ]))
    const moved = (drawn[0] as ResolvedMove).moves[0]!
    const landed = recordIn(accepted, 'loose')
    expect({ left: moved.left, top: moved.top, frameId: moved.frameId }).toEqual({ left: landed.left, top: landed.top, frameId: 'f' })
    expect({ left: moved.box.left, top: moved.box.top }).toEqual({ left: landed.left, top: landed.top })
  })

  it('T18: a picture added with a caption in a frame that a later row moves is drawn with both where they land', () => {
    const board = makeBoard({ frames: [frameF()], objects: [far()] })
    const images = new Map([['/tmp/a.png', { asset: 'a-1234.png', width: 200, height: 100 }]])
    const res = readDraft([
      { kind: 'add-image', file: '/tmp/a.png', caption: 'Test pressing', place: { in: 'f' } },
      { kind: 'move', items: ['f'], place: { beside: 'far' } },
    ], makeDraftContext(board, new Map(), images))
    if (!res.ok) throw new Error(res.refusals.join('; '))
    const { drawn, accepted } = both(board, makeProposal(res.items))
    const pic = drawn[0]
    if (pic?.kind !== 'add-image' || !pic.caption) throw new Error('no picture')
    const landed = recordIn(accepted, pic.record.id)
    expect(pic.record).toEqual(landed)
    expect(pic.caption).toEqual(recordIn(accepted, pic.caption.id))
    expect({ left: pic.box.left, top: pic.box.top }).toEqual({ left: landed.left, top: landed.top })
    expect(pic.record.left).toBeGreaterThan(1300)
  })

  it('T18: a wire to a frame that a later row moves is drawn with the edges of the end board', () => {
    const f1 = makeFrame('f1', { name: 'Cover', left: 0, top: 0, width: 400, height: 300 })
    const f2 = makeFrame('f2', { name: 'Back', left: 600, top: 0, width: 400, height: 300 })
    const low = makeCompactText('low', { text: 'Low', left: 600, top: 900, width: 200, drawnHeight: 40 })
    const board = makeBoard({ frames: [f1, f2], objects: [low] })
    const { drawn, accepted } = both(board, read(board, [
      { kind: 'add-wire', from: 'f2', to: 'f1' },
      { kind: 'move', items: ['f1'], place: { below: 'low' } },
    ]))
    const wire = drawn.find((r) => r.kind === 'add-wire')!
    if (wire.kind !== 'add-wire') throw new Error('no wire')
    const end = (id: string) => rectOf(recordIn(accepted, id).left, recordIn(accepted, id).top, 400, 300)
    expect({ fromEdge: wire.record.fromEdge, toEdge: wire.record.toEdge }).toEqual(wireEdges(end('f2'), end('f1')))
    expect(wire.record.toEdge).toBe('top')
    expect((accepted.wires ?? []).find((w) => w.id === wire.record.id)).toEqual(wire.record)
  })

  it('T18: for any pending rows, every record and box the layer draws is the one Accept gives for those rows (200 seeds)', () => {
    const images = new Map([['/tmp/a.png', { asset: 'a-1234.png', width: 800, height: 600 }]])
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 60_000)
      const board = generateSequence(seed, 4).steps.at(-1)!.after
      const res = readDraft(generateValidDraft(rng, board, images, { overlap: true }), makeDraftContext(board, new Map(), images))
      if (!res.ok) throw new Error(`seed=${seed}: ${res.refusals.join('; ')}`)
      const proposal = makeProposal(res.items)
      const rows = rng.chance(0.5) ? proposal.items : proposal.items.filter(() => rng.chance(0.6))
      const drawn = resolveItems(rows, proposal, board, makeSizer(), makeIdGen(`t${seed}`))
      const out = acceptRows(board, proposal, rows.map((i) => i.n), makeSizer(), makeIdGen(`t${seed}`)).board
      const at = `seed=${seed}`
      const find = (id: string) => [...out.frames, ...out.objects].find((r) => r.id === id)
      // All four edges of every box drawn are those the returned board gives the same record (T18, T19). Images
      // and turned cards need no skipping: the layer's box and the board's are both `boxOf`, their upright bounds.
      const sameBox = (box: Rect, id: string, what: string) => {
        const rec = find(id)!
        expect(rec, `${at}: ${what} ${id} on the board`).toBeDefined()
        expect(box, `${at}: ${what} ${id} box`).toEqual(boxOf(rec, toBoardDoc(out)))
      }
      for (const r of drawn) {
        switch (r.kind) {
          case 'add-text':
          case 'add-frame':
            expect(r.record, `${at}: row ${r.n} record`).toEqual(find(r.record.id))
            sameBox(r.box, r.record.id, `row ${r.n}`)
            break
          case 'add-image':
            expect(r.record, `${at}: row ${r.n} record`).toEqual(find(r.record.id))
            sameBox(r.box, r.record.id, `row ${r.n}`)
            if (r.caption) expect(r.caption, `${at}: row ${r.n} caption`).toEqual(find(r.caption.id))
            break
          case 'add-wire':
            expect(r.record, `${at}: row ${r.n} wire`).toEqual((out.wires ?? []).find((w) => w.id === r.record.id))
            break
          case 'move':
            for (const m of r.moves) {
              const rec = find(m.id)!
              expect({ left: m.left, top: m.top }, `${at}: row ${r.n} ${m.id}`).toEqual({ left: rec.left, top: rec.top })
              expect(m.frameId, `${at}: row ${r.n} ${m.id} owner`).toBe('type' in rec ? rec.frameId : undefined)
              sameBox(m.box, m.id, `row ${r.n}`)
            }
            break
          case 'resize':
            sameBox(r.box, r.id, `row ${r.n}`)
            break
          case 'words':
            if (r.box) sameBox(r.box, r.id, `row ${r.n}`)
            break
          case 'caption': {
            const cap = out.objects.find((o) => o.type === 'text' && o.captionOf === r.imageId)!
            expect(r.captionBox, `${at}: row ${r.n} caption box`).toBeDefined()
            sameBox(r.captionBox!, cap.id, `row ${r.n} caption`)
            break
          }
          default:
            break
        }
      }
    }
  })
})

describe('T19: a laid-out caption keeps the height it was measured at', () => {
  const read = (board: BoardState, draft: DraftChange[]) => {
    const res = readDraft(draft, makeDraftContext(board))
    if (!res.ok) throw new Error(res.refusals.join('; '))
    return makeProposal(res.items)
  }
  const reload = (board: BoardState): BoardState => {
    const doc = parseDoc(serializeDoc(toBoardDoc(board)))!
    expect(boardStateEqual(doc, board)).toBe(true)
    return { title: doc.title, frames: doc.frames, objects: doc.objects, ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }) }
  }
  const markAccepted = (proposal: Proposal, n: number): Proposal =>
    makeProposal(proposal.items.map((i) => (i.n === n ? { ...i, outcome: { state: 'accepted' as const, at: 1_765_000_001_000 } } : i)))
  const sizer = { textHeight: (t: TextRecord) => (t.captionOf !== undefined ? (t.width <= 120 || t.text.startsWith('Long') ? 160 : 40) : 30) }

  it('T19: a picture narrowed and accepted alone, then a card accepted below its caption, clears the rewrapped caption', () => {
    const k = makeImage('k', { left: 0, top: 0, scaleX: 1, scaleY: 1, sourceWidth: 240, sourceHeight: 160 })
    const cap = makeCaption('cap', 'k', { left: 0, top: 166, width: 240, fontSize: 16, text: 'Matte blue and white cover with liner notes', drawnHeight: 40 })
    const board = makeBoard({ objects: [k, cap] })
    const proposal = read(board, [
      { kind: 'resize', item: 'k', width: 120 },
      { kind: 'add-text', words: 'Back-cover lettering', place: { below: 'cap' } },
    ])
    const narrowed = acceptRows(board, proposal, [1], sizer, makeIdGen('a'))
    const capAfter = narrowed.board.objects.find((o) => o.id === 'cap') as TextRecord
    expect(capAfter.drawnHeight).toBe(160)
    const next = reload(narrowed.board)
    const later = acceptRows(next, markAccepted(proposal, 1), [2], sizer, makeIdGen('b'))
    const card = later.board.objects.find((o) => o.type === 'text' && o.captionOf === undefined)!
    expect(card.top).toBe(capAfter.top + 160 + PLACE_GAP)
  })

  it('T19: a caption row that makes the words longer stores the new height, and a later card clears it', () => {
    const im = makeImage('im', { left: 0, top: 0, scaleX: 1, scaleY: 1, sourceWidth: 240, sourceHeight: 160 })
    const cap = makeCaption('cap', 'im', { left: 0, top: 166, width: 240, fontSize: 16, text: 'Short', drawnHeight: 40 })
    const board = makeBoard({ objects: [im, cap] })
    const proposal = read(board, [
      { kind: 'caption', image: 'im', words: 'Long words about the pressing' },
      { kind: 'add-text', words: 'Under the caption', place: { below: 'cap' } },
    ])
    const first = acceptRows(board, proposal, [1], sizer, makeIdGen('a'))
    expect((first.board.objects.find((o) => o.id === 'cap') as TextRecord).drawnHeight).toBe(160)
    const later = acceptRows(reload(first.board), markAccepted(proposal, 1), [2], sizer, makeIdGen('b'))
    const card = later.board.objects.find((o) => o.type === 'text' && o.captionOf === undefined)!
    expect(card.top).toBe(166 + 160 + PLACE_GAP)
  })

  it('T19: a caption with a fixed height keeps it, and stores no drawn height', () => {
    const k = makeImage('k', { left: 0, top: 0, scaleX: 1, scaleY: 1, sourceWidth: 240, sourceHeight: 160 })
    const cap = makeCaption('cap', 'k', { left: 0, top: 166, width: 240, fontSize: 16, text: 'Matte blue', height: 50 })
    const board = makeBoard({ objects: [k, cap] })
    const out = acceptRows(board, read(board, [{ kind: 'resize', item: 'k', width: 120 }]), [1], sizer, makeIdGen()).board
    const after = out.objects.find((o) => o.id === 'cap') as TextRecord
    expect(after.height).toBe(50)
    expect(after.drawnHeight).toBeUndefined()
    reload(out)
  })
})

describe('T20: acceptRows says which records the additions made', () => {
  const read = (board: BoardState, draft: DraftChange[]) => {
    const res = readDraft(draft, makeDraftContext(board))
    if (!res.ok) throw new Error(res.refusals.join('; '))
    return makeProposal(res.items)
  }

  it('T20: a row accepted alone, and a #name addition pulled in with a row, are listed in row order', () => {
    const t = makeCompactText('t', { left: 400, top: 0 })
    const board = makeBoard({ objects: [t] })
    const proposal = read(board, [
      { kind: 'add-frame', title: 'Moodboard', name: 'mood' },
      { kind: 'add-text', words: 'Loose' },
      { kind: 'add-text', words: 'Inside', place: { in: '#mood' } },
    ])
    const alone = acceptRows(board, proposal, [2], makeSizer(), makeIdGen('a'))
    expect(alone.made).toEqual([{ n: 2, id: alone.board.objects.find((o) => o.type === 'text' && o.text === 'Loose')!.id }])
    const pulled = acceptRows(board, proposal, [3], makeSizer(), makeIdGen('b'))
    expect(pulled.made).toEqual([
      { n: 1, id: pulled.board.frames[0]!.id },
      { n: 3, id: pulled.board.objects.find((o) => o.type === 'text' && o.text === 'Inside')!.id },
    ])
  })

  it('T20: a row reported in notApplied has no entry', () => {
    const t = makeCompactText('t', { left: 400, top: 0 })
    const board = makeBoard({ objects: [t] })
    const proposal = read(board, [{ kind: 'delete', item: 't' }, { kind: 'add-text', words: 'New card' }])
    const gone = clone(board)
    gone.objects = []
    const out = acceptRows(gone, proposal, [1, 2, 9], makeSizer(), makeIdGen('a'))
    expect(out.notApplied.map((x) => x.n)).toEqual([1, 9])
    expect(out.made).toEqual([{ n: 2, id: out.board.objects[0]!.id }])
  })
})

describe('T19: every height the model measures is stored as that text’s drawnHeight in the board returned', () => {
  const read = (board: BoardState, draft: DraftChange[], notes = new Map<string, string>()) => {
    const res = readDraft(draft, makeDraftContext(board, notes))
    if (!res.ok) throw new Error(res.refusals.join('; '))
    return makeProposal(res.items)
  }
  const reload = (board: BoardState): BoardState => {
    const doc = parseDoc(serializeDoc(toBoardDoc(board)))!
    expect(boardStateEqual(doc, board)).toBe(true)
    return { title: doc.title, frames: doc.frames, objects: doc.objects, ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }) }
  }
  const textIn = (board: BoardState, id: string) => board.objects.find((o): o is TextRecord => o.type === 'text' && o.id === id)!
  const boxIn = (board: BoardState, id: string) => boxOf(board.objects.find((o) => o.id === id)!, toBoardDoc(board))
  const overlaps = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  /** Clear by PLACE_GAP: on one axis at least, the gap between the two boxes is PLACE_GAP or more. */
  const clearBy = (a: Rect, b: Rect) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom) >= PLACE_GAP
  const LONG = 'Long notes\n\nAbout the sleeve\n\nAnd the pressing'
  /** Words starting "Long" measure 160 high, a text 150 wide or narrower 160 too, a note card 160; everything else 30. */
  const sizer = { textHeight: (t: TextRecord) => (t.text.startsWith('Long') || t.width <= 150 || t.noteFile !== undefined ? 160 : 30) }

  it('T19 (review): a wrapped new card’s box drawn by the layer is the box the accepted board gives, all four edges', () => {
    const board = makeBoard()
    const proposal = read(board, [{ kind: 'add-text', words: LONG }])
    const drawn = resolveItems(proposal.items, proposal, board, sizer, makeIdGen('r'))[0] as ResolvedAddText
    const out = acceptRows(board, proposal, [1], sizer, makeIdGen('r')).board
    expect(drawn.record).toEqual(textIn(out, drawn.record.id))
    expect(textIn(out, drawn.record.id).drawnHeight).toBe(160)
    expect(boxIn(out, drawn.record.id)).toEqual(drawn.box)
    expect(drawn.box.bottom - drawn.box.top).toBe(160)
  })

  it('T19 (review): a rewording accepted and read back, then a card below it accepted, clears its measured bottom', () => {
    const board = makeBoard({ objects: [makeCompactText('liner', { left: 0, top: 0, text: 'Short', drawnHeight: 30 })] })
    const proposal = read(board, [
      { kind: 'words', item: 'liner', words: LONG },
      { kind: 'add-text', words: 'Further reading', place: { below: 'liner' } },
    ])
    const reworded = reload(acceptRows(board, proposal, [1], sizer, makeIdGen('a')).board)
    const out = acceptRows(reworded, proposal, [2], sizer, makeIdGen('b'))
    expect(textIn(out.board, out.made[0]!.id).top).toBe(160 + PLACE_GAP)
  })

  it('T19 (review): a long new card measured by the tab’s sizer, then a card below it in a second proposal, lands below its measured bottom', () => {
    const tab = makeSizer()
    const first = acceptRows(makeBoard(), read(makeBoard(), [{ kind: 'add-text', words: 'x'.repeat(120) }]), [1], tab, makeIdGen('a'))
    const top = textIn(first.board, first.made[0]!.id)
    expect(top.drawnHeight).toBe(tab.textHeight(top))
    const board = reload(first.board)
    const second = acceptRows(board, read(board, [{ kind: 'add-text', words: 'Below', place: { below: top.id } }]), [1], tab, makeIdGen('b'))
    expect(textIn(second.board, second.made[0]!.id).top).toBe(top.top + tab.textHeight(top) + PLACE_GAP)
  })

  it('T19: a multi-line card added in a frame and accepted alone, then cards added below it, beside it and in the frame, clear it by PLACE_GAP', () => {
    const f = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 900, height: 700 })
    const board = makeBoard({ frames: [f] })
    const first = acceptRows(board, read(board, [{ kind: 'add-text', words: LONG, place: { in: 'f' } }]), [1], sizer, makeIdGen('a'))
    const id = first.made[0]!.id
    const next = reload(first.board)
    const proposal = read(next, [
      { kind: 'add-text', words: 'Under it', place: { below: id } },
      { kind: 'add-text', words: 'Beside it', place: { beside: id } },
      { kind: 'add-text', words: 'Also in the spread', place: { in: 'f' } },
    ])
    for (const n of [1, 2, 3]) {
      const out = acceptRows(next, proposal, [n], sizer, makeIdGen('b'))
      const card = boxIn(out.board, id)
      expect(card.bottom - card.top, `row ${n}`).toBe(160)
      const added = boxIn(out.board, out.made[0]!.id)
      expect(overlaps(card, added), `row ${n} overlaps`).toBe(false)
      expect(clearBy(card, added), `row ${n} clear by PLACE_GAP`).toBe(true)
      if (n === 1) expect(added.top).toBe(card.bottom + PLACE_GAP)
    }
  })

  it('T19: a text made narrower by a resize row, accepted alone, then a card accepted below it, clears its taller wrap', () => {
    const board = makeBoard({ objects: [makeCompactText('tx', { left: 0, top: 0, width: 300, text: 'Notes on the sleeve', drawnHeight: 30 })] })
    const proposal = read(board, [
      { kind: 'resize', item: 'tx', width: 120 },
      { kind: 'add-text', words: 'Under the notes', place: { below: 'tx' } },
    ])
    const narrowed = acceptRows(board, proposal, [1], sizer, makeIdGen('a')).board
    expect(textIn(narrowed, 'tx').drawnHeight).toBe(160)
    const out = acceptRows(reload(narrowed), proposal, [2], sizer, makeIdGen('b'))
    expect(textIn(out.board, out.made[0]!.id).top).toBe(160 + PLACE_GAP)
  })

  it('T19: a note card added by a proposal, accepted, then a card below it clears the card as measured', () => {
    const notes = new Map([['Liner draft.md', '# Liner draft\n\nNote from the file']])
    const noteWords = (file: string) => notes.get(file) ?? null
    const board = makeBoard()
    const first = acceptRows(board, read(board, [{ kind: 'add-text', note: 'Liner draft.md' }], notes), [1], sizer, makeIdGen('a'), noteWords)
    const note = textIn(first.board, first.made[0]!.id)
    expect(note.noteFile).toBe('Liner draft.md')
    expect(note.drawnHeight).toBe(160)
    const next = reload(first.board)
    const out = acceptRows(next, read(next, [{ kind: 'add-text', words: 'Under the note', place: { below: note.id } }]), [1], sizer, makeIdGen('b'), noteWords)
    expect(textIn(out.board, out.made[0]!.id).top).toBe(note.top + 160 + PLACE_GAP)
  })

  it('T19: a text with a fixed height that is reworded keeps its height and stores no drawn height', () => {
    const board = makeBoard({ objects: [makeCompactText('fixed', { left: 0, top: 0, text: 'Short', height: 50 })] })
    const out = acceptRows(board, read(board, [{ kind: 'words', item: 'fixed', words: LONG }]), [1], sizer, makeIdGen()).board
    expect(textIn(out, 'fixed').height).toBe(50)
    expect(textIn(out, 'fixed').drawnHeight).toBeUndefined()
    reload(out)
  })

  it('T19: a text no row measured keeps the drawn height it had', () => {
    const board = makeBoard({ objects: [makeCompactText('kept', { left: 0, top: 0, text: 'Long but untouched', drawnHeight: 44 })] })
    const out = acceptRows(board, read(board, [{ kind: 'add-text', words: 'Elsewhere' }]), [1], sizer, makeIdGen()).board
    expect(textIn(out, 'kept').drawnHeight).toBe(44)
  })

  it('T19: a caption already wider than its picture, reworded, with a card added below it in the same proposal: the card clears the rewrapped caption', () => {
    const capSizer = { textHeight: (t: TextRecord) => (t.captionOf !== undefined ? (t.width <= 120 ? 160 : 40) : 30) }
    const im = makeImage('im', { left: 0, top: 0, scaleX: 1, scaleY: 1, sourceWidth: 120, sourceHeight: 100 })
    const cap = makeCaption('cap', 'im', { left: 0, top: 106, fontSize: 16, width: 240, text: 'Short', drawnHeight: 23 })
    const board = makeBoard({ objects: [im, cap] })
    const proposal = read(board, [
      { kind: 'words', item: 'cap', words: 's'.repeat(120) },
      { kind: 'add-text', words: 'Below the caption', place: { below: 'cap' } },
    ])
    const drawn = resolveItems(proposal.items, proposal, board, capSizer, makeIdGen('c'))
    const out = acceptRows(board, proposal, [1, 2], capSizer, makeIdGen('c'))
    const after = textIn(out.board, 'cap')
    expect(after.width).toBe(120)
    expect(after.drawnHeight).toBe(160)
    expect((drawn[0] as ResolvedItem & { box: Rect }).box).toEqual(boxIn(out.board, 'cap'))
    expect(textIn(out.board, out.made[0]!.id).top).toBe(106 + 160 + PLACE_GAP)
  })

  it('T19: a caption above its picture, reworded longer, is placed with the height measured and its bottom stays a caption gap above the picture', () => {
    const capSizer = { textHeight: (t: TextRecord) => (t.captionOf !== undefined && t.text.startsWith('Long') ? 160 : 40) }
    const im = makeImage('im', { left: 0, top: 300, scaleX: 1, scaleY: 1, sourceWidth: 240, sourceHeight: 100 })
    const cap = makeCaption('cap', 'im', { left: 0, top: 254, fontSize: 16, width: 240, text: 'Short', captionSide: 'top', drawnHeight: 40 })
    const board = makeBoard({ objects: [im, cap] })
    const proposal = read(board, [{ kind: 'caption', image: 'im', words: 'Long words about the pressing' }])
    const out = acceptRows(board, proposal, [1], capSizer, makeIdGen()).board
    expect(textIn(out, 'cap').drawnHeight).toBe(160)
    expect(boxIn(out, 'cap')).toEqual({ left: 0, top: 300 - 6 - 160, right: 240, bottom: 300 - 6 })
    reload(out)
  })

  it('T19/A6: the stored heights leave every other pending row of the proposal pending, and another proposal’s rows too', () => {
    const im = makeImage('im', { left: 600, top: 0, scaleX: 1, scaleY: 1, sourceWidth: 240, sourceHeight: 100 })
    const cap = makeCaption('cap', 'im', { left: 600, top: 106, fontSize: 16, width: 240, text: 'Caption words', drawnHeight: 40 })
    const liner = makeCompactText('liner', { left: 0, top: 0, text: 'Short', drawnHeight: 30 })
    const wide = makeCompactText('wide', { left: 0, top: 400, width: 300, text: 'Wide notes', drawnHeight: 30 })
    const other = makeCompactText('other', { left: 0, top: 700, text: 'Other', drawnHeight: 30 })
    const board = makeBoard({ objects: [im, cap, liner, wide, other] })
    const proposal = read(board, [
      { kind: 'add-text', words: LONG },
      { kind: 'words', item: 'liner', words: LONG },
      { kind: 'resize', item: 'wide', width: 120 },
      { kind: 'resize', item: 'im', width: 120 },
      { kind: 'add-text', words: 'Under the liner', place: { below: 'liner' } },
      { kind: 'move', items: ['other'], place: { beside: 'wide' } },
    ])
    const elsewhere = [read(board, [{ kind: 'caption', image: 'im', words: 'Another caption' }]), read(board, [{ kind: 'words', item: 'cap', words: 'Other words' }])]
    const noNotes = () => null
    for (const k of proposal.items) {
      const out = acceptRows(board, proposal, [k.n], sizer, makeIdGen('a'))
      expect(out.applied, `row ${k.n}`).toEqual([k.n])
      const marked = makeProposal(proposal.items.map((i) => (i.n === k.n ? { ...i, outcome: { state: 'accepted' as const, at: 1_765_000_001_000, ...(out.made[0] && { made: out.made[0].id }) } } : i)))
      for (const i of marked.items) if (i.n !== k.n) expect(statusOf(i, marked, out.board, noNotes), `after row ${k.n}, row ${i.n}`).toEqual({ state: 'pending' })
      for (const [j, other] of elsewhere.entries()) expect(statusOf(other.items[0]!, other, out.board, noNotes), `after row ${k.n}, other proposal ${j}`).toEqual({ state: 'pending' })
    }
  })
})
