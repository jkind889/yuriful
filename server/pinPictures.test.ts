// @vitest-environment node
/// <reference types="node" />
/**
 * The pictures of an image's pins for `read_item` (agent canvas Slice 10, rule 71 and R1):
 * `server/pinPictures.ts`. Every test uses its own temporary folder and removes it afterwards.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { afterEach, describe, expect, it } from 'vitest'
import { makeDoc, makeImage, makeText } from '../src/model/reading/reading.testkit.ts'
import type { ImageRecord } from '../src/model/types.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import { PIN_PICTURE_MAX_SIDE, pinPictures } from './pinPictures.ts'
import { createTempDir, removeDirQuietly, snapshotFolderWithMtimes, writeVaultAsset, writeVaultBoard } from './readingCommand.testkit.ts'

const RED = [255, 0, 0, 255]
const BLUE = [0, 0, 255, 255]

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) removeDirQuietly(d)
})

/** A `width` by `height` picture, its left half red and its right half blue. */
async function halves(width: number, height: number, format: 'png' | 'jpeg' = 'png'): Promise<Buffer> {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'rgb(255,0,0)'
  ctx.fillRect(0, 0, width / 2, height)
  ctx.fillStyle = 'rgb(0,0,255)'
  ctx.fillRect(width / 2, 0, width / 2, height)
  return format === 'png' ? canvas.encode('png') : canvas.encode('jpeg', 100)
}

/** A JPEG whose EXIF orientation is 6 (shown turned a quarter clockwise). */
function withOrientation6(jpeg: Buffer): Buffer {
  const t = Buffer.alloc(26)
  t.write('II', 0, 'latin1')
  t.writeUInt16LE(42, 2)
  t.writeUInt32LE(8, 4)
  t.writeUInt16LE(1, 8)
  t.writeUInt16LE(0x0112, 10)
  t.writeUInt16LE(3, 12)
  t.writeUInt32LE(1, 14)
  t.writeUInt16LE(6, 18)
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t])
  const segment = Buffer.from([0xff, 0xe1, 0, 0])
  segment.writeUInt16BE(payload.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), segment, payload, jpeg.subarray(2)])
}

/** A Yuriful folder with one board, `board.board.jsonl` titled "Pins", holding `objects`; `picture` is stored as image `asset-img`'s file. */
function vault(objects: ReturnType<typeof makeDoc>['objects'], picture: Buffer | null, ext = 'png'): string {
  const dir = createTempDir('yuriful-pins-')
  dirs.push(dir)
  writeVaultBoard(dir, 'board.board.jsonl', makeDoc({ title: 'Pins', objects }))
  if (picture) writeVaultAsset(dir, imageFileName({ id: 'asset-img', name: `pic.${ext}`, type: ext === 'png' ? 'image/png' : 'image/jpeg' }), picture)
  return dir
}

const pinned = (patch: Partial<ImageRecord> = {}): ImageRecord =>
  makeImage('img', {
    assetId: 'asset-img',
    code: 'P4',
    sourceWidth: 200,
    sourceHeight: 100,
    pins: [
      { id: 'pin-red', words: 'this red', region: { x: 10, y: 10, width: 40, height: 40 } },
      { id: 'pin-blue', words: 'that blue', region: { x: 150, y: 20, width: 30, height: 30 } },
    ],
    ...patch,
  })

