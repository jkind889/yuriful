/// <reference types="node" />
/**
 * A vault on disk (agent canvas, Slice 2 plan, rules 5 to 25; Slice 3 plan, B1, B4, B4a, B8 to B10,
 * B19 to B40). Node only.
 *
 *   boards/<name>.board.jsonl          the boards, each its own file (rule 7, B1)
 *   boards/<name>.md                   each board's reading file (Slice 4, R31 to R37; see `readingFile.ts`)
 *   AGENTS.md                          the guide file, written at start when nothing has that name (R38)
 *   assets/<name>-<id>.<ext>           the images of every board, kept after board edits (rules 12 and 13)
 *   .yuriful/local/.gitignore          rule 6a
 *   .yuriful/local/<device>/           this computer's own (rule 22b; see `local.ts`), and, by board id (B24):
 *     histories.json                   which board file each history below last followed
 *     history/<key>.jsonl              one line per save that changed the board (rules 20 to 23)
 *     boards/<key>.board.jsonl         the board as this computer last wrote it (rule 21)
 *     bin/<time> <name>.board.jsonl    a deleted board (B27), with its history and its own copy beside it
 *                                      as `<time> <name>.history.jsonl` and `<time> <name>.copy.jsonl`
 *   .yuriful/previews/<board id>/      each frame's last picture and `index.json` (Slice 6, rule L7; see `previews.ts`)
 *   notes/<path>.md                    notes, plain Markdown files, freely nested (Slice 5, N12; see `notes.ts`),
 *                                      watched while anyone listens (`onNoteEvent`, N14; see `noteWatcher.ts`)
 *   .yuriful/local/<device>/note-bin/  this computer's deleted notes (T7, T10)
 *
 * One `Vault` serves one folder and every board in it. Per folder: the token, the running mark,
 * `assets/` and the record of histories. Per board file: a waiting line for its requests (rule 14b),
 * the board as last read (its revision), and the history it follows. Requests to one board are taken
 * one after another; requests to two boards do not wait for each other (B38). A board is kept in
 * memory between requests and its file is read and hashed each time, so a change made by anything at
 * all is seen (rule 14) while an ordinary save parses nothing it does not have to (measurement M3).
 *
 * A history is named by the board's own id (`historyKey`), so it follows the board through a rename
 * (B24). Two files holding one id are two boards (B25): the history stays with the file this computer
 * last wrote, and the other gets a history of its own under the id with a number after it.
 *
 * A board's file follows its title (B20): once a save is written, a file whose name is not the one its
 * title gives is renamed, and the record of its history follows it in the same step. A save or image
 * that carries the board's id is taken to the file holding that id when the file it names is not
 * there or holds another board ("A save says which board it is for"). Deleting moves the file, its
 * history and its own copy into this computer's bin; restoring puts them back; the bin keeps a board
 * for 30 days of the server's clock (`VaultOptions.now`), checked at start and at each list.
 *
 * Reused, not rewritten: `writeBoardFile` and `readBoardFile` (every byte of a board file),
 * `compactOps` and `expandOps` (the small form), `diffBoards` and `applyOps` (Slice 1),
 * `boardFileName`, `imageFileName`, `findImageFile` and `findImageFiles` (every file name).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardFileMeta, ReadBoardFile } from '../src/model/boardFile.ts'
import { normalizeTitle, referencedAssetIds } from '../src/model/doc.ts'
import { newId } from '../src/model/id.ts'
import { applyOps, diffBoards } from '../src/model/ops.ts'
import type { BoardState, Op } from '../src/model/ops.ts'
import { compactOps, expandOps } from '../src/model/opsCompact.ts'
import type { CompactOp } from '../src/model/opsCompact.ts'
import { DEFAULT_TITLE } from '../src/model/types.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { followWikiLinks, frameRenames, noteRename } from '../src/model/wikiIndex.ts'
import type { WikiRename } from '../src/model/wikiLinks.ts'
import { companionPath, ensureCompanion, proposalCompanion } from './imageCompanion.ts'
import { activeOf } from '../src/model/proposals/index.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { PassArtifacts } from './previewGate.ts'
import { noBoardPass, noProposalPass, PASS_TTL_MS, placesSomething, reservationOf, waitingChanged } from './previewGate.ts'
import { proposalAssets, rememberUpload, settleReceipts, settleUploads } from './rejectedImages.ts'
import { imageInfo } from './imageInfo.ts'
import { boardFileName, findImageFile, findImageFiles, foldCase, idPartOf, imageFileName, isNamedAfter, reducedId } from '../src/model/vaultNames.ts'
import type { EntryAuthor } from '../src/persistence/boardStore.ts'
import type {
  ActionAnswer,
  BoardList,
  BoardRow,
  CannotWriteAnswer,
  DeletedRow,
  DirectEditsAnswer,
  HistoryLine,
  ImageAnswer,
  ImageUpload,
  LoadAnswer,
  PreviewAnswer,
  ProposalDraftAnswer,
  ProposalDraftRequest,
  ProposalListAnswer,
  ProposalOutcomeEntry,
  ProposalOutcomesAnswer,
  ProposalRefusal,
  SaveAnswer,
  SaveRequest,
  VaultInfo,
} from '../src/persistence/vaultApi.ts'
import { NEW_BOARD, VAULT_API_FORMAT } from '../src/persistence/vaultApi.ts'
import {
  appendFlushed,
  asCannotWrite,
  CannotWriteError,
  errorCode,
  flushDir,
  isHeld,
  listNames,
  moveWithRetry,
  placeNew,
  readOrNull,
  readWaiting,
  removeStrayTemps,
  replaceWithRetry,
  tempPath,
  writeFlushed,
  writingIn,
} from './files.ts'
import { deviceName, markRunning, openLocal, VaultError } from './local.ts'
import type { Running } from './local.ts'
import { normalizeNotePath, noteKey, NoteStore } from './notes.ts'
import type { BoardsUpdateResult, CreateNoteInput, CreateNoteResult, DeleteNoteResult, NoteListResult, ReadNoteResult, RenameNoteResult, RestoreNoteResult, SaveNoteResult } from './notes.ts'
import { NoteWatcher } from './noteWatcher.ts'
import type { NoteWatchEvent } from './noteWatcher.ts'
import { outdatedPictures, pictureInfo, previewIdRefusal, prunePreviews, readPreview, removeBoardPreviews, writePreview } from './previews.ts'
import type { PreviewEntry, PreviewType } from './previews.ts'
import { directChanges, recordTouches, withoutEstimates } from './agentFollowUp.ts'
import { DirectEditsStore } from './directEdits.ts'
import { linkDraft } from './draftLinks.ts'
import { draftProposal, ProposalStore, readProposals } from './proposals.ts'
import type { HistoryMark } from './proposals.ts'
import { OpenQuestions } from './requests.ts'
import { putRight, removeLeftOvers, removeReading, wantedFor, writeGuide } from './readingFile.ts'
import { docOf } from './readingFolder.ts'
import { assetContentType, detectVideoContainer, isVideoMime, normalMime, VIDEO_VAULT_MAX_BYTES, videoExtension } from './videoMedia.ts'

/** The steps of a save, in order (the grid "A save cut short"). */
export type SaveStep = 'image' | 'temp' | 'move' | 'history' | 'answer'

/** T9: a rename of a note, with the note's revision under its new name and the board files whose cards now name it. */
export type VaultRenameNoteResult =
  | (Extract<RenameNoteResult, { ok: true }> & { revision: string | null; updatedBoards: string[] })
  | Exclude<RenameNoteResult, { ok: true }>

/** T7: a note into the bin (`binned: true`), or left where it is because another board still shows it (`binned: false`). */
export type VaultDeleteNoteResult = (Extract<DeleteNoteResult, { ok: true }> & { binned: true }) | { ok: true; binned: false; path: string } | Exclude<DeleteNoteResult, { ok: true }>

/** T10: a note put back from the bin, with its revision as restored (null when it could not be read straight after). */
export type VaultRestoreNoteResult = (Extract<RestoreNoteResult, { ok: true }> & { revision: string | null }) | Exclude<RestoreNoteResult, { ok: true }>

/** N13: an image a note shows, read from inside the vault folder. */
export type NoteAssetResult = { ok: true; bytes: Buffer; mimeType: string } | { ok: false; reason: 'bad-path' | 'not-found' | 'unsupported-type' | 'busy' }

export interface VaultOptions {
  /** Rule 22: the device's name; this computer's own when absent. */
  device?: string
  /** Rule 2: open a folder that holds other files. */
  init?: boolean
  /** Rules 17 and 24: how long a held board file is waited for, to write it or to read it. */
  busyWaitMs?: number
  /** Awaited after each step of a save. The test harness stops the server here, as if it died. */
  onStep?: (step: SaveStep) => void | Promise<void>
  /** The server's clock, in milliseconds since the epoch: the bin's times and its 30 days (B31), and the times it writes. `Date.now` when absent. */
  now?: () => number
}

/** B31: how long the bin keeps a board. */
const BIN_DAYS_MS = 30 * 24 * 60 * 60 * 1000

const BOARD_EXT = '.board.jsonl'
const EMPTY_BOARD: BoardState = { title: DEFAULT_TITLE, frames: [], objects: [] }
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
const isRev = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)

/** A file in `boards/` that is a board: it ends in `.board.jsonl` and its name does not start with a dot (B8). */
export const isBoardFileName = (name: string): boolean => name.endsWith(BOARD_EXT) && !name.startsWith('.')

/**
 * Why `name` cannot be a board's file name as a request gives it, or null ("Settled while the tests of
 * 3a were written"): it holds a slash or a backslash, is `.` or `..`, does not end in `.board.jsonl`,
 * or starts with a dot (which is never a board). Refused with HTTP 400 before anything is read.
 */
export function boardNameRefusal(name: string): string | null {
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return 'A board is named by its file name alone.'
  if (!isBoardFileName(name)) return 'A board’s file name ends in .board.jsonl and does not start with a dot.'
  return null
}

/**
 * B24: the name this computer's history of a board is kept under, made from the board's own id so it
 * reads as the id: letters a to z, digits, `-` and `_` stay as they are; every other character is
 * written as `%` and the hex of its UTF-8 bytes in lower case (so two ids never meet on a disk that
 * ignores case). A very long id is cut, with a hash of the whole after it.
 */
export function historyKey(boardId: string): string {
  let key = ''
  for (const ch of boardId) {
    if (/^[a-z0-9_-]$/.test(ch)) key += ch
    else for (const b of Buffer.from(ch, 'utf8')) key += `%${b.toString(16).padStart(2, '0')}`
  }
  return key.length <= 120 ? key : `${key.slice(0, 96)}~${sha256(boardId).slice(0, 16)}`
}

