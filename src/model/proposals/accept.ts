import { captionPlacement } from '../captions.ts'
import { DEFAULT_VIEWPORT, round } from '../doc.ts'
import { containsPoint, membersToRelease } from '../frames.ts'
import type { BoardState } from '../ops.ts'
import { boxOf } from '../sizes.ts'
import { DOC_VERSION } from '../types.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord, ImageRecord, ObjectRecord, TextRecord } from '../types.ts'
import type { Rect } from '../viewport.ts'
import { copyJson, newCaption, withWords } from './shared.ts'
import type { ResolvedItem, ResolvedMove, ResolvedResize } from './types.ts'

/**
 * Accepted proposal items applied to a board (agent canvas Slice 7, rules A18, A20, A24, A26). Pure: a new
 * board is returned and nothing given is changed (A3). Whatever subset of resolved items it is given, the
 * board it returns reads back through `serializeDoc` and `parseDoc` unchanged (A20): a reference to a
 * frame that is not on the board is dropped, and an item that no longer fits the board is left out.
 */

const centreOf = (r: Rect) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })

class Scene {
  frames: FrameRecord[]
  objects: ObjectRecord[]
  wires: FrameWireRecord[]

  constructor(board: BoardState) {
    this.frames = board.frames.slice()
    this.objects = board.objects.slice()
    this.wires = (board.wires ?? []).slice()
  }

  taken(id: string): boolean {
    return this.frames.some((f) => f.id === id) || this.objects.some((o) => o.id === id) || this.wires.some((w) => w.id === id)
  }

  hasFrame(id: string | undefined): boolean {
    return id !== undefined && this.frames.some((f) => f.id === id)
  }

  /** `rec` with its owner kept only when that frame is on the board. */
  owned<T extends ObjectRecord>(rec: T): T {
    const out = copyJson(rec)
    if (out.frameId !== undefined && !this.hasFrame(out.frameId)) delete out.frameId
    return out
  }

  replace(rec: ObjectRecord): void {
    const i = this.objects.findIndex((o) => o.id === rec.id)
    if (i >= 0) this.objects[i] = rec
  }

  captionOf(imageId: string): TextRecord | undefined {
    return this.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === imageId)
  }

  doc(): BoardDoc {
    return { version: DOC_VERSION, title: '', frames: this.frames, objects: this.objects, viewport: { ...DEFAULT_VIEWPORT } }
  }
}

/** A24, A14: each moved thing at its place, an image's caption and a frame's members going with it, owners as resolved (A18). */
function applyMove(scene: Scene, r: ResolvedMove): void {
  const direct = new Set(r.moves.map((m) => m.id))
  const shifted = new Set<string>()
  const shiftBy = (id: string, dx: number, dy: number, frameId?: { to: string | undefined }) => {
    if (shifted.has(id) || direct.has(id)) return
    const o = scene.objects.find((x) => x.id === id)
    if (!o) return
    shifted.add(id)
    const next = { ...o, left: round(o.left + dx), top: round(o.top + dy) }
    if (frameId) {
      if (frameId.to === undefined) delete next.frameId
      else next.frameId = frameId.to
    }
    scene.replace(next)
  }
  for (const m of r.moves) {
    const fi = scene.frames.findIndex((f) => f.id === m.id)
    if (fi >= 0) {
      const f = scene.frames[fi]!
      const dx = m.left - f.left
      const dy = m.top - f.top
      scene.frames[fi] = { ...f, left: m.left, top: m.top }
      for (const o of scene.objects.slice()) {
        if (o.frameId !== m.id) continue
        shiftBy(o.id, dx, dy)
        if (o.type === 'image') {
          const cap = scene.captionOf(o.id)
          if (cap) shiftBy(cap.id, dx, dy)
        }
      }
      continue
    }
    const o = scene.objects.find((x) => x.id === m.id)
    if (!o) continue
    const dx = m.left - o.left
    const dy = m.top - o.top
    const owner = scene.hasFrame(m.frameId) ? m.frameId : undefined
    const next = { ...o, left: m.left, top: m.top }
    if (owner === undefined) delete next.frameId
    else next.frameId = owner
    scene.replace(next)
    if (o.type === 'image') {
      const cap = scene.captionOf(o.id)
      if (cap) shiftBy(cap.id, dx, dy, { to: owner })
    }
  }
}

