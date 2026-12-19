import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEmptyDoc, referencedAssetIds, serializeDoc } from '../model/doc.ts'
import * as resolution from '../model/proposals/resolve.ts'
import type { Proposal } from '../model/proposals/types.ts'
import type { BoardDoc, StoredAsset, VideoRecord } from '../model/types.ts'
import { Editor } from './Editor.ts'
import { VaultSpyStore } from './Editor.proposals.testkit.ts'
import { decodeRegionImages, renderFrameToCanvas } from './renderFrameBitmap.ts'
import { canvasOf, dragBy, press, release, scaleBy, tick } from './testing/drive.ts'
import { insertText } from './testing/editing.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, deferred, stubTextLayout } from './testing/fakes.ts'
import type { ProbedVideo } from './videoMedia.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const frame = { id: 'frame', name: 'Reel', left: 0, top: 0, width: 900, height: 600 }
const still = (id: string): StoredAsset => ({ id, name: id + '.webp', type: 'image/webp', bytes: new Uint8Array([7]).buffer })
const probed = (): ProbedVideo => ({
  sourceWidth: 1920, sourceHeight: 1080, durationSec: 12, poster: still('poster'), posterTimeSec: 0.5,
  keyframes: ['kf1', 'kf2', 'kf3', 'kf4'].map(still),
})
const clip = (size = 300) => Object.defineProperty(new File(['clip'], 'shot.WEBM'), 'size', { value: size })
const photo = () => new File(['photo'], 'photo.png', { type: 'image/png' })
const probeVideo = vi.fn(async (): Promise<ProbedVideo> => probed())
const flush = () => vi.advanceTimersByTimeAsync(5000)
let editor: Editor
let host: HTMLElement
let restore: () => void
let assets: FakeAssets
let store: SpyStore

