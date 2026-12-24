/// <reference types="node" />
/**
 * Proposals on disk (agent canvas Slice 7, Step 7b: rules A1, A3, A4, A28, A30, T3, T4, T21 to T23).
 * Node only.
 *
 * One JSON file per proposal at `.yuriful/proposals/<board id>/<proposal id>.json`, outside `local/` so
 * it travels with the folder. A file is only ever written whole: a new one is placed where no file is,
 * and a decided one replaces the old in one step (`files.ts`). A file that cannot be read as a proposal
 * of its board (`parseProposal`) is skipped, never rewritten or removed.
 *
 * Nothing here reads or writes a board file, its history or its previews: the board a draft is
 * checked against is handed in. The reading tools use `readProposals` and `draftContextOf` too, which
 * write nothing.
 */
import { vaultFonts } from './vaultFonts.ts'
import fs from 'node:fs'
import path from 'node:path'
import { referencedAssetIds } from '../src/model/doc.ts'
import { referencedFontIds } from '../src/model/fontLibrary.ts'
import { newId } from '../src/model/id.ts'
import { noteDocToBlocks, readNoteMarkdown } from '../src/model/notes/index.ts'
import { withBlocks } from '../src/model/textDoc.ts'
import { MAX_SUPERSEDES, activeOf, isSupersedes, isWaiting, modelName, parseProposal, readDraft, supersessions, withLineage } from '../src/model/proposals/index.ts'
import type { DraftContext, DraftImage, DraftVideo, ListedProposal, Proposal, ProposalItem } from '../src/model/proposals/index.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { findImageFile, findImageFiles } from '../src/model/vaultNames.ts'
import type { ProposalDraftRequest, ProposalOutcomeEntry, ProposalRefusal } from '../src/persistence/vaultApi.ts'
import type { LinkedDraft } from './draftLinks.ts'
import type { RenderProposalRequest } from '../src/render/protocol.ts'
import type { PassArtifacts } from './previewGate.ts'
import { noteContentsOf } from './readingFolder.ts'
import { asCannotWrite, flushDir, isHeld, listNames, placeNew, readOrNull, readWaiting, replaceWithRetry, tempPath, writeFlushed, writingIn } from './files.ts'
import { MAX_VIDEO_KEYFRAMES } from '../src/model/types.ts'
import { assetContentType, detectVideoContainer, VIDEO_VAULT_MAX_BYTES } from './videoMedia.ts'
import { IMAGE_HEAD_BYTES, imageInfo } from './imageInfo.ts'
import { readSafeNoteFile, realNotesFolder } from './notes.ts'
import { previewIdRefusal, previewStem } from './previews.ts'

/** The longest reason (A1). */
export const MAX_REASON = 200

/** A proposal's id as its file is named: what `newId` makes, and nothing that could leave the folder. */
export const PROPOSAL_ID = /^[A-Za-z0-9_-]{1,128}$/

/** The folder of a board's proposals, named from its id as its pictures' folder is (`previews.ts`); null when the id cannot name one. */
export function proposalsDir(folder: string, boardId: string): string | null {
  return previewIdRefusal(boardId) === null ? path.join(folder, '.yuriful', 'proposals', previewStem(boardId)) : null
}

/** Both manual previews and Stash placements draw the current contents of linked notes. */
export function proposalRenderBase(folder: string, board: BoardDoc): RenderProposalRequest {
  const notes = noteContentsOf(folder, [board])
  const doc = { ...board, objects: board.objects.map(o => {
    if (o.type !== 'text' || !o.noteFile) return o
    const md = notes.get(o.noteFile)
    return md === undefined ? o : withBlocks(o, noteDocToBlocks(readNoteMarkdown(md)))
  }) }
  const assetUrls: Record<string, string> = Object.create(null)
  const existing = findImageFiles(referencedAssetIds(doc.objects), listNames(path.join(folder, 'assets')))
  for (const [id, name] of existing) if (name) assetUrls[id] = `/api/assets/${encodeURIComponent(name)}`
  return { doc, assetUrls, fontIds: [...referencedFontIds(doc.objects)], assets: [], highlights: [] }
}

