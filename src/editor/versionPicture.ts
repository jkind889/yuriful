import { DEFAULT_BOARD_STYLE } from '../model/appearance.ts'
import { textScaleOf } from '../model/doc.ts'
import { labelBox } from '../model/frames.ts'
import type { Box } from '../model/frames.ts'
import type { BoardState } from '../model/ops.ts'
import { isBlankTextDoc } from '../model/textDoc.ts'
import type { ObjectRecord, Scene } from '../model/types.ts'
import type { Rect, Size } from '../model/viewport.ts'
import { evalCubic, wireArrowhead, wireCurve } from '../model/wires.ts'
import type { WireCurve } from '../model/wires.ts'
import { drawFrameOverlays, fitLabel } from './frameLayer.ts'
import type { DrawnFrame } from './frameLayer.ts'
import { decodeRegionImages, renderSceneRegionToCanvas } from './renderFrameBitmap.ts'
import type { PictureBox, PictureSource, ScaledPicture } from './renderFrameBitmap.ts'
import { drawFrameWires } from './wireLayer.ts'
import type { DrawnWire } from './wireLayer.ts'

/**
 * A still picture of a whole saved board (a version), for the Versions view. It is drawn from the
 * board's records alone, never from a live editor: the board's colour, each frame's paper, every
 * card in z-order through the region compositor (`renderSceneRegionToCanvas`: pictures with their
 * crops, rotation, text and captions laid out at their saved width and scale), then the wires
 * (`drawFrameWires`) and frame outlines with their names (`drawFrameOverlays`) as the canvas draws
 * them at a zoom equal to the picture's scale. No selection, ports, label pills or board pattern.
 */

/** Where the picture's images come from: a decoded `<img>`, or the asset's bytes. */
export interface VersionAssets {
  getImage(id: string): HTMLImageElement | undefined
  bytes(id: string): Blob | undefined
}

/** The default longer side of a version picture, in pixels. */
export const VERSION_PICTURE_WIDTH = 1800
/** The longest side a version picture can be asked for. */
export const MAX_VERSION_PICTURE_SIDE = 4096
/** A small board is drawn at most this many pixels per board unit, so one card does not fill the picture. */
export const MAX_VERSION_PICTURE_SCALE = 2
/** The proportions of an empty board's picture. */
const EMPTY_ASPECT = 10 / 16
/** The original size assumed for a picture whose size the board never knew and whose bytes are gone. */
const UNKNOWN_PICTURE: Size = { width: 320, height: 240 }
const PLACEHOLDER_FILL = '#e4e7ee'
const PLACEHOLDER_STRIPE = '#c9ceda'

/**
 * Draws `board` whole at `width` pixels on its longer side (16 to 4096; default 1800), its proportions
 * kept, with a margin round its own tight bounds (every card, frame, frame name and wire). A picture
 * the assets cannot give is drawn as a grey striped box in its place and counted in `missing`.
 * An empty board gives a plain picture of its colour.
 */
export async function versionPicture(board: BoardState, assets: VersionAssets, width = VERSION_PICTURE_WIDTH): Promise<{ canvas: HTMLCanvasElement; missing: number; region: Rect | null }> {
  const side = Math.round(Math.min(MAX_VERSION_PICTURE_SIDE, Math.max(16, Number.isFinite(width) ? width : VERSION_PICTURE_WIDTH)))
  const background = board.appearance?.style?.background ?? DEFAULT_BOARD_STYLE.background
  const scene: Scene = { frames: board.frames, objects: board.objects, ...(board.wires && { wires: board.wires }) }
  const naturals = await naturalSizes(board.objects, assets)

  const bounds = await measureBounds(scene, naturals)
  if (!bounds) {
    const canvas = document.createElement('canvas')
    canvas.width = side
    canvas.height = Math.max(1, Math.round(side * EMPTY_ASPECT))
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = background
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    return { canvas, missing: 0, region: null }
  }

  const fit = fitPicture(scene, bounds.rect, bounds.cards, side)
  const { size, k, region, f } = fit
  const images = await decodeRegionImages(scene, region, k, assets)
  try {
    const placeholders = new Map<string, PictureSource>()
    let missing = 0
    for (const rec of board.objects) {
      if (rec.type !== 'image' || images.getImage(rec.assetId)) continue
      missing++
      const natural = naturals.get(rec.assetId) ?? UNKNOWN_PICTURE
      const had = placeholders.get(rec.assetId) as ScaledPicture | undefined
      const want = Math.max(had?.width ?? 0, natural.width * Math.abs(rec.scaleX) * k)
      if (!had || want > had.width) placeholders.set(rec.assetId, placeholderPicture(natural, want))
    }
    const getImage = (id: string) => images.getImage(id) ?? placeholders.get(id)
    const { canvas, boxes } = await renderSceneRegionToCanvas(scene, region, { getImage, size, background })
    const ctx = canvas.getContext('2d')
    if (ctx) {
      // Wires and frame names are drawn in overlay units, `f` picture pixels each (see `Fit.f`).
      ctx.setTransform(f, 0, 0, f, 0, 0)
      drawFrameWires(ctx, wiresOf(scene, endBoxes(scene, region, k / f, { boxes, f })))
      drawFrameOverlays(ctx, frameOverlays(scene, region, k / f), null, f)
    }
    return { canvas, missing, region }
  } finally {
    images.close()
  }
}