beforeEach(() => {
  restore = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2)
  host = document.createElement('div')
  document.body.append(host)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800)
  probeVideo.mockClear()
})
afterEach(() => {
  editor?.dispose()
  host.remove()
  restore()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function open(place?: string, framed = false, vault?: VaultSpyStore) {
  store = vault ?? new SpyStore(framed ? { doc: { ...createEmptyDoc(), frames: [frame] }, assets: new Map() } : null)
  store.holdLoad = false
  assets = new FakeAssets()
  const load = assets.load.bind(assets)
  vi.spyOn(assets, 'load').mockImplementation(async (asset) => Object.assign(await load(asset), { src: 'blob:' + asset.id }))
  editor = new Editor(host, store, assets, undefined, { place, probeVideo, measurer: new FakeCardMeasurer() })
  await editor.init()
  return canvasOf(editor)
}
const doc = () => (editor as unknown as { getDoc(): BoardDoc }).getDoc()
const record = () => doc().objects.find((rec) => rec.type === 'video')!

it('accepts a resolved video with a ready poster, playable URL and copyable keyframes through Undo and Redo', async () => {
  const url = '/api/assets/shot-clip.webm'
  const proposal: Proposal = {
    v: 1, id: 'p', board: 'b', base: 'rev', run: 'run', at: 1, author: { kind: 'agent', name: 'A' }, reason: 'Add shot',
    items: [{ n: 1, kind: 'add-video', asset: 'clip', posterAsset: 'poster', keyframeAssets: ['kf1'], sourceWidth: 640, sourceHeight: 360 }],
  }
  const vault = new VaultSpyStore({ doc: createEmptyDoc(), assets: new Map() }, { proposals: {
    list: async () => ({ ok: true, proposals: [proposal], images: [['poster', 'poster.webp'], ['kf1', 'kf1.webp']], videos: [['clip', 'shot-clip.webm']] }),
    image: async id => still(id),
    video: async id => ({ id, url, type: 'video/webm', name: 'shot.webm', bytes: new ArrayBuffer(0) }),
    decide: async () => ({ ok: false, error: 'busy', detail: 'Try again' }),
  } })
  const canvas = await open('vault', false, vault)
  // Isolate the editor from proposal placement. The model supplies the resolved board at Accept.
  const video: VideoRecord = {
    type: 'video', id: 'v', assetId: 'clip', posterAssetId: 'poster', keyframeAssetIds: ['kf1'], sourceWidth: 640, sourceHeight: 360,
    left: 20, top: 20, angle: 0, scaleX: 1, scaleY: 1,
  }
  vi.spyOn(resolution, 'resolveRows').mockReturnValueOnce({
    board: { ...createEmptyDoc(), objects: [video] }, unresolved: [],
    resolved: [{ kind: 'add-video', n: 1, record: video, box: { left: 20, top: 20, right: 660, bottom: 380 } }],
  })
  expect(await editor.acceptProposal('p')).toEqual({ applied: [1], notApplied: [] })
  canvas.renderAll()
  expect(host.querySelector('.scene-video img')?.getAttribute('src')).toBe('blob:poster')
  expect(assets.get('kf1')).toBeUndefined()
  editor.toggleVideoPlay('v')
  expect(host.querySelector('video')?.getAttribute('src')).toBe(url)
  expect(editor.videoPlayback('v').playing).toBe(true)
  await flush()
  expect(store.saves.at(-1)?.assets).toEqual(['clip', 'poster', 'kf1'])
  expect(serializeDoc(store.saves.at(-1)!.doc).version).toBe(5)
  editor.undo()
  expect(doc().objects).toEqual([])
  editor.redo()
  expect(record()).toMatchObject(video)
  editor.selectLayer('v')
  editor.duplicateSelection()
  expect(doc().objects).toHaveLength(2)
})

const capture = {
  id: 'clip', text: 'shot.webm', created: 123, group: '', source: 'Phone',
  video: { asset: 'clip', type: 'video/webm' as const, name: 'shot.webm' },
}

it('places a streamed Stash clip with its poster and keyframes as one undoable card', async () => {
  await open('vault')
  const picture = vi.fn()
  expect(await editor.placeCapture(capture, { x: 400, y: 300 }, picture, probeVideo)).toBeNull()
  expect(picture).not.toHaveBeenCalled()
  expect(record()).toMatchObject({
    id: 'inbox-clip', assetId: 'clip', sourceWidth: 1920, sourceHeight: 1080, durationSec: 12,
    scaleX: 0.25, scaleY: 0.25, left: 160, top: 165, posterAssetId: 'poster', keyframeAssetIds: ['kf1', 'kf2', 'kf3', 'kf4'],
  })
  expect(assets.bytes('clip')).toEqual({ id: 'clip', name: 'shot.webm', type: 'video/webm', bytes: new ArrayBuffer(0), url: '/api/stash/video/clip' })
  expect(editor.getState().selection?.video?.hasPoster).toBe(true)
  await flush()
  expect(store.saves.at(-1)?.assets).toEqual(['clip', 'poster', 'kf1', 'kf2', 'kf3', 'kf4'])
  editor.undo()
  expect(doc().objects).toEqual([])
  editor.redo()
  expect(record().id).toBe('inbox-clip')
})

it('does not place a Stash clip when its board closed during extraction', async () => {
  await open('vault')
  const pending = deferred<ProbedVideo>()
  const placing = editor.placeCapture(capture, undefined, vi.fn(), () => pending.promise)
  editor.dispose()
  pending.resolve(probed())
  expect(await placing).toBeTruthy()
  expect(assets.loaded).toEqual([])
  expect(store.attempts).toEqual([])
})

it.each([[undefined, 50], ['vault', 250]] as const)('rejects oversize files before probing in %s and accepts exactly %i MB', async (place, limit) => {
  await open(place)
  await editor.addImageFiles([clip(limit * 1024 ** 2 + 1)])
  expect(probeVideo).not.toHaveBeenCalled()
  expect(editor.getState().notice?.message).toContain('larger than ' + limit + ' MB')
  expect(editor.getState()).toMatchObject({ objectCount: 0, canUndo: false })
  const accepted = clip(limit * 1024 ** 2)
  await editor.addImageFiles([accepted])
  expect(record()).toMatchObject({ sourceWidth: 1920, sourceHeight: 1080, scaleX: 0.25, scaleY: 0.25, left: 260, top: 265 })
  expect(assets.bytes(record().assetId)?.blob).toBe(accepted)
  expect(assets.bytes(record().assetId)?.type).toBe('video/webm')
  expect(editor.getState().layers[0]).toMatchObject({ kind: 'video', label: 'shot.WEBM' })
  expect(editor.getState().selection).toMatchObject({ kind: 'video', image: null, video: { durationSec: 12, loop: true, muted: true, hasPoster: true } })
  expect(editor.getState().videoOverlay).toMatchObject({ left: 260, top: 265, width: 480, height: 270 })
  await flush()
  expect(store.saves.at(-1)?.doc.objects[0]).toMatchObject(record())
  expect(store.saves.at(-1)?.assets).toEqual([record().assetId, 'poster', 'kf1', 'kf2', 'kf3', 'kf4'])
  editor.undo()
  expect(doc().objects).toEqual([])
  await flush()
  editor.redo()
  await flush()
  expect(store.saves.at(-1)?.assets).toEqual([...referencedAssetIds(doc().objects)])
})

it('a rejected codec leaves the board alone and a successful mixed batch is one step', async () => {
  await open()
  probeVideo.mockRejectedValueOnce(new Error('codec'))
  await editor.addImageFiles([clip()])
  expect(editor.getState().notice?.message).toMatch(/shot.WEBM.*unsupported video codec/)
  await flush()
  expect(store.attempts).toHaveLength(0)
  await editor.addImageFiles([photo(), clip()])
  expect(doc().objects.map((o) => o.type)).toEqual(['image', 'video'])
  editor.undo()
  expect(doc().objects).toEqual([])
})

it('follows drag, scale, stacking and lock rules and keeps image tools off', async () => {
  const canvas = await open()
  await editor.addImageFiles([photo(), clip()])
  const original = record()
  const card = canvas.getActiveObject()!
  const drag = press(canvas, card)
  expect(editor.getState().videoOverlay).toBeNull()
  dragBy(canvas, drag, 40, -12)
  release(canvas, drag)
  await tick()
  expect(record()).toMatchObject({ left: original.left + 40, top: original.top - 12 })
  const scale = press(canvas, card, { action: 'scale', corner: 'br' })
  scaleBy(canvas, scale, 0.5)
  release(canvas, scale)
  await tick()
  expect(record().scaleX).toBe(0.125)
  expect(editor.getState().videoOverlay?.width).toBe(240)
  editor.arrange('back')
  expect(doc().objects[0]?.id).toBe(original.id)
  editor.startCrop()
  expect(editor.getState().cropping).toBe(false)
  expect(editor.replaceTarget()).toBeNull()
  expect(editor.pinImageRecord(original.id)).toBeNull()
  editor.setSelectionLocked(true)
  editor.setVideoLoop(false)
  editor.deleteSelection()
  expect(record()).toMatchObject({ locked: true })
  expect(record().loop).toBeUndefined()
  editor.undo()
  expect(record().locked).toBeUndefined()
  editor.redo()
  expect(record().locked).toBe(true)
  editor.zoomBy(0.25)
  expect(editor.getState().videoOverlay).toBeNull()
})

it('keeps captions attached through duplication, frame layouts and undo', async () => {
  await open('vault', true)
  await editor.addImageFiles([clip()], { clientX: 350, clientY: 220 })
  const original = record()
  expect(original.frameId).toBe('frame')
  editor.editCaption()
  insertText(editor, 'Clouds')
  editor.handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }))
  await tick()
  editor.selectLayer(original.id)
  editor.duplicateSelection()
  const copy = editor.getState().selection!.video!
  expect(copy.id).not.toBe(original.id)
  expect(copy.assetId).toBe(original.assetId)
  expect(doc().objects).toContainEqual(expect.objectContaining({ type: 'text', text: 'Clouds', captionOf: copy.id }))
  editor.selectLayer('frame')
  for (const layout of ['grid', 'masonry', 'rows'] as const) {
    editor.chooseLayout(layout)
    const videos = doc().objects.filter((rec) => rec.type === 'video')
    expect(videos).toHaveLength(2)
    expect(videos[0]?.scaleX).toEqual(videos[0]?.scaleY)
    expect(videos[0]?.left).not.toEqual(videos[1]?.left)
    expect(videos.every((rec) => rec.frameId === 'frame')).toBe(true)
    await flush()
  }
  editor.undo()
  expect(doc().frames[0]?.layout).toBe('masonry')
})

