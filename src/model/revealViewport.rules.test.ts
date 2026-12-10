/**
 * Rules for `revealViewport` (agent canvas Slice 4, step 4e: R43 and "Settled while the tests of 4e
 * were written", point 5, in docs/agent-canvas-slice-4-plan.md): where the view ends up when a board
 * is opened at `#<id>`. Pure arithmetic; the editor hands it the box, the view and the clear part.
 */
import { describe, expect, it } from 'vitest'
import { MAX_ZOOM, MIN_ZOOM } from './doc.ts'
import type { Viewport } from './types.ts'
import { revealViewport } from './viewport.ts'
import type { ClearPart, Rect } from './viewport.ts'

const box = (left: number, top: number, width: number, height: number): Rect => ({ left, top, right: left + width, bottom: top + height })

/** Where `b` lands on screen under `vp`. */
const onScreen = (b: Rect, vp: Viewport) => ({
  left: b.left * vp.zoom + vp.panX,
  top: b.top * vp.zoom + vp.panY,
  right: b.right * vp.zoom + vp.panX,
  bottom: b.bottom * vp.zoom + vp.panY,
})

/** Checks the landing: whole inside the clear part, centred across in it and down in the canvas. */
function expectLanded(b: Rect, vp: Viewport, clear: ClearPart) {
  const s = onScreen(b, vp)
  expect(s.left).toBeGreaterThanOrEqual(clear.left - 1e-9)
  expect(s.right).toBeLessThanOrEqual(clear.right + 1e-9)
  expect(s.top).toBeGreaterThanOrEqual(-1e-9)
  expect(s.bottom).toBeLessThanOrEqual(clear.height + 1e-9)
  expect((s.left + s.right) / 2).toBeCloseTo((clear.left + clear.right) / 2, 9)
  expect((s.top + s.bottom) / 2).toBeCloseTo(clear.height / 2, 9)
}

const NO_PANELS: ClearPart = { left: 0, right: 1280, height: 748 }
const LEFT_PANEL: ClearPart = { left: 58, right: 1280, height: 748 }
const BOTH_PANELS: ClearPart = { left: 58, right: 1032, height: 748 }

