import type { Viewport } from '../model/types.ts'
import { fitViewport, screenToScene, zoomAround } from '../model/viewport.ts'
import type { Point, Rect, Size } from '../model/viewport.ts'
import type { PhoneInsets } from './contract.ts'

/** The whole board is shown however large it is, below the editor's 5% too (V3). */
const NO_LEAST_ZOOM = 1e-6
/** How much of the board, in CSS pixels, always stays on the screen (V3). */
export const KEPT_ON_SCREEN = 64
export const MOVE_MS = 200

/** The view that fits `bounds` into the part of the screen the bars leave clear, never above 100% (V1, V4). */
export function fitInto(bounds: Rect | null, size: Size, insets: PhoneInsets): Viewport {
  const clear = { width: size.width - insets.left - insets.right, height: size.height - insets.top - insets.bottom }
  const view = fitViewport(bounds, clear, 0, NO_LEAST_ZOOM)
  return { zoom: view.zoom, panX: view.panX + insets.left, panY: view.panY + insets.top }
}

/** Two fingers moved: the board zooms around the point that was between them and follows it (V2), no further out than `least` (V3). */
export function pinched(view: Viewport, from: Point, to: Point, factor: number, least: number): Viewport {
  const zoomed = zoomAround(view, from, view.zoom * factor, Math.min(least, view.zoom))
  return { ...zoomed, panX: zoomed.panX + to.x - from.x, panY: zoomed.panY + to.y - from.y }
}

/** The view, moved just enough that the board can't be pushed off the clear part of the screen (V3). */
export function keptOnScreen(view: Viewport, bounds: Rect | null, size: Size, insets: PhoneInsets): Viewport {
  if (!bounds) return view
  const along = (pan: number, from: number, to: number, start: number, end: number) => {
    const least = Math.min(KEPT_ON_SCREEN, (to - from) * view.zoom, Math.max(1, end - start))
    if (to * view.zoom + pan < start + least) return start + least - to * view.zoom
    if (from * view.zoom + pan > end - least) return end - least - from * view.zoom
    return pan
  }
  return {
    zoom: view.zoom,
    panX: along(view.panX, bounds.left, bounds.right, insets.left, size.width - insets.right),
    panY: along(view.panY, bounds.top, bounds.bottom, insets.top, size.height - insets.bottom),
  }
}

/** The same middle at the same zoom on a screen of another size (V10). */
export function recentred(view: Viewport, was: Size, now: Size): Viewport {
  return { zoom: view.zoom, panX: view.panX + (now.width - was.width) / 2, panY: view.panY + (now.height - was.height) / 2 }
}

/**
 * The view `part` of the way (0 to 1) from one to another: zoom by equal steps, while what will be in the
 * middle of the screen goes there in a straight line.
 */
export function between(from: Viewport, to: Viewport, part: number, size: Size): Viewport {
  if (part >= 1) return to
  const eased = 1 - (1 - part) ** 3
  const end = { x: size.width / 2, y: size.height / 2 }
  const point = screenToScene(to, end)
  const zoom = from.zoom * (to.zoom / from.zoom) ** eased
  const at = (pan: number, scene: number, there: number) => {
    const here = scene * from.zoom + pan
    return here + (there - here) * eased - scene * zoom
  }
  return { zoom, panX: at(from.panX, point.x, end.x), panY: at(from.panY, point.y, end.y) }
}

/**
 * What is fitted to show a change (D2): the change at the width of the frame it is in, so that a line of
 * text is seen in its place and not alone; the change itself when it is in no frame.
 */
export function around(change: Rect, frames: readonly Rect[]): Rect {
  const at = { x: (change.left + change.right) / 2, y: (change.top + change.bottom) / 2 }
  const frame = frames.find((f) => f.left <= at.x && at.x <= f.right && f.top <= at.y && at.y <= f.bottom)
  return frame ? { ...change, left: Math.min(change.left, frame.left), right: Math.max(change.right, frame.right) } : change
}