it('reveals controls on hover without autoplaying or saving and edits the live player and poster in distinct undo steps', async () => {
  const canvas = await open()
  await editor.addImageFiles([clip()])
  canvas.renderAll()
  const { id } = record()
  const originalLayers = editor.getState().layers
  expect(editor.layerPreviewSources().get(id)).toBe('blob:poster')
  canvas.fire('mouse:move', { target: canvas.getActiveObject(), e: new MouseEvent('mousemove') })
  expect(editor.getState().videoOverlay?.id).toBe(id)
  expect(editor.videoPlayback(id).playing).toBe(false)
  editor.seekVideo(id, 3)
  expect(editor.videoPlayback(id).active).toBe(true)
  expect(editor.videoPlayback(id).playing).toBe(false)
  canvas.fire('mouse:out')
  editor.setVideoOverlayHover(true)
  await flush()
  expect(editor.videoPlayback(id).active).toBe(true)
  editor.setVideoOverlayHover(false)
  await flush()
  expect(editor.videoPlayback(id).active).toBe(false)
  expect(store.saves).toHaveLength(1)
  editor.toggleVideoPlay(id)
  expect(editor.videoPlayback(id).playing).toBe(true)
  const player = host.querySelector('video')!
  editor.setVideoLoop(false)
  editor.setVideoMuted(false)
  expect(player.muted).toBe(false)
  editor.setVideoTrim({ start: 2, end: 8 })
  editor.setVideoTrim({ start: 8, end: 2 })
  expect(record()).toMatchObject({ loop: false, muted: false, trimStartSec: 2, trimEndSec: 8 })
  editor.seekVideo(id, 5)
  expect(player.currentTime).toBe(5)
  vi.spyOn(player, 'videoWidth', 'get').mockReturnValue(1920)
  vi.spyOn(player, 'videoHeight', 'get').mockReturnValue(1080)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['frame'], { type: 'image/webp' })))
  expect(await editor.captureVideoPoster()).toBe(true)
  const poster = record().posterAssetId!
  expect(poster).not.toBe('poster')
  expect(record().posterTimeSec).toBe(5)
  expect(editor.getState().layers).not.toBe(originalLayers)
  expect(editor.layerPreviewSources().get(id)).toBe('blob:' + poster)
  expect(host.querySelector('.scene-video img')?.getAttribute('src')).toBe('blob:' + poster)
  await flush()
  editor.undo()
  expect(record()).toMatchObject({ posterAssetId: 'poster', posterTimeSec: 0.5, trimStartSec: 2 })
  expect(editor.layerPreviewSources().get(id)).toBe('blob:poster')
  editor.undo()
  expect(record().trimStartSec).toBeUndefined()
  editor.undo()
  expect(record().muted).toBeUndefined()
  editor.undo()
  expect(record().loop).toBeUndefined()
  await flush()
})