/** A24: a resize as by hand: a frame alone moves nothing it holds; an image's caption keeps to its side. */
function applyResize(scene: Scene, r: ResolvedResize): void {
  const fi = scene.frames.findIndex((f) => f.id === r.id)
  if (fi >= 0) {
    const before = scene.frames[fi]!
    const after: FrameRecord = { ...before, ...(r.patch.width !== undefined && { width: r.patch.width }), ...(r.patch.height !== undefined && { height: r.patch.height }) }
    scene.frames[fi] = after
    // Rule O3, as a resize by hand: a member the frame held and no longer holds becomes loose. One it
    // did not hold before (ownership need not contain) is left as it is.
    const doc = scene.doc()
    const members = scene.objects
      .filter((o) => o.frameId === r.id && !(o.type === 'text' && o.captionOf !== undefined))
      .map((o) => ({ id: o.id, centre: centreOf(boxOf(o, doc)) }))
    const held = members.filter((m) => containsPoint(before, m.centre))
    for (const id of membersToRelease(after, held)) {
      const o = scene.objects.find((x) => x.id === id)!
      const next = { ...o }
      delete next.frameId
      scene.replace(next)
    }
    return
  }
  const o = scene.objects.find((x) => x.id === r.id)
  if (!o) return
  if (o.type === 'image') {
    const next: ImageRecord = { ...o, ...(r.patch.scaleX !== undefined && { scaleX: r.patch.scaleX }), ...(r.patch.scaleY !== undefined && { scaleY: r.patch.scaleY }) }
    scene.replace(next)
    const cap = scene.captionOf(o.id)
    if (cap) {
      const doc = scene.doc()
      const capBox = boxOf(cap, doc)
      const placed = captionPlacement(boxOf(next, doc), cap.captionSide, { width: cap.width, height: capBox.bottom - capBox.top, fontSize: cap.fontSize }, cap.captionPosition)
      scene.replace({ ...cap, ...placed })
    }
    return
  }
  const next: TextRecord = { ...o }
  for (const k of ['width', 'height', 'minHeight', 'fontSize'] as const) if (r.patch[k] !== undefined) next[k] = r.patch[k]!
  scene.replace(next)
}

/**
 * Applies resolved proposal items to `board` and returns the next board without mutating `board`
 * (rules A3, A5, A18, A20, A24, A26). Items are applied in the order given.
 */
export function acceptItems(board: BoardState, resolved: readonly ResolvedItem[]): BoardState {
  const scene = new Scene(board)
  for (const r of resolved) {
    switch (r.kind) {
      case 'add-text':
        if (!scene.taken(r.record.id)) scene.objects.push(scene.owned(r.record))
        break
      case 'add-image': {
        if (scene.taken(r.record.id)) break
        const image = scene.owned(r.record)
        scene.objects.push(image)
        if (r.caption && !scene.taken(r.caption.id)) {
          const caption = copyJson(r.caption)
          if (image.frameId === undefined) delete caption.frameId
          else caption.frameId = image.frameId
          caption.captionOf = image.id
          scene.objects.push(caption)
        }
        break
      }
      case 'add-frame':
        if (!scene.taken(r.record.id)) scene.frames.push(copyJson(r.record))
        break
      case 'add-wire': {
        const w = r.record
        const fits = !scene.taken(w.id) && w.fromFrameId !== w.toFrameId && scene.hasFrame(w.fromFrameId) && scene.hasFrame(w.toFrameId)
        // T10: a wire already joins two frames when one goes the same way, whatever its edges.
        if (fits && !scene.wires.some((x) => x.fromFrameId === w.fromFrameId && x.toFrameId === w.toFrameId)) scene.wires.push(copyJson(w))
        break
      }
      case 'move':
        applyMove(scene, r)
        break
      case 'resize':
        applyResize(scene, r)
        break
      case 'words': {
        const o = scene.objects.find((x) => x.id === r.id)
        if (o?.type === 'text') scene.replace(withWords(o, r.words))
        break
      }
      case 'delete': {
        const o = scene.objects.find((x) => x.id === r.id)
        if (!o) break
        // A24, as `Editor.removeSelection` does: a deleted image takes its caption with it, but a locked
        // caption stays where it is, detached (its words and look kept, no longer a caption).
        const captionOfIt = (x: (typeof scene.objects)[number]) => o.type === 'image' && x.type === 'text' && x.captionOf === r.id
        scene.objects = scene.objects.flatMap((x) => {
          if (x.id === r.id) return []
          if (!captionOfIt(x)) return [x]
          if (!x.locked || x.type !== 'text') return []
          const kept: TextRecord = { ...x }
          delete kept.captionOf
          delete kept.captionSide
          delete kept.captionPosition
          return [kept]
        })
        break
      }
      case 'caption': {
        const image = scene.objects.find((x): x is ImageRecord => x.id === r.imageId && x.type === 'image')
        if (!image) break
        const existing = scene.captionOf(image.id)
        if (existing) {
          scene.replace(withWords(existing, r.words))
          break
        }
        if (r.newCaptionId === undefined || scene.taken(r.newCaptionId)) break
        const caption = newCaption(r.newCaptionId, image, boxOf(image, scene.doc()), r.words)
        scene.objects.splice(scene.objects.indexOf(image) + 1, 0, caption)
        break
      }
    }
  }
  return {
    title: board.title,
    frames: scene.frames,
    objects: scene.objects,
    ...(scene.wires.length > 0 && { wires: scene.wires }),
    ...(board.appearance && { appearance: board.appearance }),
  }
}
