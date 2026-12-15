import { DEFAULT_VIEWPORT, isLoadableDoc, round, valuesEqual } from './doc.ts'
import {
  clone,
  createRng,
  makeBlocksText,
  makeBoard,
  makeCaption,
  makeCompactText,
  makeFrame,
  makeImage,
  toBoardDoc,
} from './opsRules.testkit.ts'
import type { BoardDoc, FontId, FrameRecord, ImageRecord, ObjectRecord, TextRecord, Viewport } from './types.ts'
import type { Rect } from './viewport.ts'

export interface SizeMeasure {
  textHeight(id: string): number | null
  imageSize(assetId: string): { width: number; height: number } | null
}

/**
 * OPEN (Z11): Existing line-height multiplier from `src/editor/sceneLayer.ts` (`LINE_PITCH = 1.25 * 1.13 = 1.4125`,
 * documented there as "A line's height in font sizes (CSS `line-height` of `.yuriful-prose`)").
 */
export const ONE_LINE_MULT = 1.25 * 1.13

export const DEFAULT_IMAGE_WIDTH = 400
export const DEFAULT_IMAGE_HEIGHT = 300

export const isPositiveFinite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0

export const growingText = (id: string, extra: Partial<TextRecord> = {}): TextRecord =>
  makeCompactText(id, { text: `Growing ${id}`, fontSize: 20, width: 240, ...extra })

export const fixedText = (id: string, extra: Partial<TextRecord> = {}): TextRecord =>
  makeCompactText(id, { text: `Fixed ${id}`, fontSize: 20, width: 240, height: 140, ...extra })

export const paperText = (id: string, extra: Partial<TextRecord> = {}): TextRecord =>
  makeCompactText(id, { text: `Paper ${id}`, fontSize: 20, width: 280, surface: 'card', ...extra })

export const captionText = (id: string, imageId: string, extra: Partial<TextRecord> = {}): TextRecord =>
  makeCaption(id, imageId, { text: `Caption ${id}`, fontSize: 14, width: 180, ...extra })

export const wholeImage = (id: string, extra: Partial<ImageRecord> = {}): ImageRecord =>
  makeImage(id, { assetId: `asset-${id}`, scaleX: 1, scaleY: 1, ...extra })

export const croppedImage = (id: string, extra: Partial<ImageRecord> = {}): ImageRecord =>
  makeImage(id, {
    assetId: `asset-${id}`,
    scaleX: 1,
    scaleY: 1,
    crop: { x: 10, y: 12, width: 120, height: 90 },
    ...extra,
  })

export const frameRec = (id: string, extra: Partial<FrameRecord> = {}): FrameRecord =>
  makeFrame(id, extra)

export function docWith(
  parts: {
    title?: string
    frames?: FrameRecord[]
    objects?: ObjectRecord[]
    viewport?: Viewport
  } = {},
): BoardDoc {
  return toBoardDoc(
    makeBoard({
      title: parts.title ?? 'Sizes board',
      frames: parts.frames ?? [],
      objects: parts.objects ?? [],
    }),
    parts.viewport ?? DEFAULT_VIEWPORT,
  )
}

export function stripRecordSizes<T extends ObjectRecord>(rec: T): T {
  const out = clone(rec)
  if (out.type === 'text') {
    delete out.drawnHeight
  } else {
    delete out.sourceWidth
    delete out.sourceHeight
  }
  return out
}

/** Returns a deep copy of `doc` with `drawnHeight`, `sourceWidth`, and `sourceHeight` removed from every object. */
export function stripDocSizes(doc: BoardDoc): BoardDoc {
  const out = clone(doc)
  out.objects = out.objects.map(stripRecordSizes)
  return out
}

/** True when `b` was added, replaced with a different kind, or changed in any non-size field relative to `a`. */
export function recordChangedIgnoringSizes(a: ObjectRecord | undefined, b: ObjectRecord): boolean {
  if (!a || a.type !== b.type) return true
  return !valuesEqual(stripRecordSizes(a), stripRecordSizes(b))
}