it('seeks an idle video offscreen and discards a frame that finishes after a selection change', async () => {
  const canvas = await open()
  await editor.addImageFiles([clip()])
  const original = record()
  editor.setVideoTrim({ start: 2, end: 6 })
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(1920)
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1080)
  vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('loadedmetadata'))
  })
  const seek = vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set').mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('seeked'))
  })
  const encode = deferred<Blob>()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => { void encode.promise.then(cb) })
  const result = editor.captureVideoPoster()
  await tick()
  expect(seek).toHaveBeenCalledWith(2)
  canvas.discardActiveObject()
  encode.resolve(new Blob(['poster'], { type: 'image/webp' }))
  expect(await result).toBe(false)
  expect(record().posterAssetId).toBe(original.posterAssetId)
  editor.selectLayer(original.id)
  expect(await editor.captureVideoPoster()).toBe(true)
  expect(record().posterTimeSec).toBe(2)
  expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(2)
  editor.undo()
  expect(record().posterAssetId).toBe(original.posterAssetId)
  editor.undo()
  expect(record()).toStrictEqual(original)
})

it('copies and pastes a wired image and video together, then deletes and restores the endpoint', async () => {
  await open()
  await editor.addImageFiles([photo(), clip()])
  const original = record()
  const wire = editor.addWire(doc().objects[0]!.id, 'right', original.id, 'left')
  expect(wire).toBeTruthy()
  editor.selectAll()
  const data = new Map<string, string>()
  for (const kind of ['copy', 'paste']) {
    const event = new Event(kind, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: {
      setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type),
      clearData: () => data.clear(), types: [...data.keys()],
    } })
    document.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  }
  const copied = doc().objects.filter((o) => o.type === 'video').at(-1)!
  expect(copied.id).not.toBe(original.id)
  expect(copied.keyframeAssetIds).toEqual(original.keyframeAssetIds)
  expect(doc().wires).toHaveLength(2)
  editor.selectLayer(copied.id)
  editor.deleteSelection()
  expect(doc().wires).toHaveLength(1)
  editor.undo()
  expect(doc().wires).toHaveLength(2)
})

