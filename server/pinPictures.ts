/// <reference types="node" />
/**
 * The pictures of an image's pins, for an agent's `read_item` (agent canvas Slice 10, rule 71 and
 * settled decision R1 in docs/agent-canvas-spec.md). A pin is stored in the original picture's own
 * pixels, as a crop is, so each pin's picture is cut from the original whatever the image's crop is
 * now. A pin whose region the crop has cut away is still given, marked `outside`.
 *
 * The item is found exactly as `read` finds it (`chooseBoard`, then `findReadingItem` over the
 * board's reading form): by its stored id, its anchor id, its label code, or a frame's name. Only an
 * image has pins; anything else gives none.
 *
 * Writes nothing and uses no network: it reads the board file and the one picture in `assets/`,
 * decodes the picture once, and cuts every pin from that. A missing, oversized or broken picture
 * gives no pictures and never an error, so the pins' words in the item's Markdown still reach the
 * agent. Node only.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { referencedAssetIds } from '../src/model/doc.ts'
import { pinAnchor } from '../src/model/imagePins.ts'
import { readingItems } from '../src/model/reading/boardToMarkdown.ts'
import { readingOrderOf } from '../src/model/reading/order.ts'
import { findReadingItem } from '../src/model/reading/readingViews.ts'
import type { BoardDoc, CropRect, ImageRecord } from '../src/model/types.ts'
import { findImageFiles } from '../src/model/vaultNames.ts'
import { listNames } from './files.ts'
import { imageInfo } from './imageInfo.ts'
import { checkFolder, chooseBoard } from './readingFolder.ts'

export interface PinPicture {
  /** The pin's stored id. */
  id: string
  /** The pin's words, as stored. */
  words: string
  /** True when the image's crop has cut the pin's region away (R1). */
  outside: boolean
  /** The pin's region of the original picture, as a PNG, in base64. */
  data: string
  mimeType: 'image/png'
}

/** The longest side of a pin's picture. A larger region is scaled down to it; a smaller one is kept at its own size. */
export const PIN_PICTURE_MAX_SIDE = 1024
/** A picture file larger than this is not read. */
export const PIN_SOURCE_MAX_BYTES = 64 * 1024 * 1024
/** A picture with more pixels than this, by its header, is not decoded. */
export const PIN_SOURCE_MAX_PIXELS = 120_000_000

type Canvas = typeof import('@napi-rs/canvas')
type Decoded = Awaited<ReturnType<Canvas['loadImage']>>

/** The vault command's Vite runner closes after startup: load the native decoder through Node, as `vault.ts` does. */
const canvasLib = (): Canvas => createRequire(import.meta.url)('@napi-rs/canvas') as Canvas

/** The image record `item` names on `board`, as `read` would find it; null for anything that is not an image. Throws as `chooseBoard` does. */
async function imageNamed(folder: string, board: string, item: string): Promise<{ image: ImageRecord; doc: BoardDoc } | null> {
  const { doc } = await chooseBoard(folder, board)
  const hit = findReadingItem(readingItems(doc, readingOrderOf(doc)), item)
  if (!hit.found || hit.item.kind !== 'image') return null
  return { image: hit.item.image, doc }
}

/** The bytes of the image's picture in `assets/`, matched as the reading form matches it; null when there is none or it is too large. */
async function pictureBytes(folder: string, doc: BoardDoc, assetId: string): Promise<Buffer | null> {
  const assets = path.join(folder, 'assets')
  const file = findImageFiles(referencedAssetIds(doc.objects), listNames(assets)).get(assetId)
  if (!file) return null
  const full = path.join(assets, file)
  const stat = await fs.promises.stat(full)
  if (!stat.isFile() || stat.size > PIN_SOURCE_MAX_BYTES) return null
  return fs.promises.readFile(full)
}

/** The part of `region` inside a `width` by `height` picture; null when none of it is. */
function clamped(region: CropRect, width: number, height: number): CropRect | null {
  const x0 = Math.max(0, region.x)
  const y0 = Math.max(0, region.y)
  const x1 = Math.min(width, region.x + region.width)
  const y1 = Math.min(height, region.y + region.height)
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null
}

/** One pin's region cut from the decoded picture as a PNG; `region` is in the decoded picture's pixels. */
async function cut(lib: Canvas, picture: Decoded, region: CropRect): Promise<Buffer> {
  const scale = Math.min(1, PIN_PICTURE_MAX_SIDE / Math.max(region.width, region.height))
  const w = Math.max(1, Math.round(region.width * scale))
  const h = Math.max(1, Math.round(region.height * scale))
  const canvas = lib.createCanvas(w, h)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(picture, region.x, region.y, region.width, region.height, 0, 0, w, h)
  return canvas.encode('png')
}

/**
 * Every pin of the image `item` names on `board` in the Yuriful folder `folder`: its id, its words,
 * whether the crop has cut it away, and its region of the original picture as a PNG, in the order
 * the pins are stored. Gives none for an item that is not an image or has no pins, for a board or
 * item that cannot be found, and for a picture that is missing or cannot be decoded. Writes nothing.
 */
export async function pinPictures(folder: string, board: string, item: string): Promise<PinPicture[]> {
  try {
    const root = checkFolder(folder)
    const found = await imageNamed(root, board, item)
    const pins = found?.image.pins ?? []
    if (!found || pins.length === 0) return []
    const { image, doc } = found

    const bytes = await pictureBytes(root, doc, image.assetId)
    if (!bytes) return []
    const header = imageInfo(bytes)
    if (header && header.width * header.height > PIN_SOURCE_MAX_PIXELS) return []
    const lib = canvasLib()
    const picture = await lib.loadImage(bytes)
    if (!(picture.width > 0 && picture.height > 0)) return []

    // Pins are stored in the pixels the tab saw (its sizes when it wrote them); the decoder's may differ, as for an SVG.
    const sourceW = image.sourceWidth ?? header?.width ?? picture.width
    const sourceH = image.sourceHeight ?? header?.height ?? picture.height
    const sx = picture.width / sourceW
    const sy = picture.height / sourceH

    const out: PinPicture[] = []
    for (const pin of pins) {
      const inSource = clamped(pin.region, sourceW, sourceH)
      if (!inSource) continue
      const region = { x: inSource.x * sx, y: inSource.y * sy, width: inSource.width * sx, height: inSource.height * sy }
      const png = await cut(lib, picture, region)
      out.push({ id: pin.id, words: pin.words, outside: pinAnchor(image, pin.region).outside, data: png.toString('base64'), mimeType: 'image/png' })
    }
    return out
  } catch {
    return []
  }
}
