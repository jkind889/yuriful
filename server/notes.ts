/// <reference types="node" />
/**
 * Server-side vault note storage (Agent Canvas Slice 5, Step 5c-core; rules N12–N13, T1, T7–T10,
 * Spike 1 Q5). Pure Node module: owns `<vault>/notes/` and `.yuriful/local/<device>/note-bin/`.
 */
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { noteRename } from '../src/model/wikiIndex.ts'
import { rewriteWikiMarkdown, type WikiRename } from '../src/model/wikiLinks.ts'
import { suggestNoteName } from '../src/model/notes/noteNames.ts'
import { foldCase } from '../src/model/vaultNames.ts'
import type { CannotWriteAnswer } from '../src/persistence/vaultApi.ts'
import {
  asCannotWrite, CannotWriteError, errorCode, flushDir, isHeld, listNames, moveWithRetry,
  placeNew, readOrNull, readWaiting, replaceWithRetry, tempPath, writeFlushed, writingIn,
} from './files.ts'
import { deviceName } from './local.ts'

const NOTE_EXT = '.md'
const DEFAULT_BUSY_WAIT_MS = 2000
const BIN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const FIRST_LINE_PROBE_BYTES = 4096
const FIRST_LINE_MAX_CHARS = 120
const FORBIDDEN_CHARS = /[<>:"/\\|?*\p{Cc}]/u
const CONTROL_CHARS = /\p{Cc}/u
const RESERVED_WIN_NAME = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i
const URL_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

const SAFE_IMAGE_MIMES = new Map<string, string>([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.avif', 'image/avif'],
])

export interface NoteSummary { path: string; firstLine: string; modifiedAt: number; size: number }
export interface BinnedNoteSummary { id: string; path: string; deletedAt: number }
export interface NoteListResult { notes: NoteSummary[]; deleted: BinnedNoteSummary[] }
export interface CreateNoteInput { name: string; content: string; unique?: boolean }
export interface WalkedNoteFile { rel: string; abs: string; real: string; stat: fs.Stats }
export type BadPathError = { ok: false; error: 'bad-path'; detail: string }
export type NotePathCheck = { ok: true; path: string } | BadPathError
export type ReadNoteResult =
  | { ok: true; path: string; content: string; revision: string; size: number; modifiedAt: number }
  | BadPathError | { ok: false; error: 'not-found' | 'busy'; path: string }
export type CreateNoteResult =
  | { ok: true; path: string; revision: string; modifiedAt: number; size: number }
  | BadPathError | { ok: false; error: 'exists'; path: string } | CannotWriteAnswer
export type SaveNoteResult =
  | { ok: true; path: string; revision: string; modifiedAt: number; size: number }
  | BadPathError | { ok: false; error: 'not-found' | 'busy'; path: string }
  | { ok: false; error: 'conflict'; path: string; content: string; revision: string } | CannotWriteAnswer
export type RenameNoteResult =
  | { ok: true; from: string; to: string }
  | BadPathError
  | { ok: false; error: 'not-found' | 'exists' | 'busy'; path: string; message?: string }
  | (CannotWriteAnswer & { message?: string })
export type BoardsUpdateResult =
  | void
  | { ok: true }
  | { ok: false; error: 'busy'; message?: string }
  | { ok: false; error: 'cannot-write'; reason?: CannotWriteAnswer['reason']; place?: string; code?: string; message?: string }
export type DeleteNoteResult =
  | { ok: true; binId: string; path: string }
  | BadPathError | { ok: false; error: 'not-found' | 'busy'; path: string } | CannotWriteAnswer
export type RestoreNoteResult =
  | { ok: true; path: string; binId: string }
  | BadPathError | { ok: false; error: 'not-found' | 'busy'; binId: string } | CannotWriteAnswer
export type ResolveVaultImageResult =
  | { ok: true; fullPath: string; mimeType: string }
  | { ok: false; reason: 'bad-path' | 'not-found' | 'unsupported-type' }
export type OwnWriteListener = (relPath: string, sha256: string | null | undefined) => void

export interface NoteStoreOptions {
  folder: string
  device?: string
  busyWaitMs?: number
  now?: () => number
  onOwnWrite?: OwnWriteListener
}

interface BinMetadata { id: string; originalPath: string; deletedAt: number }

/** SHA-256 hex digest of a note's exact UTF-8 bytes. */
export const noteRevision = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')

const badPath = (detail: string): BadPathError => ({ ok: false, error: 'bad-path', detail })
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const isReservedName = (seg: string): boolean => RESERVED_WIN_NAME.test((seg.split('.')[0] ?? '').trimEnd())
const isEscapeRelative = (rel: string): boolean => rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || path.isAbsolute(rel)
export const realpathNative = (p: string): string => (typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p))

export function isStrictlyInside(target: string, root: string): boolean {
  const rel = path.relative(root, target)
  return rel !== '' && !isEscapeRelative(rel)
}

function validateSegment(seg: string): string | null {
  if (seg === '' || seg === '.' || seg === '..') return 'Path contains an empty or traversal segment.'
  if (seg.startsWith('.')) return 'Hidden dot-prefixed segments are not allowed.'
  if (FORBIDDEN_CHARS.test(seg)) return 'Path contains characters that are not allowed in file names.'
  if (/[. ]$/.test(seg)) return 'Path segments cannot end in a dot or space.'
  if (isReservedName(seg)) return 'Path uses a Windows-reserved device name.'
  return null
}

