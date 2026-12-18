import { parseDoc, round, roundPositive } from '../doc.ts'
import { MIN_FRAME_SIZE } from '../frames.ts'
import type { BoardState } from '../ops.ts'
import {
  clone,
  makeBlocksText,
  makeBoard,
  makeCaption,
  makeCompactText,
  makeFrame,
  makeImage,
  makeWire,
  toBoardDoc,
  assertValidBoard,
} from '../opsRules.testkit.ts'
import type { Rng } from '../opsRules.testkit.ts'
import { blocksOfText, blocksToMarkdown } from '../reading/blocksToMarkdown.ts'
import { MAX_FONT_SIZE, MIN_FONT_SIZE } from '../doc.ts'
import { CODE_ALPHABET } from '../codeAlphabet.ts'
import type {
  BlockNode,
  CaptionSide,
  FontId,
  FrameRecord,
  ImageRecord,
  ObjectRecord,
  TextRecord,
} from '../types.ts'
import type { Point, Rect, Size } from '../viewport.ts'
import type { DraftContext, DraftImage } from './draft.ts'
import { PLACE_GAP } from './placement.ts'
import type { Sizer } from './placement.ts'
import type { DraftChange, Place, PositionSaw, Proposal, ProposalItem } from './types.ts'

// ---- Board, draft and proposal builders ----------------------------------------------------

/** Standard test board with coded frames, images, captions, texts, rich blocks, note card and locked items. */
export function makeProposalBoard(): {
  board: BoardState
  notes: Map<string, string>
  images: Map<string, { asset: string; width: number; height: number }>
} {
  const f1 = makeFrame('f1', { name: 'Sleeves', code: 'F3', left: 0, top: 0, width: 640, height: 480 })
  const f2 = makeFrame('f2', { name: 'Notes', code: 'F4', left: 760, top: 0, width: 520, height: 420 })
  const f3 = makeFrame('f3', { name: 'Locked Frame', code: 'F6', left: 0, top: 560, width: 460, height: 320, locked: true })

  const i1 = makeImage('i1', {
    code: 'K4',
    frameId: 'f1',
    assetId: 'cover.png',
    left: 40,
    top: 40,
    scaleX: 0.5,
    scaleY: 0.5,
    sourceWidth: 600,
    sourceHeight: 400,
  })
  const i2 = makeImage('i2', {
    code: 'M7',
    assetId: 'back.jpg',
    left: 40,
    top: 320,
    scaleX: 1,
    scaleY: 1,
    sourceWidth: 300,
    sourceHeight: 200,
  })
  const iLocked = makeImage('iLocked', {
    code: 'P9',
    assetId: 'locked.png',
    left: 800,
    top: 40,
    scaleX: 1,
    scaleY: 1,
    sourceWidth: 200,
    sourceHeight: 200,
    locked: true,
  })

  const c1 = makeCaption('c1', 'i1', {
    code: 'C7',
    frameId: 'f1',
    text: 'Blue sleeve',
    left: 40,
    top: 250,
    width: 300,
    fontSize: 16,
  })

  const t1 = makeCompactText('t1', {
    code: 'GQ',
    frameId: 'f2',
    text: 'Pressing notes\nCheck inner sleeve weight',
    left: 790,
    top: 40,
    width: 288,
    fontSize: 20,
    surface: 'card',
  })
  const tNote = makeCompactText('tNote', {
    code: 'N3',
    frameId: 'f2',
    text: 'Liner draft\nSecond paragraph',
    left: 790,
    top: 180,
    width: 288,
    fontSize: 20,
    surface: 'card',
    noteFile: 'Liner draft.md',
  })
  const tMissingNote = makeCompactText('tMissing', {
    code: 'N4',
    frameId: 'f2',
    text: 'Last known words',
    left: 790,
    top: 300,
    width: 288,
    fontSize: 20,
    surface: 'card',
    noteFile: 'Missing note.md',
  })
  const tLocked = makeCompactText('tLocked', {
    code: 'T9',
    text: 'Do not touch',
    left: 1400,
    top: 40,
    width: 240,
    fontSize: 20,
    locked: true,
  })
  const b1 = makeBlocksText(
    'b1',
    [
      {
        type: 'bulletList',
        items: [
          { blocks: [{ type: 'paragraph', content: [{ text: 'First point' }] }] },
          { blocks: [{ type: 'paragraph', content: [{ text: 'Second ', bold: true }, { text: 'item', code: true }] }] },
        ],
      },
    ],
    { code: 'R6', frameId: 'f1', left: 380, top: 40, width: 220 },
  )

  const board = makeBoard({
    title: 'Sleeve Direction',
    frames: [f1, f2, f3],
    objects: [i1, i2, iLocked, c1, t1, tNote, tMissingNote, tLocked, b1],
    wires: [makeWire('w1', 'f1', 'f2', { arrow: true })],
  })
  assertValidBoard(board, 'makeProposalBoard')

  const notes = new Map<string, string>([
    ['Liner draft.md', 'Liner draft\n\nSecond paragraph'],
    ['Existing note.md', '# Reference note\n\nSome details.'],
  ])
  const images = new Map<string, { asset: string; width: number; height: number }>([
    ['/tmp/hero.png', { asset: 'hero-a1b2.png', width: 1200, height: 800 }],
    ['/tmp/square.jpg', { asset: 'square-c3d4.jpg', width: 400, height: 400 }],
    ['/tmp/wide.png', { asset: 'wide-e5f6.png', width: 1600, height: 400 }],
  ])
  return { board, notes, images }
}

