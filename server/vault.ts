/// <reference types="node" />
/**
 * A vault on disk (agent canvas, Slice 2: docs/agent-canvas-slice-2-plan.md, rules 5 to 25).
 * Node only.
 *
 *   boards/<name>.board.jsonl          the board (rule 7); this slice opens the first in name order
 *   assets/<name>-<id>.<ext>           the images, never changed or removed (rules 12 and 13)
 *   .yuriful/local/.gitignore          rule 6a
 *   .yuriful/local/<device>/           this computer's own (rule 22b; see `local.ts`), and:
 *     history/<name>.jsonl             one line per save that changed the board (rules 20 to 23)
 *     boards/<name>.board.jsonl        the board as this computer last wrote it (rule 21)
 *
 * Every request runs alone, one after another (rule 14b). The board is kept in memory between
 * requests and its file is read and hashed each time, so a change made by anything at all is seen
 * (rule 14) while an ordinary save parses nothing it does not have to (measurement M3).
 *
 * Reused, not rewritten: `writeBoardFile` and `readBoardFile` (every byte of a board file),
 * `compactOps` and `expandOps` (the small form), `diffBoards` and `applyOps` (Slice 1),
 * `boardFileName`, `imageFileName`, `imageIdPart` and `findImageFiles` (every file name).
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
import { boardFileName, findImageFile, findImageFiles, idPartOf, imageFileName, imageIdPart } from '../src/model/vaultNames.ts'
import type { EntryAuthor } from '../src/persistence/boardStore.ts'
import type { HistoryLine, ImageAnswer, ImageUpload, LoadAnswer, SaveAnswer, SaveRequest, VaultInfo } from '../src/persistence/vaultApi.ts'
import { VAULT_API_FORMAT } from '../src/persistence/vaultApi.ts'
import { appendFlushed, flushDir, isHeld, listNames, placeNew, readOrNull, readWaiting, removeStrayTemps, replaceWithRetry, tempPath, writeFlushed } from './files.ts'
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

type Current = { kind: 'none' } | { kind: 'file'; file: string; rev: string; text: string; read: ReadBoardFile }
/** The board file could not be read: another program held it for the whole wait (rule 24). */
type Held = { kind: 'busy'; file: string }

/** This computer's history of one board file. `end` is the board it ends on, worked out when first needed. */
interface History {
  file: string
  path: string
  copy: string
  last: string | null
  lastAuthor: EntryAuthor | null
  end: BoardState | null
}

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

const firstBoardFile = (boardsDir: string): string | undefined =>
  listNames(boardsDir)
    .filter((n) => n.endsWith(BOARD_EXT) && !n.startsWith('.'))
    .sort(byName)[0]

const historyPathOf = (local: string, boardFile: string) => path.join(local, 'history', `${boardFile.slice(0, -BOARD_EXT.length)}.jsonl`)