describe('point 5: revealViewport', () => {
  it('point 5: a box that fits at the tab’s zoom keeps the zoom and is centred, wherever it was', () => {
    const b = box(-2400, 1900, 240, 40)
    for (const view of [{ zoom: 1, panX: 0, panY: 0 }, { zoom: 1, panX: 3000, panY: -1700 }]) {
      const vp = revealViewport(b, view, BOTH_PANELS)
      expect(vp.zoom).toBe(1)
      expectLanded(b, vp, BOTH_PANELS)
    }
  })

  it('point 5: the view moves to the middle also when the box is already wholly in view', () => {
    const b = box(100, 100, 200, 100)
    const view = { zoom: 1, panX: 0, panY: 0 } // the box sits near the top left corner, in view
    const vp = revealViewport(b, view, NO_PANELS)
    expect(vp).not.toEqual(view)
    expectLanded(b, vp, NO_PANELS)
  })

  it('point 5: a box exactly as large as the clear part at the tab’s zoom still fits: the zoom stays', () => {
    const clear = BOTH_PANELS
    const b = box(0, 0, clear.right - clear.left, clear.height)
    const vp = revealViewport(b, { zoom: 1, panX: 0, panY: 0 }, clear)
    expect(vp.zoom).toBe(1)
    expectLanded(b, vp, clear)
  })

  it('point 5: a box wider than the clear part zooms out to fit its width with 80 px free on each side', () => {
    const b = box(4600, -2200, 2400, 300)
    const vp = revealViewport(b, { zoom: 1, panX: 0, panY: 0 }, BOTH_PANELS)
    expect(vp.zoom).toBeCloseTo((BOTH_PANELS.right - BOTH_PANELS.left - 160) / 2400, 12)
    expectLanded(b, vp, BOTH_PANELS)
    const s = onScreen(b, vp)
    expect(s.left - BOTH_PANELS.left).toBeCloseTo(80, 9)
    expect(BOTH_PANELS.right - s.right).toBeCloseTo(80, 9)
  })

  it('point 5: a box taller than the canvas zooms out to fit its height with 80 px free above and below', () => {
    const b = box(0, 0, 300, 2000)
    const vp = revealViewport(b, { zoom: 1, panX: 0, panY: 0 }, BOTH_PANELS)
    expect(vp.zoom).toBeCloseTo((748 - 160) / 2000, 12)
    expectLanded(b, vp, BOTH_PANELS)
    const s = onScreen(b, vp)
    expect(s.top).toBeCloseTo(80, 9)
    expect(748 - s.bottom).toBeCloseTo(80, 9)
  })

  it('point 5: the side it fits by is the one that limits it (wide and tall at once)', () => {
    const b = box(0, 0, 2400, 1600)
    const vp = revealViewport(b, { zoom: 1, panX: 0, panY: 0 }, NO_PANELS)
    expect(vp.zoom).toBeCloseTo(Math.min((1280 - 160) / 2400, (748 - 160) / 1600), 12)
    expectLanded(b, vp, NO_PANELS)
  })

  it('point 5: the clear part is the canvas between the panels: none, one at the left, one at each side', () => {
    const b = box(500, 500, 320, 220)
    for (const clear of [NO_PANELS, LEFT_PANEL, BOTH_PANELS]) {
      const vp = revealViewport(b, { zoom: 1, panX: 0, panY: 0 }, clear)
      expect(vp.zoom).toBe(1)
      expectLanded(b, vp, clear)
      expect(vp.panX).toBeCloseTo((clear.left + clear.right) / 2 - 660, 9)
      expect(vp.panY).toBeCloseTo(374 - 610, 9)
    }
    // A box that fits the whole canvas but not the part between both panels zooms out for the panels.
    const wide = box(0, 0, 1100, 200)
    expect(revealViewport(wide, { zoom: 1, panX: 0, panY: 0 }, NO_PANELS).zoom).toBe(1)
    const narrowed = revealViewport(wide, { zoom: 1, panX: 0, panY: 0 }, BOTH_PANELS)
    expect(narrowed.zoom).toBeCloseTo((1032 - 58 - 160) / 1100, 12)
    expectLanded(wide, narrowed, BOTH_PANELS)
  })

  it('point 5: a tab’s zoom below 1 is kept for a box that fits and never raised for a small one', () => {
    const small = box(-3000, -1800, 320, 220)
    const vp = revealViewport(small, { zoom: 0.512, panX: 10, panY: 20 }, BOTH_PANELS)
    expect(vp.zoom).toBe(0.512)
    expectLanded(small, vp, BOTH_PANELS)
    // Too large even at 0.512: zoomed out further, never back towards 1.
    const huge = box(0, 0, 4000, 3000)
    const out = revealViewport(huge, { zoom: 0.512, panX: 0, panY: 0 }, BOTH_PANELS)
    expect(out.zoom).toBeLessThan(0.512)
    expect(out.zoom).toBeCloseTo(Math.min((1032 - 58 - 160) / 4000, (748 - 160) / 3000), 12)
    expectLanded(huge, out, BOTH_PANELS)
  })

  it('point 5: a tab’s zoom above 1 is kept when the box fits at it, and lowered only as far as fitting needs when it does not', () => {
    const tiny = box(2200, 2400, 180, 36)
    const kept = revealViewport(tiny, { zoom: 1.5625, panX: 0, panY: 0 }, BOTH_PANELS)
    expect(kept.zoom).toBe(1.5625)
    expectLanded(tiny, kept, BOTH_PANELS)
    // 700 px wide fits the 974 px clear part at 1 but not at 1.5625 (1093.75 px): fitted with padding, not reset to 1.
    const mid = box(0, 0, 700, 200)
    const fitted = revealViewport(mid, { zoom: 1.5625, panX: 0, panY: 0 }, BOTH_PANELS)
    expect(fitted.zoom).toBeCloseTo((1032 - 58 - 160) / 700, 12)
    expect(fitted.zoom).toBeGreaterThan(1)
    expect(fitted.zoom).toBeLessThan(1.5625)
    expectLanded(mid, fitted, BOTH_PANELS)
  })

  it('point 5: a zoom far in is brought out for a box that cannot fit, within the zoom limits', () => {
    const b = box(0, 0, 2400, 1600)
    const vp = revealViewport(b, { zoom: MAX_ZOOM, panX: 0, panY: 0 }, BOTH_PANELS)
    expect(vp.zoom).toBeCloseTo(Math.min((1032 - 58 - 160) / 2400, (748 - 160) / 1600), 12)
    // A box so large that fitting it would go below the smallest zoom stops at the smallest zoom, centred.
    const vast = box(0, 0, 10_000_000, 10_000_000)
    const least = revealViewport(vast, { zoom: 1, panX: 0, panY: 0 }, BOTH_PANELS)
    expect(least.zoom).toBe(MIN_ZOOM)
    expect(least.panX + 5_000_000 * MIN_ZOOM).toBeCloseTo((58 + 1032) / 2, 6)
  })
})