/** Builds a `DraftContext` from a `BoardState`, note map and image map. */
export function makeDraftContext(
  board: BoardState,
  notes: ReadonlyMap<string, string> = new Map(),
  images: ReadonlyMap<string, DraftImage> = new Map(),
  imageFiles?: ReadonlyMap<string, string | null>,
): DraftContext {
  return {
    board: toBoardDoc(board),
    noteWords: (file) => notes.get(file) ?? null,
    images,
    ...(imageFiles && { imageFiles }),
  }
}

/** Builds a stored `Proposal` wrapping `items` with valid defaults for all A1 fields. */
export function makeProposal(items: ProposalItem[], patch: Partial<Proposal> = {}): Proposal {
  return {
    v: 1,
    id: 'prop-1',
    board: 'board-1',
    author: { kind: 'agent', name: 'Codex' },
    run: 'run-1',
    at: 1_765_000_000_000,
    reason: 'Tidy the Sleeves frame',
    base: 'rev-1',
    items,
    ...patch,
  }
}

/** Builds the canonical `PositionSaw` snapshot for a frame, image or text record (rule A6). */
export function positionSawOf(rec: FrameRecord | ObjectRecord): PositionSaw {
  if (!('type' in rec)) {
    return { kind: 'frame', left: rec.left, top: rec.top, width: rec.width, height: rec.height }
  }
  if (rec.type !== 'text') {
    return {
      kind: 'image',
      left: rec.left,
      top: rec.top,
      angle: rec.angle,
      scaleX: rec.scaleX,
      scaleY: rec.scaleY,
      ...(rec.type === 'image' && rec.crop && { crop: { ...rec.crop } }),
    }
  }
  return {
    kind: 'text',
    left: rec.left,
    top: rec.top,
    angle: rec.angle,
    width: rec.width,
    ...(rec.height !== undefined && { height: rec.height }),
    ...(rec.minHeight !== undefined && { minHeight: rec.minHeight }),
    fontSize: rec.fontSize,
  }
}

/** Writes a text record's current Markdown words as `blocksToMarkdown` writes them (headingShift 0). */
export function markdownOfText(rec: TextRecord): string {
  const written = blocksToMarkdown(blocksOfText(rec), { headingShift: 0 })
  return written.lines.join('\n')
}

/** Deterministic sizer for tests: height grows with character count wrapped to `draft.width`. */
export function makeSizer(fixedHeight?: number): Sizer {
  return {
    textHeight(draft: TextRecord): number {
      if (fixedHeight !== undefined) return fixedHeight
      const charsPerLine = Math.max(8, Math.floor((draft.width - 48) / (draft.fontSize * 0.55)))
      const lines = Math.max(
        1,
        draft.text
          .split('\n')
          .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0),
      )
      return roundPositive(lines * draft.fontSize * 1.4 + (draft.surface === 'card' ? draft.fontSize * 1.5 : 0))
    },
  }
}

/** Deterministic id generator for `resolveItems`. */
export function makeIdGen(prefix = 'new'): () => string {
  let n = 1
  return () => `${prefix}-${n++}`
}

/** Convenience builder for a `Rect` from `{ x, y, w, h }`. */
export const rectOf = (x: number, y: number, w: number, h: number): Rect => ({
  left: x,
  top: y,
  right: x + w,
  bottom: y + h,
})

// ---- Reference placement oracle (plain port of docs/agent-canvas-placement-questions/make.cjs) ----

/**
 * Independent reference oracle for placement rules A11–A13 / P3–P8.
 *
 * This is a straight port of `near`, `clear`, `slide` and `firstInReadingOrder` from
 * `docs/agent-canvas-placement-questions/make.cjs`, working in `Rect` (`left`/`top`/`right`/`bottom`)
 * with `gap` as a parameter. It exists so the rules tests do not depend on the implementation.
 */

export function oracleNear(a: Rect, b: Rect, gap = PLACE_GAP): boolean {
  return (
    a.left < b.right + gap - 0.01 &&
    b.left < a.right + gap - 0.01 &&
    a.top < b.bottom + gap - 0.01 &&
    b.top < a.bottom + gap - 0.01
  )
}

export function oracleClear(rect: Rect, others: readonly Rect[], gap = PLACE_GAP): boolean {
  return others.every((o) => !oracleNear(rect, o, gap))
}

export function oracleSlide(rect: Rect, others: readonly Rect[], dx: number, dy: number, gap = PLACE_GAP): Rect {
  const p: Rect = { ...rect }
  // Straight port of make.cjs `slide`, with a higher step cap (20,000) for board-unit scenes.
  for (let k = 0; k < 20_000 && !oracleClear(p, others, gap); k++) {
    p.left += dx
    p.right += dx
    p.top += dy
    p.bottom += dy
  }
  return p
}

export function oracleFirstInReadingOrder(
  w: number,
  h: number,
  others: readonly Rect[],
  b: { x0: number; y0: number; x1: number; y1: number },
  gap = PLACE_GAP,
): Rect | null {
  for (let y = b.y0; y + h <= b.y1; y += 1) {
    for (let x = b.x0; x + w <= b.x1; x += 1) {
      const candidate: Rect = { left: x, top: y, right: x + w, bottom: y + h }
      if (oracleClear(candidate, others, gap)) return candidate
    }
  }
  return null
}

