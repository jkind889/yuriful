/**
 * Rule tests for Step 8d stored-record geometry (docs/agent-canvas-slice-8-plan.md, rule R5):
 * `boxOf` in `src/model/sizes.ts` scales a text card's own width and height by `scale`
 * (used by previews, proposals and layout readers), while `drawnHeight` stays unscaled.
 * Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import { heldFixedHeight } from './paper.ts'
import { boxOf, oneLineHeight, sameBoard, withSizes } from './sizes.ts'
import {
  captionText,
  docWith,
  expectedRotatedBox,
  fixedText,
  frameRec,
  growingText,
  makeMeasure,
  paperText,
  wholeImage,
} from './sizes.testkit.ts'
import type { TextRecord } from './types.ts'
import type { Rect } from './viewport.ts'

// Local type extension until Step 8d adds `scale?: number` to TextRecord.
type ScaledTextRec = TextRecord & { scale?: number }
const scaled = (rec: TextRecord, scale: number): ScaledTextRec => ({ ...rec, scale })

function expectRectClose(actual: Rect, expected: Rect, label: string, digits = 6): void {
  expect(actual.left, `${label}: left`).toBeCloseTo(expected.left, digits)
  expect(actual.top, `${label}: top`).toBeCloseTo(expected.top, digits)
  expect(actual.right, `${label}: right`).toBeCloseTo(expected.right, digits)
  expect(actual.bottom, `${label}: bottom`).toBeCloseTo(expected.bottom, digits)
}

describe('R5: boxOf in sizes.ts takes a text card’s scale into account', () => {
  it('R5: upright growing text with drawnHeight has width * scale and drawnHeight * scale', () => {
    const f = frameRec('f-rows', { layout: 'rows' })
    for (const scale of [0.5, 0.75, 1.5, 2.4]) {
      const rec = scaled(growingText('t1', { frameId: 'f-rows', left: 30, top: 45, width: 200, drawnHeight: 80 }), scale)
      const doc = docWith({ frames: [f], objects: [rec] })
      expectRectClose(
        boxOf(rec, doc),
        { left: 30, top: 45, right: 30 + 200 * scale, bottom: 45 + 80 * scale },
        `growing scale=${scale}`,
      )
    }
  })

  it('R5: upright fixed-height text (bare and on paper) scales its held fixed height and width by scale', () => {
    const f = frameRec('f-rows', { layout: 'rows' })
    const bare = scaled(fixedText('tf', { frameId: 'f-rows', left: 20, top: 30, width: 240, height: 110, fontSize: 20 }), 1.6)
    const paper = scaled(
      paperText('tp', { frameId: 'f-rows', left: 50, top: 60, width: 280, height: 10, fontSize: 20 }),
      0.6,
    )
    const doc = docWith({ frames: [f], objects: [bare, paper] })

    const bareH = heldFixedHeight(110, 20, undefined)
    expectRectClose(
      boxOf(bare, doc),
      { left: 20, top: 30, right: 20 + 240 * 1.6, bottom: 30 + bareH * 1.6 },
      'fixed bare',
    )

    const paperH = heldFixedHeight(10, 20, 'card')
    expectRectClose(
      boxOf(paper, doc),
      { left: 50, top: 60, right: 50 + 280 * 0.6, bottom: 60 + paperH * 0.6 },
      'fixed paper',
    )
  })

  it('R5: text without drawnHeight or height scales its Z11 oneLineHeight stand-in and width by scale', () => {
    const f = frameRec('f-rows', { layout: 'rows' })
    const bare = scaled(growingText('t-no-h', { frameId: 'f-rows', left: 10, top: 15, width: 180, fontSize: 20 }), 1.75)
    const paper = scaled(paperText('p-no-h', { frameId: 'f-rows', left: 40, top: 50, width: 220, fontSize: 16 }), 0.5)
    const doc = docWith({ frames: [f], objects: [bare, paper] })

    expectRectClose(
      boxOf(bare, doc),
      { left: 10, top: 15, right: 10 + 180 * 1.75, bottom: 15 + oneLineHeight(bare) * 1.75 },
      'stand-in bare',
    )
    expectRectClose(
      boxOf(paper, doc),
      { left: 40, top: 50, right: 40 + 220 * 0.5, bottom: 50 + oneLineHeight(paper) * 0.5 },
      'stand-in paper',
    )
  })

  it('R5: turned scaled text returns the upright box of (width * scale) by (height * scale) turned about (left, top)', () => {
    const f = frameRec('f-rows', { layout: 'rows' })
    for (const [angle, scale] of [[25, 1.5], [-30, 0.65], [90, 2]] as const) {
      const rec = scaled(
        growingText('rot', { frameId: 'f-rows', left: 100, top: 80, width: 200, drawnHeight: 90, angle }),
        scale,
      )
      const doc = docWith({ frames: [f], objects: [rec] })
      expectRectClose(
        boxOf(rec, doc),
        expectedRotatedBox(100, 80, 200 * scale, 90 * scale, angle),
        `turned angle=${angle} scale=${scale}`,
      )
    }
  })

  it('R5: caption with scale scales its box by scale; absent or non-positive scale acts as 1', () => {
    const f = frameRec('f-rows', { layout: 'rows' })
    const pic = wholeImage('p1', { frameId: 'f-rows', left: 20, top: 20, sourceWidth: 200, sourceHeight: 150 })
    const cap = scaled(captionText('c1', 'p1', { frameId: 'f-rows', left: 20, top: 180, width: 200, drawnHeight: 32 }), 1.25)
    const plain = growingText('plain', { frameId: 'f-rows', left: 10, top: 10, width: 160, drawnHeight: 40 })
    const zero = scaled(growingText('zero', { frameId: 'f-rows', left: 10, top: 10, width: 160, drawnHeight: 40 }), 0)
    const neg = scaled(growingText('neg', { frameId: 'f-rows', left: 10, top: 10, width: 160, drawnHeight: 40 }), -1.5)
    const nan = scaled(growingText('nan', { frameId: 'f-rows', left: 10, top: 10, width: 160, drawnHeight: 40 }), Number.NaN)
    const doc = docWith({ frames: [f], objects: [pic, cap, plain, zero, neg, nan] })

    expectRectClose(boxOf(cap, doc), { left: 20, top: 180, right: 20 + 200 * 1.25, bottom: 180 + 32 * 1.25 }, 'caption')
    const unscaledBox = { left: 10, top: 10, right: 170, bottom: 50 }
    expectRectClose(boxOf(plain, doc), unscaledBox, 'absent scale')
    expectRectClose(boxOf(zero, doc), unscaledBox, 'zero scale')
    expectRectClose(boxOf(neg, doc), unscaledBox, 'negative scale')
    expectRectClose(boxOf(nan, doc), unscaledBox, 'NaN scale')
  })

  it('R5: sameBoard treats a change to scale as a board change, and withSizes keeps drawnHeight unscaled', () => {
    const f = frameRec('f-rows', { layout: 'rows' })
    const a = docWith({ frames: [f], objects: [scaled(growingText('t1', { frameId: 'f-rows', drawnHeight: 60 }), 1.2)] })
    const b = docWith({ frames: [f], objects: [scaled(growingText('t1', { frameId: 'f-rows', drawnHeight: 60 }), 1.8)] })
    expect(sameBoard(a, b)).toBe(false)

    // Measure reports the card's own unscaled height (60); withSizes stores 60, not 60 * 1.8.
    const next = docWith({ frames: [f], objects: [scaled(growingText('t1', { frameId: 'f-rows' }), 1.8)] })
    const sized = withSizes(a, next, makeMeasure({ text: { t1: 60 } }))
    const out = sized.objects[0] as ScaledTextRec
    expect(out.drawnHeight).toBe(60)
    expect(out.scale).toBe(1.8)
  })
})
