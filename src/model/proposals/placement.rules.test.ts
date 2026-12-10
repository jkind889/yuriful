/**
 * Rule tests for Step 7a placement and item resolution (docs/agent-canvas-slice-7-plan.md,
 * rules A9, A11 to A18, A26, P3 to P8). Written before the implementation.
 *
 * The six fixtures from `docs/agent-canvas-placement-questions/make.cjs` are scaled 4x into
 * board units (`GAP = 6` -> `PLACE_GAP = 24`) and checked against the independent oracle in
 * `proposals.testkit.ts`.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_FRAME_SCREEN, MIN_FRAME_SIZE, ownerAfterManipulation } from '../frames.ts'
import { clone, createRng, makeBoard, makeCompactText, makeFrame, makeImage, makeWire, toBoardDoc } from '../opsRules.testkit.ts'
import { boxOf } from '../sizes.ts'
import { fitImageScale } from '../viewport.ts'
import type { Rect, Size } from '../viewport.ts'
import { readDraft } from './draft.ts'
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
  makeDraftContext,
  makeIdGen,
  makeProposal,
  makeSizer,
  oracleClear,
  oracleNear,
  oraclePlaceAnywhere,
  oraclePlaceBelow,
  oraclePlaceBeside,
  oraclePlaceInFrame,
  rectOf,
} from './proposals.testkit.ts'
import type { ResolvedAddFrame, ResolvedAddImage, ResolvedAddText, ResolvedAddWire, ResolvedMove } from './types.ts'

/** Default new-text width at 100% zoom (`fontSize 24 * 10 + 2 * pad.x 24 = 288`, `Editor.ts`). */
const DEFAULT_NEW_TEXT_WIDTH = 288

// ---- A11 & A13: the six scenes from make.cjs (owner picks: 1A, 2A, 3A, 4A, 5B, 6A) ---------

describe('A11/A13: make.cjs chosen-option fixtures in board units (4x scale, PLACE_GAP = 24)', () => {
  it('A11/A13/P3: Question 1 Option A — below B with space free lines up left edges one PLACE_GAP (24) under B', () => {
    expect(PLACE_GAP).toBe(24)
    // make.cjs q1(): A=(18,22,44,58), B=(70,22,80,58), GAP=6 -> 4x board units
    const A = rectOf(72, 88, 176, 232)
    const B = rectOf(280, 88, 320, 232)
    const size: Size = { width: 320, height: 112 }

    const got = placeBelow(B, size, [A, B])
    const expected = oraclePlaceBelow(B, size, [A, B], PLACE_GAP)
    expect(got).toEqual({ x: 280, y: 344 })
    expect(got).toEqual(expected)
  })

  it('A11/P4: Question 2 Option A — below B with C in the way slides down B’s column past C', () => {
    // make.cjs q2(): B=(70,22,70,40), C=(40,68,96,80), N=(50,38), GAP=6 -> 4x board units
    const B = rectOf(280, 88, 280, 160)
    const C = rectOf(160, 272, 384, 320)
    const N: Size = { width: 200, height: 152 }

    const got = placeBelow(B, N, [B, C])
    const expected = oraclePlaceBelow(B, N, [B, C], PLACE_GAP)
    expect(got).toEqual({ x: 280, y: 616 })
    expect(got).toEqual(expected)
  })

  it('A11/P5: Question 3 Option A — beside B with C on the right slides further right past C', () => {
    // make.cjs q3(): B=(54,30,55,55), C=(115,30,45,40), N=(40,40), GAP=6 -> 4x board units
    const B = rectOf(216, 120, 220, 220)
    const C = rectOf(460, 120, 180, 160)
    const N: Size = { width: 160, height: 160 }

    const got = placeBeside(B, N, [B, C])
    const expected = oraclePlaceBeside(B, N, [B, C], PLACE_GAP)
    expect(got).toEqual({ x: 664, y: 120 })
    expect(got).toEqual(expected)
  })

  it('A11/P6: Question 4 Option A — in frame Sleeves finds the first gap in reading order (top right)', () => {
    // make.cjs q4(): frame=(19,20,190,150), 2x2 photos leaving top-right gap, N=(48,30) -> 4x board units
    const fx = 76
    const fy = 80
    const frame = rectOf(fx, fy, 760, 600)
    const items: Rect[] = [
      rectOf(fx + 24, fy + 24, 240, 200),
      rectOf(fx + 288, fy + 24, 200, 200),
      rectOf(fx + 24, fy + 248, 240, 160),
      rectOf(fx + 288, fy + 248, 200, 160),
    ]
    const N: Size = { width: 192, height: 120 }

    const got = placeInFrame(frame, N, items)
    const expected = oraclePlaceInFrame(frame, N, items, PLACE_GAP)
    expect(got).toEqual({ x: fx + 512, y: fy + 24 })
    expect(got).toEqual(expected)
  })

  it('A13/P6: a full frame keeps its height and the new item runs past the bottom edge without overlapping', () => {
    const frame = rectOf(0, 0, 400, 260)
    const full = [rectOf(24, 24, 352, 212)]
    const N: Size = { width: 200, height: 100 }

    const got = placeInFrame(frame, N, full)
    const expected = oraclePlaceInFrame(frame, N, full, PLACE_GAP)
    expect(got).toEqual(expected)
    expect(got.y).toBe(260) // 24 + 212 + 24 = 260, running past frame bottom
    expect(oracleClear(rectOf(got.x, got.y, N.width, N.height), full, PLACE_GAP)).toBe(true)
  })

  it('A11/P7: Question 5 Option B — wherever it fits goes to the right of everything, level with the board’s top', () => {
    // make.cjs q5(): 6 items scaled 4x into board units
    const items: Rect[] = [
      rectOf(56, 120, 176, 144),
      rectOf(256, 104, 144, 200),
      rectOf(424, 136, 160, 128),
      rectOf(88, 296, 160, 160),
      rectOf(480, 296, 136, 176),
      rectOf(56, 488, 200, 104),
    ]
    const N: Size = { width: 160, height: 120 }

    const got = placeAnywhere(N, items)
    const expected = oraclePlaceAnywhere(N, items, PLACE_GAP)
    expect(got).toEqual({ x: 640, y: 104 })
    expect(got).toEqual(expected)
    expect(placeAnywhere(N, [])).toEqual({ x: 0, y: 0 })
  })

  it('A11/P8: Question 6 Option A — three cards all below B stack downward in the order given', () => {
    // make.cjs q6(): B=(20,22,60,45), N=(60,22) -> 4x board units
    const B = makeImage('b', { left: 80, top: 88, scaleX: 1, scaleY: 1, sourceWidth: 240, sourceHeight: 180 })
    const board = makeBoard({ objects: [B] })
    const read = readDraft(
      [
        { kind: 'add-text', words: 'Card 1', place: { below: 'b' } },
        { kind: 'add-text', words: 'Card 2', place: { below: 'b' } },
        { kind: 'add-text', words: 'Card 3', place: { below: 'b' } },
      ],
      makeDraftContext(board),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)
    const resolved = resolveItems(proposal.items, proposal, board, makeSizer(88), makeIdGen()) as ResolvedAddText[]

    expect(resolved.map((r) => ({ x: r.record.left, y: r.record.top, w: r.record.width }))).toEqual([
      { x: 80, y: 292, w: 240 },
      { x: 80, y: 404, w: 240 },
      { x: 80, y: 516, w: 240 },
    ])
  })
})