/** Oracle for P3/P4 (`placeBelow`): left edges in line, one gap below `target`, sliding down until clear. */
export function oraclePlaceBelow(target: Rect, size: Size, others: readonly Rect[], gap = PLACE_GAP): Point {
  const asked = rectOf(target.left, target.bottom + gap, size.width, size.height)
  const landed = oracleSlide(asked, others, 0, 1, gap)
  return { x: landed.left, y: landed.top }
}

/** Oracle for P5 (`placeBeside`): right of `target`, tops in line, sliding right until clear. */
export function oraclePlaceBeside(target: Rect, size: Size, others: readonly Rect[], gap = PLACE_GAP): Point {
  const asked = rectOf(target.right + gap, target.top, size.width, size.height)
  const landed = oracleSlide(asked, others, 1, 0, gap)
  return { x: landed.left, y: landed.top }
}

/**
 * Oracle for P6 (`placeInFrame`): first gap in reading order inside the frame's inset bounds;
 * when full, continues reading-order scan past the bottom edge (frame keeps its height).
 */
export function oraclePlaceInFrame(frame: Rect, size: Size, others: readonly Rect[], gap = PLACE_GAP): Point {
  const x0 = frame.left + gap
  const y0 = frame.top + gap
  const x1 = frame.right - gap
  const y1 = frame.bottom - gap
  if (size.width > x1 - x0) {
    const landed = oracleSlide(rectOf(x0, y0, size.width, size.height), others, 0, 1, gap)
    return { x: landed.left, y: landed.top }
  }
  const inside = oracleFirstInReadingOrder(size.width, size.height, others, { x0, y0, x1, y1 }, gap)
  if (inside) return { x: inside.left, y: inside.top }
  const maxBottom = others.reduce((m, o) => Math.max(m, o.bottom), frame.bottom)
  const overflow = oracleFirstInReadingOrder(
    size.width,
    size.height,
    others,
    { x0, y0, x1, y1: maxBottom + gap + size.height + 1 },
    gap,
  )
  if (overflow) return { x: overflow.left, y: overflow.top }
  const fallback = oracleSlide(rectOf(x0, y0, size.width, size.height), others, 0, 1, gap)
  return { x: fallback.left, y: fallback.top }
}

/** Oracle for P7 (`placeAnywhere`): right of everything on the board by `gap`, level with the top (`0, 0` when empty). */
export function oraclePlaceAnywhere(_size: Size, others: readonly Rect[], gap = PLACE_GAP): Point {
  if (others.length === 0) return { x: 0, y: 0 }
  const maxRight = Math.max(...others.map((o) => o.right))
  const minTop = Math.min(...others.map((o) => o.top))
  return { x: maxRight + gap, y: minTop }
}

// ---- Random A6 field-group editor ----------------------------------------------------------

export type A6Group = 'position' | 'words' | 'look' | 'picture' | 'caption' | 'locked' | 'none'

export interface RandomEditResult {
  board: BoardState
  recordId: string
  recordKind: 'frame' | 'image' | 'text'
  group: A6Group
  field: string
}

const FONTS: readonly FontId[] = ['sans', 'serif', 'mono', 'hand', 'display']
const ALIGNS: ReadonlyArray<'center' | 'right' | undefined> = [undefined, 'center', 'right']
const COLORS = ['#2f5d8a', '#8c3b2b', '#2b6b4f', '#6b4c8a', undefined] as const
const CAP_SIDES: ReadonlyArray<CaptionSide | undefined> = [undefined, 'top', 'left', 'right']
const CAP_BGS = ['#f4e6d8', '#dde8f0', '#e8ead8', undefined] as const

function pickDifferent<T>(rng: Rng, choices: readonly T[], current: T): T {
  const other = choices.filter((c) => c !== current)
  return rng.pick(other.length > 0 ? other : choices)
}

function freshCode(rng: Rng, used: ReadonlySet<string>): string {
  for (let i = 0; i < 200; i++) {
    const a = CODE_ALPHABET[rng.int(0, CODE_ALPHABET.length - 1)]!
    const b = CODE_ALPHABET[rng.int(0, CODE_ALPHABET.length - 1)]!
    const code = a + b
    if (!used.has(code)) return code
  }
  return 'YYY'
}

/**
 * Applies one valid edit belonging to a single A6 field group (or `locked` or uncompared `none`)
 * to one record of `board`, returning the new board and naming the record, group and field touched.
 */
