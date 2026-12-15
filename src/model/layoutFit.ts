import { round, roundPositive } from './doc.ts'
import { fitTilted } from './frameLayout.ts'
import type { TextRecord } from './types.ts'
import type { Size } from './viewport.ts'

/** Shared geometry for fitting a layout tile, both on the canvas and while resolving a proposal. */

/** A turned text fits its slot when the box around it is between this much narrower and this much wider (Y11, Y14). */
const TURNED_FIT_UNDER = 0.03
const TURNED_FIT_OVER = 0.005
/** How many times a turned text is resized and measured again, at most. */
export const TURNED_FIT_TRIES = 6

export const isTurned = (angle: number): boolean => Math.abs(angle % 360) > 1e-9

/** The width of the box around `size` turned by `angle` degrees. */
export function turnedWidth(size: Size, angle: number): number {
  const r = (angle * Math.PI) / 180
  return size.width * Math.abs(Math.cos(r)) + size.height * Math.abs(Math.sin(r))
}

/** The height of the box around `size` turned by `angle` degrees. */
export function turnedHeight(size: Size, angle: number): number {
  const r = (angle * Math.PI) / 180
  return size.width * Math.abs(Math.sin(r)) + size.height * Math.abs(Math.cos(r))
}

export const fitsTurned = (boxWidth: number, slot: number): boolean => boxWidth >= slot * (1 - TURNED_FIT_UNDER) && boxWidth <= slot * (1 + TURNED_FIT_OVER)

/** A text's letters, width and heights resized by `scale` from `rec`, rounded as stored. */
export function scaledText<T extends Pick<TextRecord, 'fontSize' | 'width' | 'height' | 'minHeight'>>(rec: T, scale: number): T {
  return {
    ...rec,
    fontSize: roundPositive(rec.fontSize * scale, 2),
    width: roundPositive(rec.width * scale),
    ...(rec.height !== undefined && { height: roundPositive(rec.height * scale) }),
    ...(rec.minHeight !== undefined && { minHeight: round(rec.minHeight * scale) }),
  }
}

/**
 * A picture (`shape` at scale 1, turned by `angle`) fitted so that the box around it is `width` wide;
 * given `side`, the cell's side in a grid, brought down until that box is no taller either (G5, E3).
 */
export function fitPicture(shape: Size, angle: number, width: number, side?: number): { scale: number; box: Size } {
  const turned = isTurned(angle)
  const at = (w: number) => (turned ? fitTilted(shape, angle, w) : { scale: w / shape.width, box: { width: w, height: (shape.height * w) / shape.width } })
  const byWidth = at(width)
  if (side === undefined || !(byWidth.box.height > side)) return byWidth
  return at((byWidth.box.width * side) / byWidth.box.height)
}

/** `x`, `y` turned by `deg` degrees about the origin. */
function rotate(x: number, y: number, deg: number): [number, number] {
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r)
  const s = Math.sin(r)
  return [x * c - y * s, x * s + y * c]
}

/**
 * The left and top at which a card `width` by `height` at scale 1, turned by `angle` about its top
 * left corner, has the box around it start at `boxLeft`, `boxTop` (the editor's `place`).
 */
export function cornerFor(boxLeft: number, boxTop: number, box: Size, size: Size, angle: number): { left: number; top: number } {
  if (!isTurned(angle)) return { left: round(boxLeft), top: round(boxTop) }
  const [ox, oy] = rotate(size.width / 2, size.height / 2, angle)
  return { left: round(boxLeft + box.width / 2 - ox), top: round(boxTop + box.height / 2 - oy) }
}

/**
 * Y14, E4. Keep the share of a side caption when the pair already fills the slot. In a grid, if
 * the picture hits the height limit first, give the remaining width to the caption.
 */
export function fitSideCaption(shape: Size, angle: number, picture: number, caption: number, room: number, cell?: number): number {
  const raw = picture + caption > 0 ? room / (picture + caption) : 1
  const share = Math.abs(raw - 1) < 1e-3 ? 1 : raw
  const width = Math.min(room, roundPositive(caption * share))
  if (cell !== undefined) {
    const { box } = fitPicture(shape, angle, Math.max(1, room - width))
    const limit = box.height > 0 ? (box.width * cell) / box.height : Infinity
    if (room - width > limit) return Math.max(1, roundPositive(room - limit))
  }
  return width
}
