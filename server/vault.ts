/// <reference types="node" />
/**
 * A vault on disk (agent canvas, Slice 2 plan, rules 5 to 25; Slice 3 plan, B1, B4, B4a, B8 to B10,
 * B24, B25 and B37 to B40). Node only.
 *
 *   boards/<name>.board.jsonl          the boards, each its own file (rule 7, B1)
 *   assets/<name>-<id>.<ext>           the images of every board, never changed or removed (rules 12 and 13)
 *   .yuriful/local/.gitignore          rule 6a
 *   .yuriful/local/<device>/           this computer's own (rule 22b; see `local.ts`), and, by board id (B24):
 *     histories.json                   which board file each history below last followed
 *     history/<key>.jsonl              one line per save that changed the board (rules 20 to 23)
 *     boards/<key>.board.jsonl         the board as this computer last wrote it (rule 21)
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
 * Reused, not rewritten: `writeBoardFile` and `readBoardFile` (every byte of a board file),
 * `compactOps` and `expandOps` (the small form), `diffBoards` and `applyOps` (Slice 1),
 * `boardFileName`, `imageFileName`, `findImageFile` and `findImageFiles` (every file name).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardFileMeta, ReadBoardFile } from '../src/model/boardFile.ts'
import { referencedAssetIds } from '../src/model/doc.ts'
import { applyOps, diffBoards } from '../src/model/ops.ts'
import type { BoardState, Op } from '../src/model/ops.ts'
import { compactOps, expandOps } from '../src/model/opsCompact.ts'
import type { CompactOp } from '../src/model/opsCompact.ts'
import { DEFAULT_TITLE } from '../src/model/types.ts'
import { boardFileName, findImageFile, findImageFiles, idPartOf, imageFileName, reducedId } from '../src/model/vaultNames.ts'
import type { EntryAuthor } from '../src/persistence/boardStore.ts'
import type { BoardList, BoardRow, CannotWriteAnswer, HistoryLine, ImageAnswer, ImageUpload, LoadAnswer, SaveAnswer, SaveRequest, VaultInfo } from '../src/persistence/vaultApi.ts'
import { NEW_BOARD, VAULT_API_FORMAT } from '../src/persistence/vaultApi.ts'
import {
  appendFlushed,
  asCannotWrite,
  CannotWriteError,
  errorCode,
  flushDir,
  isHeld,
  listNames,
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

/** The steps of a save, in order (the grid "A save cut short"). */
export type SaveStep = 'image' | 'temp' | 'move' | 'history' | 'answer'

