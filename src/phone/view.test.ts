/** Where the phone view puts the board on the screen (V1 to V4, V10). */
import { describe, expect, it } from 'vitest'
import { MAX_ZOOM, MIN_ZOOM } from '../model/doc.ts'
import type { Viewport } from '../model/types.ts'
import { screenToScene } from '../model/viewport.ts'
import type { Rect } from '../model/viewport.ts'
import { KEPT_ON_SCREEN, around, between, fitInto, keptOnScreen, pinched, recentred } from './view.ts'

const phone = { width: 390, height: 844 }
const insets = { top: 80, right: 12, bottom: 20, left: 12 }
const wide: Rect = { left: -500, top: 200, right: 9500, bottom: 6200 }
const onScreen = (v: Viewport, b: Rect): Rect => ({ left: b.left * v.zoom + v.panX, top: b.top * v.zoom + v.panY, right: b.right * v.zoom + v.panX, bottom: b.bottom * v.zoom + v.panY })

describe('fitInto', () => {
  it('fills the width between the side margins, below 5% when it must (V1, V3)', () => {
    const view = fitInto(wide, phone, insets)
    const box = onScreen(view, wide)
    expect(view.zoom).toBeLessThan(MIN_ZOOM)
    expect(box.left).toBeCloseTo(12)
    expect(box.right).toBeCloseTo(378)
    expect((box.top + box.bottom) / 2).toBeCloseTo((80 + 824) / 2)
  })
  it('keeps a tall board clear of the bars', () => {
    const box = onScreen(fitInto({ left: 0, top: 0, right: 500, bottom: 5000 }, phone, insets), { left: 0, top: 0, right: 500, bottom: 5000 })
    expect(box.top).toBeCloseTo(80)
    expect(box.bottom).toBeCloseTo(824)
  })
  it('never shows a small board above 100%, and an empty one is only a view', () => {
    expect(fitInto({ left: 0, top: 0, right: 100, bottom: 50 }, phone, insets).zoom).toBe(1)
    expect(fitInto(null, phone, insets).zoom).toBe(1)
  })
  it('stays finite when the bars leave nothing clear', () => {
    const v = fitInto(wide, { width: 20, height: 60 }, insets)
    expect([v.zoom, v.panX, v.panY].every(Number.isFinite) && v.zoom > 0).toBe(true)
  })
})

describe('pinched', () => {
  const view = { zoom: 0.5, panX: 10, panY: 20 }
  it('keeps what was between the fingers between them (V2)', () => {
    const [from, to] = [{ x: 100, y: 300 }, { x: 140, y: 280 }]
    const next = pinched(view, from, to, 1.7, 0.03)
    expect(next.zoom).toBeCloseTo(0.85)
    expect(screenToScene(next, to).x).toBeCloseTo(screenToScene(view, from).x)
    expect(screenToScene(next, to).y).toBeCloseTo(screenToScene(view, from).y)
  })
  it('stops at the whole board and at the editor’s limit (V3)', () => {
    const at = { x: 100, y: 300 }
    expect(pinched(view, at, at, 0.001, 0.03).zoom).toBe(0.03)
    expect(pinched(view, at, at, 1000, 0.03).zoom).toBe(MAX_ZOOM)
  })
})

describe('keptOnScreen (V3)', () => {
  const fitted = fitInto(wide, phone, insets)
  it('leaves a board that shows alone', () => {
    expect(keptOnScreen(fitted, wide, phone, insets)).toEqual(fitted)
  })
  it('keeps a strip of it on the clear part of the screen on every side', () => {
    for (const [dx, dy] of [[9999, 0], [-9999, 0], [0, 9999], [0, -9999], [9999, -9999]] as const) {
      const box = onScreen(keptOnScreen({ ...fitted, panX: fitted.panX + dx, panY: fitted.panY + dy }, wide, phone, insets), wide)
      expect(Math.min(box.right, 378) - Math.max(box.left, 12)).toBeGreaterThanOrEqual(KEPT_ON_SCREEN - 0.01)
      expect(Math.min(box.bottom, 824) - Math.max(box.top, 80)).toBeGreaterThanOrEqual(KEPT_ON_SCREEN - 0.01)
    }
  })
  it('keeps all of a board smaller than that strip', () => {
    const dot = { left: 0, top: 0, right: 30, bottom: 30 }
    expect(onScreen(keptOnScreen({ zoom: 1, panX: -400, panY: 300 }, dot, phone, insets), dot).left).toBeCloseTo(12)
  })
})

describe('recentred (V10)', () => {
  it('keeps the middle and the zoom', () => {
    const [was, now] = [phone, { width: 844, height: 390 }]
    const view = { zoom: 0.7, panX: -300, panY: 40 }
    const next = recentred(view, was, now)
    expect(next.zoom).toBe(0.7)
    expect(screenToScene(next, { x: 422, y: 195 })).toEqual(screenToScene(view, { x: 195, y: 422 }))
  })
})

describe('between', () => {
  const [from, to] = [fitInto(wide, phone, insets), { zoom: 0.4, panX: -900, panY: 100 }]
  it('starts at one and ends exactly at the other', () => {
    const start = between(from, to, 0, phone)
    expect(start.zoom).toBeCloseTo(from.zoom)
    expect(start.panX).toBeCloseTo(from.panX)
    expect(start.panY).toBeCloseTo(from.panY)
    expect(between(from, to, 1, phone)).toBe(to)
  })
  it('never leaves the way between them', () => {
    let last = from.zoom
    for (let i = 1; i < 10; i++) {
      const v = between(from, to, i / 10, phone)
      expect(v.zoom).toBeGreaterThan(last)
      last = v.zoom
    }
  })
})

describe('around (D2)', () => {
  const frame = { left: 0, top: 0, right: 1000, bottom: 700 }
  it('shows a change at the width of its frame, and alone when it is in none', () => {
    expect(around({ left: 40, top: 600, right: 300, bottom: 640 }, [frame])).toEqual({ left: 0, top: 600, right: 1000, bottom: 640 })
    const loose = { left: 2000, top: 0, right: 2300, bottom: 90 }
    expect(around(loose, [frame])).toEqual(loose)
  })
})
