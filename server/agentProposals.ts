/// <reference types="node" />
/**
 * Proposals as agents make and read them (agent canvas Slice 7, Step 7b: rules A31 to A33 and A35,
 * decisions 1 and 2, T23 and T24), the one copy the agent tools (`readingTools.ts`) and the command
 * (`readingCommand.ts`) both go through. Node only.
 *
 * Proposing goes through the Yuriful running on the folder (spec rule 14), so an open tab hears of it
 * at once; when Yuriful is not running, it says so and writes nothing (decision 1). An image is given
 * as a file on this computer (decision 2): every image file a draft names is read and checked first,
 * and the draft is checked against the board as saved, before anything is uploaded; only then are the
 * images stored in `assets/` through the existing upload route and the draft sent.
 *
 * Listing reads the folder's files, whether or not Yuriful is running, and writes nothing (T24). Each
 * item's state is worked out by `statusOf` on the board as saved (A32).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { referencedAssetIds } from '../src/model/doc.ts'
import { newId } from '../src/model/id.ts'
import { isWaiting, itemWords, placementRows, proposedWords, readDraft, statusOf } from '../src/model/proposals/index.ts'
import type { DraftImage, DraftVideo, ItemStatus, ListedProposal, Proposal } from '../src/model/proposals/index.ts'
import { escapeWords } from '../src/model/reading/blocksToMarkdown.ts'
import { titleOf } from '../src/model/reading/boardToMarkdown.ts'
import { utc } from '../src/model/reading/readingViews.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { findImageFiles } from '../src/model/vaultNames.ts'
import type { ProposalDraftAnswer } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, NEW_BOARD } from '../src/persistence/vaultApi.ts'
import type { VideoUpload } from './agentInbox.ts'
import { sendVideo, videoName, VideoRefusal } from './videoCapture.ts'
import { detectVideoContainer, VIDEO_VAULT_MAX_BYTES, type VideoMime } from './videoMedia.ts'
import { MAX_PROPOSAL_VIDEOS, proposalVideoHash } from './previewVideos.ts'
import { boundedChunks, listNames } from './files.ts'
import { canonicalImageName, proposalChangesFingerprint, proposalImageHash } from './previewGate.ts'
import type { PreviewImageResult } from '../src/render/protocol.ts'
import { imageInfo } from './imageInfo.ts'
import type { ImageInfo } from './imageInfo.ts'
import type { MacImage } from './macImages.ts'
import { headerAgent } from './liveReading.ts'
import type { LiveAnswer } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { readSafeNoteFile, realNotesFolder } from './notes.ts'
import { confirmImages, confirmVideos, draftContextOf, readCollection, readListed, reasonRefusal, tiesRefusal } from './proposals.ts'
import { captureOf, linkDraft, type LinkedDraft } from './draftLinks.ts'
import { Refusal, checkFolder, chooseBoard, readableBoards } from './readingFolder.ts'

/** Who proposes: the agent's client as its header names it (absent: `Agent`), and the run of its session (absent: one of its own). */
export interface Proposer {
  agent?: string
  run?: string
  remote?: boolean
  /** The agent’s name was typed for this call, so a name that can’t be kept whole is refused. A client’s own name is shortened. */
  strictAgent?: boolean
  uploads?: ReadonlyMap<string, MacImage>
  videoUploads?: ReadonlyMap<string, VideoUpload>
}

/** A refusal of the server's, with the error it named. */
class ServerRefusal extends Refusal {
  readonly code?: string
  constructor(message: string, error: unknown) {
    super(message)
    if (typeof error === 'string') this.code = error
  }
}

/** Told when a caller that reads its files once finds the board or a file is no longer what it read. */
export const DRIFTED = 'The board or a file changed while this was being prepared. Drop it again.'
const drifted = () => new ServerRefusal(DRIFTED, 'conflict')