export function makeMeasure(
  opts: {
    text?: Record<string, number | null>
    image?: Record<string, { width: number; height: number } | null>
    defaultText?: number | null
    defaultImage?: { width: number; height: number } | null
  } = {},
): SizeMeasure {
  return {
    textHeight(id: string): number | null {
      if (opts.text && Object.prototype.hasOwnProperty.call(opts.text, id)) return opts.text[id] ?? null
      return opts.defaultText ?? null
    },
    imageSize(assetId: string): { width: number; height: number } | null {
      if (opts.image && Object.prototype.hasOwnProperty.call(opts.image, assetId)) return opts.image[assetId] ?? null
      return opts.defaultImage ?? null
    },
  }
}

/** Upright bounding box of a rectangle `(left, top, width, height)` rotated clockwise by `angle` degrees around `(left, top)`. */
export function expectedRotatedBox(left: number, top: number, width: number, height: number, angle: number): Rect {
  const rad = (angle * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const corners = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: 0, y: height },
    { x: width, y: height },
  ].map((p) => ({
    x: left + p.x * cos - p.y * sin,
    y: top + p.x * sin + p.y * cos,
  }))
  const xs = corners.map((p) => p.x)
  const ys = corners.map((p) => p.y)
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  }
}

export interface SeededSizedPair {
  seed: number
  saved: BoardDoc | null
  next: BoardDoc
  measure: SizeMeasure
  textHeights: Map<string, number | null>
  imageSizes: Map<string, { width: number; height: number } | null>
}

const FONTS: readonly FontId[] = ['sans', 'serif', 'mono', 'hand', 'display']
const INVALID_NUMBERS: readonly number[] = [0, -1, -42.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]

/**
 * Generates a deterministic pair `(saved, next)` and a seeded `measure` for the 200-seed sweep.
 * `next` always has no size fields of its own (as produced by the editor's snapshot) and always
 * carries at least one board change when `saved` is non-null.
 */