/** Why `reason` is not one line of 1 to 200 characters (A1), or null when it is. */
export function reasonRefusal(reason: unknown): string | null {
  if (typeof reason !== 'string') return `A proposal needs a reason: one line of at most ${MAX_REASON} characters saying why.`
  if (/[\r\n]/.test(reason)) return 'The reason must be one line.'
  if (reason.trim() === '') return `The reason is empty. Give one line of at most ${MAX_REASON} characters saying why.`
  if (reason.length > MAX_REASON) return `The reason is ${reason.length} characters long; it can be at most ${MAX_REASON}.`
  return null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Why a draft's own ties cannot be read, or null. What they name is looked up later (`draftLinks.ts`). */
export function tiesRefusal(given: { supersedes?: unknown; request?: unknown }): string | null {
  if (given.supersedes !== undefined && !isSupersedes(given.supersedes)) return `“supersedes” lists 1 to ${MAX_SUPERSEDES} different proposal ids.`
  if (given.request !== undefined && (typeof given.request !== 'string' || !PROPOSAL_ID.test(given.request))) return '“request” is the id of a request on this board.'
  return null
}

const DRAFT_FORM = 'A proposal is JSON: { "reason": "…", "changes": [ … ], "supersedes"?: [ "…" ], "request"?: "…", "model"?: "…", "run"?: "…", "images"?: { "<file>": { … } }, "videos"?: { "<file>": { … } } }.'

/** The body of `POST …/proposals` (A28, T22) read, or the sentence that refuses it. Says nothing about the changes themselves: `readDraft` does. */
export function readDraftBody(body: unknown): ProposalDraftRequest | string {
  if (!isObj(body)) return DRAFT_FORM
  const unknown = Object.keys(body).filter((k) => !['reason', 'changes', 'run', 'images', 'videos', 'supersedes', 'request', 'model', 'passId'].includes(k))
  if (unknown.length > 0) return `A proposal holds no “${unknown[0]}”. ${DRAFT_FORM}`
  const refused = reasonRefusal(body.reason)
  if (refused !== null) return refused
  if (!Array.isArray(body.changes)) return `The changes must be a list. ${DRAFT_FORM}`
  if (body.run !== undefined && (typeof body.run !== 'string' || !PROPOSAL_ID.test(body.run))) return 'A run is named by letters, digits, “_” and “-”.'
  if (body.passId !== undefined && (typeof body.passId !== 'string' || !PROPOSAL_ID.test(body.passId))) return 'A pass is named by up to 128 letters, digits, “_” and “-”.'
  const ties = tiesRefusal(body)
  if (ties !== null) return ties
  if (body.model !== undefined && typeof body.model !== 'string') return 'The model is named in words.'
  const model = modelName(body.model)
  if (body.images !== undefined && (!isObj(body.images) || !Object.values(body.images).every(isObj))) return 'The images are an object naming, for each file, what it was stored as.'
  if (body.videos !== undefined && (!isObj(body.videos) || !Object.values(body.videos).every(isObj))) return 'Give the stored video for each file.'
  return {
    ...(body.videos !== undefined && { videos: body.videos as Record<string, DraftVideo> }),
    reason: body.reason as string,
    changes: body.changes as ProposalDraftRequest['changes'],
    ...(body.run !== undefined && { run: body.run as string }),
    ...(body.passId !== undefined && { passId: body.passId as string }),
    ...(body.supersedes !== undefined && { supersedes: body.supersedes as string[] }),
    ...(body.request !== undefined && { request: body.request as string }),
    ...(model !== undefined && { model }),
    ...(body.images !== undefined && { images: body.images as Record<string, DraftImage> }),
  }
}

/** The outcomes of `POST …/proposals/<id>/outcomes` (A28) read, or the sentence that refuses the body. Each entry is judged by `decideOutcomes`. */
export function readOutcomesBody(body: unknown): unknown[] | string {
  const form = 'Outcomes are JSON: { "outcomes": [ { "n": 1, "state": "accepted" | "rejected", "made"?: "…" } ] }.'
  if (!isObj(body) || !Array.isArray(body.outcomes) || body.outcomes.length === 0 || Object.keys(body).some((k) => k !== 'outcomes')) return form
  return body.outcomes as unknown[]
}

/**
 * What a draft is checked against (A4, T2, P12): the saved board, each note's words as they are in
 * `notes/` now (null for a note that cannot be read, which `readDraft` calls missing), the images
 * named, and each image of the board's file in `assets/`. Writes nothing.
 */
export function draftContextOf(folder: string, doc: BoardDoc, images: ReadonlyMap<string, DraftImage>, videos?: ReadonlyMap<string, DraftVideo>): DraftContext {
  const realNotes = realNotesFolder(folder)
  const names = new Map<string, string>()
  return {
    board: doc,
    fontName(id) {
      try {
        if (!names.has(id)) names.set(id, vaultFonts(folder).verifiedName(id))
        return names.get(id)!
      } catch { return null }
    },
    noteWords: (file) => (realNotes === null ? null : readSafeNoteFile(realNotes, file)),
    images,
    ...(videos && { videos }),
    imageFiles: findImageFiles(referencedAssetIds(doc.objects), listNames(path.join(folder, 'assets'))),
  }
}

export function confirmVideos(folder: string, given?: Readonly<Record<string, DraftVideo>>): Map<string, DraftVideo> {
  const out = new Map<string, DraftVideo>()
  if (!given) return out
  const dir = path.join(folder, 'assets')
  const names = listNames(dir)
  function stored(id: string, video = false) {
    const name = typeof id === 'string' && findImageFile(id, names)
    if (!name) return false
    const file = path.join(dir, name)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || (video && stat.size > VIDEO_VAULT_MAX_BYTES)) return false
    const head = headOf(file, video ? 64 : IMAGE_HEAD_BYTES)
    return head && (video ? detectVideoContainer(head) === assetContentType(name) : !!imageInfo(head))
  }
  for (const [file, video] of Object.entries(given)) {
    if ('refusal' in video) {
      out.set(file, { refusal: typeof video.refusal === 'string' ? video.refusal : 'Check the video.' })
      continue
    }
    const { asset, posterAsset, keyframeAssets, width, height, durationSec, posterTimeSec } = video
    if (!stored(asset, true)) out.set(file, { refusal: file + ' is missing or is not an MP4 or WebM video.' })
    else if (![width, height].every(n => Number.isFinite(n) && n > 0)
      || (durationSec !== undefined && (!Number.isFinite(durationSec) || durationSec <= 0))
      || (posterTimeSec !== undefined && (!Number.isFinite(posterTimeSec) || posterTimeSec < 0))) {
      out.set(file, { refusal: 'Check the dimensions and timing of ' + file + '.' })
    } else if (!stored(posterAsset) || (keyframeAssets !== undefined && (!Array.isArray(keyframeAssets)
      || keyframeAssets.length > MAX_VIDEO_KEYFRAMES || !keyframeAssets.every(id => stored(id))))) {
      out.set(file, { refusal: 'Check the poster and keyframes for ' + file + '.' })
    } else out.set(file, { asset, posterAsset, keyframeAssets, width, height, durationSec, posterTimeSec })
  }
  return out
}

