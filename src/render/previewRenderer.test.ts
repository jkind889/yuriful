import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderSceneRegionToCanvas } from '../editor/renderFrameBitmap.ts'
import { DomCardMeasurer } from '../editor/sceneLayer.ts'
import * as videoMedia from '../editor/videoMedia.ts'
import * as resolution from '../model/proposals/resolve.ts'
import { DOC_VERSION, type BoardDoc, type FrameRecord, type ImageRecord, type TextRecord } from '../model/types.ts'
import { createPreviewBridge } from './previewRenderer.ts'
import type { RenderDraftRequest, RenderProposalRequest, RenderTargetRequest } from './protocol.ts'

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
const proposal = (doc: BoardDoc): RenderProposalRequest => ({ doc, assets: [], assetUrls: {}, fontIds: [], highlights: [] })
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

describe('video extraction', () => {
  const request = { url: '/api/preview/video/clip', name: 'Cut.webm' }

  it.each([12, undefined])('encodes only the poster and ordered stills for duration %s', async durationSec => {
    const frame = (id: string, type: string) => ({ id, name: id, type, bytes: new TextEncoder().encode(id).buffer })
    const probe = vi.spyOn(videoMedia, 'probeAndExtractVideoUrl').mockResolvedValue({
      sourceWidth: 640, sourceHeight: 360, durationSec, posterTimeSec: 0.5,
      poster: frame('cover', 'image/webp'), keyframes: [frame('first', 'image/png'), frame('last', 'image/webp')],
    })
    const result = await createPreviewBridge().extractVideo(request)
    expect(probe).toHaveBeenCalledWith(request.url, request.name)
    expect(result).toStrictEqual({
      ok: true, sourceWidth: 640, sourceHeight: 360, ...(durationSec !== undefined && { durationSec }), posterTimeSec: 0.5,
      poster: { mimeType: 'image/webp', dataBase64: btoa('cover') },
      keyframes: [{ mimeType: 'image/png', dataBase64: btoa('first') }, { mimeType: 'image/webp', dataBase64: btoa('last') }],
    })
  })

  it('reports probe failures and keeps the bridge usable', async () => {
    const bridge = createPreviewBridge()
    vi.spyOn(videoMedia, 'probeAndExtractVideoUrl').mockRejectedValueOnce(Error('Unreadable clip')).mockRejectedValueOnce(null)
    expect(await bridge.extractVideo(request)).toEqual({ ok: false, error: 'Unreadable clip' })
    expect(await bridge.extractVideo(request)).toEqual({ ok: false, error: 'Could not read video.' })
    expect((await bridge.renderDraft(draft(board()))).ok).toBe(true)
  })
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
      ok: true, width: 1, height: 1, checks: { refusals: [], warnings: [] },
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

  it('keeps the draft PNG and refuses missing photos and unreadable video posters', async () => {
    const doc = board({ frames: [], objects: [
      { ...photo, sourceWidth: undefined, sourceHeight: undefined },
      { type: 'video', id: 'clip', assetId: 'movie', posterAssetId: 'poster', left: 600, top: 0,
        angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 100, sourceHeight: 100 },
    ] })
    const result = await createPreviewBridge().renderDraft({
      ...draft(doc), assets: [{ id: 'poster', mimeType: 'image/png', dataBase64: '!!!' }],
    })
    expect(result).toMatchObject({
      ok: true, dataBase64: btoa('image'),
      checks: { refusals: expect.arrayContaining(['Picture “C3” did not load.', 'Picture “clip” did not load.']) },
    })
  })

  it('isolates the DOM faces and SVG sources of overlapping calls and cleans up after refusal', async () => {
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
    expect(await bridge.renderDraft({ ...draft(board({ objects: [photo] })), fonts: [{ id, dataBase64: 'AQ==' }] })).toMatchObject({
      ok: true, checks: { refusals: ['Picture “C3” did not load.'] },
    })
    expect(faces.size).toBe(0)
    expect(document.head.textContent).not.toContain(id)
  })
})

