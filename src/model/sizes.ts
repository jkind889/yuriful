/**
 * The board says how big its cards are (agent canvas, Slice 4: docs/agent-canvas-slice-4-plan.md,
 * rules Z1 to Z11). Pure: no browser and no Node.
 *
 * A text that grows with its words carries `drawnHeight`, the height it was last drawn at (the
 * sheet's, on paper), and an image carries `sourceWidth` and `sourceHeight`, its original's size
 * in pixels. The tab measures them when it saves (`withSizes`); whatever reads a board without a
 * browser finds every card's edges from them (`boxOf`), with coarse stand-ins for a card that has
 * none yet (Z11).
 */
import { captionImageBounds } from './captions.ts'
import { sourceToScene } from './crop.ts'
import { roundPositive, textScaleOf, valuesEqual } from './doc.ts'
import { LINE_PITCH } from './lineHeight.ts'
import { heldFixedHeight, paperPad } from './paper.ts'
import type { BoardDoc, FrameRecord, ObjectRecord, TextRecord } from './types.ts'
import type { Rect, Size } from './viewport.ts'

/** What the tab can measure at the moment of a save. Null: it cannot (rule Z7). */
export interface SizeMeasure {
  /** A text's height as the editor draws it now, in board units: the sheet's on paper, before rotation. */
  textHeight(id: string): number | null
  /** An image's original size in pixels. */
  imageSize(assetId: string): { width: number; height: number } | null
}

/** Z11: the original an image without both of its sizes is taken to have. */
export const STAND_IN_IMAGE: Readonly<Size> = { width: 400, height: 300 }

const SIZE_KEYS = ['drawnHeight', 'sourceWidth', 'sourceHeight'] as const

const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

/** A record without its sizes, for comparing what a person changed. */
function withoutSizes(rec: ObjectRecord): Record<string, unknown> {
  const out: Record<string, unknown> = { ...rec }
  for (const k of SIZE_KEYS) delete out[k]
  return out
}

/** A record without what a save writes on its own (its sizes and its label code, `itemCodes.ts`), for comparing what a person changed. */
function withoutSaveMarks(rec: ObjectRecord | FrameRecord): Record<string, unknown> {
  const out: Record<string, unknown> = 'type' in rec ? withoutSizes(rec) : { ...rec }
  delete out.code
  return out
}

/** True when `b` is `a` in everything but its sizes and its code. */
const sameBesidesSizes = (a: ObjectRecord, b: ObjectRecord): boolean => a.type === b.type && valuesEqual(withoutSaveMarks(a), withoutSaveMarks(b))

/** A text's stored height, when it has a valid one and grows with its words. */
const drawnHeightOf = (rec: ObjectRecord | undefined): number | undefined =>
  rec?.type === 'text' && rec.height === undefined && isSize(rec.drawnHeight) ? rec.drawnHeight : undefined

/** An image's or a video's stored original size, when it has both sides valid. */
const sourceSizeOf = (rec: ObjectRecord | undefined): Size | undefined =>
  (rec?.type === 'image' || rec?.type === 'video') && isSize(rec.sourceWidth) && isSize(rec.sourceHeight) ? { width: rec.sourceWidth, height: rec.sourceHeight } : undefined

/** What `measure` answers, or null when it throws or answers something that is not a size (Z7). */
function measuredHeight(measure: SizeMeasure, id: string): number | null {
  try {
    const h = measure.textHeight(id)
    return isSize(h) ? roundPositive(h) : null
  } catch {
    return null
  }
}

function measuredSize(measure: SizeMeasure, assetId: string): Size | null {
  try {
    const s = measure.imageSize(assetId)
    return s && isSize(s.width) && isSize(s.height) ? { width: roundPositive(s.width), height: roundPositive(s.height) } : null
  } catch {
    return null
  }
}

/**
 * True when nothing on the board changed but sizes, label codes and the view: the save carries no
 * change of yours (Z4; rule L3 of the Slice 6 plan reuses it for codes).
 */
export function sameBoard(saved: BoardDoc, next: BoardDoc): boolean {
  return (
    saved.title === next.title &&
    valuesEqual(saved.appearance, next.appearance) &&
    saved.frames.length === next.frames.length &&
    saved.frames.every((f, i) => valuesEqual(withoutSaveMarks(f), withoutSaveMarks(next.frames[i]!))) &&
    valuesEqual(saved.wires ?? [], next.wires ?? []) &&
    saved.objects.length === next.objects.length &&
    saved.objects.every((o, i) => sameBesidesSizes(o, next.objects[i]!))
  )
}