export function randomEdit(rng: Rng, board: BoardState, forcedGroup?: A6Group): RandomEditResult {
  const next = clone(board)
  const usedCodes = new Set<string>([
    ...next.frames.flatMap((f) => (f.code ? [f.code] : [])),
    ...next.objects.flatMap((o) => (o.code ? [o.code] : [])),
  ])

  interface Candidate {
    recordId: string
    recordKind: 'frame' | 'image' | 'text'
    group: A6Group
    apply: () => string
  }

  const candidates: Candidate[] = []

  for (const f of next.frames) {
    candidates.push({
      recordId: f.id,
      recordKind: 'frame',
      group: 'position',
      apply: () => {
        const field = rng.pick(['left', 'top', 'width', 'height'] as const)
        if (field === 'left') f.left = round(f.left + rng.pick([-35, 35]))
        else if (field === 'top') f.top = round(f.top + rng.pick([-35, 35]))
        else if (field === 'width') f.width = roundPositive(Math.max(MIN_FRAME_SIZE, f.width + 40))
        else f.height = roundPositive(Math.max(MIN_FRAME_SIZE, f.height + 40))
        return field
      },
    })
    if (!f.locked) {
      candidates.push({
        recordId: f.id,
        recordKind: 'frame',
        group: 'locked',
        apply: () => {
          f.locked = true
          return 'locked'
        },
      })
    }
    candidates.push({
      recordId: f.id,
      recordKind: 'frame',
      group: 'none',
      apply: () => {
        f.code = freshCode(rng, usedCodes)
        return 'code'
      },
    })
  }

  for (const o of next.objects) {
    if (o.type === 'image') {
      candidates.push({
        recordId: o.id,
        recordKind: 'image',
        group: 'position',
        apply: () => {
          const field = rng.pick(['left', 'top', 'angle', 'scaleX', 'scaleY', 'crop'] as const)
          if (field === 'left') o.left = round(o.left + 25)
          else if (field === 'top') o.top = round(o.top + 25)
          else if (field === 'angle') o.angle = round((o.angle + 15) % 360)
          else if (field === 'scaleX') o.scaleX = roundPositive(o.scaleX + 0.25)
          else if (field === 'scaleY') o.scaleY = roundPositive(o.scaleY + 0.25)
          else {
            o.crop = o.crop
              ? { x: o.crop.x + 5, y: o.crop.y + 5, width: o.crop.width + 10, height: o.crop.height + 10 }
              : { x: 10, y: 10, width: 100, height: 80 }
          }
          return field
        },
      })
      candidates.push({
        recordId: o.id,
        recordKind: 'image',
        group: 'picture',
        apply: () => {
          o.assetId = `${o.assetId}-replaced-${rng.int(1, 999)}`
          return 'assetId'
        },
      })
      if (!o.locked) {
        candidates.push({
          recordId: o.id,
          recordKind: 'image',
          group: 'locked',
          apply: () => {
            o.locked = true
            return 'locked'
          },
        })
      }
      candidates.push({
        recordId: o.id,
        recordKind: 'image',
        group: 'none',
        apply: () => {
          const fields: Array<'code' | 'frameId' | 'sourceWidth' | 'sourceHeight'> = ['code', 'sourceWidth', 'sourceHeight']
          if (next.frames.length > 0) fields.push('frameId')
          const field = rng.pick(fields)
          if (field === 'code') o.code = freshCode(rng, usedCodes)
          else if (field === 'frameId') {
            const choices: Array<string | undefined> = [undefined, ...next.frames.map((f) => f.id)]
            const chosen = pickDifferent(rng, choices, o.frameId)
            if (chosen === undefined) delete o.frameId
            else o.frameId = chosen
          } else if (field === 'sourceWidth') o.sourceWidth = (o.sourceWidth ?? 400) + 10
          else o.sourceHeight = (o.sourceHeight ?? 300) + 10
          return field
        },
      })
    } else if (o.type === 'text') {
      // Text record (including captions)
      candidates.push({
        recordId: o.id,
        recordKind: 'text',
        group: 'position',
        apply: () => {
          const field = rng.pick(['left', 'top', 'angle', 'width', 'height', 'minHeight', 'fontSize'] as const)
          if (field === 'left') o.left = round(o.left + 25)
          else if (field === 'top') o.top = round(o.top + 25)
          else if (field === 'angle') o.angle = round((o.angle + 15) % 360)
          else if (field === 'width') o.width = roundPositive(o.width + 30)
          else if (field === 'height') {
            delete o.drawnHeight
            o.height = roundPositive((o.height ?? 120) + 40)
          } else if (field === 'minHeight') o.minHeight = round((o.minHeight ?? 0) + 20)
          else o.fontSize = roundPositive(Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, o.fontSize === 24 ? 28 : 24)))
          return field
        },
      })
      candidates.push({
        recordId: o.id,
        recordKind: 'text',
        group: 'words',
        apply: () => {
          if (o.blocks) {
            const extra: BlockNode = { type: 'paragraph', content: [{ text: `Edited ${rng.int(1, 999)}` }] }
            o.blocks = [...o.blocks, extra]
            o.text = `${o.text}\nEdited`
            return 'blocks'
          }
          const field = rng.pick(['text', 'spans', 'headings'] as const)
          if (field === 'text' || o.text.length === 0) {
            o.text = `${o.text} edited ${rng.int(1, 999)}`
            return 'text'
          }
          if (field === 'spans') {
            o.spans = [{ start: 0, end: Math.min(o.text.length, 3), bold: true }]
            return 'spans'
          }
          o.headings = [o.headings?.[0] === 2 ? 1 : 2]
          return 'headings'
        },
      })
      candidates.push({
        recordId: o.id,
        recordKind: 'text',
        group: 'look',
        apply: () => {
          const field = rng.pick(['color', 'font', 'align', 'surface'] as const)
          if (field === 'color') {
            const c = pickDifferent(rng, COLORS, o.color)
            if (c === undefined) delete o.color
            else o.color = c
          } else if (field === 'font') {
            const f = pickDifferent(rng, FONTS, o.font ?? 'sans')
            if (f === 'sans') delete o.font
            else o.font = f
          } else if (field === 'align') {
            const a = pickDifferent(rng, ALIGNS, o.align)
            if (a === undefined) delete o.align
            else o.align = a
          } else {
            if (o.surface === 'card') delete o.surface
            else o.surface = 'card'
          }
          return field
        },
      })
      if (o.captionOf !== undefined) {
        candidates.push({
          recordId: o.id,
          recordKind: 'text',
          group: 'caption',
          apply: () => {
            const field = rng.pick(['captionSide', 'captionPosition', 'captionBackground'] as const)
            if (field === 'captionSide') {
              const s = pickDifferent(rng, CAP_SIDES, o.captionSide)
              if (s === undefined) delete o.captionSide
              else o.captionSide = s
            } else if (field === 'captionPosition') {
              o.captionPosition = o.captionPosition === 0.25 ? 0.75 : 0.25
            } else {
              const bg = pickDifferent(rng, CAP_BGS, o.captionBackground)
              if (bg === undefined) delete o.captionBackground
              else o.captionBackground = bg
            }
            return field
          },
        })
      }
      if (!o.locked) {
        candidates.push({
          recordId: o.id,
          recordKind: 'text',
          group: 'locked',
          apply: () => {
            o.locked = true
            return 'locked'
          },
        })
      }
      candidates.push({
        recordId: o.id,
        recordKind: 'text',
        group: 'none',
        apply: () => {
          const fields: Array<'code' | 'frameId' | 'drawnHeight'> = ['code']
          if (next.frames.length > 0) fields.push('frameId')
          if (o.height === undefined) fields.push('drawnHeight')
          const field = rng.pick(fields)
          if (field === 'code') o.code = freshCode(rng, usedCodes)
          else if (field === 'frameId') {
            const choices: Array<string | undefined> = [undefined, ...next.frames.map((f) => f.id)]
            const chosen = pickDifferent(rng, choices, o.frameId)
            if (chosen === undefined) delete o.frameId
            else o.frameId = chosen
          } else o.drawnHeight = roundPositive((o.drawnHeight ?? 60) + 15)
          return field
        },
      })
    }
  }

  const pool = forcedGroup ? candidates.filter((c) => c.group === forcedGroup) : candidates
  if (pool.length === 0) throw new Error(`randomEdit: no candidate for group ${String(forcedGroup)}`)
  const chosen = rng.pick(pool)
  const field = chosen.apply()
  // Normalize via parseDoc only if needed to keep canonical spans/blocks valid
  const doc = parseDoc(toBoardDoc(next))
  if (!doc) throw new Error(`randomEdit produced invalid board on ${chosen.recordId}.${field}`)
  const canonical: BoardState = {
    title: doc.title,
    frames: doc.frames,
    objects: doc.objects,
    ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
    ...(doc.appearance && { appearance: doc.appearance }),
  }
  return {
    board: canonical,
    recordId: chosen.recordId,
    recordKind: chosen.recordKind,
    group: chosen.group,
    field,
  }
}