// ---- A11: 200 seeded random scenes against the reference oracle ----------------------------

describe('A11: placement functions match the make.cjs oracle over 200 seeded random scenes', () => {
  it('A11/A13: placeBelow matches the oracle across 200 seeded scenes', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 1000)
      const target = rectOf(rng.int(-200, 400), rng.int(-200, 400), rng.int(80, 320), rng.int(60, 240))
      const size: Size = { width: rng.int(80, 320), height: rng.int(60, 200) }
      const others: Rect[] = [
        target,
        ...Array.from({ length: rng.int(0, 8) }, () =>
          rectOf(rng.int(-250, 700), rng.int(-200, 900), rng.int(60, 260), rng.int(50, 200)),
        ),
      ]
      expect(placeBelow(target, size, others), `seed=${seed}`).toEqual(oraclePlaceBelow(target, size, others, PLACE_GAP))
    }
  })

  it('A11/A13: placeBeside matches the oracle across 200 seeded scenes', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 2000)
      const target = rectOf(rng.int(-200, 400), rng.int(-200, 400), rng.int(80, 320), rng.int(60, 240))
      const size: Size = { width: rng.int(80, 280), height: rng.int(60, 200) }
      const others: Rect[] = [
        target,
        ...Array.from({ length: rng.int(0, 8) }, () =>
          rectOf(rng.int(-200, 900), rng.int(-250, 700), rng.int(60, 240), rng.int(50, 200)),
        ),
      ]
      expect(placeBeside(target, size, others), `seed=${seed}`).toEqual(oraclePlaceBeside(target, size, others, PLACE_GAP))
    }
  })

  it('A11/A13: placeInFrame matches the oracle across 200 seeded scenes (both with gaps and full)', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 3000)
      const fx = rng.int(-100, 200)
      const fy = rng.int(-100, 200)
      const fw = rng.int(260, 560)
      const fh = rng.int(200, 440)
      const frame = rectOf(fx, fy, fw, fh)
      const insideW = fw - 2 * PLACE_GAP
      const size: Size = { width: rng.int(60, Math.min(200, insideW)), height: rng.int(50, 140) }
      const others: Rect[] = Array.from({ length: rng.int(0, 6) }, () =>
        rectOf(
          fx + PLACE_GAP + rng.int(0, Math.max(0, insideW - 80)),
          fy + PLACE_GAP + rng.int(0, Math.max(0, fh - 2 * PLACE_GAP - 60)),
          rng.int(60, 160),
          rng.int(50, 140),
        ),
      )
      expect(placeInFrame(frame, size, others), `seed=${seed}`).toEqual(oraclePlaceInFrame(frame, size, others, PLACE_GAP))
    }
  })

  it('A11/A13: placeAnywhere matches the oracle across 200 seeded scenes', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 4000)
      const size: Size = { width: rng.int(80, 320), height: rng.int(60, 240) }
      const others: Rect[] = Array.from({ length: rng.int(0, 10) }, () =>
        rectOf(rng.int(-400, 800), rng.int(-400, 800), rng.int(40, 300), rng.int(40, 240)),
      )
      expect(placeAnywhere(size, others), `seed=${seed}`).toEqual(oraclePlaceAnywhere(size, others, PLACE_GAP))
    }
  })
})

