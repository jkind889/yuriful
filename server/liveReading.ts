/// <reference types="node" />
/**
 * What agents read from an open tab (agent canvas, Slice 6 plan, rule L11; spec rules 31 to 33), the
 * one copy the agent tools (`readingTools.ts`) and the command (`readingCommand.ts`) both go through.
 * Node only.
 *
 * Open tabs supply live context and pictures. Without a tab, the running server draws from disk.
 * Only when the server is offline do we use saved frame pictures and report their age.
 *
 * Writes nothing in the folder: the board files and saved pictures are only read.
 */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'
import type * as WsModule from 'ws'
import type { WebSocket } from 'ws'
import { noteDocToBlocks, readNoteMarkdown } from '../src/model/notes/index.ts'
import { withBlocks } from '../src/model/textDoc.ts'
import { readBoardFile } from '../src/model/boardFile.ts'
import { referencedAssetIds } from '../src/model/doc.ts'
import { referencedFontIds } from '../src/model/fontLibrary.ts'
import { escapeWords } from '../src/model/reading/blocksToMarkdown.ts'
import { frameNameOf, itemLines, readingItems, titleOf } from '../src/model/reading/boardToMarkdown.ts'
import type { ReadingItem } from '../src/model/reading/boardToMarkdown.ts'
import { readingOrderOf } from '../src/model/reading/order.ts'
import { whichBoard } from '../src/model/reading/readingViews.ts'
import type { BoardDoc, FrameRecord } from '../src/model/types.ts'
import { anchorId, findImageFiles, imageNameOfFile } from '../src/model/vaultNames.ts'
import type { LiveContextAnswer, LiveLegendEntry, LivePictureAnswer, LivePictureRequest } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, LIVE_PATH, PICTURE_WIDTH } from '../src/persistence/vaultApi.ts'
import { listNames, readWaiting } from './files.ts'
import { findRunningVault } from './local.ts'
import { isOutdated, readPreview } from './previews.ts'
import { NO_BROWSER, previewUnavailable, type PreviewRenderer } from './previewBrowser.ts'
import { Refusal, checkFolder, docOf, missingNotesOf, noteContentsOf } from './readingFolder.ts'

const require = createRequire(import.meta.url)

const BOARD_EXT = '.board.jsonl'
const HELD_WAIT_MS = 2000

export interface PictureAsk {
  /** `viewport`, `selection`, a frame (id, code or name) or item ids and codes separated by commas. */
  target: string
  /** A board's file or title; absent: the board the most recently used tab shows. */
  board?: string
  labels: boolean
  width: number
}

export interface VideoStill { label: string; data: string; mimeType: string }
export type LiveAnswer = ({ ok: true; text: string } | { ok: false; sentence: string }) & {
  stills?: VideoStill[]
  image?: { data: string; mimeType: string }
  /** For the code that asked, never shown: the error the server named, and what a preview's checks found. */
  code?: string
  checks?: { refusals: string[]; warnings: string[] }
  /** The board a preview was drawn from. */
  boardId?: string
  rev?: string
}

/** One board file as it is on disk now, or null when it cannot be read. */
interface DiskBoard {
  file: string
  id: string
  doc: BoardDoc
  /** The SHA-256 of the file: the revision a saved picture names. */
  revision: string
}

async function readBoardAt(folder: string, file: string): Promise<DiskBoard | null> {
  let bytes: Buffer | null | 'busy'
  try {
    bytes = await readWaiting(path.join(folder, 'boards', file), HELD_WAIT_MS)
  } catch {
    return null
  }
  if (bytes === null || bytes === 'busy') return null
  const read = readBoardFile(bytes.toString('utf8'))
  return read.ok ? { file, id: read.meta.id, doc: docOf(read.board), revision: createHash('sha256').update(bytes).digest('hex') } : null
}

/** The board a name means (R25), read; refused when it cannot be found or read. */
async function boardNamed(folder: string, wanted: string): Promise<DiskBoard> {
  const files = listNames(path.join(folder, 'boards')).filter((n) => n.endsWith(BOARD_EXT) && !n.startsWith('.'))
  const boards = await Promise.all(files.map(async (file) => ({ file, read: await readBoardAt(folder, file) })))
  const which = whichBoard(boards.map((b) => ({ file: b.file, title: b.read ? b.read.doc.title : null })), wanted)
  if (!which.found) throw new Refusal(which.message)
  const board = boards.find((b) => b.file === which.file)!.read
  if (!board) throw new Refusal(`\`${which.file}\` cannot be read as a board.`)
  return board
}

