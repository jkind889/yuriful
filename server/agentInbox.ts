/// <reference types="node" />
/**
 * The stash as agents and the command use it (agent canvas Slice 12, rules 77, 77a, 77b, 78 and 83):
 * the one copy the agent tools (`list_stash`, `capture`, `sort_stash`, `propose_capture` in
 * `readingTools.ts`) and the commands (`stash`, `capture`, `sort-stash`, `propose-capture` in
 * `readingCommand.ts`) both go through. Node only.
 *
 * Videos stream to POST /api/stash/video. Other actions go through POST /api/stash.
 * Without a running vault nothing is written. A captured picture is a file on
 * this computer: it is read and checked here (a regular file, at most `CAPTURE_IMAGE_MAX_BYTES`, an image
 * Yuriful can add) and sent as base64 with its file name only, never its path. A captured address is sent
 * as given once it is an http or https address; the server fetches the page under rule 83.
 */
import fs from 'node:fs'
import path from 'node:path'
import { sendVideo } from './videoCapture.ts'
import { VIDEO_REMOTE_MAX_BYTES, type VideoMime } from './videoMedia.ts'
import type { InboxItem } from '../src/model/inbox.ts'
import { utc } from '../src/model/reading/readingViews.ts'
import { ask, type Proposer } from './agentProposals.ts'
import type { CaptureNews } from './inbox.ts'
import { imageInfo } from './imageInfo.ts'
import type { PreviewImageResult } from '../src/render/protocol.ts'
import type { LiveAnswer, VideoStill } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { checkFolder } from './readingFolder.ts'

/** The largest picture file a capture sends. */
export const CAPTURE_IMAGE_MAX_BYTES = 32 * 1024 * 1024

/** What one stash call asks for. A captured image is the path of a file on this computer; it is read here. */
export type InboxInput =
  | { action: 'list' }
  | { action: 'capture'; text: string }
  | { action: 'capture'; url: string }
  | { action: 'capture'; image: string }
  | { action: 'capture'; video: string }
  | { action: 'sort'; id: string; group: string }
  | { action: 'propose'; id: string; board: string; frame?: string; reason?: string; request?: string; model?: string }

class InboxRefusal extends Error {}

/** The picture file a capture names, read and checked; the body sends its file name and bytes. */
function readCaptureImage(file: string): { name: string; base64: string } {
  if (file.trim() === '') throw new InboxRefusal('Give the picture as a file on this computer.')
  const full = path.resolve(file)
  let stat: fs.Stats
  try {
    stat = fs.statSync(full)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    throw new InboxRefusal(code === 'ENOENT' || code === 'ENOTDIR' ? `${file} was not found.` : `${file} could not be read.`)
  }
  if (stat.isDirectory()) throw new InboxRefusal(`${file} is a folder, not an image.`)
  if (!stat.isFile()) throw new InboxRefusal(`${file} is not an image Yuriful can add.`)
  if (stat.size > CAPTURE_IMAGE_MAX_BYTES) throw new InboxRefusal(`${file} is larger than 32 MB, the most a capture takes.`)
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(full)
  } catch {
    throw new InboxRefusal(`${file} could not be read.`)
  }
  if (bytes.length > CAPTURE_IMAGE_MAX_BYTES) throw new InboxRefusal(`${file} is larger than 32 MB, the most a capture takes.`)
  if (!imageInfo(bytes)) throw new InboxRefusal(`${file} is not an image Yuriful can add.`)
  return { name: path.basename(full), base64: bytes.toString('base64') }
}

/** Whether an address is one the server may be asked to fetch: http or https, with a host. */
function webAddress(url: string): boolean {
  try {
    const parsed = new URL(url.trim())
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== ''
  } catch {
    return false
  }
}