// ---- A12, A14, A15, A16, A17, A18, A9, A26 -------------------------------------------------

describe('A12–A18, A9, A26: sizes, moves, wires, frames, ownership and dependencies', () => {
  it('A12: below B takes B’s width; elsewhere defaults; wider than a frame’s inside is brought down to it', () => {
    const narrowFrame = makeFrame('fNarrow', { name: 'Narrow', left: 1000, top: 0, width: 220, height: 400 }) // inside = 172
    const wideImg = makeImage('b', { left: 40, top: 40, scaleX: 1, scaleY: 1, sourceWidth: 360, sourceHeight: 200 })
    const board = makeBoard({ frames: [narrowFrame], objects: [wideImg] })
    const images = new Map([
      ['/tmp/big.png', { asset: 'big.png', width: 1200, height: 600 }],
    ])

    const read = readDraft(
      [
        { kind: 'add-text', words: 'Below B text', place: { below: 'b' } },
        { kind: 'add-image', file: '/tmp/big.png', place: { below: 'b' } },
        { kind: 'add-text', words: 'Beside B default width', place: { beside: 'b' } },
        { kind: 'add-image', file: '/tmp/big.png' }, // anywhere -> fitImageScale(1200, 600, 480) = 0.4 -> 480x240
        { kind: 'add-text', words: 'Clamped inside narrow frame', place: { in: 'fNarrow' } },
        { kind: 'add-image', file: '/tmp/big.png', place: { in: 'fNarrow' } },
      ],
      makeDraftContext(board, new Map(), images),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)
    const resolved = resolveItems(proposal.items, proposal, board, makeSizer(100), makeIdGen())

    // 1. Text below B takes B's width (360)
    const textBelow = resolved[0] as ResolvedAddText
    expect(textBelow.record.width).toBe(360)
    expect(textBelow.record.surface).toBe('card')

    // 2. Image below B scales to B's width (360 / 1200 = 0.3)
    const imgBelow = resolved[1] as ResolvedAddImage
    expect(imgBelow.record.scaleX).toBeCloseTo(360 / 1200, 4)
    expect(imgBelow.record.scaleY).toBeCloseTo(360 / 1200, 4)
    expect(imgBelow.box.right - imgBelow.box.left).toBeCloseTo(360, 1)

    // 3. Text beside B takes default new text width (288)
    const textBeside = resolved[2] as ResolvedAddText
    expect(textBeside.record.width).toBe(DEFAULT_NEW_TEXT_WIDTH)

    // 4. Image anywhere uses fitImageScale (longest side 480)
    const imgAny = resolved[3] as ResolvedAddImage
    const expectedScale = fitImageScale(1200, 600, 480)
    expect(imgAny.record.scaleX).toBeCloseTo(expectedScale, 4)
    expect(imgAny.record.scaleY).toBeCloseTo(expectedScale, 4)

    // 5. Text in narrow frame is clamped to frame inside width (220 - 48 = 172)
    const textInFrame = resolved[4] as ResolvedAddText
    expect(textInFrame.record.width).toBe(narrowFrame.width - 2 * PLACE_GAP)

    // 6. Image in narrow frame is scaled down to frame inside width (172)
    const imgInFrame = resolved[5] as ResolvedAddImage
    expect(imgInFrame.box.right - imgInFrame.box.left).toBeCloseTo(narrowFrame.width - 2 * PLACE_GAP, 1)
  })

  it('A14: a moved item keeps its size and is placed against the board without itself; several moved items stack in order', () => {
    const anchor = makeImage('a', { left: 100, top: 100, scaleX: 1, scaleY: 1, sourceWidth: 300, sourceHeight: 160 })
    // m1 is ALREADY right below a (so if m1 were left in `others`, it would collide with itself!)
    const m1 = makeCompactText('m1', { left: 100, top: 284, width: 180, drawnHeight: 80 })
    const m2 = makeCompactText('m2', { left: 600, top: 100, width: 220, drawnHeight: 90 })
    const board = makeBoard({ objects: [anchor, m1, m2] })

    const read = readDraft([{ kind: 'move', items: ['m1', 'm2'], place: { below: 'a' } }], makeDraftContext(board))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)
    const [resolved] = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen()) as [ResolvedMove]

    expect(resolved.moves).toHaveLength(2)
    // m1 keeps its width (180, not widened to anchor's 300) and lands right below a without sliding past itself
    expect(resolved.moves[0]!.left).toBe(100)
    expect(resolved.moves[0]!.top).toBe(284) // 100 + 160 + 24
    expect(resolved.moves[0]!.box.right - resolved.moves[0]!.box.left).toBe(180)
    // m2 keeps its width (220) and stacks below m1's new box in the order given (P8)
    expect(resolved.moves[1]!.left).toBe(100)
    expect(resolved.moves[1]!.top).toBe(284 + 80 + PLACE_GAP)
    expect(resolved.moves[1]!.box.right - resolved.moves[1]!.box.left).toBe(220)
  })

  it('A15: wireEdges chooses facing edges for all four directions (and vertical on exact diagonal tie)', () => {
    const origin = rectOf(0, 0, 200, 200)
    expect(wireEdges(origin, rectOf(400, 20, 200, 200))).toEqual({ fromEdge: 'right', toEdge: 'left' })
    expect(wireEdges(origin, rectOf(-400, -20, 200, 200))).toEqual({ fromEdge: 'left', toEdge: 'right' })
    expect(wireEdges(origin, rectOf(20, 400, 200, 200))).toEqual({ fromEdge: 'bottom', toEdge: 'top' })
    expect(wireEdges(origin, rectOf(-20, -400, 200, 200))).toEqual({ fromEdge: 'top', toEdge: 'bottom' })
    // Equal |dx| === |dy| falls in the "else" branch (bottom/top)
    expect(wireEdges(origin, rectOf(300, 300, 200, 200))).toEqual({ fromEdge: 'bottom', toEdge: 'top' })
    expect(wireEdges(origin, rectOf(-300, -300, 200, 200))).toEqual({ fromEdge: 'top', toEdge: 'bottom' })
  })

  it('A16: a new frame defaults to DEFAULT_FRAME_SCREEN (640x480) and holds given sizes to MIN_FRAME_SIZE', () => {
    const board = makeBoard()
    const read = readDraft(
      [
        { kind: 'add-frame', title: 'Default size' },
        { kind: 'add-frame', title: 'Custom size', width: 500, height: 320 },
        { kind: 'add-frame', title: 'Tiny held', width: 10, height: 12 },
      ],
      makeDraftContext(board),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)
    const resolved = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen()) as ResolvedAddFrame[]

    expect({ width: resolved[0]!.record.width, height: resolved[0]!.record.height }).toEqual(DEFAULT_FRAME_SCREEN)
    expect({ width: resolved[1]!.record.width, height: resolved[1]!.record.height }).toEqual({ width: 500, height: 320 })
    expect(resolved[2]!.record.width).toBeGreaterThanOrEqual(MIN_FRAME_SIZE)
    expect(resolved[2]!.record.height).toBeGreaterThanOrEqual(MIN_FRAME_SIZE)
  })

  it('A17: moving B on the board causes a pending addition below B to follow B’s new place', () => {
    const b = makeImage('b', { left: 100, top: 100, scaleX: 1, scaleY: 1, sourceWidth: 200, sourceHeight: 120 })
    const board1 = makeBoard({ objects: [b] })
    const read = readDraft([{ kind: 'add-text', words: 'Follows B', place: { below: 'b' } }], makeDraftContext(board1))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)

    const [r1] = resolveItems(proposal.items, proposal, board1, makeSizer(60), makeIdGen()) as [ResolvedAddText]
    expect({ x: r1.record.left, y: r1.record.top }).toEqual({ x: 100, y: 244 })

    const board2 = clone(board1)
    board2.objects[0]!.left = 500
    board2.objects[0]!.top = 300
    const [r2] = resolveItems(proposal.items, proposal, board2, makeSizer(60), makeIdGen()) as [ResolvedAddText]
    expect({ x: r2.record.left, y: r2.record.top }).toEqual({ x: 500, y: 444 })
  })

  it('A18: "in F" is owned by F wherever its centre lands; below, beside and anywhere are owned by what ownerAfterManipulation gives for the centre', () => {
    // Two overlapping frames: fFront sits in front of fBack (higher z-order)
    const fBack = makeFrame('fBack', { name: 'Back', left: 0, top: 0, width: 600, height: 500 })
    const fFront = makeFrame('fFront', { name: 'Front', left: 0, top: 0, width: 600, height: 500 })
    const loose = makeCompactText('tLoose', { left: 900, top: 40, width: 200, drawnHeight: 80 })
    const anchor = makeImage('anchor', { frameId: 'fFront', left: 300, top: 40, sourceWidth: 120, sourceHeight: 80 })
    const board = makeBoard({ frames: [fBack, fFront], objects: [loose, anchor] })

    const read = readDraft(
      [
        { kind: 'add-text', words: 'Added into fBack', place: { in: 'fBack' } },
        { kind: 'move', items: ['tLoose'], place: { in: 'fBack' } },
        { kind: 'add-text', words: 'Below the anchor', place: { below: 'anchor' } },
        { kind: 'add-text', words: 'Beside the anchor', place: { beside: 'anchor' } },
      ],
      makeDraftContext(board),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)
    const [added, moved, below, beside] = resolveItems(proposal.items, proposal, board, makeSizer(80), makeIdGen()) as [ResolvedAddText, ResolvedMove, ResolvedAddText, ResolvedAddText]

    // Named "in fBack": fBack's, though fFront is in front at its centre
    const addCentre = { x: (added.box.left + added.box.right) / 2, y: (added.box.top + added.box.bottom) / 2 }
    expect(ownerAfterManipulation(undefined, addCentre, board.frames, new Set())).toBe('fFront')
    expect(added.record.frameId).toBe('fBack')
    expect(moved.moves[0]!.frameId).toBe('fBack')

    // Below or beside a card in the overlap: the front-most frame by centre
    for (const r of [below, beside]) {
      const centre = { x: (r.box.left + r.box.right) / 2, y: (r.box.top + r.box.bottom) / 2 }
      expect(r.record.frameId).toBe(ownerAfterManipulation(undefined, centre, board.frames, new Set()))
      expect(r.record.frameId).toBe('fFront')
    }
  })

  it('A9/A26: fallback when place target is gone/rejected, and pulling in pending #name dependencies together', () => {
    const f1 = makeFrame('f1', { name: 'Sleeves', code: 'F3', left: 0, top: 0, width: 400, height: 300 })
    const i1 = makeImage('i1', { code: 'K4', assetId: 'cover.png', left: 40, top: 40, scaleX: 1, scaleY: 1, sourceWidth: 200, sourceHeight: 150 })
    const board = makeBoard({ frames: [f1], objects: [i1] })

    const read = readDraft(
      [
        { kind: 'add-frame', title: 'References', name: 'refs' },
        { kind: 'add-text', words: 'Inside new frame', place: { in: '#refs' } },
        { kind: 'add-wire', from: 'f1', to: '#refs', arrow: true },
        { kind: 'add-text', words: 'Below K4', place: { below: 'i1' } },
      ],
      makeDraftContext(board),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)

    // Resolving ONLY item 2 (which depends on #refs) pulls in item 1 first (A26)
    const depResolved = resolveItems([proposal.items[1]!], proposal, board, makeSizer(60), makeIdGen())
    expect(depResolved.map((r) => r.n)).toEqual([1, 2])
    const newFrame = depResolved[0] as ResolvedAddFrame
    const cardInNew = depResolved[1] as ResolvedAddText
    expect(cardInNew.dependsOn).toContain(1)
    expect(cardInNew.record.frameId).toBe(newFrame.record.id)

    // Resolving item 3 (wire to #refs) also pulls in item 1 and wires to the minted frame id
    const wireResolved = resolveItems([proposal.items[2]!], proposal, board, makeSizer(60), makeIdGen())
    expect(wireResolved.map((r) => r.n)).toEqual([1, 3])
    const resolvedWire = wireResolved[1] as ResolvedAddWire
    expect(resolvedWire.record.fromFrameId).toBe('f1')
    expect(resolvedWire.record.toFrameId).toBe((wireResolved[0] as ResolvedAddFrame).record.id)

    // Deleting i1 makes item 4 fall back to placeAnywhere with fallbackNote (A9)
    const withoutI1 = clone(board)
    withoutI1.objects = []
    const [fellBack] = resolveItems([proposal.items[3]!], proposal, withoutI1, makeSizer(60), makeIdGen()) as [ResolvedAddText]
    expect(fellBack.fallbackNote).toBe('cover.png (K4) is gone, so this goes beside everything else.')
    expect({ x: fellBack.record.left, y: fellBack.record.top }).toEqual(
      oraclePlaceAnywhere({ width: fellBack.record.width, height: 60 }, [boxOf(f1, toBoardDoc(withoutI1))], PLACE_GAP),
    )

    // Rejecting #refs makes item 2 fall back to placeAnywhere with fallbackNote (A9/A26)
    const rejProposal = clone(proposal)
    rejProposal.items[0]!.outcome = { state: 'rejected', at: 1_765_000_005_000 }
    const [rejFallback] = resolveItems([rejProposal.items[1]!], rejProposal, board, makeSizer(60), makeIdGen()) as [ResolvedAddText]
    expect(rejFallback.n).toBe(2)
    expect(rejFallback.fallbackNote).toBe('“References” is gone, so this goes beside everything else.')
    expect(rejFallback.record.left).toBe(f1.left + f1.width + PLACE_GAP)
  })
})