/** Validates and normalizes a vault-note relative path under `notes/` (N12). */
export function normalizeNotePath(rawPath: string): NotePathCheck {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return badPath('Note path is empty.')
  if (CONTROL_CHARS.test(rawPath)) return badPath('Note path contains control characters.')
  if (rawPath.includes('\\')) return badPath('Backslashes are not allowed in note paths.')
  if (rawPath.startsWith('/') || rawPath.endsWith('/')) return badPath('Note path must be relative to notes/.')
  if (/^[a-zA-Z]:/.test(rawPath)) return badPath('Drive-letter paths are not allowed.')

  const segments = rawPath.split('/')
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!
    const err = validateSegment(seg)
    if (err !== null) return badPath(err)
    if (i === segments.length - 1) {
      if (!/\.md$/i.test(seg)) return badPath('Note path must end in .md.')
      const stem = seg.slice(0, -NOTE_EXT.length)
      if (stem === '' || /[. ]$/.test(stem) || isReservedName(stem)) return badPath('Note file name stem is invalid.')
    }
  }
  return { ok: true, path: segments.join('/') }
}

/** Recursively walks `.md` files inside `realNotes`, skipping hidden entries and escaping symlinks. */
export function walkSafeNotesDir(realNotes: string): WalkedNoteFile[] {
  const out: WalkedNoteFile[] = []
  const visited = new Set<string>([realNotes])
  const walk = (dir: string, prefix: string): void => {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const abs = path.join(dir, entry.name)
      let real: string
      let stat: fs.Stats
      try {
        real = realpathNative(abs)
        if (!isStrictlyInside(real, realNotes)) continue
        stat = fs.statSync(real)
      } catch { continue }
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (stat.isDirectory()) {
        if (!visited.has(real)) { visited.add(real); walk(abs, rel) }
      } else if (stat.isFile() && /\.md$/i.test(entry.name)) {
        out.push({ rel, abs, real, stat })
      }
    }
  }
  walk(realNotes, '')
  return out
}

/** The largest note file read for its words outside the canvas (T11 readings and `find`): larger ones are left out. */
export const NOTE_READ_LIMIT = 256 * 1024

/**
 * How two note paths are compared: whatever the case where the disk ignores case (Windows and macOS),
 * exactly elsewhere. A board's `noteFile` and a file in `notes/` are the same note when their keys meet.
 */
export const noteKey = (relPath: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? foldCase(relPath) : relPath)