it('stages a late probe until the gesture settles', async () => {
  const canvas = await open()
  await editor.addImageFiles([photo()])
  const pending = deferred<ProbedVideo>()
  probeVideo.mockReturnValueOnce(pending.promise)
  const added = editor.addImageFiles([clip()])
  const drag = press(canvas, canvas.getActiveObject()!)
  dragBy(canvas, drag, 10, 10)
  pending.resolve(probed())
  await added
  expect(doc().objects).toHaveLength(1)
  release(canvas, drag)
  await tick()
  expect(doc().objects).toHaveLength(2)
  editor.undo()
  expect(doc().objects).toHaveLength(1)
})

it('decodes only overlapping posters and draws source-sized cards with a badge, including a missing-poster fallback', async () => {
  const rec: VideoRecord = { type: 'video', id: 'v', assetId: 'movie', posterAssetId: 'p', sourceWidth: 1920, sourceHeight: 1080, left: 10, top: 20, angle: 0, scaleX: 0.25, scaleY: 0.25 }
  const scene = { frames: [frame], objects: [rec, { ...rec, left: 10000, id: 'far', posterAssetId: 'outside' }, { ...rec, id: 'blank', posterAssetId: undefined }] }
  const poster = new Image(128, 72)
  const bytes = vi.fn(() => undefined)
  const images = await decodeRegionImages(scene, { left: 300, top: 20, right: 500, bottom: 300 }, 1, { getImage: (id) => id === 'p' ? poster : undefined, bytes })
  expect(bytes).toHaveBeenCalledTimes(1)
  expect(bytes).toHaveBeenCalledWith('p')
  const ctx = { drawImage: vi.fn(), scale: vi.fn(), fill: vi.fn(), roundRect: vi.fn(), translate: vi.fn(), setTransform: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn() }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  await renderFrameToCanvas(scene, frame.id, { getImage: images.getImage })
  expect(ctx.drawImage).toHaveBeenCalledWith(poster, 0, 0, 1920, 1080)
  expect(ctx.scale).toHaveBeenCalledWith(0.25, 0.25)
  expect(ctx.arc).toHaveBeenCalledTimes(2)
  expect(ctx.roundRect).toHaveBeenCalledTimes(1)
  images.close()
})
