import { captionGap, captionPlacement } from '../captions.ts'
import { DEFAULT_VIEWPORT, round, roundPositive, textScaleOf } from '../doc.ts'
import type { MediaRecord } from '../doc.ts'
import { arrange, arrangedLayout, reachOf, rowHeightOf } from '../frameLayout.ts'
import type { LayoutPiece, Placed } from '../frameLayout.ts'
import { cornerInBox, fitTile, pictureTile, textTile, tileAspect } from '../frameLayoutRows.ts'
import { heldFixedHeight } from '../paper.ts'
import { membersToRelease, ownerAfterManipulation } from '../frames.ts'
import type { BoardState } from '../ops.ts'
import { STAND_IN_IMAGE, boxOf, oneLineHeight } from '../sizes.ts'
import { isBlankTextDoc } from '../textDoc.ts'
import { DOC_VERSION } from '../types.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord, ImageRecord, ObjectRecord, TextRecord, VideoRecord } from '../types.ts'
import type { Point, Rect, Size } from '../viewport.ts'
import { wiresWithout } from '../wires.ts'
import { TURNED_FIT_TRIES, cornerFor, fitPicture, fitSideCaption, fitsTurned, isTurned, scaledText, turnedHeight, turnedWidth } from '../layoutFit.ts'
import type { Sizer } from './placement.ts'
import { copyJson, newCaption, withWords } from './shared.ts'
import { changesMetrics, styledText, targetOf } from './style.ts'
import type { ResizePatch, StyleItem } from './types.ts'

/**
 * The board as proposal rows are applied to it, one row at a time (agent canvas Slice 7, rules A12 to A14,
 * A17, A18, A20, A24, T12, T15, T17). Resolving rows goes through these operations, so "where each record is
 * after the earlier rows" has one description: a later row sees an earlier resize's caption, a moved frame's
 * members, and a text's new height. One proposal changes a thing once (T15), so no operation has to give
 * meaning to two changes of one thing.
 *
 * Each operation does what the same action by hand does in the editor (A24): ownership after a move or a
 * resize is `ownerAfterManipulation` on the centre (rule O1), a frame resized alone lets go of the members
 * it no longer contains (O3, `membersToRelease`), and a caption always ends with its picture's owner
 * (`Editor.syncCaptions`). A row placed "in" a frame is owned by that frame (A18). Pure apart from this
 * object's own state; nothing given is changed.
 *
 * Layout frames (Slice 7 rule A19, Slice 8 rules Y3, Y20, Y21, Y44, M3 to M5, M9, M10, G1 to G7, E3, E4):
 * an operation that changes a layout frame's cards (one joins, leaves, is resized, reworded or deleted, a
 * caption changes, the frame's width changes) notes the frame, and `settle` arranges each noted frame as
 * the editor's `commit` would, so the next row and the final outlines see the board as accepting gives it.
 * A frame nothing changed is never arranged. A card that stops belonging to a frame, or goes from one frame
 * into another, loses its `span` and remembered `column` (Y44).
 */

const centreOf = (r: Rect): Point => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })
/** A frame that keeps its contents arranged in this build (Slice 8, Steps 8b to 8d: Column, Grid, Masonry, Rows). */
const keepsArranged = (f: FrameRecord | undefined): boolean => arrangedLayout(f?.layout) !== undefined
/** No frame is moved together with a card it owns in one row (T15b), so none counts as co-transformed (O1). */
const NO_FRAMES: ReadonlySet<string> = new Set()
/** The editor's columns when a frame stores none (`frameArrange.DEFAULT_COLUMNS`, Z1). */
const DEFAULT_COLUMNS = 3
/** A caption is not a card of a layout frame; it goes with its picture (Slice 8, rule Y3). */
const isCard = (o: ObjectRecord): boolean => o.type !== 'text' || (o.captionOf === undefined && (o.noteFile !== undefined || !isBlankTextDoc(o)))

function imageShape(rec: MediaRecord): Size {
  return rec.type === 'image' && rec.crop ? { width: rec.crop.width, height: rec.crop.height } : rec.sourceWidth && rec.sourceHeight ? { width: rec.sourceWidth, height: rec.sourceHeight } : { ...STAND_IN_IMAGE }
}

/** A record without the remembered column and span a card loses when it leaves its frame (Slice 8, rule Y44). */
function withoutLayoutFields<T extends ObjectRecord>(rec: T): T {
  if (rec.column === undefined && rec.span === undefined) return rec
  const next = { ...rec }
  delete next.column
  delete next.span
  return next
}

