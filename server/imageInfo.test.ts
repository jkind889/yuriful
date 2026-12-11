// @vitest-environment node
/// <reference types="node" />
/**
 * The image header reader the proposal tools and routes use to learn an image's kind and pixel size
 * (agent canvas Slice 7, Step 7b, T23): every kind the editor imports, and what is not an image.
 */
import { describe, expect, it } from 'vitest'
import { imageInfo } from './imageInfo.ts'
import { makeGif, makePng, makeWebp } from './proposals.testkit.ts'

function jpeg(width: number, height: number, { exifBytes = 0, exif }: { exifBytes?: number; exif?: Buffer } = {}): Buffer {
  const app1Body = exif ?? (exifBytes > 0 ? Buffer.alloc(exifBytes, 0x41) : null)
  const app1 = app1Body ? Buffer.concat([Buffer.from([0xff, 0xe1]), u16(app1Body.length + 2), app1Body]) : Buffer.alloc(0)
  const dqt = Buffer.concat([Buffer.from([0xff, 0xdb]), u16(67), Buffer.alloc(65)])
  const sof = Buffer.concat([Buffer.from([0xff, 0xc2]), u16(17), Buffer.from([8]), u16(height), u16(width), Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, dqt, sof, Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])])
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2)
  b.writeUInt16BE(n)
  return b
}

/**
 * An APP1 "Exif" block whose first directory holds an image width tag and then the orientation, in
 * either byte order, as a camera writes it. `tiff` replaces what follows "Exif\0\0".
 */
function exifBlock(orientation: number, order: 'II' | 'MM'): Buffer {
  const le = order === 'II'
  const t = Buffer.alloc(8 + 2 + 2 * 12 + 4)
  t.write(order, 0, 'latin1')
  const w16 = (v: number, at: number) => (le ? t.writeUInt16LE(v, at) : t.writeUInt16BE(v, at))
  const w32 = (v: number, at: number) => (le ? t.writeUInt32LE(v, at) : t.writeUInt32BE(v, at))
  w16(42, 2)
  w32(8, 4)
  w16(2, 8)
  // ImageWidth (0x0100), LONG, 1: 4000.
  w16(0x0100, 10)
  w16(4, 12)
  w32(1, 14)
  w32(4000, 18)
  // Orientation (0x0112), SHORT, 1.
  w16(0x0112, 22)
  w16(3, 24)
  w32(1, 26)
  w16(orientation, 30)
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t])
}

function bmp(width: number, height: number): Buffer {
  const b = Buffer.alloc(54)
  b.write('BM', 0, 'latin1')
  b.writeUInt32LE(54, 2)
  b.writeUInt32LE(40, 14)
  b.writeInt32LE(width, 18)
  b.writeInt32LE(height, 22)
  return b
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + body.length)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}

function avif(width: number, height: number): Buffer {
  const ispe = (w: number, h: number) => {
    const b = Buffer.alloc(12)
    b.writeUInt32BE(w, 4)
    b.writeUInt32BE(h, 8)
    return box('ispe', b)
  }
  const ftyp = box('ftyp', Buffer.from('avif\0\0\0\0mif1avif', 'latin1'))
  // A thumbnail's extent first, the image's own second: the larger is the picture's.
  const meta = box('meta', Buffer.alloc(4), box('iprp', box('ipco', ispe(64, 48), ispe(width, height))))
  return Buffer.concat([ftyp, meta])
}

