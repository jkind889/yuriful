import { ImportedFonts } from '../editor/importedFonts.ts'
import {
  bitmapCardHost, canvasToWebpBlob, decodePreviewImage, drawItemLabels, frameBitmapSize,
  layoutBitmapCard, regionBitmapSize, regionImageSizes, renderSceneRegionToCanvas,
} from '../editor/renderFrameBitmap.ts'
import type { PictureSource } from '../editor/renderFrameBitmap.ts'
import { DomCardMeasurer, inArrangedFrame, resetTypography } from '../editor/sceneLayer.ts'
import { videoSize } from '../editor/videoMedia.ts'
import { DEFAULT_BOARD_STYLE } from '../model/appearance.ts'
import { isLibraryFontId, type FontLibrary } from '../model/fontLibrary.ts'
import { arrangedLayout, reachOf } from '../model/frameLayout.ts'
import { withItemCodes } from '../model/itemCodes.ts'
import { Scene } from '../model/proposals/scene.ts'
import { boxOf, STAND_IN_IMAGE } from '../model/sizes.ts'
import type { BoardDoc, TextRecord } from '../model/types.ts'
import type { Rect, Size } from '../model/viewport.ts'
import { pictureRegion, type RegionItem } from '../persistence/liveClient.ts'
import type {
  MeasuredBox, RenderDraftRequest, RenderDraftResult, RenderTargetRequest, RenderTargetResult, YurifulPreviewBridge,
} from './protocol.ts'

function bytes(base64: string) {
  const binary = atob(base64)
  const data = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i)
  return data
}

async function fetchLocal(url: string) {
  const response = await fetch(url, { mode: 'same-origin' })
  if (!response.ok) throw Error(`Could not load ${url} (${response.status}).`)
  return response
}

const vaultFonts: FontLibrary = {
  list: async () => [],
  read: async id => new Uint8Array(await (await fetchLocal(`/api/fonts/${id}`)).arrayBuffer()),
  importFont: async () => { throw Error('Previews cannot import fonts.') },
}

// The document's FontFaceSet and the SVG font registry are both shared by every
// call on this page. Keep them installed through SVG decoding, even on failure.
async function withFonts<T>(sources: { id: string; dataBase64?: string }[], draw: () => Promise<T>) {
  const fonts = new ImportedFonts(vaultFonts, document, resetTypography)
  try {
    for (const { id, dataBase64 } of sources) {
      if (!isLibraryFontId(id)) throw Error('Invalid font')
      await fonts.load(id, dataBase64 === undefined ? undefined : bytes(dataBase64))
    }
    await document.fonts.ready
    resetTypography()
    return await draw()
  } finally {
    fonts.dispose()
    resetTypography()
  }
}

function layout(doc: BoardDoc, images: ReadonlyMap<string, PictureSource>) {
  const arranged = new Set(doc.frames.filter(f => arrangedLayout(f.layout)).map(f => f.id))
  const host = bitmapCardHost()
  const measurer = new DomCardMeasurer()
  function measure(rec: TextRecord) {
    const { body, size } = layoutBitmapCard(host, inArrangedFrame(rec, arranged), measurer)
    body.remove()
    return size
  }
  try {
    // Even an unchanged slot width may have a stale, one-line height. Measure
    // before settling, and let Scene ask again when a slot changes the wrap.
    const objects = doc.objects.map(rec => {
      if (rec.type !== 'text') {
        if (rec.sourceWidth && rec.sourceHeight) return rec
        const id = rec.type === 'image' ? rec.assetId : rec.posterAssetId
        const src = id && images.get(id)
        const natural = src ? ('sourceWidth' in src ? { width: src.sourceWidth, height: src.sourceHeight } : { width: src.naturalWidth, height: src.naturalHeight }) : undefined
        const size = rec.type === 'video' ? videoSize(rec, natural) : natural ?? STAND_IN_IMAGE
        return { ...rec, sourceWidth: size.width, sourceHeight: size.height }
      }
      const { width, height } = measure(rec)
      return { ...rec, width, drawnHeight: height }
    })
    const scene = new Scene({ ...doc, objects }, { textHeight: rec => measure(rec).height })
    scene.settle(true)
    const board = { ...doc, ...scene.state(doc) }
    // boxOf applies the Rows scale and rotation after measuring the card's own size.
    const cards: MeasuredBox[] = board.objects.map(rec => ({
      id: rec.id, kind: rec.type, ...boxOf(rec, board),
      ...(rec.code && { code: rec.code }),
      ...(rec.frameId && { frameId: rec.frameId }),
      ...(rec.type === 'text' && { drawnHeight: rec.drawnHeight }),
    }))
    board.frames = board.frames.map(f => {
      if (!arranged.has(f.id)) return f
      const members = cards.filter(c => c.frameId === f.id).map(c => ({
        id: c.id, left: c.left, top: c.top, width: c.right - c.left, height: c.bottom - c.top,
      }))
      return { ...f, ...reachOf(f, members) }
    })
    const frames: MeasuredBox[] = board.frames.map(f => ({
      id: f.id, kind: 'frame', ...boxOf(f, board), ...(f.code && { code: f.code }),
    }))
    return { board, boxes: [...frames, ...cards], measurer }
  } finally {
    host.remove()
  }
}

function boardRegion(boxes: MeasuredBox[]): Rect {
  if (!boxes.length) return { left: -40, top: -40, right: 40, bottom: 40 }
  return {
    left: Math.min(...boxes.map(b => b.left)) - 40,
    top: Math.min(...boxes.map(b => b.top - (b.kind === 'frame' ? 36 : 0))) - 40,
    right: Math.max(...boxes.map(b => b.right)) + 40,
    bottom: Math.max(...boxes.map(b => b.bottom)) + 40,
  }
}

