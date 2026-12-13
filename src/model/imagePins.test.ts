import { describe, expect, it } from 'vitest'
import { parseDoc, serializeDoc } from './doc.ts'
import { MAX_PIN_WORDS, clipRegion, pinAnchor, pinOutsideCrop, pinWordsOf, pinsOf, regionFromDrag, remapPins } from './imagePins.ts'
import { createEmptyDoc } from './doc.ts'
import type { ImagePin, ImageRecord } from './types.ts'

/** A 200 x 100 original at (100, 50), scale 1, upright, uncropped. */
const img = (extra: Partial<ImageRecord> = {}): ImageRecord => ({
  type: 'image', id: 'P', assetId: 'a1', left: 100, top: 50, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 200, sourceHeight: 100, ...extra,
})
const near = (p: { x: number; y: number }, x: number, y: number) => {
  expect(p.x).toBeCloseTo(x, 6)
  expect(p.y).toBeCloseTo(y, 6)
}

describe('pinAnchor (P4, R1)', () => {
  it('uncropped: the centre of the region, in scene coordinates', () => {
    const a = pinAnchor(img(), { x: 20, y: 10, width: 40, height: 20 })
    near(a, 140, 70)
    expect(a.outside).toBe(false)
  })

  it('takes the crop offset into account: left/top are the shown box, so the original starts before it', () => {
    // Crop shows x 50..150, y 0..100: source x 60 is 10 units into the shown box.
    const a = pinAnchor(img({ crop: { x: 50, y: 0, width: 100, height: 100 } }), { x: 50, y: 40, width: 20, height: 20 })
    near(a, 110, 100)
    expect(a.outside).toBe(false)
  })

  it('a region partly cropped away anchors at the centre of the part that shows', () => {
    const a = pinAnchor(img({ crop: { x: 50, y: 0, width: 100, height: 100 } }), { x: 0, y: 0, width: 100, height: 20 })
    // Visible part: x 50..100, y 0..20 -> centre (75, 10) source; shown box starts at source x 50.
    near(a, 125, 60)
    expect(a.outside).toBe(false)
  })

  it('with a different scale on each axis', () => {
    const a = pinAnchor(img({ scaleX: 2, scaleY: 0.5 }), { x: 20, y: 10, width: 40, height: 20 })
    near(a, 100 + 40 * 2, 50 + 20 * 0.5)
  })

  it('turned 90 degrees clockwise: source +x goes down the scene, source +y goes left', () => {
    const a = pinAnchor(img({ angle: 90 }), { x: 20, y: 10, width: 40, height: 20 })
    near(a, 100 - 20, 50 + 40)
  })

  it('turned and cropped with uneven scales', () => {
    const rec = img({ angle: 90, scaleX: 2, scaleY: 3, crop: { x: 50, y: 20, width: 100, height: 60 } })
    // Source (60, 30) is (10, 10) into the crop: (20, 30) scaled, rotated 90 -> (-30, 20).
    const a = pinAnchor(rec, { x: 55, y: 25, width: 10, height: 10 })
    near(a, 100 - 30, 50 + 20)
  })

  it('a region the crop shows none of sits on the nearest edge of the crop, level with the region, marked outside', () => {
    const crop = { x: 50, y: 0, width: 100, height: 100 }
    const right = pinAnchor(img({ crop }), { x: 170, y: 30, width: 20, height: 20 })
    // Centre (180, 40) clamped to x 150: the crop's right edge, at the region's height.
    near(right, 100 + 100, 50 + 40)
    expect(right.outside).toBe(true)
    const left = pinAnchor(img({ crop }), { x: 0, y: 70, width: 20, height: 20 })
    near(left, 100, 50 + 80)
    expect(left.outside).toBe(true)
    const corner = pinAnchor(img({ crop: { x: 50, y: 20, width: 100, height: 60 } }), { x: 0, y: 0, width: 10, height: 10 })
    near(corner, 100, 50)
    expect(corner.outside).toBe(true)
  })

  it('widening the crop puts it back where it was (stored on the original)', () => {
    const region = { x: 170, y: 30, width: 20, height: 20 }
    const whole = pinAnchor(img(), region)
    // Cropping does not move the original: the shown box starts 50 units in.
    const cropped = pinAnchor(img({ left: 150, crop: { x: 50, y: 0, width: 100, height: 100 } }), region)
    expect(cropped.outside).toBe(true)
    const widened = pinAnchor(img({ left: 150, crop: { x: 50, y: 0, width: 150, height: 100 } }), region)
    near(widened, whole.x, whole.y)
    expect(widened.outside).toBe(false)
  })

  it('a region that only touches the crop edge counts as outside', () => {
    expect(pinOutsideCrop({ crop: { x: 50, y: 0, width: 100, height: 100 } }, { x: 150, y: 0, width: 10, height: 10 })).toBe(true)
    expect(pinOutsideCrop({ crop: { x: 50, y: 0, width: 100, height: 100 } }, { x: 149, y: 0, width: 10, height: 10 })).toBe(false)
    expect(pinOutsideCrop({}, { x: 900, y: 900, width: 10, height: 10 })).toBe(false)
  })

  it('an image with neither crop nor known size is taken to show the region', () => {
    const a = pinAnchor(img({ sourceWidth: undefined, sourceHeight: undefined }), { x: 20, y: 10, width: 40, height: 20 })
    near(a, 140, 70)
    expect(a.outside).toBe(false)
  })
})