/** The first bytes of a file, enough for `imageInfo`; null when it cannot be read. */
function headOf(file: string, limit = IMAGE_HEAD_BYTES): Buffer | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(Math.min(limit, fs.fstatSync(fd).size))
    return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0))
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/**
 * T23: the images a draft names, as the server finds them. A refusal the tool sends stands. An image
 * said to be stored must be in `assets/` and readable as an image the editor imports; its size is read
 * from the file, whatever the draft says. Otherwise the file is refused with a sentence, which
 * `readDraft` names with the others. Writes nothing.
 */
export function confirmImages(folder: string, given: Readonly<Record<string, DraftImage>> | undefined): Map<string, DraftImage> {
  const assets = path.join(folder, 'assets')
  const names = listNames(assets)
  const out = new Map<string, DraftImage>()
  for (const [file, image] of Object.entries(given ?? {})) {
    if ('refusal' in image && typeof image.refusal === 'string') {
      out.set(file, { refusal: image.refusal })
      continue
    }
    const asset = 'asset' in image ? image.asset : undefined
    const stored = typeof asset === 'string' && asset !== '' ? findImageFile(asset, names) : null
    if (stored === null) {
      out.set(file, { refusal: `${file} was not stored in the folder’s assets.` })
      continue
    }
    const head = headOf(path.join(assets, stored))
    const info = head && imageInfo(head)
    out.set(file, info ? { asset: asset!, width: info.width, height: info.height } : { refusal: `${file} is not an image Yuriful can add.` })
  }
  return out
}

/**
 * A board's proposals as they are on disk, each file read once; files that are not proposals of this
 * board are skipped. Oldest first. A place for them that cannot be listed (a file standing where the
 * folder should be, a folder that cannot be read) holds none, so that it never stops the Boards list
 * or the other boards' proposals from answering. Rows accepted with a board that is in place count as
 * accepted, also while their file still says that they wait (`landedNotes`). Writes nothing.
 */
export const readProposals = (folder: string, boardId: string): Proposal[] => readCollection(folder, boardId).proposals

/** A board's proposals with what they say of each other, as every list gives them. `isWaiting` tells which wait. */
export const readListed = (folder: string, boardId: string): ListedProposal[] => withLineage(readProposals(folder, boardId))

/**
 * A board's proposals, and the files of its folder that could not be read as one. A list leaves those out. What
 * decides or replaces a proposal looks at them: one of them may be a proposal that replaced it.
 */
export interface Collection {
  proposals: Proposal[]
  /** `text` is null for a file another program holds. */
  unread: Array<{ id: string; text: string | null }>
  /** Proposal ids whose `.landed.json` receipt could not be read or parsed. */
  openLanded?: ReadonlySet<string>
  /** True when an accepting folder or an unnamed receipt could not be read. */
  blockedLanded?: boolean
}

export function readCollection(folder: string, boardId: string): Collection {
  const dir = proposalsDir(folder, boardId)
  if (dir === null) return { proposals: [], unread: [] }
  let names: string[]
  try {
    names = listNames(dir)
  } catch {
    return { proposals: [], unread: [] }
  }
  const files = names.filter((name) => !name.startsWith('.') && name.endsWith('.json'))
  if (files.length === 0) return { proposals: [], unread: [] }
  // before reading the files: a note goes only once its file is right
  const landedInfo = landedState(folder)
  const landed = new Map(landedInfo.notes.filter((n) => n.board === boardId).map((n) => [n.proposal, n]))
  const proposals: Proposal[] = []
  const unread: Collection['unread'] = []
  for (const name of files) {
    const id = name.slice(0, -'.json'.length)
    try {
      const bytes = readOrNull(path.join(dir, name))
      if (bytes === null) continue
      const read = proposalOf(bytes, boardId, id)
      if (read) proposals.push(asAccepted(read, landed))
      else unread.push({ id, text: bytes.toString('utf8') })
    } catch (e) {
      if (isHeld(e)) unread.push({ id, text: null })
    }
  }
  proposals.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return {
    proposals,
    unread,
    ...(landedInfo.blockedIds.size > 0 && { openLanded: landedInfo.blockedIds }),
    ...(landedInfo.anyBlocked && { blockedLanded: true }),
  }
}

type Refusal = Extract<ProposalRefusal, { detail: string; error: string }>
const HELD_OTHER: Refusal = { ok: false, error: 'busy', detail: 'A proposal on this board is held by another program. Try again in a moment.' }

/**
 * Why the proposal `id` can no longer be decided or replaced for another having replaced it, or null. A file that
 * cannot be read and names it may be the one that did, so it counts too.
 */