const notRunning = (folder: string, then: string) => new Refusal(`Yuriful is not running on ${path.basename(folder)}. ${then}`)
const NO_TAB = 'No Yuriful tab is open on a board right now.'

/** An agent's name as a header can carry it: plain ASCII only, `Agent` when nothing is left. */
export const headerAgent = (agent: string): string => agent.replace(/[^\x20-\x7e]/g, '').trim() || 'Agent'

/** Asks the running server; null when it cannot be reached. */
async function askServer<T>(running: { port: number; token: string }, route: string, agent: string | undefined, body?: unknown): Promise<T | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${running.port}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${running.token}`,
        // A header carries plain ASCII only.
        ...(agent !== undefined && { [AGENT_HEADER]: headerAgent(agent) }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(body === undefined ? 20_000 : 120_000),
    })
    return (await res.json()) as T
  } catch {
    return null
  }
}

// ---- What each frame and item is called -------------------------------------------------------------

const anchorOf = (id: string) => `^${anchorId(id)}`
const codeRef = (code: string | undefined) => (code ? ` [${code}]` : '')
const firstWords = (lines: readonly string[]) => {
  const line = lines.find((l) => l.trim() !== '' && !l.startsWith('*Caption:*'))?.replace(/^#+\s*/, '').trim() ?? ''
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

interface Named {
  item: ReadingItem
  id: string
  code: string | undefined
}

/** Every frame and card of the board by id, in reading order, with what each is called. */
function namedItems(folder: string, doc: BoardDoc): { byId: Map<string, Named>; order: string[]; imageFiles: Map<string, string | null>; missingNotes: Set<string> } {
  const imageFiles = findImageFiles(referencedAssetIds(doc.objects), listNames(path.join(folder, 'assets')))
  // P12: a note card whose file is missing is named so on the one line written for it.
  const missingNotes = missingNotesOf([doc], noteContentsOf(folder, [doc]))
  const byId = new Map<string, Named>()
  const order: string[] = []
  for (const item of readingItems(doc, readingOrderOf(doc))) {
    const rec = item.kind === 'frame' ? item.frame : item.kind === 'text' ? item.text : item.kind === 'image' ? item.image : item.kind === 'caption' ? item.caption : null
    if (!rec) continue
    byId.set(rec.id, { item, id: rec.id, code: rec.code })
    order.push(rec.id)
  }
  return { byId, order, imageFiles, missingNotes }
}

/** One line naming a frame or card: what it is, its code and its anchor, and its first words. */
function lineOf(n: Named, imageFiles: ReadonlyMap<string, string | null>, missingNotes?: ReadonlySet<string>): string {
  const ref = `${codeRef(n.code)} (${anchorOf(n.id)})`
  switch (n.item.kind) {
    case 'frame':
      return `frame “${escapeWords(frameNameOf(n.item.frame))}”${ref}`
    case 'image': {
      const file = imageFiles.get(n.item.image.assetId) ?? null
      return file === null ? `image, its file missing${ref}` : `image “${escapeWords(imageNameOfFile(file))}”${ref}`
    }
    case 'caption':
      return `caption of ${anchorOf(n.item.image.id)}${ref}: ${firstWords(itemLines(n.item, imageFiles))}`
    default:
      return `text${ref}: ${firstWords(itemLines(n.item, imageFiles, undefined, missingNotes))}`
  }
}

// ---- Live context (spec rule 31) --------------------------------------------------------------------

async function contextText(folder: string, agent: string | undefined): Promise<string> {
  checkFolder(folder)
  const running = await findRunningVault(folder)
  if (!running) throw notRunning(folder, 'Start it to read live context.')
  const answer = await askServer<LiveContextAnswer>(running, `${LIVE_PATH}/context`, agent)
  if (!answer) throw notRunning(folder, 'Start it to read live context.')
  if (!answer.ok) throw new Refusal(NO_TAB)
  const { context } = answer
  const board = await readBoardAt(folder, context.boardFile)
  const named = board ? namedItems(folder, board.doc) : { byId: new Map<string, Named>(), order: [], imageFiles: new Map<string, string | null>(), missingNotes: new Set<string>() }
  const inOrder = (ids: readonly string[]) => {
    const wanted = new Set(ids)
    return [...named.order.filter((id) => wanted.has(id)), ...ids.filter((id) => !named.byId.has(id))]
  }
  const unsaved = (id: string) => `${anchorOf(id)}: not saved yet`

  const out = [board ? `Board: “${escapeWords(titleOf(board.doc.title))}” (\`${context.boardFile}\`)` : `Board: \`${context.boardFile}\``, '']
  const selected = inOrder(context.selectedIds)
  out.push(`## Selected (${selected.length})`, '')
  if (selected.length === 0) out.push('Nothing is selected.', '')
  for (const id of selected) {
    const n = named.byId.get(id)
    if (!n) out.push(unsaved(id), '')
    else if (n.item.kind === 'frame') out.push(`Frame “${escapeWords(frameNameOf(n.item.frame))}”`, `${n.code ? `[${n.code}] ` : ''}${anchorOf(id)}`, '')
    else out.push(...itemLines(n.item, named.imageFiles, undefined, named.missingNotes), '')
  }
  const visible = inOrder(context.visibleIds)
  out.push(`## In view (${visible.length})`, '')
  if (visible.length === 0) out.push('Nothing is in view.')
  for (const id of visible) {
    const n = named.byId.get(id)
    out.push(`- ${n ? lineOf(n, named.imageFiles, named.missingNotes) : unsaved(id)}`)
  }
  return `${out.join('\n').trimEnd()}\n`
}