/** A text's height as the tab measures it, or one line of its size when the measure is not a size (A12). */
export function measureText(sizer: Sizer, rec: TextRecord, inLayout = false): number {
  try {
    const h = sizer.textHeight(inLayout ? { ...rec, inLayout } : rec)
    if (typeof h === 'number' && Number.isFinite(h) && h > 0) return h
  } catch {
    /* fall through to the stand-in */
  }
  return oneLineHeight(rec)
}

/** Where one card of a layout frame goes: worked out first, applied after (the editor's `Plan`). */
interface Plan {
  /** Images: the scale both ways; texts: the record as fitted (width, or letters for a turned one). */
  place: (p: Placed) => ObjectRecord
}

/**
 * What other waiting proposals would add, for a row to be placed clear of it. None of it can be named by a row,
 * and none of it is in the board a scene gives back (`Scene.state`).
 */
export interface Shadow {
  /** Cards waiting in the board's own layout frames, by the ids they have here. */
  ids: ReadonlySet<string>
  /** The board's objects with those cards at their places in the frames' order. */
  objects: readonly ObjectRecord[]
  /** The boxes of everything else waiting. */
  boxes: readonly Rect[]
  /** The last thing placed after a card so far (`Context.chain`), across proposals. */
  chain: ReadonlyMap<string, string>
}

export class Scene {
  readonly frames: FrameRecord[]
  objects: ObjectRecord[]
  readonly wires: FrameWireRecord[]
  /**
   * Heights measured here for texts this scene made or changed (a new card, new words, a new width, a caption
   * laid out by T17). The single source of what is stored as their `drawnHeight` (T19, `stored`).
   */
  private readonly heights = new Map<string, number>()
  private readonly doc: BoardDoc
  private readonly sizer: Sizer | undefined
  /** Layout frames whose cards a row changed, arranged by `settle` (Slice 8, rule Y20). */
  private readonly touched = new Set<string>()
  private readonly shadow: Shadow | undefined

  constructor(board: BoardState, sizer?: Sizer, shadow?: Shadow) {
    this.shadow = shadow
    this.frames = board.frames.map((f) => ({ ...f }))
    this.objects = (shadow?.objects ?? board.objects).slice()
    this.wires = (board.wires ?? []).slice()
    this.sizer = sizer
    this.doc = { version: DOC_VERSION, title: board.title, frames: this.frames, objects: [], viewport: { ...DEFAULT_VIEWPORT } }
  }

  record(id: string): FrameRecord | ObjectRecord | undefined {
    return this.frames.find((f) => f.id === id) ?? this.objects.find((o) => o.id === id)
  }

  object(id: string): ObjectRecord | undefined {
    return this.objects.find((o) => o.id === id)
  }

  hasFrame(id: string | undefined): boolean {
    return id !== undefined && this.frames.some((f) => f.id === id)
  }

  /** Whether `id` is a frame that keeps its contents arranged (Slice 8, rule E1). */
  arranges(id: string | undefined): boolean {
    return id !== undefined && keepsArranged(this.frames.find((f) => f.id === id))
  }

  /**
   * The card a thing stands for in a layout frame's order (Slice 8, rule Y3): a caption stands for its
   * picture, so a picture and its caption are one tile; anything else for itself.
   */
  tileOf(id: string): ObjectRecord | undefined {
    const rec = this.object(id)
    if (rec?.type === 'text' && rec.captionOf !== undefined) return this.object(rec.captionOf) ?? rec
    return rec
  }

  /** A frame's cards in stored order (Slice 8, rule Y3): what it owns, captions not counted. */
  members(frameId: string): ObjectRecord[] {
    return this.objects.filter((o) => o.frameId === frameId && isCard(o))
  }

  taken(id: string): boolean {
    return this.record(id) !== undefined || this.wires.some((w) => w.id === id)
  }