/** The JSON body for `POST /api/stash`, checked first; a refusal names what is wrong. */
function bodyOf(input: Exclude<InboxInput, { video: string }>, context: Proposer): Record<string, unknown> {
  switch (input.action) {
    case 'list':
      return { action: 'list' }
    case 'capture': {
      const kinds = (['text', 'url', 'image'] as const).filter((k) => (input as Record<string, unknown>)[k] !== undefined)
      if (kinds.length !== 1) throw new InboxRefusal('Capture exactly one of words, a web address or a picture file.')
      if ('text' in input) {
        if (input.text.trim() === '') throw new InboxRefusal('Give the words to capture.')
        return { action: 'capture', text: input.text }
      }
      if ('url' in input) {
        if (!webAddress(input.url)) throw new InboxRefusal('Give a web address that starts with http:// or https://.')
        return { action: 'capture', url: input.url.trim() }
      }
      if (context.remote) {
        const upload = context.uploads?.get(input.image)
        if (!upload) throw new InboxRefusal('Remote capture requires an attached image. Use the Mac client to import a file.')
        return { action: 'capture', image: { name: upload.name, base64: upload.bytes.toString('base64') } }
      }
      return { action: 'capture', image: readCaptureImage(input.image) }
    }
    case 'sort':
      if (input.id.trim() === '') throw new InboxRefusal('Give the item id from list_stash.')
      return { action: 'sort', id: input.id, group: input.group.trim() }
    case 'propose':
      if (input.id.trim() === '') throw new InboxRefusal('Give the item id from list_stash.')
      if (input.board.trim() === '') throw new InboxRefusal('Name the board: its file or its title.')
      return {
        action: 'propose',
        id: input.id,
        board: input.board,
        ...(input.frame !== undefined && { frame: input.frame }),
        ...(input.reason !== undefined && { reason: input.reason }),
        ...(input.request !== undefined && { request: input.request }),
        ...(input.model !== undefined && { model: input.model }),
        ...(context.run !== undefined && { run: context.run }),
      }
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Whether the server's answer holds a stash item as `InboxItem` describes it. */
function isItem(v: unknown): v is InboxItem {
  if (!isRecord(v)) return false
  if (typeof v.id !== 'string' || typeof v.text !== 'string' || typeof v.source !== 'string' || typeof v.created !== 'number' || typeof v.group !== 'string') return false
  if (v.url !== undefined && typeof v.url !== 'string') return false
  if (v.video !== undefined) {
    const video = v.video
    return isRecord(video) && video.asset === v.id && typeof video.name === 'string'
      && (video.type === 'video/mp4' || video.type === 'video/webm')
      && [video.size, video.width, video.height, video.durationSec].every(n => n === undefined || (typeof n === 'number' && n > 0))
  }
  if (v.image === undefined) return true
  const image = v.image
  return isRecord(image) && typeof image.asset === 'string' && typeof image.name === 'string' && typeof image.width === 'number' && typeof image.height === 'number'
}

const unreadable = () => new InboxRefusal('Could not read the stash response. Check that Yuriful is up to date.')

/** One stash item in words: its id, group, source and time, then its words, link and picture. */
export function itemText(item: InboxItem): string {
  const lines = [`${item.id} · ${item.group === '' ? 'no group' : `group “${item.group}”`} · from ${item.source} · ${utc(item.created)}`]
  if (item.text !== '' && item.text !== item.video?.name) lines.push(...item.text.split(/\r?\n/).map((line) => `> ${line}`))
  if (item.url !== undefined) lines.push(`Link: ${item.url}`)
  if (item.video) {
    const { name, size, durationSec, width, height } = item.video
    const details = [size && (size / 1024 / 1024).toFixed(1) + ' MB', durationSec && durationSec + ' s', width && height && width + ' × ' + height].filter(Boolean)
    lines.push('[video] ' + name + (details.length ? ' (' + details.join(', ') + ')' : ''))
  }
  if (item.image) lines.push(`Picture: ${item.image.name}, ${item.image.width} × ${item.image.height} pixels`)
  return lines.join('\n')
}

/** What else is known of a capture: its picture's asset and description, who is describing it and what would place it. No path of this computer. */
function newsText(news: CaptureNews | undefined): string[] {
  if (!news) return []
  const { asset, description, claimed, proposals } = news
  return [
    ...(asset ? [`Asset: ${asset}`] : []),
    ...(description ? [`Description: ${description.replace(/\s+/g, ' ')}`] : asset ? ['No description yet.'] : []),
    ...(claimed ? [`${claimed.agent} is describing it until ${utc(claimed.until)}.`] : []),
    ...proposals.map(({ board, id, agent }) => `Proposal ${id} from ${agent} would place it on ${board}.`),
  ]
}

/** What a call answers, in words. */
function answerText(input: InboxInput, json: Record<string, unknown>): string {
  switch (input.action) {
    case 'list': {
      const { items, warnings } = json
      if (!Array.isArray(items) || !items.every(isItem)) throw unreadable()
      const notes = Array.isArray(warnings) ? warnings.filter((w): w is string => typeof w === 'string') : []
      const news = isRecord(json.news) ? json.news as Record<string, CaptureNews> : {}
      const listed = items.length === 0 ? 'The stash is empty.' : items.map((item) => [itemText(item), ...newsText(news[item.id])].join('\n')).join('\n\n')
      return [listed, ...notes.map((w) => `Warning: ${w}`)].join('\n\n')
    }
    case 'capture':
    case 'sort': {
      const { item } = json
      if (!isItem(item)) throw unreadable()
      const lead =
        input.action === 'capture' ? `Saved to the stash as ${item.id}.`
        : item.group === '' ? `${item.id} is in no group now.`
        : `${item.id} is in the group “${item.group}” now.`
      return `${lead}\n\n${itemText(item)}`
    }
    case 'propose': {
      const { proposal } = json
      if (typeof proposal !== 'string' || proposal === '') throw unreadable()
      return `Proposal ${proposal} to place ${input.id} on ${input.board} waits for the owner to accept or reject. The item stays in the stash, and nothing on the board changes until they accept it.`
    }
  }
}

export interface VideoUpload {
  name: string
  type: VideoMime
  handle: fs.promises.FileHandle
  dispose(): Promise<void>
}

export type TakeVideo = (id: string) => VideoUpload | undefined

async function localVideo(file: string): Promise<VideoUpload> {
  if (!/\.(mp4|webm)$/i.test(file) || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new InboxRefusal('Choose an MP4 or WebM file on this computer.')
  }
  const handle = await fs.promises.open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > VIDEO_REMOTE_MAX_BYTES) throw new InboxRefusal('Choose a video file up to 100 MB.')
    return { handle, type: /\.webm$/i.test(file) ? 'video/webm' : 'video/mp4', name: path.basename(file), dispose: () => handle.close() }
  } catch (e) {
    await handle.close()
    throw e
  }
}

