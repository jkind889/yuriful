import { describe, expect, it } from 'vitest'
import {
  clampView,
  DOUBLE_TAP_ZOOM,
  doubleTapView,
  FITTED_VIEW,
  fittedSize,
  isFitted,
  MAX_ZOOM,
  MIN_ZOOM,
  panView,
  pinchView,
  type PictureView,
  type Point,
  type Size,
} from './pictureView.ts'

/** Projects a picture-local point (relative to picture centre, in fitted px) into stage coords. */
const toStage = (local: Point, view: PictureView, stage: Size): Point => ({
  x: stage.width / 2 + view.x + local.x * view.scale,
  y: stage.height / 2 + view.y + local.y * view.scale,
})

/** Inverse: stage coords to picture-local point. */
const toLocal = (p: Point, view: PictureView, stage: Size): Point => ({
  x: (p.x - stage.width / 2 - view.x) / view.scale,
  y: (p.y - stage.height / 2 - view.y) / view.scale,
})

describe('pictureView', () => {
  const stage: Size = { width: 390, height: 600 }

  it('fits wide, tall and zero-sized pictures into the stage preserving aspect ratio', () => {
    const wide = fittedSize({ width: 1600, height: 400 }, stage)
    expect(wide.width).toBeCloseTo(390, 5)
    expect(wide.height).toBeCloseTo(97.5, 5)

    const tall = fittedSize({ width: 300, height: 1800 }, stage)
    expect(tall.width).toBeCloseTo(100, 5)
    expect(tall.height).toBeCloseTo(600, 5)

    expect(fittedSize({ width: 0, height: 100 }, stage)).toEqual({ width: 0, height: 0 })
    expect(fittedSize({ width: 100, height: 100 }, { width: 0, height: 600 })).toEqual({ width: 0, height: 0 })
  })

  it('clamps scale to [1, 8] and keeps the picture from being pushed off screen', () => {
    const fitted = fittedSize({ width: 800, height: 600 }, stage) // 390 x 292.5

    // Below min zoom resets to fitted (centred)
    expect(clampView({ scale: 0.5, x: 50, y: -40 }, stage, fitted)).toEqual({ scale: MIN_ZOOM, x: 0, y: 0 })

    // Above max zoom caps at 8
    const maxed = clampView({ scale: 12, x: 0, y: 0 }, stage, fitted)
    expect(maxed.scale).toBe(MAX_ZOOM)

    // At 2x: width is 780 (> 390, maxX = 195), height is 585 (<= 600, maxY = 0)
    const clamped = clampView({ scale: 2, x: 999, y: -999 }, stage, fitted)
    expect(clamped.x).toBeCloseTo(195, 5)
    expect(clamped.y).toBe(0)

    // At 4x: width is 1560 (maxX = 585), height is 1170 (maxY = 285)
    const big = clampView({ scale: 4, x: -9999, y: 9999 }, stage, fitted)
    expect(big.x).toBeCloseTo(-585, 5)
    expect(big.y).toBeCloseTo(285, 5)
  })

  it('keeps the point under the fingers fixed during a pinch and follows midpoint movement', () => {
    const fitted: Size = { width: 390, height: 600 }
    const start: PictureView = { scale: 2, x: 20, y: -30 }
    const fromMid: Point = { x: 250, y: 240 }
    const toMid: Point = { x: 265, y: 210 }

    const anchor = toLocal(fromMid, start, stage)
    const next = pinchView(start, stage, fitted, fromMid, toMid, 1.5)

    expect(next.scale).toBeCloseTo(3, 5)
    const landed = toStage(anchor, next, stage)
    expect(landed.x).toBeCloseTo(toMid.x, 5)
    expect(landed.y).toBeCloseTo(toMid.y, 5)
  })

  it('pans a zoomed picture and clamps at the edges', () => {
    const fitted: Size = { width: 390, height: 600 }
    const zoomed: PictureView = { scale: 2, x: 0, y: 0 } // maxX = 195, maxY = 300

    const moved = panView(zoomed, stage, fitted, 50, -80)
    expect(moved).toEqual({ scale: 2, x: 50, y: -80 })

    const edge = panView(zoomed, stage, fitted, 500, -900)
    expect(edge).toEqual({ scale: 2, x: 195, y: -300 })

    // Fitted picture does not pan away from centre
    expect(panView(FITTED_VIEW, stage, fitted, 120, -80)).toEqual(FITTED_VIEW)
  })

  it('double tap zooms in to the tapped point and resets back to fitted on a second double tap', () => {
    const fitted: Size = { width: 390, height: 600 }
    const tap: Point = { x: 260, y: 220 }
    const localBefore = toLocal(tap, FITTED_VIEW, stage)

    const zoomedIn = doubleTapView(FITTED_VIEW, stage, fitted, tap)
    expect(zoomedIn.scale).toBe(DOUBLE_TAP_ZOOM)
    expect(isFitted(zoomedIn)).toBe(false)

    // The tapped point stays under the finger (when within clamp bounds)
    const landed = toStage(localBefore, zoomedIn, stage)
    expect(landed.x).toBeCloseTo(tap.x, 5)
    expect(landed.y).toBeCloseTo(tap.y, 5)

    // Tapping again while zoomed resets to fitted
    const zoomedOut = doubleTapView(zoomedIn, stage, fitted, tap)
    expect(zoomedOut).toEqual(FITTED_VIEW)
    expect(isFitted(zoomedOut)).toBe(true)
  })

  it('respects MAX_ZOOM when pinching far past 8x without losing the picture', () => {
    const fitted: Size = { width: 390, height: 600 }
    const next = pinchView({ scale: 6, x: 0, y: 0 }, stage, fitted, { x: 100, y: 100 }, { x: 100, y: 100 }, 3)
    expect(next.scale).toBe(MAX_ZOOM)
    const maxX = (fitted.width * MAX_ZOOM - stage.width) / 2
    const maxY = (fitted.height * MAX_ZOOM - stage.height) / 2
    expect(Math.abs(next.x)).toBeLessThanOrEqual(maxX + 1e-6)
    expect(Math.abs(next.y)).toBeLessThanOrEqual(maxY + 1e-6)
  })
})