/** What a caller that previews and submits in one call holds fast across both (`agentDrop.ts`). */
export interface Bound {
  /** Every image the changes name, by its `file`. None is read from disk again. */
  images?: ReadonlyMap<string, LocalImage>
  /** The `proposalVideoHash` of every video the changes name, by its `file`. Other bytes are never sent whole. */
  expectedVideoHashes?: ReadonlyMap<string, string>
  /** Names the preview pass, so that no other submission can use it. */
  passId?: string
}

/** Told to a remote caller that names a file it did not attach, whether or not this computer has one of that name. */
export const IMAGE_NOT_ATTACHED = 'Remote proposals require an attached image. Use the Mac client to import a file.'
export const VIDEO_NOT_ATTACHED = 'Remote proposals require a video attached by the Mac client.'

/** What the server said went wrong, or `otherwise`. Its unexpected errors can hold a path of this computer, which a remote caller is not told. */
const detailOf = (json: Record<string, unknown> | undefined, who: Proposer, otherwise: string): string =>
  typeof json?.detail === 'string' && !(who.remote && json.error === 'internal') ? json.detail : otherwise

/** The sentence a call ends with when `e` stopped it. What an unexpected error says can hold a path of this computer, so a remote caller is told `failed` alone. */
export function failureSentence(e: unknown, who: Proposer, failed: string): string {
  if (e instanceof Refusal) return e.message
  if (who.remote && !(e instanceof VideoRefusal)) return `${failed}.`
  return `${failed}: ${e instanceof Error ? e.message : String(e)}`
}

const codeOf = (e: unknown) => (e instanceof ServerRefusal && e.code !== undefined ? { code: e.code } : {})

const notRunning = (folder: string) => new Refusal(`Yuriful is not running on ${path.basename(folder)}. Start it to propose changes.`)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// ---- What an item says ------------------------------------------------------------------------------

function stateWords(status: ItemStatus): string {
  switch (status.state) {
    case 'pending':
      return status.note === undefined ? 'pending' : `pending. ${status.note}`
    case 'out-of-date':
      return `out of date. ${status.why}`
    default:
      return status.state
  }
}

// ---- Proposing (A31, decisions 1 and 2, T23) ---------------------------------------------------------

/**
 * What `serve` answered: its status and its JSON, or null when it could not be reached. Each request
 * has a connection of its own, and the answer is given only once that connection is closed, so that
 * nothing of it is still in flight when the command exits straight after (with `fetch`, a command that
 * exited just after its second request failed a libuv assertion on Windows, Node 24).
 */
export function ask(running: { port: number; token: string }, method: string, route: string, body: string | Buffer, type: string, agent?: string): Promise<{ status: number; json: Record<string, unknown> } | null> {
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body
  return new Promise((resolve) => {
    let answer: { status: number; json: Record<string, unknown> } | null = null
    const req = http.request(
      {
        host: '127.0.0.1',
        port: running.port,
        path: route,
        method,
        agent: false,
        timeout: 120_000,
        headers: { Authorization: `Bearer ${running.token}`, 'Content-Type': type, 'Content-Length': bytes.length, ...(agent !== undefined && { [AGENT_HEADER]: headerAgent(agent) }) },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          try {
            const json: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            answer = { status: res.statusCode ?? 0, json: isObj(json) ? json : {} }
          } catch {
            answer = null
          }
          req.destroy()
        })
      },
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => {})
    req.on('close', () => resolve(answer))
    req.end(bytes)
  })
}

export interface LocalImage {
  file: string
  name?: string
  bytes: Buffer
  info: ImageInfo
}

/** An image upload's body: a line of JSON saying what it is, then its bytes (`PUT /api/assets/<id>`). */
export const uploadBody = (image: LocalImage, id: string, source?: string, agentDescription?: string): Buffer =>
  Buffer.concat([Buffer.from(`${JSON.stringify({ name: image.name ?? path.basename(image.file), type: image.info.type, source, agentDescription, base: null, ids: [id] })}\n`, 'utf8'), image.bytes])