/** "Fixed for the tests": a deleted board's time in the bin, the server's clock in UTC to the second (`2026-12-06T22-10-05Z`). */
function binTime(ms: number): string {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T${two(d.getUTCHours())}-${two(d.getUTCMinutes())}-${two(d.getUTCSeconds())}Z`
}

/** The time at the head of a name in the bin, in milliseconds, or null when it does not start with one and a space. */
function binTimeOf(name: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})Z /.exec(name)
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : null
}

/** A deleted board in the bin: its entry (the bin file's name), when it was deleted, and the board file's name it had. */
interface BinEntry {
  entry: string
  at: number
  file: string
}

/** The board file of an entry in the bin, read from its name, or null when the name is not one. */
function binEntryOf(entry: string): BinEntry | null {
  const at = binTimeOf(entry)
  const file = at === null ? '' : entry.slice(entry.indexOf(' ') + 1)
  return at !== null && isBoardFileName(file) ? { entry, at, file } : null
}

/** The other files of one deletion: this computer's history of the board, and its own copy (B27). */
const binHistoryOf = (entry: string) => `${entry.slice(0, -BOARD_EXT.length)}.history.jsonl`
const binCopyOf = (entry: string) => `${entry.slice(0, -BOARD_EXT.length)}.copy.jsonl`

/** Removes a temporary file this save made, when it can: a folder that refuses even that keeps it, for the next start to remove. */
const removeQuietly = (file: string) => {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* removed by `removeStrayTemps` at the next start */
  }
}

type Current = { kind: 'none' } | { kind: 'file'; rev: string; text: string; read: ReadBoardFile }
/** The board file could not be read: another program held it for the whole wait (rule 24). */
type Held = { kind: 'busy' }
/** The board file holds a board other than the one a list action named by its id. It was neither kept as read nor checked against a history. */
type OtherBoard = { kind: 'other' }
/** A refusal of a save's kinds that an image, an action or a save can meet alike (not `other-board`, which only a list action meets). */
type SaveRefusal = Exclude<ImageAnswer, { ok: true }>
/** What writing a board gives. That a tab holds it back, or that a proposal was decided, is only said by `save`, to a phone. */
type Written = Exclude<SaveAnswer, { error: 'being-edited' | 'decided' | 'superseded' }>
type FrameSave = { slot: Slot; revision: string; source: string; changes: WikiRename[] }
type LinkUpdate = (event: { type: 'links-renamed'; source: string; changes: WikiRename[]; updatedBoards: string[] }) => void
/** `shown`: a person's screen has drawn the board's pictures, so they are not decoded again. */
type DirectAgent = { author?: EntryAuthor; blocked?: () => boolean; shown?: true }
type ConsumeProposalPass = (boardId: string, rev: string) => boolean
export type ProposalArtifacts = (boardId: string, rev: string, writeStill: (asset: AssetMeta & { bytes: Buffer }) => Promise<ImageAnswer>) =>
  PassArtifacts | undefined | Promise<PassArtifacts | undefined>
type InboxPlacement = { id: string; literal: boolean; preview?: { base: string; artifacts: PassArtifacts } }
type DraftResult = (ProposalDraftAnswer | typeof noProposalPass | typeof waitingChanged) & { changedBoard?: { boardId: string; boardFile: string; base: string; rev: string } }
type RenameResult = Exclude<ActionAnswer, { ok: true }> | { ok: true; file: string; changed: false }
  | { ok: true; file: string; changed: true; boardId: string; base: string; rev: string; title: string }
type ToggleResult = Exclude<DirectEditsAnswer, { ok: true }> | { ok: true; directEdits: boolean; boardId: string; boardFile: string }

/** A tab can finish saving while the rejected write refreshes the file. Keep the reason
 * for stopping so the caller still proposes the change or explains the refused rename. */
function stopWhen(check: () => boolean): () => boolean {
  let stopped = false
  return () => stopped ||= check()
}

/** What an image or video upload says about itself. */
type AssetMeta = { id: string; name: string; type: string; source?: string; agentDescription?: string; proposalUpload?: boolean; draftAgent?: string; uploadDigest?: Buffer }
/** An upload's bytes: held in memory, or already streamed to a temporary file in `assets/` (`beginAssetStream`). */
type AssetInput = AssetMeta & ({ bytes: Uint8Array } | { tempFile: string; size: number })

/** The first bytes of `file`, at most `count`. */
function headOf(file: string, count: number): Buffer {
  const fd = fs.openSync(file, 'r')
  try {
    const head = Buffer.alloc(count)
    return head.subarray(0, fs.readSync(fd, head, 0, count, 0))
  } finally {
    fs.closeSync(fd)
  }
}

/** `name` with its extension, if any, replaced by `ext`. */
const withExtension = (name: string, ext: string): string => {
  const raw = String(name ?? '')
  const dot = raw.lastIndexOf('.')
  return `${dot >= 0 ? raw.slice(0, dot) : raw}.${ext}`
}

/** This computer's history of one board. `end` is the board it ends on, worked out when first needed. */
interface History {
  key: string
  id: string
  path: string
  copy: string
  last: string | null
  lastAuthor: EntryAuthor | null
  end: BoardState | null
}

/** One board file of the folder: its waiting line (rule 14b), the board as last read, and the history it follows. */
interface Slot {
  file: string
  queue: Promise<unknown>
  cur: Current
  hist: History | null
}

/** B24 and B25: for each history this computer keeps, the board id it is of and the board file it last followed. */
type HistoryIndex = Record<string, { id: string; file: string }>

interface StoredLine {
  v: 1
  at: number
  author: EntryAuthor
  base: string | null
  rev: string
  ops: CompactOp[]
}

const parseLine = (text: string): StoredLine | null => {
  try {
    const v = JSON.parse(text) as StoredLine
    return v && v.v === 1 && isRev(v.rev) && Array.isArray(v.ops) ? v : null
  } catch {
    return null
  }
}

/**
 * The last complete line of a history file. A line cut short by a stop while it was written is
 * removed, so the next line starts on a line of its own; the save it belonged to is then found as a
 * change made outside (rule 21).
 */
function lastLine(file: string): string | null {
  let fd: number
  try {
    fd = fs.openSync(file, 'r+')
  } catch {
    return null
  }
  try {
    let size = fs.fstatSync(fd).size
    for (let chunk = 1 << 16; size > 0; chunk *= 2) {
      const start = Math.max(0, size - chunk)
      const buf = Buffer.alloc(size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      let end = buf.length
      if (buf[end - 1] !== 0x0a) {
        const cut = buf.lastIndexOf(0x0a)
        if (cut < 0 && start > 0) continue
        fs.ftruncateSync(fd, start + cut + 1)
        size = start + cut + 1
        if (size === 0) return null
        end = cut + 1
      }
      const before = end >= 2 ? buf.lastIndexOf(0x0a, end - 2) : -1
      if (before < 0 && start > 0) continue
      return buf.subarray(before + 1, end - 1).toString('utf8')
    }
    return null
  } finally {
    fs.closeSync(fd)
  }
}

/** Every line of a history file with its operations in full, replayed from an empty board. Throws when a line does not follow from the one before. */
function replay(file: string, touched?: Set<string>): { lines: HistoryLine[]; end: BoardState } {
  const text = readOrNull(file)?.toString('utf8') ?? ''
  const lines: HistoryLine[] = []
  let board = EMPTY_BOARD
  for (const raw of text.split('\n')) {
    if (raw === '') continue
    const line = parseLine(raw)
    if (!line) throw new Error('a history line cannot be read')
    const ops = expandOps(line.ops, board)
    const before = board
    board = applyOps(board, ops)
    if (touched && line.author.kind !== 'agent') recordTouches(touched, before, board, ops)
    lines.push({ v: 1, at: line.at, author: line.author, base: line.base, rev: line.rev, ops })
  }
  return { lines, end: board }
}

const historyPathOf = (local: string, key: string) => path.join(local, 'history', `${key}.jsonl`)
const copyPathOf = (local: string, key: string) => path.join(local, 'boards', `${key}${BOARD_EXT}`)
const indexPathOf = (local: string) => path.join(local, 'histories.json')

/** This computer's record of histories (B24), as on disk; empty when there is none or it cannot be read. */
function readIndex(local: string): HistoryIndex {
  try {
    const v = JSON.parse(readOrNull(indexPathOf(local))?.toString('utf8') ?? 'null') as { format?: unknown; histories?: unknown } | null
    if (!v || v.format !== 1 || typeof v.histories !== 'object' || v.histories === null) return {}
    const out: HistoryIndex = {}
    for (const [key, entry] of Object.entries(v.histories as Record<string, unknown>)) {
      const e = entry as { id?: unknown; file?: unknown } | null
      if (typeof e?.id === 'string' && typeof e.file === 'string') out[key] = { id: e.id, file: e.file }
    }
    return out
  } catch {
    return {}
  }
}

/** The board id at the head of a board file's text, or null when its first line does not give one. */
function idInText(text: string): string | null {
  const cut = text.indexOf('\n')
  try {
    const head = JSON.parse(cut < 0 ? text : text.slice(0, cut)) as { yuriful?: unknown; id?: unknown } | null
    return head?.yuriful === 'board' && typeof head.id === 'string' && head.id !== '' ? head.id : null
  } catch {
    return null
  }
}

/**
 * B24 and B25: the history a board file with this id follows. In order: the history that last followed
 * this very file; a history of this id whose file is no longer in `boards/` (the board was renamed, here
 * or on another computer); otherwise a new one, under the id, or the id with a number after it when a
 * history of the id is already following another file that is still there (two files of one id).
 * `isListed` says whether a file name is in `boards/` now.
 */
function resolveKey(index: HistoryIndex, local: string, file: string, id: string, isListed: (file: string) => boolean): { key: string; follow: boolean } {
  const main = historyKey(id)
  const ofId = Object.keys(index)
    .filter((k) => index[k]!.id === id)
    .sort((a, b) => (a === main ? -1 : b === main ? 1 : byName(a, b)))
  const same = ofId.find((k) => index[k]!.file === file)
  if (same !== undefined) return { key: same, follow: false }
  const renamed = ofId.find((k) => !isListed(index[k]!.file))
  if (renamed !== undefined) return { key: renamed, follow: true }
  // A history of this id kept before the record was (or that the record lost): it is this board's.
  if (!(main in index) && fs.existsSync(historyPathOf(local, main))) return { key: main, follow: true }
  for (let n = 1; ; n++) {
    const key = n === 1 ? main : `${main}~${n}`
    if (!(key in index) && (n === 1 || !fs.existsSync(historyPathOf(local, key)))) return { key, follow: true }
  }
}

/**
 * This computer's history of the board file `boardFile`, read without a running server and without
 * writing anything. Empty when this computer keeps none for it.
 */
export function readHistory(folder: string, device: string, boardFile: string, touched?: Set<string>): HistoryLine[] {
  const local = path.join(folder, '.yuriful', 'local', deviceName(device))
  const index = readIndex(local)
  const boards = path.join(folder, 'boards')
  const listed = new Set(listNames(boards))
  let text: string | undefined
  try {
    text = listed.has(boardFile) ? readOrNull(path.join(boards, boardFile))?.toString('utf8') : undefined
  } catch (e) {
    if (!isHeld(e)) throw e
    text = undefined // held by another program: the history recorded for this file, by the index
  }
  const id = text === undefined ? null : idInText(text)
  let key: string | undefined
  if (id !== null) {
    const found = resolveKey(index, local, boardFile, id, (f) => listed.has(f))
    // A new history would start at this file's next request: until then it has none.
    key = found.follow && !(found.key in index) && !fs.existsSync(historyPathOf(local, found.key)) ? undefined : found.key
  } else key = Object.keys(index).find((k) => index[k]!.file === boardFile)
  return key === undefined ? [] : replay(historyPathOf(local, key), touched).lines
}

/** Rule 2, looked at without touching anything: why this folder cannot be opened as a vault, or null. */
export function vaultRefusal(folder: string, init = false): VaultError | null {
  const root = path.resolve(folder)
  if (!fs.existsSync(root)) return null // created when opened
  if (!fs.statSync(root).isDirectory()) return new VaultError('not-a-folder', `${root} is a file, not a folder.`)
  const names = fs.readdirSync(root).map((n) => n.toLowerCase())
  if (names.length > 0 && !names.includes('boards') && !names.includes('.yuriful') && !init) {
    return new VaultError('not-a-vault', `${path.basename(root)} already holds files and is not a Yuriful folder. Add --init if this is the folder you meant.`)
  }
  return null
}

export class Vault {
  readonly name: string
  private readonly boards: string
  private readonly assets: string
  /** Every board file a request has named, by file name. */
  private readonly slots = new Map<string, Slot>()
  /** The waiting line of saves to `new` (B4): two new boards never take one file name. */
  private newQueue: Promise<unknown> = Promise.resolve()
  /** The waiting line of restores (B30): one entry of the bin is never put back twice. */
  private binQueue: Promise<unknown> = Promise.resolve()
  /** This computer's histories, by key, while the server runs: one object per history, whichever file follows it. */
  private readonly histories = new Map<string, History>()
  private index: HistoryIndex
  /** The notes of the folder (Slice 5, N12, N13, T7 to T10). */
  private readonly notes: NoteStore
  /** N14: the watcher of `notes/`, started when the first listener comes (`onNoteEvent`) and closed with the vault. */
  private noteWatcher: NoteWatcher | null = null
  private readonly noteListeners = new Set<(event: NoteWatchEvent) => void>()
  private readonly boardListeners = new Set<(boardId: string) => void>()
  private closed = false
  /** The proposals of the folder's boards (Slice 7, A1, A28). */
  private readonly proposalStore: ProposalStore
  private readonly openQuestions: OpenQuestions
  private readonly directEdits: DirectEditsStore
  private readonly drafting = new Set<Proposal>()
  private readonly freshDrafts = new Map<string, { agent: string; at: number; file: string; description?: string }>()

  private constructor(
    readonly folder: string,
    readonly device: string,
    readonly token: string,
    private readonly local: string,
    private readonly running: Running,
    private readonly opts: VaultOptions,
  ) {
    this.name = path.basename(folder)
    this.boards = path.join(folder, 'boards')
    this.assets = path.join(folder, 'assets')
    this.index = readIndex(local)
    this.notes = new NoteStore({
      folder,
      device,
      busyWaitMs: opts.busyWaitMs,
      now: () => this.now(),
      // Yuriful's own note writes are not told back to the tabs as changes made outside (N14).
      onOwnWrite: (relPath, sha) => this.noteWatcher?.recordOwnWrite(relPath, sha),
    })
    this.proposalStore = new ProposalStore({ folder, local, device, waitMs: opts.busyWaitMs ?? 2000, now: () => this.now(), mark: (id) => this.historyMark(id), landed: (id, rev, after) => this.landed(id, rev, after) })
    this.openQuestions = new OpenQuestions(folder)
    this.directEdits = new DirectEditsStore(folder, device)
  }

  /** The server's clock (`VaultOptions.now`). */
  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  /** This computer's bin (B27). */
  private get bin(): string {
    return path.join(this.local, 'bin')
  }

  /**
   * Opens a folder as a vault (rules 2, 5, 6 and 22b) and settles what a stop left behind (the grid
   * "A save cut short"): its stray temporary files are removed, and each board this computer keeps a
   * history of that is still in `boards/` is read once, so a board its history does not end on is
   * recorded and its own copy refreshed. A board this computer has never opened is not read.
   */
  static async open(folder: string, opts: VaultOptions = {}): Promise<Vault> {
    const root = path.resolve(folder)
    const refused = vaultRefusal(root, opts.init)
    if (refused) throw refused
    const device = deviceName(opts.device)
    // Rule W7: a folder Yuriful cannot write to, or a full disk, refuses as a `CannotWriteError`.
    let dir: string, token: string, running: Running
    try {
      fs.mkdirSync(root, { recursive: true }) // rule 2: a folder that does not exist is created
      fs.mkdirSync(path.join(root, 'boards'), { recursive: true })
      fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
      // Leave legacy captures in place until the first stash access can migrate them.
      if (!fs.existsSync(path.join(root, 'stash')) && !fs.existsSync(path.join(root, 'inbox'))) fs.mkdirSync(path.join(root, 'stash'))
      ;({ dir, token } = openLocal(root, device))
      running = await markRunning(dir, path.basename(root))
    } catch (e) {
      throw asCannotWrite(e, root)
    }
    try {
      for (const d of [root, path.join(root, '.yuriful'), path.join(root, 'boards'), path.join(root, 'assets'), path.join(dir, 'boards')]) removeStrayTemps(d, device)
      writeGuide(root, device) // R38, R39
      const vault = new Vault(root, device, token, dir, running, opts)
      vault.emptyBin() // B31: when Yuriful starts
      const known = new Set(Object.values(vault.index).map((e) => e.file))
      for (const file of vault.boardFiles().filter((f) => known.has(f))) {
        const slot = vault.slot(file)
        await vault.serial(slot, async () => vault.refresh(slot)) // a held board file is settled at the first request that can read it
      }
      await vault.proposalStore.settle() // after the histories, which say whether a board arrived
      vault.settleReadingFiles()
      return vault
    } catch (e) {
      running.release()
      throw e
    }
  }

  /**
   * Point 4 and point 7 of 4c, when Yuriful starts: the left-over reading files are removed, then every
   * board in `boards/` has its reading file put right. A board this computer never opened is read for
   * this alone: no slot, no history and nothing else is kept of it (point 8). A board file another
   * program holds is not waited for; its reading file is put right at its first load.
   */
  private settleReadingFiles(asset?: string): void {
    if (!asset) removeLeftOvers(this.boards)
    let assets: string[]
    try {
      assets = listNames(this.assets)
    } catch {
      return
    }
    for (const file of this.boardFiles()) {
      const slot = this.slots.get(file)
      let read: ReadBoardFile | null = !asset && slot?.cur.kind === 'file' ? slot.cur.read : null
      if (!read) {
        try {
          const bytes = readOrNull(path.join(this.boards, file))
          read = bytes && readBoardFile(bytes.toString('utf8'))
        } catch {
          read = null // held by another program
        }
      }
      if (asset && (!read?.ok || !read.board.objects.some(o => o.type !== 'text' && o.assetId === asset))) continue
      if (read) this.putReadingRight(file, read, assets)
    }
  }

  /**
   * Point 2 of 4c: the reading file of the board file `file`, as read in `read`, put right. `assets`:
   * the names in `assets/`, listed now when not given. Never throws and never changes an answer (point 5).
   */
  private putReadingRight(file: string, read: ReadBoardFile, assets?: readonly string[]): void {
    try {
      putRight(this.boards, file, wantedFor(file, read, assets ?? listNames(this.assets), this.folder), this.device)
    } catch {
      /* point 5: put right the next time */
    }
  }

  /** A changed companion only affects the reading copies that name this picture. */
  refreshPicture(asset:string) {
    this.settleReadingFiles(asset)
  }

  /** Writes the port into the running mark (rule 5). */
  announce(port: number): void {
    this.running.announce(port)
  }

  /** Yuriful stops and tidies up: the running mark goes. */
  close(): void {
    this.stopWatchingNotes()
    this.running.release()
  }

  /** As if the process died: the mark stays on disk, and no longer counts. */
  abandon(): void {
    this.stopWatchingNotes()
    this.running.abandon()
  }

  private stopWatchingNotes(): void {
    this.closed = true
    this.noteListeners.clear()
    const watcher = this.noteWatcher
    this.noteWatcher = null
    watcher?.close()
  }

  /** Settles once the work already queued (a save under way, on any board) has finished. */
  async idle(): Promise<void> {
    await Promise.all([this.newQueue, this.binQueue, ...[...this.slots.values()].map((s) => s.queue)].map((q) => q.then(() => {})))
  }

  /** The board files in `boards/`, in name order. */
  private boardFiles(): string[] {
    return listNames(this.boards).filter(isBoardFileName).sort(byName)
  }

  /** Whether `file` is, exactly, one of the names in `boards/` (on a disk that ignores case, another case is another name). */
  private isListed(file: string): boolean {
    return listNames(this.boards).includes(file)
  }

  private slot(file: string): Slot {
    let slot = this.slots.get(file)
    if (!slot) this.slots.set(file, (slot = { file, queue: Promise.resolve(), cur: { kind: 'none' }, hist: null }))
    return slot
  }

  /** Runs `work` once every request to this board before it has finished (rule 14b). Other boards do not wait (B38). */
  private serial<T>(slot: Slot, work: () => Promise<T>): Promise<T> {
    const run = slot.queue.then(work, work)
    slot.queue = run.catch(() => {})
    return run
  }

  private serialNew<T>(work: () => Promise<T>): Promise<T> {
    const run = this.newQueue.then(work, work)
    this.newQueue = run.catch(() => {})
    return run
  }

  private serialBin<T>(work: () => Promise<T>): Promise<T> {
    const run = this.binQueue.then(work, work)
    this.binQueue = run.catch(() => {})
    return run
  }

  /**
   * T9: runs `work` once every request already waiting on any board of `boards/`, and every save of a
   * new board, has finished; each of those boards' requests that comes after waits for it. No save
   * lands between a note's rename and the cards that follow it.
   */
  private serialAllBoards<T>(work: () => Promise<T>): Promise<T> {
    const slots = [...new Set([...this.slots.values(), ...this.boardFiles().map((file) => this.slot(file))])]
    const before = Promise.all([this.newQueue, this.binQueue, ...slots.map((s) => s.queue)])
    const run = before.then(work, work)
    const settled = run.catch(() => {})
    this.newQueue = settled
    this.binQueue = settled
    for (const s of slots) s.queue = settled
    return run
  }

  /**
   * B20: the board of `slot` is now in the file `file`. Requests that name the new name join its
   * waiting line, behind any already waiting under that name; the old name is free.
   */
  private moveSlot(slot: Slot, file: string): void {
    if (this.slots.get(slot.file) === slot) this.slots.delete(slot.file)
    const before = this.slots.get(file)
    if (before && before !== slot) slot.queue = Promise.all([slot.queue, before.queue]).then(() => {})
    slot.file = file
    this.slots.set(file, slot)
  }

  private async step(step: SaveStep): Promise<void> {
    await this.opts.onStep?.(step)
  }

  // ----- reading a board ------------------------------------------------------------------------

  private get waitMs(): number {
    return this.opts.busyWaitMs ?? 2000
  }

  /**
   * The board file as it is now. Parsed, and checked against its history, only when its bytes changed.
   * `id`, from a list action (K3): when it is a string and the file holds a board that can be read with
   * another id, the answer is `other`, before the board is kept as read or checked against a history, so
   * that nothing is written. A file that cannot be read, or comes from a newer Yuriful, is not compared.
   */
  private async refresh(slot: Slot): Promise<Current | Held>
  private async refresh(slot: Slot, id: string | null): Promise<Current | Held | OtherBoard>
  private async refresh(slot: Slot, id: string | null = null): Promise<Current | Held | OtherBoard> {
    const target = path.join(this.boards, slot.file)
    const bytes = this.isListed(slot.file) ? await readWaiting(target, this.waitMs) : null
    if (bytes === 'busy') return { kind: 'busy' }
    if (!bytes) return (slot.cur = { kind: 'none' })
    const other = (read: ReadBoardFile) => typeof id === 'string' && read.ok && read.meta.id !== id
    const rev = sha256(bytes)
    if (slot.cur.kind === 'file' && slot.cur.rev === rev) return other(slot.cur.read) ? { kind: 'other' } : slot.cur
    const text = bytes.toString('utf8')
    const read = readBoardFile(text)
    if (other(read)) return { kind: 'other' }
    slot.cur = { kind: 'file', rev, text, read }
    if (read.ok) {
      const hist = this.historyOf(slot, read.meta.id)
      this.reconcile(hist, read.board, read.meta, rev, text)
    }
    return slot.cur
  }

  /** The history `slot` follows now that its file holds the board `id` (B24, B25), recorded when it is new or newly followed. */
  private historyOf(slot: Slot, id: string): History {
    if (slot.hist?.id === id && this.index[slot.hist.key]?.file === slot.file) return slot.hist
    const { key, follow } = resolveKey(this.index, this.local, slot.file, id, (f) => this.isListed(f))
    if (follow) this.follow(key, id, slot.file)
    let hist = this.histories.get(key)
    if (!hist) this.histories.set(key, (hist = this.openHistory(key, id)))
    return (slot.hist = hist)
  }

  /** Records that the history `key` follows the board file `file` now. Never refuses a save: a record that cannot be written is tried again at the next save. */
  private follow(key: string, id: string, file: string): void {
    this.writeIndex({ ...this.index, [key]: { id, file } })
  }

  /** B27: the history `key` no longer follows any board file (it went to the bin with its board). */
  private unfollow(key: string): void {
    const rest = { ...this.index }
    delete rest[key]
    this.writeIndex(rest)
  }

  private writeIndex(index: HistoryIndex): void {
    this.index = index
    try {
      fs.mkdirSync(this.local, { recursive: true })
      const temp = tempPath(this.local, this.device)
      writeFlushed(temp, `${JSON.stringify({ format: 1, histories: this.index }, null, 1)}\n`)
      fs.renameSync(temp, indexPathOf(this.local))
    } catch (e) {
      console.error('Yuriful could not write its record of histories:', e)
    }
  }

  private openHistory(key: string, id: string): History {
    const historyPath = historyPathOf(this.local, key)
    const raw = lastLine(historyPath)
    const line = raw === null ? null : parseLine(raw)
    if (raw !== null && !line) this.setAside(historyPath)
    return { key, id, path: historyPath, copy: copyPathOf(this.local, key), last: line?.rev ?? null, lastAuthor: line?.author ?? null, end: line ? null : EMPTY_BOARD }
  }

  /** A history that cannot be read is kept beside, under another name, and a new one starts from an empty board. */
  private setAside(historyPath: string): void {
    fs.renameSync(historyPath, `${historyPath}.unreadable-${Date.now()}`)
  }

  /** The board the history ends on: its own copy when that is the board of the last line, otherwise every line replayed. */
  private endOf(hist: History): BoardState {
    if (hist.end) return hist.end
    const copy = readOrNull(hist.copy)
    const read = copy && sha256(copy) === hist.last ? readBoardFile(copy.toString('utf8')) : null
    if (read?.ok) return (hist.end = read.board)
    try {
      return (hist.end = replay(hist.path).end)
    } catch {
      this.setAside(hist.path)
      Object.assign(hist, { last: null, lastAuthor: null })
      return (hist.end = EMPTY_BOARD)
    }
  }

  /**
   * Rules 21, 22d and 22f: a board file that is not the one the history ends on is recorded as one
   * line, by the device the file names when that is another, otherwise "not recorded". A file that
   * holds the same board (only its line endings changed) adds no line.
   */
  private reconcile(hist: History, board: BoardState, meta: BoardFileMeta, rev: string, text: string): void {
    if (rev === hist.last) {
      hist.end = board
      const copy = readOrNull(hist.copy)
      if (!copy || sha256(copy) !== rev) this.writeCopy(hist, text) // stopped after the history line, before the copy
      return
    }
    const ops = diffBoards(this.endOf(hist), board)
    if (ops.length === 0) return
    const author: EntryAuthor = meta.savedBy !== '' && meta.savedBy !== this.device ? { kind: 'person', device: meta.savedBy } : { kind: 'unrecorded' }
    if (this.append(hist, { at: this.now(), author, rev, ops }, board)) this.writeCopy(hist, text)
  }

  /** Appends a line that starts where the history ends. A history that cannot be written never refuses a save (rule 21). */
  private append(hist: History, line: { at: number; author: EntryAuthor; rev: string; ops: Op[] }, board: BoardState): boolean {
    const stored: StoredLine = { v: 1, at: line.at, author: line.author, base: hist.last, rev: line.rev, ops: compactOps(line.ops) }
    try {
      fs.mkdirSync(path.dirname(hist.path), { recursive: true })
      appendFlushed(hist.path, `${JSON.stringify(stored)}\n`)
    } catch (e) {
      console.error(`Yuriful could not write the history of the board ${hist.id}:`, e)
      Object.assign(hist, this.openHistory(hist.key, hist.id)) // a line cut short is removed before the next
      return false
    }
    Object.assign(hist, { last: line.rev, lastAuthor: line.author, end: board })
    return true
  }

  /** Its own copy of the board as it last wrote it (rule 21). Only ever a shortcut: its hash is checked before it is used. */
  private writeCopy(hist: History, text: string): void {
    try {
      const dir = path.dirname(hist.copy)
      fs.mkdirSync(dir, { recursive: true })
      const temp = tempPath(dir, this.device)
      writeFlushed(temp, text)
      fs.renameSync(temp, hist.copy)
    } catch {
      /* the next start replays the history instead */
    }
  }

  // ----- writing for a save or an image (rule W1) -------------------------------------------------

  /**
   * Makes `dir`, a folder directly in the vault folder, when it is missing. A refusal is the vault
   * folder's, where it would be made. A vault folder that is itself gone is not made again.
   */
  private makeFolder(dir: string): void {
    if (fs.existsSync(dir)) return
    writingIn(this.folder, () => {
      try {
        fs.mkdirSync(dir)
      } catch (e) {
        if (errorCode(e) !== 'EEXIST') throw e
      }
    })
  }

  /** A new temporary file in `dir` holding `data`, flushed. A write the folder refuses leaves no file behind. */
  private writeTemp(dir: string, data: string | Uint8Array): string {
    const temp = tempPath(dir, this.device)
    try {
      writingIn(dir, () => writeFlushed(temp, data))
    } catch (e) {
      removeQuietly(temp)
      throw e
    }
    return temp
  }

  /** Rule W1: the answer to a write the folder refused, naming the folder from the vault folder's own name. */
  private cannotWrite(e: CannotWriteError): CannotWriteAnswer {
    const within = path.relative(this.folder, e.dir)
    const place = within === '' ? this.name : [this.name, ...within.split(path.sep)].join('/')
    return { ok: false, error: 'cannot-write', reason: e.reason, place, code: e.code }
  }

  // ----- proposals (Slice 7, Step 7b: A3, A28, B1 to B8) --------------------------------------------

  /**
   * The board in the file `file` as a proposal is checked against it: read straight from the file,
   * outside the board's waiting line and without its history, so that nothing a proposal does reaches
   * the board, its revision, its history or its pictures (A3). Proposals belong to the board's id (B8).
   */
  async proposalBoard(file: string): Promise<{ id: string; rev: string; doc: BoardDoc; agentCreated: boolean } | ProposalRefusal> {
    const notFound: ProposalRefusal = { ok: false, error: 'not-found', detail: `No board is stored as ${file}.` }
    if (!this.isListed(file)) return notFound
    let bytes: Buffer | null | 'busy'
    try {
      bytes = await readWaiting(path.join(this.boards, file), this.waitMs)
    } catch {
      return { ok: false, error: 'unreadable', detail: `${file} cannot be read as a board.` }
    }
    if (bytes === null) return notFound
    if (bytes === 'busy') return { ok: false, error: 'busy', detail: `${file} is held by another program. Try again in a moment.` }
    const text = bytes.toString('utf8')
    const read = readBoardFile(text)
    if (!read.ok) return read.reason === 'newer' ? { ok: false, error: 'newer', detail: `${file} was written by a newer Yuriful than this one.` } : { ok: false, error: 'unreadable', detail: `${file} cannot be read as a board.` }
    return { id: read.meta.id, rev: sha256(text), doc: docOf(read.board), agentCreated: !!read.meta.origin }
  }

  /**
   * B5: the proposals of the board in `file`, oldest first; `pending` keeps those with an item still to decide.
   * T39: `images` names the file in `assets/` of every image an `add-image` row of those proposals adds, or null
   * when it is gone, as a board's load answer does. Writes nothing.
   */
  async proposals(file: string, state: 'pending' | 'all'): Promise<ProposalListAnswer> {
    const board = await this.proposalBoard(file)
    if ('ok' in board) return board
    await this.proposalStore.settle(board.id)
    const proposals = this.proposalStore.list(board.id, state)
    const ids = new Set<string>()
    const videos = new Set<string>()
    for (const p of proposals) for (const item of p.items) {
      if (item.kind === 'add-image') ids.add(item.asset)
      if (item.kind === 'add-video') {
        videos.add(item.asset)
        ids.add(item.posterAsset)
        for (const keyframe of item.keyframeAssets ?? []) ids.add(keyframe)
      }
    }
    const names = ids.size || videos.size ? listNames(this.assets) : []
    const images = [...findImageFiles(ids, names)]
    return { ok: true, proposals, images, ...(videos.size && { videos: [...findImageFiles(videos, names)] }) }
  }

  async proposalPreview(file: string, id: string, view: 'overview' | 'close', boardId?: string): Promise<Buffer | null> {
    const board = await this.proposalBoard(file)
    if (!('ok' in board) && (!boardId || board.id === boardId)) return this.proposalStore.preview(board.id, id, view)
    // Follow a board renamed from All boards (even if another board reused the old filename).
    if (boardId && this.fileHolding(boardId) !== null) return this.proposalStore.preview(boardId, id, view)
    return null
  }

  /** Only this path can stamp the first operation as an agent. A tab's SaveRequest cannot do so. */
  createAgentBoard(doc: BoardDoc, agent: string, request: string, run: string, consumePass?: () => boolean): Promise<SaveAnswer | typeof noBoardPass> {
    return this.serialNew(async () => {
      const at = this.now()
      const meta = { id: this.freeId(), savedBy: this.device, origin: { agent, request, run, at } }
      doc = withoutEstimates(doc)
      const text = writeBoardFile(doc, meta)
      const back = text && readBoardFile(text)
      if (!text || !back || !back.ok || diffBoards(doc, back.board).length) {
        return { ok: false, error: 'unstorable', detail: 'Check the outline. Saving would change its contents.' } as const
      }
      if (consumePass && !consumePass()) return noBoardPass
      return this.saveNow(null, { base: null, text, rev: sha256(text), at }, undefined, undefined, { author: { kind: 'agent', name: agent, run } })
    })
  }

  isDirectEditsEnabled(boardId: string): boolean {
    return this.directEdits.has(boardId)
  }

  setDirectEdits(file: string, id: string | null, enabled: boolean): Promise<ToggleResult> {
    const slot = this.slot(file)
    return this.serial(slot, async (): Promise<ToggleResult> => {
      const found = await this.actionTarget(slot, false, id)
      if ('refused' in found) return found.refused
      const { read } = found.cur
      if (!read.ok) return Vault.GONE
      if (!read.meta.origin) return { ok: false, error: 'bad-request', detail: 'Only agent-created boards can allow direct edits.' }
      try {
        this.directEdits.set(read.meta.id, enabled)
      } catch (e) {
        if (e instanceof CannotWriteError) return this.cannotWrite(e)
        throw e
      }
      return { ok: true, directEdits: enabled, boardId: read.meta.id, boardFile: slot.file }
    })
  }

  followUp(file: string, id: string, draft: ProposalDraftRequest, agent: string, isOpen: () => boolean, isBusy: (id: string) => boolean = isOpen, consumePass?: ConsumeProposalPass, artifactsFor?: ProposalArtifacts): Promise<DraftResult> {
    return this.tryDirect(file, id, draft, agent, isBusy, isOpen, consumePass, artifactsFor)
  }

  /** Check permission and write in the same per-board queue as a tab save. Only follow-ups
   * supply isOpen, allowing the original closed-board ownership rules when the toggle is off. */
  private tryDirect(file: string, id: string, draft: ProposalDraftRequest, agent: string, isBusy: (id: string) => boolean, isOpen?: () => boolean, consumePass?: ConsumeProposalPass, artifactsFor?: ProposalArtifacts): Promise<DraftResult> {
    const slot = this.slot(file)
    return this.serial(slot, async (): Promise<DraftResult> => {
      const pending = () => this.pendingProposal(slot.file, draft, agent, undefined, consumePass, artifactsFor)
      const cur = await this.refresh(slot, id)
      if (cur.kind === 'other' || cur.kind === 'none') return { ok: false, error: 'not-found', detail: 'The board changed. Read it again.' }
      // One that replaces others, or is one alternative of several, is the owner's to choose.
      if (draft.supersedes || draft.request !== undefined) return pending()
      if (cur.kind === 'busy' || !cur.read.ok || !cur.read.meta.origin) return pending()
      const { meta, board } = cur.read
      const allowAllCards = this.isDirectEditsEnabled(meta.id)
      const blocked = allowAllCards
        ? stopWhen(() => isBusy(meta.id) || !this.isDirectEditsEnabled(meta.id))
        : isOpen
      if (!blocked || blocked()) return pending()
      const doc = docOf(board)
      const artifacts = await artifactsFor?.(meta.id, cur.rev, this.writeProposalStill)
      if (consumePass && !artifacts && draft.changes.some(c => c?.kind === 'add-video')) return noProposalPass
      const checked = draftProposal(this.folder, { id, doc, rev: cur.rev }, draft, agent, this.now(), undefined, artifacts)
      if (!checked.ok) return { ok: false, error: 'invalid-draft', refusals: checked.refusals }
      let direct
      try {
        const touched = new Set<string>()
        const history = allowAllCards ? [] : readHistory(this.folder, this.device, file, touched)
        direct = directChanges(this.folder, doc, cur.read.meta.origin, history, checked.proposal, touched, { allowAllCards, layout: artifacts?.layout })
      } catch {
        // A missing or damaged history grants no direct editing rights.
        return pending()
      }
      if (!direct || blocked()) return pending()
      const text = writeBoardFile(direct.board, { ...meta, savedBy: this.device })
      if (!text) return pending()
      if (artifacts?.reservation !== undefined && placesSomething(draft.changes) && artifacts.reservation !== reservationOf(activeOf(readProposals(this.folder, meta.id)))) return waitingChanged
      if (consumePass && !consumePass(meta.id, cur.rev)) return noProposalPass
      const { proposal } = direct
      const saved = await this.saveNow(slot, { base: cur.rev, rev: sha256(text), text, at: proposal.at }, cur, undefined, { author: { ...proposal.author, run: proposal.run }, blocked })
      if (!saved.ok && saved.error === 'conflict' && blocked()) {
        // A tab became busy during the save. The same submission may still wait on that revision.
        return this.pendingProposal(slot.file, draft, agent, undefined, consumePass && ((id, rev) => id === meta.id && rev === cur.rev), () => artifacts)
      }
      if (!saved.ok) return { ok: false, error: 'bad-request', detail: saved.error === 'bad-request' ? saved.detail : 'The board could not be updated. Check it before trying again.' }
      const changedBoard = { boardId: meta.id, boardFile: saved.file, base: cur.rev, rev: saved.rev }
      try {
        const stored = await this.proposalStore.create(proposal, artifacts)
        if (stored.ok) return { ok: true, proposal, changedBoard }
      } catch {
        // The board is already saved. Never suggest repeating additions that succeeded.
      }
      return { ok: false, error: 'bad-request', detail: 'The direct edits were saved, but the proposal record was not. Read the board before sending any remaining changes.', changedBoard }
    })
  }

  /** B1 to B3: an agent's draft for the board in `file`, checked against the board as saved and stored whole, or every sentence that refuses it. */
  async propose(file: string, draft: ProposalDraftRequest, agent: string, inbox?: InboxPlacement, isBusy: (id: string) => boolean = () => false, consumePass?: ConsumeProposalPass, artifactsFor?: ProposalArtifacts): Promise<DraftResult> {
    const board = await this.proposalBoard(file)
    if ('ok' in board) return board
    if (!inbox && board.agentCreated && this.isDirectEditsEnabled(board.id)) return this.tryDirect(file, board.id, draft, agent, isBusy, undefined, consumePass, artifactsFor)
    const slot = this.slot(file)
    return this.serial(slot, () => this.pendingProposal(slot.file, draft, agent, inbox, consumePass, artifactsFor))
  }

  /** Runs in the board's queue, and checks and stores the proposal in the queue of the board's proposals. */
  private async pendingProposal(file: string, draft: ProposalDraftRequest, agent: string, inbox?: InboxPlacement, consumePass?: ConsumeProposalPass, artifactsFor?: ProposalArtifacts): Promise<DraftResult> {
    const board = await this.proposalBoard(file)
    if ('ok' in board) return board
    if (inbox?.preview && inbox.preview.base !== board.rev) return { ok: false, error: 'bad-request', detail: 'The board changed during the preview. Propose this capture again.' }
    const artifacts = inbox?.preview?.artifacts ?? await artifactsFor?.(board.id, board.rev, this.writeProposalStill)
    let making: Proposal | undefined
    try {
      const stored = await this.proposalStore.publish<Exclude<DraftResult, { ok: true }>>(board.id, (all, open) => {
        const links = linkDraft(this.folder, board.id, draft, all, open)
        if (!links.ok) return { refused: links.refused }
        if (consumePass && !artifacts && draft.changes.some(c => c?.kind === 'add-video')) return { refused: noProposalPass }
        const { linked } = links
        if (artifacts?.reservation !== undefined && placesSomething(draft.changes) && artifacts.reservation !== reservationOf(linked.others)) return { refused: waitingChanged }
        const drafted = draftProposal(this.folder, board, draft, agent, this.now(), inbox, artifacts, linked)
        if (!drafted.ok) return { refused: { ok: false, error: 'invalid-draft', refusals: drafted.refusals } }
        if (consumePass && !consumePass(board.id, board.rev)) return { refused: noProposalPass }
        this.drafting.add(making = drafted.proposal)
        return { proposal: making, artifacts }
      })
      return stored.ok ? { ok: true, proposal: stored.value } : stored
    } catch (e) {
      if (e instanceof CannotWriteError) return this.cannotWrite(e)
      throw e
    } finally {
      if (making) this.drafting.delete(making)
    }
  }

  /**
   * The uploads only the proposals `proposal` replaced still named. Called once it is stored and out of every queue:
   * this takes all the boards' queues. Whatever anything else still uses stays, and its receipt with it.
   */
  async settleReplaced(proposal: Proposal): Promise<void> {
    if (!proposal.supersedes) return
    const rows = readProposals(this.folder, proposal.board)
      .filter((p) => proposal.supersedes!.includes(p.id) && !p.inbox)
      .flatMap((p) => p.items.flatMap(proposalAssets).map((id) => ({ id, state: 'rejected' })))
    if (!rows.length) return
    try {
      await this.serialAllBoards(async () => {
        settleReceipts(this.folder, this.local, rows, this.drafting, file => replay(file).lines)
      })
    } catch {
      // Never risk removing a picture when we cannot verify every reference.
    }
  }

  // Already inside a board queue. Re-entering the new-board queue here could deadlock a concurrent serialAllBoards.
  private writeProposalStill = (asset: AssetMeta & { bytes: Buffer }) => this.writeImage(asset, { ids: [asset.id] })

  /** Reuse the receipt and reference checks for rejected pictures. A client-supplied asset id
   * alone never authorizes deletion. A created board no longer needs its upload receipts. */
  async settleDraftUploads(agent: string, ids: Iterable<string>, state: 'accepted' | 'rejected' | 'pending') {
    const rows: { id: string; state: string }[] = []
    for (const id of ids) {
      const upload = this.freshDrafts.get(id)
      if (upload?.agent !== agent) continue
      this.freshDrafts.delete(id)
      if (state === 'pending') continue // The proposal now owns its receipt until the owner decides.
      if (state === 'accepted' && upload.description) {
        await ensureCompanion(this.folder, upload.file, undefined, upload.description).catch(() => null)
      }
      rows.push({ id, state })
    }
    if (!rows.length) return
    try {
      await this.serialAllBoards(async () => {
        settleReceipts(this.folder, this.local, rows, this.drafting, file => replay(file).lines)
      })
    } catch {
      // Never risk removing a picture when we cannot verify every reference.
    }
  }

  /** B6: the outcomes `entries` recorded on the proposal `id` of the board in `file`, all or nothing. */
  async decideProposal(file: string, id: string, entries: readonly unknown[]): Promise<ProposalOutcomesAnswer> {
    const board = await this.proposalBoard(file)
    if ('ok' in board) return board
    try {
      const decided = await this.proposalStore.decide(board.id, id, entries)
      if (!decided.ok) return decided
      await this.settleDecided(decided.value, entries)
      return { ok: true, proposal: decided.value }
    } catch (e) {
      if (e instanceof CannotWriteError) return this.cannotWrite(e)
      throw e
    }
  }

  /** The uploads of the rows just decided. The store validated every entry. Only this decision can trigger removal, never a later unrelated edit. */
  private async settleDecided(proposal: Proposal, entries: readonly unknown[]): Promise<void> {
    const rows = (entries as readonly ProposalOutcomeEntry[]).map(({ n }) => proposal.items[n - 1]!)
    if (proposal.inbox || !rows.some(row => row.kind === 'add-image' || row.kind === 'add-video')) return
    try {
      await this.serialAllBoards(async () => {
        settleUploads(this.folder, this.local, rows, this.drafting, file => replay(file).lines)
      })
    } catch {
      // The outcome is already saved. A busy or unreadable vault must never make a decision fail.
    }
  }

  private historyKeys(id: string): string[] {
    return Object.keys(this.index).filter((key) => this.index[key]!.id === id)
  }

  /** Where each history of the board `id` on this computer ends now. */
  private historyMark(id: string): HistoryMark {
    return Object.fromEntries(this.historyKeys(id).map((key) => [key, fs.statSync(historyPathOf(this.local, key), { throwIfNoEntry: false })?.size ?? 0]))
  }

  /**
   * Whether the board `id` was stored at `rev`: a board file holds it now, or its history here says so in an
   * entry later than `after` (in any, without one). Null when a held file can't say.
   */
  private landed(id: string, rev: string, after: HistoryMark = {}): boolean | null {
    let unread = false
    const look = (file: string, says: (bytes: Buffer) => boolean): boolean => {
      try {
        const bytes = readOrNull(file)
        return bytes !== null && says(bytes)
      } catch {
        unread = true
        return false
      }
    }
    /** A history shorter than it was is a new one: the old one could not be read and was put aside. */
    const later = (bytes: Buffer, from: number) => bytes.subarray(from <= bytes.length ? from : 0).toString('utf8').split('\n')
    if (this.historyKeys(id).some((key) => look(historyPathOf(this.local, key), (bytes) => later(bytes, after[key] ?? 0).some((line) => parseLine(line)?.rev === rev)))) return true
    if (this.boardFiles().some((file) => look(path.join(this.boards, file), (bytes) => idInText(bytes.toString('utf8')) === id && sha256(bytes) === rev))) return true
    return unread ? null : false
  }

  // ----- answers ----------------------------------------------------------------------------------

  /** What this vault is. It names no board: the list does (B40). */
  info(): Promise<VaultInfo> {
    return Promise.resolve({ format: VAULT_API_FORMAT, folder: this.name, device: this.device })
  }

  /**
   * B8 to B10: every board file, most recently written first, two of one time in name order. Reads
   * each file once, waiting for none (a held one is `busy`), and writes nothing, so a board this
   * computer has never opened gains no history by being listed. B29 and B31: then the bin, most
   * recently deleted first, once what has lain there 30 days is removed.
   */
  list(): Promise<BoardList> {
    this.emptyBin()
    const rows: BoardRow[] = []
    for (const file of this.boardFiles()) {
      const full = path.join(this.boards, file)
      let changed: number
      try {
        const stat = fs.statSync(full)
        if (!stat.isFile()) continue
        changed = Math.round(stat.mtimeMs)
      } catch {
        continue // gone since the folder was read
      }
      let bytes: Buffer | null
      try {
        bytes = readOrNull(full)
      } catch (e) {
        if (!isHeld(e)) throw e
        rows.push({ file, id: null, title: null, changed, state: 'busy', pending: 0 })
        continue
      }
      if (!bytes) continue
      const read = readBoardFile(bytes.toString('utf8'))
      const questions = read.ok ? this.openQuestions.count(read.meta.id) : 0
      // P11: how many of the board's proposals still wait on a decision.
      rows.push(read.ok ? {
        file, id: read.meta.id, ...(read.meta.origin && { origin: read.meta.origin }),
        ...(read.meta.origin && this.isDirectEditsEnabled(read.meta.id) && { directEdits: true }),
        title: read.board.title, changed, state: 'ok', pending: this.proposalStore.pendingCount(read.meta.id),
        ...(questions > 0 && { questions }),
      } : { file, id: null, title: null, changed, state: read.reason, pending: 0 })
    }
    rows.sort((a, b) => b.changed - a.changed || byName(a.file, b.file))
    const deleted: DeletedRow[] = this.binEntries().map(({ entry, at, file }) => {
      let read: ReadBoardFile | null = null
      try {
        const bytes = readOrNull(path.join(this.bin, entry))
        read = bytes && readBoardFile(bytes.toString('utf8'))
      } catch {
        /* held: listed by its file's name */
      }
      // A board that cannot be read is shown by its file's name ("Settled while the tests of 3b were written").
      return { bin: entry, title: read?.ok ? read.board.title : file.slice(0, -BOARD_EXT.length), deleted: at }
    })
    deleted.sort((a, b) => b.deleted - a.deleted || byName(a.bin, b.bin))
    return Promise.resolve({ boards: rows, deleted })
  }

  // ----- the bin (B27 to B34) -----------------------------------------------------------------------

  /** The deleted boards in this computer's bin. */
  private binEntries(): BinEntry[] {
    return listNames(this.bin)
      .map(binEntryOf)
      .filter((e): e is BinEntry => e !== null)
  }

  /** B32, by a request's file name: the bin holds a board deleted under that name. */
  private binHoldsFile(file: string): boolean {
    return this.binEntries().some((e) => e.file === file)
  }

  /** B32, by a request's board id: the bin holds a board of that id. */
  private binHoldsId(id: string): boolean {
    return this.binEntries().some(({ entry }) => {
      try {
        const bytes = readOrNull(path.join(this.bin, entry))
        return bytes !== null && idInText(bytes.toString('utf8')) === id
      } catch {
        return false // held by another program: not looked at
      }
    })
  }

  /** What a request for a board file that is not in `boards/` answers: deleted when the bin holds it by that name (B32), otherwise changed outside (rule 35). */
  private missing(file: string): SaveRefusal {
    return this.binHoldsFile(file) ? Vault.DELETED : Vault.GONE
  }

  /**
   * B31: every file of the bin whose time lies 30 times 24 hours or more before the clock is removed.
   * All the files of one deletion share its time, so they go together. Nothing else removes anything.
   */
  private emptyBin(): void {
    const before = this.now() - BIN_DAYS_MS
    for (const name of listNames(this.bin)) {
      const at = binTimeOf(name)
      if (at === null || at > before) continue
      try {
        fs.rmSync(path.join(this.bin, name), { force: true })
      } catch (e) {
        console.error(`Yuriful could not remove ${name} from its bin:`, e)
      }
    }
  }

  /** B30 and B36: the time of last writing of a file Yuriful has just placed is the server's clock. */
  private touch(full: string): void {
    const at = this.now() / 1000
    try {
      fs.utimesSync(full, at, at)
    } catch {
      /* the time it was written stands */
    }
  }

  /** Rules 24 and 25 for the board file `file`: the board and where its images are. Writes nothing but the history line of rule 21. */
  load(file: string): Promise<LoadAnswer> {
    const slot = this.slot(file)
    return this.serial(slot, async () => {
      const cur = await this.refresh(slot)
      if (cur.kind === 'none') return { state: 'gone', device: this.device }
      if (cur.kind === 'busy') return { state: 'busy', device: this.device, file }
      this.putReadingRight(slot.file, cur.read) // point 4 of 4c: changed outside or not
      if (!cur.read.ok) return { state: cur.read.reason, device: this.device, detail: cur.read.detail }
      const found = findImageFiles(referencedAssetIds(cur.read.board.objects), listNames(this.assets))
      const { meta, board } = cur.read
      const outdated = outdatedPictures(this.folder, meta.id, board.frames.map((f) => f.id))
      return { state: 'ok', device: this.device, file, rev: cur.rev, text: cur.text, images: [...found],
        ...(meta.origin && this.isDirectEditsEnabled(meta.id) && { directEdits: true }),
        ...(outdated.length > 0 && { outdatedPictures: outdated }) }
    })
  }

  /** The bytes of an image file, when `file` is one of the files in `assets/`. */
  readImage(file: string): Buffer | null {
    if (!listNames(this.assets).includes(file) || file.startsWith('.')) return null
    return readOrNull(path.join(this.assets, file))
  }

  /** Where a file of `assets/` is, its size and the type it is served as; null when `file` is not one of them. Reads no bytes. */
  statAsset(file: string): { path: string; size: number; type: string } | null {
    if (file.startsWith('.') || !listNames(this.assets).includes(file)) return null
    const full = path.join(this.assets, file)
    try {
      const stat = fs.statSync(full)
      return stat.isFile() ? { path: full, size: stat.size, type: assetContentType(file) } : null
    } catch {
      return null
    }
  }

  /**
   * A new temporary file in `assets/`, open for an upload to be streamed into (Video V1-B), so that it is
   * placed in one step on the same disk and a stop part way leaves only a temporary file the next start
   * removes. A folder that refuses it is answered as that (rule W1). The caller flushes and closes it,
   * then hands it to `putImageFromTemp`, or removes it.
   */
  async beginAssetStream(): Promise<{ temp: string; handle: fs.promises.FileHandle } | CannotWriteAnswer> {
    let temp = ''
    try {
      this.makeFolder(this.assets)
      temp = tempPath(this.assets, this.device)
      return { temp, handle: await fs.promises.open(temp, 'wx') }
    } catch (e) {
      if (temp) removeQuietly(temp)
      const refused = asCannotWrite(e, this.assets)
      if (refused instanceof CannotWriteError) return this.cannotWrite(refused)
      throw e
    }
  }

  /** The answer to a failure while streaming an upload into `assets/`, or null when it is not the folder's refusal. */
  assetWriteRefusal(e: unknown): CannotWriteAnswer | null {
    const refused = asCannotWrite(e, this.assets)
    return refused instanceof CannotWriteError ? this.cannotWrite(refused) : null
  }

  /** This computer's history of the board file `file`, once the requests to it already queued have finished. Writes nothing. */
  history(file: string): Promise<HistoryLine[]> {
    return this.serial(this.slot(file), async () => readHistory(this.folder, this.device, file))
  }

  // ----- rename, duplicate, delete and restore (B19 to B36) --------------------------------------

  /**
   * The board of `slot` as an action finds it, in its turn of the board's line (B38): the board, or the
   * refusal a save to it would meet. `unreadable`: whether a board that cannot be read is taken (delete
   * takes it, B10); otherwise it is refused as a save to it is (409, changed outside). `id`: the id the
   * list's row had (null when it had none). When the file holds a board that can be read with another
   * id, the action is refused as `other-board` (K3). The id is read here, in the same turn of the
   * board's line as the action that follows, so nothing the server does to that file comes between (K5).
   */
  private async actionTarget(slot: Slot, unreadable: boolean, id: string | null): Promise<{ cur: Current & { kind: 'file' } } | { refused: ActionAnswer & { ok: false } }> {
    const cur = await this.refresh(slot, id)
    if (cur.kind === 'busy') return { refused: { ok: false, error: 'busy', file: slot.file } }
    if (cur.kind === 'other') return { refused: Vault.OTHER_BOARD }
    if (cur.kind === 'none') return { refused: this.missing(slot.file) }
    if (!cur.read.ok && cur.read.reason === 'newer') return { refused: { ok: false, error: 'newer', detail: cur.read.detail } }
    if (!cur.read.ok && !unreadable) return { refused: Vault.GONE }
    return { cur }
  }

  /**
   * B23: the title of the board in `file` changed as it is saved in the folder, settled by the rule
   * the name field uses (`normalizeTitle`): a save of this computer with its line in the history and
   * a new revision, after which the file follows the title (B20). A title the board already has
   * writes nothing. Answers the file's name afterwards. `id`: as for `actionTarget`.
   */
  rename(file: string, title: string, id: string | null, opts?: { author?: EntryAuthor; isBusy?: () => boolean }): Promise<RenameResult> {
    const slot = this.slot(file)
    return this.serial(slot, async (): Promise<RenameResult> => {
      const found = await this.actionTarget(slot, false, id)
      if ('refused' in found) return found.refused
      const { read, rev } = found.cur
      if (!read.ok) return Vault.GONE
      const next = normalizeTitle(title)
      if (next === read.board.title) return { ok: true, file: slot.file, changed: false }
      const busy = { ok: false, error: 'bad-request', detail: 'This board has unsaved edits open in Yuriful. Wait a moment for it to save, then try renaming again.' } as const
      const blocked = opts?.isBusy && stopWhen(opts.isBusy)
      if (blocked?.()) return busy
      const text = writeBoardFile({ ...read.board, title: next }, { ...read.meta, savedBy: this.device })
      if (text === null) return { ok: false, error: 'unstorable', detail: 'This title cannot be stored.' }
      const agent = opts && { author: opts.author, blocked }
      const answer = await this.saveNow(slot, { base: rev, rev: sha256(text), text }, found.cur, undefined, agent)
      if (answer.ok) return { ok: true, file: answer.file, boardId: read.meta.id, base: rev, rev: answer.rev, title: next, changed: true }
      if (answer.error === 'conflict' && blocked?.()) return busy
      // A board naming an image that is not in assets/ cannot be saved, so neither can its new title.
      return answer.error === 'missing' || answer.error === 'need-board' ? { ok: false, error: 'unstorable', detail: 'An image on this board is not in assets.' } : answer
    })
  }

  /**
   * B35 and B36: a new board made from the board in `file` as it is saved: the same lines after the
   * first, a new board id that no file and no entry of the bin holds, and the title "<title> copy"
   * ("copy 2" and so on while a board in `boards/` has it, whatever the case). Its file is named from
   * that title; nothing is written to `assets/`; its history is one line by Yuriful. Answers the copy's file.
   * `id`: as for `actionTarget`.
   */
  duplicate(file: string, id: string | null): Promise<ActionAnswer> {
    const slot = this.slot(file)
    return this.serial(slot, async (): Promise<ActionAnswer> => {
      const found = await this.actionTarget(slot, false, id)
      if ('refused' in found) return found.refused
      const { read: from, text: fromText } = found.cur
      if (!from.ok) return Vault.GONE
      const titles = new Set(this.boardTitles().map(foldCase))
      let title = `${from.board.title} copy`
      for (let n = 2; titles.has(foldCase(title)); n++) title = `${from.board.title} copy ${n}`
      const board: BoardState = { ...from.board, title }
      const meta = { id: this.freeId(), savedBy: this.device }
      const whole = writeBoardFile(board, meta)
      if (whole === null) return { ok: false, error: 'unstorable', detail: 'This board cannot be copied.' }
      // The first line is the copy's own; every line after it is the board's as it is in the file.
      const cut = fromText.indexOf('\n')
      const spliced = `${whole.slice(0, whole.indexOf('\n'))}${cut < 0 ? '\n' : fromText.slice(cut)}`
      const back = readBoardFile(spliced)
      const text = back.ok && back.meta.id === meta.id && diffBoards(back.board, board).length === 0 ? spliced : whole
      const read = readBoardFile(text)
      if (!read.ok) return { ok: false, error: 'unstorable', detail: 'This board cannot be copied.' }

      let temp: string
      try {
        this.makeFolder(this.boards)
        temp = this.writeTemp(this.boards, text)
      } catch (e) {
        if (e instanceof CannotWriteError) return this.cannotWrite(e)
        throw e
      }
      const placed = this.placeNamed(temp, title)
      if (typeof placed !== 'string') return placed
      this.touch(path.join(this.boards, placed))
      flushDir(this.boards)
      const target = this.slot(placed)
      const rev = sha256(text)
      target.cur = { kind: 'file', rev, text, read }
      const hist = this.historyOf(target, meta.id)
      if (this.append(hist, { at: this.now(), author: { kind: 'yuriful', why: 'duplicate' }, rev, ops: diffBoards(this.endOf(hist), read.board) }, read.board)) this.writeCopy(hist, text)
      this.putReadingRight(placed, read) // point 6 of 4c: the copy's; the original's is untouched
      return { ok: true, file: placed }
    })
  }

  /** The titles of the boards in `boards/` that can be read (B35). Reads, and keeps nothing. */
  private boardTitles(): string[] {
    const titles: string[] = []
    for (const file of this.boardFiles()) {
      try {
        const bytes = readOrNull(path.join(this.boards, file))
        const read = bytes && readBoardFile(bytes.toString('utf8'))
        if (read?.ok) titles.push(read.board.title)
      } catch {
        /* held by another program: not looked at */
      }
    }
    return titles
  }

  /** A board id that no file in `boards/` and no entry of the bin holds (B35). */
  private freeId(): string {
    const held = new Set<string>()
    const look = (full: string) => {
      try {
        const bytes = readOrNull(full)
        const id = bytes && idInText(bytes.toString('utf8'))
        if (id) held.add(id)
      } catch {
        /* held by another program */
      }
    }
    for (const file of this.boardFiles()) look(path.join(this.boards, file))
    for (const { entry } of this.binEntries()) look(path.join(this.bin, entry))
    for (;;) {
      const id = newId()
      if (!held.has(id)) return id
    }
  }

  /**
   * B27, B28 and B34: the board in `file` moved into this computer's bin as `<time> <file>`, with this
   * computer's history of it and its own copy beside it, and taken out of the record of histories.
   * Writes no line in the history and touches no image. A board from a newer Yuriful is refused; one
   * that cannot be read is taken (B10). Answers the entry's name in the bin. `id`: as for `actionTarget`.
   */
  delete(file: string, id: string | null): Promise<ActionAnswer> {
    const slot = this.slot(file)
    return this.serial(slot, async (): Promise<ActionAnswer> => {
      const found = await this.actionTarget(slot, true, id)
      if ('refused' in found) return found.refused
      const bin = this.bin
      // Two deletions of one name in one second (deleted, restored, deleted again) are a second apart in the bin.
      let at = Math.floor(this.now() / 1000) * 1000
      const pick = () => {
        const names = new Set(listNames(bin))
        while ([file, binHistoryOf(file), binCopyOf(file)].some((n) => names.has(`${binTime(at)} ${n}`))) at += 1000
        return path.join(bin, `${binTime(at)} ${file}`)
      }
      let moved: string | 'busy'
      try {
        writingIn(bin, () => fs.mkdirSync(bin, { recursive: true }))
        moved = await moveWithRetry(path.join(this.boards, file), pick, this.waitMs)
      } catch (e) {
        const refused = asCannotWrite(e, bin)
        if (refused instanceof CannotWriteError) return this.cannotWrite(refused)
        throw e
      }
      if (moved === 'busy') return { ok: false, error: 'busy', file }
      const entry = path.basename(moved)
      slot.cur = { kind: 'none' }
      slot.hist = null
      const key = Object.keys(this.index).find((k) => this.index[k]!.file === file)
      if (key !== undefined) {
        this.histories.delete(key)
        try {
          const history = historyPathOf(this.local, key)
          if (fs.existsSync(history)) fs.renameSync(history, path.join(bin, binHistoryOf(entry)))
          this.unfollow(key)
        } catch (e) {
          console.error(`Yuriful could not move the history of ${file} into its bin:`, e)
        }
        try {
          const copy = copyPathOf(this.local, key)
          if (fs.existsSync(copy)) fs.renameSync(copy, path.join(bin, binCopyOf(entry)))
        } catch {
          /* a copy is only ever a shortcut, checked by its hash before it is used */
        }
      }
      removeReading(this.boards, file, this.device) // point 6 of 4c: Yuriful's, and not into the bin
      // Rule L7: its frame pictures go too (not into the bin); a restored board draws them again at its next save.
      const boardId = found.cur.read.ok ? found.cur.read.meta.id : idInText(found.cur.text)
      if (boardId !== null) {
        removeBoardPreviews(this.folder, boardId)
        this.notifyBoardMutated(boardId)
      }
      flushDir(bin)
      flushDir(this.boards)
      return { ok: true, file: entry }
    })
  }

  /**
   * B30: the entry `entry` of the bin put back in `boards/` under the name its title gives now
   * (numbered when that is taken; a board that cannot be read keeps its own file's name), with its
   * history and its own copy. Writes no line in the history. The file's time of last writing is the
   * server's clock, so it is first in the list. Answers the restored file's name.
   */
  restore(entry: string): Promise<ActionAnswer> {
    return this.serialBin(async (): Promise<ActionAnswer> => {
      const bin = this.bin
      const parts = binEntryOf(entry)
      if (parts === null || !listNames(bin).includes(entry)) return Vault.GONE
      const from = path.join(bin, entry)
      const bytes = await readWaiting(from, this.waitMs)
      if (bytes === 'busy') return { ok: false, error: 'busy', file: entry }
      if (bytes === null) return Vault.GONE
      const read = readBoardFile(bytes.toString('utf8'))
      const title = read.ok ? read.board.title : parts.file.slice(0, -BOARD_EXT.length)
      let moved: string | 'busy'
      try {
        this.makeFolder(this.boards)
        moved = await moveWithRetry(from, () => path.join(this.boards, boardFileName(title, new Set(listNames(this.boards)))), this.waitMs)
      } catch (e) {
        const refused = asCannotWrite(e, this.boards)
        if (refused instanceof CannotWriteError) return this.cannotWrite(refused)
        throw e
      }
      if (moved === 'busy') return { ok: false, error: 'busy', file: entry }
      const file = path.basename(moved)
      this.touch(moved)
      flushDir(this.boards)
      const slot = this.slots.get(file)
      if (slot) Object.assign(slot, { cur: { kind: 'none' }, hist: null })
      const history = path.join(bin, binHistoryOf(entry))
      if (read.ok && fs.existsSync(history)) {
        const key = this.freeKey(read.meta.id)
        this.histories.delete(key)
        try {
          fs.mkdirSync(path.dirname(historyPathOf(this.local, key)), { recursive: true })
          fs.renameSync(history, historyPathOf(this.local, key))
          this.follow(key, read.meta.id, file)
          const copy = path.join(bin, binCopyOf(entry))
          if (fs.existsSync(copy)) {
            fs.mkdirSync(path.dirname(copyPathOf(this.local, key)), { recursive: true })
            fs.renameSync(copy, copyPathOf(this.local, key))
          }
        } catch (e) {
          console.error(`Yuriful could not put back the history of ${file} from its bin:`, e)
        }
      }
      this.putReadingRight(file, read) // point 6 of 4c: under the name it comes back with
      if (read.ok) this.notifyBoardMutated(read.meta.id)
      return { ok: true, file }
    })
  }

  /** The key a history of the board `id` coming back from the bin is kept under: the id's own, or with a number after it when that is taken. */
  private freeKey(id: string): string {
    const main = historyKey(id)
    for (let n = 1; ; n++) {
      const key = n === 1 ? main : `${main}~${n}`
      if (!(key in this.index) && !fs.existsSync(historyPathOf(this.local, key))) return key
    }
  }

  /** The refusal when the board stored is neither `base` nor one of `mine`, else null. */
  private mismatch(slot: Slot, cur: Current, base: string | null, mine: readonly string[]): Written | null {
    if (cur.kind === 'file' && !cur.read.ok && cur.read.reason === 'newer') return { ok: false, error: 'newer', detail: cur.read.detail }
    const rev = cur.kind === 'file' ? cur.rev : null
    if (base === rev || (rev !== null && mine.includes(rev))) return null
    const hist = slot.hist
    const ours = rev !== null && rev === hist?.last && hist.lastAuthor?.kind !== 'unrecorded' && !(hist.lastAuthor?.kind === 'person' && hist.lastAuthor.device !== this.device)
    return { ok: false, error: 'conflict', outside: !ours }
  }

  /** A board file that is not in `boards/`: moved or removed outside Yuriful (rules 34 and 35), whatever the request expected. */
  private static readonly GONE = { ok: false, error: 'conflict', outside: true } as const
  /** B32: a board that lies in this computer's bin. */
  private static readonly DELETED = { ok: false, error: 'deleted' } as const
  /** K3: the file a list action named holds another board now. Nothing was changed. */
  private static readonly OTHER_BOARD = { ok: false, error: 'other-board' } as const

  /**
   * Rule 15: a new image, written before the save that names it, for the board file `board` or for a
   * new board (`new`, with `base: null`). The whole id in a file's name decides whose file it is
   * (rule 12). Rule 13: an image whose file is already there is not written again, and the picture the
   * vault holds stands. An image that cannot have a file of its own is refused with a reason and
   * nothing is written: an id with no letter or digit, an id with the letters and digits of another
   * image of the board being saved, an id two files already hold, or a name the file system will not take.
   */
  putImage(asset: AssetMeta & { bytes: Uint8Array }, upload: Pick<ImageUpload, 'base' | 'mine' | 'ids' | 'id'>, board: string): Promise<ImageAnswer> {
    return this.putAsset(asset, upload, board)
  }

  /**
   * `putImage` for an upload already streamed to `tempFile`, a temporary file `beginAssetStream` made in
   * `assets/` and the caller flushed and closed. It is placed under its own name, or removed whatever the
   * answer: it never stays behind.
   */
  async putImageFromTemp(asset: AssetMeta & { tempFile: string; size: number }, upload: Pick<ImageUpload, 'base' | 'mine' | 'ids' | 'id'>, board: string): Promise<ImageAnswer> {
    try {
      if (path.dirname(path.resolve(asset.tempFile)) !== this.assets) throw new Error('An upload is streamed into assets/ before it is placed.')
      return await this.putAsset(asset, upload, board)
    } finally {
      removeQuietly(asset.tempFile)
    }
  }

  private putAsset(asset: AssetInput, upload: Pick<ImageUpload, 'base' | 'mine' | 'ids' | 'id'>, board: string): Promise<ImageAnswer> {
    if (board === NEW_BOARD) {
      if (upload.base !== null) return Promise.resolve({ ok: false, error: 'bad-request', detail: 'An image for a new board expects no board (base: null).' })
      return this.serialNew(async () => this.writeImage(asset, upload))
    }
    return this.forBoard(board, upload.id, async (slot, known): Promise<ImageAnswer> => {
      const cur = known ?? (await this.refresh(slot))
      if (cur.kind === 'busy') return { ok: false, error: 'busy', file: slot.file }
      if (cur.kind === 'none') return Vault.GONE
      const refused = this.mismatch(slot, cur, upload.base, upload.mine ?? [])
      if (refused) return refused as ImageAnswer
      return this.writeImage(asset, upload)
    })
  }

  /**
   * Rule L7: `bytes`, a WebP or PNG picture of the frame `frameId`, stored as that frame's picture for the
   * board file `file` (followed by the board's id `id`, as a save is). `revision`: the board revision it
   * was drawn from, or ''; `drawing`: the tab's `PREVIEW_DRAWING`, when it sent one. Taken in the board's line, so it never lands between a save and the removal of
   * a frame that save made: a frame not on the board as stored now is refused, and nothing is written.
   */
  putPreview(file: string, id: unknown, frameId: string, bytes: Uint8Array, revision: string, drawing?: number): Promise<PreviewAnswer> {
    if (previewIdRefusal(frameId) !== null || pictureInfo(bytes) === null) return Promise.resolve({ ok: false, error: 'bad-request', detail: 'A frame picture is a WebP or PNG image for a frame id.' })
    return this.forBoard(file, id, async (slot, known): Promise<PreviewAnswer> => {
      const found = await this.previewBoard(slot, known, frameId)
      if ('refused' in found) return found.refused
      let entry: PreviewEntry | 'busy'
      try {
        entry = await writePreview(this.folder, found.boardId, frameId, bytes, { revision, drawing, now: this.now(), owner: this.device, waitMs: this.waitMs })
      } catch (e) {
        const refused = asCannotWrite(e, path.join(this.folder, '.yuriful'))
        if (refused instanceof CannotWriteError) return this.cannotWrite(refused)
        throw e
      }
      if (entry === 'busy') return { ok: false, error: 'busy', file: slot.file }
      return { ok: true, file: entry.file, width: entry.width, height: entry.height, updatedAt: entry.updatedAt }
    })
  }

  /** Rule L7: the stored picture of the frame `frameId` of the board file `file` (followed by `id`), or the refusal. Writes nothing but what reading a board writes. */
  preview(file: string, id: unknown, frameId: string): Promise<{ ok: true; bytes: Buffer; type: PreviewType; entry: PreviewEntry } | Exclude<PreviewAnswer, { ok: true }>> {
    if (previewIdRefusal(frameId) !== null) return Promise.resolve({ ok: false, error: 'no-frame' })
    return this.forBoard(file, id, async (slot, known) => {
      const found = await this.previewBoard(slot, known, frameId)
      if ('refused' in found) return found.refused
      const stored = readPreview(this.folder, found.boardId, frameId)
      return stored ? { ok: true as const, ...stored } : { ok: false as const, error: 'no-frame' as const }
    })
  }

  /** The id of the board of `slot` as read now, when it holds the frame `frameId` and its id can name a preview folder. */
  private async previewBoard(slot: Slot, known: Current | undefined, frameId: string): Promise<{ boardId: string } | { refused: Exclude<PreviewAnswer, { ok: true }> }> {
    const cur = known ?? (await this.refresh(slot))
    if (cur.kind === 'busy') return { refused: { ok: false, error: 'busy', file: slot.file } }
    if (cur.kind === 'none') return { refused: this.missing(slot.file) }
    if (!cur.read.ok) return { refused: cur.read.reason === 'newer' ? { ok: false, error: 'newer', detail: cur.read.detail } : Vault.GONE }
    if (previewIdRefusal(cur.read.meta.id) !== null) return { refused: { ok: false, error: 'bad-request', detail: 'This board’s id cannot name a folder of pictures.' } }
    if (!cur.read.board.frames.some((f) => f.id === frameId)) return { refused: { ok: false, error: 'no-frame' } }
    return { boardId: cur.read.meta.id }
  }

  /**
   * "A save says which board it is for": runs `work` on the board that a request naming the file
   * `file` and carrying the board id `id` is for. The file named is looked at first, in its own
   * waiting line, and `work` is given what was read there. When it is not there, or holds another
   * board, the board is looked for by `id` among the files of `boards/` (the one this computer last
   * wrote when two hold it, as for B4a), and `work` takes its turn in that file's line. Not found:
   * deleted when this computer's bin holds a board of that id (B32), otherwise changed outside (rule
   * 35). A request without an id is taken by the file's name alone, as before, and is deleted when
   * the bin holds a board deleted under that name.
   */
  private async forBoard<T>(file: string, rawId: unknown, work: (slot: Slot, cur?: Current) => Promise<T>): Promise<T | SaveRefusal> {
    const id = typeof rawId === 'string' && rawId !== '' ? rawId : null
    const slot = this.slot(file)
    const first = await this.serial(slot, async (): Promise<{ done: T | SaveRefusal } | { to: string }> => {
      const cur = await this.refresh(slot)
      if (cur.kind === 'busy') return { done: { ok: false, error: 'busy', file: slot.file } }
      // A board from a newer Yuriful cannot be trusted to say which board it is: refused as before.
      const holds = cur.kind === 'file' ? (cur.read.ok ? cur.read.meta.id : cur.read.reason === 'newer' ? null : idInText(cur.text)) : undefined
      // The file named holds this board, or cannot say which board it holds: as before.
      if (cur.kind === 'file' && (id === null || holds === null || holds === id)) return { done: await work(slot, cur) }
      if (id === null) return { done: this.missing(file) }
      const found = this.fileHolding(id)
      if (found !== null) return { to: found }
      return { done: this.binHoldsId(id) ? Vault.DELETED : Vault.GONE }
    })
    if ('done' in first) return first.done
    const there = this.slot(first.to)
    return this.serial(there, () => work(there))
  }

  /** Video V1-B: why a video upload is refused, or null: over 250 MB, or bytes that are not the MP4 or WebM its type says. */
  private videoRefusal(asset: AssetInput): ImageAnswer | null {
    const size = 'bytes' in asset ? asset.bytes.length : fs.statSync(asset.tempFile).size
    if (size > VIDEO_VAULT_MAX_BYTES) return { ok: false, error: 'bad-request', detail: 'This video is larger than 250 MB.' }
    const head = 'bytes' in asset ? asset.bytes.subarray(0, 64) : headOf(asset.tempFile, 64)
    if (detectVideoContainer(head) !== normalMime(asset.type)) return { ok: false, error: 'bad-request', detail: 'This file is not a valid MP4 or WebM video.' }
    return null
  }

  private async writeImage(asset: AssetInput, upload: Pick<ImageUpload, 'ids'>): Promise<ImageAnswer> {
    const unstorable = (detail: string): ImageAnswer => ({ ok: false, error: 'unstorable', detail })
    const reduced = reducedId(asset.id)
    if (reduced === '') return unstorable(`The image ${asset.name} has an id with no letter or digit, so it cannot have a file name.`)
    if (upload.ids.some((id) => typeof id === 'string' && id !== asset.id && reducedId(id) === reduced)) {
      return unstorable(`The image ${asset.name} has the same letters and digits in its id as another image on the board.`)
    }
    const video = isVideoMime(asset.type)
    if (video) {
      const refused = this.videoRefusal(asset)
      if (refused) return refused
    }
    const names = listNames(this.assets)
    const held = findImageFile(asset.id, names)
    if (held) return { ok: true, file: held } // sent before: by a save that did not finish, for another board, or from another computer
    if (names.some((name) => idPartOf(name) === reduced)) return unstorable(`Two files in assets hold the id of the image ${asset.name}.`)
    // A video's file always ends in the extension of its type, whatever its own name says.
    const file = video ? imageFileName({ id: asset.id, name: withExtension(asset.name, videoExtension(asset.type)), type: asset.type }) : imageFileName(asset)
    let temp: string
    if ('tempFile' in asset) {
      temp = asset.tempFile // streamed and flushed by the caller, already in assets/
    } else {
      try {
        this.makeFolder(this.assets)
        temp = this.writeTemp(this.assets, asset.bytes)
      } catch (e) {
        if (e instanceof CannotWriteError) return this.cannotWrite(e)
        throw e
      }
    }
    let placed: boolean
    try {
      placed = writingIn(this.assets, () => placeNew(temp, path.join(this.assets, file)))
    } catch (e) {
      removeQuietly(temp)
      // Windows reports a name too long for it as ENOENT; the folder itself is there.
      if (['ENAMETOOLONG', 'EINVAL', 'ENOENT'].includes(errorCode(e) ?? '')) return unstorable(`${file} is not a name the file system will take.`)
      if (e instanceof CannotWriteError) return this.cannotWrite(e)
      throw e
    }
    if (!placed) {
      fs.rmSync(temp, { force: true })
      return unstorable(`${file} is already taken in assets.`)
    }
    flushDir(this.assets)
    // An unavailable companion must never block saving the original. Only a later agent description creates a video companion.
    const bytes = video ? null : 'bytes' in asset ? asset.bytes : readOrNull(path.join(this.assets, file))
    const fresh = asset.proposalUpload && !fs.existsSync(companionPath(this.folder, file))
    if (video && fresh) {
      const source = asset.uploadDigest ? { digest: asset.uploadDigest } : 'bytes' in asset ? asset.bytes : null
      rememberUpload(this.folder, this.local, asset.id, file, source, null)
    }
    if (bytes && imageInfo(bytes)) {
      const source = asset.source || path.basename(asset.name)
      // Defer a new board's description until it saves. Until then the companion must match
      // the exact generated receipt for safe cleanup if a pass expires during the upload.
      const details = await ensureCompanion(this.folder, file, source, fresh && asset.draftAgent ? undefined : asset.agentDescription).catch(() => null)
      if (fresh && details) {
        rememberUpload(this.folder, this.local, asset.id, file, bytes, proposalCompanion(file, source, details.colours))
      }
    }
    if (fresh && asset.draftAgent) {
      const at = this.now()
      for (const [id, draft] of this.freshDrafts) if (draft.at + PASS_TTL_MS <= at) this.freshDrafts.delete(id)
      this.freshDrafts.set(asset.id, { agent: asset.draftAgent, at, file, description: asset.agentDescription })
    }
    await this.step('image')
    return { ok: true, file }
  }

  /**
   * Rules 14 to 22: a save to the board file `board`, taken alone among the requests to that board.
   * `new` (B4) creates a board file named from the title, with `base: null`; when a file already holds
   * the id of the board sent (B4a, a first save whose answer was lost), it is a save to that file.
   * `isBusy`: given for a phone's save, which is refused with nothing written while a tab is being edited.
   * With `accept`, the board and the proposal's outcomes are one decision (`ProposalStore.accept`).
   */
  async save(board: string, req: SaveRequest, onLinks?: LinkUpdate, isBusy?: () => boolean): Promise<SaveAnswer> {
    if (board !== NEW_BOARD) {
      let held = false
      const guard: DirectAgent | undefined = isBusy && { blocked: () => (held ||= isBusy()), shown: true }
      const said = (answer: SaveAnswer): SaveAnswer => (held && !answer.ok ? { ok: false, error: 'being-edited' } : answer)
      const decided: Proposal[] = []
      const answer = await this.forBoard(board, req.id, (slot, cur) => this.accepting(slot, cur, req, decided, () => this.saveNow(slot, req, cur, 'check-links', guard)))
      // A frame's new name: release the single board's queue before joining all of them. The revision is checked again there.
      const saved = !('changes' in answer) ? answer
        : await this.serialAllBoards(() => this.accepting(answer.slot, undefined, req, decided, () => this.saveFrameRename(answer, req, onLinks, guard)))
      if (decided[0]) await this.settleDecided(decided[0], req.accept!.outcomes)
      return said(saved)
    }
    if (req.accept !== undefined) return { ok: false, error: 'bad-request', detail: 'A new board has no proposals to accept.' }
    if (req.base !== null) return { ok: false, error: 'bad-request', detail: 'A new board is saved expecting no board (base: null).' }
    const first = await this.serialNew(async (): Promise<{ done: SaveAnswer } | { held: string } | { arrived: string }> => {
      const id = typeof req.text === 'string' ? idInText(req.text) : null
      const held = id === null ? null : this.fileHolding(id)
      if (held !== null) return { held }
      let arrived: string | null = null
      const done = await this.saveNow(null, req, undefined, (file) => {
        arrived = file
      })
      return arrived !== null ? { arrived } : { done }
    })
    if ('done' in first) return first.done
    if ('held' in first) return this.forBoard(first.held, req.id, (slot, cur) => this.saveNow(slot, req, cur))
    const mine = Array.isArray(req.mine) ? req.mine.filter((m) => typeof m === 'string') : []
    const there = this.slot(first.arrived)
    return this.serial(there, async () => {
      const now = await this.refresh(there)
      return (now.kind === 'file' ? this.mismatch(there, now, null, mine) : null) ?? { ok: false, error: 'conflict', outside: true }
    })
  }

  /** `write`, a save to the board of `slot`, together with the decision `req.accept` names, if any. A proposal it decides is put in `decided`. */
  private async accepting<T extends object>(slot: Slot, known: Current | undefined, req: SaveRequest, decided: Proposal[], write: () => Promise<T>): Promise<T | SaveAnswer> {
    if (req.accept === undefined) return write()
    const cur = known ?? (await this.refresh(slot))
    if (cur.kind !== 'file' || !cur.read.ok) return write() // refused there, for what is wrong with the file
    const { proposal, outcomes } = req.accept ?? {}
    try {
      const result = await this.proposalStore.accept(cur.read.meta.id, String(proposal), outcomes, req.rev, write)
      switch (result.kind) {
        case 'written':
          if (result.proposal) decided.push(result.proposal)
          return result.answer
        case 'done':
          return { ok: true, rev: req.rev, file: slot.file }
        case 'busy':
          return { ok: false, error: 'busy', file: slot.file }
        case 'refused':
          return { ok: false, error: 'bad-request', detail: result.detail }
        case 'decided':
        case 'superseded':
          return { ok: false, error: result.kind }
      }
    } catch (e) {
      if (e instanceof CannotWriteError) return this.cannotWrite(e)
      throw e
    }
  }

  /** B4a: the board file holding the board `id`, the one this computer last wrote when two do (B25), or null. */
  private fileHolding(id: string): string | null {
    const files = this.boardFiles()
    const holds = (file: string): boolean => {
      try {
        const bytes = readOrNull(path.join(this.boards, file))
        return bytes !== null && idInText(bytes.toString('utf8')) === id
      } catch {
        return false // held by another program: not looked at
      }
    }
    const last = this.index[historyKey(id)]
    if (last?.id === id && files.includes(last.file) && holds(last.file)) return last.file
    return files.find(holds) ?? null
  }

  /** A save, to the board of `slot`, or to a new board file when `slot` is null. `known`: the board file as just read in this turn of the slot's line. */
  private saveNow(slot: Slot, req: SaveRequest, known: Current | undefined, check: 'check-links', agent?: DirectAgent): Promise<Written | FrameSave>
  private saveNow(slot: Slot | null, req: SaveRequest, known?: Current, onArrived?: (file: string) => void, agent?: DirectAgent): Promise<Written>
  private async saveNow(slot: Slot | null, req: SaveRequest, known?: Current, onArrived?: 'check-links' | ((file: string) => void), agent?: DirectAgent): Promise<Written | FrameSave> {
    const bad = (detail: string): Written => ({ ok: false, error: 'bad-request', detail })
    const mine = Array.isArray(req.mine) ? req.mine.filter(isRev) : []
    if ((req.base !== null && typeof req.base !== 'string') || !isRev(req.rev)) return bad('A save names the revision it expects as a SHA-256 hash.')
    if (req.text === undefined && req.ops === undefined) return bad('A save carries the board or what changed.')
    if ((req.text !== undefined && typeof req.text !== 'string') || (req.ops !== undefined && !Array.isArray(req.ops))) return bad('A save is not in the form Yuriful sends.')

    // Rule 14: refused, with nothing written, unless the board stored is the one the save was made against.
    const cur: Current | Held = known ?? (slot ? await this.refresh(slot) : { kind: 'none' })
    if (cur.kind === 'busy') return { ok: false, error: 'busy', file: slot!.file }
    if (slot && cur.kind === 'none') return Vault.GONE
    if (slot && cur.kind === 'file') {
      const refused = this.mismatch(slot, cur, req.base, mine)
      if (refused) return refused
      if (cur.rev === req.rev) return { ok: true, rev: cur.rev, file: slot.file } // already there (rule 19)
      if (agent?.blocked?.()) return Vault.GONE
    }

    // Rule 14a: the board the save names, by its revision, whichever way it came.
    const fromBase = cur.kind === 'file' && cur.rev === req.base && cur.read.ok ? cur.read : null
    const baseBoard = fromBase?.board ?? (cur.kind === 'none' && req.base === null ? EMPTY_BOARD : null)
    let given: Op[] | null = null
    let applied: BoardState | null = null
    if (baseBoard && req.ops) {
      try {
        given = expandOps(req.ops, baseBoard)
        applied = applyOps(baseBoard, given)
      } catch {
        given = applied = null
      }
    }
    let text: string
    let board: BoardState
    let meta: BoardFileMeta
    if (req.text !== undefined) {
      const read = readBoardFile(req.text)
      if (sha256(req.text) !== req.rev) return bad('The board sent is not the revision the save names.')
      if (!read.ok || writeBoardFile(read.board, read.meta) !== req.text) return { ok: false, error: 'unstorable', detail: read.ok ? 'The board is not written the way Yuriful writes one.' : read.detail }
      ;({ board, meta } = read)
      text = req.text
    } else {
      const written = applied && fromBase ? writeBoardFile(applied, { ...fromBase.meta, savedBy: this.device }) : null
      const read = written !== null && sha256(written) === req.rev ? readBoardFile(written) : null
      if (!read?.ok || written === null) return { ok: false, error: 'need-board' }
      ;({ board, meta } = read)
      text = written
    }

    // Rule 15: every image the board names is already in the vault, or nothing is written.
    const found = findImageFiles(referencedAssetIds(board.objects), listNames(this.assets))
    const missing = [...found].filter(([, file]) => file === null).map(([id]) => id)
    if (missing.length > 0) return { ok: false, error: 'missing', ids: missing }
    // A direct write has no tab to decode new images before accepting them. A header
    // can survive a partial download, leaving the board read-only on its first open.
    if (agent && !agent.shown && found.size) {
      const existing = referencedAssetIds(baseBoard?.objects ?? [])
      const videos = new Set(board.objects.flatMap(o => o.type === 'video' ? [o.assetId] : []))
      for (const [id, file] of found) {
        if (!file || existing.has(id)) continue
        // The hidden browser decoded the matching video during preview. Still decode every new poster and frame below.
        if (videos.has(id)) {
          const type = assetContentType(file)
          if (!isVideoMime(type) || detectVideoContainer(headOf(path.join(this.assets, file), 64)) !== type) {
            return bad('Check the MP4 or WebM file ' + file + '.')
          }
          continue
        }
        try {
          // The vault command's Vite runner closes after startup. Load the native decoder through Node.
          const { loadImage } = createRequire(import.meta.url)('@napi-rs/canvas') as typeof import('@napi-rs/canvas')
          const image = await loadImage(await fs.promises.readFile(path.join(this.assets, file)))
          if (image.width && image.height) continue
        } catch {
          // Refuse the whole write rather than storing a broken reference.
        }
        return bad(`Yuriful could not open ${file}. Check the picture and try again.`)
      }
    }
    if (onArrived === 'check-links' && slot && cur.kind === 'file' && cur.read.ok) {
      const before = cur.read.board
      const changes = frameRenames(before.title, before.frames, board.frames)
      if (changes.length) return { slot, revision: cur.rev, source: meta.id, changes }
    }
    await this.step('image')

    // Rules 16 and 17: a temporary file beside the board, flushed, then moved over it in one step.
    // Rule W1: a folder that refuses the temporary file is answered as that, with nothing written.
    let temp: string
    try {
      this.makeFolder(this.boards)
      temp = this.writeTemp(this.boards, text)
    } catch (e) {
      if (e instanceof CannotWriteError) return this.cannotWrite(e)
      throw e
    }
    await this.step('temp')
    let target: Slot
    if (slot && cur.kind === 'file') {
      target = slot
      const file = slot.file
      const full = path.join(this.boards, file)
      // Rule 14 again, just before the move and before every retry of it: a board that arrived since
      // the check (a sync tool holding the file while it writes another computer's version) is never
      // replaced. The save is refused as a conflict and the board that arrived is recorded.
      const unchanged = (): boolean | null => {
        if (agent?.blocked?.()) return false
        try {
          const bytes = readOrNull(full)
          return bytes !== null && sha256(bytes) === cur.rev
        } catch (e) {
          if (isHeld(e)) return null
          throw e
        }
      }
      const moved = await replaceWithRetry(temp, full, this.waitMs, unchanged)
      if (moved === 'changed') {
        fs.rmSync(temp, { force: true })
        const now = await this.refresh(slot)
        if (now.kind === 'none') return Vault.GONE
        return (now.kind === 'busy' ? null : this.mismatch(slot, now, req.base, mine)) ?? Vault.GONE
      }
      if (moved === 'busy') {
        fs.rmSync(temp, { force: true })
        return { ok: false, error: 'busy', file }
      }
    } else {
      // Rule 14 again, and B4a: a file holding this board's id that arrived since the check (a sync tool
      // bringing the same board from another computer) makes this a save to that file, which expected
      // no board there: a conflict, and the board that arrived is recorded.
      const arrived = this.fileHolding(meta.id)
      if (arrived !== null) {
        removeQuietly(temp)
        if (typeof onArrived === 'function') {
          onArrived(arrived)
          return { ok: false, error: 'conflict', outside: true }
        }
        const there = this.slot(arrived)
        return this.serial(there, async () => {
          const now = await this.refresh(there)
          return (now.kind === 'file' ? this.mismatch(there, now, null, mine) : null) ?? { ok: false, error: 'conflict', outside: true }
        })
      }
      const placed = this.placeNamed(temp, board.title)
      if (typeof placed !== 'string') return placed
      target = this.slot(placed)
    }
    flushDir(this.boards)
    this.notifyBoardMutated(meta.id)
    const hist = this.historyOf(target, meta.id)
    const end = this.endOf(hist)
    target.cur = { kind: 'file', rev: req.rev, text, read: { ok: true, board, meta } }
    await this.step('move')

    // Rules 20 to 23: the operations given, when they take the history's end to this board; otherwise its own comparison.
    let ops: Op[] | null = null
    if (given) {
      let check: BoardState | null = applied
      if (end !== baseBoard) {
        try {
          check = applyOps(end, given)
        } catch {
          check = null
        }
      }
      if (check && diffBoards(check, board).length === 0) ops = given
    }
    ops ??= diffBoards(end, board)
    const author: EntryAuthor = agent?.author ?? (req.author?.kind === 'yuriful' && req.author.why === 'import' ? { kind: 'yuriful', why: 'import' } : { kind: 'person', device: this.device })
    const at = typeof req.at === 'number' && Number.isFinite(req.at) ? req.at : this.now()
    const recorded = ops.length > 0 && this.append(hist, { at, author, rev: req.rev, ops }, board)
    await this.step('history')
    if (recorded) this.writeCopy(hist, text)
    const before = target.file
    const file = this.followTitle(target, board.title, hist)
    // Point 4 of 4c: before the answer, so a tab that shows "Saved" has its reading file in place.
    // Point 6: a rename takes Yuriful's reading file from the old name first (a change of case is the same file on Windows and macOS).
    if (file !== before) removeReading(this.boards, before, this.device)
    this.putReadingRight(file, { ok: true, board, meta })
    // Rule L7: the pictures of frames this save removed go with them. Tried once: a held index never holds up the save.
    await prunePreviews(this.folder, meta.id, new Set(board.frames.map((f) => f.id)), { owner: this.device, waitMs: 0 })
    await this.step('answer')
    return { ok: true, rev: req.rev, file }
  }

  /**
   * B4 and B35: `temp` placed in `boards/` as a new board file named from `title` (rule 11), only where
   * no file is: a name taken since the folder was read is passed over for the next free one. The
   * file's name, or the refusal, with `temp` removed.
   */
  private placeNamed(temp: string, title: string): string | SaveRefusal {
    for (let tries = 0; tries < 20; tries++) {
      const name = boardFileName(title, new Set(listNames(this.boards)))
      try {
        if (writingIn(this.boards, () => placeNew(temp, path.join(this.boards, name)))) return name
      } catch (e) {
        if (!(e instanceof CannotWriteError)) throw e
        removeQuietly(temp)
        return this.cannotWrite(e)
      }
    }
    removeQuietly(temp)
    return { ok: false, error: 'unstorable', detail: `No free name for the board ${title} in boards.` }
  }

  /**
   * B20 and B21: once a save is written, the board's file is named after its title. A name that is
   * right for the title (`isNamedAfter`) is kept. Otherwise the file is renamed to what
   * `boardFileName` gives among the other files of `boards/` (its own file is not in its own way, and
   * the bin is in nobody's), and this computer's record of its history follows in the same step
   * (B24). A rename the folder refuses leaves the old name; the next save that is written tries again.
   */
  private followTitle(slot: Slot, title: string, hist: History): string {
    const own = slot.file
    if (isNamedAfter(own, title)) return own
    const name = boardFileName(title, new Set(listNames(this.boards).filter((n) => n !== own)))
    try {
      fs.renameSync(path.join(this.boards, own), path.join(this.boards, name))
    } catch {
      return own // B21: held by another program, or refused by the folder
    }
    flushDir(this.boards)
    this.moveSlot(slot, name)
    this.follow(hist.key, hist.id, name)
    return name
  }

  // ----- notes (Slice 5, N12 to N14, T7 to T10) ---------------------------------------------------

  /** Fires whenever a board changes on disk (save, rename, delete, restore, direct edit). */
  onBoardMutated(listener: (boardId: string) => void): () => void {
    this.boardListeners.add(listener)
    return () => {
      this.boardListeners.delete(listener)
    }
  }

  private notifyBoardMutated(boardId: string): void {
    for (const listener of [...this.boardListeners]) listener(boardId)
  }

  /**
   * N14: `listener` hears every change made to `notes/` outside Yuriful (Yuriful's own writes are not
   * told). The watcher starts with the first listener and stops when the vault closes. Gives the
   * function that stops this listener.
   */
  onNoteEvent(listener: (event: NoteWatchEvent) => void): () => void {
    if (this.closed) return () => {}
    this.noteListeners.add(listener)
    if (this.noteWatcher === null) {
      this.noteWatcher = new NoteWatcher({
        folder: this.folder,
        onEvent: (event) => {
          for (const l of [...this.noteListeners]) {
            try {
              l(event)
            } catch (e) {
              console.error('Yuriful could not pass on a change to a note:', e)
            }
          }
        },
      })
      this.noteWatcher.start()
    }
    return () => {
      this.noteListeners.delete(listener)
    }
  }

  /** N13: every note in `notes/`, most recently changed first, and this computer's recently deleted notes. Writes nothing but the bin's expiry. */
  async listNotes(): Promise<{ ok: true } & NoteListResult> {
    return { ok: true, ...(await this.notes.listNotes()) }
  }

  /** N13: a note's Markdown exactly as on disk, with its revision. */
  readNote(notePath: string): Promise<ReadNoteResult> {
    return this.notes.readNote(notePath)
  }

  /** N13, T1: a new note; refused when its name is taken unless `unique` asks for the next free one. */
  createNote(input: CreateNoteInput): Promise<CreateNoteResult> {
    return this.notes.createNote(input)
  }

  /** N12, N13: a note saved, only over the revision it was edited from. */
  writeNote(notePath: string, { content, baseRevision }: { content: string; baseRevision: string }): Promise<SaveNoteResult> {
    return this.notes.saveNote(notePath, content, baseRevision)
  }

  /**
   * T7: a note into this computer's note bin. Cards that name it are left to the tab. With
   * `onlyIfUnreferenced`, the boards of `boards/` (all but `ignoreBoard`, the board the asking tab has
   * open, whose own cards the tab has counted) are read first, in one step no board save can come
   * between: when any of them still has a card of the note, nothing is moved (`binned: false`).
   */
  async deleteNote(notePath: string, opts: { onlyIfUnreferenced?: boolean; ignoreBoard?: string } = {}): Promise<VaultDeleteNoteResult> {
    const binned = (d: DeleteNoteResult): VaultDeleteNoteResult => (d.ok ? { ...d, binned: true } : d)
    if (!opts.onlyIfUnreferenced) return binned(await this.notes.deleteNote(notePath))
    return this.serialAllBoards(async (): Promise<VaultDeleteNoteResult> => {
      const check = normalizeNotePath(notePath)
      if (!check.ok) return check
      const key = noteKey(check.path)
      for (const file of this.boardFiles()) {
        if (file === opts.ignoreBoard) continue
        const bytes = await readWaiting(path.join(this.boards, file), this.waitMs)
        if (bytes === 'busy') return { ok: false, error: 'busy', path: check.path }
        const looked = bytes === null ? null : readBoardFile(bytes.toString('utf8'))
        if (looked?.ok && looked.board.objects.some((o) => o.type === 'text' && o.noteFile !== undefined && noteKey(o.noteFile) === key)) return { ok: true, binned: false, path: check.path }
      }
      return binned(await this.notes.deleteNote(check.path))
    })
  }

  /** T10: a binned note back in `notes/`, under its own path or the next free name beside it. */
  async restoreNote(binId: string): Promise<VaultRestoreNoteResult> {
    const restored = await this.notes.restoreNote(binId)
    if (!restored.ok) return restored
    const read = await this.notes.readNote(restored.path)
    return { ...restored, revision: read.ok ? read.revision : null }
  }

  /**
   * T9: a note renamed, and every card on every board in `boards/` that names it following it, in one
   * step that no board save can come between. A board whose cards cannot follow (held, refused by the
   * folder, changed meanwhile) refuses the whole rename: the boards already written are put back and
   * the file keeps its name. Gives the board files that were written, for open tabs to reload.
   */
  async renameNote(from: string, to: string): Promise<VaultRenameNoteResult> {
    let updatedBoards: string[] = []
    const renamed = await this.serialAllBoards(() =>
      this.notes.renameNote(from, to, async (fromPath, toPath): Promise<BoardsUpdateResult> => {
        const followed = await this.rewriteBoards([noteRename(fromPath, toPath)])
        if (!followed.ok) return followed.refusal
        updatedBoards = followed.updated
        return { ok: true }
      }),
    )
    if (!renamed.ok) return renamed
    const read = await this.notes.readNote(renamed.to)
    return { ...renamed, revision: read.ok ? read.revision : null, updatedBoards }
  }

  /** X2. A frame rename, including Undo or Redo, and its references are a single folder operation. */
  private async saveFrameRename(plan: FrameSave, req: SaveRequest, notify?: LinkUpdate, agent?: DirectAgent): Promise<SaveAnswer> {
    const { slot, revision, source, changes } = plan
    const current = await this.refresh(slot)
    if (current.kind === 'busy') return { ok: false, error: 'busy', file: slot.file }
    if (current.kind !== 'file' || current.rev !== revision) {
      if (current.kind === 'file' && current.rev === req.rev) return { ok: true, file: slot.file, rev: current.rev }
      return Vault.GONE
    }
    // The initiating tab already changed the frame and the ordinary links on its board.
    let saved: SaveAnswer | undefined
    let updatedBoards: string[] = []
    const result = await this.notes.withFrameLinks(changes, async () => {
      const boards = await this.rewriteBoards(changes, { slot, save: async () => {
        saved = await this.saveNow(slot, req, current, undefined, agent)
        return saved
      } })
      if (!boards.ok) return boards.refusal
      updatedBoards = boards.updated
      return { ok: true }
    })
    if (saved) {
      if (saved.ok) notify?.({ type: 'links-renamed', changes, updatedBoards, source })
      return saved
    }
    if (result && !result.ok && result.error === 'cannot-write') {
      return { ok: false, error: 'cannot-write', reason: result.reason ?? 'other', place: result.place ?? this.name, code: result.code ?? 'LINK_UPDATE_FAILED' }
    }
    return { ok: false, error: 'busy', file: slot.file }
  }

  /** T9, X2. Work out every affected board before writing. Only the final step saves the
   * initiating frame. On refusal restore exact originals, never an inverse text replacement
   * (a link with the new name might already have existed). */
  private async rewriteBoards(changes: readonly WikiRename[], last?: { slot: Slot; save: () => Promise<SaveAnswer> }): Promise<{ ok: true; updated: string[] } | { ok: false; refusal: Exclude<BoardsUpdateResult, void | { ok: true }> }> {
    type Step = { slot: Slot; cur: Current & { kind: 'file' }; text: string; rev: string }
    const plan: Step[] = []
    const held = (file: string) => ({ ok: false as const, refusal: { ok: false as const, error: 'busy' as const, message: `${file} is held by another program.` } })
    const failed = (file: string) => ({ ok: false as const, refusal: { ok: false as const, error: 'cannot-write' as const, reason: 'other' as const, place: `${this.name}/boards/${file}`, code: 'BOARD_UPDATE_FAILED', message: `${file} cannot be written with the new name.` } })
    for (const file of this.boardFiles()) {
      if (file === last?.slot.file) continue
      // Look without adding a board with no references to this computer's history.
      const bytes = await readWaiting(path.join(this.boards, file), this.waitMs)
      if (bytes === 'busy') return held(file)
      const looked = bytes === null ? null : readBoardFile(bytes.toString('utf8'))
      if (!looked?.ok || followWikiLinks(looked.board, changes) === looked.board) continue
      const slot = this.slot(file)
      const cur = await this.refresh(slot)
      if (cur.kind === 'busy') return held(file)
      if (cur.kind !== 'file' || !cur.read.ok) continue
      const { board, meta } = cur.read
      const next = followWikiLinks(board, changes)
      if (next === board) continue
      const text = writeBoardFile(next, { ...meta, savedBy: this.device })
      if (text === null) return failed(file)
      plan.push({ slot, cur, text, rev: sha256(text) })
    }
    const done: Step[] = []
    let complete = false
    try {
      for (const step of plan) {
        done.push(step)
        const answer = await this.saveNow(step.slot, { base: step.cur.rev, rev: step.rev, text: step.text }, step.cur)
        if (!answer.ok) {
          const file = step.slot.file
          if (answer.error === 'cannot-write') return { ok: false, refusal: { ...answer, message: `${file} cannot be written.` } }
          return answer.error === 'busy' || answer.error === 'conflict' ? held(file) : failed(file)
        }
      }
      if (last && !(await last.save()).ok) return failed(last.slot.file)
      complete = true
      return { ok: true, updated: plan.map(step => step.slot.file) }
    } finally {
      if (!complete) for (const { slot, cur, rev } of done.reverse()) {
        try {
          const now = await this.refresh(slot)
          if (now.kind !== 'file' || now.rev !== rev || !cur.read.ok) continue
          const text = writeBoardFile(cur.read.board, cur.read.meta)
          if (text !== null) await this.saveNow(slot, { base: rev, rev: sha256(text), text }, now)
        } catch (e) {
          console.error(`Yuriful could not restore links on ${slot.file}:`, e)
        }
      }
    }
  }

  /**
   * N13, Spike 1 Q5: the bytes of an image a note shows, `assetPath` being its path relative to the
   * note `notePath` (when given) or to the vault folder. Only PNG, JPEG, WebP, GIF and AVIF files inside
   * the vault folder, never under a hidden folder nor reached through a link leading out of it.
   */
  async readNoteAsset(assetPath: string, notePath?: string | null): Promise<NoteAssetResult> {
    const found = this.notes.resolveVaultImagePath(notePath ?? null, assetPath)
    if (!found.ok) return found
    const bytes = await readWaiting(found.fullPath, this.waitMs)
    if (bytes === 'busy') return { ok: false, reason: 'busy' }
    if (bytes === null) return { ok: false, reason: 'not-found' }
    return { ok: true, bytes, mimeType: found.mimeType }
  }
}
