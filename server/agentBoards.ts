import { parseOutline } from '../src/model/agentOutline.ts'
import type { OutlineFrame } from '../src/model/agentOutline.ts'
import { captionPlacement } from '../src/model/captions.ts'
import { normalizeFrameName, normalizeTitle } from '../src/model/doc.ts'
import { newId } from '../src/model/id.ts'
import { withItemCodes } from '../src/model/itemCodes.ts'
import { Scene } from '../src/model/proposals/scene.ts'
import { vaultFonts } from './vaultFonts.ts'
import { boardDesign } from './boardDesign.ts'
import type { RenderDraftRequest } from '../src/render/protocol.ts'
import { newCaption } from '../src/model/proposals/shared.ts'
import type { DraftImage } from '../src/model/proposals/index.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord } from '../src/model/types.ts'
import { NEW_BOARD } from '../src/persistence/vaultApi.ts'
import { boardDraftFingerprint, sha256Hex } from './previewGate.ts'
import { ask, checkBeforeUpload, formatChecks, readImages, uploadBody } from './agentProposals.ts'
import type { Proposer } from './agentProposals.ts'
import { imageInfo } from './imageInfo.ts'
import type { LiveAnswer } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { fetchOutlineImage } from './outlineImage.ts'
import { confirmImages } from './proposals.ts'
import { checkFolder, chooseBoard, docOf } from './readingFolder.ts'

interface BoardRequest {
  title: string
  request: string
  outline: string
  style?: unknown
}

function readOutline(input: Record<string, unknown>) {
  const { title, request, outline } = input
  if (typeof title !== 'string' || !title.trim() || title.length > 120) throw new Error('Give the board a title of up to 120 characters.')
  if (typeof request !== 'string' || !request.trim() || request.length > 200 || /[\n\r]/.test(request)) throw new Error('Give the request in one line of up to 200 characters.')
  if (typeof outline !== 'string') throw new Error('Give a Markdown outline.')
  const result = parseOutline(outline)
  if (!result.ok) throw new Error(result.reason)
  if (!result.frames.length) throw new Error('Start a frame with a ## heading.')
  for (const f of result.frames) {
    if (normalizeFrameName(f.name) !== f.name) throw new Error('Use frame names of up to 80 characters with single spaces.')
  }
  return { outline, title: normalizeTitle(title), request: request.trim(), frames: result.frames, design: boardDesign(input.style, result.frames) }
}

function outlineSources(frames: OutlineFrame[]) {
  const sources = new Map<string, string>()
  for (const frame of frames) for (const c of frame.cards) {
    if (c.kind === 'image' && !sources.get(c.source)) sources.set(c.source, c.description)
  }
  return sources
}