/** A number of bytes in words: `512 bytes`, `16 KB`, `512 MB`. */
function bytesWords(n: number): string {
  if (n < 1024) return `${n} bytes`
  if (n < 1024 * 1024) return `${Math.floor(n / 1024)} KB`
  return `${Math.floor(n / (1024 * 1024))} MB`
}

/** Every image file the changes name, read once: the ones the editor can import, and a sentence for each that cannot be added. */
export function readImages(changes: readonly unknown[], who: Proposer = {}, held?: ReadonlyMap<string, LocalImage>): { good: LocalImage[]; refused: Map<string, string> } {
  const files = [...new Set(changes.flatMap((c) => (isObj(c) && c.kind === 'add-image' && typeof c.file === 'string' && c.file !== '' ? [c.file] : [])))]
  const good: LocalImage[] = []
  const refused = new Map<string, string>()
  for (const file of files) {
    if (who.remote) {
      const upload = who.uploads?.get(file)
      if (!upload) throw new Refusal(IMAGE_NOT_ATTACHED)
      good.push({ file, ...upload })
      continue
    }
    if (held) {
      const image = held.get(file)
      if (!image) throw new Error(`${file} was not read first.`)
      good.push(image)
      continue
    }
    let bytes: Buffer
    try {
      bytes = fs.readFileSync(path.resolve(file))
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      refused.set(file, code === 'ENOENT' || code === 'ENOTDIR' ? `${file} was not found.` : code === 'EISDIR' ? `${file} is a folder, not an image.` : `${file} could not be read.`)
      continue
    }
    const info = imageInfo(bytes)
    if (info) good.push({ file, bytes, info })
    else refused.set(file, `${file} is not an image Yuriful can add.`)
  }
  return { good, refused }
}

interface LocalVideo {
  file: string
  name: string
  type: VideoMime
  hash: string
  stream(): AsyncIterable<Buffer>
}

/** The bytes of a video as they are sent. Throws before the last of them is accepted when they are not the ones `expected` was made from. An `upload` is read from its own open file, which stays open for the next attempt. */
async function* expectedVideo(file: string, storedName: string, expected: string, upload?: VideoUpload): AsyncGenerator<Buffer> {
  const handle = upload?.handle ?? await fs.promises.open(file, 'r').catch(() => { throw drifted() })
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > VIDEO_VAULT_MAX_BYTES) throw drifted()
    const hash = createHash('sha256')
    for await (const chunk of boundedChunks(handle, VIDEO_VAULT_MAX_BYTES, drifted)) {
      hash.update(chunk)
      yield chunk
    }
    // The request has no end yet, so the server discards it when this throws.
    if (`${hash.digest('hex')}:${storedName}` !== expected) throw drifted()
  } finally {
    if (!upload) await handle.close()
  }
}

/** The videos the changes name. With `expected`, each is hashed as it is sent and not beforehand. */
export async function readVideos(changes: readonly unknown[], who: Proposer = {}, expected?: ReadonlyMap<string, string>) {
  const files = new Set(changes.flatMap(c => isObj(c) && c.kind === 'add-video' && typeof c.file === 'string' && c.file ? [c.file] : []))
  if (files.size > MAX_PROPOSAL_VIDEOS) throw new Refusal('Preview up to 20 videos at a time.')
  const videos: LocalVideo[] = []
  for (const file of files) {
    const upload = who.remote ? who.videoUploads?.get(file) : undefined
    if (who.remote && !upload) throw new Refusal(VIDEO_NOT_ATTACHED)
    const pinned = expected?.get(file)
    if (expected && pinned === undefined) throw new Error(`${file} was not read first.`)
    const handle = upload?.handle ?? await fs.promises.open(file, 'r').catch(() => { throw pinned === undefined ? new Refusal(file + ' could not be opened.') : drifted() })
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > VIDEO_VAULT_MAX_BYTES) throw pinned === undefined ? new Refusal('Choose a video file up to 250 MB.') : drifted()
      const head = Buffer.alloc(64)
      const { bytesRead } = await handle.read(head, 0, head.length, 0)
      const type = detectVideoContainer(head.subarray(0, bytesRead))
      if (!type || (upload && upload.type !== type)) throw pinned === undefined ? new Refusal('Choose a valid MP4 or WebM video.') : drifted()
      const name = videoName(upload?.name ?? path.basename(file), type)
      const storedName = canonicalImageName(name, type)
      if (pinned !== undefined) {
        videos.push({ file, name, type, hash: pinned, stream: () => expectedVideo(file, storedName, pinned, upload) })
        continue
      }
      const stream = () => upload ? upload.handle.createReadStream({ start: 0, autoClose: false }) : fs.createReadStream(file)
      const hash = await proposalVideoHash(handle.createReadStream({ start: 0, autoClose: false }), storedName)
      videos.push({ file, name, type, hash, stream })
    } finally { if (!upload) await handle.close() }
  }
  return videos
}