/** Spec rule 31: what the open tab shows, as Markdown; refused plainly when Yuriful is not running or no tab is open. */
export async function liveContext(folder: string, agent?: string): Promise<LiveAnswer> {
  try {
    return { ok: true, text: await contextText(folder, agent) }
  } catch (e) {
    return { ok: false, sentence: e instanceof Refusal ? e.message : `Yuriful could not read live context: ${e instanceof Error ? e.message : String(e)}` }
  }
}

// ---- Pictures (spec rules 32 and 33) ----------------------------------------------------------------

const isViewOrSelection = (target: string) => ['viewport', 'selection'].includes(target.trim().toLowerCase())
const targetWords = (target: string) => {
  const t = target.trim().toLowerCase()
  return t === 'viewport' ? 'the current view' : t === 'selection' ? 'the selection' : `“${escapeWords(target.trim())}”`
}

/** "3 hours ago", from milliseconds. */
export function ageWords(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'} ago`
  if (minutes < 1) return 'less than a minute ago'
  if (minutes < 60) return unit(minutes, 'minute')
  if (minutes < 48 * 60) return unit(Math.floor(minutes / 60), 'hour')
  return unit(Math.floor(minutes / (24 * 60)), 'day')
}

function legendLines(legend: readonly LiveLegendEntry[], board: DiskBoard | null, folder: string): string[] {
  if (legend.length === 0) return ['No frame or item in it has a label yet.']
  const named = board ? namedItems(folder, board.doc) : null
  return ['Labels drawn on it:', ...legend.map((e) => {
    const n = named?.byId.get(e.id)
    return `- ${e.code}: ${n ? lineOf(n, named!.imageFiles, named!.missingNotes) : `${e.kind} (${anchorOf(e.id)})`}`
  })]
}

/** The frame a word names on a board: by id, anchor, label code or name, as `read_item` finds one. */
function frameNamed(doc: BoardDoc, wanted: string): FrameRecord | 'several' | null {
  const raw = wanted.trim()
  const id = raw.startsWith('^') ? raw.slice(1) : raw
  const found = doc.frames.find((f) => f.id === id) ?? doc.frames.find((f) => anchorId(f.id) === id) ?? (raw.startsWith('^') ? undefined : doc.frames.find((f) => f.code?.toUpperCase() === id.toUpperCase()))
  if (found) return found
  const named = doc.frames.filter((f) => frameNameOf(f).normalize('NFC').toLowerCase() === id.normalize('NFC').toLowerCase())
  return named.length > 1 ? 'several' : (named[0] ?? null)
}