/** The real path of `<folder>/notes` when it is a folder inside the vault folder, else null. Never throws. */
export function realNotesFolder(folder: string): string | null {
  try {
    const root = path.resolve(folder)
    const realVault = realpathNative(root)
    const real = realpathNative(path.join(root, 'notes'))
    return isStrictlyInside(real, realVault) && fs.statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

/**
 * The words of `notes/<relPath>` as they are on disk now, read once: null when the path is not a
 * note's, the file is missing, held, not a file, reached through a link leaving `notes/`, or larger
 * than `maxBytes`. `realNotes` is what `realNotesFolder` gives. Writes nothing and never throws.
 */
export function readSafeNoteFile(realNotes: string, relPath: string, maxBytes = NOTE_READ_LIMIT): string | null {
  const check = normalizeNotePath(relPath)
  if (!check.ok) return null
  try {
    const abs = path.resolve(realNotes, ...check.path.split('/'))
    if (!isStrictlyInside(abs, realNotes)) return null
    const real = realpathNative(abs)
    if (!isStrictlyInside(real, realNotes)) return null
    const stat = fs.statSync(real)
    if (!stat.isFile() || stat.size > maxBytes) return null
    const bytes = fs.readFileSync(real)
    return bytes.byteLength > maxBytes ? null : bytes.toString('utf8')
  } catch {
    return null
  }
}

const validateBinId = (binId: string): string | null =>
  typeof binId !== 'string' || binId === '' || binId.includes('/') || binId.includes('\\') || binId.includes('..') || binId.startsWith('.') || FORBIDDEN_CHARS.test(binId)
    ? 'Bin id is invalid.'
    : null

function binTime(ms: number): string {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T${two(d.getUTCHours())}-${two(d.getUTCMinutes())}-${two(d.getUTCSeconds())}Z`
}

const removeQuietly = (file: string): void => { try { fs.rmSync(file, { force: true }) } catch { /* ignored */ } }

function readFirstLine(absPath: string): string {
  let fd: number | undefined
  try {
    fd = fs.openSync(absPath, 'r')
    const buf = Buffer.allocUnsafe(FIRST_LINE_PROBE_BYTES)
    const text = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8')
    for (const raw of text.split(/\r\n|\r|\n/)) {
      const cleaned = raw.trim().replace(/^#{1,6}[ \t]+/, '').trim()
      if (cleaned !== '') return cleaned.slice(0, FIRST_LINE_MAX_CHARS)
    }
    return ''
  } catch { return '' } finally { if (fd !== undefined) fs.closeSync(fd) }
}

function hasHiddenRelativeSegment(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  if (rel === '' || isEscapeRelative(rel)) return true
  return rel.split(path.sep).filter((p) => p !== '').some((seg) => seg.startsWith('.') || foldCase(seg) === '.yuriful')
}

function nextUniqueFileName(stem: string, existingNames: readonly string[]): string {
  const used = new Set(existingNames.map(foldCase))
  for (let n = 1; ; n++) {
    const candidate = `${n === 1 ? stem : `${stem} ${n}`}${NOTE_EXT}`
    if (!used.has(foldCase(candidate))) return candidate
  }
}

export class NoteStore {
  readonly folder: string
  readonly notesDir: string
  readonly device: string
  readonly binDir: string
  private readonly name: string
  private readonly waitMs: number
  private readonly now: () => number
  private readonly ownWriteListeners = new Set<OwnWriteListener>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(opts: NoteStoreOptions) {
    this.folder = path.resolve(opts.folder)
    this.name = path.basename(this.folder)
    this.notesDir = path.join(this.folder, 'notes')
    this.device = deviceName(opts.device)
    this.binDir = path.join(this.folder, '.yuriful', 'local', this.device, 'note-bin')
    this.waitMs = opts.busyWaitMs ?? DEFAULT_BUSY_WAIT_MS
    this.now = opts.now ?? (() => Date.now())
    if (opts.onOwnWrite) this.ownWriteListeners.add(opts.onOwnWrite)
  }

  onOwnWrite(listener: OwnWriteListener): () => void {
    this.ownWriteListeners.add(listener)
    return () => { this.ownWriteListeners.delete(listener) }
  }

  recordOwnWrite(relPath: string, sha256: string | null): void {
    const normalized = relPath.split('\\').join('/')
    for (const listener of this.ownWriteListeners) listener(normalized, sha256)
  }

  clearOwnWrite(relPath: string): void {
    const normalized = relPath.split('\\').join('/')
    for (const listener of this.ownWriteListeners) listener(normalized, undefined)
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => {})
    return run
  }

  private catchWrite(e: unknown, dir: string): CannotWriteAnswer {
    const refused = asCannotWrite(e, dir)
    if (!(refused instanceof CannotWriteError)) throw e
    const rel = path.relative(this.folder, refused.dir).split(path.sep).filter((p) => p !== '' && p !== '.').join('/')
    return { ok: false, error: 'cannot-write', reason: refused.reason, place: rel === '' ? this.name : `${this.name}/${rel}`, code: refused.code }
  }

  private realNotesDir(): string | null | 'escape' {
    let realVault: string
    try { realVault = fs.realpathSync(this.folder) } catch { return null }
    let stat: fs.Stats
    try { stat = fs.lstatSync(this.notesDir) } catch (e) { if (errorCode(e) === 'ENOENT') return null; throw e }
    try {
      const realNotes = fs.realpathSync(this.notesDir)
      return isStrictlyInside(realNotes, realVault) && (stat.isDirectory() || fs.statSync(realNotes).isDirectory()) ? realNotes : 'escape'
    } catch { return 'escape' }
  }

  private verifyNotePath(relPath: string, mustExist: boolean): { ok: true; abs: string } | { ok: false; error: 'not-found' } | BadPathError {
    const realNotes = this.realNotesDir()
    if (realNotes === 'escape') return badPath('notes/ escapes the vault folder.')
    const segments = relPath.split('/')
    const abs = path.resolve(this.notesDir, ...segments)
    if (!isStrictlyInside(abs, this.notesDir)) return badPath('Path escapes notes/.')
    if (realNotes === null) return mustExist ? { ok: false, error: 'not-found' } : { ok: true, abs }

    let cur = this.notesDir
    for (let i = 0; i < segments.length; i++) {
      cur = path.join(cur, segments[i]!)
      let lst: fs.Stats
      try { lst = fs.lstatSync(cur) } catch (e) {
        const code = errorCode(e)
        if (code === 'ENOENT') return mustExist ? { ok: false, error: 'not-found' } : { ok: true, abs }
        if (code === 'ENOTDIR') return mustExist ? { ok: false, error: 'not-found' } : badPath('Parent path is not a directory.')
        throw e
      }
      let realCur: string
      try { realCur = fs.realpathSync(cur) } catch { return badPath('Path contains a broken symlink.') }
      if (!isStrictlyInside(realCur, realNotes)) return badPath('Path escapes notes/ through a symlink.')
      if (mustExist && i === segments.length - 1) {
        try { if (!(lst.isSymbolicLink() ? fs.statSync(realCur) : lst).isFile()) return { ok: false, error: 'not-found' } } catch { return { ok: false, error: 'not-found' } }
      }
    }
    return { ok: true, abs }
  }

  private hasRenameCollision(fromAbs: string, toAbs: string, toDir: string, toBase: string): boolean | 'not-found' | 'busy' {
    let fromStat: fs.BigIntStats
    try {
      fromStat = fs.lstatSync(fromAbs, { bigint: true })
    } catch (e) {
      if (errorCode(e) === 'ENOENT') return 'not-found'
      if (isHeld(e)) return 'busy'
      throw e
    }
    const fromIsLink = fromStat.isSymbolicLink()
    let fromReal: string | null = null
    if (!fromIsLink) {
      try { fromReal = realpathNative(fromAbs) } catch { /* handled below */ }
    }

    const isSameFile = (candidate: string): boolean | 'missing' => {
      let st: fs.BigIntStats
      try {
        st = fs.lstatSync(candidate, { bigint: true })
      } catch (e) {
        const code = errorCode(e)
        if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
        return false
      }
      // Never follow symlinks when checking file identity: renaming a symlink over its own target
      // (or over another symlink) must always count as a collision.
      if (fromIsLink || st.isSymbolicLink()) return false
      if (!st.isFile()) return false
      if (fromStat.ino === 0n || st.ino === 0n) return path.resolve(candidate) === path.resolve(fromAbs)
      if (st.dev !== fromStat.dev || st.ino !== fromStat.ino) return false
      if (fromReal === null) return false
      try { return realpathNative(candidate) === fromReal } catch { return false }
    }

    if (isSameFile(toAbs) === false) return true

    const foldedTo = foldCase(toBase)
    for (const name of listNames(toDir)) {
      if (foldCase(name) !== foldedTo) continue
      if (isSameFile(path.join(toDir, name)) === false) return true
    }
    return false
  }

  private ensureSafeDir(targetDir: string): BadPathError | CannotWriteAnswer | null {
    try { writingIn(targetDir, () => fs.mkdirSync(targetDir, { recursive: true })) } catch (e) { return this.catchWrite(e, targetDir) }
    const realNotes = this.realNotesDir()
    if (realNotes === 'escape' || realNotes === null) return badPath('notes/ escapes the vault folder.')
    const realDir = fs.realpathSync(targetDir)
    return realDir === realNotes || isStrictlyInside(realDir, realNotes) ? null : badPath('Target directory escapes notes/.')
  }

  private ensureBinDir(): CannotWriteAnswer | null {
    const localRoot = path.join(this.folder, '.yuriful', 'local')
    try {
      writingIn(this.binDir, () => {
        fs.mkdirSync(this.binDir, { recursive: true })
        const ignore = path.join(localRoot, '.gitignore')
        if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')
      })
      return null
    } catch (e) { return this.catchWrite(e, this.binDir) }
  }

  async listNotes(): Promise<NoteListResult> {
    const realNotes = this.realNotesDir()
    const notes: NoteSummary[] =
      realNotes !== null && realNotes !== 'escape'
        ? walkSafeNotesDir(realNotes).map((f) => ({ path: f.rel, firstLine: readFirstLine(f.abs), modifiedAt: f.stat.mtimeMs, size: f.stat.size }))
        : []
    notes.sort((a, b) => b.modifiedAt - a.modifiedAt || byName(a.path, b.path))
    return { notes, deleted: this.listBinnedNotes() }
  }

  private listBinnedNotes(): BinnedNoteSummary[] {
    const cutoff = this.now() - BIN_RETENTION_MS
    const deleted: BinnedNoteSummary[] = []
    for (const name of listNames(this.binDir)) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue
      const metaPath = path.join(this.binDir, name)
      const raw = readOrNull(metaPath)
      if (!raw) continue
      let meta: Partial<BinMetadata>
      try { meta = JSON.parse(raw.toString('utf8')) as Partial<BinMetadata> } catch { continue }
      if (typeof meta.id !== 'string' || typeof meta.originalPath !== 'string' || typeof meta.deletedAt !== 'number') continue
      const mdPath = path.join(this.binDir, `${meta.id}${NOTE_EXT}`)
      if (!fs.existsSync(mdPath)) continue
      if (meta.deletedAt < cutoff) { removeQuietly(mdPath); removeQuietly(metaPath); continue }
      deleted.push({ id: meta.id, path: meta.originalPath, deletedAt: meta.deletedAt })
    }
    deleted.sort((a, b) => b.deletedAt - a.deletedAt || byName(a.id, b.id))
    return deleted
  }

  async readNote(relPath: string): Promise<ReadNoteResult> {
    const check = normalizeNotePath(relPath)
    if (!check.ok) return check
    const safe = this.verifyNotePath(check.path, true)
    if (!safe.ok) return safe.error === 'bad-path' ? safe : { ok: false, error: 'not-found', path: check.path }
    const bytes = await readWaiting(safe.abs, this.waitMs)
    if (bytes === 'busy') return { ok: false, error: 'busy', path: check.path }
    if (bytes === null) return { ok: false, error: 'not-found', path: check.path }
    let modifiedAt = this.now()
    try { modifiedAt = fs.statSync(safe.abs).mtimeMs } catch { /* vanished right after read */ }
    return { ok: true, path: check.path, content: bytes.toString('utf8'), revision: noteRevision(bytes), size: bytes.byteLength, modifiedAt }
  }

  createNote(input: CreateNoteInput): Promise<CreateNoteResult> {
    return this.serial(async (): Promise<CreateNoteResult> => {
      const rawName = input.name
      if (typeof rawName !== 'string' || rawName.trim() === '') return badPath('Note name is empty.')
      if (CONTROL_CHARS.test(rawName) || rawName.includes('\\') || rawName.startsWith('/') || rawName.endsWith('/') || /^[a-zA-Z]:/.test(rawName)) {
        return badPath('Note name contains disallowed path characters.')
      }
      const parts = rawName.split('/')
      const dirSegments = parts.slice(0, -1)
      const rawLeaf = parts[parts.length - 1]!
      for (const seg of dirSegments) { const err = validateSegment(seg); if (err !== null) return badPath(err) }
      if (rawLeaf === '' || rawLeaf === '.' || rawLeaf === '..' || rawLeaf.startsWith('.')) return badPath('Note name is invalid.')
      const rawStem = rawLeaf.replace(/\.md$/i, '')
      if (rawStem.trim() === '') return badPath('Note name is empty.')

      const prefix = dirSegments.join('/')
      const makeRel = (fileName: string) => (prefix === '' ? fileName : `${prefix}/${fileName}`)
      let targetRel: string
      if (!input.unique) {
        const check = normalizeNotePath(makeRel(`${rawStem}${NOTE_EXT}`))
        if (!check.ok) return check
        targetRel = check.path
      } else targetRel = makeRel('probe.md')

      const safeTarget = this.verifyNotePath(targetRel, false)
      if (!safeTarget.ok) return safeTarget.error === 'bad-path' ? safeTarget : badPath('Invalid target path.')
      const targetDir = path.dirname(safeTarget.abs)
      const dirErr = this.ensureSafeDir(targetDir)
      if (dirErr) return dirErr

      const bytes = Buffer.from(input.content, 'utf8')
      const revision = noteRevision(bytes)
      for (let attempt = 0; attempt < 20; attempt++) {
        const existing = listNames(targetDir)
        let finalRel: string
        if (input.unique) {
          const check = normalizeNotePath(makeRel(`${suggestNoteName(rawStem, new Set(existing))}${NOTE_EXT}`))
          if (!check.ok) return check
          finalRel = check.path
        } else {
          finalRel = targetRel
          if (existing.some((n) => foldCase(n) === foldCase(path.posix.basename(finalRel)))) return { ok: false, error: 'exists', path: finalRel }
        }
        const absTarget = path.resolve(this.notesDir, ...finalRel.split('/'))
        const temp = tempPath(targetDir, this.device)
        let recorded = false
        try {
          writingIn(targetDir, () => writeFlushed(temp, bytes))
          this.recordOwnWrite(finalRel, revision)
          recorded = true
          if (!writingIn(targetDir, () => placeNew(temp, absTarget))) {
            this.clearOwnWrite(finalRel)
            removeQuietly(temp)
            if (!input.unique) return { ok: false, error: 'exists', path: finalRel }
            continue
          }
        } catch (e) {
          if (recorded) this.clearOwnWrite(finalRel)
          removeQuietly(temp)
          return this.catchWrite(e, targetDir)
        }
        flushDir(targetDir)
        return { ok: true, path: finalRel, revision, modifiedAt: fs.statSync(absTarget).mtimeMs, size: bytes.byteLength }
      }
      return { ok: false, error: 'exists', path: targetRel }
    })
  }

  saveNote(relPath: string, content: string, baseRevision: string): Promise<SaveNoteResult> {
    return this.serial(() => this.saveNoteNow(relPath, content, baseRevision))
  }

  private async saveNoteNow(relPath: string, content: string, baseRevision: string): Promise<SaveNoteResult> {
    const check = normalizeNotePath(relPath)
    if (!check.ok) return check
    const safe = this.verifyNotePath(check.path, true)
    if (!safe.ok) return safe.error === 'bad-path' ? safe : { ok: false, error: 'not-found', path: check.path }

    const currentBytes = await readWaiting(safe.abs, this.waitMs)
    if (currentBytes === 'busy') return { ok: false, error: 'busy', path: check.path }
    if (currentBytes === null) return { ok: false, error: 'not-found', path: check.path }

    const currentRev = noteRevision(currentBytes)
    if (currentRev !== baseRevision) return { ok: false, error: 'conflict', path: check.path, content: currentBytes.toString('utf8'), revision: currentRev }

    const newBytes = Buffer.from(content, 'utf8')
    const newRev = noteRevision(newBytes)
    if (newRev === currentRev) return { ok: true, path: check.path, revision: newRev, modifiedAt: fs.statSync(safe.abs).mtimeMs, size: newBytes.byteLength }

    const targetDir = path.dirname(safe.abs)
    const temp = tempPath(targetDir, this.device)
    const unchanged = (): boolean | null => {
      try { const latest = readOrNull(safe.abs); return latest !== null && noteRevision(latest) === baseRevision } catch (e) { if (isHeld(e)) return null; throw e }
    }

    let outcome: 'moved' | 'busy' | 'changed'
    let recorded = false
    try {
      writingIn(targetDir, () => writeFlushed(temp, newBytes))
      this.recordOwnWrite(check.path, newRev)
      recorded = true
      outcome = await replaceWithRetry(temp, safe.abs, this.waitMs, unchanged)
    } catch (e) {
      if (recorded) this.clearOwnWrite(check.path)
      removeQuietly(temp)
      return this.catchWrite(e, targetDir)
    }

    if (outcome === 'busy') {
      this.clearOwnWrite(check.path)
      removeQuietly(temp)
      return { ok: false, error: 'busy', path: check.path }
    }
    if (outcome === 'changed') {
      this.clearOwnWrite(check.path)
      removeQuietly(temp)
      const latest = await readWaiting(safe.abs, this.waitMs)
      if (latest === null) return { ok: false, error: 'not-found', path: check.path }
      if (latest === 'busy') return { ok: false, error: 'busy', path: check.path }
      return { ok: false, error: 'conflict', path: check.path, content: latest.toString('utf8'), revision: noteRevision(latest) }
    }
    flushDir(targetDir)
    return { ok: true, path: check.path, revision: newRev, modifiedAt: fs.statSync(safe.abs).mtimeMs, size: newBytes.byteLength }
  }

  /** X2. Keep note saves out of the board update, just as for a note rename. */
  withFrameLinks(changes: readonly WikiRename[], update: () => Promise<BoardsUpdateResult>) {
    return this.serial(() => this.withLinksNow(changes, update))
  }

  /** A failed update puts back only bytes we actually wrote, and only if nobody edited them since. */
  private async withLinksNow(changes: readonly WikiRename[], update: () => BoardsUpdateResult | Promise<BoardsUpdateResult>): Promise<BoardsUpdateResult> {
    const root = this.realNotesDir()
    if (!root || root === 'escape') return update()
    const done: { path: string; before: string; revision: string }[] = []
    let complete = false
    try {
      for (const { rel } of walkSafeNotesDir(root)) {
        const file = await this.readNote(rel)
        if (!file.ok) {
          if (file.error === 'not-found') continue
          return { ok: false, error: 'busy', message: `Could not check links in ${rel}.` }
        }
        if (!file.content.includes('[[')) continue
        const after = rewriteWikiMarkdown(file.content, changes)
        if (after === file.content) continue
        // A lossy UTF-8 decode must never be written back over the original bytes.
        if (noteRevision(file.content) !== file.revision) return { ok: false, error: 'cannot-write', message: `Save ${rel} as UTF-8 before renaming.` }
        const result = await this.saveNoteNow(rel, after, file.revision)
        if (!result.ok) {
          if (result.error === 'cannot-write') return { ...result, message: `Could not update links in ${rel}.` }
          return { ok: false, error: 'busy', message: `${rel} is open or changed while updating links.` }
        }
        done.push({ path: rel, before: file.content, revision: result.revision })
      }
      const answer = await update()
      complete = !answer || answer.ok
      return answer
    } finally {
      if (!complete) for (const file of done.reverse()) {
        const restored = await this.saveNoteNow(file.path, file.before, file.revision).catch(() => null)
        if (!restored?.ok) console.error('Yuriful could not restore the links in', file.path)
      }
    }
  }

  renameNote(
    fromPath: string,
    toPath: string,
    onBoardsUpdate?: (fromPath: string, toPath: string) => BoardsUpdateResult | Promise<BoardsUpdateResult>,
  ): Promise<RenameNoteResult> {
    return this.serial(async (): Promise<RenameNoteResult> => {
      const fromCheck = normalizeNotePath(fromPath)
      if (!fromCheck.ok) return fromCheck
      const toCheck = normalizeNotePath(toPath)
      if (!toCheck.ok) return toCheck

      const fromSafe = this.verifyNotePath(fromCheck.path, true)
      if (!fromSafe.ok) return fromSafe.error === 'bad-path' ? fromSafe : { ok: false, error: 'not-found', path: fromCheck.path }
      const toSafe = this.verifyNotePath(toCheck.path, false)
      if (!toSafe.ok) return toSafe.error === 'bad-path' ? toSafe : badPath('Invalid destination path.')
      if (fromCheck.path === toCheck.path) return { ok: true, from: fromCheck.path, to: toCheck.path }

      const toDir = path.dirname(toSafe.abs)
      const toBase = path.posix.basename(toCheck.path)
      const preCollision = this.hasRenameCollision(fromSafe.abs, toSafe.abs, toDir, toBase)
      if (preCollision === 'not-found') return { ok: false, error: 'not-found', path: fromCheck.path }
      if (preCollision === true) return { ok: false, error: 'exists', path: toCheck.path }

      const bytes = await readWaiting(fromSafe.abs, this.waitMs)
      if (bytes === 'busy') return { ok: false, error: 'busy', path: fromCheck.path }
      if (bytes === null) return { ok: false, error: 'not-found', path: fromCheck.path }

      const dirErr = this.ensureSafeDir(toDir)
      if (dirErr) return dirErr

      const rev = noteRevision(bytes)
      const clearRenameOwnWrites = (): void => {
        this.clearOwnWrite(fromCheck.path)
        this.clearOwnWrite(toCheck.path)
      }
      this.recordOwnWrite(fromCheck.path, null)
      this.recordOwnWrite(toCheck.path, rev)

      const deadline = Date.now() + this.waitMs
      for (;;) {
        const collision = this.hasRenameCollision(fromSafe.abs, toSafe.abs, toDir, toBase)
        if (collision === 'not-found') { clearRenameOwnWrites(); return { ok: false, error: 'not-found', path: fromCheck.path } }
        if (collision === true) { clearRenameOwnWrites(); return { ok: false, error: 'exists', path: toCheck.path } }
        if (collision === 'busy') {
          if (Date.now() >= deadline) { clearRenameOwnWrites(); return { ok: false, error: 'busy', path: fromCheck.path } }
          await new Promise((r) => setTimeout(r, 50))
          continue
        }
        try { fs.renameSync(fromSafe.abs, toSafe.abs); break } catch (e) {
          if (errorCode(e) === 'ENOENT') { clearRenameOwnWrites(); return { ok: false, error: 'not-found', path: fromCheck.path } }
          if (isHeld(e)) {
            if (Date.now() >= deadline) { clearRenameOwnWrites(); return { ok: false, error: 'busy', path: fromCheck.path } }
            await new Promise((r) => setTimeout(r, 50))
            continue
          }
          clearRenameOwnWrites()
          return this.catchWrite(e, toDir)
        }
      }
      const fromDir = path.dirname(fromSafe.abs)
      flushDir(fromDir)
      if (toDir !== fromDir) flushDir(toDir)

      if (onBoardsUpdate) {
        const rollbackRename = async (): Promise<void> => {
          this.recordOwnWrite(toCheck.path, null)
          this.recordOwnWrite(fromCheck.path, rev)
          const rbDeadline = Date.now() + this.waitMs
          for (;;) {
            const rbCollision = this.hasRenameCollision(toSafe.abs, fromSafe.abs, fromDir, path.basename(fromSafe.abs))
            if (rbCollision === true || rbCollision === 'not-found') {
              // Another note arrived at the old path during the hook: leave both files intact.
              clearRenameOwnWrites()
              return
            }
            if (rbCollision === 'busy') {
              if (Date.now() < rbDeadline) {
                await new Promise((r) => setTimeout(r, 50))
                continue
              }
              clearRenameOwnWrites()
              return
            }
            try {
              fs.renameSync(toSafe.abs, fromSafe.abs)
              flushDir(toDir)
              if (toDir !== fromDir) flushDir(fromDir)
              return
            } catch (rbErr) {
              if (isHeld(rbErr) && Date.now() < rbDeadline) {
                await new Promise((r) => setTimeout(r, 50))
                continue
              }
              clearRenameOwnWrites()
              return
            }
          }
        }

        let hookOutcome: BoardsUpdateResult
        try {
          hookOutcome = await this.withLinksNow([noteRename(fromCheck.path, toCheck.path)], () => onBoardsUpdate(fromCheck.path, toCheck.path))
        } catch (e) {
          await rollbackRename()
          const message = e instanceof Error ? e.message : String(e)
          if (errorCode(e) === 'EBUSY' || (e as { error?: unknown } | null)?.error === 'busy') {
            return { ok: false, error: 'busy', path: fromCheck.path, message }
          }
          const refused = asCannotWrite(e, this.folder)
          if (refused instanceof CannotWriteError) {
            return { ...this.catchWrite(refused, this.folder), message }
          }
          return { ok: false, error: 'cannot-write', reason: 'other', place: this.name, code: 'BOARD_UPDATE_FAILED', message }
        }

        if (hookOutcome && typeof hookOutcome === 'object' && hookOutcome.ok === false) {
          await rollbackRename()
          if (hookOutcome.error === 'busy') {
            return { ok: false, error: 'busy', path: fromCheck.path, ...(hookOutcome.message ? { message: hookOutcome.message } : {}) }
          }
          return {
            ok: false,
            error: 'cannot-write',
            reason: hookOutcome.reason ?? 'other',
            place: hookOutcome.place ?? this.name,
            code: hookOutcome.code ?? 'BOARD_UPDATE_FAILED',
            ...(hookOutcome.message ? { message: hookOutcome.message } : {}),
          }
        }
      }
      return { ok: true, from: fromCheck.path, to: toCheck.path }
    })
  }

  deleteNote(relPath: string): Promise<DeleteNoteResult> {
    return this.serial(async (): Promise<DeleteNoteResult> => {
      const check = normalizeNotePath(relPath)
      if (!check.ok) return check
      const safe = this.verifyNotePath(check.path, true)
      if (!safe.ok) return safe.error === 'bad-path' ? safe : { ok: false, error: 'not-found', path: check.path }
      const binErr = this.ensureBinDir()
      if (binErr) return binErr

      const deletedAt = this.now()
      const binId = `${binTime(deletedAt)}-${randomBytes(4).toString('hex')}`
      const binMdPath = path.join(this.binDir, `${binId}${NOTE_EXT}`)
      const binMetaPath = path.join(this.binDir, `${binId}.json`)

      this.recordOwnWrite(check.path, null)
      let moved: string | 'busy'
      try { moved = await moveWithRetry(safe.abs, () => binMdPath, this.waitMs) } catch (e) {
        this.clearOwnWrite(check.path)
        return errorCode(e) === 'ENOENT' ? { ok: false, error: 'not-found', path: check.path } : this.catchWrite(e, this.binDir)
      }
      if (moved === 'busy') {
        this.clearOwnWrite(check.path)
        return { ok: false, error: 'busy', path: check.path }
      }

      const meta: BinMetadata = { id: binId, originalPath: check.path, deletedAt }
      const tempMeta = tempPath(this.binDir, this.device)
      try {
        writingIn(this.binDir, () => { writeFlushed(tempMeta, `${JSON.stringify(meta)}\n`); fs.renameSync(tempMeta, binMetaPath) })
      } catch (e) {
        removeQuietly(tempMeta)
        let rollbackRev: string | null = null
        try { rollbackRev = noteRevision(fs.readFileSync(binMdPath)) } catch { /* best effort */ }
        if (rollbackRev !== null) this.recordOwnWrite(check.path, rollbackRev)
        else this.clearOwnWrite(check.path)
        try { fs.renameSync(binMdPath, safe.abs) } catch { this.clearOwnWrite(check.path) }
        return this.catchWrite(e, this.binDir)
      }
      flushDir(this.binDir)
      flushDir(path.dirname(safe.abs))
      return { ok: true, binId, path: check.path }
    })
  }

  restoreNote(binId: string): Promise<RestoreNoteResult> {
    return this.serial(async (): Promise<RestoreNoteResult> => {
      const idErr = validateBinId(binId)
      if (idErr !== null) return badPath(idErr)

      const binMetaPath = path.join(this.binDir, `${binId}.json`)
      const binMdPath = path.join(this.binDir, `${binId}${NOTE_EXT}`)
      const rawMeta = readOrNull(binMetaPath)
      if (!rawMeta) return { ok: false, error: 'not-found', binId }

      let meta: Partial<BinMetadata>
      try { meta = JSON.parse(rawMeta.toString('utf8')) as Partial<BinMetadata> } catch { return { ok: false, error: 'not-found', binId } }
      if (meta.id !== binId || typeof meta.originalPath !== 'string') return { ok: false, error: 'not-found', binId }

      const pathCheck = normalizeNotePath(meta.originalPath)
      if (!pathCheck.ok) return pathCheck
      const bytes = await readWaiting(binMdPath, this.waitMs)
      if (bytes === 'busy') return { ok: false, error: 'busy', binId }
      if (bytes === null) return { ok: false, error: 'not-found', binId }
      const rev = noteRevision(bytes)

      const safeTarget = this.verifyNotePath(pathCheck.path, false)
      if (!safeTarget.ok) return safeTarget.error === 'bad-path' ? safeTarget : badPath('Invalid restore target.')
      const targetDir = path.dirname(safeTarget.abs)
      const dirErr = this.ensureSafeDir(targetDir)
      if (dirErr) return dirErr

      const origDir = path.posix.dirname(pathCheck.path)
      const origStem = path.posix.basename(pathCheck.path).slice(0, -NOTE_EXT.length)
      let chosenRel = ''
      let moved: string | 'busy'
      try {
        moved = await moveWithRetry(binMdPath, () => {
          const fileName = nextUniqueFileName(origStem, listNames(targetDir))
          const nextRel = origDir === '.' ? fileName : `${origDir}/${fileName}`
          if (chosenRel !== '' && chosenRel !== nextRel) this.clearOwnWrite(chosenRel)
          chosenRel = nextRel
          this.recordOwnWrite(chosenRel, rev)
          return path.join(targetDir, fileName)
        }, this.waitMs)
      } catch (e) {
        if (chosenRel !== '') this.clearOwnWrite(chosenRel)
        return errorCode(e) === 'ENOENT' ? { ok: false, error: 'not-found', binId } : this.catchWrite(e, targetDir)
      }
      if (moved === 'busy') {
        if (chosenRel !== '') this.clearOwnWrite(chosenRel)
        return { ok: false, error: 'busy', binId }
      }

      removeQuietly(binMetaPath)
      try { const sec = this.now() / 1000; fs.utimesSync(moved, sec, sec) } catch { /* ignore */ }
      flushDir(targetDir)
      flushDir(this.binDir)
      return { ok: true, path: chosenRel, binId }
    })
  }

  /** Resolves a vault-relative image path referenced by a note (`noteImage`, Spike 1 Q5). */
  resolveVaultImagePath(noteRelPath: string | null | undefined, imageSrc: string): ResolveVaultImageResult {
    if (typeof imageSrc !== 'string' || imageSrc.trim() === '') return { ok: false, reason: 'bad-path' }
    if (CONTROL_CHARS.test(imageSrc) || imageSrc.includes('\\') || imageSrc.includes('?') || imageSrc.includes('#') || imageSrc.startsWith('/') || URL_SCHEME.test(imageSrc)) {
      return { ok: false, reason: 'bad-path' }
    }

    let decoded = imageSrc
    if (imageSrc.includes('%')) {
      try { decoded = decodeURIComponent(imageSrc) } catch { decoded = imageSrc }
      if (CONTROL_CHARS.test(decoded) || decoded.includes('\\') || decoded.startsWith('/') || URL_SCHEME.test(decoded)) return { ok: false, reason: 'bad-path' }
    }

    let noteDir: string | null = null
    if (noteRelPath !== null && noteRelPath !== undefined && noteRelPath !== '') {
      const check = normalizeNotePath(noteRelPath)
      if (!check.ok) return { ok: false, reason: 'bad-path' }
      const posixDir = path.posix.dirname(check.path)
      noteDir = posixDir === '.' ? this.notesDir : path.resolve(this.notesDir, ...posixDir.split('/'))
    }

    let realVault: string
    try { realVault = fs.realpathSync(this.folder) } catch { return { ok: false, reason: 'not-found' } }

    const candidates: string[] = []
    if (noteDir !== null) {
      const fromNote = path.resolve(noteDir, decoded)
      if (!isStrictlyInside(fromNote, this.folder) || hasHiddenRelativeSegment(this.folder, fromNote)) return { ok: false, reason: 'bad-path' }
      candidates.push(fromNote)
    }
    if (!decoded.split('/').includes('..')) {
      const fromRoot = path.resolve(this.folder, decoded)
      if (!isStrictlyInside(fromRoot, this.folder) || hasHiddenRelativeSegment(this.folder, fromRoot)) {
        if (candidates.length === 0) return { ok: false, reason: 'bad-path' }
      } else if (!candidates.includes(fromRoot)) candidates.push(fromRoot)
    } else if (candidates.length === 0) return { ok: false, reason: 'bad-path' }

    const mimeType = SAFE_IMAGE_MIMES.get(path.extname(decoded).toLowerCase())
    if (mimeType === undefined) return { ok: false, reason: 'unsupported-type' }

    for (const candidate of candidates) {
      let lst: fs.Stats
      try { lst = fs.lstatSync(candidate) } catch (e) {
        if (errorCode(e) === 'ENOENT' || errorCode(e) === 'ENOTDIR') continue
        return { ok: false, reason: 'bad-path' }
      }
      let realTarget: string
      try { realTarget = fs.realpathSync(candidate) } catch { return { ok: false, reason: 'bad-path' } }
      if (!isStrictlyInside(realTarget, realVault) || hasHiddenRelativeSegment(realVault, realTarget)) return { ok: false, reason: 'bad-path' }
      try { if ((lst.isSymbolicLink() ? fs.statSync(realTarget) : lst).isFile()) return { ok: true, fullPath: realTarget, mimeType } } catch { continue }
    }
    return { ok: false, reason: 'not-found' }
  }
}