/**
 * Lists, captures, sorts or proposes one stash item through the Yuriful running on the folder. Never
 * throws: a refusal is one sentence. `context.agent` names the caller to the server, as the other agent
 * calls do.
 */
export async function agentInbox(folder: string, input: InboxInput, context: Proposer = {}): Promise<LiveAnswer> {
  try {
    const root = checkFolder(folder)
    const body = 'video' in input ? null : bodyOf(input, context)
    const running = await findRunningVault(root)
    if (!running) throw new InboxRefusal('Start Yuriful on this folder to use the stash.')
    const agent = context.agent ?? 'Agent'
    let response
    if ('video' in input) {
      const upload = context.remote ? context.videoUploads?.get(input.video) : await localVideo(input.video)
      if (!upload) throw new InboxRefusal('Remote capture requires a video attached by the Mac client.')
      try {
        const stream = upload.handle.createReadStream({ start: 0, autoClose: false })
        response = await sendVideo(running, stream, upload.type, upload.name, agent)
      } finally {
        // An attached video belongs to the call, which disposes of it.
        if (!context.remote) await upload.dispose()
      }
    } else response = await ask(running, 'POST', '/api/stash', JSON.stringify(body), 'application/json', agent)
    const json = response?.json
    if (!json) throw new InboxRefusal('Check that Yuriful is still running.')
    if (json.ok !== true) {
      const sentence = typeof json.detail === 'string' && json.detail !== '' ? json.detail : 'Yuriful could not do that in the stash.'
      if (json.error === 'check-failed' && json.overview && typeof json.overview === 'object') {
        const readPng = (value: unknown) => {
          const img = value as PreviewImageResult
          return img?.mimeType === 'image/png' && typeof img.dataBase64 === 'string'
            ? { data: img.dataBase64, mimeType: img.mimeType }
            : null
        }
        const overview = readPng(json.overview)
        const close = readPng(json.close)
        if (overview) {
          const stills: VideoStill[] = [
            { label: 'Overview', ...overview },
            ...(close ? [{ label: 'Close view', ...close }] : []),
          ]
          return { ok: false, sentence, stills }
        }
      }
      throw new InboxRefusal(sentence)
    }
    return { ok: true, text: `${answerText(input, json)}\n` }
  } catch (e) {
    return { ok: false, sentence: e instanceof Error ? e.message : 'Yuriful could not open the stash.' }
  }
}