// ---- Seeded draft generator over opsRules boards -------------------------------------------

/** The thing an object belongs to under T15: a caption's picture, else itself. */
function thingIds(board: BoardState, id: string): string[] {
  const rec = board.objects.find((o) => o.id === id)
  if (rec?.type === 'text' && rec.captionOf !== undefined) return [id, rec.captionOf]
  const cap = board.objects.find((o) => o.type === 'text' && o.captionOf === id)
  return cap ? [id, cap.id] : [id]
}

/**
 * Generates a guaranteed-valid `DraftChange[]` against `board` for seeded property tests. It obeys T15:
 * each thing (a picture with its caption) is changed by one row at most, nothing moves with a frame that
 * also moves, and nothing is placed against a thing a row deletes. With `overlap`, rows also refer to things
 * other rows change, which T15 allows: a card placed below a picture another row resizes, a frame moved with
 * a card placed below something in it, its words changed and a wire drawn to it, and two cards with one place.
 */
export function generateValidDraft(
  rng: Rng,
  board: BoardState,
  images: ReadonlyMap<string, { asset: string; width: number; height: number }>,
  opts: { overlap?: boolean } = {},
): DraftChange[] {
  const changes: DraftChange[] = []
  const unlockedFrames = board.frames.filter((f) => !f.locked)
  const unlockedImages = board.objects.filter((o): o is ImageRecord => o.type === 'image' && !o.locked)
  const unlockedTexts = board.objects.filter((o): o is TextRecord => o.type === 'text' && !o.locked && !o.captionOf && !o.noteFile)
  const unlockedNonCaptions = board.objects.filter((o) => !o.locked && !(o.type === 'text' && o.captionOf))
  const captionByImage = new Map<string, TextRecord>()
  for (const o of board.objects) if (o.type === 'text' && o.captionOf) captionByImage.set(o.captionOf, o)

  const usedTargets = new Set<string>()
  const claim = (id: string) => {
    for (const t of thingIds(board, id)) usedTargets.add(t)
  }
  const pickPlace = (allowFrame = true): Place | undefined => {
    const opts: Array<() => Place | undefined> = [() => undefined]
    if (allowFrame && board.frames.length > 0) opts.push(() => ({ in: rng.pick(board.frames).id }))
    const nonCap = board.objects.filter((o) => !(o.type === 'text' && o.captionOf))
    if (nonCap.length > 0) {
      opts.push(() => ({ below: rng.pick(nonCap).id }))
      opts.push(() => ({ beside: rng.pick(nonCap).id }))
    }
    return rng.pick(opts)()
  }

  // Always include at least one addition
  const p1 = pickPlace()
  changes.push({ kind: 'add-text', words: `Idea ${rng.int(1, 999)}`, ...(p1 && { place: p1 }) })

  if (images.size > 0 && rng.chance(0.7)) {
    const file = rng.pick([...images.keys()])
    const p = pickPlace()
    changes.push({
      kind: 'add-image',
      file,
      ...(rng.chance(0.4) && { caption: `Ref ${rng.int(1, 99)}` }),
      ...(p && { place: p }),
    })
  }

  if (rng.chance(0.6)) {
    changes.push({
      kind: 'add-frame',
      title: `Group ${rng.int(1, 99)}`,
      name: 'freshFrame',
      ...(rng.chance(0.5) && { width: rng.int(300, 700), height: rng.int(240, 520) }),
    })
    if (rng.chance(0.5)) {
      changes.push({ kind: 'add-text', words: 'Inside new frame', place: { in: '#freshFrame' } })
    }
  }

  // Wire between two frames not yet joined
  const wired = new Set((board.wires ?? []).map((w) => `${w.fromFrameId}\u0000${w.toFrameId}`))
  if (board.frames.length >= 2 && rng.chance(0.6)) {
    for (let tries = 0; tries < 8; tries++) {
      const a = rng.pick(board.frames)
      const b = rng.pick(board.frames)
      if (a.id === b.id || wired.has(`${a.id}\u0000${b.id}`)) continue
      wired.add(`${a.id}\u0000${b.id}`)
      changes.push({ kind: 'add-wire', from: a.id, to: b.id, ...(rng.chance(0.5) && { arrow: true as const }) })
      break
    }
  }

  // Move one unlocked non-caption item
  const moved: string[] = []
  const movable = unlockedNonCaptions.filter((o) => !usedTargets.has(o.id))
  if (movable.length > 0 && rng.chance(0.75)) {
    const target = rng.pick(movable)
    const refPool = board.objects.filter((o) => o.id !== target.id && !(o.type === 'text' && o.captionOf))
    const place: Place | null =
      board.frames.length > 0 && rng.chance(0.5)
        ? { in: rng.pick(board.frames).id }
        : refPool.length > 0
          ? rng.chance(0.5)
            ? { below: rng.pick(refPool).id }
            : { beside: rng.pick(refPool).id }
          : null
    if (place) {
      claim(target.id)
      moved.push(target.id)
      changes.push({ kind: 'move', items: [target.id], place })
    }
  }

  // Resize one unlocked non-caption item or frame
  const resizable: Array<FrameRecord | ObjectRecord> = [
    ...unlockedFrames.filter((f) => !usedTargets.has(f.id)),
    ...unlockedNonCaptions.filter((o) => !usedTargets.has(o.id)),
  ]
  if (resizable.length > 0 && rng.chance(0.75)) {
    const target = rng.pick(resizable)
    if (!('type' in target)) {
      usedTargets.add(target.id)
      changes.push({ kind: 'resize', item: target.id, times: 1.25 })
    } else if (target.type === 'text') {
      claim(target.id)
      const safeTimes = target.fontSize * 1.2 <= MAX_FONT_SIZE && target.fontSize * 1.2 >= MIN_FONT_SIZE ? 1.2 : 1
      changes.push({ kind: 'resize', item: target.id, times: safeTimes })
    } else {
      claim(target.id)
      changes.push({ kind: 'resize', item: target.id, times: 1.25 })
    }
  }

  // Words on one unlocked text
  const editableTexts = unlockedTexts.filter((t) => !usedTargets.has(t.id))
  if (editableTexts.length > 0 && rng.chance(0.75)) {
    const target = rng.pick(editableTexts)
    claim(target.id)
    changes.push({ kind: 'words', item: target.id, words: `Updated **note** ${rng.int(1, 999)}` })
  }

  // Caption on one unlocked image (whose caption, if any, is also unlocked)
  const captionable = unlockedImages.filter((im) => !usedTargets.has(im.id) && !captionByImage.get(im.id)?.locked)
  if (captionable.length > 0 && rng.chance(0.75)) {
    const target = rng.pick(captionable)
    claim(target.id)
    changes.push({ kind: 'caption', image: target.id, words: `Caption ${rng.int(1, 999)}` })
  }

  if (opts.overlap) {
    const isCaption = (o: ObjectRecord) => o.type === 'text' && o.captionOf !== undefined
    // A card placed below a picture or card that another row resizes
    const fresh = unlockedNonCaptions.filter((o) => !usedTargets.has(o.id))
    if (fresh.length > 0) {
      const k = rng.pick(fresh)
      claim(k.id)
      const times = k.type === 'text' ? (k.fontSize * 1.2 <= MAX_FONT_SIZE ? 1.2 : 1) : 1.25
      if (rng.chance(0.5)) {
        changes.push({ kind: 'add-text', words: `Under ${rng.int(1, 999)}`, place: { below: k.id } })
        changes.push({ kind: 'resize', item: k.id, times })
      } else {
        changes.push({ kind: 'resize', item: k.id, times })
        changes.push({ kind: 'add-text', words: `Under ${rng.int(1, 999)}`, place: { below: k.id } })
      }
    }
    // A frame moved away, a card placed below something in it, words changed inside it and a wire drawn to it
    const held = unlockedFrames.filter(
      (f) => !usedTargets.has(f.id) && !moved.some((id) => board.objects.find((o) => o.id === id)?.frameId === f.id) && board.objects.some((o) => o.frameId === f.id && !isCaption(o)),
    )
    if (held.length > 0) {
      const f = rng.pick(held)
      const outside = board.objects.filter((o) => o.frameId !== f.id && !isCaption(o))
      if (outside.length > 0) {
        usedTargets.add(f.id)
        const member = rng.pick(board.objects.filter((o) => o.frameId === f.id && !isCaption(o)))
        changes.push({ kind: 'move', items: [f.id], place: { beside: rng.pick(outside).id } })
        changes.push({ kind: 'add-text', words: `Below ${rng.int(1, 999)}`, place: { below: member.id } })
        const inside = unlockedTexts.filter((t) => t.frameId === f.id && !usedTargets.has(t.id))
        if (inside.length > 0 && rng.chance(0.7)) {
          const t = rng.pick(inside)
          claim(t.id)
          changes.push({ kind: 'words', item: t.id, words: `Inside **moved** ${rng.int(1, 999)}` })
        }
        const from = board.frames.find((g) => g.id !== f.id && !wired.has(`${g.id}\u0000${f.id}`))
        if (from && rng.chance(0.7)) {
          wired.add(`${from.id}\u0000${f.id}`)
          changes.push({ kind: 'add-wire', from: from.id, to: f.id })
        }
      }
    }
    // Two cards with one place (P8)
    const nonCap = board.objects.filter((o) => !isCaption(o))
    if (nonCap.length > 0) {
      const ref = rng.pick(nonCap).id
      changes.push({ kind: 'add-text', words: `Twin A ${rng.int(1, 99)}`, place: { below: ref } })
      changes.push({ kind: 'add-text', words: `Twin B ${rng.int(1, 99)}`, place: { below: ref } })
    }
  }

  // Delete one unlocked image or text not touched by earlier changes, and nothing a row is placed against
  const placedAgainst = new Set<string>()
  for (const c of changes) {
    if (!('place' in c) || c.place === undefined) continue
    const p = c.place
    if ('below' in p) placedAgainst.add(p.below)
    if ('beside' in p) placedAgainst.add(p.beside)
    if ('after' in p && p.after !== undefined) placedAgainst.add(p.after)
  }
  const deletable = board.objects.filter((o) => !o.locked && thingIds(board, o.id).every((t) => !usedTargets.has(t) && !placedAgainst.has(t)))
  if (deletable.length > 0 && rng.chance(0.6)) {
    const target = rng.pick(deletable)
    claim(target.id)
    changes.push({ kind: 'delete', item: target.id })
  }

  return changes
}

