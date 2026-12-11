// @vitest-environment node
/// <reference types="node" />
/**
 * The image header reader the proposal tools and routes use to learn an image's kind and pixel size
 * (agent canvas Slice 7, Step 7b, T23): every kind the editor imports, and what is not an image.
 */
import { describe, expect, it } from 'vitest'
import { imageInfo } from './imageInfo.ts'
import { makeGif, makePng, makeWebp } from './proposals.testkit.ts'

function jpeg(width: number, height: number, { exifBytes = 0 } = {}): Buffer {
  const app1 = exifBytes > 0 ? Buffer.concat([Buffer.from([0xff, 0xe1]), u16(exifBytes + 2), Buffer.alloc(exifBytes, 0x41)]) : Buffer.alloc(0)
  const dqt = Buffer.concat([Buffer.from([0xff, 0xdb]), u16(67), Buffer.alloc(65)])
  const sof = Buffer.concat([Buffer.from([0xff, 0xc2]), u16(17), Buffer.from([8]), u16(height), u16(width), Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, dqt, sof, Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])])
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2)
  b.writeUInt16BE(n)
  return b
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
