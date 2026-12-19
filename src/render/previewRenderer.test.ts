import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderSceneRegionToCanvas } from '../editor/renderFrameBitmap.ts'
import { DomCardMeasurer } from '../editor/sceneLayer.ts'
import { DOC_VERSION, type BoardDoc, type FrameRecord, type ImageRecord, type TextRecord } from '../model/types.ts'
import { createPreviewBridge } from './previewRenderer.ts'
import type { RenderDraftRequest, RenderTargetRequest } from './protocol.ts'

const frame: FrameRecord = { id: 'frame', name: 'Still life', code: 'K4', left: -10, top: -20, width: 200, height: 100 }
const photo: ImageRecord = {
  type: 'image', id: 'photo', code: 'C3', assetId: 'original', left: 70, top: 10, angle: 90,
  scaleX: 2, scaleY: 1, sourceWidth: 500, sourceHeight: 400, crop: { x: 10, y: 40, width: 20, height: 30 },
}
const card: TextRecord = { type: 'text', id: 'words', text: 'A title', width: 168, fontSize: 16, left: 0, top: 0, angle: 0 }
function board(changes: Partial<BoardDoc> = {}): BoardDoc {
  return {
    version: DOC_VERSION, title: 'Study', frames: [frame], objects: [],
    viewport: { zoom: 3, panX: -100, panY: 4 }, ...changes,
  }
}
const draft = (doc: BoardDoc): RenderDraftRequest => ({ doc, fonts: [], assets: [] })
const target = (doc: BoardDoc): RenderTargetRequest => ({
  doc, width: 560, labels: false, target: 'board', fontIds: [], assetUrls: {},
})

function context() {
  return {
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(),
    beginPath: vi.fn(), rect: vi.fn(), roundRect: vi.fn(), clip: vi.fn(), fill: vi.fn(), stroke: vi.fn(),
    arc: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), setLineDash: vi.fn(), bezierCurveTo: vi.fn(),
    fillRect: vi.fn(), strokeRect: vi.fn(), fillText: vi.fn(), drawImage: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 7 }),
  }
}
let ctx: ReturnType<typeof context>
const encoded = vi.fn()
const close = vi.fn()
const fetchImage = vi.fn(async () => new Response(new Uint8Array([1])))
const faces = new Set<FontFace>()
const svgs: string[] = []