/**
 * A draft that breaks T15 on purpose, built on a valid one (`generateValidDraft`), with the numbers of the
 * rows that break it: a second row on a thing a row already changes (T15a), a card moved with the frame it is
 * in (T15b), and a card placed against a thing a row deletes (T15c). Null when the board allows none of these.
 */
export function generateT15BreakingDraft(
  rng: Rng,
  board: BoardState,
  images: ReadonlyMap<string, { asset: string; width: number; height: number }>,
): { draft: DraftChange[]; offending: number[] } | null {
  const draft = generateValidDraft(rng, board, images)
  const offending: number[] = []
  const append = (c: DraftChange, bad: boolean) => {
    draft.push(c)
    if (bad) offending.push(draft.length)
  }
  const isCaption = (o: ObjectRecord) => o.type === 'text' && o.captionOf !== undefined
  const targets = new Set<string>()
  const deleted = new Set<string>()
  for (const c of draft) {
    const ids = c.kind === 'move' ? c.items : c.kind === 'resize' || c.kind === 'words' || c.kind === 'delete' ? [c.item] : c.kind === 'caption' ? [c.image] : []
    for (const id of ids) for (const t of thingIds(board, id)) targets.add(t)
    if (c.kind === 'delete') {
      deleted.add(c.item)
      const cap = board.objects.find((o) => o.type === 'text' && o.captionOf === c.item)
      if (cap && !cap.locked) deleted.add(cap.id)
    }
  }
  const movedOwners = new Set(draft.flatMap((c) => (c.kind === 'move' ? c.items.map((id) => board.objects.find((o) => o.id === id)?.frameId) : [])))

  // T15b: a card moved while its frame moves
  if (rng.chance(0.6)) {
    const frames = board.frames.filter((f) => !f.locked && !targets.has(f.id) && !movedOwners.has(f.id))
    const start = frames.length > 0 ? rng.int(0, frames.length - 1) : 0
    for (const f of [...frames.slice(start), ...frames.slice(0, start)]) {
      const members = board.objects.filter((o) => o.frameId === f.id && !o.locked && !isCaption(o) && thingIds(board, o.id).every((t) => !targets.has(t)))
      const outside = board.objects.filter((o) => o.frameId !== f.id && !isCaption(o) && !deleted.has(o.id))
      if (members.length === 0 || outside.length === 0) continue
      const x = rng.pick(members)
      const away = outside.filter((o) => o.id !== x.id)
      if (away.length === 0) continue
      targets.add(f.id)
      for (const t of thingIds(board, x.id)) targets.add(t)
      append({ kind: 'move', items: [f.id], place: { beside: rng.pick(outside).id } }, false)
      append({ kind: 'move', items: [x.id], place: { below: rng.pick(away).id } }, true)
      break
    }
  }

  // T15a: a second row on a thing a row already changes
  const changed = [...targets].map((id) => board.frames.find((f) => f.id === id) ?? board.objects.find((o) => o.id === id)).filter((r) => r !== undefined)
  if (changed.length > 0 && rng.chance(0.7)) {
    const t = rng.pick(changed)
    if (!('type' in t)) append({ kind: 'resize', item: t.id, times: 1.25 }, true)
    else if (t.type === 'image') {
      const cap = board.objects.find((o) => o.type === 'text' && o.captionOf === t.id)
      const roll = rng.int(0, 3)
      if (cap?.locked || roll < 2) append({ kind: 'resize', item: t.id, times: 1.25 }, true)
      else if (cap && roll === 2) append({ kind: 'words', item: cap.id, words: `Caption again ${rng.int(1, 99)}` }, true)
      else append({ kind: 'caption', image: t.id, words: `Caption again ${rng.int(1, 99)}` }, true)
    } else if (t.type === 'text' && t.captionOf === undefined) {
      if (t.noteFile === undefined && rng.chance(0.5)) append({ kind: 'words', item: t.id, words: `Again ${rng.int(1, 99)}` }, true)
      else append({ kind: 'resize', item: t.id, times: 1 }, true)
    }
  }

  // T15c: a card placed against a thing a row deletes
  if (deleted.size > 0 && (offending.length === 0 || rng.chance(0.5))) {
    append({ kind: 'add-text', words: `Next to the deleted ${rng.int(1, 99)}`, place: rng.chance(0.5) ? { below: rng.pick([...deleted]) } : { beside: rng.pick([...deleted]) } }, true)
  }

  return offending.length > 0 ? { draft, offending } : null
}