// ---- Seeded property 4 (200 seeds): no placed rectangle comes within PLACE_GAP -------------

describe('Seeded property (200 seeds): no placed rectangle comes within PLACE_GAP on a freeform board', () => {
  it('A11/A13/A14: every placed item on a freeform board is at least PLACE_GAP clear of every other object (200 seeds)', () => {
    const images = new Map([['/tmp/pic.png', { asset: 'pic.png', width: 600, height: 400 }]])
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 20_000)
      const count = rng.int(1, 6)
      const objects = Array.from({ length: count }, (_, i) =>
        i % 2 === 0
          ? makeImage(`i${i}`, {
              left: rng.int(0, 700),
              top: rng.int(0, 500),
              scaleX: 1,
              scaleY: 1,
              sourceWidth: rng.int(120, 260),
              sourceHeight: rng.int(100, 220),
            })
          : makeCompactText(`t${i}`, {
              left: rng.int(0, 700),
              top: rng.int(0, 500),
              width: rng.int(140, 280),
              drawnHeight: rng.int(60, 140),
            }),
      )
      const board = makeBoard({ objects })
      const ids = objects.map((o) => o.id)
      const changes = Array.from({ length: rng.int(2, 5) }, (_, k) => {
        const mode = rng.int(0, 2)
        const ref = rng.pick(ids)
        const place = mode === 0 ? { below: ref } : mode === 1 ? { beside: ref } : undefined
        return k % 2 === 0
          ? ({ kind: 'add-text', words: `Item ${k}`, ...(place && { place }) } as const)
          : ({ kind: 'add-image', file: '/tmp/pic.png', ...(place && { place }) } as const)
      })
      const read = readDraft(changes, makeDraftContext(board, new Map(), images))
      expect(read.ok, `seed=${seed}`).toBe(true)
      if (!read.ok) continue
      const proposal = makeProposal(read.items)
      const resolved = resolveItems(proposal.items, proposal, board, makeSizer(80), makeIdGen())

      const doc = toBoardDoc(board)
      const existingBoxes = board.objects.map((o) => boxOf(o, doc))
      const placedBoxes: Rect[] = []
      for (const item of resolved) {
        if (item.kind !== 'add-text' && item.kind !== 'add-image') continue
        for (const existing of existingBoxes) {
          expect(oracleNear(item.box, existing, PLACE_GAP), `seed=${seed} item ${item.n} vs existing`).toBe(false)
        }
        for (const prev of placedBoxes) {
          expect(oracleNear(item.box, prev, PLACE_GAP), `seed=${seed} item ${item.n} vs earlier placed`).toBe(false)
        }
        placedBoxes.push(item.box)
      }
    }
  })
})