async function outlineImages(frames: OutlineFrame[], who: Proposer, preview: boolean) {
  const sources = outlineSources(frames)
  if (who.remote && [...sources.keys()].some(source => !/^https?:\/\//i.test(source) && !who.uploads?.has(source))) {
    throw new Error('Remote outlines require attached pictures or public HTTP or HTTPS image addresses.')
  }
  const ready = []
  let bytesRead = 0
  for (const source of sources.keys()) {
    let image
    if (/^https?:\/\//i.test(source)) {
      const { bytes, name } = await fetchOutlineImage(source, 32 * 1024 * 1024)
      const info = imageInfo(bytes)
      if (!info) throw new Error('The address did not return a supported picture.')
      image = { file: name, bytes, info }
    } else {
      if (/^[a-z][\w+.-]*:/i.test(source) && !/^[a-z]:[\\/]/i.test(source)) throw new Error('Use a local picture file or an HTTP or HTTPS address.')
      const { good, refused } = readImages([{ kind: 'add-image', file: source }], who)
      if (!good[0]) throw new Error(refused.get(source) ?? 'Give the picture a file name.')
      image = good[0]
    }
    bytesRead += image.bytes.length
    if (preview && bytesRead > 128 * 1024 * 1024) throw Error('Preview up to 128 MB of pictures at a time.')
    ready.push({ source, image, description: sources.get(source) })
  }
  return ready
}

/** Use the creation path up to (but never including) uploads or vault writes. */
export async function previewAgentBoard(given: BoardRequest, who: Proposer, folder = '.'): Promise<LiveAnswer> {
  try {
    if (given.outline.length > 100_000) throw Error('Preview up to 100,000 characters at a time.')
    const { frames, title, design } = readOutline({ ...given })
    if (frames.reduce((n, f) => n + f.cards.length + 1, 0) > 1000) throw Error('Preview up to 1,000 frames and items at a time.')
    const fonts: RenderDraftRequest['fonts'] = []
    for (const id of design.fonts) fonts.push({ id, dataBase64: Buffer.from(await vaultFonts(folder).read(id)).toString('base64') })
    const ready = await outlineImages(frames, who, true)
    const images = new Map<string, DraftImage>()
    const assets: RenderDraftRequest['assets'] = []
    for (const { source, image } of ready) {
      const asset = newId()
      images.set(source, { asset, width: image.info.width, height: image.info.height })
      assets.push({ id: asset, mimeType: image.info.type, dataBase64: image.bytes.toString('base64') })
    }
    const draft: RenderDraftRequest = { doc: makeBoard(title, frames, images, design), assets, fonts }
    const running = await findRunningVault(folder)
    if (!running) throw Error('Start Yuriful on this folder to preview a board.')
    const reply = await ask(running, 'POST', '/api/preview/board', JSON.stringify({ ...draft, outline: given.outline, style: given.style }), 'application/json', who.agent)
    const result = reply?.json
    if ((!result?.ok && result?.error !== 'check-failed') || typeof result.dataBase64 !== 'string' || result.mimeType !== 'image/png') {
      throw Error(String(result?.detail ?? 'Yuriful could not preview the board.'))
    }
    const image = { data: result.dataBase64, mimeType: result.mimeType }
    const checks = formatChecks(result.refusals, result.warnings, 'Revise the board and preview it again.')
    if (result.error === 'check-failed') return { ok: false, sentence: checks, image }
    return { ok: true, text: checks ? 'Draft only.\n' + checks : 'Draft only.', image }
  } catch (e) {
    return { ok: false, sentence: e instanceof Error ? e.message : 'Yuriful could not preview the board.' }
  }
}

/** Only the agent process reads local files. The vault independently checks the uploaded images. */
export async function createAgentBoard(folder: string, given: BoardRequest, who: Proposer = {}): Promise<LiveAnswer> {
  try {
    checkFolder(folder)
    const { frames, design } = readOutline({ ...given })
    const running = await findRunningVault(folder)
    if (!running) throw new Error('Start Yuriful on this folder to create a board.')
    if (given.style !== undefined && !running.boardDesign) throw Error('Restart Yuriful from the updated installation before creating a styled board.')
    if (design.custom && !running.customStyles) throw Error('Restart Yuriful from the updated installation before using imported fonts or fills.')
    for (const id of design.fonts) await vaultFonts(folder).read(id)
    const ready = await outlineImages(frames, who, false)
    if (ready.length) {
      const hashes = new Map(ready.map(({ source, image }) => [source, sha256Hex(image.bytes)]))
      await checkBeforeUpload(running, who.agent, boardDraftFingerprint(given.outline, given.style, hashes))
    }
    const images: Record<string, DraftImage> = Object.create(null)
    for (const { source, image, description } of ready) {
      const asset = newId()
      const reply = await ask(running, 'PUT', `/api/assets/${asset}?board=${NEW_BOARD}&agentBoard=1`, uploadBody(image, asset, /^https?:/i.test(source) ? source.split(/[?#]/)[0] : undefined, description), 'application/octet-stream', who.agent)
      if (!reply?.json.ok) throw new Error(String(reply?.json.detail ?? 'Yuriful could not store the picture.'))
      images[source] = { asset, width: image.info.width, height: image.info.height }
    }
    const body = JSON.stringify({ ...given, run: who.run ?? newId(), images })
    const reply = await ask(running, 'POST', '/api/agent-boards', body, 'application/json', who.agent)
    if (!reply?.json.ok) throw new Error(String(reply?.json.detail ?? 'Check All boards before trying again. Yuriful could not confirm the save.'))
    return { ok: true, text: `Created ${String(reply.json.file)}. Open it in All boards.\n` }
  } catch (e) {
    return { ok: false, sentence: e instanceof Error ? e.message : 'Yuriful could not create the board.' }
  }
}

export async function renameAgentBoard(folder: string, given: { board: string; title: string }, who: Proposer = {}): Promise<LiveAnswer> {
  try {
    checkFolder(folder)
    if (typeof given.title !== 'string' || !given.title.trim() || given.title.length > 120) throw Error('Give the board a title of up to 120 characters.')
    const board = await chooseBoard(folder, given.board)
    const running = await findRunningVault(folder)
    if (!running) throw Error('Start Yuriful on this folder to rename a board.')
    const title = normalizeTitle(given.title)
    if (title === board.doc.title) return { ok: true, text: `“${title}” already has that title.\n` }
    const body = JSON.stringify({ id: board.id, title: given.title, run: who.run ?? newId() })
    const reply = await ask(running, 'POST', `/api/boards/${encodeURIComponent(board.file)}/rename`, body, 'application/json', who.agent ?? 'Agent')
    if (!reply?.json.ok) throw Error(String(reply?.json.detail ?? 'Check All boards before trying again. Yuriful could not confirm the rename.'))
    return { ok: true, text: `Renamed “${board.doc.title}” to “${title}” (\`${String(reply.json.file)}\`).\n` }
  } catch (e) {
    return { ok: false, sentence: e instanceof Error ? e.message : 'Yuriful could not rename the board.' }
  }
}

export function readAgentBoard(folder: string, input: Record<string, unknown>) {
  const { frames, title, request, design, outline } = readOutline(input)
  const { run, images } = input
  if (typeof run !== 'string' || !/^[\w-]{1,128}$/.test(run)) throw new Error('Give this run a valid name.')
  if (!images || typeof images !== 'object' || Array.isArray(images)) throw new Error('List the uploaded images.')
  const found = confirmImages(folder, images as Record<string, DraftImage>)
  const doc = makeBoard(title, frames, found, design)
  if (found.size !== outlineSources(frames).size) throw Error('Upload only pictures named in the outline.')
  return { request, run, outline, style: input.style, images: found, doc }
}

/** Rebuild the gated preview from the actual outline. A different supplied doc cannot earn a pass.
 * The agent sends one asset per source in first occurrence order, as in outlineImages. */
export function previewBoardFromOutline(outline: string, style: unknown, assets: { id: string; width: number; height: number; hash: string }[]) {
  if (outline.length > 100_000) throw Error('Preview up to 100,000 characters at a time.')
  const { frames, design } = readOutline({ title: 'Preview', request: 'Preview', outline, style })
  if (frames.reduce((n, f) => n + f.cards.length + 1, 0) > 1000) throw Error('Preview up to 1,000 frames and items at a time.')
  const sources = outlineSources(frames)
  if (sources.size !== assets.length) throw Error('Check the pictures in the outline.')
  const images = new Map<string, DraftImage>()
  const hashes = new Map<string, string>()
  for (const source of sources.keys()) {
    const { id, width, height, hash } = assets[images.size]!
    images.set(source, { asset: id, width, height })
    hashes.set(source, hash)
  }
  return { doc: makeBoard('Preview', frames, images, design), fingerprint: boardDraftFingerprint(outline, style, hashes) }
}

function makeBoard(title: string, outline: OutlineFrame[], images: Map<string, DraftImage>, design: ReturnType<typeof boardDesign>): BoardDoc {
  let left = 64
  const frames: FrameRecord[] = outline.map(({ name, layout }) => {
    const f = design.frames.get(name)
    const width = f?.width ?? (layout === 'column' ? 432 : 720)
    const frame = {
      id: newId(), name, width, height: f?.height ?? 320, left: f?.left ?? left, top: f?.top ?? 96,
      ...(f?.fill && { fill: f.fill.toLowerCase() }), ...(!f?.freeform && { layout }), ...(f?.columns && { columns: f.columns }),
    }
    left = frame.left + width + design.gap
    return frame
  })
  const byName = new Map(frames.map(f => [f.name, f]))
  const objects: ObjectRecord[] = []
  const board = docOf({ title, frames, objects, ...(design.appearance && { appearance: design.appearance }) })
  for (const [i, frame] of frames.entries()) {
    const section = outline[i]!
    for (const name of section.links) {
      const to = byName.get(name)
      if (!to || to === frame) throw new Error(`Check the link to ${name}.`)
      const dx = to.left - frame.left
      const dy = to.top - frame.top
      const vertical = Math.abs(dy) > Math.abs(dx)
      ;(board.wires ??= []).push({
        id: newId(), fromFrameId: frame.id, toFrameId: to.id, arrow: true,
        fromEdge: vertical ? dy > 0 ? 'bottom' : 'top' : dx > 0 ? 'right' : 'left',
        toEdge: vertical ? dy > 0 ? 'top' : 'bottom' : dx > 0 ? 'left' : 'right',
      })
    }
    for (const [index, card] of section.cards.entries()) {
      const style = design.frames.get(frame.name)?.cards?.[index]
      const background = style?.background?.toLowerCase()
      const paper = background && background !== 'transparent' ? { captionBackground: background } : {}
      const base = { id: newId(), frameId: frame.id, left: frame.left + (style?.left ?? 0), top: frame.top + (style?.top ?? 0), angle: 0 }
      if (card.kind === 'text') {
        objects.push({ ...base, type: 'text', ...design.typography(style), width: style?.width ?? 400, ...(style?.surface !== 'bare' && background !== 'transparent' && { surface: 'card' as const }), ...paper, ...card.content })
        continue
      }
      const pic = images.get(card.source)
      if (!pic || 'refusal' in pic) throw new Error(pic?.refusal ?? 'The outline names a missing picture.')
      const scale = style?.width ? style.width / pic.width : 1
      const image: ImageRecord = { ...base, type: 'image', assetId: pic.asset, sourceWidth: pic.width, sourceHeight: pic.height, scaleX: scale, scaleY: scale, ...(card.description && { agentDescription: card.description }) }
      objects.push(image)
      if (card.caption) {
        const bounds = { left: base.left, top: base.top, right: base.left + pic.width * scale, bottom: base.top + pic.height * scale }
        const type = design.typography(style)
        const placement = captionPlacement(bounds, undefined, { width: 0, height: 0, fontSize: type.fontSize })
        objects.push({ ...newCaption(newId(), image, bounds, card.caption, frames), ...type, ...paper, ...placement })
      }
    }
  }
  // The saved order and placeholder boxes are usable offline. The tab fits real text on open.
  const scene = new Scene(board)
  scene.settle(true)
  return withItemCodes(null, docOf(scene.state(board)))
}
