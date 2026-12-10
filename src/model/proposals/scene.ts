import { captionPlacement } from '../captions.ts'
import { DEFAULT_VIEWPORT, round } from '../doc.ts'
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
 * A17, A18, A20, A24, F4 to F6). Resolving every pending row and accepting some of them both go through
 * these operations, so "where each record is after the earlier rows" has one description: a later row
 * sees an earlier resize's caption, a moved frame's members once each, and a text's new height.
 *
 * Each operation does what the same action by hand does in the editor (A24): ownership after a move or a
 * resize is `ownerAfterManipulation` on the centre (rule O1), a frame resized alone lets go of the members
 * it no longer contains (O3, `membersToRelease`), and a caption always ends with its picture's owner
 * (`Editor.syncCaptions`). A row placed "in" a frame is owned by that frame (A18). Pure apart from this
 * object's own state; nothing given is changed.
 */

const centreOf = (r: Rect): Point => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })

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
  /** Heights measured here for texts this scene made or changed (new words, a new width, a new card). */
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

  /** A18: the frame named by "in", while it is on the board; else ownership as by hand (O1) for `box`. */
  private ownerFor(current: string | undefined, box: Rect, coTransformed: ReadonlySet<string>, placedIn: string | undefined): string | undefined {
    if (placedIn !== undefined && this.hasFrame(placedIn)) return placedIn
    return ownerAfterManipulation(current, centreOf(box), this.frames, coTransformed)
  }

  /** A caption ends with its picture's owner (`Editor.syncCaptions`). */
  private syncCaption(imageId: string): void {
    const image = this.object(imageId)
    const cap = this.captionOf(imageId)
    if (!image || !cap || cap.frameId === image.frameId) return
    this.put(this.withOwner(cap, image.frameId))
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
    const owned = this.withOwner(draft, this.ownerFor(undefined, this.boxOf(draft), new Set(), placedIn))
    this.objects.push(owned)
    return null
  }

  /** A new picture, with its caption under it (a new caption, as `Editor.editCaption` places one). */
  addImage(rec: ImageRecord, caption: TextRecord | undefined, captionHeight: number | undefined, placedIn: string | undefined): string | null {
    if (this.taken(rec.id) || (caption && this.taken(caption.id))) return 'It is already on the board.'
    const draft = this.withOwner(copyJson(rec), undefined)
    const image = this.withOwner(draft, this.ownerFor(undefined, this.boxOf(draft), new Set(), placedIn))
    this.objects.push(image)
    if (caption) {
      const placed = captionPlacement(this.boxOf(image), undefined, { fontSize: caption.fontSize, width: 0, height: 0 })
      const cap: TextRecord = this.withOwner({ ...copyJson(caption), ...placed, captionOf: image.id }, image.frameId)
      this.objects.push(cap)
      this.setHeight(cap, captionHeight)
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
   * captions, each once; a picture takes its caption. `direct` are the things moved in the same row (they are
   * placed themselves, never carried); `coTransformed` the frames among them, for ownership (O1).
   */
  moveOne(id: string, left: number, top: number, direct: ReadonlySet<string>, coTransformed: ReadonlySet<string>, placedIn: string | undefined): string | null {
    const rec = this.record(id)
    if (!rec) return 'Something it moves is gone.'
    const dx = left - rec.left
    const dy = top - rec.top
    const carried = new Set<string>()
    const carry = (o: ObjectRecord) => {
      if (carried.has(o.id) || direct.has(o.id)) return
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
          this.syncCaption(o.id)
        }
      }
      return null
    }
    const moved = { ...rec, left, top } as ObjectRecord
    this.put(this.withOwner(moved, this.ownerFor(rec.frameId, this.boxOf(moved), coTransformed, placedIn)))
    if (rec.type === 'image') {
      const cap = this.captionOf(id)
      if (cap) carry(cap)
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
      const owned = this.withOwner(next, this.ownerFor(rec.frameId, this.boxOf(next), new Set(), undefined))
      this.put(owned)
      const cap = this.captionOf(id)
      if (cap) {
        const capBox = this.boxOf(cap)
        const placed = captionPlacement(this.boxOf(owned), cap.captionSide, { width: cap.width, height: capBox.bottom - capBox.top, fontSize: cap.fontSize }, cap.captionPosition)
        this.put({ ...cap, ...placed })
      }
      this.syncCaption(id)
      return null
    }
    const next: TextRecord = { ...rec }
    for (const k of ['width', 'height', 'minHeight', 'fontSize'] as const) if (patch[k] !== undefined) next[k] = patch[k]!
    this.setHeight(next)
    this.put(this.withOwner(next, this.ownerFor(rec.frameId, this.boxOf(next), new Set(), undefined)))
    return null
  }

  /** New words for a text (A5, T11), measured again (F5). Typing never changes an owner. */
  setWords(id: string, words: string): string | null {
    const rec = this.object(id)
    if (!rec || rec.type !== 'text') return 'The text is gone.'
    const next = withWords(rec, words, this.frames)
    this.setHeight(next)
    this.put(next)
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
   * caption with the id `newId` (F6: whether a caption exists is decided by this board, not by other rows).
   */
  caption(imageId: string, words: string, newId: string | undefined): string | null {
    const image = this.object(imageId)
    if (!image || image.type !== 'image') return 'The picture is gone.'
    const existing = this.captionOf(imageId)
    if (existing) {
      const next = withWords(existing, words, this.frames)
      this.setHeight(next)
      this.put(next)
      this.syncCaption(imageId)
      return null
    }
    if (newId === undefined || this.taken(newId)) return 'The caption could not be made.'
    const cap = newCaption(newId, image, this.boxOf(image), words, this.frames)
    this.objects.splice(this.objects.indexOf(image) + 1, 0, cap)
    this.setHeight(cap)
    return null
  }

  /** Where frames and objects are now, for `reset` (heights are untouched by a move). */
  mark(): { frames: FrameRecord[]; objects: ObjectRecord[] } {
    return { frames: this.frames.slice(), objects: this.objects.slice() }
  }

  /** Frames and objects back where `mark` found them. */
  reset(m: { frames: FrameRecord[]; objects: ObjectRecord[] }): void {
    this.frames.splice(0, this.frames.length, ...m.frames)
    this.objects = m.objects.slice()
  }

  /** The board as it is here; title and appearance as on `board`. */
  state(board: BoardState): BoardState {
    return {
      title: board.title,
      frames: this.frames.slice(),
      objects: this.objects.slice(),
      ...(this.wires.length > 0 && { wires: this.wires.slice() }),
      ...(board.appearance && { appearance: board.appearance }),
    }
  }
}
