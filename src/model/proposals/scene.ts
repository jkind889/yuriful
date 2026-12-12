import { captionPlacement } from '../captions.ts'
import { DEFAULT_VIEWPORT, round, roundPositive, textScaleOf } from '../doc.ts'
import { arrangedLayout, reachOf } from '../frameLayout.ts'
import { membersToRelease, ownerAfterManipulation } from '../frames.ts'
import type { BoardState } from '../ops.ts'
import { boxOf, oneLineHeight } from '../sizes.ts'
import { DOC_VERSION } from '../types.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord, ImageRecord, ObjectRecord, TextRecord } from '../types.ts'
import type { Point, Rect } from '../viewport.ts'
import type { Sizer } from './placement.ts'
import { copyJson, newCaption, withWords } from './shared.ts'
import type { ResizePatch } from './types.ts'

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
 */

const centreOf = (r: Rect): Point => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })
/** A frame that keeps its contents arranged in this build (Slice 8, Steps 8b to 8d: Column, Grid, Masonry, Rows). */
const keepsArranged = (f: FrameRecord | undefined): boolean => arrangedLayout(f?.layout) !== undefined
/** No frame is moved together with a card it owns in one row (T15b), so none counts as co-transformed (O1). */
const NO_FRAMES: ReadonlySet<string> = new Set()