// ---- sizes and bounds ---------------------------------------------------------------------------

/** Each image asset's original size: from its `<img>`, the board's record of it, or (rarely) its bytes. */
async function naturalSizes(objects: readonly ObjectRecord[], assets: VersionAssets): Promise<Map<string, Size>> {
  const sizes = new Map<string, Size>()
  const unknown = new Set<string>()
  for (const rec of objects) {
    if (rec.type !== 'image' || sizes.has(rec.assetId)) continue
    const el = assets.getImage(rec.assetId)
    const w = el ? el.naturalWidth || el.width : rec.sourceWidth
    const h = el ? el.naturalHeight || el.height : rec.sourceHeight
    if (w && h) {
      sizes.set(rec.assetId, { width: w, height: h })
      unknown.delete(rec.assetId)
    } else unknown.add(rec.assetId)
  }
  await Promise.all(
    [...unknown].map(async (id) => {
      const blob = assets.bytes(id)
      if (!blob || typeof globalThis.createImageBitmap !== 'function') return
      try {
        const bitmap = await globalThis.createImageBitmap(blob)
        if (bitmap.width && bitmap.height) sizes.set(id, { width: bitmap.width, height: bitmap.height })
        bitmap.close()
      } catch {
        // Drawn as a missing picture.
      }
    }),
  )
  return sizes
}

/** A stand-in with only a size, for measuring: the compositor reads an image's original size from it. */
function sizeOnly(natural: Size): ScaledPicture {
  const image = document.createElement('canvas')
  image.width = 1
  image.height = 1
  return { image, width: 1, height: 1, sourceWidth: natural.width, sourceHeight: natural.height }
}

const isBlankText = (rec: ObjectRecord) => rec.type === 'text' && isBlankTextDoc(rec) && !rec.captionBackground && rec.noteFile === undefined

/**
 * The board's tight bounds in board units, and each card's upright box there (what wires join),
 * measured by the compositor itself in a small first pass: cards are laid out by the same code that
 * draws them. Undefined for a board with nothing to draw.
 */
async function measureBounds(scene: Scene, naturals: ReadonlyMap<string, Size>): Promise<{ rect: Rect; cards: Map<string, Box> } | undefined> {
  // Every card's top-left corner and every frame lie in the measured region, so every card reaches it.
  const anchors: Rect[] = scene.frames.map((f) => ({ left: f.left, top: f.top, right: f.left + f.width, bottom: f.top + f.height }))
  for (const rec of scene.objects) if (!isBlankText(rec)) anchors.push({ left: rec.left, top: rec.top, right: rec.left, bottom: rec.top })
  const rough = union(anchors)
  if (!rough) return undefined
  const region = { left: rough.left - 1, top: rough.top - 1, right: rough.right + 1, bottom: rough.bottom + 1 }
  const k = Math.min(1, 256 / Math.max(region.right - region.left, region.bottom - region.top))
  const size = { width: Math.max(1, Math.round((region.right - region.left) * k)), height: Math.max(1, Math.round((region.bottom - region.top) * k)) }
  const stubs = new Map([...naturals].map(([id, natural]) => [id, sizeOnly(natural)]))
  const unknown = sizeOnly(UNKNOWN_PICTURE)
  const { boxes } = await renderSceneRegionToCanvas(scene, region, { getImage: (id) => stubs.get(id) ?? unknown, size })
  const kx = size.width / (region.right - region.left)
  const ky = size.height / (region.bottom - region.top)
  const cards = new Map<string, Box>()
  for (const b of boxes) {
    if (b.kind === 'frame') continue
    const left = region.left + b.rect.left / kx
    const top = region.top + b.rect.top / ky
    cards.set(b.id, { left, top, width: (b.rect.right - b.rect.left) / kx, height: (b.rect.bottom - b.rect.top) / ky })
  }
  // A card the first pass could not rasterize still counts, by its stored size.
  for (const rec of scene.objects) {
    if (rec.type !== 'text' || cards.has(rec.id) || isBlankText(rec)) continue
    const s = textScaleOf(rec)
    cards.set(rec.id, { left: rec.left, top: rec.top, width: rec.width * s, height: (rec.drawnHeight ?? rec.height ?? rec.minHeight ?? rec.fontSize * 1.5) * s })
  }
  const rect = union([
    ...anchors.slice(0, scene.frames.length),
    ...[...cards.values()].map((c) => ({ left: c.left, top: c.top, right: c.left + c.width, bottom: c.top + c.height })),
  ])
  return rect && { rect, cards }
}

