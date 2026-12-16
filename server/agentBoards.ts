import { parseOutline } from '../src/model/agentOutline.ts'
import type { OutlineFrame } from '../src/model/agentOutline.ts'
import { normalizeFrameName, normalizeTitle } from '../src/model/doc.ts'
import { newId } from '../src/model/id.ts'
import { withItemCodes } from '../src/model/itemCodes.ts'
import { Scene } from '../src/model/proposals/scene.ts'
import { NEW_TEXT_FONT_SIZE, newCaption } from '../src/model/proposals/shared.ts'
import type { DraftImage } from '../src/model/proposals/index.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord } from '../src/model/types.ts'
import { NEW_BOARD } from '../src/persistence/vaultApi.ts'
import { ask, readImages, uploadBody } from './agentProposals.ts'
import type { Proposer } from './agentProposals.ts'
import { imageInfo } from './imageInfo.ts'
import type { LiveAnswer } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { fetchOutlineImage } from './outlineImage.ts'
import { confirmImages } from './proposals.ts'
import { checkFolder, docOf } from './readingFolder.ts'

interface BoardRequest {
  title: string
  request: string
  outline: string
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
  return { title: normalizeTitle(title), request: request.trim(), frames: result.frames }
}

/** Only the agent process reads local files. The vault independently checks the uploaded images. */
export async function createAgentBoard(folder: string, given: BoardRequest, who: Proposer = {}): Promise<LiveAnswer> {
  try {
    checkFolder(folder)
    const { frames } = readOutline({ ...given })
    const running = await findRunningVault(folder)
    if (!running) throw new Error('Start Yuriful on this folder to create a board.')
    const sources = new Map<string, string>()
    for (const frame of frames) for (const c of frame.cards) {
      if (c.kind === 'image' && !sources.get(c.source)) sources.set(c.source, c.description)
    }
    const images: Record<string, DraftImage> = Object.create(null)
    if (who.remote && [...sources.keys()].some(source => !/^https?:\/\//i.test(source) && !who.uploads?.has(source))) {
      throw new Error('Remote outlines require attached pictures or public HTTP or HTTPS image addresses.')
    }
    const ready = []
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
      ready.push({ source, image })
    }
    for (const { source, image } of ready) {
      const asset = newId()
      const reply = await ask(running, 'PUT', `/api/assets/${asset}?board=${NEW_BOARD}`, uploadBody(image, asset, /^https?:/i.test(source) ? source.split(/[?#]/)[0] : undefined, sources.get(source)), 'application/octet-stream', who.agent)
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

export function readAgentBoard(folder: string, input: Record<string, unknown>) {
  const { frames, title, request } = readOutline(input)
  const { run, images } = input
  if (typeof run !== 'string' || !/^[\w-]{1,128}$/.test(run)) throw new Error('Give this run a valid name.')
  if (!images || typeof images !== 'object' || Array.isArray(images)) throw new Error('List the uploaded images.')
  const found = confirmImages(folder, images as Record<string, DraftImage>)
  return { request, run, doc: makeBoard(title, frames, found) }
}

function makeBoard(title: string, outline: OutlineFrame[], images: Map<string, DraftImage>): BoardDoc {
  let left = 64
  const frames: FrameRecord[] = outline.map(({ name, layout }) => {
    const width = layout === 'column' ? 432 : 720
    const frame = { id: newId(), name, layout, width, height: 320, left, top: 96 }
    left += width + 96
    return frame
  })
  const byName = new Map(frames.map(f => [f.name, f]))
  const objects: ObjectRecord[] = []
  const board = docOf({ title, frames, objects })
  for (const [i, frame] of frames.entries()) {
    const section = outline[i]!
    for (const name of section.links) {
      const to = byName.get(name)
      if (!to || to === frame) throw new Error(`Check the link to ${name}.`)
      const forward = frame.left < to.left
      ;(board.wires ??= []).push({ id: newId(), fromFrameId: frame.id, toFrameId: to.id, fromEdge: forward ? 'right' : 'left', toEdge: forward ? 'left' : 'right', arrow: true })
    }
    for (const card of section.cards) {
      const base = { id: newId(), frameId: frame.id, left: frame.left, top: frame.top, angle: 0 }
      if (card.kind === 'text') {
        objects.push({ ...base, type: 'text', fontSize: NEW_TEXT_FONT_SIZE, width: 400, surface: 'card', ...card.content })
        continue
      }
      const pic = images.get(card.source)
      if (!pic || 'refusal' in pic) throw new Error(pic?.refusal ?? 'The outline names a missing picture.')
      const image: ImageRecord = { ...base, type: 'image', assetId: pic.asset, sourceWidth: pic.width, sourceHeight: pic.height, scaleX: 1, scaleY: 1, ...(card.description && { agentDescription: card.description }) }
      objects.push(image)
      if (card.caption) objects.push(newCaption(newId(), image, { left: 0, top: 0, right: pic.width, bottom: pic.height }, card.caption, frames))
    }
  }
  // The saved order and placeholder boxes are usable offline. The tab fits real text on open.
  const scene = new Scene(board)
  scene.settle(true)
  return withItemCodes(null, docOf(scene.state(board)))
}