/** A text's height as the tab measures it, or one line of its size when the measure is not a size (A12). */
export function measureText(sizer: Sizer, rec: TextRecord): number {
  try {
    const h = sizer.textHeight(rec)
    if (typeof h === 'number' && Number.isFinite(h) && h > 0) return h
  } catch {
    /* fall through to the stand-in */
  }
  return oneLineHeight(rec)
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

  constructor(board: BoardState, sizer?: Sizer) {
    this.frames = board.frames.map((f) => ({ ...f }))
    this.objects = board.objects.slice()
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

  /** A text's height: measured by the tab's sizer when there is one, else what is known of it. */
  measure(rec: TextRecord): number {
    if (this.sizer) return measureText(this.sizer, rec)
    return this.heights.get(rec.id) ?? rec.drawnHeight ?? oneLineHeight(rec)
  }

  /** What a placed item keeps clear of (T9): images and texts, frames too when `withFrames`, but not `except`. */
  obstacles(withFrames: boolean, except: ReadonlySet<string> = new Set()): Rect[] {
    const out: Rect[] = []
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

  /** A caption ends with its picture's owner (`Editor.syncCaptions`). */
  private syncCaption(imageId: string): void {
    const image = this.object(imageId)
    const cap = this.captionOf(imageId)
    if (!image || !cap || cap.frameId === image.frameId) return
    this.put(this.withOwner(cap, image.frameId))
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
    const own = s === 1 ? first.width : roundPositive(first.width / s)
    const rewrapped: TextRecord = { ...cap, width: own }
    const height = cap.height ?? this.measure(rewrapped)
    const placed = captionPlacement(bounds, cap.captionSide, { ...box, width: own * s, height: height * s }, position)
    this.put({ ...cap, ...placed, ...(s !== 1 && { width: own }) })
    if (cap.height === undefined) this.heights.set(cap.id, height)
  }

  private setHeight(rec: TextRecord, height?: number): void {
    if (rec.height !== undefined) return
    this.heights.set(rec.id, height ?? this.measure(rec))
  }

  // ---- operations: each returns null when done, or why it could not be ----------------------------

  addText(rec: TextRecord, height: number, placedIn: string | undefined): string | null {
    if (this.taken(rec.id)) return 'It is already on the board.'
    const draft = this.withOwner(copyJson(rec), undefined)
    this.heights.set(draft.id, height)
    const owned = this.withOwner(draft, this.ownerFor(undefined, this.boxOf(draft), placedIn))
    this.objects.push(owned)
    return null
  }

  /** A new picture, with its caption under it (a new caption, as `Editor.editCaption` places one, laid out by T17). */
  addImage(rec: ImageRecord, caption: TextRecord | undefined, placedIn: string | undefined): string | null {
    if (this.taken(rec.id) || (caption && this.taken(caption.id))) return 'It is already on the board.'
    const draft = this.withOwner(copyJson(rec), undefined)
    const image = this.withOwner(draft, this.ownerFor(undefined, this.boxOf(draft), placedIn))
    this.objects.push(image)
    if (caption) {
      this.objects.push(this.withOwner({ ...copyJson(caption), captionOf: image.id }, image.frameId))
      this.layCaption(image.id)
    }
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
   * so nothing is both placed and carried.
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
        if (o.type === 'image') {
          const cap = this.captionOf(o.id)
          if (cap) carry(cap)
          this.layCaption(o.id)
          this.syncCaption(o.id)
        }
      }
      return null
    }
    const moved = { ...rec, left, top } as ObjectRecord
    this.put(this.withOwner(moved, this.ownerFor(rec.frameId, this.boxOf(moved), placedIn)))
    if (rec.type === 'image') {
      const cap = this.captionOf(id)
      if (cap) carry(cap)
      this.layCaption(id)
      this.syncCaption(id)
    }
    return null
  }

  /**
   * A resize as by hand (A24, F4): a frame alone moves nothing it holds and lets go of the members it no longer
   * contains (O3); a picture's caption keeps to its side; a picture or a text is then owned by O1, and a
   * text is measured again at its new size (F5).
   */
  resize(id: string, patch: ResizePatch): string | null {
    const rec = this.record(id)
    if (!rec) return 'What it resizes is gone.'
    if (!('type' in rec)) {
      const after: FrameRecord = { ...rec, ...(patch.width !== undefined && { width: patch.width }), ...(patch.height !== undefined && { height: patch.height }) }
      this.frames[this.frames.findIndex((f) => f.id === id)] = after
      if (after.width === rec.width && after.height === rec.height) return null
      if (keepsArranged(after)) return null // a layout frame lets go of nothing (Y27)
      const members = this.objects.filter((o) => o.frameId === id && !(o.type === 'text' && o.captionOf !== undefined))
      const released = new Set(membersToRelease(after, members.map((o) => ({ id: o.id, centre: centreOf(this.boxOf(o)) }))))
      for (const o of members) {
        if (released.has(o.id)) this.put(this.withOwner(o, undefined))
        if (o.type === 'image') this.syncCaption(o.id)
      }
      return null
    }
    if (rec.type === 'image') {
      const next: ImageRecord = { ...rec, ...(patch.scaleX !== undefined && { scaleX: patch.scaleX }), ...(patch.scaleY !== undefined && { scaleY: patch.scaleY }) }
      this.put(this.withOwner(next, this.ownerFor(rec.frameId, this.boxOf(next), undefined, true)))
      this.layCaption(id)
      this.syncCaption(id)
      return null
    }
    const next: TextRecord = { ...rec }
    for (const k of ['width', 'height', 'minHeight', 'fontSize'] as const) if (patch[k] !== undefined) next[k] = patch[k]!
    this.setHeight(next)
    this.put(this.withOwner(next, this.ownerFor(rec.frameId, this.boxOf(next), undefined, true)))
    return null
  }

  /** New words for a text (A5, T11), measured again (F5). Typing never changes an owner. */
  setWords(id: string, words: string): string | null {
    const rec = this.object(id)
    if (!rec || rec.type !== 'text') return 'The text is gone.'
    const next = withWords(rec, words, this.frames)
    this.setHeight(next)
    this.put(next)
    if (next.captionOf !== undefined) this.layCaption(next.captionOf)
    return null
  }

  /** A delete as `Editor.removeSelection` does it: a picture takes its caption, but a locked caption stays, detached. */
  remove(id: string): string | null {
    const rec = this.object(id)
    if (!rec) return 'It is already gone.'
    this.objects = this.objects.flatMap((x) => {
      if (x.id === id) return []
      if (rec.type !== 'image' || x.type !== 'text' || x.captionOf !== id) return [x]
      if (!x.locked) return []
      const kept: TextRecord = { ...x }
      delete kept.captionOf
      delete kept.captionSide
      delete kept.captionPosition
      return [kept]
    })
    return null
  }

  /**
   * A caption's words (A5): the picture's caption as it is here gets them; a picture with none gets a new
   * caption with the id `newId`.
   */
  caption(imageId: string, words: string, newId: string | undefined): string | null {
    const image = this.object(imageId)
    if (!image || image.type !== 'image') return 'The picture is gone.'
    const existing = this.captionOf(imageId)
    if (existing) {
      this.put(withWords(existing, words, this.frames))
      this.layCaption(imageId)
      this.syncCaption(imageId)
      return null
    }
    if (newId === undefined || this.taken(newId)) return 'The caption could not be made.'
    this.objects.splice(this.objects.indexOf(image) + 1, 0, newCaption(newId, image, this.boxOf(image), words, this.frames))
    this.layCaption(imageId)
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
      objects: this.objects.map((o) => this.stored(o)),
      ...(this.wires.length > 0 && { wires: this.wires.slice() }),
      ...(board.appearance && { appearance: board.appearance }),
    }
  }
}
