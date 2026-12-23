/**
 * One waiting list per vault (77–78). Each capture has a small record in stash/.captures.
 * An imported file is left alone. A card with the capture's id on a saved board takes it
 * out of the list. That makes placement, Undo, Redo and a failed save a single board write.
 */
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { InboxItem, InboxVideo } from '../src/model/inbox.ts'
import { captureCardId, captureMarkdown, isCaptureId } from '../src/model/inboxPlacement.ts'
import { MAX_VIDEO_KEYFRAMES } from '../src/model/types.ts'
import { isWebUrl } from '../src/model/textDoc.ts'
import { findImageFile, findImageFiles, imageTypeOfFileName } from '../src/model/vaultNames.ts'
import { NEW_BOARD } from '../src/persistence/vaultApi.ts'
import type { ProposalDraftRequest } from '../src/persistence/vaultApi.ts'
import { captureLink, CAPTURE_SIZE_LIMIT } from './captureLink.ts'
import { flushDir, listNames, placeNew, replaceWithRetry, tempPath, writeFlushed } from './files.ts'
import { imageInfo } from './imageInfo.ts'
import type { PreviewImageResult } from '../src/render/protocol.ts'
import { decodedStills, stillAssets, videoData, type VideoData } from './previewVideos.ts'
import { NO_BROWSER, type PreviewRenderer } from './previewBrowser.ts'
import { activeOf, modelName } from '../src/model/proposals/index.ts'
import { readCompanion } from './imageCompanion.ts'
import { leasesOf } from './imageLeases.ts'
import { captureOf, linkDraft, renderLinks } from './draftLinks.ts'
import { passArtifacts, reservationOf } from './previewGate.ts'
import { draftProposal, PROPOSAL_ID, proposalRenderBase, readCollection, readProposals, tiesRefusal } from './proposals.ts'
import { chooseBoard, readableBoards } from './readingFolder.ts'
import { isBoardFileName, type Vault } from './vault.ts'
import { checkedVideo, VideoRefusal } from './videoCapture.ts'
import { VIDEO_VAULT_MAX_BYTES, type VideoMime } from './videoMedia.ts'

const recordLimit = 512 * 1024
const maxWords = 50_000
const maxLines = 2_000
const textFile = /\.(md|txt|url)$/i
const videoFile = /\.(mp4|webm)$/i
const imageFile = /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i
const validGroup = (g: unknown): g is string => typeof g === 'string' && g.length <= 80 && !/[\r\n]/.test(g)
const validWords = (t: unknown): t is string => typeof t === 'string' && t.length <= maxWords && !!t.trim() && t.split('\n').length <= maxLines && !t.includes('\0')

function directory(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir)
  if (!fs.lstatSync(dir).isDirectory()) throw Error('Stash needs a folder. Check ' + path.basename(dir) + '.')
}

function regular(file: string, limit: number) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile()) throw Error('Only ordinary files can go in the stash.')
  if (stat.size > limit) throw Error('This file is too large for the stash.')
  return stat
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
const assetId = (value: unknown): value is string => typeof value === 'string' && value.length <= 256 && /^[a-zA-Z0-9_-]+$/.test(value)
const frames = (value: unknown): value is string[] => Array.isArray(value) && value.length <= MAX_VIDEO_KEYFRAMES && value.every(assetId)

function validVideo(v: InboxVideo, id: string) {
  return v && v.asset === id && typeof v.name === 'string' && (v.type === 'video/mp4' || v.type === 'video/webm')
    && (v.size === undefined || positive(v.size)) && (v.posterAsset === undefined || assetId(v.posterAsset))
    && (v.keyframeAssets === undefined || frames(v.keyframeAssets))
    && [v.width, v.height, v.durationSec].every(n => n === undefined || positive(n))
}

