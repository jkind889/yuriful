import { expect } from 'vitest'
import type { BoardAppearance } from '../appearance.ts'
import { parseDoc, serializeDoc } from '../doc.ts'
import { boxOf } from '../sizes.ts'
import type { BoardDoc, CropRect, FrameRecord, ObjectRecord, Viewport } from '../types.ts'
import { readingItems } from './boardToMarkdown.ts'
import { readingOrderOf } from './order.ts'
import { assertLoadableDoc, makeCaption, makeDoc, makeFrame, makeImage, makeText } from './reading.testkit.ts'

export interface CardSpec {
  id: string
  kind: 'image' | 'text' | 'caption'
  left: number
  top: number
  width: number
  height: number
  captionOf?: string
  frameId?: string
  angle?: number
  scaleX?: number
  scaleY?: number
  crop?: CropRect
  sourceWidth?: number
  sourceHeight?: number
  fixedHeight?: number
  omitSize?: boolean
  locked?: true
}

export interface BuildBoardOptions {
  title?: string
  frames?: FrameRecord[]
  /** When set, every card without its own `frameId` is owned by this frame (created if absent from `frames`). */
  inFrame?: string | null
  viewport?: Viewport
  appearance?: BoardAppearance
}

/** Converts a literal card box spec into a stored `ObjectRecord` whose `boxOf` matches the spec. */
export function cardToObject(spec: CardSpec, defaultFrameId?: string): ObjectRecord {
  const frameId = spec.frameId ?? defaultFrameId
  const common = {
    left: spec.left,
    top: spec.top,
    angle: spec.angle ?? 0,
    ...(frameId !== undefined && { frameId }),
    ...(spec.locked && { locked: true as const }),
  }
  if (spec.kind === 'image') {
    return makeImage(spec.id, {
      ...common,
      scaleX: spec.scaleX ?? 1,
      scaleY: spec.scaleY ?? 1,
      ...(spec.crop && { crop: spec.crop }),
      ...(!spec.omitSize && {
        sourceWidth: spec.sourceWidth ?? spec.width,
        sourceHeight: spec.sourceHeight ?? spec.height,
      }),
    })
  }
  const sizePatch = spec.omitSize
    ? {}
    : spec.fixedHeight !== undefined
      ? { height: spec.fixedHeight }
      : { drawnHeight: spec.height }
  if (spec.kind === 'caption') {
    if (!spec.captionOf) throw new Error(`Caption "${spec.id}" must name captionOf`)
    return makeCaption(spec.id, spec.captionOf, spec.id, {
      ...common,
      width: spec.width,
      ...sizePatch,
    })
  }
  return makeText(spec.id, spec.id, {
    ...common,
    width: spec.width,
    ...sizePatch,
  })
}

/** Builds a `parseDoc`-valid board from card specs, optionally placing them inside one enclosing frame. */
export function buildBoard(cards: readonly CardSpec[], opts: BuildBoardOptions = {}): BoardDoc {
  const frames: FrameRecord[] = opts.frames ? opts.frames.map((f) => ({ ...f })) : []
  const defaultFrameId = opts.inFrame ?? undefined
  if (defaultFrameId !== undefined && !frames.some((f) => f.id === defaultFrameId)) {
    const left = cards.length > 0 ? Math.min(...cards.map((c) => c.left)) - 20 : 0
    const top = cards.length > 0 ? Math.min(...cards.map((c) => c.top)) - 20 : 0
    const right = cards.length > 0 ? Math.max(...cards.map((c) => c.left + c.width)) + 20 : 400
    const bottom = cards.length > 0 ? Math.max(...cards.map((c) => c.top + c.height)) + 20 : 300
    frames.push(makeFrame(defaultFrameId, { name: 'Spread', left, top, width: Math.max(100, right - left), height: Math.max(100, bottom - top) }))
  }
  const objects = cards.map((spec) => cardToObject(spec, defaultFrameId))
  const doc = makeDoc({
    title: opts.title ?? 'Order test board',
    frames,
    objects,
    ...(opts.viewport && { viewport: opts.viewport }),
    ...(opts.appearance && { appearance: opts.appearance }),
  })
  assertLoadableDoc(doc, opts.title ?? 'buildBoard')
  return doc
}

/** Returns the ids of every card that is handed to `readingOrderOf` (all cards except captions). */
export const nonCaptionIds = (cards: readonly CardSpec[]): string[] => cards.filter((c) => c.kind !== 'caption').map((c) => c.id)

/** Asserts that `boxOf(record, doc)` produces the exact box listed for every card spec. */
export function assertExactBoxes(doc: BoardDoc, cards: readonly CardSpec[], context = ''): void {
  const byId = new Map(doc.objects.map((o) => [o.id, o]))
  for (const spec of cards) {
    const rec = byId.get(spec.id)
    expect(rec, `${context} missing card "${spec.id}"`).toBeDefined()
    expect(boxOf(rec!, doc), `${context} boxOf("${spec.id}")`).toEqual({
      left: spec.left,
      top: spec.top,
      right: spec.left + spec.width,
      bottom: spec.top + spec.height,
    })
  }
}

