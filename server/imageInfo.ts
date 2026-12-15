/// <reference types="node" />
/**
 * The kind and pixel size of an image the editor can import, read from the start of its bytes (agent
 * canvas Slice 7, Step 7b: an agent's image is checked before it is uploaded, and the server reads the
 * size of what was stored rather than trusting what it is told; rules A4, T4, T23). Node only. Reads
 * nothing but the bytes it is given.
 *
 * The kinds are the ones `vaultNames.ts` names: PNG (an animated PNG is a PNG), JPEG, GIF, WebP, AVIF,
 * SVG and BMP. A file is judged by its bytes, never by its name.
 */
import { pictureInfo } from './previews.ts'

export interface ImageInfo {
  type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif' | 'image/svg+xml' | 'image/bmp'
  width: number
  height: number
}

/** How much of a file is enough to find its size in: a JPEG's frame header can sit after large metadata. */
export const IMAGE_HEAD_BYTES = 4 * 1024 * 1024

const sized = (type: ImageInfo['type'], width: number, height: number): ImageInfo | null =>
  Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { type, width, height } : null

/**
 * The orientation (1 to 8) an APP1 block's EXIF data gives, from the first directory's tag 0x0112, in
 * either byte order; null for a block that is not EXIF, is damaged, or names no orientation in 1 to 8.
 */
function exifOrientation(block: Buffer): number | null {
  if (block.length < 14 || block.toString('latin1', 0, 6) !== 'Exif\0\0') return null
  const t = block.subarray(6)
  const order = t.toString('latin1', 0, 2)
  if (order !== 'II' && order !== 'MM') return null
  const u16 = (at: number) => (order === 'II' ? t.readUInt16LE(at) : t.readUInt16BE(at))
  const u32 = (at: number) => (order === 'II' ? t.readUInt32LE(at) : t.readUInt32BE(at))
  if (u16(2) !== 42) return null
  const dir = u32(4)
  if (dir < 8 || dir + 2 > t.length) return null
  const count = u16(dir)
  for (let i = 0; i < count; i++) {
    const entry = dir + 2 + i * 12
    if (entry + 12 > t.length) return null
    if (u16(entry) !== 0x0112) continue
    // A SHORT (3), one of it, held in the entry itself.
    if (u16(entry + 2) !== 3 || u32(entry + 4) !== 1) return null
    const value = u16(entry + 8)
    return value >= 1 && value <= 8 ? value : null
  }
  return null
}

/** JPEG: the frame header's size, turned as the editor imports it: EXIF orientations 5 to 8 swap width and height. */
function jpegInfo(b: Buffer): ImageInfo | null {
  let at = 2
  let orientation: number | null = null
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null
    const marker = b[at + 1]!
    if (marker === 0xff) {
      at += 1 // fill byte
      continue
    }
    // Markers with no length: start of image, restarts, TEM.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2
      continue
    }
    if (marker === 0xd9 || marker === 0xda) return null // end of image or start of scan before any frame header
    const length = b.readUInt16BE(at + 2)
    if (length < 2) return null
    // SOF0 to SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > b.length) return null
      const [width, height] = [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)]
      return orientation !== null && orientation >= 5 ? sized('image/jpeg', height, width) : sized('image/jpeg', width, height)
    }
    // APP1: the first EXIF block that names an orientation gives it.
    if (marker === 0xe1 && orientation === null) orientation = exifOrientation(b.subarray(at + 4, Math.min(b.length, at + 2 + length)))
    at += 2 + length
  }
  return null
}

function bmpInfo(b: Buffer): ImageInfo | null {
  if (b.length < 26) return null
  const header = b.readUInt32LE(14)
  if (header === 12) return sized('image/bmp', b.readUInt16LE(18), b.readUInt16LE(20))
  if (header < 40 || b.length < 26) return null
  return sized('image/bmp', Math.abs(b.readInt32LE(18)), Math.abs(b.readInt32LE(22)))
}

/** AVIF: an ISO media file whose brands name AVIF; its size is the largest `ispe` (image spatial extent) property. */
function avifInfo(b: Buffer): ImageInfo | null {
  if (b.length < 16 || b.toString('latin1', 4, 8) !== 'ftyp') return null
  const ftypSize = b.readUInt32BE(0)
  const brands = b.toString('latin1', 8, Math.min(b.length, Math.max(16, ftypSize)))
  if (!/avi[fs]/.test(brands)) return null
  let best: ImageInfo | null = null
  for (let at = b.indexOf('ispe', 0, 'latin1'); at >= 4 && at + 16 <= b.length; at = b.indexOf('ispe', at + 4, 'latin1')) {
    const found = sized('image/avif', b.readUInt32BE(at + 8), b.readUInt32BE(at + 12))
    if (found && (!best || found.width * found.height > best.width * best.height)) best = found
  }
  return best
}

/** Pixels in one of each CSS absolute unit, at 96 pixels to the inch. */
const PIXELS_IN: Readonly<Record<string, number>> = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 25.4 / 4, pt: 96 / 72, pc: 16 }

/** A length in an SVG's `width` or `height` in pixels: a number, alone or in a CSS absolute unit; NaN for anything else (a percentage, a font-relative unit). */
const svgLength = (value: string | undefined): number => {
  const m = value === undefined ? null : /^\s*([0-9]*\.?[0-9]+(?:e[-+]?[0-9]+)?)\s*(px|in|cm|mm|q|pt|pc)?\s*$/i.exec(value)
  return m ? Number(m[1]) * PIXELS_IN[(m[2] ?? 'px').toLowerCase()]! : NaN
}

/** SVG: the root `<svg>` element's `width` and `height` in pixels, else its `viewBox`'s. */
function svgInfo(b: Buffer): ImageInfo | null {
  const text = b.subarray(0, 64 * 1024).toString('utf8').replace(/^\uFEFF/, '')
  // Before the root element: white space, an XML declaration, comments, a doctype, processing instructions.
  const lead = /^(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>)*/i.exec(text)
  const rest = text.slice(lead ? lead[0].length : 0)
  const root = /^<svg(?=[\s>/])([^>]*)>/i.exec(rest)
  if (!root) return null
  const attrs = new Map<string, string>()
  for (const m of root[1]!.matchAll(/([A-Za-z_:][-A-Za-z0-9_.:]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs.set(m[1]!, m[2] ?? m[3] ?? '')
  let width = svgLength(attrs.get('width'))
  let height = svgLength(attrs.get('height'))
  const box = (attrs.get('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const boxFits = box.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0
  if (boxFits) {
    const [, , bw, bh] = box as [number, number, number, number]
    if (!(width > 0) && !(height > 0)) [width, height] = [bw, bh]
    else if (!(width > 0)) width = (height * bw) / bh
    else if (!(height > 0)) height = (width * bh) / bw
  }
  return sized('image/svg+xml', Math.max(1, Math.round(width)), Math.max(1, Math.round(height)))
}

/** The kind and pixel size of an image the editor imports, read from its first bytes; null for anything else. */
export function imageInfo(bytes: Uint8Array): ImageInfo | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const picture = pictureInfo(b)
  if (picture) return picture
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpegInfo(b)
  if (b.length >= 10 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return sized('image/gif', b.readUInt16LE(6), b.readUInt16LE(8))
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return bmpInfo(b)
  return avifInfo(b) ?? svgInfo(b)
}