async function savedPicture(folder: string, ask: PictureAsk, board: DiskBoard | null, why: string): Promise<LiveAnswer> {
  if (isViewOrSelection(ask.target)) throw new Refusal(`${why} A picture of ${targetWords(ask.target)} needs a Yuriful tab open on the board.`)
  if (!board) throw new Refusal(`${why} Name the board too, so the picture saved with it can be found.`)
  const title = `“${escapeWords(titleOf(board.doc.title))}”`
  const frame = frameNamed(board.doc, ask.target)
  if (frame === 'several') throw new Refusal(`More than one frame on ${title} is named ${targetWords(ask.target)}. Name one by its label code or id.`)
  if (!frame) throw new Refusal(`${why} Pictures are saved for frames only, and no frame on ${title} is ${targetWords(ask.target)}.`)
  const name = `the frame “${escapeWords(frameNameOf(frame))}”${codeRef(frame.code)}`
  const saved = readPreview(folder, board.id, frame.id)
  if (!saved) throw new Refusal(`${why} No picture of ${name} is saved yet; one is saved after the board next changes in an open tab.`)
  const { entry } = saved
  const since = entry.revision === '' ? 'Whether the board has changed since is not known.' : entry.revision === board.revision ? 'The board has not changed since.' : 'The board has changed since it was drawn.'
  const text = [
    `Saved picture of ${name} on ${title} (\`${board.file}\`), ${entry.width} × ${entry.height} pixels, drawn ${new Date(entry.updatedAt).toISOString()} (${ageWords(Date.now() - entry.updatedAt)}). ${since}`,
    ...(isOutdated(entry) ? ['', 'An earlier version of Yuriful drew it, so its text may be the wrong size or cut off. Start Yuriful to get a new one.'] : []),
    '',
    `${why} This is the picture saved with the board${ask.labels ? '; saved pictures have no labels drawn on them' : ''}.`,
  ]
  return { ok: true, text: `${text.join('\n')}\n`, image: { data: saved.bytes.toString('base64'), mimeType: saved.type } }
}

async function pictureOf(folder: string, ask: PictureAsk, agent: string | undefined): Promise<LiveAnswer> {
  checkFolder(folder)
  const named = ask.board === undefined ? null : await boardNamed(folder, ask.board)
  const running = await findRunningVault(folder)
  if (!running) return savedPicture(folder, ask, named ?? (await onlyBoard(folder)), `Yuriful is not running on ${path.basename(folder)}.`)
  const request: LivePictureRequest = { target: ask.target, labels: ask.labels, width: ask.width, ...(named && { boardFile: named.file }) }
  const answer = await askServer<PictureAnswer>(running, `${LIVE_PATH}/picture`, agent, request)
  if (!answer) throw new Refusal('Yuriful did not return a picture. Try again.')
  if (!answer.ok) {
    if (answer.reason !== 'no-tab') throw new Refusal(answer.message)
    const why = named ? `No Yuriful tab has “${escapeWords(titleOf(named.doc.title))}” open.` : NO_TAB
    throw new Refusal(isViewOrSelection(ask.target) ? `${why} A picture of ${targetWords(ask.target)} needs a Yuriful tab open on the board.` : why)
  }
  const board = named ?? (await readBoardAt(folder, answer.boardFile))
  const title = board ? `“${escapeWords(titleOf(board.doc.title))}” (\`${answer.boardFile}\`)` : `\`${answer.boardFile}\``
  const source = answer.source === 'browser' ? 'Yuriful from the saved board' : 'the open Yuriful tab'
  const text = [`Picture of ${targetWords(ask.target)} on ${title}, ${answer.width} × ${answer.height} pixels, drawn now by ${source}.`, '', ...(ask.labels ? legendLines(answer.legend, board, folder) : ['No labels are drawn on it.'])]
  return { ok: true, text: `${text.join('\n')}\n`, image: { data: answer.dataBase64, mimeType: answer.mimeType } }
}

/** The folder's one readable board, when it has exactly one; else null. */
async function onlyBoard(folder: string): Promise<DiskBoard | null> {
  const files = listNames(path.join(folder, 'boards')).filter((n) => n.endsWith(BOARD_EXT) && !n.startsWith('.'))
  let found: DiskBoard | null = null
  for (const file of files) {
    const board = await readBoardAt(folder, file)
    if (!board) continue
    if (found) return null
    found = board
  }
  return found
}