// ---- Rubbish for "never throws" tests ------------------------------------------------------

const RUBBISH_KEYS = [
  'kind', 'words', 'note', 'place', 'name', 'file', 'caption', 'title', 'width', 'height', 'from', 'to', 'arrow',
  'items', 'item', 'times', 'image', 'in', 'after', 'below', 'beside', '__proto__', 'constructor', 'prototype',
  'n', 'v', 'id', 'board', 'author', 'run', 'at', 'reason', 'base', 'saw', 'outcome', 'labels', 'state', 'made',
  'asset', 'sourceWidth', 'sourceHeight', 'sawNoteWords', 'type', 'left', 'top', 'angle', 'text', 'fontSize',
] as const

const RUBBISH_LEAVES: readonly unknown[] = [
  0, -1, 1.5, 0.05, 12, 101, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e308, -0,
  '', ' ', 'x', '#', '#ghost', '#refs', 'f1', 'i1', 'c1', 't1', 'K4', 'Sleeves', '^i2', '__proto__', 'constructor',
  'add-text', 'add-image', 'add-frame', 'add-wire', 'move', 'resize', 'words', 'delete', 'caption', 'agent',
  'accepted', 'rejected', 'Liner draft.md', '../secret.md', '/tmp/hero.png', 'a'.repeat(300), true, false,
]

