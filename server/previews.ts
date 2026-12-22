/// <reference types="node" />
/**
 * Frame pictures saved with a board (agent canvas, Slice 6 plan, rule L7; spec rule 33). Node only.
 *
 *   .yuriful/previews/<board>/<frame>.webp   the frame's last picture (or `.png` from a browser that cannot encode WebP)
 *   .yuriful/previews/<board>/index.json     { [frameId]: { file, updatedAt, revision, width, height, drawing } }
 *
 * `<board>` and `<frame>` are the ids, kept as they are when they hold only lower-case letters, digits,
 * `_` and `-`; an id with capitals gets `~` and a hash after it, so two ids that differ only in case
 * never share a file where names ignore case. Any other id is refused: nothing outside the folder can
 * be named.
 *
 * The readers (`readPreviewIndex`, `readPreview`) write nothing, so the reading tools can use them on a
 * folder Yuriful is not running on. The writers write a temporary file, flushed, then move it over the
 * old one in one step (rules 16 and 17), so a stop at any moment leaves a whole picture and a whole index.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PREVIEW_DRAWING, PREVIEW_UPLOAD_LIMIT } from '../src/persistence/vaultApi.ts'
import { errorCode, readOrNull, replaceWithRetry, tempPath, writeFlushed, writingIn } from './files.ts'

/** The largest picture a tab may store (rule L7). */
export const PREVIEW_LIMIT = PREVIEW_UPLOAD_LIMIT

export type PreviewType = 'image/webp' | 'image/png'

/** One frame's saved picture. `updatedAt`: milliseconds since the epoch; `revision`: the board's revision it was drawn from, or ''. */
export interface PreviewEntry {
  file: string
  updatedAt: number
  revision: string
  width: number
  height: number
  /** The `PREVIEW_DRAWING` of the tab that drew it; absent on a picture from before those were numbered. */
  drawing?: number
}

/** Whether an earlier version of the drawing code made the picture, so it may be wrong. */
export const isOutdated = (entry: PreviewEntry): boolean => (entry.drawing ?? 0) < PREVIEW_DRAWING

/** The frames among `frameIds` whose saved picture is outdated. Writes nothing. */
export function outdatedPictures(folder: string, boardId: string, frameIds: readonly string[]): string[] {
  const index = readPreviewIndex(folder, boardId)
  return frameIds.filter((id) => index[id] !== undefined && isOutdated(index[id]))
}

export type PreviewIndex = Record<string, PreviewEntry>

/** With no prototype: a frame id may be `__proto__`. */
const emptyIndex = (): PreviewIndex => Object.create(null) as PreviewIndex

const ID = /^[A-Za-z0-9_-]{1,128}$/
const STEM = /^[a-z0-9_-]{1,128}(?:~[0-9a-f]{12})?$/
const FILE = /^[a-z0-9_-]{1,128}(?:~[0-9a-f]{12})?\.(?:webp|png)$/
const REVISION = /^[0-9a-f]{0,64}$/

/** Why `id` cannot name a preview's board or frame, or null when it can. */
export function previewIdRefusal(id: unknown): string | null {
  return typeof id === 'string' && ID.test(id) ? null : 'A preview names its board and frame by ids of letters, digits, “_” and “-”.'
}

/** The name `id` has on disk (without extension). `id` must pass `previewIdRefusal`. */
export function previewStem(id: string): string {
  if (previewIdRefusal(id) !== null) throw new Error('This id cannot name a preview.')
  return /[A-Z]/.test(id) ? `${id.toLowerCase()}~${createHash('sha256').update(id).digest('hex').slice(0, 12)}` : id
}

/** Whether `revision` can be recorded: a board revision (SHA-256, hex) or ''. */
export const isPreviewRevision = (revision: unknown): revision is string => typeof revision === 'string' && REVISION.test(revision)

export const isPreviewDrawing = (drawing: unknown): drawing is number => typeof drawing === 'number' && Number.isInteger(drawing) && drawing > 0

/** The folder of a board's previews. */
export const previewDir = (folder: string, boardId: string): string => path.join(folder, '.yuriful', 'previews', previewStem(boardId))

/** The kind and pixel size of a WebP or PNG picture, read from its header; null for anything else. */
export function pictureInfo(bytes: Uint8Array): { type: PreviewType; width: number; height: number } | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ok = (w: number, h: number, type: PreviewType) => (w > 0 && h > 0 ? { type, width: w, height: h } : null)
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a && b.toString('latin1', 12, 16) === 'IHDR') {
    return ok(b.readUInt32BE(16), b.readUInt32BE(20), 'image/png')
  }
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null
  const chunk = b.toString('latin1', 12, 16)
  if (chunk === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff, 'image/webp')
  if (chunk === 'VP8L' && b[20] === 0x2f) {
    const bits = b.readUInt32LE(21)
    return ok((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1, 'image/webp')
  }
  if (chunk === 'VP8X') return ok(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1, 'image/webp')
  return null
}

const isEntry = (v: unknown): v is PreviewEntry => {
  if (typeof v !== 'object' || v === null) return false
  const e = v as Record<string, unknown>
  const whole = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0
  return typeof e.file === 'string' && FILE.test(e.file) && typeof e.updatedAt === 'number' && Number.isFinite(e.updatedAt) && isPreviewRevision(e.revision) && whole(e.width) && whole(e.height)
}

