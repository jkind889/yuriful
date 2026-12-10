/**
 * Rule tests for Step 7a accepting resolved items and A5 Markdown line preservation
 * (docs/agent-canvas-slice-7-plan.md, rules A3, A5, A18, A20, A24, A26). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import { parseDoc, serializeDoc, valuesEqual } from '../doc.ts'
import { noteDocToBlocks, readNoteMarkdown } from '../notes/index.ts'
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
import { acceptItems, acceptRows } from './accept.ts'
import { parseProposal, readDraft } from './draft.ts'
import {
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
import { captionOfImage as captionOf, findRecord } from './shared.ts'
import { ownerAfterManipulation } from '../frames.ts'
import { boxOf } from '../sizes.ts'
import type { DraftChange, ProposalItem, ResolvedAddFrame, ResolvedAddText, ResolvedItem } from './types.ts'

function applyDraft(board: BoardState, draft: DraftChange[], notes: ReadonlyMap<string, string> = new Map(), images: ReadonlyMap<string, { asset: string; width: number; height: number }> = new Map()) {
  const read = readDraft(draft, makeDraftContext(board, notes, images))
  expect(read.ok).toBe(true)
  if (!read.ok) throw new Error(read.refusals.join('; '))
  const proposal = makeProposal(read.items)
  const resolved = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen())
  const next = acceptItems(board, resolved)
  assertValidBoard(next, 'acceptItems round-trip')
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

// ---- A20, A24, A18, A26: every kind applied by acceptItems ---------------------------------

describe('A20/A24: acceptItems applies every proposal kind and round-trips through serializeDoc/parseDoc', () => {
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
    const resolved = resolveItems([proposal.items[1]!], proposal, board, makeSizer(60), makeIdGen())
    const next = acceptItems(board, resolved)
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
    const i1Before = board.objects.find((o) => o.id === 'i1') as ImageRecord
    const c1Before = board.objects.find((o) => o.id === 'c1') as TextRecord

    const { next } = applyDraft(board, [{ kind: 'move', items: ['i1'], place: { in: 'f2' } }], notes, images)
    const i1After = next.objects.find((o) => o.id === 'i1') as ImageRecord
    const c1After = next.objects.find((o) => o.id === 'c1') as TextRecord

    const dx = i1After.left - i1Before.left
    const dy = i1After.top - i1Before.top
    expect(i1After.frameId).toBe('f2')
    expect(c1After.frameId).toBe('f2')
    expect(c1After.left).toBeCloseTo(c1Before.left + dx, 1)
    expect(c1After.top).toBeCloseTo(c1Before.top + dy, 1)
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

  it('A3: acceptItems never mutates its input board or resolved list', () => {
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
    const resolved = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen())
    const boardSnap = clone(board)
    const resolvedSnap = clone(resolved)

    acceptItems(board, resolved)
    expect(board).toEqual(boardSnap)
    expect(resolved).toEqual(resolvedSnap)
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

describe('Seeded properties (200 seeds): acceptItems round-trip, isolation and full determinism', () => {
  const images = new Map([['/tmp/a.png', { asset: 'a-1234.png', width: 800, height: 600 }]])

  it('A20/A24: acceptItems reads back through serializeDoc/parseDoc unchanged and changes no unreferenced record (200 seeds)', () => {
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
      const next = acceptItems(board, resolved)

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

      const acc1 = acceptItems(board, res1)
      const acc2 = acceptItems(board, res2)
      expect(acc1, `seed=${seed}: acceptItems`).toEqual(acc2)

      // Unused type check: confirm ResolvedAddFrame compiles cleanly when narrowed
      const framesAdded = res1.filter((x): x is ResolvedAddFrame => x.kind === 'add-frame')
      expect(framesAdded.length).toBe(res2.filter((x) => x.kind === 'add-frame').length)
    }
  })
})

// ---- A20 over subsets, and T3 when accepting --------------------------------------------------

describe('A20 over subsets (200 seeds) and T3: accepting part of a proposal', () => {
  const images = new Map([['/tmp/a.png', { asset: 'a-1234.png', width: 800, height: 600 }]])

  it('A20/F6: accepting any subset of rows drawn together gives each accepted row its effect and no other row any (200 seeds, overlapping rows)', () => {
    let overlapping = 0
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 50_000)
      const seq = generateSequence(seed, 4)
      const board = seq.steps[seq.steps.length - 1]!.after
      const read = readDraft(generateValidDraft(rng, board, images, { overlap: true }), makeDraftContext(board, new Map(), images))
      if (!read.ok) throw new Error(`seed=${seed}: ${read.refusals.join('; ')}`)
      const proposal = makeProposal(read.items)
      const sizer = makeSizer()
      const resolved = resolveItems(proposal.items, proposal, board, sizer, makeIdGen(`u${seed}`))
      const targets = resolved.flatMap((r) => (r.kind === 'move' ? r.moves.map((m) => m.id) : r.kind === 'resize' || r.kind === 'words' ? [r.id] : r.kind === 'caption' ? [r.imageId] : []))
      if (new Set(targets).size < targets.length) overlapping++
      const accept = resolved.map((r) => r.n).filter(() => rng.chance(0.5))
      const byN = new Map(resolved.map((r) => [r.n, r]))
      const wanted = new Set<number>()
      const pull = (n: number) => {
        if (wanted.has(n)) return
        wanted.add(n)
        for (const d of byN.get(n)!.dependsOn ?? []) pull(d)
      }
      for (const n of accept) pull(n)
      const order = [...wanted].sort((a, b) => a - b)
      const result = acceptRows(board, resolved, accept, sizer)
      const at = `seed=${seed} accept=[${accept}]`

      // Every accepted row (and each #name addition it needs) is applied or reported; no other row is.
      expect([...result.applied, ...result.notApplied.map((x) => x.n)].sort((a, b) => a - b), `${at}: accounted`).toEqual(order)
      expect(result.notApplied, `${at}: every row applies`).toEqual([])

      // Each row's effect, on the board with the accepted rows before it applied
      const prefix = (k: number) => acceptRows(board, resolved, order.filter((n) => n <= k), sizer).board
      let before = board
      for (const n of order) {
        const r = byN.get(n)!
        const after = prefix(n)
        const obj = (id: string) => after.objects.find((o) => o.id === id)
        const hasFrame = (id: string | undefined) => id !== undefined && before.frames.some((f) => f.id === id)
        const ownerByHand = (current: string | undefined, box: { left: number; top: number; right: number; bottom: number }, co: ReadonlySet<string>) =>
          ownerAfterManipulation(current, { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }, after.frames, co)
        const row = `${at} row ${n} (${r.kind})`
        switch (r.kind) {
          case 'add-text':
          case 'add-image': {
            const rec = obj(r.record.id)!
            expect(rec, `${row}: made`).toBeDefined()
            expect({ left: rec.left, top: rec.top }, `${row}: at its drawn place`).toEqual({ left: r.record.left, top: r.record.top })
            const owner = r.placedIn !== undefined && hasFrame(r.placedIn) ? r.placedIn : ownerByHand(undefined, r.box, new Set())
            expect(rec.frameId, `${row}: owner`).toBe(owner)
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
            const co = new Set(r.moves.filter((m) => hasFrame(m.id)).map((m) => m.id))
            for (const m of r.moves) {
              const rec = obj(m.id) ?? after.frames.find((f) => f.id === m.id)!
              expect({ left: rec.left, top: rec.top }, `${row}: ${m.id} at its drawn place`).toEqual({ left: m.left, top: m.top })
              if (!('type' in rec)) continue
              const was = before.objects.find((o) => o.id === m.id)!
              const owner = r.placedIn !== undefined && hasFrame(r.placedIn) ? r.placedIn : ownerByHand(was.frameId, boxOf(rec, toBoardDoc(after)), co)
              expect(rec.frameId, `${row}: ${m.id} owner`).toBe(owner)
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
      const appliedRows = resolved.filter((r) => wanted.has(r.n))
      const allowedNew = new Set(appliedRows.flatMap(madeBy))
      const ids = [...next.frames, ...next.objects, ...(next.wires ?? [])].map((x) => x.id)
      for (const id of ids) {
        if (findRecord(board, id) || (board.wires ?? []).some((w) => w.id === id)) continue
        expect(allowedNew.has(id), `${at}: ${id} made only by an accepted row`).toBe(true)
      }
      const touched = touchedExistingIds(board, appliedRows)
      for (const o of board.objects) if (!touched.has(o.id)) expect(next.objects.find((x) => x.id === o.id), `${at}: untouched ${o.id}`).toEqual(o)
      for (const f of board.frames) if (!touched.has(f.id)) expect(next.frames.find((x) => x.id === f.id), `${at}: untouched ${f.id}`).toEqual(f)

      const back = parseDoc(serializeDoc(toBoardDoc(next)))
      expect(back, `${at}: parseDoc`).not.toBeNull()
      expect(boardStateEqual(back!, next), `${at}: round-trip equality`).toBe(true)
    }
    expect(overlapping, 'drafts with two rows on one item').toBeGreaterThan(50)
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
    const afterFrame = acceptItems(board, frameOnly)
    const made = (frameOnly[0] as ResolvedAddFrame).record.id
    const later = makeProposal(
      proposal.items.map((item) => (item.n === 1 ? { ...item, outcome: { state: 'accepted' as const, at: 1_765_000_001_000, made } } : item)),
    )
    const text = resolveItems([later.items[1]!], later, afterFrame, makeSizer(60), makeIdGen('b'))
    expect(text.map((r) => r.kind)).toEqual(['add-text'])
    const next = acceptItems(afterFrame, text)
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
    expect(out).toEqual(withBlocks(rec, mergedBlocksPlain(rec, words)))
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
      const next = acceptItems(board, resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen()))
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
    const next = acceptItems(later, resolveItems(proposal.items, proposal, later, makeSizer(), makeIdGen()))
    expect(next.objects.map((o) => [o.id, o.type === 'text' ? o.captionOf : 'image'])).toEqual([['cap', undefined]])
  })
})

// ---- Fix round: F3 links in an agent's words, F9 blank paragraphs ----------------------------

describe('F3/F9: links and blank paragraphs survive an agent’s edit', () => {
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

  it('F9: blank paragraphs between unchanged lines are kept when a line elsewhere changes', () => {
    const rec = makeCompactText('t', { text: 'One\n\nTwo\nThree', left: 600, width: 300 })
    expect(markdownOfText(rec)).toBe('One\n\nTwo\n\nThree')
    expect(accept(rec, 'One\n\nTwo\n\nFour').text).toBe('One\n\nTwo\nFour')
    // A blank paragraph next to a line the agent removed goes with it
    expect(accept(rec, 'One\n\nThree').text).toBe('One\nThree')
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

describe('F6: accepting some rows does what those rows say, whatever the others were', () => {
  const resolveAll = (board: BoardState, draft: DraftChange[]) => {
    const read = readDraft(draft, makeDraftContext(board))
    if (!read.ok) throw new Error(read.refusals.join('; '))
    const proposal = makeProposal(read.items)
    return resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen())
  }

  it('F6: of two caption rows on an uncaptioned picture, accepting only the second makes a caption with its words; both: the later wins', () => {
    const im = makeImage('im', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })
    const board = makeBoard({ objects: [im] })
    const resolved = resolveAll(board, [
      { kind: 'caption', image: 'im', words: 'First words' },
      { kind: 'caption', image: 'im', words: 'Second words' },
    ])
    const second = acceptRows(board, resolved, [2], makeSizer())
    expect(second.applied).toEqual([2])
    expect(second.notApplied).toEqual([])
    const captions = second.board.objects.filter((o): o is TextRecord => o.type === 'text' && o.captionOf === 'im')
    expect(captions.map((c) => c.text)).toEqual(['Second words'])
    const both = acceptRows(board, resolved, [1, 2], makeSizer())
    expect(both.applied).toEqual([1, 2])
    expect(both.board.objects.filter((o): o is TextRecord => o.type === 'text' && o.captionOf === 'im').map((c) => c.text)).toEqual(['Second words'])
  })

  it('F6: a card accepted without the row that moved a frame away keeps its drawn place and is owned as the board now is', () => {
    const f = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 600, height: 400 })
    const anchor = makeImage('a', { left: 40, top: -120, sourceWidth: 200, sourceHeight: 100 })
    const far = makeImage('far', { left: 2000, top: 0, sourceWidth: 100, sourceHeight: 100 })
    const board = makeBoard({ frames: [f], objects: [anchor, far] })
    const resolved = resolveAll(board, [
      { kind: 'move', items: ['f'], place: { beside: 'far' } },
      { kind: 'add-text', words: 'Under the anchor', place: { below: 'a' } },
    ])
    const drawn = resolved[1] as ResolvedAddText
    expect(drawn.record.frameId).toBeUndefined() // drawn with the frame moved away
    const result = acceptRows(board, resolved, [2], makeSizer())
    expect(result.applied).toEqual([2])
    const card = result.board.objects.find((o) => o.id === drawn.record.id)!
    expect({ left: card.left, top: card.top }).toEqual({ left: drawn.record.left, top: drawn.record.top })
    expect(card.frameId).toBe('f')
    expect(result.board.frames[0]).toEqual(f)
  })

  it('F6: an accepted row that cannot be applied is reported, never dropped silently', () => {
    const im = makeImage('im', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })
    const t = makeCompactText('t', { left: 400, top: 0 })
    const board = makeBoard({ objects: [im, t] })
    const resolved = resolveAll(board, [
      { kind: 'delete', item: 't' },
      { kind: 'caption', image: 'im', words: 'Words' },
    ])
    const gone = clone(board)
    gone.objects = gone.objects.filter((o) => o.id !== 't')
    const result = acceptRows(gone, resolved, [1, 2, 7], makeSizer())
    expect(result.applied).toEqual([2])
    expect(result.notApplied.map((x) => x.n)).toEqual([1, 7])
    for (const x of result.notApplied) expect(x.why.length).toBeGreaterThan(0)
  })
})