// ---- T3, T5, T6, T9, T10: settled by the tests of Step 7a ----------------------------------

describe('T3, T5, T6, T9, T10: made, "after", note cards, what a placed item avoids, wires', () => {
  const imageBox = (left: number, top: number, w: number, h: number) => rectOf(left, top, w, h)

  it('T3: resolveItems follows a #name to the record its accepted addition made, and falls back once it is deleted', () => {
    const at = 1_765_000_000_900
    const base = makeBoard({ objects: [makeImage('b', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })] })
    const proposal = makeProposal([
      { n: 1, kind: 'add-frame', title: 'Moodboard', name: 'mood', outcome: { state: 'accepted', at, made: 'fx' } },
      { n: 2, kind: 'add-text', words: 'Inside', place: { in: '#mood' } },
      { n: 3, kind: 'move', items: ['b'], place: { in: '#mood' }, saw: { b: { kind: 'image', left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1 } } },
    ])
    const withFrame = clone(base)
    withFrame.frames.push(makeFrame('fx', { name: 'Moodboard', left: 1000, top: 0, width: 600, height: 400 }))
    const live = resolveItems(proposal.items.slice(1), proposal, withFrame, makeSizer(60), makeIdGen())
    expect(live.map((r) => r.n)).toEqual([2, 3])
    const text = live[0] as ResolvedAddText
    expect(text.record.frameId).toBe('fx')
    expect(text.box.left).toBe(1000 + PLACE_GAP)
    expect(text.box.top).toBe(PLACE_GAP)
    expect(text.dependsOn).toBeUndefined()
    expect((live[1] as ResolvedMove).moves[0]!.frameId).toBe('fx')

    const gone = resolveItems(proposal.items.slice(1), proposal, base, makeSizer(60), makeIdGen())
    expect(gone.map((r) => r.n)).toEqual([2])
    const fallback = gone[0] as ResolvedAddText
    expect(fallback.fallbackNote).toBe('“Moodboard” is gone, so this goes beside everything else.')
    expect(fallback.box.left).toBe(200 + PLACE_GAP)
    expect(fallback.record.frameId).toBeUndefined()
  })

  it('T5: "in F, after X" is placed below X while X is in F, and as plain "in F" once X has left', () => {
    const frame = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 800, height: 600 })
    const x = makeImage('x', { frameId: 'f', left: 400, top: 200, sourceWidth: 200, sourceHeight: 100 })
    const board = makeBoard({ frames: [frame], objects: [x] })
    const read = readDraft([{ kind: 'add-text', words: 'After X', place: { in: 'f', after: 'x' } }], makeDraftContext(board))
    if (!read.ok) throw new Error(read.refusals.join('; '))
    const proposal = makeProposal(read.items)
    const below = resolveItems(proposal.items, proposal, board, makeSizer(60), makeIdGen())[0] as ResolvedAddText
    const size = { width: below.box.right - below.box.left, height: below.box.bottom - below.box.top }
    expect({ x: below.box.left, y: below.box.top }).toEqual(placeBelow(imageBox(400, 200, 200, 100), size, [imageBox(400, 200, 200, 100)]))
    expect(below.record.frameId).toBe('f')

    const left = clone(board)
    left.objects = [{ ...x, left: 2000, top: 0, frameId: undefined }]
    delete (left.objects[0] as { frameId?: string }).frameId
    const plain = resolveItems(proposal.items, proposal, left, makeSizer(60), makeIdGen())[0] as ResolvedAddText
    const plainSize = { width: plain.box.right - plain.box.left, height: plain.box.bottom - plain.box.top }
    expect({ x: plain.box.left, y: plain.box.top }).toEqual(placeInFrame(rectOf(0, 0, 800, 600), plainSize, [imageBox(2000, 0, 200, 100)]))
    expect(plain.record.frameId).toBe('f')
  })

  it('T6: a proposed note card is wrapped and measured with the note’s words when noteWords is given', () => {
    const board = makeBoard()
    const long = 'A long note\n\n' + 'Words that wrap across many lines of the card. '.repeat(12)
    const read = readDraft([{ kind: 'add-text', note: 'Long.md' }], makeDraftContext(board, new Map([['Long.md', long]])))
    if (!read.ok) throw new Error(read.refusals.join('; '))
    const proposal = makeProposal(read.items)
    const seen: string[] = []
    const base = makeSizer()
    const sizer = { textHeight: (draft: Parameters<typeof base.textHeight>[0]) => (seen.push(draft.text), base.textHeight(draft)) }

    const withWords = resolveItems(proposal.items, proposal, board, sizer, makeIdGen(), (file) => (file === 'Long.md' ? long : null))[0] as ResolvedAddText
    expect(withWords.record.noteFile).toBe('Long.md')
    expect(withWords.record.text).toContain('Words that wrap across many lines')
    expect(seen.some((t) => t.includes('Words that wrap across many lines'))).toBe(true)

    const without = resolveItems(proposal.items, proposal, board, makeSizer(), makeIdGen())[0] as ResolvedAddText
    expect(withWords.box.bottom - withWords.box.top).toBeGreaterThan(without.box.bottom - without.box.top)
  })

  it('T9: below and beside avoid images and texts but not frame backgrounds, so the card lands on the frame and is owned by it', () => {
    const frame = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 800, height: 600 })
    const b = makeImage('b', { frameId: 'f', left: 40, top: 40, sourceWidth: 200, sourceHeight: 100 })
    const board = makeBoard({ frames: [frame], objects: [b] })
    const read = readDraft(
      [
        { kind: 'add-text', words: 'Under B', place: { below: 'b' } },
        { kind: 'add-text', words: 'Next to B', place: { beside: 'b' } },
      ],
      makeDraftContext(board),
    )
    if (!read.ok) throw new Error(read.refusals.join('; '))
    const proposal = makeProposal(read.items)
    const [under, next] = resolveItems(proposal.items, proposal, board, makeSizer(60), makeIdGen()) as ResolvedAddText[]
    expect({ x: under!.box.left, y: under!.box.top }).toEqual({ x: 40, y: 140 + PLACE_GAP })
    expect(under!.record.frameId).toBe('f')
    expect(next!.box.left).toBe(240 + PLACE_GAP)
    expect(next!.box.top).toBe(40)
    expect(next!.record.frameId).toBe('f')
  })

  it('T9: wherever it fits and a new frame avoid frames too; on an empty board the place is 0, 0', () => {
    const frame = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 800, height: 600 })
    const b = makeImage('b', { frameId: 'f', left: 40, top: 40, sourceWidth: 200, sourceHeight: 100 })
    const board = makeBoard({ frames: [frame], objects: [b] })
    const read = readDraft(
      [
        { kind: 'add-text', words: 'Anywhere' },
        { kind: 'add-frame', title: 'Below B', place: { below: 'b' } },
      ],
      makeDraftContext(board),
    )
    if (!read.ok) throw new Error(read.refusals.join('; '))
    const proposal = makeProposal(read.items)
    const [anywhere, newFrame] = resolveItems(proposal.items, proposal, board, makeSizer(60), makeIdGen()) as [ResolvedAddText, ResolvedAddFrame]
    expect({ x: anywhere.box.left, y: anywhere.box.top }).toEqual({ x: 800 + PLACE_GAP, y: 0 })
    expect(anywhere.record.frameId).toBeUndefined()
    expect(newFrame.box.left).toBe(40)
    expect(oracleClear(newFrame.box, [rectOf(0, 0, 800, 600), anywhere.box])).toBe(true)
    expect(newFrame.box.top).toBe(600 + PLACE_GAP)

    const empty = makeBoard()
    const emptyRead = readDraft([{ kind: 'add-frame', title: 'First' }, { kind: 'add-text', words: 'Alone' }], makeDraftContext(empty))
    if (!emptyRead.ok) throw new Error(emptyRead.refusals.join('; '))
    const emptyProposal = makeProposal(emptyRead.items)
    const firstOnly = resolveItems([emptyProposal.items[0]!], emptyProposal, empty, makeSizer(60), makeIdGen())[0] as ResolvedAddFrame
    expect({ x: firstOnly.box.left, y: firstOnly.box.top }).toEqual({ x: 0, y: 0 })
    const textOnly = resolveItems([emptyProposal.items[1]!], emptyProposal, empty, makeSizer(60), makeIdGen())[0] as ResolvedAddText
    expect({ x: textOnly.box.left, y: textOnly.box.top }).toEqual({ x: 0, y: 0 })
  })

  it('T10: a wire already exists when one joins the same frames the same way, whatever its edges; the reverse way is allowed', () => {
    const a = makeFrame('a', { name: 'A', left: 0, top: 0, width: 300, height: 200 })
    const b = makeFrame('b', { name: 'B', left: 600, top: 0, width: 300, height: 200 })
    const board = makeBoard({ frames: [a, b], wires: [makeWire('w1', 'a', 'b', { fromEdge: 'top', toEdge: 'bottom' })] })
    const ctx = makeDraftContext(board)
    expect(readDraft([{ kind: 'add-wire', from: 'a', to: 'b' }], ctx).ok).toBe(false)
    expect(readDraft([{ kind: 'add-wire', from: 'b', to: 'a' }, { kind: 'add-wire', from: 'b', to: 'a' }], ctx).ok).toBe(false)
    const reverse = readDraft([{ kind: 'add-wire', from: 'b', to: 'a' }], ctx)
    if (!reverse.ok) throw new Error(reverse.refusals.join('; '))
    const proposal = makeProposal(reverse.items)
    const wire = resolveItems(proposal.items, proposal, board, makeSizer(60), makeIdGen())[0] as ResolvedAddWire
    expect(wire.record).toMatchObject({ fromFrameId: 'b', toFrameId: 'a', fromEdge: 'left', toEdge: 'right' })

    // Joined since, with other edges: out of date and left out by resolveItems
    const joined = clone(board)
    joined.wires = [...joined.wires!, makeWire('w2', 'b', 'a', { fromEdge: 'bottom', toEdge: 'top' })]
    expect(resolveItems(proposal.items, proposal, joined, makeSizer(60), makeIdGen())).toEqual([])
  })
})