/** Sends a video to be staged or stored. One that changed under a caller that had read it is refused as drifted, also when it is no longer a video. */
async function sendLocalVideo(running: { port: number; token: string }, video: LocalVideo, who: Proposer, bound: Bound, to: { asset?: string }) {
  try {
    return await sendVideo(running, video.stream(), video.type, video.name, who.agent ?? 'Agent', to)
  } catch (e) {
    throw bound.expectedVideoHashes && e instanceof VideoRefusal ? drifted() : e
  }
}

/** What a draft says of other proposals and of a request. */
interface Ties {
  supersedes?: string[]
  request?: string
}

const tiesOf = ({ supersedes, request }: Ties): Ties => ({ ...(supersedes !== undefined && { supersedes }), ...(request !== undefined && { request }) })

/** The proposals and the request a draft names, looked up in the folder. Yuriful looks again when it takes the draft. */
function linkedOf(folder: string, boardId: string, given: Ties & { changes: readonly unknown[] }): LinkedDraft {
  const refused = tiesRefusal(given)
  if (refused !== null) throw new Refusal(refused)
  const links = linkDraft(folder, boardId, given, readCollection(folder, boardId))
  if (!links.ok) throw new Refusal('refusals' in links.refused ? links.refused.refusals.join('\n') : links.refused.detail)
  return links.linked
}

/** The changes checked against the board as saved, with `images` standing for the image files; throws every refusal as one. */
function checkDraft(folder: string, doc: BoardDoc, linked: LinkedDraft, images: ReadonlyMap<string, DraftImage>, videos: LocalVideo[]): void {
  const pending = new Map<string, DraftVideo>(videos.map(v => [v.file, { asset: 'not-stored-yet', posterAsset: 'pending-poster', width: 1, height: 1 }]))
  for (const [file, video] of confirmVideos(folder, linked.videos)) pending.set(file, video)
  const context = draftContextOf(folder, doc, new Map([...images, ...confirmImages(folder, linked.images)]), pending)
  const read = readDraft(linked.changes, { ...context, literalRows: linked.literalRows })
  if (!read.ok) throw new Refusal(read.refusals.join('\n'))
}

/** The text that answers a stored proposal: its id, where it waits, and each item by its number. */
function proposedText(proposal: Proposal, board: { file: string; doc: BoardDoc }): string {
  const lines = [
    `Proposal ${proposal.id} waits on “${escapeWords(titleOf(board.doc.title))}” (\`${board.file}\`) for the owner to accept or reject. Nothing on the board changes until they accept it.`,
    '',
    ...proposal.items.map((item) => `- ${item.n}: ${itemWords(item)}`),
  ]
  return `${lines.join('\n')}\n`
}

/** Avoid uploading large pictures for an already stale draft. The final POST checks again under the board lock. */
export async function checkBeforeUpload(running: { port: number; token: string }, who: Proposer, fingerprint: string, board?: string, passId?: string) {
  const answer = await ask(running, 'POST', '/api/preview/check', JSON.stringify({ fingerprint, board, passId }), 'application/json', who.agent)
  if (!answer?.json.ok) throw new ServerRefusal(detailOf(answer?.json, who, 'Yuriful could not check the preview.'), answer?.json.error)
}

