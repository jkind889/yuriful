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
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { referencedAssetIds } from '../src/model/doc.ts'
import { newId } from '../src/model/id.ts'
import { readDraft, statusOf } from '../src/model/proposals/index.ts'
import type { DraftImage, ItemStatus, Place, Proposal, ProposalItem } from '../src/model/proposals/index.ts'
import { escapeWords } from '../src/model/reading/blocksToMarkdown.ts'
import { titleOf } from '../src/model/reading/boardToMarkdown.ts'
import { utc } from '../src/model/reading/readingViews.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { anchorId, findImageFiles } from '../src/model/vaultNames.ts'
import type { ProposalDraftAnswer } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, NEW_BOARD } from '../src/persistence/vaultApi.ts'
import { listNames } from './files.ts'
import { imageInfo } from './imageInfo.ts'
import type { ImageInfo } from './imageInfo.ts'
import { headerAgent } from './liveReading.ts'
import type { LiveAnswer } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { readSafeNoteFile, realNotesFolder } from './notes.ts'
import { draftContextOf, isPending, readProposals, reasonRefusal } from './proposals.ts'
import { Refusal, checkFolder, chooseBoard, readableBoards } from './readingFolder.ts'

/** Who proposes: the agent's client as its header names it (absent: `Agent`), and the run of its session (absent: one of its own). */
export interface Proposer {
  agent?: string
  run?: string
}

const notRunning = (folder: string) => new Refusal(`Yuriful is not running on ${path.basename(folder)}. Start it to propose changes.`)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// ---- What an item says ------------------------------------------------------------------------------

/** A thing an item refers to: its name as the proposal kept it (T1), a `#name` of this proposal as written, else its anchor. */
const nameIn = (item: ProposalItem, ref: string): string => item.labels?.[ref] ?? (ref.startsWith('#') ? ref : `^${anchorId(ref)}`)

function placeWords(item: ProposalItem, place: Place | undefined): string {
  if (place === undefined) return ' wherever it fits'
  if ('in' in place) return ` in ${nameIn(item, place.in)}${place.after === undefined ? '' : `, after ${nameIn(item, place.after)}`}`
  if ('below' in place) return ` below ${nameIn(item, place.below)}`
  return ` beside ${nameIn(item, place.beside)}`
}

/** One line saying what an item does. */
export function itemWords(item: ProposalItem): string {
  switch (item.kind) {
    case 'add-text':
      return item.note !== undefined ? `adds a card of notes/${item.note}${placeWords(item, item.place)}` : `adds a text${placeWords(item, item.place)}`
    case 'add-image':
      return `adds an image${item.caption !== undefined ? ' with a caption' : ''}${placeWords(item, item.place)}`
    case 'add-frame':
      return `adds the frame “${escapeWords(item.title)}”${placeWords(item, item.place)}`
    case 'add-wire':
      return `joins ${nameIn(item, item.from)} to ${nameIn(item, item.to)} with a wire${item.arrow ? ' that ends in an arrow' : ''}`
    case 'move':
      return `moves ${item.items.map((id) => nameIn(item, id)).join(', ')}${placeWords(item, item.place)}`
    case 'resize':
      return item.times !== undefined ? `resizes ${nameIn(item, item.item)} to ${item.times} times its size` : `resizes ${nameIn(item, item.item)} to ${item.width} wide`
    case 'words':
      return `changes the words of ${nameIn(item, item.item)}`
    case 'delete':
      return `deletes ${nameIn(item, item.item)}`
    case 'caption':
      return `changes the caption of ${nameIn(item, item.image)}`
  }
}