describe('imageInfo reads the kind and pixel size of every kind the editor imports', () => {
  it('PNG, WebP and GIF from real files', () => {
    expect(imageInfo(makePng(320, 240))).toEqual({ type: 'image/png', width: 320, height: 240 })
    expect(imageInfo(makeWebp(160, 120))).toEqual({ type: 'image/webp', width: 160, height: 120 })
    expect(imageInfo(makeGif(33, 21))).toEqual({ type: 'image/gif', width: 33, height: 21 })
  })

  it('JPEG, also when its frame header comes after large metadata', () => {
    expect(imageInfo(jpeg(1920, 1080))).toEqual({ type: 'image/jpeg', width: 1920, height: 1080 })
    expect(imageInfo(jpeg(400, 300, { exifBytes: 60_000 }))).toEqual({ type: 'image/jpeg', width: 400, height: 300 })
  })

  it('JPEG with an EXIF orientation: turned a quarter (5 to 8), its width and height are swapped, as the editor imports it, in either byte order', () => {
    for (const order of ['II', 'MM'] as const) {
      for (const [orientation, size] of [
        [1, { width: 4000, height: 3000 }],
        [3, { width: 4000, height: 3000 }],
        [6, { width: 3000, height: 4000 }],
        [8, { width: 3000, height: 4000 }],
      ] as const) {
        expect(imageInfo(jpeg(4000, 3000, { exif: exifBlock(orientation, order) })), `${order} orientation ${orientation}`).toEqual({ type: 'image/jpeg', ...size })
      }
    }
  })

  it('JPEG with no EXIF, a damaged EXIF block or an orientation outside 1 to 8 keeps its frame sizes and is never refused for it', () => {
    const good = exifBlock(6, 'MM')
    const damaged: [string, Buffer][] = [
      ['no orientation tag', Buffer.from('Exif\0\0MM\0\x2a\0\0\0\x08\0\0', 'latin1')],
      ['an unknown byte order', Buffer.concat([Buffer.from('Exif\0\0XX', 'latin1'), good.subarray(8)])],
      ['a wrong TIFF number', Buffer.concat([good.subarray(0, 8), Buffer.from([0, 43]), good.subarray(10)])],
      ['a directory past its end', Buffer.concat([good.subarray(0, 10), Buffer.from([0, 0, 0x7f, 0xff]), good.subarray(14)])],
      ['a directory cut short', good.subarray(0, 30)],
      ['only the word Exif', Buffer.from('Exif\0\0', 'latin1')],
      ['orientation 0', exifBlock(0, 'II')],
      ['orientation 9', exifBlock(9, 'MM')],
      ['orientation 300', exifBlock(300, 'II')],
    ]
    expect(imageInfo(jpeg(4000, 3000)), 'no EXIF').toEqual({ type: 'image/jpeg', width: 4000, height: 3000 })
    for (const [label, exif] of damaged) {
      expect(imageInfo(jpeg(4000, 3000, { exif })), label).toEqual({ type: 'image/jpeg', width: 4000, height: 3000 })
    }
  })

  it('BMP, including one stored bottom-up or top-down', () => {
    expect(imageInfo(bmp(640, 480))).toEqual({ type: 'image/bmp', width: 640, height: 480 })
    expect(imageInfo(bmp(640, -480))).toEqual({ type: 'image/bmp', width: 640, height: 480 })
  })

  it('AVIF by its largest extent', () => {
    expect(imageInfo(avif(1200, 800))).toEqual({ type: 'image/avif', width: 1200, height: 800 })
  })

  it('SVG by its width and height in pixels, else its viewBox, after a declaration and comments', () => {
    expect(imageInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"></svg>'))).toEqual({ type: 'image/svg+xml', width: 200, height: 100 })
    expect(imageInfo(Buffer.from('<?xml version="1.0"?>\n<!-- drawn -->\n<svg viewBox="0 0 300 150" xmlns="http://www.w3.org/2000/svg"/>'))).toEqual({ type: 'image/svg+xml', width: 300, height: 150 })
    expect(imageInfo(Buffer.from("<svg width='50px' viewBox='0 0 100 40'></svg>"))).toEqual({ type: 'image/svg+xml', width: 50, height: 20 })
    expect(imageInfo(Buffer.from('<svg width="100%" height="100%" viewBox="0 0 64 32"></svg>'))).toEqual({ type: 'image/svg+xml', width: 64, height: 32 })
  })

  it('SVG sized in CSS absolute units, at 96 pixels to the inch, with no viewBox', () => {
    const svg = (w: string, h: string) => imageInfo(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"></svg>`))
    expect(svg('120px', '80px')).toEqual({ type: 'image/svg+xml', width: 120, height: 80 })
    expect(svg('2in', '1.5in')).toEqual({ type: 'image/svg+xml', width: 192, height: 144 })
    expect(svg('2.54cm', '5.08cm')).toEqual({ type: 'image/svg+xml', width: 96, height: 192 })
    expect(svg('25.4mm', '12.7mm')).toEqual({ type: 'image/svg+xml', width: 96, height: 48 })
    expect(svg('101.6Q', '50.8q')).toEqual({ type: 'image/svg+xml', width: 96, height: 48 })
    expect(svg('72pt', '36pt')).toEqual({ type: 'image/svg+xml', width: 96, height: 48 })
    expect(svg('6pc', '3PC')).toEqual({ type: 'image/svg+xml', width: 96, height: 48 })
  })

  it('SVG from Inkscape: its width and height in millimetres decide, as a browser reports it, whatever its viewBox', () => {
    expect(imageInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297"></svg>'))).toEqual({ type: 'image/svg+xml', width: 794, height: 1123 })
  })

  it('SVG sized in percentages or font-relative units: the viewBox decides, or it is refused', () => {
    for (const unit of ['%', 'em', 'ex', 'rem', 'ch', 'vw']) {
      expect(imageInfo(Buffer.from(`<svg width="10${unit}" height="20${unit}" viewBox="0 0 64 32"></svg>`)), unit).toEqual({ type: 'image/svg+xml', width: 64, height: 32 })
      expect(imageInfo(Buffer.from(`<svg width="10${unit}" height="20${unit}"></svg>`)), unit).toBeNull()
    }
  })

  it('refuses what is not an image, or an image whose size cannot be read', () => {
    for (const bytes of [
      Buffer.from('just plain text\n'),
      Buffer.from('not actually a png\n'),
      Buffer.alloc(0),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      Buffer.from('<html><svg width="10" height="10"></svg></html>'),
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      makePng(0, 10),
      Buffer.from('GIF89a'),
    ]) {
      expect(imageInfo(bytes), JSON.stringify(bytes.toString('latin1').slice(0, 30))).toBeNull()
    }
  })
})
