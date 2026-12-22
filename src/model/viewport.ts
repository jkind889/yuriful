import { MAX_ZOOM, MIN_ZOOM, clamp } from './doc.ts'
import type { Viewport } from './types.ts'

export interface Point {
  x: number
  y: number
}
export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}
export interface Size {
  width: number
  height: number
}

export const clampZoom = (z: number) => clamp(z, MIN_ZOOM, MAX_ZOOM)

/** Zoom to `zoom` keeping the scene point under `screen` fixed. The phone view goes further out than the editor (`min`). */
export function zoomAround(vp: Viewport, screen: Point, zoom: number, min = MIN_ZOOM): Viewport {
  const next = clamp(zoom, min, MAX_ZOOM)
  const sceneX = (screen.x - vp.panX) / vp.zoom
  const sceneY = (screen.y - vp.panY) / vp.zoom
  return { zoom: next, panX: screen.x - sceneX * next, panY: screen.y - sceneY * next }
}

/** Viewport that fits `bounds` inside `size` with padding; never zooms in past 100%, nor out past `min`. */
export function fitViewport(bounds: Rect | null, size: Size, padding = 80, min = MIN_ZOOM): Viewport {
  if (!bounds || size.width <= 0 || size.height <= 0) return { zoom: 1, panX: 0, panY: 0 }
  const w = Math.max(1, bounds.right - bounds.left)
  const h = Math.max(1, bounds.bottom - bounds.top)
  const availW = Math.max(1, size.width - padding * 2)
  const availH = Math.max(1, size.height - padding * 2)
  const zoom = clamp(Math.min(1, availW / w, availH / h), min, MAX_ZOOM)
  const cx = (bounds.left + bounds.right) / 2
  const cy = (bounds.top + bounds.bottom) / 2
  return { zoom, panX: size.width / 2 - cx * zoom, panY: size.height / 2 - cy * zoom }
}

/** The part of the canvas a person can see: between the panels floating over its sides, the whole height. In screen pixels from the canvas's left edge. */
export interface ClearPart {
  left: number
  right: number
  height: number
}

/**
 * Agent canvas Slice 4, step 4e ("Settled while the tests of 4e were written", point 5): the view that
 * brings `box` (scene units) whole into `clear`, its centre at the centre of the clear part across and
 * of the canvas down. The zoom stays when the box at that zoom is no larger than the clear part;
 * otherwise it is the largest at which the box fits the clear part with `padding` free on each side,
 * never above the zoom it had. Always a move to the middle, also for a box already in view.
 */
export function revealViewport(box: Rect, view: Viewport, clear: ClearPart, padding = 80): Viewport {
  const w = Math.max(1, box.right - box.left)
  const h = Math.max(1, box.bottom - box.top)
  const clearW = Math.max(1, clear.right - clear.left)
  const clearH = Math.max(1, clear.height)
  const fits = w * view.zoom <= clearW && h * view.zoom <= clearH
  const zoom = fits ? view.zoom : clampZoom(Math.min(view.zoom, Math.max(1, clearW - padding * 2) / w, Math.max(1, clearH - padding * 2) / h))
  const cx = (box.left + box.right) / 2
  const cy = (box.top + box.bottom) / 2
  return { zoom, panX: (clear.left + clear.right) / 2 - cx * zoom, panY: clearH / 2 - cy * zoom }
}

export function screenToScene(vp: Viewport, screen: Point): Point {
  return { x: (screen.x - vp.panX) / vp.zoom, y: (screen.y - vp.panY) / vp.zoom }
}

/** Scale an image so its longest side fits `max` (never upscales). */
export function fitImageScale(width: number, height: number, max = 480): number {
  const longest = Math.max(width, height)
  return longest > max ? max / longest : 1
}