/** What a preview's checks found; `revise` closes the list when they refused something. */
export function formatChecks(refusals: unknown, warnings: unknown, revise: string): string {
  const lines: string[] = []
  const refused = Array.isArray(refusals) && refusals.length > 0
  if (refused) lines.push('Refused:', ...refusals.map(r => `- ${r}`))
  if (Array.isArray(warnings) && warnings.length) lines.push('Warned:', ...warnings.map(w => `- ${w}`))
  if (refused) lines.push(revise)
  return lines.join('\n')
}

export async function previewProposal(folder: string, given: { board: string; changes?: readonly unknown[] } & Ties, who: Proposer = {}, bound: Bound = {}): Promise<LiveAnswer> {
  try {
    checkFolder(folder)
    const board = await chooseBoard(folder, given.board)
    const running = await findRunningVault(folder)
    if (!running) throw new Refusal('Start Yuriful on this folder to preview changes.')
    const changes = given.changes ?? []
    if (!changes.length && (given.supersedes || given.request !== undefined)) throw new Refusal('Give the changes that go with “supersedes” or “request”.')
    const { good, refused } = readImages(changes, who, bound.images)
    if (refused.size) throw new Refusal([...refused.values()].join('\n'))
    if (good.reduce((sum, g) => sum + g.bytes.length, 0) > 128 * 1024 * 1024) throw new Refusal('Preview up to 128 MB of pictures at a time.')
    const assets = good.map(({ file, name, bytes, info }) => ({
      file, name: name ?? path.basename(file), mimeType: info.type, dataBase64: bytes.toString('base64'),
    }))
    const videos: Array<{ file: string; name: string; previewVideoId: string }> = []
    let reply
    try {
      for (const video of await readVideos(changes, who, bound.expectedVideoHashes)) {
        const { json } = await sendLocalVideo(running, video, who, bound, {})
        if (!json.ok || typeof json.id !== 'string') throw new Refusal(detailOf(json, who, 'Could not stage the video.'))
        videos.push({ file: video.file, name: video.name, previewVideoId: json.id })
      }
      reply = await ask(running, 'POST', `/api/boards/${encodeURIComponent(board.file)}/preview-proposal`, JSON.stringify({ changes, assets, videos, ...tiesOf(given), ...(changes.length > 0 && { passId: bound.passId }) }), 'application/json', who.agent)
    } catch (e) {
      await Promise.all(videos.map(v => ask(running, 'DELETE', `/api/preview/video/${encodeURIComponent(v.previewVideoId)}`, '', 'application/json', who.agent).catch(() => null)))
      throw e
    }
    const result = reply?.json
    if (!result?.ok && result?.error !== 'check-failed') throw new ServerRefusal(Array.isArray(result?.refusals) ? result.refusals.join('\n') : detailOf(result, who, 'Yuriful could not preview this proposal.'), result?.error)
    const picture = (value: unknown) => {
      const image = value as PreviewImageResult
      if (image?.mimeType !== 'image/png' || typeof image.dataBase64 !== 'string') throw new Refusal('Yuriful could not draw this preview.')
      return { data: image.dataBase64, mimeType: image.mimeType }
    }
    const overview = picture(result.overview)
    const from = { ...(typeof result.boardId === 'string' && { boardId: result.boardId }), ...(typeof result.rev === 'string' && { rev: result.rev }) }
    if (result.mode === 'look') return { ok: true, text: `Saved board ${board.file}. Preview your changes with preview_proposal.`, image: overview, ...from }
    const stills = [{ label: 'Overview', ...overview }]
    if (result.close) stills.push({ label: 'Close view', ...picture(result.close) })
    const strings = (list: unknown) => (Array.isArray(list) ? list.map(String) : [])
    const found = { refusals: strings(result.refusals), warnings: strings(result.warnings) }
    const checks = formatChecks(found.refusals, found.warnings, 'Revise the changes and preview them again.')
    if (result.error === 'check-failed') return { ok: false, sentence: checks, stills, checks: found }
    if (!result.close) throw new Refusal('Yuriful could not draw the close view.')
    const kept = typeof result.waiting !== 'number' ? '' : ` They are placed clear of what ${result.waiting === 1 ? '1 other waiting proposal' : `${result.waiting} other waiting proposals`} would add, which the pictures leave out.`
    const text = `Review the numbered changes.${kept} Submit them once within 30 minutes, before the board changes.`
    return { ok: true, text: checks ? text + '\n' + checks : text, stills, checks: found, ...from }
  } catch (e) {
    const known = e instanceof Refusal || e instanceof VideoRefusal || (!who.remote && e instanceof Error)
    return { ok: false, sentence: known ? e.message : 'Yuriful could not preview this proposal.', ...codeOf(e) }
  }
}