function union(rects: readonly Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined
  return {
    left: Math.min(...rects.map((r) => r.left)),
    top: Math.min(...rects.map((r) => r.top)),
    right: Math.max(...rects.map((r) => r.right)),
    bottom: Math.max(...rects.map((r) => r.bottom)),
  }
}

// ---- fitting ------------------------------------------------------------------------------------

interface Fit {
  /** Pixels per board unit. */
  k: number
  size: Size
  /** The part of the board the picture shows, exactly `size` at `k`. */
  region: Rect
  /**
   * Picture pixels per canvas pixel for wires and frame names: 1 at the default width, so a picture
   * at another width is the default one scaled (a filmstrip picture is a miniature of the large one).
   */
  f: number
}

/**
 * The picture's scale and the board region it shows: `bounds` with a margin of 3% of `side`
 * (at least 8 pixels) on each side, grown where a frame's name or a wire, both drawn at a
 * constant size whatever the board's scale (as on the canvas), would reach past it. The longer side is `side`, unless the
 * board is small enough to reach `MAX_VERSION_PICTURE_SCALE` first.
 */
function fitPicture(scene: Scene, bounds: Rect, cards: ReadonlyMap<string, Box>, side: number): Fit {
  const margin = Math.max(8, Math.round(side * 0.03))
  const bw = Math.max(1, bounds.right - bounds.left)
  const bh = Math.max(1, bounds.bottom - bounds.top)
  const pad = { left: margin, top: margin, right: margin, bottom: margin }
  const f = side / VERSION_PICTURE_WIDTH
  let fit = place(bounds, bw, bh, pad, side, f)
  for (let i = 0; i < 3; i++) {
    const reach = overlayReach(scene, cards, fit)
    if (!reach) break
    const over = {
      left: Math.max(0, margin - reach.left),
      top: Math.max(0, margin - reach.top),
      right: Math.max(0, reach.right - (fit.size.width - margin)),
      bottom: Math.max(0, reach.bottom - (fit.size.height - margin)),
    }
    if (over.left + over.top + over.right + over.bottom < 0.5) break
    pad.left += over.left
    pad.top += over.top
    pad.right += over.right
    pad.bottom += over.bottom
    fit = place(bounds, bw, bh, pad, side, f)
  }
  return fit
}

function place(bounds: Rect, bw: number, bh: number, pad: { left: number; top: number; right: number; bottom: number }, side: number, f: number): Fit {
  const k = Math.min(MAX_VERSION_PICTURE_SCALE, Math.max(1e-6, (side - pad.left - pad.right) / bw), Math.max(1e-6, (side - pad.top - pad.bottom) / bh))
  const size = { width: Math.max(1, Math.round(bw * k + pad.left + pad.right)), height: Math.max(1, Math.round(bh * k + pad.top + pad.bottom)) }
  const left = bounds.left - pad.left / k
  const top = bounds.top - pad.top / k
  return { k, f, size, region: { left, top, right: left + size.width / k, bottom: top + size.height / k } }
}

/** The picture-pixel box round every frame name and wire as drawn at `fit`; undefined without either. */
function overlayReach(scene: Scene, cards: ReadonlyMap<string, Box>, { region, k, f }: Fit): Rect | undefined {
  const rects: Rect[] = frameOverlays(scene, region, k / f).flatMap(({ overlay }) => (overlay.text === '' ? [] : [boxRect(overlay.label)]))
  for (const { curve, arrow } of wiresOf(scene, endBoxes(scene, region, k / f, { cards }))) rects.push(curveRect(curve, arrow))
  const reach = union(rects)
  return reach && { left: reach.left * f, top: reach.top * f, right: reach.right * f, bottom: reach.bottom * f }
}

