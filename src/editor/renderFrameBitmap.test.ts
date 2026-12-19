import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FrameRecord, ImageRecord, Scene } from '../model/types.ts'
import {
  LABEL_PILL,
  PROSE_CSS,
  canvasToWebpBlob,
  cropInPicture,
  decodePreviewImage,
  decodeRegionImages,
  drawItemLabels,
  drawPicture,
  labelPillRect,
  overlapsFrame,
  pictureBox,
  regionBitmapSize,
  renderFrameToCanvas,
  renderSceneRegionToCanvas,
} from './renderFrameBitmap.ts'
import type { PictureBox, ScaledPicture } from './renderFrameBitmap.ts'

/** The corners of a box at (left, top), `width` × `height`, turned by `angle` degrees about its top-left. */
const box = (left: number, top: number, width: number, height: number, angle = 0) => {
  const r = (angle * Math.PI) / 180
  return [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => ({ x: left + x! * Math.cos(r) - y! * Math.sin(r), y: top + x! * Math.sin(r) + y! * Math.cos(r) }))
}
const frame = { left: 100, top: 100, width: 200, height: 100 }

describe('overlapsFrame: what a frame preview draws', () => {
  it('draws a box inside, across an edge, around the frame or touching it; not one beside it', () => {
    expect(overlapsFrame(box(150, 120, 20, 20), frame)).toBe(true)
    expect(overlapsFrame(box(280, 190, 50, 50), frame)).toBe(true)
    expect(overlapsFrame(box(0, 0, 500, 500), frame)).toBe(true) // contains the frame: no corner inside it
    expect(overlapsFrame(box(300, 150, 10, 10), frame)).toBe(true) // touching the right edge
    expect(overlapsFrame(box(301, 150, 10, 10), frame)).toBe(false)
    expect(overlapsFrame(box(150, 10, 20, 80), frame)).toBe(false)
    expect(overlapsFrame(box(2000, 2000, 20, 20), frame)).toBe(false)
  })

  it('a turned box is judged by its own sides, not its bounding box', () => {
    // Turned 45° just beyond the frame's top-right corner: its bounding box overlaps the frame, the box does not.
    const near = box(330, 27.6, 60, 60, 45)
    const xs = near.map((p) => p.x)
    const ys = near.map((p) => p.y)
    expect(Math.min(...xs) < 300 && Math.max(...ys) > 100).toBe(true)
    expect(overlapsFrame(near, frame)).toBe(false)
    expect(overlapsFrame(box(310, 27.6, 60, 60, 45), frame)).toBe(true)
  })
})

// ---- Slice 6, step 6b: rules L5 and L6 (docs/agent-canvas-slice-6-plan.md; Spike 0 S4 and S5) ----

