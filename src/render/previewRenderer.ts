import { ImportedFonts } from '../editor/importedFonts.ts'
import {
  bitmapCardHost, canvasToWebpBlob, decodePreviewImage, drawItemLabels, frameBitmapSize,
  layoutBitmapCard, regionBitmapSize, regionImageSizes, renderSceneRegionToCanvas,
} from '../editor/renderFrameBitmap.ts'
import type { PictureSource } from '../editor/renderFrameBitmap.ts'
import { DomCardMeasurer, inArrangedFrame, resetTypography } from '../editor/sceneLayer.ts'
import { probeAndExtractVideoUrl, videoSize } from '../editor/videoMedia.ts'
import { DEFAULT_BOARD_STYLE } from '../model/appearance.ts'
import { isLibraryFontId, type FontLibrary } from '../model/fontLibrary.ts'
import { arrangedLayout, reachOf } from '../model/frameLayout.ts'
import { newId } from '../model/id.ts'
import { withItemCodes } from '../model/itemCodes.ts'
import { resolvePendingBatch, type WaitingBox } from '../model/proposals/pendingBatch.ts'
import { resolveRows } from '../model/proposals/resolve.ts'
import { Scene } from '../model/proposals/scene.ts'
import type { Proposal, ResolvedItem } from '../model/proposals/types.ts'
import { boxOf, STAND_IN_IMAGE } from '../model/sizes.ts'
import type { BoardDoc, StoredAsset, TextRecord } from '../model/types.ts'
import type { Rect, Size } from '../model/viewport.ts'
import { pictureRegion, type RegionItem } from '../persistence/liveClient.ts'
import { checkPreview, type ProposalScope } from './previewChecks.ts'
import {
  textMeasureKey,
  type ExtractVideoRequest, type ExtractVideoResult,
  type MeasuredBox, type MeasuredLayout, type PreviewAssetPayload, type PreviewImageResult, type ProposalHighlight,
  type RenderDraftRequest, type RenderDraftResult, type RenderProposalRequest, type RenderProposalResult,
  type RenderTargetRequest, type RenderTargetResult, type YurifulPreviewBridge,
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

function withVaultFonts<T>(ids: string[], draw: () => Promise<T>) {
  return withFonts(ids.map(id => ({ id })), draw)
}

function highlight(row: ResolvedItem, before: Scene, after: Scene): ProposalHighlight {
  const { n } = row
  switch (row.kind) {
    case 'add-frame':
    case 'add-text':
      return { n, ids: [row.record.id] }
    case 'add-image':
    case 'add-video':
      return { n, ids: row.caption ? [row.record.id, row.caption.id] : [row.record.id] }
    case 'add-wire': {
      const { fromFrameId, toFrameId } = row.record
      return { n, ids: [], rects: [fromFrameId, toFrameId].flatMap(id => after.box(id) ?? []) }
    }
    case 'delete':
      return { n, ids: [], rects: [row.id].flatMap(id => before.box(id) ?? []) }
    case 'move':
      return { n, ids: row.moves.map(m => m.id) }
    case 'caption':
      return { n, ids: [after.captionOf(row.imageId)?.id ?? row.imageId] }
    default:
      return { n, ids: [row.id] }
  }
}

function measureObjects(
  doc: BoardDoc, images: ReadonlyMap<string, PictureSource>, measure: (rec: TextRecord) => Size,
) {
  return doc.objects.map(rec => {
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
}

function resolveProposal(
  doc: BoardDoc, proposal: Proposal, noteWords: Record<string, string> | undefined,
  images: ReadonlyMap<string, PictureSource>, others: readonly Proposal[] = [],
): { ok: true; doc: BoardDoc; highlights: ProposalHighlight[]; measuredLayout: MeasuredLayout; scope: ProposalScope; waiting: WaitingBox[] } | { ok: false; refusals: string[] } {
  const arranged = new Set(doc.frames.filter(f => arrangedLayout(f.layout)).map(f => f.id))
  const host = bitmapCardHost()
  const measurer = new DomCardMeasurer()
  const before: Record<string, { width: number; height: number }> = Object.create(null)
  const byKey: Record<string, { width: number; height: number }> = Object.create(null)
  function measure(rec: TextRecord & { inLayout?: boolean }) {
    const input = rec.inLayout !== undefined ? rec : inArrangedFrame(rec, arranged)
    const { body, size } = layoutBitmapCard(host, input, measurer)
    body.remove()
    byKey[textMeasureKey(input)] = size
    return size
  }
  try {
    const sizer = { textHeight: (rec: TextRecord) => measure(rec).height, looseWidth: (rec: TextRecord) => measure(rec).width }
    const objects = measureObjects(doc, images, rec => {
      const size = measure(rec)
      before[rec.id] = size
      return size
    })
    const beforeScene = new Scene({ ...doc, objects }, sizer)
    beforeScene.settle(true)
    const settledBefore: BoardDoc = { ...doc, ...beforeScene.state(doc) }
    const notes = noteWords ? (file: string) => (Object.hasOwn(noteWords, file) ? noteWords[file]! : null) : undefined
    const { shadow, waiting } = resolvePendingBatch(settledBefore, others, sizer, { noteWords: notes })
    const resolved = resolveRows(proposal.items, proposal, settledBefore, sizer, newId, notes, shadow)
    if (resolved.unresolved.length) {
      return { ok: false, refusals: resolved.unresolved.map(r => `${r.n}. ${r.why}`) }
    }
    const afterDoc = withItemCodes(settledBefore, { ...settledBefore, ...resolved.board })
    for (const f of afterDoc.frames) if (arrangedLayout(f.layout)) arranged.add(f.id)
    const afterScene = new Scene(afterDoc, sizer)
    afterScene.settle(true)
    const highlights = resolved.resolved.map(row => highlight(row, beforeScene, afterScene))
    const scope = {
      ids: new Set(highlights.flatMap(h => h.ids)),
      restyled: new Set(resolved.resolved.flatMap(row => row.kind === 'style' ? [row.id] : [])),
      before: measuredScene(settledBefore).board,
    }
    // Several answers to one request are meant to be alternatives, so they may share a place.
    const clear = waiting.filter(box => proposal.request === undefined || box.request !== proposal.request)
    return { ok: true, doc: afterDoc, highlights, measuredLayout: { before, byKey }, scope, waiting: clear }
  } finally {
    host.remove()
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
    const objects = measureObjects(doc, images, measure)
    const scene = new Scene({ ...doc, objects }, { textHeight: rec => measure(rec).height })
    scene.settle(true)
    return { ...measuredScene({ ...doc, ...scene.state(doc) }), measurer }
  } finally {
    host.remove()
  }
}

function measuredScene(doc: BoardDoc) {
  const board = { ...doc }
  // boxOf applies the Rows scale and rotation after measuring the card's own size.
  const cards: MeasuredBox[] = board.objects.map(rec => ({
    id: rec.id, kind: rec.type, ...boxOf(rec, board),
    ...(rec.code && { code: rec.code }),
    ...(rec.frameId && { frameId: rec.frameId }),
    ...(rec.type === 'text' && { drawnHeight: rec.drawnHeight }),
  }))
  board.frames = board.frames.map(f => {
    if (!arrangedLayout(f.layout)) return f
    const members = cards.filter(c => c.frameId === f.id).map(c => ({
      id: c.id, left: c.left, top: c.top, width: c.right - c.left, height: c.bottom - c.top,
    }))
    return { ...f, ...reachOf(f, members) }
  })
  const frames: MeasuredBox[] = board.frames.map(f => ({
    id: f.id, kind: 'frame', ...boxOf(f, board), ...(f.code && { code: f.code }),
  }))
  return { board, boxes: [...frames, ...cards] }
}

function withTitle(box: MeasuredBox): Rect {
  return box.kind === 'frame' ? { ...box, top: box.top - 36 } : box
}

function bounds(rects: Rect[]): Rect {
  return {
    left: Math.min(...rects.map(r => r.left)), top: Math.min(...rects.map(r => r.top)),
    right: Math.max(...rects.map(r => r.right)), bottom: Math.max(...rects.map(r => r.bottom)),
  }
}

function pad(r: Rect, x: number, y = x): Rect {
  return { left: r.left - x, top: r.top - y, right: r.right + x, bottom: r.bottom + y }
}

function boardRegion(boxes: MeasuredBox[], changed?: Rect): Rect {
  const rects = boxes.map(withTitle)
  // A removed item can lie outside the remaining board, or be its last item.
  if (changed) rects.push(changed)
  return pad(rects.length ? bounds(rects) : { left: 0, top: 0, right: 0, bottom: 0 }, 40)
}

type Badge = { n: number; rect: Rect }

function changeBadges(boxes: MeasuredBox[], highlights: ProposalHighlight[]): Badge[] {
  const byId = new Map(boxes.map(box => [box.id, withTitle(box)]))
  const badges: Badge[] = []
  for (const { n, ids, rects } of highlights) {
    for (const id of ids) {
      const rect = byId.get(id)
      if (rect) badges.push({ n, rect })
    }
    for (const rect of rects ?? []) badges.push({ n, rect })
  }
  return badges
}

function closeRegion(boxes: MeasuredBox[], changed: Rect): Rect {
  const near = pad(changed, 120)
  const frames = boxes.filter(b => b.kind === 'frame').map(withTitle).filter(f =>
    f.left <= near.right && f.right >= near.left && f.top <= near.bottom && f.bottom >= near.top)
  const r = bounds([changed, ...frames])
  return pad(r, Math.max(60, (240 - (r.right - r.left)) / 2), Math.max(60, (160 - (r.bottom - r.top)) / 2))
}

function drawChanges(canvas: HTMLCanvasElement, region: Rect, badges: Badge[], outline?: Rect) {
  const ctx = canvas.getContext('2d')!
  const x = (left: number) => (left - region.left) * canvas.width / (region.right - region.left)
  const y = (top: number) => (top - region.top) * canvas.height / (region.bottom - region.top)
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  if (outline) {
    const left = Math.round(x(outline.left))
    const top = Math.round(y(outline.top))
    const width = Math.max(1, Math.round(x(outline.right)) - left)
    const height = Math.max(1, Math.round(y(outline.bottom)) - top)
    ctx.setLineDash([10, 6])
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 6
    ctx.strokeRect(left, top, width, height)
    ctx.strokeStyle = '#2563eb'
    ctx.lineWidth = 2
    ctx.strokeRect(left, top, width, height)
    ctx.setLineDash([])
  }

  // Keep the numbers upright and the same pixel size across views, shrinking
  // only when the whole bitmap is too small to fit the pill and its halo.
  ctx.font = 'bold 16px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 2
  ctx.strokeStyle = '#ffffff'
  const placed: Rect[] = []
  for (const { n, rect } of badges) {
    const label = String(n)
    const width = Math.max(28, Math.ceil(ctx.measureText(label).width) + 14)
    const scale = Math.min(1, canvas.width / (width + 4), canvas.height / 32)
    const place = (at: number, length: number, room: number) =>
      Math.max(2, Math.min(Math.round(at / scale - length / 2), room / scale - length - 2))
    let left = place(x(rect.left), width, canvas.width)
    let top = place(y(rect.top), 28, canvas.height)
    const maxLeft = canvas.width / scale - width - 2
    const maxTop = canvas.height / scale - 28 - 2
    // Offset coincident badges so an earlier change number is never hidden under a later one.
    const overlaps = (l: number, t: number) => {
      const lx = l * scale, ty = t * scale, rx = (l + width) * scale, by = (t + 28) * scale
      return placed.find(p => lx < p.right + 2 && rx > p.left - 2 && ty < p.bottom + 2 && by > p.top - 2)
    }
    let dir: 'right' | 'left' = 'right'
    for (let guard = 0; guard <= placed.length; guard++) {
      const hit = overlaps(left, top)
      if (!hit) break
      const rightSlot = Math.round(hit.right / scale + 4)
      const leftSlot = Math.round(hit.left / scale - width - 4)
      const downSlot = Math.round(hit.bottom / scale + 4)
      if (dir === 'right' && rightSlot <= maxLeft) {
        left = rightSlot
      } else if (leftSlot >= 2) {
        dir = 'left'
        left = leftSlot
      } else if (downSlot <= maxTop) {
        dir = 'right'
        top = downSlot
      } else {
        break
      }
    }
    placed.push({ left: left * scale, top: top * scale, right: (left + width) * scale, bottom: (top + 28) * scale })
    ctx.save()
    ctx.scale(scale, scale)
    ctx.beginPath()
    ctx.roundRect(left, top, width, 28, 14)
    ctx.fillStyle = '#1e40af'
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.fillText(label, left + width / 2, top + 14)
    ctx.restore()
  }
  ctx.restore()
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

interface PaintOptions {
  draft?: boolean
  highlights?: ProposalHighlight[]
  proposal?: Proposal
  waiting?: readonly Proposal[]
  noteWords?: Record<string, string>
  draftAssets?: Set<string>
}

async function paint(
  doc: BoardDoc, targetName: string | null, sizeOf: (region: Rect) => Size,
  load: (id: string) => Promise<Blob>, options: PaintOptions = {},
) {
  const { proposal, noteWords, draftAssets } = options
  let activeDoc = doc
  let highlights = options.highlights ?? []
  let scope: ProposalScope | undefined = highlights.length ? { ids: new Set(highlights.flatMap(h => h.ids)) } : undefined
  const failedAssets = new Set<string>()
  let measuredLayout: MeasuredLayout | undefined
  let waiting: WaitingBox[] = []
  const images = new Map<string, PictureSource>()
  try {
    // Older boards can lack original dimensions. Decode every such asset up front so
    // an image wider than the 400 px stand-in is never culled or mis-anchored before we know its real pixels.
    const unknown = new Set(activeDoc.objects.flatMap(o => {
      if (o.type === 'text' || (o.sourceWidth && o.sourceHeight)) return []
      return o.type === 'image' ? [o.assetId] : o.posterAssetId ? [o.posterAssetId] : []
    }))
    for (const id of unknown) {
      try { images.set(id, await decodeImage(await load(id), undefined, STAND_IN_IMAGE)) }
      catch { /* missing or unreadable asset stays unloaded */ }
    }
    if (proposal) {
      const resolved = resolveProposal(activeDoc, proposal, noteWords, images, options.waiting)
      waiting = resolved.ok ? resolved.waiting : []
      if (!resolved.ok) return { ok: false as const, refusals: resolved.refusals }
      activeDoc = resolved.doc
      highlights = resolved.highlights
      scope = resolved.scope
      measuredLayout = resolved.measuredLayout
    }
    const scene = layout(activeDoc, images)
    let region = targetRegion(targetName, scene.board, scene.boxes)
    const { board, boxes, measurer } = scene
    const badges = highlights.length ? changeBadges(boxes, highlights) : []
    const changed = badges.length ? bounds(badges.map(b => b.rect)) : undefined
    if (changed) region = boardRegion(boxes, changed)
    const view = (region: Rect) => ({ region, size: sizeOf(region) })
    const overview = view(region)
    const close = highlights.length || proposal ? view(changed ? closeRegion(boxes, changed) : region) : undefined
    // Decode once, at the larger of the two views' needs for each asset.
    function imageSizes({ region, size }: typeof overview) {
      return regionImageSizes(board, region, size.width / (region.right - region.left)).wanted
    }
    const wanted = imageSizes(overview)
    if (close) {
      for (const [id, image] of imageSizes(close)) {
        const existing = wanted.get(id)
        if (!existing) wanted.set(id, image)
        else {
          existing.target.width = Math.max(existing.target.width, image.target.width)
          existing.target.height = Math.max(existing.target.height, image.target.height)
        }
      }
    }
    // A submitted picture still has to decode even if a later change removed it.
    if (scope && draftAssets) {
      for (const id of draftAssets) {
        if (!wanted.has(id)) wanted.set(id, { source: undefined, target: STAND_IN_IMAGE })
      }
    }
    // Decode any deleted pre-change pictures so contrast checks can compare against the old backdrop.
    if (scope?.before) {
      const kept = new Set(board.objects.map(o => o.id))
      for (const o of scope.before.objects) {
        if (o.type === 'text' || kept.has(o.id)) continue
        const id = o.type === 'image' ? o.assetId : o.posterAssetId
        if (!id || wanted.has(id) || images.has(id)) continue
        const source = o.sourceWidth && o.sourceHeight ? { width: o.sourceWidth, height: o.sourceHeight } : undefined
        wanted.set(id, { source, target: { width: 128, height: 128 } })
      }
    }
    for (const [id, { source, target }] of wanted) {
      if (images.has(id)) continue
      try { images.set(id, await decodeImage(await load(id), source, target)) }
      catch (error) {
        if (targetName !== null) throw error
        if (options.draft || draftAssets?.has(id)) failedAssets.add(id)
      }
    }
    const checks = options.draft || scope
      ? await checkPreview(board, boxes, images, failedAssets, scope, waiting)
      : undefined
    async function draw({ region, size }: typeof overview, outline?: Rect) {
      const picture = await renderSceneRegionToCanvas(board, region, {
        size, measurer, getImage: id => images.get(id),
        cardSize: rec => rec.drawnHeight === undefined ? undefined : { width: rec.width, height: rec.drawnHeight },
        boardStyle: board.appearance?.style ?? DEFAULT_BOARD_STYLE,
        paintFrames: true, paintFrameNames: true, paintWires: true,
      })
      if (badges.length) drawChanges(picture.canvas, region, badges, outline)
      return { ...picture, size }
    }
    const picture = await draw(overview, changed && pad(changed, 12))
    return { ok: true as const, ...picture, measured: boxes, checks, measuredLayout, close: close && await draw(close) }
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

async function extractVideo(request: ExtractVideoRequest): Promise<ExtractVideoResult> {
  const encode = async ({ type, bytes }: StoredAsset) => ({
    mimeType: type, dataBase64: await base64(new Blob([bytes], { type })),
  })
  try {
    const { sourceWidth, sourceHeight, durationSec, posterTimeSec, poster, keyframes } = await probeAndExtractVideoUrl(request.url, request.name)
    return {
      ok: true, sourceWidth, sourceHeight, ...(durationSec !== undefined && { durationSec }), posterTimeSec,
      poster: await encode(poster), keyframes: await Promise.all(keyframes.map(encode)),
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not read video.' }
  }
}

function previewSize(maxSide?: number) {
  const limit = Number.isFinite(maxSide) ? Math.max(1, Math.floor(maxSide!)) : 1600
  return (r: Rect) => frameBitmapSize({ width: r.right - r.left, height: r.bottom - r.top }, limit)
}

function imageLoader(payloads: PreviewAssetPayload[], urls?: Record<string, string>) {
  const assets = new Map(payloads.map(a => [a.id, a]))
  return async (id: string) => {
    const asset = assets.get(id)
    if (asset) return new Blob([bytes(asset.dataBase64)], { type: asset.mimeType })
    const url = urls?.[id]
    if (!url) throw Error(`Missing ${urls ? 'board' : 'preview'} image ${id}.`)
    return (await fetchLocal(url)).blob()
  }
}

async function png({ canvas, size }: { canvas: HTMLCanvasElement; size: Size }): Promise<PreviewImageResult> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('The picture could not be encoded.')), 'image/png')
  })
  return { mimeType: 'image/png', dataBase64: await base64(blob), ...size }
}

async function renderDraft(request: RenderDraftRequest): Promise<RenderDraftResult> {
  return withFonts(request.fonts, async () => {
    const picture = await paint(request.doc, null, previewSize(request.maxSide), imageLoader(request.assets), { draft: true })
    if (!picture.ok) return { ok: false, error: picture.refusals.join('\n') }
    return { ok: true, ...await png(picture), boxes: picture.measured, checks: picture.checks }
  })
}

async function renderProposal(request: RenderProposalRequest): Promise<RenderProposalResult> {
  return withVaultFonts(request.fontIds, async () => {
    const draftAssets = new Set(request.assets.map(a => a.id))
    for (const item of request.proposal?.items ?? []) {
      if (item.kind === 'add-image') draftAssets.add(item.asset)
      if (item.kind === 'add-video') draftAssets.add(item.posterAsset)
    }
    const picture = await paint(request.doc, null, previewSize(request.maxSide),
      imageLoader(request.assets, request.assetUrls), {
        highlights: request.highlights,
        proposal: request.proposal,
        waiting: request.waiting,
        noteWords: request.noteWords,
        draftAssets,
      })
    if (!picture.ok) return { ok: false, error: 'invalid-draft', refusals: picture.refusals }
    const overview = await png(picture)
    return {
      ok: true, overview,
      ...(picture.close && { close: await png(picture.close) }),
      boxes: picture.measured,
      ...(picture.checks && { checks: picture.checks }),
      ...(picture.measuredLayout && { measuredLayout: picture.measuredLayout }),
    }
  })
}

async function renderTarget(request: RenderTargetRequest): Promise<RenderTargetResult> {
  const target = request.target.trim()
  if (/^(viewport|selection)$/i.test(target)) {
    return { ok: false, error: 'A picture of the current view/selection needs a Yuriful tab open on the board.' }
  }
  return withVaultFonts(request.fontIds, async () => {
    const sizeOf = (r: Rect) => regionBitmapSize(r, request.width)
    const picture = await paint(withItemCodes(null, request.doc), target, sizeOf, imageLoader([], request.assetUrls))
    if (!picture.ok) return { ok: false, error: picture.refusals.join('\n') }
    const { canvas, boxes, size } = picture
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
    renderProposal: request => run(() => renderProposal(request)),
    extractVideo: request => run(() => extractVideo(request)),
  }
}