function record(dir: string, id: string): { item: InboxItem; raw: string } {
  if (!isCaptureId(id)) throw Error('Choose a capture from the stash.')
  const file = path.join(dir, id + '.json')
  regular(file, recordLimit)
  const raw = fs.readFileSync(file, 'utf8')
  const item: InboxItem = JSON.parse(raw)
  if (!item || item.id !== id || !validWords(item.text) || !validGroup(item.group)
    || typeof item.source !== 'string' || !Number.isFinite(new Date(item.created).getTime()) || typeof item.created !== 'number'
    || (item.url !== undefined && (!isWebUrl(item.url) || item.text.includes('\n')))
    || (item.video !== undefined && (item.image || item.url || !validVideo(item.video, id)))
    || (item.image !== undefined && (!item.image || item.image.asset !== id || typeof item.image.name !== 'string'
      || !Number.isFinite(item.image.width) || item.image.width <= 0 || !Number.isFinite(item.image.height) || item.image.height <= 0))) {
    throw Error('This capture is unreadable.')
  }
  return { item, raw }
}

async function write(dir: string, item: InboxItem, before?: string) {
  const file = path.join(dir, item.id + '.json')
  const temp = tempPath(dir, 'stash')
  try {
    writeFlushed(temp, JSON.stringify(item) + '\n')
    if (before === undefined) {
      if (!placeNew(temp, file)) return record(dir, item.id).item
    } else if (await replaceWithRetry(temp, file, 2000, () => record(dir, item.id).raw === before) !== 'moved') {
      throw Error('This capture changed or is busy. Read the stash again.')
    }
    flushDir(dir)
    return item
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

type Capture = { text: string } | { url: string } | { image: { name: string; bytes: Buffer } }

function inputOf(input: Record<string, unknown>): Capture {
  if ('video' in input) throw Error('Send video bytes to /api/stash/video.')
  if (['text', 'image', 'url'].filter(k => k in input).length !== 1) throw Error('Send one picture, web link or piece of text.')
  if (typeof input.text === 'string') return { text: input.text }
  if (typeof input.url === 'string') return { url: input.url }
  const image = input.image as Record<string, unknown> | null
  if (image && typeof image.name === 'string' && typeof image.base64 === 'string') {
    const bytes = Buffer.from(image.base64, 'base64')
    if (bytes.length <= CAPTURE_SIZE_LIMIT && bytes.toString('base64') === image.base64) return { image: { name: image.name, bytes } }
  }
  throw Error('Send words, a web link or a picture up to 32 MB.')
}

async function saveCapture(vault: Vault, dir: string, capture: Capture, source: string, id = randomBytes(16).toString('hex'), created = Date.now()) {
  if ('url' in capture && capture.url.length > 8192) throw Error('This address is too long.')
  const link = 'url' in capture ? await captureLink(capture.url) : undefined
  const picture = 'image' in capture ? capture.image : link?.image
  const name = picture?.name.replace(/^.*[\\/]/, '').trim().slice(0, 120) || 'Image'
  const text = ('text' in capture ? capture.text : link?.title || name).replace(/\r\n?/g, '\n')
  if (!validWords(text)) throw Error('Give the capture some words, up to 50,000 characters and 2,000 lines.')
  const item: InboxItem = { id, text, source, created, group: '', ...(link && { url: link.url }) }
  if (picture) {
    const { bytes } = picture
    const info = imageInfo(bytes)
    if (!info || bytes.length > CAPTURE_SIZE_LIMIT) throw Error('Choose a readable picture up to 32 MB.')
    const saved = await vault.putImage({ id, name, type: info.type, bytes, source: link?.url.split(/[?#]/)[0] ?? name }, { base: null, ids: [id] }, NEW_BOARD)
    if (!saved.ok) throw Error('detail' in saved ? saved.detail : 'Could not save this picture.')
    item.image = { asset: id, name, width: info.width, height: info.height }
  }
  return write(dir, item)
}

export function saveVideo(vault: Vault, chunks: AsyncIterable<Buffer>, name: string, type: VideoMime, limit: number, source: string) {
  return withStash(vault, root => writeVideo(vault, captureDir(root), chunks, name, type, limit, source))
}

/** Hash drops while copying, so the id describes exactly the bytes we install. */
async function writeVideo(vault: Vault, dir: string, chunks: AsyncIterable<Buffer>, name: string, type: VideoMime, limit: number, source: string, drop?: fs.Stats) {
  const hash = drop && createHash('sha256').update(name).update('\0')
  const begun = await vault.beginAssetStream()
  if ('ok' in begun) throw new VideoRefusal('Could not write the video in assets.', 507)
  const { handle, temp } = begun
  let size = 0
  try {
    try {
      for await (const chunk of checkedVideo(chunks, type, limit)) {
        hash?.update(chunk)
        size += chunk.length
        await handle.writeFile(chunk)
      }
      if (drop && size !== drop.size) throw Error('This video changed during import.')
      await handle.sync()
    } finally {
      await handle.close()
    }
    const id = hash ? hash.digest('hex').slice(0, 32) : randomBytes(16).toString('hex')
    if (hash && fs.existsSync(path.join(dir, id + '.json'))) return record(dir, id).item
    const saved = await vault.putImageFromTemp({ id, name, type, tempFile: temp, size }, { base: null, ids: [id] }, NEW_BOARD)
    if (!saved.ok) throw Error('detail' in saved ? saved.detail : 'Could not save this video.')
    return await write(dir, {
      id, text: name, source, created: drop ? Math.round(drop.mtimeMs) : Date.now(), group: '',
      video: { asset: id, name, type, size },
    })
  } finally {
    await fs.promises.rm(temp, { force: true })
  }
}

export function inboxVideoStat(vault: Vault, id: string) {
  try {
    const { video } = record(captureDir(stashRoot(vault)), id).item
    if (!video) return null
    const assets = path.join(vault.folder, 'assets')
    const file = findImageFile(video.asset, listNames(assets))
    if (!file || !fs.lstatSync(path.join(assets, file)).isFile()) return null
    const stat = vault.statAsset(file)
    return stat?.type === video.type ? stat : null
  } catch { return null }
}

function videoMeta(vault: Vault, input: Record<string, unknown>) {
  const { posterAsset, keyframeAssets = [], width, height, durationSec } = input
  if (!assetId(posterAsset) || !frames(keyframeAssets) || !positive(width) || !positive(height) || !positive(durationSec)) {
    throw Error('Give a poster, up to eight keyframes, video dimensions and duration.')
  }
  const assets = path.join(vault.folder, 'assets')
  for (const name of findImageFiles([posterAsset, ...keyframeAssets], listNames(assets)).values()) {
    if (!name || !imageTypeOfFileName(name).startsWith('image/') || !fs.lstatSync(path.join(assets, name), { throwIfNoEntry: false })?.isFile()) {
      throw Error('Upload the poster and keyframe pictures first.')
    }
  }
  return { posterAsset, keyframeAssets, width, height, durationSec }
}

// File drops are read once per change while the server is running. The content id
// also survives a restart, so picking up the same file never makes a second item.
const imported = new WeakMap<Vault, Map<string, { stamp: string; id: string }>>()
async function importDrop(vault: Vault, root: string, dir: string, name: string) {
  const video = videoFile.test(name)
  if (!video && !textFile.test(name) && !imageFile.test(name)) throw Error('Use a picture, MP4, WebM, .txt, .md or .url file.')
  const file = path.join(root, name)
  const source = path.basename(root) + '/' + name
  const stat = regular(file, video ? VIDEO_VAULT_MAX_BYTES : textFile.test(name) ? recordLimit : CAPTURE_SIZE_LIMIT)
  const stamp = [stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
  const known = imported.get(vault) ?? new Map()
  imported.set(vault, known)
  const last = known.get(name)
  if (last?.stamp === stamp && fs.existsSync(path.join(dir, last.id + '.json'))) return
  if (video) {
    const type = /\.mp4$/i.test(name) ? 'video/mp4' : 'video/webm'
    // Open only as the consumer starts reading. A vanished drop then fails inside list's per-file catch.
    async function* contents() { yield* fs.createReadStream(file) }
    const { id } = await writeVideo(vault, dir, contents(), name, type, VIDEO_VAULT_MAX_BYTES, source, stat)
    known.set(name, { stamp, id })
    return
  }
  const bytes = await fs.promises.readFile(file)
  const id = createHash('sha256').update(name).update('\0').update(bytes).digest('hex').slice(0, 32)
  if (!fs.existsSync(path.join(dir, id + '.json'))) {
    let capture: Capture
    if (textFile.test(name)) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (/\.url$/i.test(name)) capture = { url: /^URL=(.+)$/im.exec(text)?.[1]?.trim() ?? text.trim() }
      else capture = isWebUrl(text.trim()) ? { url: text.trim() } : { text }
    } else capture = { image: { name, bytes } }
    await saveCapture(vault, dir, capture, source, id, Math.round(stat.mtimeMs))
  }
  known.set(name, { stamp, id })
}

// A poll must not retry a blocked rename while a capture is still using the old path.
const legacyUsers = new WeakMap<Vault, number>()

function stashRoot(vault: Vault) {
  const legacy = path.join(vault.folder, 'inbox')
  if (legacyUsers.has(vault)) return legacy
  const stash = path.join(vault.folder, 'stash')
  if (fs.lstatSync(stash, { throwIfNoEntry: false })) return stash
  if (fs.lstatSync(legacy, { throwIfNoEntry: false })?.isDirectory()) {
    try { fs.renameSync(legacy, stash) }
    catch { return legacy }
  }
  return stash
}

async function withStash<T>(vault: Vault, work: (root: string) => Promise<T>): Promise<T> {
  const root = stashRoot(vault)
  if (path.basename(root) !== 'inbox') return work(root)
  legacyUsers.set(vault, (legacyUsers.get(vault) ?? 0) + 1)
  try { return await work(root) }
  finally {
    const remaining = legacyUsers.get(vault)! - 1
    if (remaining) legacyUsers.set(vault, remaining)
    else legacyUsers.delete(vault)
  }
}

function captureDir(root: string) {
  const dir = path.join(root, '.captures')
  directory(root)
  directory(dir)
  return dir
}

export function inboxImage(vault: Vault, id: string) {
  const dir = captureDir(stashRoot(vault))
  const { item } = record(dir, id)
  if (!item.image) throw Error('Choose a picture.')
  return captureImage(vault, item.image.asset)
}

function captureImage(vault: Vault, asset: string) {
  const assets = path.join(vault.folder, 'assets')
  const name = findImageFile(asset, listNames(assets))
  if (!name) throw Error('This picture is missing from assets.')
  const file = path.join(assets, name)
  regular(file, CAPTURE_SIZE_LIMIT)
  const bytes = fs.readFileSync(file)
  const info = imageInfo(bytes)
  if (!info) throw Error('This picture cannot be read.')
  return { type: info.type, bytes }
}

// An open tray polls for file drops. Keep just the placement ids between
// requests. A change to any board, including a rename or an external edit,
// invalidates this reading. A partial read is never cached.
type Placements = { stamp: string; boards: Array<{ board: string; cards: string[] }> }
const placements = new WeakMap<Vault, Placements>()

async function savedPlacements(vault: Vault) {
  const dir = path.join(vault.folder, 'boards')
  const names = listNames(dir).filter(isBoardFileName)
  const stamp = JSON.stringify(names.map(name => {
    const s = fs.statSync(path.join(dir, name), { throwIfNoEntry: false })
    return [name, s?.ino, s?.size, s?.mtimeMs, s?.ctimeMs]
  }))
  const cached = placements.get(vault)
  if (cached?.stamp === stamp) return cached.boards
  const boards = (await readableBoards(vault.folder)).map(b => ({
    board: b.id, cards: b.doc.objects.map(o => o.id).filter(id => id.startsWith('inbox-')),
  }))
  if (boards.length === names.length) placements.set(vault, { stamp, boards })
  return boards
}

/** The captures as they are recorded, and the files that could not be read. Writes nothing and imports no drops. */
function readCaptures(root: string) {
  const dir = path.join(root, '.captures')
  const items: InboxItem[] = []
  const warnings: string[] = []
  if (fs.existsSync(dir)) {
    if (!fs.lstatSync(dir).isDirectory()) throw Error('Stash needs a folder. Check ' + path.basename(dir) + '.')
    for (const file of listNames(dir)) {
      if (!file.endsWith('.json')) continue
      try { items.push(record(dir, file.slice(0, -5)).item) }
      catch { warnings.push('Could not read ' + file + ' in ' + path.basename(root) + '/.captures.') }
    }
  }
  return { items, warnings }
}

const newestFirst = (a: InboxItem, b: InboxItem) => b.created - a.created || a.id.localeCompare(b.id)

async function unplaced(vault: Vault, items: InboxItem[], localBoard?: string) {
  const placed = new Set<string>()
  if (items.length) {
    for (const { board, cards } of await savedPlacements(vault)) {
      if (board !== localBoard) for (const card of cards) placed.add(card)
    }
  }
  return items.filter(item => !placed.has(captureCardId(item.id))).sort(newestFirst)
}

/** The captures that wait in Stash, for something that only looks: the folder stays exactly as it is. */
export async function captureCatalogue(vault: Vault): Promise<{ items: InboxItem[]; warnings: string[] }> {
  const root = ['stash', 'inbox'].map(name => path.join(vault.folder, name)).find(dir => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
  if (!root) return { items: [], warnings: [] }
  const { items, warnings } = readCaptures(root)
  return { items: await unplaced(vault, items), warnings }
}

/** What else an agent is told of a capture before it takes it up. */
export interface CaptureNews {
  asset?: string
  description?: string
  /** Who is describing it now, until when. */
  claimed?: { agent: string; until: number }
  /** The waiting proposals that would place it. */
  proposals: Array<{ board: string; id: string; agent: string }>
}

async function newsOf(vault: Vault, items: readonly InboxItem[]): Promise<Record<string, CaptureNews>> {
  const out: Record<string, CaptureNews> = Object.create(null)
  if (!items.length) return out
  const leases = leasesOf(vault)
  const names = listNames(path.join(vault.folder, 'assets'))
  const assetIds = items.flatMap(({ image, video }) => {
    const asset = image?.asset ?? video?.asset
    return asset ? [asset] : []
  })
  const files = assetIds.length ? findImageFiles(assetIds, names) : new Map<string, string | null>()
  for (const { id, image, video } of items) {
    const asset = image?.asset ?? video?.asset
    const name = asset ? files.get(asset) : undefined
    const info = name ? readCompanion(vault.folder, name) : undefined
    const lease = asset ? leases.get(asset) : undefined
    out[id] = {
      ...(asset && { asset }), ...((info?.owner || info?.agent) && { description: info.owner || info.agent }),
      ...(lease && { claimed: { agent: lease.agent, until: lease.until } }), proposals: [],
    }
  }
  for (const board of await readableBoards(vault.folder)) {
    for (const p of activeOf(readProposals(vault.folder, board.id))) {
      for (const row of p.items) {
        const capture = row.outcome ? undefined : captureOf(p, row.n)
        if (capture) out[capture.id]?.proposals.push({ board: board.file, id: p.id, agent: p.author.name })
      }
    }
  }
  return out
}

async function list(vault: Vault, root: string, localBoard?: string) {
  if (!fs.existsSync(root)) return { items: [], warnings: [] }
  if (!fs.lstatSync(root).isDirectory()) throw Error('Stash needs a folder. Check ' + path.basename(root) + '.')
  const dir = path.join(root, '.captures')
  const warnings: string[] = []
  const files = listNames(root).filter(name => !name.startsWith('.') && !name.endsWith('.tmp'))
  if (files.length) directory(dir)
  for (const file of files) {
    try {
      await importDrop(vault, root, dir, file)
    } catch (e) {
      warnings.push(file + ' · ' + (e instanceof Error ? e.message : 'Could not read this file.'))
    }
  }
  const read = readCaptures(root)
  // For the open board the tab uses live ids, even while a save is in flight.
  return { items: await unplaced(vault, read.items, localBoard), warnings: [...warnings, ...read.warnings] }
}

export class StashCheckRefusal extends Error {
  constructor(
    message: string,
    readonly refusals: string[],
    readonly warnings: string[],
    readonly overview: PreviewImageResult,
    readonly close?: PreviewImageResult,
  ) {
    super(message)
  }
}

export function inboxAction(vault: Vault, input: Record<string, unknown>, agent: string | null, notify: (file: string) => void, localBoard?: string, renderer?: PreviewRenderer, videoChanged?: () => void) {
  if (input.action === 'list') {
    return withStash(vault, async root => {
      const listed = await list(vault, root, localBoard)
      return agent && listed.items.length ? { ...listed, news: await newsOf(vault, listed.items) } : listed
    })
  }
  return withStash(vault, root => changeCapture(vault, captureDir(root), input, agent, notify, renderer, videoChanged))
}

async function changeCapture(vault: Vault, dir: string, input: Record<string, unknown>, agent: string | null, notify: (file: string) => void, renderer?: PreviewRenderer, videoChanged?: () => void) {
  const { action, id } = input
  if (action === 'capture') return { item: await saveCapture(vault, dir, inputOf(input), agent ?? 'Yuriful') }
  if (action === 'video-meta' && isCaptureId(id)) {
    const { item, raw } = record(dir, id)
    if (!item.video) throw Error('Choose a video capture.')
    // Keep stills already saved by an earlier tab or propose_capture so Stash and proposals agree on one set.
    if (item.video.posterAsset && item.video.width && item.video.height) return { item }
    const video = { ...item.video, ...videoMeta(vault, input) }
    const updated = await write(dir, { ...item, video }, raw)
    videoChanged?.()
    return { item: updated }
  }
  if (!agent || !isCaptureId(id)) throw Error('Choose a capture from the stash.')
  const { item, raw } = record(dir, id)
  const boards = await readableBoards(vault.folder)
  if (boards.some(b => b.doc.objects.some(o => o.id === captureCardId(id)))) throw Error('This capture has already been placed.')
  if (action === 'sort') {
    if (!validGroup(input.group)) throw Error('Give the group a name on one line, up to 80 characters.')
    return { item: await write(dir, { ...item, group: input.group.trim() }, raw) }
  }
  if (action !== 'propose' || typeof input.board !== 'string') throw Error('Choose a board to propose this capture on.')
  const { file } = await chooseBoard(vault.folder, input.board)
  const where = typeof input.frame === 'string' ? { place: { in: input.frame } } : {}
  let video: VideoData | undefined
  if (item.video) {
    const existingMeta = (v: InboxVideo) => {
      if (!v.posterAsset || !v.width || !v.height) return undefined
      const { posterTimeSec } = v as InboxVideo & { posterTimeSec?: number }
      return {
        asset: v.asset, posterAsset: v.posterAsset, keyframeAssets: v.keyframeAssets,
        width: v.width, height: v.height, durationSec: v.durationSec, posterTimeSec: posterTimeSec ?? 0,
      }
    }
    video = existingMeta(item.video)
    if (!video) {
      if (!renderer) throw Error(NO_BROWSER)
      const result = await renderer.extractVideo({ url: '/api/stash/video/' + encodeURIComponent(id), name: item.video.name })
      if (!result.ok) throw Error(result.error)
      // Re-read after extraction: an open tab's Stash auto-keyframing or a group sort may have updated the capture.
      const latest = record(dir, id)
      const raced = latest.item.video && existingMeta(latest.item.video)
      if (raced) {
        video = raced
      } else if (latest.item.video) {
        const stills = decodedStills(result)
        const fresh = videoData(latest.item.video.asset, stills)
        for (const still of stillAssets(fresh, stills, latest.item.video.name)) {
          const saved = await vault.putImage(still, { base: null, ids: [still.id] }, NEW_BOARD)
          if (!saved.ok) throw Error('detail' in saved ? saved.detail : 'Could not save the video stills.')
        }
        try {
          // Keep the capture's stills even when placement is refused or rejected.
          await write(dir, { ...latest.item, video: { ...latest.item.video, ...fresh } }, latest.raw)
          video = fresh
          videoChanged?.()
        } catch (err) {
          const after = record(dir, id)
          const concurrent = after.item.video && existingMeta(after.item.video)
          if (!concurrent) throw err
          video = concurrent
        }
      }
    }
  }
  const words = captureMarkdown(item)
  const model = modelName(input.model)
  const refused = tiesRefusal(input)
  if (refused) throw Error(refused)
  const draft: ProposalDraftRequest = {
    ...(typeof input.request === 'string' && { request: input.request }), ...(model && { model }),
    ...(typeof input.run === 'string' && PROPOSAL_ID.test(input.run) && { run: input.run }),
    reason: typeof input.reason === 'string' ? input.reason : 'Place this capture on the board.',
    ...(video && { videos: { [id]: video } }),
    changes: video ? [{ kind: 'add-video', file: id, ...where }] : item.image
      ? [{ kind: 'add-image', file: id, ...(item.url && { caption: words }), ...where }]
      : [{ kind: 'add-text', words, ...where }],
    ...(item.image && { images: { [id]: item.image } }),
  }
  const inbox = { id, literal: !video && !item.image && !item.url }
  async function previewed(renderer: PreviewRenderer, agent: string) {
    const board = await vault.proposalBoard(file)
    if ('ok' in board) throw Error('detail' in board ? board.detail : 'Could not read the board.')
    const links = linkDraft(vault.folder, board.id, draft, readCollection(vault.folder, board.id))
    if (!links.ok) throw Error('refusals' in links.refused ? links.refused.refusals.join('\n') : links.refused.detail)
    const drafted = draftProposal(vault.folder, board, draft, agent, Date.now(), inbox, undefined, links.linked)
    if (!drafted.ok) throw Error(drafted.refusals.join('\n'))
    const request = proposalRenderBase(vault.folder, board.doc)
    const picture = video?.posterAsset ?? item.image?.asset
    if (picture) {
      const { bytes, type } = captureImage(vault, picture)
      request.assets.push({ id: picture, mimeType: type, dataBase64: bytes.toString('base64') })
    }
    const { waiting, noteWords, fontIds } = renderLinks(vault.folder, links.linked.others)
    const result = await renderer.renderProposal({
      ...request, proposal: drafted.proposal, ...(waiting && { waiting, noteWords, fontIds: [...new Set([...request.fontIds, ...fontIds])] }),
    })
    if (!result.ok) throw Error(result.refusals?.join('\n') || result.error)
    if (result.checks?.refusals.length) {
      const refusals = result.checks.refusals
      const warnings = result.checks.warnings
      const lines = [
        'Refused:', ...refusals.map(r => `- ${r}`),
        ...(warnings.length ? ['Warned:', ...warnings.map(w => `- ${w}`)] : []),
      ]
      throw new StashCheckRefusal(lines.join('\n'), refusals, warnings, result.overview, result.close)
    }
    return { base: board.rev, artifacts: { ...passArtifacts(result), reservation: reservationOf(links.linked.others) } }
  }
  // Another agent's proposal can arrive while this one is drawn. Then it is placed again around that one.
  let answer
  for (let attempt = 1; ; attempt++) {
    const preview = renderer && await previewed(renderer, agent)
    answer = await vault.propose(file, draft, agent, { ...inbox, preview })
    if (answer.ok || answer.error !== 'waiting-changed' || attempt === 3) break
  }
  if (!answer.ok) throw Error('refusals' in answer ? answer.refusals.join(' ') : 'detail' in answer ? answer.detail : 'Could not write the proposal.')
  notify(file)
  return { proposal: answer.proposal.id }
}