/** A 2D context that records what is drawn; text is 7 px per character. */
function recordingContext() {
  const calls: Array<{ op: string; args: unknown[]; fillStyle?: unknown; font?: string }> = []
  const ctx: Record<string, unknown> = { fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, textAlign: 'start', textBaseline: 'alphabetic' }
  for (const op of ['save', 'restore', 'setTransform', 'translate', 'rotate', 'scale', 'fillRect', 'strokeRect', 'beginPath', 'rect', 'roundRect', 'fill', 'stroke', 'fillText', 'drawImage']) {
    ctx[op] = (...args: unknown[]) => void calls.push({ op, args, fillStyle: ctx.fillStyle, font: ctx.font as string })
  }
  ctx.measureText = (text: string) => ({ width: text.length * 7 })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

const rect = (left: number, top: number, right = left + 40, bottom = top + 30) => ({ left, top, right, bottom })
const labelBox = (code: string | undefined, left: number, top: number): PictureBox => ({ id: `id-${code ?? 'none'}`, ...(code !== undefined && { code }), kind: 'image', rect: rect(left, top) })

describe('L6: label pills are fixed size and never cut off at the picture’s edge', () => {
  it('sits at the box’s top-left, the same pixel size at every picture width', () => {
    for (const width of [256, 1024, 2048]) {
      expect(labelPillRect({ left: 100, top: 60 }, 14, { width, height: width })).toEqual({ left: 100, top: 60, width: 14 + 2 * LABEL_PILL.padX, height: LABEL_PILL.height })
    }
  })

  it('moves inside the picture when its box starts beyond any edge, at 256 px too', () => {
    const canvas = { width: 256, height: 144 }
    const cases: Array<[{ left: number; top: number }, { left: number; top: number }]> = [
      [{ left: -50, top: -20 }, { left: 2, top: 2 }],
      [{ left: 0, top: 0 }, { left: 2, top: 2 }],
      [{ left: 250, top: 140 }, { left: 256 - 24 - 2, top: 144 - 18 - 2 }],
      [{ left: 9999, top: 30 }, { left: 256 - 24 - 2, top: 30 }],
      [{ left: 40, top: 9999 }, { left: 40, top: 144 - 18 - 2 }],
    ]
    for (const [at, want] of cases) {
      const pill = labelPillRect(at, 14, canvas)
      expect({ left: pill.left, top: pill.top }, JSON.stringify(at)).toEqual(want)
      expect(pill.left >= 2 && pill.left + pill.width <= canvas.width - 2).toBe(true)
      expect(pill.top >= 2 && pill.top + pill.height <= canvas.height - 2).toBe(true)
    }
  })

  it('draws each code as a dark pill with bold white 13 px text, in picture pixels, and skips boxes without a code', () => {
    const { ctx, calls } = recordingContext()
    const canvas = { width: 256, height: 160 }
    drawItemLabels(ctx, [labelBox('K4', 10, 10), labelBox(undefined, 50, 50), labelBox('B2', 300, 200)], canvas)
    expect(calls.find((c) => c.op === 'setTransform')?.args).toEqual([1, 0, 0, 1, 0, 0])
    const texts = calls.filter((c) => c.op === 'fillText')
    expect(texts.map((c) => c.args[0])).toEqual(['K4', 'B2'])
    for (const t of texts) {
      expect(t.fillStyle).toBe('#ffffff')
      expect(t.font).toMatch(/^bold 13px /)
    }
    const pills = calls.filter((c) => c.op === 'roundRect')
    expect(pills).toHaveLength(2)
    for (const p of pills) {
      const [x, y, w, h] = p.args as number[]
      expect(x! >= 2 && x! + w! <= canvas.width - 2 && y! >= 2 && y! + h! <= canvas.height - 2).toBe(true)
    }
    expect(calls.filter((c) => c.op === 'fill').every((c) => c.fillStyle === LABEL_PILL.background)).toBe(true)
    expect(calls.at(-1)?.op).toBe('restore')
  })
})

describe('L5: a picture decoded at another size draws the same crop', () => {
  const picture = (sourceWidth: number, sourceHeight: number, width: number, height: number): ScaledPicture => ({ image: { id: 'bitmap' } as unknown as CanvasImageSource, width, height, sourceWidth, sourceHeight })
  const image = (patch: Partial<ImageRecord> = {}): ImageRecord => ({ type: 'image', id: 'im', assetId: 'a', left: 0, top: 0, angle: 0, scaleX: 0.5, scaleY: 0.5, ...patch })

  it('maps a crop in original pixels onto the smaller bitmap, and keeps the displayed size', () => {
    const { crop, source } = cropInPicture({ crop: { x: 100, y: 50, width: 200, height: 100 } }, { width: 1000, height: 500 }, { width: 250, height: 125 })
    expect(crop).toEqual({ x: 100, y: 50, width: 200, height: 100 })
    expect(source).toEqual({ x: 25, y: 12.5, width: 50, height: 25 })

    const { ctx, calls } = recordingContext()
    drawPicture(ctx, image({ crop: { x: 100, y: 50, width: 200, height: 100 } }), picture(1000, 500, 250, 125))
    expect(calls.find((c) => c.op === 'scale')?.args).toEqual([0.5, 0.5])
    expect(calls.find((c) => c.op === 'drawImage')?.args.slice(1)).toEqual([25, 12.5, 50, 25, 0, 0, 200, 100])
  })

  it('a crop past the original is clamped first, as on the canvas; no crop draws the whole bitmap', () => {
    expect(cropInPicture({ crop: { x: 900, y: 0, width: 400, height: 500 } }, { width: 1000, height: 500 }, { width: 500, height: 250 }).source).toEqual({ x: 450, y: 0, width: 50, height: 250 })
    const { ctx, calls } = recordingContext()
    drawPicture(ctx, image(), picture(1000, 500, 100, 50))
    expect(calls.find((c) => c.op === 'drawImage')?.args.slice(1)).toEqual([0, 0, 100, 50, 0, 0, 1000, 500])
  })
})

describe('L5: decodePreviewImage decodes away from the page, or gives the page’s own image', () => {
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
  const fallback = { naturalWidth: 1000, naturalHeight: 500 } as HTMLImageElement
  afterEach(() => vi.unstubAllGlobals())

  it('asks for the picture’s size, never more than the original', async () => {
    const decode = vi.fn(async (_: Blob, o?: ImageBitmapOptions) => ({ width: o?.resizeWidth ?? 1000, height: o?.resizeHeight ?? 500, close() {} }))
    vi.stubGlobal('createImageBitmap', decode)
    const got = await decodePreviewImage(blob, { width: 1000, height: 500 }, { width: 249.2, height: 124.6 }, fallback)
    expect(decode.mock.calls[0]?.[1]).toMatchObject({ resizeWidth: 250, resizeHeight: 125 })
    expect(got).toMatchObject({ width: 250, height: 125, sourceWidth: 1000, sourceHeight: 500 })
    await decodePreviewImage(blob, { width: 1000, height: 500 }, { width: 3000, height: 1500 }, fallback)
    expect(decode.mock.calls[1]?.[1]).toBeUndefined()
  })

  it('falls back to the page’s image where createImageBitmap is missing or fails', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    expect(await decodePreviewImage(blob, { width: 1000, height: 500 }, { width: 100, height: 50 }, fallback)).toBe(fallback)
    vi.stubGlobal('createImageBitmap', vi.fn(async () => Promise.reject(new Error('cannot decode'))))
    expect(await decodePreviewImage(blob, { width: 1000, height: 500 }, { width: 100, height: 50 }, fallback)).toBe(fallback)
  })

  it('decodeRegionImages decodes each image in the region once, counts the ones with no bytes, and closes its bitmaps', async () => {
    const closed: string[] = []
    vi.stubGlobal('createImageBitmap', vi.fn(async (b: Blob, o?: ImageBitmapOptions) => ({ width: o?.resizeWidth ?? 10, height: o?.resizeHeight ?? 10, close: () => closed.push(b.type) })))
    const scene: Scene = {
      frames: [],
      objects: [
        { type: 'image', id: 'i1', assetId: 'a', left: 0, top: 0, angle: 0, scaleX: 0.5, scaleY: 0.5, sourceWidth: 400, sourceHeight: 200 },
        { type: 'image', id: 'i2', assetId: 'a', left: 50, top: 50, angle: 0, scaleX: 0.25, scaleY: 0.25, sourceWidth: 400, sourceHeight: 200 },
        { type: 'image', id: 'far', assetId: 'b', left: 5000, top: 5000, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 400, sourceHeight: 200 },
        { type: 'image', id: 'nobytes', assetId: 'c', left: 10, top: 10, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 40, sourceHeight: 20 },
      ],
    }
    const bytes = (id: string) => (id === 'c' ? undefined : new Blob([new Uint8Array([1])], { type: `image/${id}` }))
    const images = await decodeRegionImages(scene, rect(0, 0, 400, 300), 0.5, { getImage: () => undefined, bytes })
    expect(images.missing).toBe(1)
    expect(globalThis.createImageBitmap).toHaveBeenCalledTimes(1) // `a` once, at the larger of its two sizes; `b` is outside
    expect(images.getImage('a')).toMatchObject({ width: 100, height: 50, sourceWidth: 400, sourceHeight: 200 })
    images.close()
    expect(closed).toEqual(['image/a'])
  })
})