export function supersededRefusal({ proposals, unread }: Collection, id: string, replaced: ReadonlyMap<string, string> = supersessions(proposals)): Refusal | null {
  const by = replaced.get(id)
  if (by !== undefined) return { ok: false, error: 'superseded', detail: `Proposal ${id} was combined into proposal ${by}.` }
  for (const f of unread) {
    if (f.id !== id && f.text === null) return HELD_OTHER
  }
  for (const f of unread) {
    if (f.id !== id && f.text!.includes(`"${id}"`)) return { ok: false, error: 'unreadable', detail: `Proposal ${f.id} names this one and cannot be read.` }
  }
  return null
}

/** Why one of `ids` cannot be replaced, or null. `open`: the proposals whose Accept is not settled yet. */
export function replaceRefusal(collection: Collection, ids: readonly string[], open: ReadonlySet<string> = new Set()): Refusal | null {
  if (open.has('*') || collection.blockedLanded) return HELD_OTHER
  const byId = new Map(collection.proposals.map((p) => [p.id, p]))
  const unreadById = collection.unread.length ? new Map(collection.unread.map((f) => [f.id, f])) : undefined
  const replaced = supersessions(collection.proposals)
  for (const id of ids) {
    const found = byId.get(id)
    if (!found) {
      const file = unreadById?.get(id)
      if (file?.text === null) return HELD_OTHER
      return file ? { ok: false, error: 'unreadable', detail: `Proposal ${id} cannot be read.` } : { ok: false, error: 'not-found', detail: `This board has no proposal ${id}.` }
    }
    const refused = supersededRefusal(collection, id, replaced)
    if (refused) return refused
    if (open.has(id) || collection.openLanded?.has(id)) return HELD_OTHER
    if (found.items.some((item) => item.outcome)) return { ok: false, error: 'bad-request', detail: `Proposal ${id} already has accepted or rejected changes. Only one that is wholly undecided can be replaced.` }
  }
  return null
}

function proposalOf(bytes: Buffer, boardId: string, id: string): Proposal | null {
  try {
    const parsed = parseProposal(JSON.parse(bytes.toString('utf8')))
    return parsed && parsed.board === boardId && parsed.id === id ? parsed : null
  } catch {
    return null
  }
}


const MAKES = new Set<ProposalItem['kind']>(['add-text', 'add-image', 'add-video', 'add-frame'])
const OUTCOME_KEYS = new Set(['n', 'state', 'made'])

/**
 * A28, T3, P2: `entries` applied to `proposal` all together at `at`, or one sentence for each entry
 * that cannot be: not an item of the proposal, not accepted or rejected, carrying anything besides
 * `n`, `state` and `made`, a `made` on anything but an accepted addition, an item named twice, or one
 * already decided.
 */
export function decideOutcomes(proposal: Proposal, entries: readonly unknown[], at: number): { ok: true; proposal: Proposal } | { ok: false; refusals: string[] } {
  const refusals: string[] = []
  const decided = new Map<number, ProposalOutcomeEntry>()
  const count = proposal.items.length
  entries.forEach((entry, i) => {
    const which = `Outcome ${i + 1}`
    if (!isObj(entry)) return void refusals.push(`${which} is not an object with “n” and “state”.`)
    const extra = Object.keys(entry).find((k) => !OUTCOME_KEYS.has(k))
    if (extra !== undefined) return void refusals.push(`${which} carries “${extra}”; an outcome holds only “n”, “state” and “made”.`)
    const { n, state, made } = entry
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > count) return void refusals.push(`${which}: this proposal has no item ${JSON.stringify(n)}; its items are 1 to ${count}.`)
    if (state !== 'accepted' && state !== 'rejected') return void refusals.push(`${which}: item ${n} is “accepted” or “rejected”, not ${JSON.stringify(state)}.`)
    const item = proposal.items[n - 1]!
    if (made !== undefined) {
      if (state !== 'accepted') return void refusals.push(`${which}: item ${n} was rejected, so it made nothing.`)
      if (!MAKES.has(item.kind)) return void refusals.push(`${which}: item ${n} is a ${item.kind}, which makes nothing to record.`)
      if (typeof made !== 'string' || made === '') return void refusals.push(`${which}: “made” is the id of the record item ${n} made.`)
    }
    if (decided.has(n)) return void refusals.push(`${which}: item ${n} is decided twice in this request.`)
    if (item.outcome !== undefined) return void refusals.push(`${which}: item ${n} was already ${item.outcome.state}.`)
    decided.set(n, { n, state, ...(typeof made === 'string' && { made }) })
  })
  if (refusals.length > 0) return { ok: false, refusals }
  const items = proposal.items.map((item) => {
    const d = decided.get(item.n)
    return d ? { ...item, outcome: { state: d.state, at, ...(d.made !== undefined && { made: d.made }) } } : item
  })
  const next = parseProposal(JSON.parse(JSON.stringify({ ...proposal, items })))
  return next ? { ok: true, proposal: next } : { ok: false, refusals: ['These outcomes would leave a proposal Yuriful cannot read back.'] }
}

/** Where a board's histories on this computer ended at one moment: the size of each one's file. */
export type HistoryMark = Readonly<Record<string, number>>

/**
 * A decision whose board is about to be written, in `local/<device>/accepting/<proposal id>.json` until both
 * are stored. Once the board is in place the file is `<proposal id>.landed.json`: from then on the rows are
 * accepted, whatever the proposal's own file still says.
 */