export interface VaultOptions {
  /** Rule 22: the device's name; this computer's own when absent. */
  device?: string
  /** Rule 2: open a folder that holds other files. */
  init?: boolean
  /** Rules 17 and 24: how long a held board file is waited for, to write it or to read it. */
  busyWaitMs?: number
  /** Awaited after each step of a save. The test harness stops the server here, as if it died. */
  onStep?: (step: SaveStep) => void | Promise<void>
}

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
function replay(file: string): { lines: HistoryLine[]; end: BoardState } {
  const text = readOrNull(file)?.toString('utf8') ?? ''
  const lines: HistoryLine[] = []
  let board = EMPTY_BOARD
  for (const raw of text.split('\n')) {
    if (raw === '') continue
    const line = parseLine(raw)
    if (!line) throw new Error('a history line cannot be read')
    const ops = expandOps(line.ops, board)
    board = applyOps(board, ops)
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
export function readHistory(folder: string, device: string, boardFile: string): HistoryLine[] {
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
  return key === undefined ? [] : replay(historyPathOf(local, key)).lines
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
  /** This computer's histories, by key, while the server runs: one object per history, whichever file follows it. */
  private readonly histories = new Map<string, History>()
  private index: HistoryIndex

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
      ;({ dir, token } = openLocal(root, device))
      running = await markRunning(dir, path.basename(root))
    } catch (e) {
      throw asCannotWrite(e, root)
    }
    try {
      for (const d of [path.join(root, 'boards'), path.join(root, 'assets'), path.join(dir, 'boards')]) removeStrayTemps(d, device)
      const vault = new Vault(root, device, token, dir, running, opts)
      const known = new Set(Object.values(vault.index).map((e) => e.file))
      for (const file of vault.boardFiles().filter((f) => known.has(f))) {
        const slot = vault.slot(file)
        await vault.serial(slot, async () => vault.refresh(slot)) // a held board file is settled at the first request that can read it
      }
      return vault
    } catch (e) {
      running.release()
      throw e
    }
  }

  /** Writes the port into the running mark (rule 5). */
  announce(port: number): void {
    this.running.announce(port)
  }

  /** Yuriful stops and tidies up: the running mark goes. */
  close(): void {
    this.running.release()
  }

  /** As if the process died: the mark stays on disk, and no longer counts. */
  abandon(): void {
    this.running.abandon()
  }

  /** Settles once the work already queued (a save under way, on any board) has finished. */
  async idle(): Promise<void> {
    await Promise.all([this.newQueue, ...[...this.slots.values()].map((s) => s.queue)].map((q) => q.then(() => {})))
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

  private async step(step: SaveStep): Promise<void> {
    await this.opts.onStep?.(step)
  }

  // ----- reading a board ------------------------------------------------------------------------

  private get waitMs(): number {
    return this.opts.busyWaitMs ?? 2000
  }

  /** The board file as it is now. Parsed, and checked against its history, only when its bytes changed. */
  private async refresh(slot: Slot): Promise<Current | Held> {
    const target = path.join(this.boards, slot.file)
    const bytes = this.isListed(slot.file) ? await readWaiting(target, this.waitMs) : null
    if (bytes === 'busy') return { kind: 'busy' }
    if (!bytes) return (slot.cur = { kind: 'none' })
    const rev = sha256(bytes)
    if (slot.cur.kind === 'file' && slot.cur.rev === rev) return slot.cur
    const text = bytes.toString('utf8')
    const read = readBoardFile(text)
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
    this.index = { ...this.index, [key]: { id, file } }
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
    if (this.append(hist, { at: Date.now(), author, rev, ops }, board)) this.writeCopy(hist, text)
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

  // ----- answers ----------------------------------------------------------------------------------

  /** What this vault is. It names no board: the list does (B40). */
  info(): Promise<VaultInfo> {
    return Promise.resolve({ format: VAULT_API_FORMAT, folder: this.name, device: this.device })
  }

  /**
   * B8 to B10: every board file, most recently written first, two of one time in name order. Reads
   * each file once, waiting for none (a held one is `busy`), and writes nothing, so a board this
   * computer has never opened gains no history by being listed.
   */
  list(): Promise<BoardList> {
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
        rows.push({ file, id: null, title: null, changed, state: 'busy' })
        continue
      }
      if (!bytes) continue
      const read = readBoardFile(bytes.toString('utf8'))
      rows.push(read.ok ? { file, id: read.meta.id, title: read.board.title, changed, state: 'ok' } : { file, id: null, title: null, changed, state: read.reason })
    }
    rows.sort((a, b) => b.changed - a.changed || byName(a.file, b.file))
    return Promise.resolve({ boards: rows, deleted: [] })
  }

  /** Rules 24 and 25 for the board file `file`: the board and where its images are. Writes nothing but the history line of rule 21. */
  load(file: string): Promise<LoadAnswer> {
    const slot = this.slot(file)
    return this.serial(slot, async () => {
      const cur = await this.refresh(slot)
      if (cur.kind === 'none') return { state: 'gone', device: this.device }
      if (cur.kind === 'busy') return { state: 'busy', device: this.device, file }
      if (!cur.read.ok) return { state: cur.read.reason, device: this.device, detail: cur.read.detail }
      const found = findImageFiles(referencedAssetIds(cur.read.board.objects), listNames(this.assets))
      return { state: 'ok', device: this.device, file, rev: cur.rev, text: cur.text, images: [...found] }
    })
  }

  /** The bytes of an image file, when `file` is one of the files in `assets/`. */
  readImage(file: string): Buffer | null {
    if (!listNames(this.assets).includes(file) || file.startsWith('.')) return null
    return readOrNull(path.join(this.assets, file))
  }

  /** This computer's history of the board file `file`, once the requests to it already queued have finished. Writes nothing. */
  history(file: string): Promise<HistoryLine[]> {
    return this.serial(this.slot(file), async () => readHistory(this.folder, this.device, file))
  }

  /** The refusal when the board stored is neither `base` nor one of `mine`, else null. */
  private mismatch(slot: Slot, cur: Current, base: string | null, mine: readonly string[]): SaveAnswer | null {
    if (cur.kind === 'file' && !cur.read.ok && cur.read.reason === 'newer') return { ok: false, error: 'newer', detail: cur.read.detail }
    const rev = cur.kind === 'file' ? cur.rev : null
    if (base === rev || (rev !== null && mine.includes(rev))) return null
    const hist = slot.hist
    const ours = rev !== null && rev === hist?.last && hist.lastAuthor?.kind !== 'unrecorded' && !(hist.lastAuthor?.kind === 'person' && hist.lastAuthor.device !== this.device)
    return { ok: false, error: 'conflict', outside: !ours }
  }

  /** A board file that is not in `boards/`: moved or removed outside Yuriful (rules 34 and 35), whatever the request expected. */
  private static readonly GONE = { ok: false, error: 'conflict', outside: true } as const

  /**
   * Rule 15: a new image, written before the save that names it, for the board file `board` or for a
   * new board (`new`, with `base: null`). The whole id in a file's name decides whose file it is
   * (rule 12). Rule 13: an image whose file is already there is not written again, and the picture the
   * vault holds stands. An image that cannot have a file of its own is refused with a reason and
   * nothing is written: an id with no letter or digit, an id with the letters and digits of another
   * image of the board being saved, an id two files already hold, or a name the file system will not take.
   */
  putImage(asset: { id: string; name: string; type: string; bytes: Uint8Array }, upload: Pick<ImageUpload, 'base' | 'mine' | 'ids'>, board: string): Promise<ImageAnswer> {
    if (board === NEW_BOARD) {
      if (upload.base !== null) return Promise.resolve({ ok: false, error: 'bad-request', detail: 'An image for a new board expects no board (base: null).' })
      return this.serialNew(async () => this.writeImage(asset, upload))
    }
    const slot = this.slot(board)
    return this.serial(slot, async (): Promise<ImageAnswer> => {
      const cur = await this.refresh(slot)
      if (cur.kind === 'busy') return { ok: false, error: 'busy', file: board }
      if (cur.kind === 'none') return Vault.GONE
      const refused = this.mismatch(slot, cur, upload.base, upload.mine ?? [])
      if (refused) return refused as ImageAnswer
      return this.writeImage(asset, upload)
    })
  }

  private async writeImage(asset: { id: string; name: string; type: string; bytes: Uint8Array }, upload: Pick<ImageUpload, 'ids'>): Promise<ImageAnswer> {
    const unstorable = (detail: string): ImageAnswer => ({ ok: false, error: 'unstorable', detail })
    const reduced = reducedId(asset.id)
    if (reduced === '') return unstorable(`The image ${asset.name} has an id with no letter or digit, so it cannot have a file name.`)
    if (upload.ids.some((id) => typeof id === 'string' && id !== asset.id && reducedId(id) === reduced)) {
      return unstorable(`The image ${asset.name} has the same letters and digits in its id as another image on the board.`)
    }
    const names = listNames(this.assets)
    const held = findImageFile(asset.id, names)
    if (held) return { ok: true, file: held } // sent before: by a save that did not finish, for another board, or from another computer
    if (names.some((name) => idPartOf(name) === reduced)) return unstorable(`Two files in assets hold the id of the image ${asset.name}.`)
    const file = imageFileName(asset)
    let temp: string
    try {
      this.makeFolder(this.assets)
      temp = this.writeTemp(this.assets, asset.bytes)
    } catch (e) {
      if (e instanceof CannotWriteError) return this.cannotWrite(e)
      throw e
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
    await this.step('image')
    return { ok: true, file }
  }

  /**
   * Rules 14 to 22: a save to the board file `board`, taken alone among the requests to that board.
   * `new` (B4) creates a board file named from the title, with `base: null`; when a file already holds
   * the id of the board sent (B4a, a first save whose answer was lost), it is a save to that file.
   */
  save(board: string, req: SaveRequest): Promise<SaveAnswer> {
    if (board !== NEW_BOARD) {
      const slot = this.slot(board)
      return this.serial(slot, () => this.saveNow(slot, req))
    }
    if (req.base !== null) return Promise.resolve({ ok: false, error: 'bad-request', detail: 'A new board is saved expecting no board (base: null).' })
    return this.serialNew(async () => {
      const id = typeof req.text === 'string' ? idInText(req.text) : null
      const held = id === null ? null : this.fileHolding(id)
      if (held === null) return this.saveNow(null, req)
      const slot = this.slot(held)
      return this.serial(slot, () => this.saveNow(slot, req))
    })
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

  /** A save, to the board of `slot`, or to a new board file when `slot` is null. */
  private async saveNow(slot: Slot | null, req: SaveRequest): Promise<SaveAnswer> {
    const bad = (detail: string): SaveAnswer => ({ ok: false, error: 'bad-request', detail })
    const mine = Array.isArray(req.mine) ? req.mine.filter(isRev) : []
    if ((req.base !== null && typeof req.base !== 'string') || !isRev(req.rev)) return bad('A save names the revision it expects as a SHA-256 hash.')
    if (req.text === undefined && req.ops === undefined) return bad('A save carries the board or what changed.')
    if ((req.text !== undefined && typeof req.text !== 'string') || (req.ops !== undefined && !Array.isArray(req.ops))) return bad('A save is not in the form Yuriful sends.')

    // Rule 14: refused, with nothing written, unless the board stored is the one the save was made against.
    const cur: Current | Held = slot ? await this.refresh(slot) : { kind: 'none' }
    if (cur.kind === 'busy') return { ok: false, error: 'busy', file: slot!.file }
    if (slot && cur.kind === 'none') return Vault.GONE
    if (slot && cur.kind === 'file') {
      const refused = this.mismatch(slot, cur, req.base, mine)
      if (refused) return refused
      if (cur.rev === req.rev) return { ok: true, rev: cur.rev, file: slot.file } // already there (rule 19)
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
      const written = applied && fromBase ? writeBoardFile(applied, { id: fromBase.meta.id, savedBy: this.device }) : null
      const read = written !== null && sha256(written) === req.rev ? readBoardFile(written) : null
      if (!read?.ok || written === null) return { ok: false, error: 'need-board' }
      ;({ board, meta } = read)
      text = written
    }

    // Rule 15: every image the board names is already in the vault, or nothing is written.
    const found = findImageFiles(referencedAssetIds(board.objects), listNames(this.assets))
    const missing = [...found].filter(([, file]) => file === null).map(([id]) => id)
    if (missing.length > 0) return { ok: false, error: 'missing', ids: missing }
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
        const there = this.slot(arrived)
        return this.serial(there, async () => {
          const now = await this.refresh(there)
          return (now.kind === 'file' ? this.mismatch(there, now, null, mine) : null) ?? { ok: false, error: 'conflict', outside: true }
        })
      }
      // B4: a new board file, named from the title (rule 11), only where no file is: a name taken
      // since the folder was read is passed over for the next free one.
      let file: string | null = null
      for (let tries = 0; file === null && tries < 20; tries++) {
        const name = boardFileName(board.title, new Set(listNames(this.boards)))
        try {
          if (writingIn(this.boards, () => placeNew(temp, path.join(this.boards, name)))) file = name
        } catch (e) {
          if (!(e instanceof CannotWriteError)) throw e
          removeQuietly(temp)
          return this.cannotWrite(e)
        }
      }
      if (file === null) {
        removeQuietly(temp)
        return { ok: false, error: 'unstorable', detail: `No free name for the board ${board.title} in boards.` }
      }
      target = this.slot(file)
    }
    flushDir(this.boards)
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
    const author: EntryAuthor = req.author?.kind === 'yuriful' && req.author.why === 'import' ? { kind: 'yuriful', why: 'import' } : { kind: 'person', device: this.device }
    const at = typeof req.at === 'number' && Number.isFinite(req.at) ? req.at : Date.now()
    const recorded = ops.length > 0 && this.append(hist, { at, author, rev: req.rev, ops }, board)
    await this.step('history')
    if (recorded) this.writeCopy(hist, text)
    await this.step('answer')
    return { ok: true, rev: req.rev, file: target.file }
  }
}