describe('L5: region pictures', () => {
  it('a region picture is 256 to 2048 px wide (1024 by default), in the region’s proportions', () => {
    expect(regionBitmapSize(rect(0, 0, 400, 300))).toEqual({ width: 1024, height: 768 })
    expect(regionBitmapSize(rect(0, 0, 400, 300), 100)).toEqual({ width: 256, height: 192 })
    expect(regionBitmapSize(rect(0, 0, 400, 300), 5000)).toEqual({ width: 2048, height: 1536 })
  })

  it('a turned item’s box in the picture is its upright bounding box, in picture pixels', () => {
    expect(pictureBox(box(110, 120, 20, 10), { left: 100, top: 100 }, { x: 2, y: 2 })).toEqual({ left: 20, top: 40, right: 60, bottom: 60 })
    const turned = pictureBox(box(200, 200, 100, 0.0001, 90), { left: 100, top: 100 }, { x: 1, y: 1 })
    expect(turned.left).toBeCloseTo(100 - 0.0001)
    expect(turned.bottom).toBeCloseTo(200)
  })

  describe('drawing (a recording 2D context)', () => {
    let recorded: ReturnType<typeof recordingContext>
    afterEach(() => vi.restoreAllMocks())
    const stubCanvas = () => {
      recorded = recordingContext()
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => recorded.ctx) as unknown as HTMLCanvasElement['getContext'])
    }
    const pic = (sourceWidth: number, sourceHeight: number, width: number, height: number): ScaledPicture => ({ image: { id: 'bitmap' } as unknown as CanvasImageSource, width, height, sourceWidth, sourceHeight })
    const frameA: FrameRecord = { id: 'fa', code: 'F3', name: 'A', left: 0, top: 0, width: 400, height: 200 }
    const scene: Scene = {
      frames: [frameA, { id: 'far', name: 'Far', left: 5000, top: 0, width: 10, height: 10 }],
      objects: [
        { type: 'image', id: 'i1', code: 'K4', assetId: 'a', left: 100, top: 50, angle: 0, scaleX: 0.5, scaleY: 0.5, crop: { x: 100, y: 50, width: 200, height: 100 } },
        { type: 'image', id: 'out', code: 'Q7', assetId: 'a', left: 900, top: 900, angle: 0, scaleX: 1, scaleY: 1 },
      ],
    }

    it('gives the box of each frame and item drawn, and draws the crop from the resized bitmap', async () => {
      stubCanvas()
      const getImage = () => pic(1000, 500, 250, 125)
      const { canvas, boxes } = await renderSceneRegionToCanvas(scene, rect(0, 0, 400, 200), { getImage, width: 800 })
      expect([canvas.width, canvas.height]).toEqual([800, 400])
      expect(boxes).toEqual([
        { id: 'fa', code: 'F3', kind: 'frame', rect: { left: 0, top: 0, right: 800, bottom: 400 } },
        { id: 'i1', code: 'K4', kind: 'image', rect: { left: 200, top: 100, right: 400, bottom: 200 } },
      ])
      const draws = recorded.calls.filter((c) => c.op === 'drawImage')
      expect(draws).toHaveLength(1)
      expect(draws[0]!.args.slice(1)).toEqual([25, 12.5, 50, 25, 0, 0, 200, 100])
      // The board's colour first, then the frame's paper and edge.
      expect(recorded.calls[0]).toMatchObject({ op: 'fillRect', args: [0, 0, 800, 400], fillStyle: '#f1f3f8' })
      expect(recorded.calls.some((c) => c.op === 'strokeRect')).toBe(true)
    })

    it('paints each frame over the board in stacking order with its own fill', async () => {
      stubCanvas()
      const frames = [{ ...frameA, fill: '#a4d1bc' }, { ...frameA, id: 'fb', fill: 'transparent' }]
      await renderSceneRegionToCanvas({ frames, objects: [] }, rect(0, 0, 400, 200), { getImage: () => undefined, width: 800 })
      expect(recorded.calls.filter((c) => c.op === 'fillRect').map((c) => c.fillStyle)).toEqual(['#f1f3f8', '#a4d1bc', 'transparent'])
    })

    it('renderFrameToCanvas keeps the frame tour’s picture: frame paper over the whole bitmap, no frame edge', async () => {
      stubCanvas()
      const canvas = await renderFrameToCanvas(scene, 'fa', { getImage: () => pic(1000, 500, 1000, 500), size: { width: 400, height: 200 } })
      expect([canvas.width, canvas.height]).toEqual([400, 200])
      expect(recorded.calls[0]).toMatchObject({ op: 'fillRect', args: [0, 0, 400, 200], fillStyle: '#ffffff' })
      expect(recorded.calls.some((c) => c.op === 'strokeRect')).toBe(false)
      expect(recorded.calls.filter((c) => c.op === 'drawImage').map((c) => c.args.slice(1))).toEqual([[100, 50, 200, 100, 0, 0, 200, 100]])
    })
  })
})