/**
 * A random value of any shape for "never throws" tests: leaves of every type (non-finite numbers,
 * near-miss strings), arrays inside arrays, and objects whose keys include the fields of proposals and
 * prototype-polluting ones (`__proto__`, `constructor`), set as own keys the way `JSON.parse` sets them.
 */
export function rubbish(rng: Rng, depth = 0): unknown {
  const roll = rng.int(0, depth >= 4 ? 3 : 7)
  if (roll === 0) return null
  if (roll === 1) return undefined
  if (roll <= 3) return rng.pick(RUBBISH_LEAVES)
  if (roll <= 5) return Array.from({ length: rng.int(0, 4) }, () => rubbish(rng, depth + 1))
  const out: Record<string, unknown> = {}
  for (let i = rng.int(0, 7); i > 0; i--) {
    Object.defineProperty(out, rng.pick(RUBBISH_KEYS), { value: rubbish(rng, depth + 1), enumerable: true, writable: true, configurable: true })
  }
  return out
}

/** `value` (a JSON tree) with one randomly chosen node replaced by `rubbish`. */
export function withRubbishAt(rng: Rng, value: unknown): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(value))
  const nodes: Array<{ parent: Record<string, unknown> | unknown[]; key: string | number }> = []
  const walk = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach((x, i) => {
        nodes.push({ parent: v, key: i })
        walk(x)
      })
    } else if (typeof v === 'object' && v !== null) {
      for (const k of Object.keys(v)) {
        nodes.push({ parent: v as Record<string, unknown>, key: k })
        walk((v as Record<string, unknown>)[k])
      }
    }
  }
  walk(copy)
  if (nodes.length === 0) return rubbish(rng)
  const { parent, key } = rng.pick(nodes)
  Object.defineProperty(parent, key, { value: rubbish(rng), enumerable: true, writable: true, configurable: true })
  return copy
}