function targetRegion(target: string | null, board: BoardDoc, boxes: MeasuredBox[]): Rect {
  const view = boardRegion(boxes)
  if (target === null || /^board$/i.test(target.trim())) return view
  const names = new Map(board.frames.map(f => [f.id, f.name]))
  const items: RegionItem[] = boxes.map(box => ({
    id: box.id, kind: box.kind === 'video' ? 'image' : box.kind, name: names.get(box.id), code: box.code, box,
  }))
  const found = pictureRegion(target, { items, selectedIds: [], view })
  if ('error' in found) throw Error(found.error)
  return found.region
}

async function decodeImage(blob: Blob, source: Size | undefined, target: Size): Promise<PictureSource> {
  const bitmap = await decodePreviewImage(blob, source, target)
  if (bitmap) return bitmap
  // Formats such as SVG may be supported only by the browser's image element.
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function paint(
  doc: BoardDoc, targetName: string | null, sizeOf: (region: Rect) => Size,
  load: (id: string) => Promise<Blob>,
) {
  const images = new Map<string, PictureSource>()
  try {
    let scene = layout(doc, images)
    let region = targetRegion(targetName, scene.board, scene.boxes)
    // Older boards can lack original dimensions. Decode every such asset up front so
    // an image wider than the 400 px stand-in is never culled before we know its real pixels.
    const unknown = new Set(doc.objects.flatMap(o => {
      if (o.type === 'text' || (o.sourceWidth && o.sourceHeight)) return []
      return o.type === 'image' ? [o.assetId] : o.posterAssetId ? [o.posterAssetId] : []
    }))
    if (unknown.size) {
      for (const id of unknown) {
        try { images.set(id, await decodeImage(await load(id), undefined, STAND_IN_IMAGE)) }
        catch { /* missing or unreadable asset stays unloaded */ }
      }
      if (images.size) {
        scene = layout(doc, images)
        region = targetRegion(targetName, scene.board, scene.boxes)
      }
    }
    const { board, measurer } = scene
    const size = sizeOf(region)
    const scale = size.width / (region.right - region.left)
    for (const [id, { source, target }] of regionImageSizes(board, region, scale).wanted) {
      if (!images.has(id)) images.set(id, await decodeImage(await load(id), source, target))
    }
    const picture = await renderSceneRegionToCanvas(board, region, {
      size, measurer, getImage: id => images.get(id),
      cardSize: rec => rec.drawnHeight === undefined ? undefined : { width: rec.width, height: rec.drawnHeight },
      boardStyle: board.appearance?.style ?? DEFAULT_BOARD_STYLE,
      paintFrames: true, paintFrameNames: true, paintWires: true,
    })
    return { ...picture, size, measured: scene.boxes }
  } finally {
    for (const src of images.values()) if ('sourceWidth' in src && 'close' in src.image) src.image.close()
  }
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1]!)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

async function renderDraft(request: RenderDraftRequest): Promise<RenderDraftResult> {
  return withFonts(request.fonts, async () => {
    const limit = Number.isFinite(request.maxSide) ? Math.max(1, Math.floor(request.maxSide!)) : 1600
    const sizeOf = (r: Rect) => frameBitmapSize({ width: r.right - r.left, height: r.bottom - r.top }, limit)
    const assets = new Map(request.assets.map(a => [a.id, a]))
    const { canvas, size, measured } = await paint(request.doc, null, sizeOf, async id => {
      const asset = assets.get(id)
      if (!asset) throw Error(`Missing preview image ${id}.`)
      return new Blob([bytes(asset.dataBase64)], { type: asset.mimeType })
    })
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('The picture could not be encoded.')), 'image/png')
    })
    return { ok: true, mimeType: 'image/png', dataBase64: await base64(png), ...size, boxes: measured }
  })
}

async function renderTarget(request: RenderTargetRequest): Promise<RenderTargetResult> {
  const target = request.target.trim()
  if (/^(viewport|selection)$/i.test(target)) {
    return { ok: false, error: 'A picture of the current view/selection needs a Yuriful tab open on the board.' }
  }
  return withFonts(request.fontIds.map(id => ({ id })), async () => {
    const sizeOf = (r: Rect) => regionBitmapSize(r, request.width)
    const { canvas, boxes, size } = await paint(withItemCodes(null, request.doc), target, sizeOf, async id => {
      const url = request.assetUrls[id]
      if (!url) throw Error(`Missing board image ${id}.`)
      return (await fetchLocal(url)).blob()
    })
    const ctx = canvas.getContext('2d')
    if (request.labels && ctx) drawItemLabels(ctx, boxes, size)
    const legend = boxes.flatMap(b => b.code ? [{ id: b.id, code: b.code, kind: b.kind }] : [])
    const blob = await canvasToWebpBlob(canvas, 0.8)
    if (blob.type !== 'image/webp') throw Error('The browser could not encode WebP.')
    return { ok: true, mimeType: 'image/webp', dataBase64: await base64(blob), ...size, legend }
  })
}

export function createPreviewBridge(): YurifulPreviewBridge {
  let idle = Promise.resolve()
  function run<T>(draw: () => Promise<T>) {
    const job = idle.then(draw).catch((error: unknown) => ({
      ok: false as const, error: error instanceof Error ? error.message : 'Could not draw the preview.',
    }))
    idle = job.then(() => {})
    return job
  }
  return {
    renderDraft: request => run(() => renderDraft(request)),
    renderTarget: request => run(() => renderTarget(request)),
  }
}