interface AcceptNote {
  board: string
  proposal: string
  /** The board's revision once written. */
  rev: string
  /** Where the board's history ended before. An older entry can have the same revision. */
  after: HistoryMark
  at: number
  outcomes: ProposalOutcomeEntry[]
}

const LANDED = '.landed.json'

function proposalIdFromNote(name: string): string | null {
  const stem = name.endsWith(LANDED) ? name.slice(0, -LANDED.length) : name.endsWith('.json') ? name.slice(0, -'.json'.length) : ''
  return PROPOSAL_ID.test(stem) ? stem : null
}

interface AcceptNoteEntry {
  file: string
  proposalId: string | null
  landed: boolean
  note: AcceptNote | null
  /** True when the file could not be read (held/locked) or is a malformed `.landed.json` that must never be deleted. */
  unread: boolean
}

const validAcceptOutcome = (e: unknown): e is ProposalOutcomeEntry =>
  isObj(e) && typeof e.n === 'number' && Number.isInteger(e.n) && e.n >= 1 && e.state === 'accepted' && (e.made === undefined || typeof e.made === 'string')

/** The notes of the device whose folder is `local`; null in place of one cut short, and `unread` when held or malformed after landing. */
function acceptNotes(local: string): { entries: AcceptNoteEntry[]; dirUnread: boolean } {
  const dir = path.join(local, 'accepting')
  let names: string[] = []
  let dirUnread = false
  try {
    names = listNames(dir)
  } catch (e) {
    // Missing folder simply means no notes; any other failure must fail closed on decisions and replacement.
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') dirUnread = true
  }
  const entries = names.flatMap((name): AcceptNoteEntry[] => {
    const file = path.join(dir, name)
    const landed = name.endsWith(LANDED)
    const proposalId = proposalIdFromNote(name)
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<AcceptNote> | null
      const whole =
        typeof v?.board === 'string' &&
        typeof v.proposal === 'string' &&
        typeof v.rev === 'string' &&
        typeof v.at === 'number' &&
        isObj(v.after) &&
        Array.isArray(v.outcomes) &&
        v.outcomes.length > 0 &&
        v.outcomes.every(validAcceptOutcome)
      return [{ file, proposalId, landed, note: whole ? (v as AcceptNote) : null, unread: !whole && landed }]
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return []
      if (e instanceof SyntaxError) return [{ file, proposalId, landed, note: null, unread: landed }]
      return [{ file, proposalId, landed, note: null, unread: true }]
    }
  })
  return { entries, dirUnread }
}

/** Landed acceptance notes across all devices, plus any unreadable or malformed receipts that must fail closed. */
function landedState(folder: string): { notes: AcceptNote[]; blockedIds: Set<string>; anyBlocked: boolean } {
  const devices = path.join(folder, '.yuriful', 'local')
  let names: string[]
  try {
    names = listNames(devices)
  } catch (e) {
    return { notes: [], blockedIds: new Set(), anyBlocked: (e as NodeJS.ErrnoException)?.code !== 'ENOENT' }
  }
  const notes: AcceptNote[] = []
  const blockedIds = new Set<string>()
  let anyBlocked = false
  for (const name of names) {
    const { entries, dirUnread } = acceptNotes(path.join(devices, name))
    if (dirUnread) anyBlocked = true
    for (const entry of entries) {
      if (entry.landed && entry.note) notes.push(entry.note)
      else if (entry.unread) {
        if (entry.proposalId) blockedIds.add(entry.proposalId)
        else anyBlocked = true
      }
    }
  }
  return { notes, blockedIds, anyBlocked }
}

/** `proposal` with what `landed` says of it: the rows as its file will have them. */
function asAccepted(proposal: Proposal, landed: readonly AcceptNote[] | ReadonlyMap<string, AcceptNote>): Proposal {
  const note = landed instanceof Map ? landed.get(proposal.id) : (landed as readonly AcceptNote[]).find((n) => n.board === proposal.board && n.proposal === proposal.id)
  const decided = note && decideOutcomes(proposal, note.outcomes, note.at)
  return decided?.ok ? decided.proposal : proposal // refused: its file has them already
}

/** What a draft turned into: the stored proposal, or every refusal sentence. */
export type Drafted = { ok: true; proposal: Proposal } | { ok: false; refusals: string[] }

/** Warnings are never blocking; fit within parseProposal's bounds so large boards never fail to store. */
function storableWarnings(warnings?: readonly string[]): string[] | undefined {
  if (!warnings?.length) return undefined
  const clean = warnings
    .map(w => w.trim())
    .filter(w => w !== '')
    .map(w => (w.length > 500 ? `${w.slice(0, 499)}…` : w))
  if (!clean.length) return undefined
  if (clean.length <= 100) return clean
  return [...clean.slice(0, 99), `…and ${clean.length - 99} more warnings. Fine if intended.`]
}