beforeEach(() => {
  ctx = context()
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(faces, { ready: Promise.resolve() }) })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return Object.assign(ctx, { canvas: this }) as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type, quality) => {
    encoded(type, quality)
    done(new Blob(['image'], { type }))
  })
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async function (this: HTMLImageElement) {
    svgs.push(decodeURIComponent(this.src))
  } })
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 500, height: 400, close })))
  vi.stubGlobal('fetch', fetchImage)
})
afterEach(() => {
  Reflect.deleteProperty(document, 'fonts')
  Reflect.deleteProperty(HTMLImageElement.prototype, 'decode')
  faces.clear()
  svgs.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('headless drafts', () => {
  it.each([
    { layout: 'masonry', left: 180, right: 342, bottom: 46 },
    { layout: 'grid', left: 6, right: 168, bottom: 46 },
    { layout: 'rows', left: 6, right: 342, bottom: 96 },
  ] as const)('reports $layout placements including remembered columns and tile scale', async ({ layout, ...bounds }) => {
    const doc = board({
      frames: [{ ...frame, width: 368, layout, columns: 2 }],
      objects: [{ ...card, frameId: frame.id, column: 1, height: 50 }],
    })
    const result = await createPreviewBridge().renderDraft(draft(doc))
    expect(result).toMatchObject({
      ok: true, boxes: [{ id: frame.id }, { ...bounds, id: card.id, top: -4, drawnHeight: 50 }],
    })
  })

  it('replaces a stale height even at the same wrap width, then grows the frame around its settled cards', async () => {
    const first = { ...card, frameId: frame.id, surface: 'card' as const, drawnHeight: 4 }
    const doc = board({ frames: [{ ...frame, layout: 'column' }], objects: [first, { ...first, id: 'next', width: 300 }] })
    // The second card is measured once at its original width before reflow.
    const widths: string[] = []
    vi.spyOn(DomCardMeasurer.prototype, 'measureHeight').mockImplementation(el => {
      widths.push(el.style.width)
      expect(el.isConnected && el.classList.contains('is-drawn')).toBe(true)
      return el.style.width === '136px' ? 50 : 20
    })
    const result = await createPreviewBridge().renderDraft({ ...draft(doc), maxSide: 154 })
    expect(widths).toContain('268px')
    expect(widths).toContain('136px')
    expect(result).toMatchObject({
      ok: true, mimeType: 'image/png', dataBase64: btoa('image'), width: 140, height: 154,
      boxes: [
        { id: 'frame', kind: 'frame', left: -10, top: -20, right: 190, bottom: 172 },
        { id: 'words', frameId: 'frame', drawnHeight: 74, left: 6, top: -4, bottom: 70 },
        { id: 'next', frameId: 'frame', drawnHeight: 74, left: 6, top: 82, bottom: 156 },
      ],
    })
    expect(encoded).toHaveBeenCalledWith('image/png', undefined)
    expect(first.drawnHeight).toBe(4)
    expect(document.querySelector('.scene-text-body')).toBeNull()
  })

  it('reports rotated crop bounds in scene units even in a one-pixel PNG and frees the bitmap', async () => {
    const result = await createPreviewBridge().renderDraft({
      ...draft(board({ frames: [], objects: [photo] })), maxSide: 0,
      assets: [{ id: 'original', mimeType: 'image/png', dataBase64: 'AQ==' }],
    })
    expect(result).toMatchObject({
      ok: true, width: 1, height: 1,
      boxes: [{ id: 'photo', kind: 'image', left: 40, top: 10, right: 70, bottom: 50 }],
    })
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 10, 40, 20, 30, 0, 0, 20, 30)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('sizes a legacy image from its decoded pixels before choosing the whole-board bounds', async () => {
    const image: ImageRecord = { ...photo, angle: 0, crop: undefined, sourceWidth: undefined, sourceHeight: undefined }
    const result = await createPreviewBridge().renderDraft({
      ...draft(board({ frames: [], objects: [image] })),
      assets: [{ id: 'original', mimeType: 'image/png', dataBase64: 'AQ==' }],
    })
    expect(result).toMatchObject({ ok: true, boxes: [{ left: 70, top: 10, right: 1070, bottom: 410 }] })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('isolates the DOM faces and SVG sources of overlapping calls and cleans up after failure', async () => {
    const id = `font-${'a'.repeat(64)}` as const
    vi.stubGlobal('FontFace', class {
      async load() { return this }
    })
    const doc = board({ objects: [{ ...card, font: id, minHeight: 35 }] })
    const bridge = createPreviewBridge()
    const sizes: number[] = []
    vi.spyOn(DomCardMeasurer.prototype, 'measureHeight').mockImplementation(() => { sizes.push(faces.size); return 35 })
    const results = await Promise.all([
      bridge.renderDraft({ ...draft(doc), fonts: [{ id, dataBase64: 'AQ==' }] }),
      bridge.renderTarget({ ...target(doc), fontIds: [id] }),
      bridge.renderDraft(draft(board({ objects: [card] }))),
    ])
    expect(results.map(r => r.ok)).toEqual([true, true, true])
    expect(fetchImage).toHaveBeenCalledWith(`/api/fonts/${id}`, expect.anything())
    expect(svgs[0]).toContain('data:font/ttf;base64,AQ==')
    expect(svgs[1]).toContain('data:font/ttf;base64,AQ==')
    expect(svgs[2]).not.toContain('@font-face')
    expect(sizes).toEqual([1, 1, 1, 1, 0, 0])
    expect(await bridge.renderDraft({ ...draft(board({ objects: [photo] })), fonts: [{ id, dataBase64: 'AQ==' }] })).toMatchObject({ ok: false })
    expect(faces.size).toBe(0)
    expect(document.head.textContent).not.toContain(id)
  })
})

describe('saved board pictures', () => {
  it.each(['viewport', ' Selection '])('refuses %s without attempting a vault read', async value => {
    expect(await createPreviewBridge().renderTarget({ ...target(board()), target: value })).toEqual({
      ok: false, error: 'A picture of the current view/selection needs a Yuriful tab open on the board.',
    })
    expect(fetchImage).not.toHaveBeenCalled()
  })

  it.each(['K4', 'still LIFE', 'frame', 'C3,clip'])('fetches only intersecting photos and posters for %s', async value => {
    const doc = board({ objects: [
      photo, { ...photo, id: 'outside', code: 'H3', left: 1000, angle: 0, assetId: 'outside' },
      { id: 'clip', type: 'video', code: 'F6', left: 95, top: 15, angle: 0, scaleX: 1, scaleY: 1,
        assetId: 'video', posterAssetId: 'poster', sourceWidth: 40, sourceHeight: 25 },
    ] })
    const result = await createPreviewBridge().renderTarget({
      ...target(doc), target: value, labels: true,
      assetUrls: { original: '/api/assets/a', poster: '/api/assets/p', outside: '/api/assets/o', video: '/api/assets/v' },
    })
    expect(result).toMatchObject({
      ok: true, mimeType: 'image/webp', width: 560, dataBase64: btoa('image'),
      legend: [{ code: 'K4', kind: 'frame' }, { code: 'C3', kind: 'image' }, { code: 'F6', kind: 'image' }],
    })
    expect(fetchImage.mock.calls.map(call => call.at(0))).toEqual(['/api/assets/a', '/api/assets/p'])
    expect(close).toHaveBeenCalledTimes(2)
    expect(ctx.fillText.mock.calls.map(call => call[0])).toContain('F6')
    expect(encoded).toHaveBeenCalledWith('image/webp', 0.8)
  })

  it('decodes legacy images without stored dimensions before culling a frame target', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1200, height: 220, close })))
    const rightFrame: FrameRecord = { id: 'f-right', name: 'Right', left: 670, top: 90, width: 300, height: 240 }
    const wideLegacy: ImageRecord = {
      type: 'image', id: 'wide', assetId: 'wide-asset', left: 100, top: 110, angle: 0, scaleX: 1, scaleY: 1,
    }
    const doc = board({ frames: [rightFrame], objects: [wideLegacy] })
    const result = await createPreviewBridge().renderTarget({
      ...target(doc), target: 'Right', labels: true,
      assetUrls: { 'wide-asset': '/api/assets/wide.png' },
    })
    expect(result).toMatchObject({
      ok: true,
      legend: [{ id: 'f-right', kind: 'frame' }, { id: 'wide', kind: 'image' }],
    })
    expect(fetchImage).toHaveBeenCalledWith('/api/assets/wide.png', expect.anything())
  })

  it('includes title headroom and padding on board, never shadows a frame named All, and never crops drafts or board targets to a frame named Board', async () => {
    const allFrame: FrameRecord = { id: 'f-all', name: 'All', left: 0, top: 0, width: 200, height: 100 }
    const otherFrame: FrameRecord = { id: 'f-other', name: 'Other', left: 500, top: 0, width: 200, height: 100 }
    const doc = board({ frames: [allFrame, otherFrame], objects: [] })
    const whole = await createPreviewBridge().renderTarget({ ...target(doc), target: 'board' })
    expect(whole).toMatchObject({ ok: true, legend: [{ id: 'f-all' }, { id: 'f-other' }] })
    expect(ctx.arc).toHaveBeenCalled()
    const named = await createPreviewBridge().renderTarget({ ...target(doc), target: 'All' })
    expect(named).toMatchObject({ ok: true, legend: [{ id: 'f-all' }] })

    // A draft or `board` target with one or two frames literally named "Board" still draws the entire board.
    const boardNamed = board({
      frames: [
        { id: 'f-b1', name: 'Board', left: 0, top: 0, width: 200, height: 100 },
        { id: 'f-b2', name: 'Second', left: 500, top: 0, width: 200, height: 100 },
      ],
      objects: [],
    })
    const draftResult = await createPreviewBridge().renderDraft(draft(boardNamed))
    expect(draftResult).toMatchObject({
      ok: true,
      boxes: [{ id: 'f-b1', left: 0, right: 200 }, { id: 'f-b2', left: 500, right: 700 }],
    })
    expect(draftResult.ok && draftResult.width).toBeGreaterThan(500)
    const twoBoards = board({
      frames: [
        { id: 'f-b1', name: 'Board', left: 0, top: 0, width: 200, height: 100 },
        { id: 'f-b2', name: 'Board', left: 500, top: 0, width: 200, height: 100 },
      ],
      objects: [],
    })
    const wholeTwo = await createPreviewBridge().renderTarget({ ...target(twoBoards), target: 'board' })
    expect(wholeTwo).toMatchObject({ ok: true, legend: [{ id: 'f-b1' }, { id: 'f-b2' }] })
  })

  it('closes decoded images on a later failed fetch and leaves the bridge ready for a retry', async () => {
    const doc = board({ objects: [photo, { ...photo, id: 'other', assetId: 'other' }] })
    const bridge = createPreviewBridge()
    const result = await bridge.renderTarget({ ...target(doc), assetUrls: { original: '/api/assets/a' } })
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('other') })
    expect(close).toHaveBeenCalledTimes(1)
    expect((await bridge.renderTarget(target(board()))).ok).toBe(true)
  })
})

