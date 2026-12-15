/// <reference types="node" />
/**
 * Windows-safe recursive file watcher for `<vault>/notes/` (Agent Canvas Slice 5, Step 5c-core;
 * Spike 0 S8, Plan N14).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { foldCase } from '../src/model/vaultNames.ts'
import { errorCode, isHeld } from './files.ts'
import { isStrictlyInside, noteRevision, realpathNative, walkSafeNotesDir } from './notes.ts'

const DEFAULT_SETTLE_MS = 50
const DEFAULT_OWN_WRITE_TTL_MS = 2000
const RENAME_COALESCE_MS = 20
const MAX_HELD_RETRIES = 25

export type NoteWatchEvent =
  | { type: 'created' | 'changed'; path: string; revision: string; content: string; mtimeMs: number }
  | { type: 'deleted'; path: string }
  | { type: 'renamed'; from: string; to: string; revision: string; content: string; mtimeMs: number }

export interface NoteSnapshotEntry { sha256: string; mtimeMs: number }
export type NoteRescanReason = 'overflow' | 'error' | 'manual' | 'notes-created'

export interface NoteWatcherOptions {
  folder: string
  settleMs?: number
  ownWriteTtlMs?: number
  onEvent: (event: NoteWatchEvent) => void
  onRescan?: (reason: NoteRescanReason) => void
}

interface ReadDiskNote { sha256: string; content: string; mtimeMs: number; actualRel?: string }
interface NotesDirIdentity { real: string; dev: bigint; ino: bigint }

const normalizeRel = (raw: string): string => raw.split('\\').join('/').replace(/^\/+|\/+$/g, '')
const hasHiddenSegment = (rel: string): boolean => rel.split('/').some((seg) => seg === '' || seg.startsWith('.'))
const isNoteRelPath = (rel: string): boolean => rel !== '' && /\.md$/i.test(rel) && !hasHiddenSegment(rel)
const sameDir = (a: NotesDirIdentity | null, b: NotesDirIdentity | null): boolean =>
  a !== null && b !== null && a.real === b.real && a.dev === b.dev && a.ino === b.ino

export class NoteWatcher {
  private readonly folder: string
  private readonly notesDir: string
  private readonly settleMs: number
  private readonly ownWriteTtlMs: number
  private readonly onEvent: (event: NoteWatchEvent) => void
  private readonly onRescan?: (reason: NoteRescanReason) => void

  private readonly known = new Map<string, NoteSnapshotEntry>()
  private readonly pending = new Map<string, number>()
  private readonly heldRetries = new Map<string, number>()
  private readonly ownWrites = new Map<string, { sha256: string | null; expiresAt: number }>()

  private notesWatcher: fs.FSWatcher | null = null
  private watchedNotesId: NotesDirIdentity | null = null
  private rootWatcher: fs.FSWatcher | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private flushChain: Promise<void> = Promise.resolve()
  private needsRescan = false
  private closed = false

  constructor(opts: NoteWatcherOptions) {
    this.folder = path.resolve(opts.folder)
    this.notesDir = path.join(this.folder, 'notes')
    this.settleMs = opts.settleMs ?? DEFAULT_SETTLE_MS
    this.ownWriteTtlMs = opts.ownWriteTtlMs ?? DEFAULT_OWN_WRITE_TTL_MS
    this.onEvent = opts.onEvent
    this.onRescan = opts.onRescan
  }

  start(): void {
    if (this.closed || this.notesWatcher || this.rootWatcher) return
    const notesId = this.inspectNotesDir()
    if (notesId !== null) {
      for (const f of walkSafeNotesDir(notesId.real)) {
        try { this.known.set(f.rel, { sha256: noteRevision(fs.readFileSync(f.real)), mtimeMs: f.stat.mtimeMs }) } catch { /* held on start */ }
      }
      this.attachNotesWatcher(notesId)
    }
    this.attachRootWatcher()
  }

  recordOwnWrite(relPath: string, sha256: string | null | undefined): void {
    if (sha256 === undefined) {
      this.clearOwnWrite(relPath)
      return
    }
    const rel = normalizeRel(relPath)
    if (!isNoteRelPath(rel)) return
    const lower = rel.toLowerCase()
    for (const [k, entry] of [...this.ownWrites.entries()]) {
      if (k !== rel && k.toLowerCase() === lower && (entry.sha256 === null) === (sha256 === null)) {
        this.ownWrites.delete(k)
      }
    }
    this.ownWrites.set(rel, { sha256, expiresAt: Date.now() + this.ownWriteTtlMs })
  }

  clearOwnWrite(relPath: string): void {
    const rel = normalizeRel(relPath)
    if (!isNoteRelPath(rel)) return
    this.ownWrites.delete(rel)
  }

  rescan(reason: NoteRescanReason = 'manual'): Promise<void> {
    if (this.closed) return Promise.resolve()
    this.onRescan?.(reason)
    this.needsRescan = true
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null }
    this.flushChain = this.flushChain.then(() => this.flush(true))
    return this.flushChain
  }

  snapshot(): ReadonlyMap<string, NoteSnapshotEntry> {
    return this.known
  }

  close(): void {
    this.closed = true
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null }
    this.closeNotesWatcher()
    const root = this.rootWatcher
    this.rootWatcher = null
    root?.close()
    this.pending.clear()
    this.heldRetries.clear()
    this.ownWrites.clear()
  }

  private inspectNotesDir(): NotesDirIdentity | null {
    try {
      const realVault = realpathNative(this.folder)
      const realNotes = realpathNative(this.notesDir)
      if (!isStrictlyInside(realNotes, realVault)) return null
      const stat = fs.statSync(realNotes, { bigint: true })
      if (!stat.isDirectory()) return null
      return { real: realNotes, dev: stat.dev, ino: stat.ino }
    } catch { return null }
  }

  private isWatchedNotesDirIntact(): boolean {
    if (this.watchedNotesId === null) return false
    try {
      const stat = fs.statSync(this.notesDir, { bigint: true })
      return stat.isDirectory() && stat.dev === this.watchedNotesId.dev && stat.ino === this.watchedNotesId.ino
    } catch { return false }
  }

  private closeNotesWatcher(): void {
    const prev = this.notesWatcher
    this.notesWatcher = null
    this.watchedNotesId = null
    prev?.close()
  }

  private reconcileNotesWatcher(forceReattach = false, fromError = false): void {
    if (this.closed) return
    const current = this.inspectNotesDir()
    const hadWatcher = this.notesWatcher !== null
    if (!forceReattach && hadWatcher && sameDir(this.watchedNotesId, current)) return

    if (hadWatcher) this.closeNotesWatcher()

    if (current !== null) {
      this.attachNotesWatcher(current)
      this.onRescan?.(fromError ? 'error' : 'notes-created')
      this.needsRescan = true
      this.schedule(Date.now() + this.settleMs)
    } else if (hadWatcher || fromError || this.known.size > 0) {
      this.onRescan?.('error')
      this.needsRescan = true
      this.schedule(Date.now() + this.settleMs)
    }
  }

  private attachNotesWatcher(notesId: NotesDirIdentity): void {
    if (this.closed || this.notesWatcher !== null) return
    try {
      const watcher = fs.watch(this.notesDir, { recursive: true }, (_type, filename) => {
        if (this.closed || this.notesWatcher !== watcher) return
        if (!this.isWatchedNotesDirIntact()) {
          this.reconcileNotesWatcher(false, true)
          return
        }
        if (!filename) { this.needsRescan = true; this.onRescan?.('overflow'); this.schedule(Date.now() + this.settleMs); return }
        const rel = normalizeRel(String(filename))
        if (isNoteRelPath(rel)) { this.pending.set(rel, Date.now() + this.settleMs); this.schedule(); return }
        if (rel !== '' && !hasHiddenSegment(rel)) {
          const foldedPrefix = `${foldCase(rel)}/`
          const affectsKnown = [...this.known.keys()].some((k) => foldCase(k).startsWith(foldedPrefix))
          let isDir = false
          try { isDir = fs.statSync(path.join(this.notesDir, ...rel.split('/'))).isDirectory() } catch { /* vanished */ }
          if (affectsKnown || isDir) { this.needsRescan = true; this.schedule(Date.now() + this.settleMs) }
        }
      })
      const onWatcherEnded = (): void => {
        if (this.closed || this.notesWatcher !== watcher) return
        this.reconcileNotesWatcher(true, true)
      }
      watcher.on('error', onWatcherEnded)
      watcher.on('close', onWatcherEnded)
      this.notesWatcher = watcher
      this.watchedNotesId = notesId
    } catch {
      this.closeNotesWatcher()
    }
  }

  private attachRootWatcher(): void {
    if (this.closed || this.rootWatcher !== null) return
    try {
      const watcher = fs.watch(this.folder, (_type, filename) => {
        if (this.closed || this.rootWatcher !== watcher) return
        if (filename && foldCase(String(filename)) !== 'notes') return
        this.reconcileNotesWatcher(false, false)
      })
      watcher.on('error', () => {
        if (!this.closed && this.rootWatcher === watcher) {
          this.rootWatcher = null
          watcher.close()
        }
      })
      this.rootWatcher = watcher
    } catch { /* vault root vanished */ }
  }

  private schedule(overrideAt?: number): void {
    if (this.closed) return
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null }
    let minReady = overrideAt ?? Infinity
    for (const readyAt of this.pending.values()) if (readyAt < minReady) minReady = readyAt
    if (!Number.isFinite(minReady)) return

    let targetAt = minReady
    for (const readyAt of this.pending.values()) {
      if (readyAt > targetAt && readyAt <= minReady + RENAME_COALESCE_MS) targetAt = readyAt
    }
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.closed) this.flushChain = this.flushChain.then(() => this.flush(false))
    }, Math.max(0, targetAt - Date.now()))
  }

  private consumeOwnWrite(relPath: string, sha256: string | null): boolean {
    const rel = normalizeRel(relPath)
    const now = Date.now()
    const exact = this.ownWrites.get(rel)
    if (exact !== undefined) {
      this.ownWrites.delete(rel)
      return exact.expiresAt > now && exact.sha256 === sha256
    }

    const lower = rel.toLowerCase()
    for (const [k, entry] of [...this.ownWrites.entries()]) {
      if (entry.expiresAt <= now) { this.ownWrites.delete(k); continue }
      if (k.toLowerCase() === lower && entry.sha256 === sha256) {
        this.ownWrites.delete(k)
        return true
      }
    }
    return false
  }

  private async readDiskNote(realNotes: string, rel: string): Promise<ReadDiskNote | null | 'held'> {
    const abs = path.resolve(realNotes, ...rel.split('/'))
    if (!isStrictlyInside(abs, realNotes)) return null
    let realAbs: string
    try { realAbs = realpathNative(abs) } catch (e) { return isHeld(e) ? 'held' : null }
    if (!isStrictlyInside(realAbs, realNotes)) return null

    const actualRel = normalizeRel(path.relative(realNotes, realAbs))
    if (!isNoteRelPath(actualRel)) return null
    try {
      const stat = await fsp.stat(realAbs)
      if (!stat.isFile()) return null
      const bytes = await fsp.readFile(realAbs)
      const res: ReadDiskNote = { sha256: noteRevision(bytes), content: bytes.toString('utf8'), mtimeMs: stat.mtimeMs }
      if (actualRel !== rel) res.actualRel = actualRel
      return res
    } catch (e) {
      const code = errorCode(e)
      if (code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR') return null
      if (isHeld(e)) return 'held'
      throw e
    }
  }

  private async flush(flushAll: boolean): Promise<void> {
    if (this.closed) return
    const notesId = this.inspectNotesDir()
    const realNotes = notesId?.real ?? null
    const paths = new Set<string>()
    const now = Date.now()

    if (this.needsRescan || flushAll) {
      this.needsRescan = false
      if (notesId === null) {
        if (this.notesWatcher !== null) this.closeNotesWatcher()
      } else if (this.notesWatcher === null || !sameDir(this.watchedNotesId, notesId)) {
        this.closeNotesWatcher()
        this.attachNotesWatcher(notesId)
      }
      for (const rel of this.known.keys()) paths.add(rel)
      for (const rel of this.pending.keys()) paths.add(rel)
      this.pending.clear()
      if (realNotes !== null) for (const f of walkSafeNotesDir(realNotes)) paths.add(f.rel)
    } else {
      for (const [rel, readyAt] of [...this.pending.entries()]) {
        if (readyAt <= now + 2) { paths.add(rel); this.pending.delete(rel) }
      }
    }
    if (paths.size === 0) { if (this.pending.size > 0) this.schedule(); return }

    const created: Array<{ rel: string; note: ReadDiskNote }> = []
    const deleted: Array<{ rel: string; hash: string }> = []
    const changed: Array<{ rel: string; note: ReadDiskNote }> = []
    const inspected = new Set<string>()
    const queue = [...paths]

    for (let i = 0; i < queue.length; i++) {
      if (this.closed) return
      const rel = queue[i]!
      if (inspected.has(rel)) continue
      inspected.add(rel)

      const disk = realNotes === null ? null : await this.readDiskNote(realNotes, rel)
      if (this.closed) return
      if (disk === 'held') {
        const tries = (this.heldRetries.get(rel) ?? 0) + 1
        if (tries <= MAX_HELD_RETRIES) { this.heldRetries.set(rel, tries); this.pending.set(rel, Date.now() + (tries <= 4 ? this.settleMs : 200)) }
        else this.heldRetries.delete(rel)
        continue
      }
      this.heldRetries.delete(rel)

      if (disk !== null && disk.actualRel !== undefined) {
        if (!inspected.has(disk.actualRel)) queue.push(disk.actualRel)
        const before = this.known.get(rel)
        if (before !== undefined) {
          this.known.delete(rel)
          if (!this.consumeOwnWrite(rel, null)) deleted.push({ rel, hash: before.sha256 })
        }
        continue
      }

      const before = this.known.get(rel)
      if (disk === null) {
        if (before !== undefined) {
          this.known.delete(rel)
          if (!this.consumeOwnWrite(rel, null)) deleted.push({ rel, hash: before.sha256 })
        }
      } else if (before === undefined) {
        this.known.set(rel, { sha256: disk.sha256, mtimeMs: disk.mtimeMs })
        if (!this.consumeOwnWrite(rel, disk.sha256)) created.push({ rel, note: disk })
      } else if (disk.sha256 !== before.sha256) {
        this.known.set(rel, { sha256: disk.sha256, mtimeMs: disk.mtimeMs })
        if (!this.consumeOwnWrite(rel, disk.sha256)) changed.push({ rel, note: disk })
      }
    }
    if (this.closed) return

    for (const d of deleted) {
      const idx = created.findIndex((c) => c.note.sha256 === d.hash)
      if (idx >= 0) {
        const [c] = created.splice(idx, 1)
        this.onEvent({ type: 'renamed', from: d.rel, to: c!.rel, revision: c!.note.sha256, content: c!.note.content, mtimeMs: c!.note.mtimeMs })
      } else this.onEvent({ type: 'deleted', path: d.rel })
    }
    for (const c of created) this.onEvent({ type: 'created', path: c.rel, revision: c.note.sha256, content: c.note.content, mtimeMs: c.note.mtimeMs })
    for (const ch of changed) this.onEvent({ type: 'changed', path: ch.rel, revision: ch.note.sha256, content: ch.note.content, mtimeMs: ch.note.mtimeMs })

    if (this.pending.size > 0 || this.needsRescan) this.schedule(this.needsRescan ? Date.now() + this.settleMs : undefined)
  }
}