/** Asks `readingOrderOf(doc)` to order one group of ids. */
export function orderGroup(doc: BoardDoc, ids: readonly string[]): string[] {
  return readingOrderOf(doc)(ids)
}

/** Returns the ids of all images, captions and texts in the order `readingItems` emits them with `readingOrderOf(doc)`. */
export function cardIdsFromReadingItems(doc: BoardDoc): string[] {
  return readingItems(doc, readingOrderOf(doc)).flatMap((item) => {
    if (item.kind === 'image') return [item.image.id]
    if (item.kind === 'caption') return [item.caption.id]
    if (item.kind === 'text') return [item.text.id]
    return []
  })
}

// ---- Seeded PRNG and random board generator for 200-board property checks ------------------

export interface OrderRng {
  next(): number
  int(min: number, max: number): number
  pick<T>(items: readonly T[]): T
  chance(probability: number): boolean
}

export function createOrderRng(seed: number): OrderRng {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p) => next() < p,
  }
}

export function seededShuffle<T>(items: readonly T[], rng: OrderRng): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(0, i)
    const tmp = out[i]!
    out[i] = out[j]!
    out[j] = tmp
  }
  return out
}

const GRID_XS = [20, 240, 460, 680] as const
const GRID_YS = [20, 170, 200, 340, 420] as const

/** Deterministic `parseDoc`-valid board generator covering frames, stored sizes, stand-ins, crops, rotations, captions and ties. */
export function generateOrderSeededBoard(seed: number): BoardDoc {
  const rng = createOrderRng(seed)
  const frameCount = rng.int(0, 5)
  const frames: FrameRecord[] = Array.from({ length: frameCount }, (_, i) => {
    const snapped = rng.chance(0.35)
    return makeFrame(`fr-${seed}-${i}`, {
      name: `Frame ${i + 1}`,
      left: snapped ? rng.pick(GRID_XS) : rng.int(-100, 1400),
      top: snapped ? rng.pick(GRID_YS) : rng.int(-100, 900),
      width: rng.int(120, 480),
      height: rng.int(60, 360),
      ...(rng.chance(0.2) && { locked: true as const }),
    })
  })
  const frameIds = frames.map((f) => f.id)
  const objects: ObjectRecord[] = []
  let captionIdx = 0

  const cardCount = rng.int(0, 18)
  for (let i = 0; i < cardCount; i++) {
    const owner = frameIds.length > 0 && rng.chance(0.68) ? rng.pick(frameIds) : undefined
    const snapped = rng.chance(0.45)
    const left = snapped ? rng.pick(GRID_XS) : rng.int(-200, 1400)
    const top = snapped ? rng.pick(GRID_YS) : rng.int(-200, 900)
    const angle = rng.chance(0.22) ? rng.pick([-45, -15, 15, 30, 90, 180]) : 0
    const locked = rng.chance(0.15) ? ({ locked: true as const }) : {}

    if (rng.chance(0.42)) {
      const id = `im-${seed}-${i}`
      const hasSizes = rng.chance(0.82)
      const sourceWidth = rng.int(100, 420)
      const sourceHeight = rng.int(80, 320)
      const hasCrop = rng.chance(0.22)
      objects.push(
        makeImage(id, {
          assetId: `ast-${seed}-${i}`,
          left,
          top,
          angle,
          scaleX: rng.int(5, 15) / 10,
          scaleY: rng.int(5, 15) / 10,
          ...(hasSizes && { sourceWidth, sourceHeight }),
          ...(hasCrop && { crop: { x: 10, y: 10, width: Math.max(40, Math.floor(sourceWidth / 2)), height: Math.max(40, Math.floor(sourceHeight / 2)) } }),
          ...(owner !== undefined && { frameId: owner }),
          ...locked,
        }),
      )
      if (rng.chance(0.35)) {
        objects.push(
          makeCaption(`cp-${seed}-${captionIdx++}`, id, `caption ${captionIdx}`, {
            left: left + rng.int(-20, 40),
            top: top + rng.int(90, 220),
            width: rng.int(120, 260),
            ...(rng.chance(0.85) && { drawnHeight: rng.int(24, 60) }),
            ...(owner !== undefined && { frameId: owner }),
          }),
        )
      }
    } else {
      const id = `tx-${seed}-${i}`
      const sizeRoll = rng.next()
      const sizePatch =
        sizeRoll < 0.65
          ? { drawnHeight: rng.int(36, 160) }
          : sizeRoll < 0.85
            ? { height: rng.int(48, 180) }
            : {}
      objects.push(
        makeText(id, `note ${i}`, {
          left,
          top,
          angle,
          width: rng.int(120, 460),
          ...sizePatch,
          ...(rng.chance(0.25) && { surface: 'card' as const }),
          ...(owner !== undefined && { frameId: owner }),
          ...locked,
        }),
      )
    }
  }

  const doc = parseDoc(serializeDoc(makeDoc({ title: `Random ${seed}`, frames, objects })))
  if (!doc) throw new Error(`seed=${seed}: generated board failed parseDoc`)
  return doc
}