describe('L5: pictures are encoded with toBlob, as WebP at 0.8, never toDataURL', () => {
  it('asks for image/webp at 0.8 by default and rejects when the browser gives no blob', async () => {
    const asked: unknown[] = []
    const canvas = {
      toBlob: (done: (b: Blob | null) => void, type: string, quality: number) => {
        asked.push(type, quality)
        done(new Blob([new Uint8Array([1])], { type }))
      },
      toDataURL: () => {
        throw new Error('toDataURL blocks the page (Spike 0 S4)')
      },
    } as unknown as HTMLCanvasElement
    expect((await canvasToWebpBlob(canvas)).type).toBe('image/webp')
    expect(asked).toEqual(['image/webp', 0.8])
    const empty = { toBlob: (done: (b: Blob | null) => void) => done(null) } as unknown as HTMLCanvasElement
    await expect(canvasToWebpBlob(empty)).rejects.toThrow()
  })
})

describe('PROSE_CSS parity with src/styles.css and N10 note block styles', () => {
  it('matches the prose:start..prose:end block in src/styles.css byte-for-byte and styles yp-comment, yp-raw, yp-weblink, and yp-note-image', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8')
    const match = css.match(/\/\* prose:start[^\n]*\r?\n([\s\S]*?)\/\* prose:end \*\//)
    expect(match?.[1]).toBeDefined()
    const stylesBlock = match![1]!.replace(/\r\n/g, '\n')
    expect(PROSE_CSS.replace(/^\n/, '')).toBe(stylesBlock)

    expect(PROSE_CSS).toContain('.yuriful-prose pre.yp-raw')
    expect(PROSE_CSS).toContain('.yuriful-prose pre.yp-comment')
    expect(PROSE_CSS).toMatch(/\.yuriful-prose pre\.yp-comment\s*\{[^}]*opacity\s*:/)
    expect(PROSE_CSS).toContain('.yuriful-prose .yp-weblink')
    expect(PROSE_CSS).toContain('.yuriful-prose .yp-note-image')
  })
})
