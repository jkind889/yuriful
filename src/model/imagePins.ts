import { sceneToSource, sourceToScene, uncroppedPlacement } from './crop.ts'
import type { CropRect, ImagePin, ImageRecord } from './types.ts'
import type { Point, Size } from './viewport.ts'

/**
 * Pins (agent canvas spec rules 71, 72 and R1): a note attached to a region of an image, stored in
 * the image's own source pixels, the way a crop is. Pure: no Fabric, no DOM.
 *
 *  P1. A pin is `{ id, region, words }` in the image's `pins`. Its id is unique among that image's
 *      pins (a duplicated image keeps its pins' ids: a pin is always named with its image).
 *  P2. Its region is a rectangle of the original picture: finite, `x >= 0`, `y >= 0`, width and
 *      height above zero, rounded to 0.01 source pixels. Moving, resizing, turning or cropping the
 *      image never changes it.
 *  P3. Its words are plain text, trimmed, line breaks kept as `\n`, at least one character and at
 *      most `MAX_PIN_WORDS` UTF-16 code units. A command refuses anything else; a stored pin is read
 *      leniently (words over the limit are cut, a pin with no words or a bad region is dropped).
 *  P4. A pin's anchor is the centre of the part of its region the crop shows; when the crop shows
 *      none of it, the point of the crop's edge nearest the region's centre, "level with its region"
 *      (R1), marked `outside`.
 *  P5. When the picture is replaced, each region is scaled with the picture: the same fraction of the
 *      new original as it was of the old one.
 */

export const MAX_PIN_WORDS = 2000

/** Rounded to the stored step, 0.01 source pixels (as `round` in doc.ts, which reads pins through this file). */
const round = (n: number): number => {
  const r = Math.round(n * 100) / 100
  return Object.is(r, -0) ? 0 : r
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A region as rule P2 allows it (unrounded values are allowed here; the editor rounds what it writes). */
export function isPinRegion(v: unknown): v is CropRect {
  if (!isRecord(v)) return false
  const { x, y, width, height } = v
  return isNum(x) && isNum(y) && isNum(width) && isNum(height) && x >= 0 && y >= 0 && width > 0 && height > 0
}

/** Line breaks as `\n` and the ends trimmed (P3). */
export const normalizePinWords = (raw: string): string => raw.replace(/\r\n?/g, '\n').trim()

/** The words a command may write (P3): normalized, or null when empty, over the limit or not a string. */
export function pinWordsOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const words = normalizePinWords(raw)
  return words.length > 0 && words.length <= MAX_PIN_WORDS ? words : null
}

/** Cuts at `MAX_PIN_WORDS` code units without splitting a surrogate pair. */
function capWords(words: string): string {
  if (words.length <= MAX_PIN_WORDS) return words
  let end = MAX_PIN_WORDS
  const last = words.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end--
  return words.slice(0, end).trimEnd()
}

/**
 * An image's stored `pins`, read leniently (P1 to P3): a malformed pin, or a second pin with an id
 * already seen, is dropped, not fatal. Fresh objects. Undefined when none is left.
 */
export function pinsOf(raw: unknown): ImagePin[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: ImagePin[] = []
  const seen = new Set<string>()
  for (const p of raw) {
    if (!isRecord(p) || typeof p.id !== 'string' || p.id === '' || seen.has(p.id) || !isPinRegion(p.region) || typeof p.words !== 'string') continue
    const words = capWords(normalizePinWords(p.words))
    if (words === '') continue
    seen.add(p.id)
    const { x, y, width, height } = p.region
    out.push({ id: p.id, region: { x, y, width, height }, words })
  }
  return out.length > 0 ? out : undefined
}

/** Fresh copies of pins (never shared with another record). */
export const copyPins = (pins: readonly ImagePin[]): ImagePin[] => pins.map((p) => ({ id: p.id, region: { ...p.region }, words: p.words }))

/**
 * A region clipped to an original of `size`, rounded to 0.01 source pixels and never past its edges,
 * or null when nothing of it is inside (P2).
 */
export function clipRegion(region: CropRect, size: Size): CropRect | null {
  return clipTo(region, { x: 0, y: 0, width: size.width, height: size.height })
}

export function clipTo(r: CropRect, bounds: CropRect): CropRect | null {
  const axis = (start: number, side: number, lo: number, len: number) => {
    const hi = lo + len
    const a = Math.max(Math.min(start, start + side), lo)
    const b = Math.min(Math.max(start, start + side), hi)
    if (!(b - a > 0)) return null
    // Rounded to the stored step and kept inside `bounds` (whose own edges are stored values).
    const at = Math.min(Math.max(round(a), lo), hi)
    const end = Math.min(Math.max(round(b), lo), hi)
    return end - at > 0 ? { at, side: round(end - at) } : null
  }
  const x = axis(r.x, r.width, bounds.x, bounds.width)
  const y = axis(r.y, r.height, bounds.y, bounds.height)
  if (!x || !y || !(x.side > 0) || !(y.side > 0)) return null
  return { x: x.at, y: y.at, width: x.side, height: y.side }
}