  /** The caption that claims `imageId`: the first in back-to-front order (`Editor.captionFor`). */
  captionOf(imageId: string): TextRecord | undefined {
    return this.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === imageId)
  }

  /** The upright box of a record as it is here, a text at the height measured for it when there is one. */
  boxOf(rec: FrameRecord | ObjectRecord): Rect {
    if ('type' in rec && rec.type === 'text' && rec.height === undefined) {
      const h = this.heights.get(rec.id)
      if (h !== undefined) return boxOf({ ...rec, drawnHeight: h }, this.doc)
    }
    return boxOf(rec, this.doc)
  }

  box(id: string): Rect | undefined {
    const rec = this.record(id)
    return rec ? this.boxOf(rec) : undefined
  }

  /** A text's own width and height here, before it is turned. */
  private textSize(rec: TextRecord): Size {
    const b = this.boxOf({ ...rec, angle: 0, scale: 1 })
    return { width: b.right - b.left, height: b.bottom - b.top }
  }

  /** A text's height: measured by the tab's sizer when there is one, else what is known of it. */
  measure(rec: TextRecord): number {
    if (this.sizer) return measureText(this.sizer, rec, this.arranges(rec.frameId))
    return this.heights.get(rec.id) ?? rec.drawnHeight ?? oneLineHeight(rec)
  }

  /** What a placed item keeps clear of (T9): images and texts, frames too when `withFrames`, but not `except`. */
  obstacles(withFrames: boolean, except: ReadonlySet<string> = new Set()): Rect[] {
    const out: Rect[] = [...(this.shadow?.boxes ?? [])]
    if (withFrames) for (const f of this.frames) if (!except.has(f.id)) out.push(this.boxOf(f))
    for (const o of this.objects) if (!except.has(o.id)) out.push(this.boxOf(o))
    return out
  }

  private put(rec: ObjectRecord): void {
    const i = this.objects.findIndex((o) => o.id === rec.id)
    if (i >= 0) this.objects[i] = rec
  }

  private withOwner<T extends ObjectRecord>(rec: T, owner: string | undefined): T {
    const next = { ...rec }
    if (owner === undefined) delete next.frameId
    else next.frameId = owner
    return next
  }

  /** Notes a layout frame whose cards changed, for `settle`. Any other frame is not arranged. */
  private touch(frameId: string | undefined): void {
    if (this.arranges(frameId)) this.touched.add(frameId!)
  }

  /**
   * A18: the frame named by "in", while it is on the board; else ownership as by hand (O1) for `box`, a
   * layout frame judged by its reach (Slice 8, rule Y13). `resized`: the change is not a move, so a card
   * of a layout frame keeps it (decision 2: only a move takes a card out).
   */
  private ownerFor(current: string | undefined, box: Rect, placedIn: string | undefined, resized = false): string | undefined {
    if (placedIn !== undefined && this.hasFrame(placedIn)) return placedIn
    if (resized && keepsArranged(this.frames.find((f) => f.id === current))) return current
    return ownerAfterManipulation(current, centreOf(box), this.ownerFrames(), NO_FRAMES)
  }

  /** The frames as ownership judges them: a layout frame by its reach over the cards it holds now (Y13). */
  private ownerFrames(): FrameRecord[] {
    return this.frames.map((f) => {
      if (!keepsArranged(f)) return f
      const placed = this.objects.filter((o) => o.frameId === f.id).map((o) => {
        const b = this.boxOf(o)
        return { id: o.id, left: b.left, top: b.top, width: b.right - b.left, height: b.bottom - b.top }
      })
      const reach = reachOf(f, placed)
      return { ...f, left: reach.left, top: reach.top, width: reach.width, height: reach.height }
    })
  }

  /** R6. A card that leaves Rows takes its drawn size with it, just like a completed corner drag. */
  private transfer(rec: ObjectRecord, owner: string | undefined): ObjectRecord {
    if (rec.frameId === owner) return rec
    const next = this.withOwner(withoutLayoutFields(rec), owner)
    if (next.type !== 'text') return next
    if (next.scale !== undefined && this.frames.find((f) => f.id === owner)?.layout !== 'rows') {
      const scale = textScaleOf(next)
      delete next.scale
      if (Math.abs(scale - 1) >= 0.001) {
        Object.assign(next, scaledText(next, scale))
        if (next.height !== undefined) next.height = heldFixedHeight(next.height, next.fontSize, next.surface)
      }
    }
    const leaving = this.arranges(rec.frameId) && !this.arranges(owner)
    if (leaving && !next.captionOf && this.sizer?.looseWidth) {
      next.width = roundPositive(this.sizer.looseWidth(next))
    }
    if (leaving || this.arranges(owner)) this.setHeight(next)
    return next
  }

  /** A caption ends with its picture's owner (`Editor.syncCaptions`). */
  private syncCaption(imageId: string): void {
    const image = this.object(imageId)
    const cap = this.captionOf(imageId)
    if (!image || !cap || cap.frameId === image.frameId) return
    this.put(this.transfer(cap, image.frameId))
  }

  /**
   * T17: a picture's caption laid out by the editor's rule (`Editor.positionCaption`): placed with
   * `captionPlacement`, rewrapped to the width that gives, measured again at that width, and placed again with
   * the height measured. Called whenever a row changes a caption's words or its picture's box. A caption of
   * a picture in a Rows frame is placed at the size it is drawn (its `scale`, rule R4) and keeps its own width.
   */
  private layCaption(imageId: string): void {
    const image = this.object(imageId)
    const cap = this.captionOf(imageId)
    if (!image || !cap) return
    const bounds = this.boxOf(image)
    const was = this.boxOf(cap)
    const s = textScaleOf(cap)
    const box = { width: cap.width * s, height: was.bottom - was.top, fontSize: cap.fontSize, ...(s !== 1 && { scale: s }) }
    // Slice 8, rule Y49: in a layout frame a caption sits square to its picture; its snapped place stays stored.
    const position = keepsArranged(this.frames.find((f) => f.id === image.frameId)) ? undefined : cap.captionPosition
    const first = captionPlacement(bounds, cap.captionSide, box, position)
    // Rows supplies the wrap width. Dividing the rounded photo bounds by its scale can change a line break.
    const own = cap.scale === undefined ? first.width : cap.width
    const rewrapped: TextRecord = { ...cap, width: own }
    const height = cap.height ?? this.measure(rewrapped)
    const placed = captionPlacement(bounds, cap.captionSide, { ...box, width: own * s, height: height * s }, position)
    this.put({ ...cap, ...placed, width: own })
    if (cap.height === undefined) this.heights.set(cap.id, height)
  }

  private setHeight(rec: TextRecord, height?: number): void {
    if (rec.height !== undefined) return
    this.heights.set(rec.id, height ?? this.measure(rec))
  }

  /**
   * A text at a new wrap width (the editor's `setWrapWidth`): measured again when the width changes; a
   * fixed height stays. At the width it has, it keeps the height it is drawn at.
   */
  private wrapped(rec: TextRecord, width: number): TextRecord {
    if (rec.width === width && (rec.height !== undefined || this.heights.has(rec.id) || rec.drawnHeight !== undefined)) return rec
    const next: TextRecord = { ...rec, width }
    this.setHeight(next)
    return next
  }

  // ---- layout frames (Slice 7 rule A19; Slice 8 rules Y3, Y20, Y21, M3 to M5, G1 to G7, E3, E4) ----

  /**
   * Puts `id`, a card of `frameId`, next after `after` in the frame's stored order, or last when `after` is
   * not given or is not a card of the frame (A19: "below" and "beside" B mean next after B, "in" means at
   * the end). The cards are restacked within the places in the stack they hold, as the editor's
   * `restackWithin` does; a caption keeps its place in the stack and goes with its picture.
   */
  placeInOrder(id: string, frameId: string, after?: string): void {
    const members = this.members(frameId)
    const index = members.findIndex((o) => o.id === id)
    if (index < 0) return
    const [card] = members.splice(index, 1)
    const anchor = members.findIndex((o) => o.id === after)
    members.splice(anchor < 0 ? members.length : anchor + 1, 0, card!)
    let slot = 0
    this.objects = this.objects.map((o) => o.frameId === frameId && isCard(o) ? members[slot++]! : o)
    this.touch(frameId)
  }

  /** Arranges every layout frame a row changed (Y20), in board order, and forgets them. */
  settle(all = false): void {
    for (const f of this.frames) if ((all || this.touched.has(f.id)) && keepsArranged(f)) this.arrangeFrame(f)
    this.touched.clear()
  }

  /**
   * One layout frame arranged as the editor's `FrameArranger.planFrame` and `apply` do (Y5, Y21, M12): the
   * engine places each card, a text is wrapped to its slot's width and measured, a picture scaled to its
   * slot (in a grid, inside the cell's side), a caption fitted with its picture as one place and then laid
   * out square to it (Y49). In masonry with every column showing, each card remembers the column it took
   * (M4); otherwise no column is stored or forgotten (M3, M5, G1).
   */
  private arrangeFrame(frame: FrameRecord): void {
    const layout = arrangedLayout(frame.layout)
    if (!layout) return
    if (layout === 'rows') return this.arrangeRows(frame)
    const settings = { layout, columns: frame.columns ?? DEFAULT_COLUMNS, rowHeight: rowHeightOf(frame.rowSize) }
    const members = this.members(frame.id)
    const byId = new Map(members.map((o) => [o.id, o]))
    const pieces = members.map((o) => this.pieceOf(o))
    const plans = new Map<string, Plan>()
    const fit = (id: string, width: number, cell?: number): Size => {
      const rec = byId.get(id)
      if (!rec) return { width, height: width }
      const { size, plan } = rec.type !== 'text' ? this.fitImage(rec, width, cell) : this.fitText(rec, width)
      plans.set(id, plan)
      return size
    }
    const placed = arrange(frame, settings, pieces, fit)
    const images: string[] = []
    for (const p of placed) {
      const plan = plans.get(p.id)
      if (!plan) continue
      let rec = plan.place(p)
      if (p.column !== undefined && rec.column !== p.column) rec = { ...rec, column: p.column }
      this.put(rec)
      if (rec.type !== 'text') images.push(rec.id)
    }
    for (const id of images) if (this.captionOf(id)) this.layCaption(id)
  }

  /** R3?R5. Rows uses the unscaled shape of the whole tile, including a picture's caption. */
  private arrangeRows(frame: FrameRecord): void {
    const rowHeight = rowHeightOf(frame.rowSize)
    const tiles = this.members(frame.id).map((rec) => {
      const angle = rec.angle ?? 0
      if (rec.type === 'text') {
        const own = this.textSize(rec)
        return { rec, angle, own, tile: textTile(own, angle) }
      }
      const own = imageShape(rec)
      const cap = this.captionOf(rec.id)
      const tile = pictureTile(own, angle, rowHeight, cap && {
        side: cap.captionSide, width: cap.width, fontSize: cap.fontSize,
        heightAt: (width) => this.textSize(this.wrapped(cap, width)).height,
      })
      return { rec, angle, own, tile, cap }
    })
    const settings = { layout: 'rows' as const, columns: DEFAULT_COLUMNS, rowHeight }
    const pieces = tiles.map(({ rec, tile }) => ({ id: rec.id, aspect: tileAspect(tile) }))
    const byId = new Map(tiles.map((t) => [t.rec.id, t]))
    for (const place of arrange(frame, settings, pieces, () => ({ width: 0, height: 0 }))) {
      const { rec, angle, own, tile, cap } = byId.get(place.id)!
      const fit = fitTile(tile, place)
      const factor = roundPositive(fit.factor, 5)
      const scale = fit.picture ? roundPositive(fit.picture.scale, 5) : factor
      const box = fit.picture ?? place
      const at = cornerInBox({ x: box.left, y: box.top }, { width: own.width * scale, height: own.height * scale }, angle)
      const pos = { left: round(at.x), top: round(at.y) }
      if (rec.type === 'text') this.put({ ...rec, ...pos, scale })
      else {
        this.put({ ...rec, ...pos, scaleX: scale, scaleY: scale })
        if (cap && tile.caption) {
          this.put({ ...cap, width: tile.caption.width, scale: factor })
          this.layCaption(rec.id)
        }
      }
    }
  }

  /** A card as the engine sees it (the editor's `pieceOf`, Y5, M3, G3): span, the shape of its box, column, and `flows` for a text. */
  private pieceOf(rec: ObjectRecord): LayoutPiece {
    const b = this.boxOf(rec)
    const h = b.bottom - b.top
    return {
      id: rec.id,
      ...(rec.span === 2 && { span: 2 as const }),
      aspect: h > 0 ? (b.right - b.left) / h : 1,
      ...(rec.column !== undefined && { column: rec.column }),
      ...(rec.type === 'text' && { flows: true as const }),
    }
  }

  /**
   * A text's place (Y21, F2, L5; the editor's `fitText`): wrapped to the slot's width at its own letter
   * size, as tall as it is measured (a fixed height stays). Turned, its letters, width and heights are
   * resized together until the box around it is the slot's width (Y11).
   */
  private fitText(rec: TextRecord, width: number): { size: Size; plan: Plan } {
    const angle = rec.angle ?? 0
    const turned = isTurned(angle)
    const fitted = turned ? this.fitTurnedText(rec, angle, width) : this.wrapped(rec, roundPositive(width))
    const own = this.textSize(fitted)
    const bh = turned ? turnedHeight(own, angle) : own.height
    const bw = turned ? turnedWidth(own, angle) : own.width
    const place = (p: Placed): ObjectRecord => ({ ...fitted, ...cornerFor(p.left, p.top, { width: bw, height: bh }, own, angle) })
    return { size: { width, height: bh }, plan: { place } }
  }

  /**
   * Y11 for a turned text (the editor's `fitTurnedText`): each try starts from the text as stored and the
   * slot alone; when no try lands in the band the text keeps the size it has.
   */
  private fitTurnedText(rec: TextRecord, angle: number, slot: number): TextRecord {
    const drawn = (r: TextRecord) => turnedWidth(this.textSize(r), angle)
    if (!(slot > 0) || fitsTurned(drawn(rec), slot)) return rec
    const had = this.heights.get(rec.id)
    let scale = 1
    let now = rec
    for (let i = 0; i < TURNED_FIT_TRIES; i++) {
      const w = drawn(now)
      if (!(w > 0)) break
      scale *= slot / w
      if (!Number.isFinite(scale) || scale <= 0) break
      now = scaledText(rec, scale)
      this.setHeight(now)
      if (fitsTurned(drawn(now), slot)) return now
    }
    if (had === undefined) this.heights.delete(rec.id)
    else this.heights.set(rec.id, had)
    return rec
  }

  /**
   * A picture's place (Y21, Y46, M12, G5, G6, E3, E4; the editor's `fitImage`): its shape from its source
   * size and crop, scaled to the slot's width (in a grid, inside the cell's side too); with a caption above
   * or below, the caption is the picture's width and adds its height; beside it, picture and caption share
   * the slot's width, and in a grid a picture left taller than the cell is brought down to it while the
   * caption takes the rest. A caption's snapped place is not used here (Y49).
   */
  private fitImage(rec: MediaRecord, width: number, cell?: number): { size: Size; plan: Plan } {
    const angle = rec.angle ?? 0
    const shape = imageShape(rec)
    let caption = this.captionOf(rec.id)
    const side = caption?.captionSide
    const beside = side === 'left' || side === 'right'
    const gap = caption ? captionGap(caption.fontSize) : 0
    let slot = width
    if (caption && beside) {
      const picture = turnedWidth({ width: shape.width * rec.scaleX, height: shape.height * rec.scaleY }, angle)
      const room = Math.max(0, width - gap)
      const capWidth = fitSideCaption(shape, angle, picture, caption.width, room, cell)
      if (caption.width !== capWidth) {
        caption = this.wrapped(caption, capWidth)
        this.put(caption)
      }
      slot = Math.max(1, room - capWidth)
    }
    const fitted = fitPicture(shape, angle, slot, cell)
    const scale = roundPositive(fitted.scale, 5)
    let capHeight = 0
    if (caption) {
      if (!beside) {
        const w = roundPositive(fitted.box.width)
        if (caption.width !== w) {
          caption = this.wrapped(caption, w)
          this.put(caption)
        }
      }
      capHeight = this.textSize(caption).height
    }
    const height = !caption ? fitted.box.height : beside ? Math.max(fitted.box.height, capHeight) : fitted.box.height + gap + capHeight
    const place = (p: Placed): ObjectRecord => {
      const boxLeft = p.left + (caption && side === 'left' ? p.width - fitted.box.width : 0)
      const boxTop = p.top + (caption && side === 'top' ? capHeight + gap : 0)
      const at = cornerFor(boxLeft, boxTop, fitted.box, { width: shape.width * scale, height: shape.height * scale }, angle)
      return { ...rec, scaleX: scale, scaleY: scale, ...at }
    }
    return { size: { width: beside ? width : fitted.box.width, height }, plan: { place } }
  }

  // ---- operations: each returns null when done, or why it could not be ----------------------------

  /** Absolute canvas coordinates (null) keep the card loose even over a frame. */
  addText(rec: TextRecord, height: number, placedIn: string | undefined | null): string | null {
    if (this.taken(rec.id)) return 'It is already on the board.'
    const draft = this.withOwner(copyJson(rec), undefined)
    this.heights.set(draft.id, height)
    const owned = placedIn === null ? draft : this.withOwner(draft, this.ownerFor(undefined, this.boxOf(draft), placedIn))
    // The initial height was measured as a loose card. Its width can stay the same even when wrapping changes.
    if (this.arranges(owned.frameId)) this.setHeight(owned)
    this.objects.push(owned)
    this.touch(owned.frameId)
    return null
  }

  addImage(rec: ImageRecord, caption: TextRecord | undefined, placedIn: string | undefined): string | null {
    return this.addMedia(rec, caption, placedIn)
  }

  addVideo(rec: VideoRecord, caption: TextRecord | undefined, owner: string | undefined): void {
    this.addMedia(rec, caption, owner)
  }

  /** A picture or video and its caption join the same frame and form a single tile (T17, Y3). */
  private addMedia(rec: MediaRecord, caption: TextRecord | undefined, placedIn: string | undefined): string | null {
    if (this.taken(rec.id) || (caption && this.taken(caption.id))) return 'It is already on the board.'
    const draft = this.withOwner(copyJson(rec), undefined)
    const image = this.withOwner(draft, this.ownerFor(undefined, this.boxOf(draft), placedIn))
    this.objects.push(image)
    if (caption) {
      this.objects.push(this.withOwner({ ...copyJson(caption), captionOf: image.id }, image.frameId))
      this.layCaption(image.id)
    }
    this.touch(image.frameId)
    return null
  }

  addFrame(rec: FrameRecord): string | null {
    if (this.taken(rec.id)) return 'It is already on the board.'
    this.frames.push(copyJson(rec))
    return null
  }

  addWire(rec: FrameWireRecord): string | null {
    if (this.taken(rec.id)) return 'It is already on the board.'
    if (rec.fromFrameId === rec.toFrameId || !this.hasFrame(rec.fromFrameId) || !this.hasFrame(rec.toFrameId)) return 'The frame is gone.'
    // T10: a wire already joins two frames when one goes the same way, whatever its edges.
    if (this.wires.some((w) => w.fromFrameId === rec.fromFrameId && w.toFrameId === rec.toFrameId)) return 'These frames are already joined.'
    this.wires.push(copyJson(rec))
    return null
  }

  /**
   * One thing of a move to (`left`, `top`), as a drag by hand (A14, A24): a frame takes its members and their
   * captions, each once; a picture takes its caption. Nothing a row moves is in a frame it also moves (T15b),
   * so nothing is both placed and carried. A card whose owner changes loses its span and remembered column
   * (Y44), and one that joins a layout frame goes last in its order (M9) until `placeInOrder` says otherwise.
   */
  moveOne(id: string, left: number, top: number, placedIn: string | undefined): string | null {
    const rec = this.record(id)
    if (!rec) return 'Something it moves is gone.'
    const dx = left - rec.left
    const dy = top - rec.top
    const carried = new Set<string>()
    const carry = (o: ObjectRecord) => {
      if (carried.has(o.id)) return
      carried.add(o.id)
      this.put({ ...o, left: round(o.left + dx), top: round(o.top + dy) })
    }
    if (!('type' in rec)) {
      const i = this.frames.findIndex((f) => f.id === id)
      this.frames[i] = { ...rec, left, top }
      for (const o of this.objects.slice()) {
        if (o.frameId !== id) continue
        carry(this.object(o.id)!)
        if (o.type !== 'text') {
          const cap = this.captionOf(o.id)
          if (cap) carry(cap)
          this.layCaption(o.id)
          this.syncCaption(o.id)
        }
      }
      return null
    }
    const moved = { ...rec, left, top } as ObjectRecord
    const owner = this.ownerFor(rec.frameId, this.boxOf(moved), placedIn)
    const changed = owner !== rec.frameId
    this.put(this.transfer(moved, owner))
    if (rec.type !== 'text') {
      const cap = this.captionOf(id)
      if (cap) carry(cap)
      this.syncCaption(id)
      this.layCaption(id)
    }
    this.touch(rec.frameId)
    this.touch(owner)
    if (changed && owner !== undefined && this.arranges(owner)) this.placeInOrder(id, owner)
    return null
  }

  /**
   * A resize as by hand (A24, F4): a frame alone moves nothing it holds and lets go of the members it no longer
   * contains (O3); a picture's caption keeps to its side; a picture or a text is then owned by O1, and a
   * text is measured again at its new size (F5). A layout frame lets go of nothing and is arranged again
   * (Y27); a card of one keeps it and the frame is arranged again (decision 2, Y20).
   */
  resize(id: string, patch: ResizePatch): string | null {
    const rec = this.record(id)
    if (!rec) return 'What it resizes is gone.'
    if (!('type' in rec)) {
      const after: FrameRecord = { ...rec, ...(patch.width !== undefined && { width: patch.width }), ...(patch.height !== undefined && { height: patch.height }) }
      this.frames[this.frames.findIndex((f) => f.id === id)] = after
      if (after.width === rec.width && after.height === rec.height) return null
      if (keepsArranged(after)) {
        this.touch(id) // a layout frame lets go of nothing (Y27)
        return null
      }
      const members = this.objects.filter((o) => o.frameId === id && !(o.type === 'text' && o.captionOf !== undefined))
      const released = new Set(membersToRelease(after, members.map((o) => ({ id: o.id, centre: centreOf(this.boxOf(o)) }))))
      for (const o of members) {
        if (released.has(o.id)) this.put(this.withOwner(o, undefined))
        if (o.type !== 'text') this.syncCaption(o.id)
      }
      return null
    }
    const next = { ...rec }
    if (next.type !== 'text') {
      if (patch.scaleX !== undefined) next.scaleX = patch.scaleX
      if (patch.scaleY !== undefined) next.scaleY = patch.scaleY
    } else {
      for (const k of ['width', 'height', 'minHeight', 'fontSize'] as const) if (patch[k] !== undefined) next[k] = patch[k]!
      this.setHeight(next)
    }
    // Resizing a loose card can move its centre into a layout frame. Fit it there before drawing its outline.
    const owner = this.ownerFor(rec.frameId, this.boxOf(next), undefined, true)
    const owned = this.withOwner(next, owner)
    if (owned.type === 'text' && this.arranges(rec.frameId) !== this.arranges(owner)) this.setHeight(owned)
    this.put(owned)
    if (owned.type !== 'text') {
      this.syncCaption(id)
      this.layCaption(id)
    }
    this.touch(owner)
    return null
  }

  setStyle(item: StyleItem): string | null {
    const rec = this.record(item.item)
    if (!rec || rec.locked || targetOf(rec) !== item.target) return 'The item cannot be styled.'
    if (!('type' in rec)) {
      if (item.style.fill === 'default') delete rec.fill
      else rec.fill = item.style.fill
      return null
    }
    if (rec.type !== 'text') return 'Only text, captions and frames can be styled.'
    const next = styledText(rec, item.style)
    if (!next) return 'The style would change the words.'
    if (changesMetrics(item.style, item.saw)) this.replaceText(next)
    else this.put(next)
    return null
  }

  /** New words for a text (A5, T11), measured again (F5). Typing never changes an owner. */
  setWords(id: string, words: string): string | null {
    const rec = this.object(id)
    if (!rec || rec.type !== 'text') return 'The text is gone.'
    this.replaceText(withWords(rec, words, this.frames))
    return null
  }

  private replaceText(next: TextRecord) {
    this.setHeight(next)
    this.put(next)
    if (next.captionOf !== undefined) this.layCaption(next.captionOf)
    this.touch(next.frameId)
  }

  /** A delete as `Editor.removeSelection` does it: a picture takes its caption, but a locked caption stays, detached. */
  remove(id: string): string | null {
    const rec = this.object(id)
    if (!rec) return 'It is already gone.'
    const gone = new Set<string>()
    this.objects = this.objects.flatMap((x) => {
      const caption = rec.type !== 'text' && x.type === 'text' && x.captionOf === id
      if (x.id === id || (caption && !x.locked)) {
        gone.add(x.id)
        return []
      }
      if (!caption) return [x]
      const kept: TextRecord = { ...x }
      delete kept.captionOf
      delete kept.captionSide
      delete kept.captionPosition
      return [kept]
    })
    // A wire between two cards (X3) goes with either card, as `Editor.removeSelection` does.
    const wired = this.wires.length
    const kept = wiresWithout(this.wires, gone)
    if (kept.length !== wired) this.wires.splice(0, wired, ...kept)
    this.touch(rec.frameId) // the rest close up (M10, Y28)
    return null
  }

  /**
   * A caption's words (A5): the picture's caption as it is here gets them; a picture with none gets a new
   * caption with the id `newId`.
   */
  caption(imageId: string, words: string, newId: string | undefined): string | null {
    const image = this.object(imageId)
    if (!image || image.type === 'text') return 'The picture is gone.'
    const existing = this.captionOf(imageId)
    if (existing) {
      this.put(withWords(existing, words, this.frames))
      this.layCaption(imageId)
      this.syncCaption(imageId)
      this.touch(image.frameId)
      return null
    }
    if (newId === undefined || this.taken(newId)) return 'The caption could not be made.'
    this.objects.splice(this.objects.indexOf(image) + 1, 0, newCaption(newId, image, this.boxOf(image), words, this.frames))
    this.layCaption(imageId)
    this.touch(image.frameId)
    return null
  }

  /** A wire's edges set again (T18: a wire added by a proposal faces its frames as they are after every row). */
  setWireEdges(id: string, edges: Pick<FrameWireRecord, 'fromEdge' | 'toEdge'>): void {
    const i = this.wires.findIndex((w) => w.id === id)
    if (i >= 0) this.wires[i] = { ...this.wires[i]!, ...edges }
  }

  /**
   * T19: a record as the board stores it. A text measured here carries the height measured as its `drawnHeight`,
   * so whatever is placed later, and the layer's box, see its real box; a text with a fixed height stores none,
   * and a text not measured here keeps the drawn height it had.
   */
  stored<T extends ObjectRecord>(rec: T): T {
    if (rec.type !== 'text' || rec.height !== undefined) return rec
    const h = this.heights.get(rec.id)
    return h === undefined ? rec : { ...rec, drawnHeight: h }
  }

  /** The board as it is here, each record as stored (T19); title and appearance as on `board`. */
  state(board: BoardState): BoardState {
    return {
      title: board.title,
      frames: this.frames.slice(),
      objects: this.objects.filter((o) => !this.shadow?.ids.has(o.id)).map((o) => this.stored(o)),
      ...(this.wires.length > 0 && { wires: this.wires.slice() }),
      ...(board.appearance && { appearance: board.appearance }),
    }
  }
}