export function generateSizedPair(seed: number): SeededSizedPair {
  const rng = createRng(seed * 7919 + 17)
  let seq = 1
  const uid = (prefix: string) => `${prefix}${seq++}`

  const makeInitialDoc = (withSomeSizes: boolean): BoardDoc => {
    const f1 = frameRec(uid('f'), { name: 'Spread A', left: 0, top: 0, width: 520, height: 420 })
    const f2 = frameRec(uid('f'), { name: 'Spread B', left: 600, top: 0, width: 480, height: 380 })
    const frames = rng.chance(0.25) ? [] : [f1, f2]
    const frameId = () => (frames.length > 0 && rng.chance(0.5) ? rng.pick(frames).id : undefined)

    const objects: ObjectRecord[] = []
    const owner1 = frameId()
    const img1 = wholeImage(uid('i'), {
      left: rng.int(20, 200),
      top: rng.int(20, 180),
      angle: rng.pick([0, 0, 15, 45, 90]),
      scaleX: round(0.5 + rng.next()),
      scaleY: round(0.5 + rng.next()),
      ...(owner1 && { frameId: owner1 }),
      ...(withSomeSizes && rng.chance(0.55) && { sourceWidth: rng.int(120, 1200), sourceHeight: rng.int(90, 900) }),
    })
    const img2 = croppedImage(uid('i'), {
      left: rng.int(220, 480),
      top: rng.int(40, 260),
      angle: rng.pick([0, 30, 90]),
      ...(withSomeSizes && rng.chance(0.55) && { sourceWidth: rng.int(240, 1400), sourceHeight: rng.int(180, 1000) }),
    })
    objects.push(img1, img2)

    const cap = captionText(uid('c'), img1.id, {
      left: img1.left,
      top: img1.top + 140,
      ...(withSomeSizes && rng.chance(0.55) && { drawnHeight: round(24 + rng.next() * 60) }),
    })
    objects.push(cap)

    const extraCount = rng.int(3, 6)
    for (let k = 0; k < extraCount; k++) {
      const pick = rng.int(0, 4)
      const owner = frameId()
      const left = rng.int(20, 820)
      const top = rng.int(20, 560)
      const angle = rng.pick([0, 0, 0, 15, 45, 90])
      if (pick === 0) {
        objects.push(
          growingText(uid('t'), {
            left,
            top,
            angle,
            ...(owner && { frameId: owner }),
            ...(withSomeSizes && rng.chance(0.55) && { drawnHeight: round(28 + rng.next() * 140) }),
          }),
        )
      } else if (pick === 1) {
        objects.push(
          fixedText(uid('tf'), {
            left,
            top,
            angle,
            height: rng.int(80, 240),
            ...(owner && { frameId: owner }),
          }),
        )
      } else if (pick === 2) {
        objects.push(
          paperText(uid('tp'), {
            left,
            top,
            angle,
            ...(owner && { frameId: owner }),
            ...(withSomeSizes && rng.chance(0.55) && { drawnHeight: round(60 + rng.next() * 180) }),
          }),
        )
      } else if (pick === 3) {
        objects.push(
          makeBlocksText(uid('tb'), undefined, {
            left,
            top,
            angle,
            ...(owner && { frameId: owner }),
            ...(withSomeSizes && rng.chance(0.55) && { drawnHeight: round(70 + rng.next() * 200) }),
          }),
        )
      } else {
        objects.push(
          wholeImage(uid('i'), {
            left,
            top,
            angle,
            ...(owner && { frameId: owner }),
            ...(withSomeSizes && rng.chance(0.55) && { sourceWidth: rng.int(160, 1600), sourceHeight: rng.int(120, 1200) }),
          }),
        )
      }
    }

    return docWith({ title: `Seed board ${seed}`, frames, objects })
  }

  const firstSave = seed % 10 === 0
  const saved: BoardDoc | null = firstSave ? null : makeInitialDoc(true)
  const next: BoardDoc = saved ? stripDocSizes(saved) : makeInitialDoc(false)

  if (saved) {
    const opsCount = rng.int(1, 4)
    let anyChange = false
    for (let step = 0; step < opsCount; step++) {
      const action = rng.pick(['add', 'editText', 'move', 'rotate', 'imageGeom', 'remove', 'title'] as const)
      const texts = next.objects.filter((o): o is TextRecord => o.type === 'text')
      const images = next.objects.filter((o): o is ImageRecord => o.type === 'image')

      if (action === 'add') {
        const sub = rng.int(0, 4)
        if (sub === 0) next.objects.push(growingText(uid('t'), { left: rng.int(40, 700), top: rng.int(40, 500) }))
        else if (sub === 1) next.objects.push(fixedText(uid('tf'), { left: rng.int(40, 700), top: rng.int(40, 500), height: rng.int(90, 220) }))
        else if (sub === 2) next.objects.push(paperText(uid('tp'), { left: rng.int(40, 700), top: rng.int(40, 500) }))
        else if (sub === 3) next.objects.push(wholeImage(uid('i'), { left: rng.int(40, 700), top: rng.int(40, 500) }))
        else next.frames.push(frameRec(uid('f'), { left: rng.int(0, 500), top: rng.int(0, 400) }))
        anyChange = true
      } else if (action === 'editText' && texts.length > 0) {
        const t = rng.pick(texts)
        const field = rng.int(0, 5)
        if (field === 0) {
          if (t.blocks) {
            t.blocks = [...t.blocks, { type: 'paragraph', content: [{ text: `extra ${step}` }] }]
            t.text = `${t.text}\nextra ${step}`
          } else {
            t.text = `${t.text} edited ${step}`
          }
        } else if (field === 1) t.width = round(t.width + rng.int(20, 120))
        else if (field === 2) {
          const others = FONTS.filter((f) => f !== (t.font ?? 'sans'))
          const f = rng.pick(others)
          if (f === 'sans') delete t.font
          else t.font = f
        } else if (field === 3) t.fontSize = t.fontSize === 20 ? 26 : 20
        else if (field === 4) {
          if (t.surface === 'card') delete t.surface
          else t.surface = 'card'
        } else {
          if (t.height !== undefined) delete t.height
          else t.height = rng.int(90, 200)
        }
        anyChange = true
      } else if (action === 'move' && next.objects.length > 0) {
        const o = rng.pick(next.objects)
        o.left = round(o.left + rng.int(15, 80))
        o.top = round(o.top + rng.int(10, 60))
        anyChange = true
      } else if (action === 'rotate' && next.objects.length > 0) {
        const o = rng.pick(next.objects)
        o.angle = (o.angle + rng.pick([15, 30, 45, 90])) % 360
        anyChange = true
      } else if (action === 'imageGeom' && images.length > 0) {
        const img = rng.pick(images)
        if (rng.chance(0.5)) {
          img.scaleX = round(img.scaleX + 0.25)
          img.scaleY = round(img.scaleY + 0.25)
        } else if (img.crop) {
          delete img.crop
        } else {
          img.crop = { x: 8, y: 8, width: 100, height: 80 }
        }
        anyChange = true
      } else if (action === 'remove' && next.objects.length > 2) {
        const victim = rng.pick(next.objects)
        next.objects = next.objects.filter(
          (o) => o.id !== victim.id && !(o.type === 'text' && o.captionOf === victim.id),
        )
        anyChange = true
      } else {
        next.title = `${next.title} rev ${step + 1}`
        anyChange = true
      }
    }
    if (!anyChange) next.title = `${next.title} updated`
  }

  if (saved && !isLoadableDoc(saved)) throw new Error(`seed=${seed}: generated invalid saved doc`)
  if (!isLoadableDoc(next)) throw new Error(`seed=${seed}: generated invalid next doc`)

  const savedById = new Map((saved?.objects ?? []).map((o) => [o.id, o]))
  const textHeights = new Map<string, number | null>()
  const imageSizes = new Map<string, { width: number; height: number } | null>()

  const allObjects = [...(saved?.objects ?? []), ...next.objects]
  for (const o of allObjects) {
    if (o.type === 'text' && !textHeights.has(o.id)) {
      const prev = savedById.get(o.id)
      const prevH = prev?.type === 'text' ? prev.drawnHeight : undefined
      const roll = rng.next()
      if (roll < 0.12) {
        textHeights.set(o.id, null)
      } else if (roll < 0.2) {
        textHeights.set(o.id, rng.pick(INVALID_NUMBERS))
      } else {
        let measured = round(32 + rng.next() * 240)
        if (measured === prevH) measured = round(measured + 17.5)
        textHeights.set(o.id, measured)
      }
    }
    if (o.type === 'image' && !imageSizes.has(o.assetId)) {
      const prev = savedById.get(o.id)
      const prevW = prev?.type === 'image' ? prev.sourceWidth : undefined
      const prevH = prev?.type === 'image' ? prev.sourceHeight : undefined
      const roll = rng.next()
      if (roll < 0.12) {
        imageSizes.set(o.assetId, null)
      } else if (roll < 0.2) {
        const bad = rng.pick(INVALID_NUMBERS)
        const mode = rng.int(0, 2)
        imageSizes.set(
          o.assetId,
          mode === 0 ? { width: bad, height: 300 } : mode === 1 ? { width: 400, height: bad } : { width: bad, height: bad },
        )
      } else {
        let width = rng.int(100, 1800)
        const height = rng.int(100, 1400)
        if (width === prevW && height === prevH) width += 33
        imageSizes.set(o.assetId, { width, height })
      }
    }
  }

  const measure: SizeMeasure = {
    textHeight: (id) => (textHeights.has(id) ? textHeights.get(id)! : null),
    imageSize: (assetId) => (imageSizes.has(assetId) ? imageSizes.get(assetId)! : null),
  }

  return { seed, saved, next, measure, textHeights, imageSizes }
}