/** The words an item proposes, when it proposes any, shown as text and never as anything else (A35). */
function proposedWords(item: ProposalItem): string | undefined {
  if (item.kind === 'add-text') return item.words
  if (item.kind === 'add-image') return item.caption
  if (item.kind === 'words' || item.kind === 'caption') return item.words
  return undefined
}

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
function ask(running: { port: number; token: string }, method: string, route: string, body: string | Buffer, type: string, agent?: string): Promise<{ status: number; json: Record<string, unknown> } | null> {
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

interface LocalImage {
  file: string
  bytes: Buffer
  info: ImageInfo
}

/** An image upload's body: a line of JSON saying what it is, then its bytes (`PUT /api/assets/<id>`). */
const uploadBody = (image: LocalImage, id: string): Buffer =>
  Buffer.concat([Buffer.from(`${JSON.stringify({ name: path.basename(image.file), type: image.info.type, base: null, ids: [id] })}\n`, 'utf8'), image.bytes])

/** A number of bytes in words: `512 bytes`, `16 KB`, `512 MB`. */
function bytesWords(n: number): string {
  if (n < 1024) return `${n} bytes`
  if (n < 1024 * 1024) return `${Math.floor(n / 1024)} KB`
  return `${Math.floor(n / (1024 * 1024))} MB`
}

/** Every image file the changes name, read once: the ones the editor can import, and a sentence for each that cannot be added. */
function readImages(changes: readonly unknown[]): { good: LocalImage[]; refused: Map<string, string> } {
  const files = [...new Set(changes.flatMap((c) => (isObj(c) && c.kind === 'add-image' && typeof c.file === 'string' && c.file !== '' ? [c.file] : [])))]
  const good: LocalImage[] = []
  const refused = new Map<string, string>()
  for (const file of files) {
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

/** The changes checked against the board as saved, with `images` standing for the image files; throws every refusal as one. */
function checkDraft(folder: string, doc: BoardDoc, changes: readonly unknown[], images: ReadonlyMap<string, DraftImage>): void {
  const read = readDraft(changes, draftContextOf(folder, doc, images))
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

async function propose(folder: string, given: { board: string; reason: string; changes: readonly unknown[] }, who: Proposer): Promise<string> {
  checkFolder(folder)
  const reasonRefused = reasonRefusal(given.reason)
  if (reasonRefused !== null) throw new Refusal(reasonRefused)
  const board = await chooseBoard(folder, given.board)
  const running = await findRunningVault(folder)
  if (!running) throw notRunning(folder)

  // T23: every image is read and judged first, and the whole draft checked, before anything is uploaded.
  const { good, refused } = readImages(given.changes)
  const standIns = (over: ReadonlyMap<string, string> = new Map()) =>
    new Map<string, DraftImage>([
      ...good.map((g): [string, DraftImage] => [g.file, over.has(g.file) ? { refusal: over.get(g.file)! } : { asset: 'not-stored-yet', width: g.info.width, height: g.info.height }]),
      ...[...refused].map(([file, refusal]): [string, DraftImage] => [file, { refusal }]),
    ])
  checkDraft(folder, board.doc, given.changes, standIns())

  // The largest goes first: if the server finds it too large, nothing has been stored, and the limit it names judges the rest.
  const stored = new Map<string, DraftImage>()
  const ids = new Map(good.map((g) => [g.file, newId()]))
  const order = [...good].sort((a, b) => uploadBody(b, ids.get(b.file)!).length - uploadBody(a, ids.get(a.file)!).length)
  for (const image of order) {
    const id = ids.get(image.file)!
    const body = uploadBody(image, id)
    const answer = await ask(running, 'PUT', `/api/assets/${encodeURIComponent(id)}?board=${NEW_BOARD}`, body, 'application/octet-stream', who.agent)
    if (answer === null) throw notRunning(folder)
    if (answer.status === 413) {
      const limit = typeof answer.json.limit === 'number' ? answer.json.limit : body.length - 1
      const over = new Map(good.filter((g) => uploadBody(g, ids.get(g.file)!).length > limit).map((g) => [g.file, `${g.file} is larger than the ${bytesWords(limit)} an image can be.`]))
      checkDraft(folder, board.doc, given.changes, standIns(over))
      throw new Refusal(`${image.file} is larger than the ${bytesWords(limit)} an image can be.`)
    }
    if (answer.json.ok !== true) throw new Refusal(`${image.file} could not be stored: ${typeof answer.json.detail === 'string' ? answer.json.detail : `Yuriful answered ${answer.status}.`}`)
    stored.set(image.file, { asset: id, width: image.info.width, height: image.info.height })
  }

  const draft = { reason: given.reason, changes: given.changes, ...(who.run !== undefined && { run: who.run }), ...(stored.size > 0 && { images: Object.fromEntries(stored) }) }
  const answer = await ask(running, 'POST', `/api/boards/${encodeURIComponent(board.file)}/proposals`, JSON.stringify(draft), 'application/json', who.agent)
  if (answer === null) throw notRunning(folder)
  const json = answer.json as ProposalDraftAnswer
  if (json.ok) return proposedText(json.proposal, board)
  if (json.error === 'invalid-draft') throw new Refusal(json.refusals.join('\n'))
  throw new Refusal('detail' in json && typeof json.detail === 'string' ? json.detail : `Yuriful could not take the proposal: it answered ${answer.status}.`)
}

/**
 * A31: an agent's draft proposed on a board of the folder through the running Yuriful: the answer
 * naming the proposal and each item's number, or every sentence that refuses it. Never throws.
 */
export async function proposeChanges(folder: string, given: { board: string; reason: string; changes: readonly unknown[] }, who: Proposer = {}): Promise<LiveAnswer> {
  try {
    return { ok: true, text: await propose(folder, given, who) }
  } catch (e) {
    return { ok: false, sentence: e instanceof Refusal ? e.message : `Yuriful could not take the proposal: ${e instanceof Error ? e.message : String(e)}` }
  }
}

// ---- Listing (A32, A35, P2, T24) ---------------------------------------------------------------------

function proposalLines(p: Proposal, doc: BoardDoc, noteWords: (file: string) => string | null, imageFiles: ReadonlyMap<string, string | null>, depth: string): string[] {
  const out = [`${depth} Proposal ${p.id}`, '', `From ${p.author.name} at ${utc(p.at)}, run ${p.run}.`, `Reason: ${p.reason}`, '']
  for (const item of p.items) {
    out.push(`- ${item.n}: ${itemWords(item)}: ${stateWords(statusOf(item, p, doc, noteWords, imageFiles))}`)
    const words = proposedWords(item)
    if (words !== undefined) out.push('  Proposed words:', ...words.replace(/\r\n|\r/g, '\n').split('\n').map((line) => `    ${line}`))
  }
  return out
}

async function listing(folder: string, given: { board?: string; state?: string }): Promise<string> {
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
    const proposals = readProposals(folder, board.id).filter((p) => state === 'all' || isPending(p))
    if (proposals.length === 0) continue
    const imageFiles = findImageFiles(referencedAssetIds(board.doc.objects), assets)
    const depth = given.board === undefined ? '###' : '##'
    sections.push([...(given.board === undefined ? [`## ${named(board)}`, ''] : []), ...proposals.flatMap((p) => [...proposalLines(p, board.doc, noteWords, imageFiles, depth), ''])])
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
 * Writes nothing. Never throws.
 */
export async function listProposals(folder: string, given: { board?: string; state?: string } = {}): Promise<LiveAnswer> {
  try {
    return { ok: true, text: await listing(folder, given) }
  } catch (e) {
    return { ok: false, sentence: e instanceof Refusal ? e.message : `Yuriful could not read the proposals: ${e instanceof Error ? e.message : String(e)}` }
  }
}