/** `rec` with exactly these sizes (and no others), or `rec` itself when it already has them. */
function settle(rec: ObjectRecord, sizes: { drawnHeight?: number; sourceWidth?: number; sourceHeight?: number }): ObjectRecord {
  const has = rec as Partial<Record<(typeof SIZE_KEYS)[number], unknown>>
  if (SIZE_KEYS.every((k) => Object.is(has[k], sizes[k]) && (k in rec) === (sizes[k] !== undefined))) return rec
  const out = withoutSizes(rec) as unknown as ObjectRecord
  if (out.type === 'text' && sizes.drawnHeight !== undefined) out.drawnHeight = sizes.drawnHeight
  if (out.type !== 'text' && sizes.sourceWidth !== undefined && sizes.sourceHeight !== undefined) {
    out.sourceWidth = sizes.sourceWidth
    out.sourceHeight = sizes.sourceHeight
  }
  return out
}

/**
 * The board a save stores: `next` (the board about to be saved, as the editor holds it, without
 * sizes of its own) with the sizes rules Z1 to Z7 give it, against `saved` (the board as last saved,
 * null when nothing is). `next` itself, the same object, when nothing is to be added. Never throws and
 * never refuses: a size that cannot be measured is left as it was, or out.
 *
 *  - A save that carries no change of yours (only the view differs from `saved`) adds no size; the
 *    cards keep the ones they had (Z4).
 *  - Otherwise a text that grows with its words and an image are measured when the save adds or
 *    changes them, or when they have no size yet (Z3, Z6); one the save did not change keeps the size
 *    it has (Z5). One that cannot be measured keeps what it had, or none (Z7), except that an image
 *    whose picture is another one keeps nothing of the old picture's.
 *  - A text with a fixed height carries no `drawnHeight` (Z1); a frame carries nothing.
 */
export function withSizes(saved: BoardDoc | null, next: BoardDoc, measure: SizeMeasure): BoardDoc {
  const savedById = new Map<string, ObjectRecord>((saved?.objects ?? []).map((o) => [o.id, o]))
  const quiet = saved !== null && sameBoard(saved, next)
  let objects: ObjectRecord[] | null = null
  next.objects.forEach((rec, i) => {
    const prev = savedById.get(rec.id)
    const same = prev !== undefined && sameBesidesSizes(prev, rec)
    let out: ObjectRecord
    if (rec.type === 'text') {
      if (rec.height !== undefined) {
        out = settle(rec, {})
      } else {
        const had = drawnHeightOf(prev)
        const drawnHeight = quiet || (same && had !== undefined) ? had : (measuredHeight(measure, rec.id) ?? had)
        out = settle(rec, { drawnHeight })
      }
    } else {
      // A size belongs to the picture it was measured from.
      const had = prev !== undefined && prev.type !== 'text' && prev.type === rec.type && prev.assetId === rec.assetId ? sourceSizeOf(prev) : undefined
      const size = quiet || (same && had !== undefined) ? had : (measuredSize(measure, rec.assetId) ?? had)
      out = settle(rec, { sourceWidth: size?.width, sourceHeight: size?.height })
    }
    if (out !== rec) (objects ??= next.objects.slice())[i] = out
  })
  return objects ? { ...next, objects } : next
}

/** The upright box of a `width` by `height` rectangle placed at `(left, top)` and turned `angle` degrees clockwise about that corner. */
function uprightBox(rec: { left: number; top: number; angle: number }, width: number, height: number): Rect {
  const at = { left: rec.left, top: rec.top, angle: rec.angle, scaleX: 1, scaleY: 1 }
  const corners = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: 0, y: height }, { x: width, y: height }].map((p) => sourceToScene(p, at))
  const xs = corners.map((p) => p.x)
  const ys = corners.map((p) => p.y)
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
}

/** Z11: a text without a stored height is one line of its own size tall (the sheet's padding on paper), and never less than its `minHeight`. */
export function oneLineHeight(rec: Pick<TextRecord, 'fontSize' | 'surface' | 'minHeight'>): number {
  return Math.max(rec.fontSize * LINE_PITCH + 2 * paperPad(rec).y, rec.minHeight ?? 0)
}

/** A text's height from what is stored: its fixed height as drawn, its drawn height, or the stand-in of Z11. */
function textHeightOf(rec: TextRecord): number {
  if (rec.height !== undefined) return heldFixedHeight(rec.height, rec.fontSize, rec.surface)
  return drawnHeightOf(rec) ?? oneLineHeight(rec)
}

/**
 * The upright box of a frame, a text or an image, from what is stored (Z1, Z2), with the stand-ins of
 * Z11 for a card without sizes. `doc` is the board the record is on.
 */
export function boxOf(record: FrameRecord | ObjectRecord, doc: BoardDoc): Rect {
  void doc // the box needs nothing else from the board today; it is the board's record either way
  if (!('type' in record)) return { left: record.left, top: record.top, right: record.left + record.width, bottom: record.top + record.height }
  if (record.type === 'text') {
    // Rule R5: a tile of a Rows frame is drawn `scale` times its own size; anything but a positive number is 1.
    const s = textScaleOf(record)
    return uprightBox(record, record.width * s, textHeightOf(record) * s)
  }
  return captionImageBounds(record, sourceSizeOf(record) ?? STAND_IN_IMAGE)
}