const boxRect = (b: Box): Rect => ({ left: b.left, top: b.top, right: b.left + b.width, bottom: b.top + b.height })

/** The box round a wire as `drawFrameWires` strokes it, its arrowhead included. */
function curveRect(curve: WireCurve, arrow: boolean): Rect {
  const pts = Array.from({ length: 25 }, (_, i) => evalCubic(curve, i / 24))
  if (arrow) {
    const { left, right } = wireArrowhead(curve, 9)
    pts.push(left, right)
  }
  const r = union(pts.map((p) => ({ left: p.x, top: p.y, right: p.x, bottom: p.y })))!
  return { left: r.left - 2, top: r.top - 2, right: r.right + 2, bottom: r.bottom + 2 }
}

// ---- overlays -----------------------------------------------------------------------------------

const toPicture = (b: Box, region: Rect, k: number): Box => ({ left: (b.left - region.left) * k, top: (b.top - region.top) * k, width: b.width * k, height: b.height * k })

/** Each frame's outline and name as the canvas draws them at `k` overlay units per board unit. */
function frameOverlays(scene: Scene, region: Rect, k: number): DrawnFrame[] {
  return scene.frames.map((f) => {
    const outline = toPicture(f, region, k)
    const { text, width } = fitLabel(f.name)
    return { overlay: { outline, label: labelBox(outline, width), text }, selected: false }
  })
}

/**
 * What a wire can join, by id, at `k` overlay units per board unit: each frame's outline and each
 * drawn card's upright box (from the compositor's `boxes`, `f` picture pixels per overlay unit, or
 * from `cards` in board units while fitting).
 */
function endBoxes(
  scene: Scene,
  region: Rect,
  k: number,
  from: { boxes: readonly PictureBox[]; f: number } | { cards: ReadonlyMap<string, Box> },
): Map<string, { kind: 'frame' | 'card'; box: Box }> {
  const ends = new Map<string, { kind: 'frame' | 'card'; box: Box }>()
  for (const f of scene.frames) ends.set(f.id, { kind: 'frame', box: toPicture(f, region, k) })
  if ('cards' in from) for (const [id, c] of from.cards) ends.set(id, { kind: 'card', box: toPicture(c, region, k) })
  else {
    for (const { kind, id, rect: r } of from.boxes) {
      if (kind !== 'frame') ends.set(id, { kind: 'card', box: { left: r.left / from.f, top: r.top / from.f, width: (r.right - r.left) / from.f, height: (r.bottom - r.top) / from.f } })
    }
  }
  return ends
}

function wiresOf(scene: Scene, ends: ReadonlyMap<string, { kind: 'frame' | 'card'; box: Box }>): DrawnWire[] {
  return (scene.wires ?? []).flatMap((w) => {
    const from = ends.get(w.fromFrameId)
    const to = ends.get(w.toFrameId)
    if (!from || !to || from.kind !== to.kind) return []
    return [{ id: w.id, curve: wireCurve(from.box, w.fromEdge, to.box, w.toEdge), arrow: w.arrow === true, selected: false, hovered: false }]
  })
}

// ---- missing pictures ---------------------------------------------------------------------------

/**
 * A grey striped stand-in for a picture the assets cannot give, `pixels` wide (its height in the
 * original's proportions, at most 2048 on its longer side): drawn with the record's crop, scale and
 * angle like the picture it replaces, so its box is where the picture was.
 */
function placeholderPicture(natural: Size, pixels: number): ScaledPicture {
  const fit = Math.min(1, 2048 / Math.max(pixels, (pixels * natural.height) / natural.width))
  const width = Math.max(1, Math.round(pixels * fit))
  const height = Math.max(1, Math.round(((pixels * natural.height) / natural.width) * fit))
  const image = document.createElement('canvas')
  image.width = width
  image.height = height
  const ctx = image.getContext('2d')
  if (ctx) {
    ctx.fillStyle = PLACEHOLDER_FILL
    ctx.fillRect(0, 0, width, height)
    ctx.strokeStyle = PLACEHOLDER_STRIPE
    ctx.lineWidth = 3
    for (let x = -height; x < width; x += 12) {
      ctx.beginPath()
      ctx.moveTo(x, height)
      ctx.lineTo(x + height, 0)
      ctx.stroke()
    }
  }
  return { image, width, height, sourceWidth: natural.width, sourceHeight: natural.height }
}