describe('regionFromDrag', () => {
  it('scene points to source pixels, either drag direction', () => {
    expect(regionFromDrag(img(), { x: 120, y: 60 }, { x: 160, y: 80 })).toEqual({ x: 20, y: 10, width: 40, height: 20 })
    expect(regionFromDrag(img(), { x: 160, y: 80 }, { x: 120, y: 60 })).toEqual({ x: 20, y: 10, width: 40, height: 20 })
  })

  it('clipped to the shown part of the picture: the whole original, or the crop', () => {
    expect(regionFromDrag(img(), { x: 0, y: 0 }, { x: 150, y: 70 })).toEqual({ x: 0, y: 0, width: 50, height: 20 })
    const cropped = img({ crop: { x: 50, y: 0, width: 100, height: 100 } })
    // Shown box spans scene x 100..200, which is source x 50..150.
    expect(regionFromDrag(cropped, { x: 90, y: 60 }, { x: 130, y: 80 })).toEqual({ x: 50, y: 10, width: 30, height: 20 })
  })

  it('turned and scaled unevenly: the inverse of pinAnchor', () => {
    const rec = img({ angle: 90, scaleX: 2, scaleY: 3 })
    const region = regionFromDrag(rec, { x: 100 - 30, y: 50 + 40 }, { x: 100 - 60, y: 50 + 80 })
    expect(region).toEqual({ x: 20, y: 10, width: 20, height: 10 })
    near(pinAnchor(rec, region!), 100 - 45, 50 + 60)
  })

  it('rounded to 0.01 source pixels', () => {
    expect(regionFromDrag(img({ scaleX: 3, scaleY: 3 }), { x: 101, y: 51 }, { x: 111, y: 61 })).toEqual({ x: 0.33, y: 0.33, width: 3.34, height: 3.34 })
  })

  it('null when nothing of it is shown, for a click without a drag, and when the size is unknown', () => {
    expect(regionFromDrag(img(), { x: 0, y: 0 }, { x: 50, y: 40 })).toBeNull()
    expect(regionFromDrag(img({ crop: { x: 50, y: 0, width: 100, height: 100 } }), { x: 210, y: 60 }, { x: 260, y: 80 })).toBeNull()
    expect(regionFromDrag(img(), { x: 120, y: 60 }, { x: 120, y: 60 })).toBeNull()
    expect(regionFromDrag(img({ sourceWidth: undefined, sourceHeight: undefined }), { x: 120, y: 60 }, { x: 160, y: 80 })).toBeNull()
  })

  it('a cropped image needs no source size', () => {
    expect(regionFromDrag(img({ sourceWidth: undefined, sourceHeight: undefined, crop: { x: 50, y: 0, width: 100, height: 100 } }), { x: 110, y: 60 }, { x: 130, y: 80 })).toEqual({ x: 60, y: 10, width: 20, height: 20 })
  })
})

describe('words (P3)', () => {
  it('trimmed, line breaks as \\n, 1 to 2000 characters', () => {
    expect(pinWordsOf('  this spacing \r\n  and this  ')).toBe('this spacing \n  and this')
    expect(pinWordsOf('   ')).toBeNull()
    expect(pinWordsOf('')).toBeNull()
    expect(pinWordsOf('x'.repeat(MAX_PIN_WORDS))).toBe('x'.repeat(MAX_PIN_WORDS))
    expect(pinWordsOf(`  ${'x'.repeat(MAX_PIN_WORDS)}  `)).toBe('x'.repeat(MAX_PIN_WORDS))
    expect(pinWordsOf('x'.repeat(MAX_PIN_WORDS + 1))).toBeNull()
    expect(pinWordsOf(42)).toBeNull()
  })
})