type Proposed = { board: string; reason: string; changes: readonly unknown[]; model?: string } & Ties

async function propose(folder: string, given: Proposed, who: Proposer, followUp: boolean, bound: Bound): Promise<string> {
  checkFolder(folder)
  const reasonRefused = reasonRefusal(given.reason)
  if (reasonRefused !== null) throw new Refusal(reasonRefused)
  const board = await chooseBoard(folder, given.board)
  const running = await findRunningVault(folder)
  if (!running) throw notRunning(folder)

  const linked = linkedOf(folder, board.id, given)
  // T23: every image is read and judged first, and the whole draft checked, before anything is uploaded.
  const { good, refused } = readImages(given.changes, who, bound.images)
  const standIns = (over: ReadonlyMap<string, string> = new Map()) =>
    new Map<string, DraftImage>([
      ...good.map((g): [string, DraftImage] => [g.file, over.has(g.file) ? { refusal: over.get(g.file)! } : { asset: 'not-stored-yet', width: g.info.width, height: g.info.height }]),
      ...[...refused].map(([file, refusal]): [string, DraftImage] => [file, { refusal }]),
    ])
  const videos = await readVideos(given.changes, who, bound.expectedVideoHashes)
  checkDraft(folder, board.doc, linked, standIns(), videos)

  if (good.length || videos.length) {
    const hashes = new Map(good.map(g => [g.file, proposalImageHash(g.bytes, canonicalImageName(g.name ?? path.basename(g.file), g.info.type))]))
    for (const video of videos) hashes.set(video.file, video.hash)
    await checkBeforeUpload(running, who, proposalChangesFingerprint(given.changes, hashes, { supersedes: given.supersedes, request: linked.request, rows: linked.rows }), board.file, bound.passId)
  }

  // The largest goes first: if the server finds it too large, nothing has been stored, and the limit it names judges the rest.
  const stored = new Map<string, DraftImage>()
  const uploaded = new Map<string, { asset: string }>()
  const uploadedIds: string[] = []
  const ids = new Map(good.map((g) => [g.file, newId()]))
  const order = [...good].sort((a, b) => uploadBody(b, ids.get(b.file)!).length - uploadBody(a, ids.get(a.file)!).length)
  try {
    for (const image of order) {
      const id = ids.get(image.file)!
      const body = uploadBody(image, id)
      const answer = await ask(running, 'PUT', `/api/assets/${encodeURIComponent(id)}?board=${NEW_BOARD}&proposal=1`, body, 'application/octet-stream', who.agent)
      if (answer === null) throw notRunning(folder)
      if (answer.status === 413) {
        const limit = typeof answer.json.limit === 'number' ? answer.json.limit : body.length - 1
        const over = new Map(good.filter((g) => uploadBody(g, ids.get(g.file)!).length > limit).map((g) => [g.file, `${g.file} is larger than the ${bytesWords(limit)} an image can be.`]))
        checkDraft(folder, board.doc, linked, standIns(over), videos)
        throw new Refusal(`${image.file} is larger than the ${bytesWords(limit)} an image can be.`)
      }
      if (answer.json.ok !== true) throw new Refusal(`${image.file} could not be stored: ${detailOf(answer.json, who, `Yuriful answered ${answer.status}.`)}`)
      uploadedIds.push(id)
      stored.set(image.file, { asset: id, width: image.info.width, height: image.info.height })
    }

    for (const video of videos) {
      const asset = newId()
      const { json } = await sendLocalVideo(running, video, who, bound, { asset })
      if (!json.ok) throw new Refusal(detailOf(json, who, 'Could not upload the video.'))
      uploadedIds.push(asset)
      uploaded.set(video.file, { asset })
    }
    const draft = { ...(uploaded.size && { videos: Object.fromEntries(uploaded) }), reason: given.reason, changes: given.changes, ...tiesOf(given), ...(given.model !== undefined && { model: given.model }), ...(who.run !== undefined && { run: who.run }), ...(bound.passId !== undefined && { passId: bound.passId }), ...(stored.size > 0 && { images: Object.fromEntries(stored) }) }
    const answer = await ask(running, 'POST', `/api/boards/${encodeURIComponent(board.file)}/proposals${followUp ? `?followUp=${encodeURIComponent(board.id)}` : ''}`, JSON.stringify(draft), 'application/json', who.agent)
    if (answer === null) throw notRunning(folder)
    const json = answer.json as ProposalDraftAnswer
    if (json.ok && json.proposal.items.some(i => i.outcome)) {
      const rows = json.proposal.items.map(i => `- ${i.n} (${i.outcome ? 'applied' : 'pending'}): ${itemWords(i)}`)
      return [`${followUp ? 'Follow-up' : 'Applied'} ${json.proposal.id} on ${board.file}`, ...rows, ''].join('\n')
    }
    if (json.ok) return proposedText(json.proposal, board)
    if (json.error === 'invalid-draft') throw new Refusal(json.refusals.join('\n'))
    throw new ServerRefusal(detailOf(answer.json, who, `Yuriful could not take the proposal: it answered ${answer.status}.`), json.error)
  } catch (e) {
    if (uploadedIds.length) {
      await ask(running, 'POST', '/api/proposals/abort-uploads', JSON.stringify({ ids: uploadedIds }), 'application/json', who.agent).catch(() => null)
    }
    throw e
  }
}