it('opts into an origin-aligned grid, clipped frame tabs and an arrow on the existing drawing path', async () => {
  const scene = board({
    frames: [frame, { ...frame, id: 'right', left: 260, width: 40 }],
    wires: [{ id: 'w', fromFrameId: 'frame', toFrameId: 'right', fromEdge: 'right', toEdge: 'left', arrow: true }],
  })
  const region = { left: -50, top: -80, right: 350, bottom: 120 }
  const options = { getImage: () => undefined, size: { width: 400, height: 200 } }
  await renderSceneRegionToCanvas(scene, region, options)
  expect(ctx.bezierCurveTo).not.toHaveBeenCalled()
  expect(ctx.fillText).not.toHaveBeenCalled()
  expect(ctx.fillRect).toHaveBeenCalledTimes(3)
  await renderSceneRegionToCanvas(scene, region, {
    ...options, paintWires: true, paintFrameNames: true,
    boardStyle: { pattern: 'grid', background: '#101010', patternColor: '#543210' },
  })
  expect(ctx.fillRect).toHaveBeenCalledWith(2, 0, 1, 200)
  expect(ctx.fillRect).toHaveBeenCalledWith(0, 8, 400, 1)
  expect(ctx.rect).toHaveBeenCalledWith(260, -52, 40, 32)
  expect(ctx.clip).toHaveBeenCalledTimes(2)
  expect(ctx.bezierCurveTo).toHaveBeenCalledTimes(1)
  expect(ctx.lineTo).toHaveBeenCalledTimes(2)
})