/** The part of the original the image shows: its crop, else the whole original when its size is known. */
function visibleRect(image: ImageRecord): CropRect | null {
  if (image.crop) return image.crop
  if (isNum(image.sourceWidth) && isNum(image.sourceHeight) && image.sourceWidth > 0 && image.sourceHeight > 0) {
    return { x: 0, y: 0, width: image.sourceWidth, height: image.sourceHeight }
  }
  return null
}

/** Scene position of a source-pixel point of `image` (its `left`/`top` are the shown, cropped box's). */
function toScene(image: ImageRecord, p: Point): Point {
  const full = uncroppedPlacement(image, image.crop ?? { x: 0, y: 0 })
  return sourceToScene(p, full)
}

/**
 * Where a pin with `region` sits in scene coordinates (P4, R1), with the crop offset, the turn and
 * a different scale on each axis taken into account. `outside`: the crop shows none of the region.
 * An image with neither a crop nor a known source size is taken to show the whole region.
 */
export function pinAnchor(image: ImageRecord, region: CropRect): { x: number; y: number; outside: boolean } {
  const visible = visibleRect(image)
  const centre = { x: region.x + region.width / 2, y: region.y + region.height / 2 }
  if (!visible) return { ...toScene(image, centre), outside: false }
  const left = Math.max(region.x, visible.x)
  const right = Math.min(region.x + region.width, visible.x + visible.width)
  const top = Math.max(region.y, visible.y)
  const bottom = Math.min(region.y + region.height, visible.y + visible.height)
  if (right > left && bottom > top) return { ...toScene(image, { x: (left + right) / 2, y: (top + bottom) / 2 }), outside: false }
  // R1: on the nearest edge of the crop, level with the region (its centre clamped into the crop).
  const clamped = {
    x: Math.min(Math.max(centre.x, visible.x), visible.x + visible.width),
    y: Math.min(Math.max(centre.y, visible.y), visible.y + visible.height),
  }
  return { ...toScene(image, clamped), outside: true }
}

/** Whether the crop shows none of `region` (R1). Never true for an image without a crop. */
export function pinOutsideCrop(image: Pick<ImageRecord, 'crop'>, region: CropRect): boolean {
  const c = image.crop
  if (!c) return false
  const w = Math.min(region.x + region.width, c.x + c.width) - Math.max(region.x, c.x)
  const h = Math.min(region.y + region.height, c.y + c.height) - Math.max(region.y, c.y)
  return !(w > 0 && h > 0)
}

/**
 * The region of the original a drag from scene point `a` to scene point `b` covers, clipped to the
 * part of the picture the image shows (its crop, or the whole original: callers give the record its
 * `sourceWidth` and `sourceHeight` when it has no crop), rounded as stored. Null when nothing of it is
 * shown or the size is unknown.
 */
export function regionFromDrag(image: ImageRecord, a: Point, b: Point): CropRect | null {
  const visible = visibleRect(image)
  if (!visible) return null
  const full = uncroppedPlacement(image, image.crop ?? { x: 0, y: 0 })
  const pa = sceneToSource(a, full)
  const pb = sceneToSource(b, full)
  if (![pa.x, pa.y, pb.x, pb.y].every(isNum)) return null
  const x = Math.min(pa.x, pb.x)
  const y = Math.min(pa.y, pb.y)
  return clipTo({ x, y, width: Math.max(pa.x, pb.x) - x, height: Math.max(pa.y, pb.y) - y }, visible)
}

/**
 * Pins moved to a replacement picture (P5): each region the same fraction of the new original as of
 * the old one, rounded as stored and kept inside it. A region that no longer has any area is dropped
 * with its pin only when the new size makes it vanish, which a real picture never does.
 */
export function remapPins(pins: readonly ImagePin[], from: Size, to: Size): ImagePin[] {
  if (!(from.width > 0 && from.height > 0 && to.width > 0 && to.height > 0)) return copyPins(pins)
  const sx = to.width / from.width
  const sy = to.height / from.height
  const out: ImagePin[] = []
  for (const p of pins) {
    const scaled = { x: p.region.x * sx, y: p.region.y * sy, width: p.region.width * sx, height: p.region.height * sy }
    const region = clipRegion(scaled, to) ?? keepTiny(scaled, to)
    if (region) out.push({ id: p.id, region, words: p.words })
  }
  return out
}

/** A region too small to survive rounding keeps a positive side of its own (like `roundPositive`). */
function keepTiny(r: CropRect, size: Size): CropRect | null {
  const width = Math.min(Math.max(r.width, 0.01), size.width)
  const height = Math.min(Math.max(r.height, 0.01), size.height)
  const x = Math.min(Math.max(round(r.x), 0), Math.max(0, size.width - width))
  const y = Math.min(Math.max(round(r.y), 0), Math.max(0, size.height - height))
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

/** A pin id not used by `pins`. */
export function freshPinId(pins: readonly ImagePin[], make: () => string): string {
  const used = new Set(pins.map((p) => p.id))
  let id = make()
  while (used.has(id)) id = make()
  return id
}