/** B1 to B3: the proposal a draft makes on the board `board` at revision `base`, by `agent`, or every sentence that refuses it. Writes nothing. */
export function draftProposal(folder: string, board: { id: string; rev: string; doc: BoardDoc }, draft: ProposalDraftRequest, agent: string, at: number, inbox?: { id: string; literal: boolean }, artifacts?: PassArtifacts, linked?: LinkedDraft): Drafted {
  const context = draftContextOf(folder, board.doc, confirmImages(folder, { ...draft.images, ...linked?.images }), confirmVideos(folder, { ...draft.videos, ...linked?.videos }))
  const read = readDraft(linked?.changes ?? draft.changes, { ...context, literalCapture: inbox?.literal, literalRows: linked?.literalRows })
  if (!read.ok) return read
  const warnings = storableWarnings(artifacts?.warnings)
  const proposal = parseProposal(JSON.parse(JSON.stringify({
    v: 1, id: newId(), board: board.id, author: { kind: 'agent', name: agent },
    run: draft.run ?? newId(), at, reason: draft.reason, base: board.rev, items: read.items,
    ...(inbox && { inbox: inbox.id }), ...(inbox?.literal && { literalCapture: true }),
    ...(draft.supersedes && { supersedes: draft.supersedes }), ...(linked?.request !== undefined && { request: linked.request }),
    ...(linked?.captures.length && { captures: linked.captures }), ...(draft.model !== undefined && { model: draft.model }),
    ...(artifacts?.checkedAt !== undefined && { checks: { state: 'passed', at: artifacts.checkedAt } }),
    ...(warnings && { warnings }),
    ...(artifacts?.overviewPng && { preview: { overview: true, ...(artifacts.closePng && { close: true }) } }),
  })))
  return proposal ? { ok: true, proposal } : { ok: false, refusals: ['This proposal could not be stored in a form Yuriful can read back.'] }
}

/** A proposal's file as written: two-space JSON and a line feed, so a folder kept in version control shows a decision as a small change. */
const fileText = (p: Proposal) => `${JSON.stringify(p, null, 2)}\n`

const removeQuietly = (file: string) => {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* left for nobody: a stray temporary file starts with a dot and is never read as a proposal */
  }
}

export type StoreAnswer<T> = { ok: true; value: T } | Refusal | { ok: false; error: 'invalid-outcomes'; refusals: string[] }

const HELD = { ok: false as const, error: 'busy' as const, detail: 'The proposal’s file is held by another program. Try again in a moment.' }
const NOT_AN_ACCEPT = 'An Accept names a proposal of this board and the items it accepts.'

/** What `accept` came to. `written`: what `write` answered, with the proposal as recorded when the board was saved. */
export type Accepted<T> = { kind: 'done' | 'decided' | 'superseded' | 'busy' } | { kind: 'refused'; detail: string } | { kind: 'written'; answer: T; proposal?: Proposal }

/**
 * The proposals of every board of one folder, one request after another per board (a decision reads
 * a file and writes it back). A write the folder refuses throws `CannotWriteError` (`files.ts`).
 */
export class ProposalStore {
  private readonly queues = new Map<string, Promise<unknown>>()

  /**
   * `local`: this computer's own folder in the vault. `mark`: where the board's history ends now. `landed`: whether the
   * board is at `rev` now, or was stored at it later than `after` (ever, without one); null when a held file can't say.
   */
  constructor(private readonly opts: {
    folder: string; local: string; device: string; waitMs: number; now: () => number
    mark: (boardId: string) => HistoryMark; landed: (boardId: string, rev: string, after?: HistoryMark) => boolean | null
  }) {}