/** A board's index as it is on disk: entries that are not in the form Yuriful writes are left out. Writes nothing. */
export function readPreviewIndex(folder: string, boardId: string): PreviewIndex {
  if (previewIdRefusal(boardId) !== null) return emptyIndex()
  let raw: unknown
  try {
    const bytes = readOrNull(path.join(previewDir(folder, boardId), 'index.json'))
    if (bytes === null) return emptyIndex()
    raw = JSON.parse(bytes.toString('utf8'))
  } catch {
    return emptyIndex()
  }
  const index = emptyIndex()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return index
  for (const [frameId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (previewIdRefusal(frameId) === null && isEntry(entry)) index[frameId] = { file: entry.file, updatedAt: entry.updatedAt, revision: entry.revision, width: entry.width, height: entry.height, ...(isPreviewDrawing(entry.drawing) && { drawing: entry.drawing }) }
  }
  return index
}

/** A frame's saved picture, its bytes with its entry, or null when there is none. Writes nothing. */
export function readPreview(folder: string, boardId: string, frameId: string): { bytes: Buffer; type: PreviewType; entry: PreviewEntry } | null {
  if (previewIdRefusal(boardId) !== null || previewIdRefusal(frameId) !== null) return null
  const index = readPreviewIndex(folder, boardId)
  const entry = Object.prototype.hasOwnProperty.call(index, frameId) ? index[frameId] : undefined
  if (!entry) return null
  let bytes: Buffer | null
  try {
    bytes = readOrNull(path.join(previewDir(folder, boardId), entry.file))
  } catch {
    return null
  }
  const info = bytes && pictureInfo(bytes)
  return bytes && info ? { bytes, type: info.type, entry } : null
}

/** `data` written to `target` through a flushed temporary file moved over it. 'busy' when another program held `target` throughout. */
async function replaceFile(dir: string, target: string, data: string | Uint8Array, owner: string, waitMs: number): Promise<'moved' | 'busy'> {
  const temp = tempPath(dir, owner)
  try {
    writingIn(dir, () => writeFlushed(temp, data))
    const moved = await replaceWithRetry(temp, target, waitMs)
    if (moved !== 'moved') fs.rmSync(temp, { force: true })
    return moved === 'moved' ? 'moved' : 'busy'
  } catch (e) {
    fs.rmSync(temp, { force: true })
    throw e
  }
}

const indexText = (index: PreviewIndex) => `${JSON.stringify(index, null, 2)}\n`

/**
 * Stores `bytes` (a WebP or PNG picture) as the frame's picture and records it in the board's index.
 * Throws a `CannotWriteError` for a write the folder refuses; 'busy' when another program held a file.
 * Callers check the picture with `pictureInfo` and the ids with `previewIdRefusal` first.
 */
export async function writePreview(
  folder: string,
  boardId: string,
  frameId: string,
  bytes: Uint8Array,
  opts: { revision: string; drawing?: number; now: number; owner: string; waitMs: number },
): Promise<PreviewEntry | 'busy'> {
  const info = pictureInfo(bytes)
  if (!info || previewIdRefusal(frameId) !== null || !isPreviewRevision(opts.revision)) throw new Error('This preview cannot be stored.')
  const dir = previewDir(folder, boardId)
  writingIn(path.join(folder, '.yuriful'), () => fs.mkdirSync(dir, { recursive: true }))
  const file = `${previewStem(frameId)}.${info.type === 'image/webp' ? 'webp' : 'png'}`
  if ((await replaceFile(dir, path.join(dir, file), bytes, opts.owner, opts.waitMs)) === 'busy') return 'busy'
  const index = readPreviewIndex(folder, boardId)
  const before = index[frameId]?.file
  const entry: PreviewEntry = { file, updatedAt: opts.now, revision: opts.revision, width: info.width, height: info.height, ...(opts.drawing !== undefined && { drawing: opts.drawing }) }
  index[frameId] = entry
  if ((await replaceFile(dir, path.join(dir, 'index.json'), indexText(index), opts.owner, opts.waitMs)) === 'busy') return 'busy'
  if (before !== undefined && before !== file) removeQuietly(path.join(dir, before))
  return entry
}

const removeQuietly = (file: string) => {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* left for the next prune */
  }
}

/**
 * Removes the pictures of frames that are no longer on the board (rule L7): their entries leave the
 * index and their files are removed. Best effort: never throws, and writes nothing when nothing goes.
 */
export async function prunePreviews(folder: string, boardId: string, frameIds: ReadonlySet<string>, opts: { owner: string; waitMs: number }): Promise<void> {
  try {
    if (previewIdRefusal(boardId) !== null) return
    const dir = previewDir(folder, boardId)
    if (!fs.existsSync(dir)) return
    const index = readPreviewIndex(folder, boardId)
    const gone = Object.keys(index).filter((id) => !frameIds.has(id))
    if (gone.length === 0) return
    const files = gone.map((id) => index[id]!.file)
    for (const id of gone) delete index[id]
    if ((await replaceFile(dir, path.join(dir, 'index.json'), indexText(index), opts.owner, opts.waitMs)) === 'busy') return
    const kept = new Set(Object.values(index).map((e) => e.file))
    for (const file of files) if (!kept.has(file) && STEM.test(file.replace(/\.(?:webp|png)$/, ''))) removeQuietly(path.join(dir, file))
  } catch (e) {
    if (errorCode(e) !== 'ENOENT') console.error('Yuriful could not remove the pictures of removed frames:', e)
  }
}

/** Removes a board's whole preview folder (a deleted board, rule L7). Best effort: never throws. */
export function removeBoardPreviews(folder: string, boardId: string): void {
  if (previewIdRefusal(boardId) !== null) return
  try {
    fs.rmSync(previewDir(folder, boardId), { recursive: true, force: true })
  } catch (e) {
    console.error('Yuriful could not remove the pictures of a deleted board:', e)
  }
}