// ---- Fix round: F5 later rows see what earlier rows did ----------------------------------------

describe('F5: later rows see what earlier rows did', () => {
  const resolveAll = (board: ReturnType<typeof makeBoard>, draft: Parameters<typeof readDraft>[0], sizer = makeSizer()) => {
    const read = readDraft(draft, makeDraftContext(board))
    if (!read.ok) throw new Error(read.refusals.join('; '))
    const proposal = makeProposal(read.items)
    return resolveItems(proposal.items, proposal, board, sizer, makeIdGen())
  }

  it('F5: after a resize that doubles a picture, a card below its caption goes below the caption’s new place', () => {
    const im = makeImage('im', { left: 0, top: 0, sourceWidth: 200, sourceHeight: 100 })
    const cap = makeCompactText('cap', { captionOf: 'im', left: 0, top: 106, width: 200, fontSize: 16, drawnHeight: 30 })
    const board = makeBoard({ objects: [im, cap] })
    const resolved = resolveAll(board, [
      { kind: 'resize', item: 'im', times: 2 },
      { kind: 'add-text', words: 'Under the caption', place: { below: 'cap' } },
    ], makeSizer(30)) // T17: the caption is measured again; the sizer says 30, as stored
    const card = resolved[1] as ResolvedAddText
    // The caption sits under the doubled picture: 200 tall, then the caption gap
    expect(card.box.top).toBeGreaterThan(200 + 30)
    const capTop = card.box.top - PLACE_GAP - 30
    expect(capTop).toBeGreaterThanOrEqual(200)
    expect(card.box.left).toBe(0)
  })

  it('F5: after a frame moves, its picture’s caption is counted once, and a card below that caption lands right under it', () => {
    const f = makeFrame('f', { name: 'Spread', left: 0, top: 0, width: 400, height: 400 })
    const p = makeImage('p', { frameId: 'f', left: 40, top: 40, sourceWidth: 200, sourceHeight: 100 })
    const c = makeCompactText('c', { frameId: 'f', captionOf: 'p', left: 40, top: 146, width: 200, fontSize: 16, drawnHeight: 30 })
    const q = makeImage('q', { left: 1000, top: 0, sourceWidth: 100, sourceHeight: 100 })
    const board = makeBoard({ frames: [f], objects: [p, c, q] })
    const resolved = resolveAll(board, [
      { kind: 'move', items: ['f'], place: { beside: 'q' } },
      { kind: 'add-text', words: 'Under the caption', place: { below: 'c' } },
    ], makeSizer(30)) // T17: the caption is measured again; the sizer says 30, as stored
    const moved = (resolved[0] as ResolvedMove).moves[0]!
    const dx = moved.left - 0
    const dy = moved.top - 0
    const card = resolved[1] as ResolvedAddText
    expect({ x: card.box.left, y: card.box.top }).toEqual({ x: 40 + dx, y: 176 + dy + PLACE_GAP })
  })

  it('F5: a text resized to a width, and a text given new words, are measured again, and what goes below them sees it', () => {
    const sizer = makeSizer()
    const long = 'A sentence long enough to wrap onto several lines once the card is made narrow'
    const t = makeCompactText('t', { text: long, left: 0, top: 0, width: 400, fontSize: 20, drawnHeight: sizer.textHeight(makeCompactText('x', { text: long, width: 400, fontSize: 20 })) })
    const u = makeCompactText('u', { text: 'Short', left: 1000, top: 0, width: 300, fontSize: 20, drawnHeight: 28 })
    const board = makeBoard({ objects: [t, u] })
    const resolved = resolveAll(board, [
      { kind: 'resize', item: 't', width: 120 },
      { kind: 'add-text', words: 'Below the narrow card', place: { below: 't' } },
      { kind: 'words', item: 'u', words: long },
      { kind: 'add-text', words: 'Below the longer card', place: { below: 'u' } },
    ], sizer)
    const narrowHeight = sizer.textHeight({ ...t, width: 120 })
    expect(narrowHeight).toBeGreaterThan(t.drawnHeight!)
    const resize = resolved[0] as { box: Rect }
    expect(resize.box.bottom - resize.box.top).toBe(narrowHeight)
    expect((resolved[1] as ResolvedAddText).box.top).toBe(narrowHeight + PLACE_GAP)
    const longerHeight = sizer.textHeight({ ...u, text: long })
    expect(longerHeight).toBeGreaterThan(28)
    expect((resolved[3] as ResolvedAddText).box.top).toBe(longerHeight + PLACE_GAP)
  })
})