  private serial<T>(boardId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(boardId) ?? Promise.resolve()).then(work, work)
    this.queues.set(boardId, run.catch(() => {}))
    return run
  }

  /** B5: a board's proposals, oldest first; `pending` keeps those that wait, with an undecided item and not replaced. */
  list(boardId: string, state: 'pending' | 'all'): ListedProposal[] {
    const all = readListed(this.opts.folder, boardId)
    return state === 'all' ? all : all.filter(isWaiting)
  }

  /** A30: how many proposals of a board wait. */
  pendingCount(boardId: string): number {
    return activeOf(readProposals(this.opts.folder, boardId)).length
  }

  preview(boardId: string, id: string, view: 'overview' | 'close'): Buffer | null {
    const dir = proposalsDir(this.opts.folder, boardId)
    if (!dir || !PROPOSAL_ID.test(id) || (view !== 'overview' && view !== 'close')) return null
    try {
      for (const parent of [path.join(this.opts.folder, '.yuriful'), path.dirname(dir), dir]) {
        if (!fs.lstatSync(parent).isDirectory()) return null
      }
      const file = path.join(dir, `${id}.${view}.png`)
      return fs.lstatSync(file).isFile() ? fs.readFileSync(file) : null
    } catch {
      return null
    }
  }

  /**
   * A new proposal made and stored in one turn of the board's queue. `make` gets the board's proposals as they are
   * now, any Accept left unfinished settled first, and what it checked still holds when the file is placed. That
   * file is also all there is to a replacement: once it is there, the proposals it names are replaced.
   */
  publish<R>(boardId: string, make: (all: Collection, open: ReadonlySet<string>) => { proposal: Proposal; artifacts?: PassArtifacts } | { refused: R }): Promise<{ ok: true; value: Proposal } | Refusal | R> {
    return this.serial(boardId, async () => {
      const open = await this.settleNow(boardId)
      const made = make(await this.collect(boardId), open)
      return 'refused' in made ? made.refused : this.createNow(made.proposal, made.artifacts)
    })
  }

  create(proposal: Proposal, artifacts?: PassArtifacts): Promise<{ ok: true; value: Proposal } | Refusal> {
    return this.serial(proposal.board, () => this.createNow(proposal, artifacts))
  }

  /** The board's proposals, waiting a while for one that another program holds. */
  private async collect(boardId: string): Promise<Collection> {
    const until = Date.now() + this.opts.waitMs
    for (;;) {
      const all = readCollection(this.opts.folder, boardId)
      if (Date.now() >= until || !all.unread.some((f) => f.text === null)) return all
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  /** Publish the JSON last, so readers never see a proposal pointing at unfinished pictures. */
  private async createNow(proposal: Proposal, artifacts?: PassArtifacts): Promise<{ ok: true; value: Proposal } | Refusal> {
    const dir = proposalsDir(this.opts.folder, proposal.board)
    if (dir === null) return { ok: false, error: 'bad-request', detail: 'This board’s id cannot name a folder of proposals.' }
    const root = path.join(this.opts.folder, '.yuriful')
    for (const parent of [root, path.dirname(dir), dir]) {
      writingIn(root, () => fs.mkdirSync(parent, { recursive: true }))
      if (!fs.lstatSync(parent).isDirectory()) return { ok: false, error: 'bad-request', detail: 'Choose a proposals folder without links.' }
    }
    const place = (suffix: string, data: string | Buffer) => {
      const file = path.join(dir, proposal.id + suffix)
      const temp = tempPath(dir, this.opts.device)
      try {
        writingIn(dir, () => writeFlushed(temp, data))
        if (!writingIn(dir, () => placeNew(temp, file))) throw new Error('A proposal with this id is already stored.')
        return file
      } finally {
        removeQuietly(temp)
      }
    }
    const pictures: string[] = []
    try {
      if (proposal.preview) {
        if (!artifacts?.overviewPng || (proposal.preview.close && !artifacts.closePng)) throw Error('Missing preview pictures.')
        pictures.push(place('.overview.png', artifacts.overviewPng))
        if (proposal.preview.close) pictures.push(place('.close.png', artifacts.closePng!))
        flushDir(dir)
      }
      place('.json', fileText(proposal))
    } catch (e) {
      // A hard link may have published the JSON before its temporary name failed to unlink.
      if (!fs.existsSync(path.join(dir, proposal.id + '.json'))) {
        for (const file of pictures) removeQuietly(file)
      }
      throw e
    }
    flushDir(dir)
    return { ok: true, value: proposal }
  }

  /** B6: outcomes recorded on the proposal `id` of `boardId`, all or nothing, its file replaced whole. A replaced one takes none. */
  decide(boardId: string, id: string, entries: readonly unknown[]): Promise<StoreAnswer<Proposal>> {
    return this.serial(boardId, async () => {
      const open = await this.settleNow(boardId)
      const landed = landedState(this.opts.folder)
      if (open.has('*') || open.has(id) || landed.anyBlocked || landed.blockedIds.has(id)) {
        const shown = this.list(boardId, 'all').find((p) => p.id === id)
        const decided = shown && decideOutcomes(shown, entries, this.opts.now())
        return decided && !decided.ok ? { ok: false, error: 'invalid-outcomes', refusals: decided.refusals } : HELD
      }
      const found = await this.read(boardId, id)
      if (!found.ok) return found
      return supersededRefusal(await this.collect(boardId), id) ?? this.record(boardId, id, entries, this.opts.now())
    })
  }

  /**
   * A phone's Accept: `write` puts the board at revision `rev` in place, and the rows it applied are recorded
   * as accepted, with no other decision on this board's proposals in between. `write` runs only while every
   * row still waits. 'done': this very save was stored before, and its answer lost.
   *
   * The two files can't be written in one step, so a note of the decision goes first (`AcceptNote`). After a stop
   * between them the note and the board's history say which way it went, and `settle` finishes it.
   */
  accept<T extends object>(boardId: string, id: string, entries: unknown, rev: string, write: () => Promise<T>): Promise<Accepted<T>> {
    return this.serial(boardId, async (): Promise<Accepted<T>> => {
      const openSet = await this.settleNow(boardId)
      const landed = landedState(this.opts.folder)
      const open = openSet.has('*') || openSet.has(id) || landed.anyBlocked || landed.blockedIds.has(id)
      const found = await this.read(boardId, id)
      if (!found.ok) return found.error === 'busy' ? { kind: 'busy' } : { kind: 'refused', detail: found.error === 'not-found' ? found.detail : NOT_AN_ACCEPT }
      const proposal = asAccepted(found.value.proposal, landed.notes)
      if (!Array.isArray(entries) || entries.length === 0 || !entries.every((e) => isObj(e) && e.state === 'accepted')) return { kind: 'refused', detail: NOT_AN_ACCEPT }
      const outcomes = (entries as ProposalOutcomeEntry[]).map((e) => proposal.items[e.n - 1]?.outcome)
      if (outcomes.some((o) => o !== undefined)) return { kind: outcomes.every((o) => o?.state === 'accepted') && this.opts.landed(boardId, rev) ? 'done' : 'decided' }
      if (open) return { kind: 'busy' }
      const replaced = supersededRefusal(await this.collect(boardId), id)
      if (replaced) return replaced.error === 'superseded' || replaced.error === 'busy' ? { kind: replaced.error } : { kind: 'refused', detail: replaced.detail }
      const at = this.opts.now()
      const checked = decideOutcomes(proposal, entries, at)
      if (!checked.ok) return { kind: 'refused', detail: checked.refusals.join(' ') }

      const dir = path.join(this.opts.local, 'accepting')
      const note = path.join(dir, `${id}.json`)
      writingIn(dir, () => {
        fs.mkdirSync(dir, { recursive: true })
        writeFlushed(note, JSON.stringify({ board: boardId, proposal: id, rev, after: this.opts.mark(boardId), at, outcomes: entries } satisfies AcceptNote))
      })
      flushDir(dir)
      const answer = await write() // thrown out of: the note stays, and says what to look for
      if (!('ok' in answer && answer.ok)) {
        removeQuietly(note)
        return { kind: 'written', answer }
      }
      // The board is saved, so the answer is yes. A proposal's file that can't be written now is settled later.
      const landedFile = await this.markLanded(note)
      const recorded = await this.record(boardId, id, entries, at).catch(() => null)
      if (recorded?.ok) removeQuietly(landedFile)
      return { kind: 'written', answer, ...(recorded?.ok && { proposal: recorded.value }) }
    })
  }

  /** Finishes what a stop, or a held file, left between a board and the decision saved with it. Every board's when none is named. */
  async settle(boardId?: string): Promise<void> {
    const boards = new Set(acceptNotes(this.opts.local).entries.map(({ note }) => note?.board).filter((b): b is string => b !== undefined && (boardId === undefined || b === boardId)))
    for (const board of boards) await this.serial(board, () => this.settleNow(board))
  }

  /** The proposals of the board whose decision can't be settled yet. `*` means an unknown receipt or folder could not be read. */
  private async settleNow(boardId: string): Promise<Set<string>> {
    const open = new Set<string>()
    const { entries, dirUnread } = acceptNotes(this.opts.local)
    if (dirUnread) open.add('*')
    for (const { file, proposalId, landed: known, note, unread } of entries) {
      if (unread) {
        open.add(proposalId ?? '*')
        continue
      }
      if (note && note.board !== boardId) continue
      if (!note) {
        // Only an un-landed note can be a cut-short initial write before the board was saved; landed notes fail closed above.
        removeQuietly(file)
        continue
      }
      const landed = known || this.opts.landed(boardId, note.rev, note.after)
      if (landed === false) {
        removeQuietly(file)
        continue
      }
      const at = landed && !known ? await this.markLanded(file) : file
      let settled = false
      if (landed === true) {
        const recorded = await this.record(boardId, note.proposal, note.outcomes, note.at).catch(() => null)
        if (recorded?.ok || recorded?.error === 'not-found') {
          settled = true
        } else if (recorded?.error === 'invalid-outcomes') {
          // Only retire a landed receipt when the proposal file already records every one of its outcomes as accepted.
          const current = await this.read(boardId, note.proposal).catch(() => null)
          settled = Boolean(
            current?.ok &&
            note.outcomes.every((e) => current.value.proposal.items.find((i) => i.n === e.n)?.outcome?.state === 'accepted'),
          )
        }
      }
      if (settled) removeQuietly(at)
      else open.add(note.proposal)
    }
    return open
  }

  /** The note's board is in place, so every reader takes its rows as accepted from now on. Gives the note's name; the old one when it can't be renamed now. */
  private async markLanded(note: string): Promise<string> {
    const landed = note.replace(/\.json$/, LANDED)
    try {
      return (await replaceWithRetry(note, landed, this.opts.waitMs)) === 'moved' ? landed : note
    } catch {
      return note
    }
  }

  private async read(boardId: string, id: string): Promise<StoreAnswer<{ dir: string; file: string; was: Buffer; proposal: Proposal }>> {
    const dir = proposalsDir(this.opts.folder, boardId)
    const notFound = { ok: false as const, error: 'not-found' as const, detail: 'This board has no proposal with that id.' }
    if (dir === null || !PROPOSAL_ID.test(id)) return notFound
    // A place for the board's proposals that is there but cannot be listed is refused as one that cannot be written.
    writingIn(dir, () => listNames(dir))
    const file = path.join(dir, `${id}.json`)
    const was = await readWaiting(file, this.opts.waitMs)
    if (was === 'busy') return HELD
    const proposal = was && proposalOf(was, boardId, id)
    return proposal ? { ok: true, value: { dir, file, was, proposal } } : notFound
  }

  private async record(boardId: string, id: string, entries: readonly unknown[], at: number): Promise<StoreAnswer<Proposal>> {
    const found = await this.read(boardId, id)
    if (!found.ok) return found
    const { dir, file, was, proposal } = found.value
    const decided = decideOutcomes(proposal, entries, at)
    if (!decided.ok) return { ok: false, error: 'invalid-outcomes', refusals: decided.refusals }
    const temp = tempPath(dir, this.opts.device)
    try {
      writingIn(dir, () => writeFlushed(temp, fileText(decided.proposal)))
      // Replaced only while the file is still the one decided on; held by another program, it is tried again for a while.
      const unchanged = () => {
        try {
          return readOrNull(file)?.equals(was) === true
        } catch (e) {
          if (isHeld(e)) return null
          throw e
        }
      }
      const moved = await replaceWithRetry(temp, file, this.opts.waitMs, unchanged)
      if (moved !== 'moved') return { ok: false, error: 'busy', detail: 'The proposal’s file is held or was changed by another program. Try again in a moment.' }
    } catch (e) {
      throw asCannotWrite(e, dir)
    } finally {
      removeQuietly(temp)
    }
    flushDir(dir)
    return { ok: true, value: decided.proposal }
  }
}