describe('clipRegion and remapPins (P2, P5)', () => {
  it('clips to the original and rounds', () => {
    expect(clipRegion({ x: 190.123, y: -5, width: 20, height: 10.456 }, { width: 200, height: 100 })).toEqual({ x: 190.12, y: 0, width: 9.88, height: 5.46 })
    expect(clipRegion({ x: 200, y: 0, width: 20, height: 10 }, { width: 200, height: 100 })).toBeNull()
  })

  it('a replacement keeps each region as the same fraction of the picture', () => {
    const pins: ImagePin[] = [{ id: 'p', region: { x: 20, y: 10, width: 40, height: 20 }, words: 'w' }]
    expect(remapPins(pins, { width: 200, height: 100 }, { width: 400, height: 400 })).toEqual([{ id: 'p', region: { x: 40, y: 40, width: 80, height: 80 }, words: 'w' }])
    const out = remapPins(pins, { width: 200, height: 100 }, { width: 200, height: 100 })
    expect(out).toEqual(pins)
    expect(out[0]!.region).not.toBe(pins[0]!.region)
  })

  it('a region too small to survive rounding keeps a positive size', () => {
    const pins: ImagePin[] = [{ id: 'p', region: { x: 0, y: 0, width: 0.01, height: 0.01 }, words: 'w' }]
    const [out] = remapPins(pins, { width: 1000, height: 1000 }, { width: 10, height: 10 })
    expect(out!.region.width).toBeGreaterThan(0)
    expect(out!.region.height).toBeGreaterThan(0)
  })
})

describe('stored pins (P1 to P3)', () => {
  const pin = (id: string, extra: Partial<Record<string, unknown>> = {}) => ({ id, region: { x: 1, y: 2, width: 3, height: 4 }, words: 'w', ...extra })

  it('read leniently: a malformed pin or a repeated id is dropped, words are trimmed and cut at the limit', () => {
    const long = `${'x'.repeat(MAX_PIN_WORDS - 1)}😀tail`
    const read = pinsOf([
      pin('a', { words: '  hello  ' }),
      pin('a'),
      pin(''),
      pin('b', { region: { x: -1, y: 0, width: 1, height: 1 } }),
      pin('c', { region: { x: 0, y: 0, width: 0, height: 1 } }),
      pin('d', { words: '   ' }),
      pin('e', { words: 7 }),
      pin('f', { words: long }),
      'nonsense',
      { ...pin('g'), extra: 'dropped' },
    ])
    expect(read).toEqual([
      { id: 'a', region: { x: 1, y: 2, width: 3, height: 4 }, words: 'hello' },
      { id: 'f', region: { x: 1, y: 2, width: 3, height: 4 }, words: 'x'.repeat(MAX_PIN_WORDS - 1) },
      { id: 'g', region: { x: 1, y: 2, width: 3, height: 4 }, words: 'w' },
    ])
    expect(pinsOf([])).toBeUndefined()
    expect(pinsOf('x')).toBeUndefined()
  })

  it('round-trip through save and load; never stored empty; never shared with the live document', () => {
    const pins: ImagePin[] = [{ id: 'p1', region: { x: 20, y: 10, width: 40, height: 20 }, words: 'this spacing\nhere' }]
    const doc = { ...createEmptyDoc(), objects: [img({ pins }), img({ id: 'Q', pins: [] })] }
    const stored = serializeDoc(doc)
    const [p, q] = stored.objects as ImageRecord[]
    expect(p!.pins).toEqual(pins)
    expect(p!.pins).not.toBe(pins)
    expect(p!.pins![0]!.region).not.toBe(pins[0]!.region)
    expect('pins' in q!).toBe(false)
    const back = parseDoc(JSON.parse(JSON.stringify(stored)))!
    expect((back.objects[0] as ImageRecord).pins).toEqual(pins)
    expect('pins' in back.objects[1]!).toBe(false)
  })

  it('a board with bad pins still opens, with the image', () => {
    const raw = { version: 1, title: 'T', objects: [{ ...img(), pins: 'broken' }, { ...img({ id: 'Q' }), pins: [{ id: 'x' }] }], viewport: { zoom: 1, panX: 0, panY: 0 } }
    const doc = parseDoc(raw)!
    expect(doc.objects.map((o) => o.id)).toEqual(['P', 'Q'])
    expect(doc.objects.every((o) => !('pins' in o))).toBe(true)
  })
})