describe('proposal previews', () => {
  it.each(['payload', 'url', 'missing'])('checks a resolved video poster from %s and draws both views without fetching the clip', async source => {
    const doc = board({ frames: [] })
    const record = {
      type: 'video' as const, id: 'clip', assetId: 'movie', posterAssetId: 'poster', sourceWidth: 640, sourceHeight: 360,
      left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1,
    }
    vi.spyOn(resolution, 'resolveRows').mockReturnValueOnce({
      resolved: [{ n: 1, kind: 'add-video', record, box: { left: 0, top: 0, right: 640, bottom: 360 } }],
      board: { ...doc, objects: [record] }, unresolved: [],
    })
    const result = await createPreviewBridge().renderProposal({
      ...proposal(doc),
      proposal: {
        v: 1, id: 'p', board: 'b', base: 'rev', run: 'run', at: 1, author: { kind: 'agent', name: 'A' }, reason: 'Add a clip',
        items: [{ n: 1, kind: 'add-video', asset: 'movie', posterAsset: 'poster', sourceWidth: 640, sourceHeight: 360 }],
      },
      assets: source === 'payload' ? [{ id: 'poster', mimeType: 'image/webp', dataBase64: 'AQ==' }] : [],
      assetUrls: { movie: '/api/assets/movie.webm', ...(source !== 'missing' && { poster: '/api/assets/cover.webp' }) },
    })
    expect(result).toMatchObject({
      ok: true, overview: { mimeType: 'image/png' }, close: { mimeType: 'image/png' },
      boxes: [{ kind: 'video', right: 640, bottom: 360 }],
      checks: { refusals: source === 'missing' ? [expect.stringContaining('did not load')] : [] },
    })
    expect(fetchImage).toHaveBeenCalledTimes(source === 'url' ? 1 : 0)
    if (source === 'url') expect(fetchImage).toHaveBeenCalledWith('/api/assets/cover.webp', expect.anything())
    if (source !== 'missing') {
      expect(ctx.drawImage).toHaveBeenCalledTimes(2)
      expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 640, 360)
      expect(close).toHaveBeenCalledOnce()
    }
  })

  it('looks first with just the whole unmarked board and its settled scene boxes', async () => {
    const doc = board({ frames: [{ ...frame, width: 1800 }], objects: [{ ...card, height: 50 }] })
    const result = await createPreviewBridge().renderProposal(proposal(doc))
    expect(result).toMatchObject({
      ok: true, overview: { mimeType: 'image/png', dataBase64: btoa('image'), width: 1600 },
      boxes: [{ id: frame.id, left: -10, top: -20, right: 1790 }, { id: card.id, drawnHeight: 50 }],
    })
    expect(result.ok && result.close).toBeUndefined()
    expect(result).not.toHaveProperty('checks')
    expect(encoded).toHaveBeenCalledTimes(1)
    expect(ctx.setLineDash).not.toHaveBeenCalled()
    expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual([frame.name])
  })

  it('outlines only the overview and numbers each box in both views, including removed items', async () => {
    const detail = context()
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      return Object.assign(this.width === 1440 ? detail : ctx, { canvas: this }) as unknown as CanvasRenderingContext2D
    })
    // Both the left edge and the title of Near are exactly 120 units from the change.
    const near = { ...frame, id: 'near', name: 'Near', left: 310, top: 236 }
    const far = { ...frame, id: 'far', name: 'Far', left: 1200 }
    const doc = board({ frames: [frame, near, far], objects: [{ ...card, height: 30 }] })
    const result = await createPreviewBridge().renderProposal({
      ...proposal(doc), maxSide: 1570, highlights: [
        { n: 1, ids: [frame.id, card.id] },
        { n: 2, ids: ['removed'], rects: [{ left: -90, top: 0, right: -70, bottom: 20 }] },
      ],
    })
    const png = { mimeType: 'image/png', dataBase64: btoa('image') }
    expect(result).toMatchObject({
      ok: true, overview: { ...png, width: 1570, height: 472 }, close: { ...png, width: 1440, height: 1024 },
      boxes: [{ id: frame.id, top: -20 }, { id: near.id }, { id: far.id }, { id: card.id }],
    })
    expect(encoded.mock.calls).toEqual([['image/png', undefined], ['image/png', undefined]])
    expect(ctx.strokeRect).toHaveBeenCalledWith(28, 28, 304, 160)
    expect(ctx.setLineDash).toHaveBeenCalledWith(expect.arrayContaining([expect.any(Number)]))
    expect(detail.setLineDash).not.toHaveBeenCalled()
    expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual([frame.name, near.name, far.name, '1', '1', '2'])
    expect(detail.fillText.mock.calls.map(([label]) => label)).toEqual([frame.name, near.name, '1', '1', '2'])
    expect(ctx.fillText).toHaveBeenCalledWith('1', 120, 40)
    expect(detail.fillText).toHaveBeenCalledWith('1', 280, 120)
  })

  it('keeps the badges inside both bitmaps even at opposite corners of a large board', async () => {
    const result = await createPreviewBridge().renderProposal({
      ...proposal(board({ frames: [] })), maxSide: 320,
      highlights: [
        { n: 1, ids: [], rects: [{ left: 0, top: 0, right: 10, bottom: 10 }] },
        { n: 123, ids: [], rects: [{ left: 9990, top: 9990, right: 10000, bottom: 10000 }] },
      ],
    })
    expect(result).toMatchObject({ ok: true, overview: { width: 320, height: 320 }, close: { width: 320, height: 320 } })
    expect(ctx.roundRect).toHaveBeenCalledTimes(4)
    for (const [left, top, width, height] of ctx.roundRect.mock.calls) {
      expect(Math.min(left, top)).toBeGreaterThan(0)
      expect(Math.max(left + width, top + height)).toBeLessThan(320)
    }
  })

  it('centres a minimum close view on a tiny fallback and uses the board for unresolved ids', async () => {
    const bridge = createPreviewBridge()
    const request = proposal(board({ frames: [] }))
    const tiny = await bridge.renderProposal({
      ...request, highlights: [{ n: 1, ids: [], rects: [{ left: 900, top: 600, right: 902, bottom: 602 }] }],
    })
    expect(tiny).toMatchObject({ ok: true, overview: { width: 164, height: 164 }, close: { width: 480, height: 320 } })
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, -1562, -1042)
    const unresolved = await bridge.renderProposal({ ...request, highlights: [{ n: 1, ids: ['gone'] }] })
    expect(unresolved.ok && unresolved.close).toEqual(unresolved.ok && unresolved.overview)
    expect(unresolved.ok).toBe(true)
  })

  it('uses draft bytes first, decodes a legacy vault picture before layout and shares sharp images across views', async () => {
    const legacy = { ...photo, id: 'legacy', assetId: 'old', left: 4000, angle: 0, crop: undefined,
      sourceWidth: undefined, sourceHeight: undefined }
    const result = await createPreviewBridge().renderProposal({
      ...proposal(board({ frames: [], objects: [photo, legacy] })), highlights: [{ n: 1, ids: [photo.id] }],
      assets: [{ id: photo.assetId, mimeType: 'image/png', dataBase64: 'Ag==' }],
      assetUrls: { original: '/api/assets/shadowed', old: '/api/assets/old' },
    })
    expect(result).toMatchObject({
      ok: true, boxes: [{ id: photo.id, left: 40, top: 10 }, { id: legacy.id, right: 5000, bottom: 410 }],
    })
    expect(fetchImage.mock.calls.map(call => call.at(0))).toEqual(['/api/assets/old'])
    expect(createImageBitmap).toHaveBeenCalledTimes(2)
    // The overview alone would downsample this image. The close-up needs its full resolution.
    expect(createImageBitmap).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/png', size: 1 }))
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('releases vault fonts and both bitmaps even if the second PNG cannot be encoded', async () => {
    const id = `font-${'b'.repeat(64)}` as const
    vi.stubGlobal('FontFace', class { async load() { return this } })
    const doc = board({ objects: [photo, { ...photo, id: 'new', assetId: 'new' }, { ...card, font: id, height: 50 }] })
    vi.mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementationOnce(done => done(new Blob(['image'])))
      .mockImplementationOnce(done => done(null))
    const bridge = createPreviewBridge()
    const result = await bridge.renderProposal({
      ...proposal(doc), fontIds: [id], highlights: [{ n: 1, ids: [card.id] }],
      assets: [{ id: 'new', mimeType: 'image/png', dataBase64: 'Ag==' }], assetUrls: { original: '/api/assets/a' },
    })
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('encoded') })
    expect(fetchImage).toHaveBeenCalledWith(`/api/fonts/${id}`, { mode: 'same-origin' })
    expect(svgs.filter(svg => svg.includes('data:font/ttf;base64,AQ=='))).toHaveLength(2)
    expect(faces.size).toBe(0)
    expect(close).toHaveBeenCalledTimes(2)
    expect((await bridge.renderProposal(proposal(board()))).ok).toBe(true)
  })

  it('resolves proposal placement after measuring wrapped text cards in the DOM', async () => {
    const anchor: TextRecord = {
      type: 'text', id: 'anchor', code: 'T1', text: 'Long wrapped paragraph on a freeform board',
      width: 140, fontSize: 16, left: 40, top: 20, angle: 0,
    }
    vi.spyOn(DomCardMeasurer.prototype, 'measureHeight').mockImplementation(el =>
      el.textContent?.includes('Long wrapped') ? 400 : 24,
    )
    const doc = board({ frames: [], objects: [anchor] })
    const result = await createPreviewBridge().renderProposal({
      ...proposal(doc),
      proposal: {
        v: 1, board: 'b1', base: 'r1', author: { kind: 'agent', name: 'A' },
        id: 'p1', run: 'run1', reason: 'Preview', at: 1,
        items: [{ kind: 'add-text', n: 1, words: 'Follow-up card', place: { below: 'anchor' } }],
      },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw Error(result.error)
    const anchorBox = result.boxes.find(b => b.id === 'anchor')!
    const addedBox = result.boxes.find(b => b.id !== 'anchor')!
    expect(anchorBox.bottom).toBe(420)
    expect(addedBox.top).toBe(444)
    expect(result.close).toBeDefined()
    expect(result.checks).toBeDefined()
  })

  it('checks a resolved fill against existing text without reporting other pre-existing faults', async () => {
    const result = await createPreviewBridge().renderProposal({
      ...proposal(board({
        frames: [frame, { ...frame, id: 'right', left: 450, name: 'Right', code: 'K5' }],
        objects: [
          { ...card, frameId: frame.id, height: 30 },
          { ...card, id: 'old', text: 'Old', color: '#ffffff', left: 470, height: 30 },
        ],
      })),
      proposal: {
        v: 1, board: 'b1', base: 'r1', author: { kind: 'agent', name: 'A' },
        id: 'p1', run: 'run1', reason: 'Preview', at: 1,
        items: [{ kind: 'style', n: 1, target: 'frame', item: frame.id, style: { fill: '#1d2230' }, saw: { fill: 'default' } }],
      },
    })
    expect(result).toMatchObject({
      ok: true,
      checks: {
        refusals: ['Text “A title” has contrast 1.0:1. It needs 4.5:1.'],
        warnings: ['Frame “Still life” uses fill #1d2230, which no other frame on the board uses. Fine if intended.'],
      },
    })
  })

  it('offsets coincident change badges so earlier numbers stay visible', async () => {
    const doc = board({ frames: [frame], objects: [] })
    const result = await createPreviewBridge().renderProposal({
      ...proposal(doc),
      highlights: [
        { n: 1, ids: [], rects: [{ left: 10, top: 10, right: 60, bottom: 40 }] },
        { n: 2, ids: [], rects: [{ left: 10, top: 10, right: 60, bottom: 40 }] },
      ],
    })
    expect(result.ok).toBe(true)
    const one = ctx.roundRect.mock.calls[0]!
    const two = ctx.roundRect.mock.calls[1]!
    expect(two[0]).toBeGreaterThanOrEqual(one[0] + one[2])

    // Extreme right edge on a thin wide overview still separates coincident badges (shifts left).
    ctx.roundRect.mockClear()
    const wide = await createPreviewBridge().renderProposal({
      ...proposal(board({ frames: [], objects: [] })),
      maxSide: 1600,
      highlights: [
        { n: 1, ids: [], rects: [{ left: 0, top: 0, right: 20, bottom: 20 }, { left: 30000, top: 0, right: 30020, bottom: 20 }] },
        { n: 2, ids: [], rects: [{ left: 30000, top: 0, right: 30020, bottom: 20 }] },
      ],
    })
    expect(wide.ok).toBe(true)
    const rightOne = ctx.roundRect.mock.calls[1]!
    const rightTwo = ctx.roundRect.mock.calls[2]!
    expect(rightTwo[0] + rightTwo[2]).toBeLessThanOrEqual(rightOne[0])
  })

  it('tolerates a missing saved vault image but refuses a bad draft image alongside both PNGs', async () => {
    const doc = board({ frames: [], objects: [photo, card] })
    const look = await createPreviewBridge().renderProposal({
      ...proposal(doc),
      assetUrls: {},
    })
    expect(look.ok).toBe(true)
    const moved = await createPreviewBridge().renderProposal({
      ...proposal(doc), highlights: [{ n: 1, ids: [photo.id] }],
    })
    expect(moved).toMatchObject({ ok: true, checks: { refusals: [] } })

    vi.stubGlobal('createImageBitmap', vi.fn(async () => null))
    Object.defineProperty(HTMLImageElement.prototype, 'decode', {
      configurable: true,
      value: async () => { throw Error('bad draft image') },
    })
    const badDraft = await createPreviewBridge().renderProposal({
      ...proposal(doc),
      assets: [{ id: photo.assetId, mimeType: 'image/png', dataBase64: 'AQ==' }],
      highlights: [{ n: 1, ids: [photo.id] }],
    })
    expect(badDraft).toMatchObject({
      ok: true, overview: { dataBase64: btoa('image') }, close: { dataBase64: btoa('image') },
      checks: { refusals: ['Picture “C3” did not load.'] },
    })
  })

  it('refuses a missing add-image asset even without a submitted byte payload', async () => {
    const result = await createPreviewBridge().renderProposal({
      ...proposal(board({ frames: [], objects: [photo] })),
      proposal: {
        v: 1, board: 'b1', base: 'r1', author: { kind: 'agent', name: 'A' },
        id: 'p1', run: 'run1', reason: 'Preview', at: 1,
        items: [{ kind: 'add-image', n: 1, asset: 'new', sourceWidth: 200, sourceHeight: 100 }],
      },
    })
    expect(result).toMatchObject({
      ok: true, overview: { mimeType: 'image/png' }, close: { mimeType: 'image/png' },
      checks: { refusals: [expect.stringContaining('did not load')] },
    })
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