/** This computer's history of a board (the first in `boards/` when none is named), read without a running server. */
export function readHistory(folder: string, device: string, boardFile?: string): HistoryLine[] {
  const file = boardFile ?? firstBoardFile(path.join(folder, 'boards'))
  return file ? replay(historyPathOf(path.join(folder, '.yuriful', 'local', deviceName(device)), file)).lines : []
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
  private queue: Promise<unknown> = Promise.resolve()
  private cur: Current = { kind: 'none' }
  private hist: History | null = null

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
  }

  /**
   * Opens a folder as a vault (rules 2, 5, 6 and 22b) and settles what a stop left behind (the grid
   * "A save cut short"): its stray temporary files are removed, a board the history does not end on
   * is recorded, and its own copy of the board is refreshed.
   */
  static async open(folder: string, opts: VaultOptions = {}): Promise<Vault> {
    const root = path.resolve(folder)
    const refused = vaultRefusal(root, opts.init)
    if (refused) throw refused
    fs.mkdirSync(root, { recursive: true }) // rule 2: a folder that does not exist is created
    const device = deviceName(opts.device)
    fs.mkdirSync(path.join(root, 'boards'), { recursive: true })
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
    const { dir, token } = openLocal(root, device)
    const running = await markRunning(dir, path.basename(root))
    try {
      for (const d of [path.join(root, 'boards'), path.join(root, 'assets'), path.join(dir, 'boards')]) removeStrayTemps(d, device)
      const vault = new Vault(root, device, token, dir, running, opts)
      await vault.serial(async () => vault.refresh()) // a held board file is settled at the first request that can read it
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

  /** Settles once the work already queued (a save under way) has finished. */
  idle(): Promise<void> {
    return this.queue.then(() => {})
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => {})
    return run
  }

  private async step(step: SaveStep): Promise<void> {
    await this.opts.onStep?.(step)
  }

  // ----- reading the board ----------------------------------------------------------------------

  private get waitMs(): number {
    return this.opts.busyWaitMs ?? 2000
  }

  /** The board file as it is now. Parsed, and checked against the history, only when its bytes changed. */
  private async refresh(): Promise<Current | Held> {
    const file = firstBoardFile(this.boards)
    const bytes = file ? await readWaiting(path.join(this.boards, file), this.waitMs) : null
    if (bytes === 'busy') return { kind: 'busy', file: file! }
    if (!file || !bytes) return (this.cur = { kind: 'none' })
    const rev = sha256(bytes)
    if (this.cur.kind === 'file' && this.cur.file === file && this.cur.rev === rev) return this.cur
    const text = bytes.toString('utf8')
    const read = readBoardFile(text)
    this.cur = { kind: 'file', file, rev, text, read }
    if (this.hist?.file !== file) this.hist = this.openHistory(file)
    if (read.ok) this.reconcile(this.hist, read.board, read.meta, rev, text)
    return this.cur
  }

  private openHistory(file: string): History {
    const historyPath = historyPathOf(this.local, file)
    const raw = lastLine(historyPath)
    const line = raw === null ? null : parseLine(raw)
    if (raw !== null && !line) this.setAside(historyPath)
    return { file, path: historyPath, copy: path.join(this.local, 'boards', file), last: line?.rev ?? null, lastAuthor: line?.author ?? null, end: line ? null : EMPTY_BOARD }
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
      console.error(`Yuriful could not write the history of ${hist.file}:`, e)
      Object.assign(hist, this.openHistory(hist.file)) // a line cut short is removed before the next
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

  // ----- answers ----------------------------------------------------------------------------------

  info(): Promise<VaultInfo> {
    return this.serial(async () => {
      const cur = await this.refresh()
      return {
        format: VAULT_API_FORMAT,
        folder: this.name,
        device: this.device,
        board:
          cur.kind === 'none' ? null
          : cur.kind === 'busy' ? { file: cur.file, rev: null, id: null, state: 'busy' }
          : { file: cur.file, rev: cur.rev, id: cur.read.ok ? cur.read.meta.id : null, state: cur.read.ok ? 'ok' : cur.read.reason },
      }
    })
  }

  /** Rules 24 and 25: the board and where its images are. Writes nothing but the history line of rule 21. */
  load(): Promise<LoadAnswer> {
    return this.serial(async () => {
      const cur = await this.refresh()
      if (cur.kind === 'none') return { state: 'empty', device: this.device }
      if (cur.kind === 'busy') return { state: 'busy', device: this.device, file: cur.file }
      if (!cur.read.ok) return { state: cur.read.reason, device: this.device, detail: cur.read.detail }
      const found = findImageFiles(referencedAssetIds(cur.read.board.objects), listNames(this.assets))
      return { state: 'ok', device: this.device, file: cur.file, rev: cur.rev, text: cur.text, images: [...found] }
    })
  }

  /** The bytes of an image file, when `file` is one of the files in `assets/`. */
  readImage(file: string): Buffer | null {
    if (!listNames(this.assets).includes(file) || file.startsWith('.')) return null
    return readOrNull(path.join(this.assets, file))
  }

  history(boardFile?: string): Promise<HistoryLine[]> {
    return this.serial(async () => {
      const file = boardFile ?? firstBoardFile(this.boards)
      return file ? replay(historyPathOf(this.local, file)).lines : []
    })
  }

  /** The refusal when the board stored is neither `base` nor one of `mine`, else null. */
  private mismatch(cur: Current, base: string | null, mine: readonly string[]): SaveAnswer | null {
    if (cur.kind === 'file' && !cur.read.ok && cur.read.reason === 'newer') return { ok: false, error: 'newer', detail: cur.read.detail }
    const rev = cur.kind === 'file' ? cur.rev : null
    if (base === rev || (rev !== null && mine.includes(rev))) return null
    const ours = rev !== null && rev === this.hist?.last && this.hist.lastAuthor?.kind !== 'unrecorded' && !(this.hist.lastAuthor?.kind === 'person' && this.hist.lastAuthor.device !== this.device)
    return { ok: false, error: 'conflict', outside: rev !== null && !ours }
  }

  /**
   * Rule 15: a new image, written before the save that names it. Rule 13: an image already held
   * is never written again. A file name holds only the beginning of an id, so a file that fits this
   * id may be another image's; it is taken as this image's only when no image of the board stored
   * owns it, no other image being saved fits it, and its name holds the whole id or its bytes are
   * the ones sent. Otherwise the
   * image gets a file of its own whose name tells it from every other.
   */
  putImage(asset: { id: string; name: string; type: string; bytes: Uint8Array }, upload: Pick<ImageUpload, 'base' | 'mine' | 'ids'>): Promise<ImageAnswer> {
    return this.serial(async (): Promise<ImageAnswer> => {
      const cur = await this.refresh()
      if (cur.kind === 'busy') return { ok: false, error: 'busy', file: cur.file }
      const refused = this.mismatch(cur, upload.base, upload.mine ?? [])
      if (refused) return refused as ImageAnswer
      const names = listNames(this.assets)
      // The files the board stored loads its images from belong to those images.
      const storedIds = cur.kind === 'file' && cur.read.ok ? [...referencedAssetIds(cur.read.board.objects)] : []
      const owned = findImageFiles(storedIds, names)
      const own = owned.get(asset.id)
      if (own) return { ok: true, file: own }
      const boardIds = [...new Set([...upload.ids, ...storedIds])].filter((id) => typeof id === 'string' && id !== asset.id)
      const fits = findImageFile(asset.id, names)
      const ownedByOther = new Set([...owned].filter(([id, file]) => id !== asset.id && file !== null).map(([, file]) => file))
      // A name that holds the whole id is this image's for certain; one that holds its beginning is when its bytes are these.
      const whole = fits !== null && idPartOf(fits) === asset.id.replace(/[^\p{L}\p{N}]/gu, '')
      if (fits && !ownedByOther.has(fits) && !boardIds.some((id) => findImageFile(id, names) === fits) && (whole || readOrNull(path.join(this.assets, fits))?.equals(asset.bytes))) {
        return { ok: true, file: fits } // sent before, by a save that did not finish or from another computer
      }
      const idPart = imageIdPart(asset.id, names, boardIds)
      const file = idPart === null ? null : imageFileName(asset, idPart)
      const before = findImageFiles(boardIds, names)
      const after = file === null ? null : findImageFiles([asset.id, ...boardIds], [...names, file])
      if (!file || !after || after.get(asset.id) !== file || boardIds.some((id) => after.get(id) !== before.get(id))) {
        return { ok: false, error: 'unstorable', detail: `The image ${asset.name} cannot be given a file name that tells it from the others.` }
      }
      const temp = tempPath(this.assets, this.device)
      writeFlushed(temp, asset.bytes)
      if (!placeNew(temp, path.join(this.assets, file))) {
        fs.rmSync(temp, { force: true })
        return { ok: false, error: 'unstorable', detail: `${file} is already taken in assets.` }
      }
      flushDir(this.assets)
      await this.step('image')
      return { ok: true, file }
    })
  }

  /** Rules 14 to 22: a save, taken alone. */
  save(req: SaveRequest): Promise<SaveAnswer> {
    return this.serial(() => this.saveNow(req))
  }

  private async saveNow(req: SaveRequest): Promise<SaveAnswer> {
    const bad = (detail: string): SaveAnswer => ({ ok: false, error: 'bad-request', detail })
    const mine = Array.isArray(req.mine) ? req.mine.filter(isRev) : []
    if ((req.base !== null && typeof req.base !== 'string') || !isRev(req.rev)) return bad('A save names the revision it expects as a SHA-256 hash.')
    if (req.text === undefined && req.ops === undefined) return bad('A save carries the board or what changed.')
    if ((req.text !== undefined && typeof req.text !== 'string') || (req.ops !== undefined && !Array.isArray(req.ops))) return bad('A save is not in the form Yuriful sends.')

    // Rule 14: refused, with nothing written, unless the board stored is the one the save was made against.
    const cur = await this.refresh()
    if (cur.kind === 'busy') return { ok: false, error: 'busy', file: cur.file }
    const refused = this.mismatch(cur, req.base, mine)
    if (refused) return refused
    if (cur.kind === 'file' && cur.rev === req.rev) return { ok: true, rev: cur.rev, file: cur.file } // already there (rule 19)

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
    const temp = tempPath(this.boards, this.device)
    writeFlushed(temp, text)
    await this.step('temp')
    let file: string
    // Rule 14 again, just before the move and before every retry of it: a board that arrived since
    // the check (a sync tool holding the file while it writes another computer's version) is never
    // replaced. The save is refused as a conflict and the board that arrived is recorded.
    const changed = async (): Promise<SaveAnswer> => {
      fs.rmSync(temp, { force: true })
      const now = await this.refresh()
      return (now.kind === 'busy' ? null : this.mismatch(now, req.base, mine)) ?? { ok: false, error: 'conflict', outside: true }
    }
    if (cur.kind === 'file') {
      file = cur.file
      const target = path.join(this.boards, file)
      const unchanged = (): boolean | null => {
        try {
          const bytes = readOrNull(target)
          return bytes !== null && sha256(bytes) === cur.rev
        } catch (e) {
          if (isHeld(e)) return null
          throw e
        }
      }
      const moved = await replaceWithRetry(temp, target, this.waitMs, unchanged)
      if (moved === 'changed') return changed()
      if (moved === 'busy') {
        fs.rmSync(temp, { force: true })
        return { ok: false, error: 'busy', file }
      }
    } else {
      // A board file is created only where none is: one that appeared since the check is not passed over.
      if (firstBoardFile(this.boards) !== undefined) return changed()
      file = boardFileName(board.title, new Set(listNames(this.boards)))
      if (!placeNew(temp, path.join(this.boards, file))) return changed()
    }
    flushDir(this.boards)
    const hist = this.hist?.file === file ? this.hist : (this.hist = this.openHistory(file))
    const end = this.endOf(hist)
    this.cur = { kind: 'file', file, rev: req.rev, text, read: { ok: true, board, meta } }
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
    return { ok: true, rev: req.rev, file }
  }
}
