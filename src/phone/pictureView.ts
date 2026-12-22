/**
 * Pure zoom and pan arithmetic for a picture in the phone CardView.
 *
 * Coordinates:
 * - `stage`: the viewport box holding the picture (CSS pixels, origin at top-left).
 * - `fitted`: the picture's size at scale 1 (fitted inside `stage`, centred).
 * - `view.scale`: magnification relative to `fitted` (`MIN_ZOOM` = 1 to `MAX_ZOOM` = 8).
 * - `view.x`, `view.y`: offset of the picture's centre from the stage's centre (CSS pixels).
 */

export interface Size {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export interface PictureView {
  scale: number
  x: number
  y: number
}

export const MIN_ZOOM = 1
export const MAX_ZOOM = 8
export const DOUBLE_TAP_ZOOM = 2.5
const FIT_EPSILON = 0.005

export const FITTED_VIEW: PictureView = Object.freeze({ scale: MIN_ZOOM, x: 0, y: 0 })

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** Largest size with `natural`'s aspect ratio that fits completely inside `stage`. */
export function fittedSize(natural: Size, stage: Size): Size {
  if (natural.width <= 0 || natural.height <= 0 || stage.width <= 0 || stage.height <= 0) {
    return { width: 0, height: 0 }
  }
  const ratio = Math.min(stage.width / natural.width, stage.height / natural.height)
  return { width: natural.width * ratio, height: natural.height * ratio }
}

/** True when the picture is at its normal (fitted) scale. */
export function isFitted(view: PictureView): boolean {
  return view.scale <= MIN_ZOOM + FIT_EPSILON
}

/** Clamps `scale` to `[MIN_ZOOM, MAX_ZOOM]` and clamps `(x, y)` so the picture can never be pushed off screen. */
export function clampView(view: PictureView, stage: Size, fitted: Size): PictureView {
  const scale = Number.isFinite(view.scale) ? clamp(view.scale, MIN_ZOOM, MAX_ZOOM) : MIN_ZOOM
  if (scale <= MIN_ZOOM + 1e-6) return FITTED_VIEW

  const maxX = stage.width > 0 && fitted.width > 0 ? Math.max(0, (fitted.width * scale - stage.width) / 2) : 0
  const maxY = stage.height > 0 && fitted.height > 0 ? Math.max(0, (fitted.height * scale - stage.height) / 2) : 0
  const x = Number.isFinite(view.x) ? clamp(view.x, -maxX, maxX) : 0
  const y = Number.isFinite(view.y) ? clamp(view.y, -maxY, maxY) : 0
  return { scale, x: x === 0 ? 0 : x, y: y === 0 ? 0 : y }
}

/** Moves a zoomed picture by `(dx, dy)` CSS pixels, clamped within the stage. */
export function panView(view: PictureView, stage: Size, fitted: Size, dx: number, dy: number): PictureView {
  if (isFitted(view)) return FITTED_VIEW
  return clampView({ scale: view.scale, x: view.x + dx, y: view.y + dy }, stage, fitted)
}

/**
 * Zooms by `scaleFactor` while keeping the picture point under `fromMid` aligned with `toMid`,
 * both given in stage CSS pixels from the stage's top-left corner.
 */
export function pinchView(
  view: PictureView,
  stage: Size,
  fitted: Size,
  fromMid: Point,
  toMid: Point,
  scaleFactor: number,
): PictureView {
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return clampView(view, stage, fitted)
  const prevScale = clamp(view.scale, MIN_ZOOM, MAX_ZOOM)
  const nextScale = clamp(prevScale * scaleFactor, MIN_ZOOM, MAX_ZOOM)
  if (nextScale <= MIN_ZOOM + 1e-6) return FITTED_VIEW

  const cxFrom = fromMid.x - stage.width / 2
  const cyFrom = fromMid.y - stage.height / 2
  const cxTo = toMid.x - stage.width / 2
  const cyTo = toMid.y - stage.height / 2

  const localX = (cxFrom - view.x) / prevScale
  const localY = (cyFrom - view.y) / prevScale

  return clampView(
    {
      scale: nextScale,
      x: cxTo - localX * nextScale,
      y: cyTo - localY * nextScale,
    },
    stage,
    fitted,
  )
}

/** Double tap: zooms in to `point` when fitted, or returns to fitted when already zoomed. */
export function doubleTapView(view: PictureView, stage: Size, fitted: Size, point: Point): PictureView {
  if (!isFitted(view)) return FITTED_VIEW
  return pinchView(FITTED_VIEW, stage, fitted, point, point, DOUBLE_TAP_ZOOM)
}