/**
 * A31: an agent's draft proposed on a board of the folder through the running Yuriful: the answer
 * naming the proposal and each item's number, or every sentence that refuses it. Never throws.
 */
export async function proposeChanges(folder: string, given: Proposed, who: Proposer = {}, followUp = false, bound: Bound = {}): Promise<LiveAnswer> {
  try {
    return { ok: true, text: await propose(folder, given, who, followUp, bound) }
  } catch (e) {
    return { ok: false, sentence: failureSentence(e, who, 'Yuriful could not take the proposal'), ...codeOf(e) }
  }
}

// ---- Listing (A32, A35, P2, T24) ---------------------------------------------------------------------

/** What a reviewing agent needs to weigh a proposal against others and to take rows from it. */
function reviewLines(p: ListedProposal): string[] {
  const captures = p.items.flatMap((item) => captureOf(p, item.n) ?? [])
  const rows = isWaiting(p) && p.items.every((item) => !item.outcome) ? placementRows(p) : []
  return [
    ...(p.model ? [`Model, as it names itself: ${p.model}`] : []),
    `Preview checks: ${p.checks ? `passed at ${utc(p.checks.at)}` : 'not recorded'}`,
    ...(p.warnings ? ['Warnings:', ...p.warnings.map((w) => `- ${w}`)] : []),
    ...(p.request !== undefined ? [`For request: ${p.request}`] : []),
    ...(p.supersedes ? [`Supersedes: ${p.supersedes.join(', ')}`] : []),
    ...(p.contributors ?? []).map((c) => `- ${c.id}, from ${c.agent}${c.model ? `, ${c.model}` : ''}, run ${c.run}`),
    ...captures.map((c) => `Change ${c.n} places Stash capture ${c.id}.`),
    ...(rows.length > 0 ? [`To take a row into a combined proposal: ${rows.map((r) => JSON.stringify({ kind: 'reuse', proposal: p.id, n: r.n })).join(' ')}`] : []),
  ]
}