/** The size of a PNG and the colour at its centre. */
async function look(data: string): Promise<{ width: number; height: number; centre: number[]; png: boolean }> {
  const bytes = Buffer.from(data, 'base64')
  const picture = await loadImage(bytes)
  const canvas = createCanvas(picture.width, picture.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(picture, 0, 0)
  const centre = [...ctx.getImageData(Math.floor(picture.width / 2), Math.floor(picture.height / 2), 1, 1).data]
  return { width: picture.width, height: picture.height, centre, png: bytes.subarray(1, 4).toString('latin1') === 'PNG' }
}

describe('pinPictures', () => {
  it('gives each pin of an image as a PNG of its region, with its words, in stored order', async () => {
    const dir = vault([pinned()], await halves(200, 100))
    const got = await pinPictures(dir, 'Pins', 'img')
    expect(got.map(({ id, words, outside, mimeType }) => ({ id, words, outside, mimeType }))).toEqual([
      { id: 'pin-red', words: 'this red', outside: false, mimeType: 'image/png' },
      { id: 'pin-blue', words: 'that blue', outside: false, mimeType: 'image/png' },
    ])
    expect(await look(got[0]!.data)).toEqual({ width: 40, height: 40, centre: RED, png: true })
    expect(await look(got[1]!.data)).toEqual({ width: 30, height: 30, centre: BLUE, png: true })
  })

  it('finds the image as read does: by id, anchor id, label code in any case, and the board by file name', async () => {
    const dir = vault([pinned()], await halves(200, 100))
    for (const [board, item] of [['Pins', '^img'], ['Pins', 'p4'], ['board.board.jsonl', 'P4'], ['board', 'img']]) {
      expect((await pinPictures(dir, board!, item!)).map((p) => p.id), `${board} ${item}`).toEqual(['pin-red', 'pin-blue'])
    }
  })

  it('cuts from the original picture whatever the crop, and marks a pin the crop has cut away as outside (R1)', async () => {
    const dir = vault([pinned({ crop: { x: 0, y: 0, width: 100, height: 100 } })], await halves(200, 100))
    const got = await pinPictures(dir, 'Pins', 'img')
    expect(got.map((p) => [p.id, p.outside])).toEqual([['pin-red', false], ['pin-blue', true]])
    expect(await look(got[1]!.data)).toEqual({ width: 30, height: 30, centre: BLUE, png: true })
  })

  it('gives nothing for a card that is not an image, an image with no pins, and an item or board not found', async () => {
    const dir = vault([pinned(), makeImage('bare', { assetId: 'asset-img' }), makeImage('empty', { assetId: 'asset-img', pins: [] }), makeText('note', 'words')], await halves(200, 100))
    expect(await pinPictures(dir, 'Pins', 'note')).toEqual([])
    expect(await pinPictures(dir, 'Pins', 'bare')).toEqual([])
    expect(await pinPictures(dir, 'Pins', 'empty')).toEqual([])
    expect(await pinPictures(dir, 'Pins', 'nothing')).toEqual([])
    expect(await pinPictures(dir, 'Other', 'img')).toEqual([])
    expect(await pinPictures(`${dir}-missing`, 'Pins', 'img')).toEqual([])
  })

  it('gives nothing, without an error or a write, for a missing or broken picture', async () => {
    const missing = vault([pinned()], null)
    const broken = vault([pinned()], Buffer.from('\x89PNG\r\n\x1a\n not really a picture'))
    for (const dir of [missing, broken]) {
      const before = snapshotFolderWithMtimes(dir)
      expect(await pinPictures(dir, 'Pins', 'img')).toEqual([])
      expect(snapshotFolderWithMtimes(dir)).toBe(before)
    }
  })

  it('writes nothing when it gives pictures', async () => {
    const dir = vault([pinned()], await halves(200, 100))
    const before = snapshotFolderWithMtimes(dir)
    expect(await pinPictures(dir, 'Pins', 'img')).toHaveLength(2)
    expect(snapshotFolderWithMtimes(dir)).toBe(before)
  })

  it('scales a large region down to the longest side allowed, keeping its shape', async () => {
    const image = pinned({ sourceWidth: 3000, sourceHeight: 200, pins: [{ id: 'wide', words: 'all of it', region: { x: 0, y: 0, width: 3000, height: 200 } }] })
    const dir = vault([image], await halves(3000, 200))
    const [got] = await pinPictures(dir, 'Pins', 'img')
    const seen = await look(got!.data)
    expect([seen.width, seen.height]).toEqual([PIN_PICTURE_MAX_SIDE, Math.round((200 * PIN_PICTURE_MAX_SIDE) / 3000)])
  })

  it('reads a region in the sizes the tab stored, when the decoded picture differs', async () => {
    const image = pinned({ sourceWidth: 400, sourceHeight: 200, pins: [{ id: 'b', words: 'blue', region: { x: 300, y: 40, width: 60, height: 60 } }] })
    const dir = vault([image], await halves(200, 100))
    const [got] = await pinPictures(dir, 'Pins', 'img')
    expect(await look(got!.data)).toEqual({ width: 30, height: 30, centre: BLUE, png: true })
  })

  it('reads a turned JPEG the way the tab shows it', async () => {
    // 40 by 20, red then blue, shown turned a quarter clockwise: 20 by 40, red on top.
    const image = pinned({ sourceWidth: 20, sourceHeight: 40, pins: [{ id: 'top', words: 'top', region: { x: 2, y: 2, width: 16, height: 16 } }, { id: 'bottom', words: 'bottom', region: { x: 2, y: 22, width: 16, height: 16 } }] })
    const dir = vault([image], withOrientation6(await halves(40, 20, 'jpeg')), 'jpg')
    const got = await pinPictures(dir, 'Pins', 'img')
    const [top, bottom] = await Promise.all(got.map((p) => look(p.data)))
    expect(top!.centre[0]).toBeGreaterThan(200)
    expect(top!.centre[2]).toBeLessThan(60)
    expect(bottom!.centre[2]).toBeGreaterThan(200)
    expect(bottom!.centre[0]).toBeLessThan(60)
  })

  it('keeps the part of a region inside the picture and leaves out a region wholly off it', async () => {
    const image = pinned({ pins: [{ id: 'edge', words: 'edge', region: { x: 180, y: 80, width: 40, height: 40 } }, { id: 'off', words: 'off', region: { x: 300, y: 300, width: 10, height: 10 } }] })
    const dir = vault([image], await halves(200, 100))
    const got = await pinPictures(dir, 'Pins', 'img')
    expect(got.map((p) => p.id)).toEqual(['edge'])
    expect(await look(got[0]!.data)).toEqual({ width: 20, height: 20, centre: BLUE, png: true })
  })
})