type PictureAnswer = (LivePictureAnswer & { source?: 'browser' }) | { ok: false; reason: 'unavailable'; message: string }

/** Called only after the hub finds no tab. The handler has checked the board file name. */
export async function pictureFromDisk(folder: string, ask: LivePictureRequest, renderer?: PreviewRenderer): Promise<PictureAnswer> {
  if (isViewOrSelection(ask.target)) return { ok: false, reason: 'no-tab', message: 'No Yuriful tab has this board open.' }
  const board = ask.boardFile ? await readBoardAt(folder, ask.boardFile) : await onlyBoard(folder)
  if (!board) return { ok: false, reason: 'target', message: ask.boardFile ? 'Yuriful could not read this board.' : 'Name the board to draw a picture.' }
  if (!renderer) return { ok: false, reason: 'unavailable', message: NO_BROWSER }
  const notes = noteContentsOf(folder, [board.doc])
  const doc = notes.size === 0 ? board.doc : {
    ...board.doc,
    objects: board.doc.objects.map((o) => {
      if (o.type !== 'text' || !o.noteFile) return o
      const md = notes.get(o.noteFile)
      return md === undefined ? o : withBlocks(o, noteDocToBlocks(readNoteMarkdown(md)))
    }),
  }
  const { file } = board
  const assetUrls: Record<string, string> = Object.create(null)
  const assets = findImageFiles(referencedAssetIds(doc.objects), listNames(path.join(folder, 'assets')))
  for (const [id, name] of assets) if (name) assetUrls[id] = `/api/assets/${encodeURIComponent(name)}`
  const width = Math.max(PICTURE_WIDTH.min, Math.min(PICTURE_WIDTH.max, ask.width ?? PICTURE_WIDTH.default))
  const result = await renderer.renderTarget({
    doc, target: ask.target, labels: ask.labels ?? true, width, assetUrls, fontIds: [...referencedFontIds(doc.objects)],
  })
  if (result.ok) return { ...result, boardFile: file, source: 'browser' }
  return { ok: false, reason: previewUnavailable(result.error) ? 'unavailable' : 'target', message: result.error }
}

export async function livePicture(folder: string, ask: PictureAsk, agent?: string): Promise<LiveAnswer> {
  try {
    const width = Math.min(PICTURE_WIDTH.max, Math.max(PICTURE_WIDTH.min, Math.round(ask.width)))
    return await pictureOf(folder, { ...ask, width }, agent)
  } catch (e) {
    return { ok: false, sentence: e instanceof Refusal ? e.message : `Yuriful could not take the picture: ${e instanceof Error ? e.message : String(e)}` }
  }
}

// ---- The agent's own link (L8, V1) -------------------------------------------------------------------

/**
 * Keeps an agent link open to the Yuriful running on `folder`, named `name`, so every open tab's header
 * says the agent is connected. Looks again quietly, every 1 to 15 seconds, while Yuriful is not running
 * or after it stops. Never throws; `close` ends it.
 */
export function startAgentLink(folder: string, name: string): { close(): void } {
  const { WebSocket: Socket } = require('ws') as typeof WsModule
  let closed = false
  let socket: WebSocket | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let wait = 1000
  const again = () => {
    if (closed) return
    timer = setTimeout(() => void attempt(), wait)
    timer.unref()
    wait = Math.min(wait * 2, 15_000)
  }
  const attempt = async () => {
    timer = null
    const running = await findRunningVault(folder).catch(() => null)
    if (closed) return
    if (!running) return again()
    const ws = new Socket(`ws://127.0.0.1:${running.port}${LIVE_PATH}?role=agent&name=${encodeURIComponent(name)}`, { headers: { Authorization: `Bearer ${running.token}` } })
    socket = ws
    ws.on('open', () => (wait = 1000))
    ws.on('error', () => {})
    ws.on('close', () => {
      if (socket === ws) socket = null
      again()
    })
  }
  void attempt()
  return {
    close() {
      closed = true
      if (timer) clearTimeout(timer)
      socket?.close()
      socket = null
    },
  }
}