function proposalLines(p: ListedProposal, doc: BoardDoc, noteWords: (file: string) => string | null, imageFiles: ReadonlyMap<string, string | null>, depth: string, review: boolean): string[] {
  const out = [
    `${depth} Proposal ${p.id}`, '', `From ${p.author.name} at ${utc(p.at)}, run ${p.run}.`, `Reason: ${p.reason}`,
    ...(p.supersededBy ? [`Combined into proposal ${p.supersededBy}.`] : []), ...(review ? reviewLines(p) : []), '',
  ]
  for (const item of p.items) {
    const status = p.supersededBy && !item.outcome ? 'superseded' : stateWords(statusOf(item, p, doc, noteWords, imageFiles))
    out.push(`- ${item.n}: ${itemWords(item)}: ${status}`)
    const words = proposedWords(item)
    if (words !== undefined) out.push('  Proposed words:', ...words.replace(/\r\n|\r/g, '\n').split('\n').map((line) => `    ${line}`))
  }
  return out
}

async function listing(folder: string, given: { board?: string; state?: string; review?: boolean }): Promise<string> {
  checkFolder(folder)
  const state = given.state ?? 'pending'
  if (state !== 'pending' && state !== 'all') throw new Refusal(`The state is “pending” or “all”, not “${state}”.`)
  const boards = given.board === undefined ? await readableBoards(folder) : [await chooseBoard(folder, given.board)]
  const realNotes = realNotesFolder(folder)
  const noteWords = (file: string) => (realNotes === null ? null : readSafeNoteFile(realNotes, file))
  const assets = listNames(path.join(folder, 'assets'))
  const named = (b: { file: string; doc: BoardDoc }) => `“${escapeWords(titleOf(b.doc.title))}” (\`${b.file}\`)`
  const waiting = state === 'pending'

  const sections: string[][] = []
  for (const board of boards) {
    const proposals = readListed(folder, board.id).filter((p) => state === 'all' || isWaiting(p))
    if (proposals.length === 0) continue
    const imageFiles = findImageFiles(referencedAssetIds(board.doc.objects), assets)
    const depth = given.board === undefined ? '###' : '##'
    sections.push([...(given.board === undefined ? [`## ${named(board)}`, ''] : []), ...proposals.flatMap((p) => [...proposalLines(p, board.doc, noteWords, imageFiles, depth, given.review === true), ''])])
  }
  const heading = `# Proposals${waiting ? ' waiting' : ''}${given.board === undefined ? '' : ` on ${named(boards[0]!)}`}`
  if (sections.length === 0) {
    const none = given.board === undefined ? (waiting ? 'No proposal is waiting on any board.' : 'No board has a proposal.') : waiting ? `No proposal is waiting on ${named(boards[0]!)}.` : `${named(boards[0]!)} has no proposals.`
    return `${heading}\n\n${none}\n`
  }
  return `${[heading, '', ...sections.flat()].join('\n').trimEnd()}\n`
}

/**
 * A32, T24: the proposals of one board, or of every board, read from the folder whether or not
 * Yuriful is running: each with its author, time, run and reason, and each item with its state on the
 * board as saved. `state`: `pending` (when not given) keeps the proposals with an item still to decide.
 * `review` adds where each came from, what its preview found and how its rows can be taken over.
 * Writes nothing. Never throws.
 */
export async function listProposals(folder: string, given: { board?: string; state?: string; review?: boolean } = {}): Promise<LiveAnswer> {
  try {
    return { ok: true, text: await listing(folder, given) }
  } catch (e) {
    return { ok: false, sentence: e instanceof Refusal ? e.message : `Yuriful could not read the proposals: ${e instanceof Error ? e.message : String(e)}` }
  }
}
