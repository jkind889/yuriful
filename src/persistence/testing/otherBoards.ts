/// <reference types="node" />
/**
 * Step 3-0 of the Slice 3 plan: the two other boards of the second shape, and the check that they were
 * never touched. Node only. See `otherBoardsShape.ts` for the switch and the files that run this way.
 *
 * When they arrive. From the start (step 3a): as soon as the vault has opened the folder, before the
 * test's first request, whether or not the folder holds a board of the test's own yet. The server holds
 * every board on its own, so a test's first save (a new board, B4) is made beside them and is checked
 * like any other. The test still means its own board: the harness and the browser tests choose the
 * first board in name order that is not one of these two (`isOtherBoardFile`, `ownBoardFiles`).
 *
 * What is checked. At the end of every test, and before anything removes the folder: both board files
 * and their image are byte for byte what was written, and were not written again; no other file or
 * folder has either board's name or id anywhere in its path (no history of them, kept by name or by
 * id); and no other file holds either board's id (no copy of them, no temporary file holding one).
 * The one file allowed under their names (Slice 4, step 4c) is each board's reading file,
 * `boards/<name>.md`, a start of Yuriful puts beside it: a file, holding exactly what that board gives
 * (`markdownOf`, the code `read <board>` prints with), with its images as `assets/` holds them now.
 *
 * The tests that list every file in assets/ get the two boards without board A's photo (see
 * `WITHOUT_PHOTO_WHY` in `otherBoardsShape.ts`); for them the check covers the two board files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { docOf, markdownOf } from '../../../server/readingFolder.ts'
import { readBoardFile, writeBoardFile } from '../../model/boardFile.ts'
import type { BoardState } from '../../model/ops.ts'
import type { BoardDoc } from '../../model/types.ts'
import { boardFileName, imageFileName } from '../../model/vaultNames.ts'
import { OTHER_BOARDS_ENV } from './otherBoardsShape.ts'
import type { OtherBoardsPlace } from './otherBoardsShape.ts'

const BOARD_EXT = '.board.jsonl'

/** The place of this process's second shape, or null in the first shape. */
export function otherBoardsPlace(env: Record<string, string | undefined> = process.env): OtherBoardsPlace | null {
  const v = env[OTHER_BOARDS_ENV]
  if (v === undefined || v === '' || v === 'none') return null
  if (v !== 'after' && v !== 'before') throw new Error(`${OTHER_BOARDS_ENV}: "${v}" is neither after nor before.`)
  return v
}

/**
 * Titles whose file names sort after, or before, every board name a test uses (compared in code
 * units, as `boards/` is read). U+FF5E (a full-width tilde) is above every letter of Latin, Greek,
 * Cyrillic and Han that the tests name boards with; "!" is below every letter and digit.
 */
const TITLES: Record<OtherBoardsPlace, readonly [string, string]> = {
  after: ['～ Other board A', '～ Other board B'],
  before: ['! Other board A', '! Other board B'],
}

/** A 1 by 1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const IMAGE = { id: 'other-board-image-1', name: 'other-board-photo.png', type: 'image/png' }
export const OTHER_BOARD_IDS = ['yuriful-other-board-a', 'yuriful-other-board-b'] as const

export interface OtherBoardFile {
  /** Path from the vault folder, with forward slashes. */
  rel: string
  bytes: Buffer
}

interface CachedOtherBoardFile {
  readonly rel: string
  readonly bytes: Buffer
  readonly reading?: {
    readonly file: string
    readonly rel: string
    readonly doc: BoardDoc
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value) && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
  }
  return value
}

const OTHER_BOARD_FILES_CACHE = new Map<string, readonly CachedOtherBoardFile[]>()

function cachedOtherBoardFiles(place: OtherBoardsPlace, photo: boolean): readonly CachedOtherBoardFile[] {
  const key = `${place}:${photo ? '1' : '0'}`
  const existing = OTHER_BOARD_FILES_CACHE.get(key)
  if (existing !== undefined) return existing

  const [titleA, titleB] = TITLES[place]
  const a: BoardState = {
    title: titleA,
    frames: [{ id: 'other-a-frame', name: 'Kept apart', left: -40, top: -40, width: 520, height: 360 }],
    objects: [
      ...(photo ? [{ type: 'image' as const, id: 'other-a-photo', left: 0, top: 0, angle: 0, assetId: IMAGE.id, scaleX: 2, scaleY: 2, frameId: 'other-a-frame' }] : []),
      { type: 'text', id: 'other-a-note', left: 40, top: 200, angle: 0, text: 'A board this test never opens', fontSize: 18, width: 260, frameId: 'other-a-frame' },
    ],
  }
  const b: BoardState = {
    title: titleB,
    frames: [],
    objects: [
      { type: 'text', id: 'other-b-note-1', left: 10, top: 10, angle: 0, text: 'Another board', fontSize: 16, width: 200 },
      { type: 'text', id: 'other-b-note-2', left: 10, top: 80, angle: 5, text: 'Left alone, byte for byte', fontSize: 24, width: 300 },
    ],
  }
  const out: CachedOtherBoardFile[] = []
  const taken = new Set<string>()
  for (const [board, id] of [
    [a, OTHER_BOARD_IDS[0]],
    [b, OTHER_BOARD_IDS[1]],
  ] as const) {
    const text = writeBoardFile(board, { id, savedBy: 'elsewhere' })
    const read = text === null ? null : readBoardFile(text)
    if (text === null || read === null || !read.ok) throw new Error(`The other board "${board.title}" would not load.`)
    const file = boardFileName(board.title, taken)
    taken.add(file)
    out.push(
      Object.freeze({
        rel: `boards/${file}`,
        bytes: Buffer.from(text, 'utf8'),
        reading: Object.freeze({
          file,
          rel: `boards/${file.slice(0, -BOARD_EXT.length)}.md`,
          doc: deepFreeze(docOf(read.board)),
        }),
      }),
    )
  }
  if (photo) out.push(Object.freeze({ rel: `assets/${imageFileName(IMAGE)}`, bytes: PNG }))
  const frozen = Object.freeze(out)
  OTHER_BOARD_FILES_CACHE.set(key, frozen)
  return frozen
}

/**
 * The two board files and the image one of them names, built by the code the app writes boards with.
 * Without the photo (`photo: false`, for the tests that list assets/), board A is the same board with
 * its photo taken off it: it names no image, and no image file comes with it.
 * Memoized across the 4 immutable combinations; returns cloned buffers so callers cannot mutate the cache.
 */
export function otherBoardFiles(place: OtherBoardsPlace, { photo = true }: { photo?: boolean } = {}): OtherBoardFile[] {
  return cachedOtherBoardFiles(place, photo).map((f) => ({ rel: f.rel, bytes: Buffer.from(f.bytes) }))
}

/** The file names the two other boards have, in either place. */
export const OTHER_BOARD_FILE_NAMES: ReadonlySet<string> = new Set(
  (['after', 'before'] as const).flatMap((p) => cachedOtherBoardFiles(p, false).map((f) => path.posix.basename(f.rel))),
)

/** Whether a board file is one of the two other boards (in either place). */
export const isOtherBoardFile = (name: string): boolean => OTHER_BOARD_FILE_NAMES.has(name)

/** The test's own board files in `boards/`, in name order: every board file but the two other boards. */
export function ownBoardFiles(folder: string): string[] {
  let names: string[]
  try {
    names = fs.readdirSync(path.join(folder, 'boards'))
  } catch {
    return []
  }
  return names.filter((n) => isBoardName(n) && !isOtherBoardFile(n)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/** The test's own board: the first of `ownBoardFiles`, or null. */
export const ownBoardFile = (folder: string): string | null => ownBoardFiles(folder)[0] ?? null

/** Whether this test's folders get board A with its photo; the setup turns it off for a test that lists assets/. */
let photoInThisTest = true

/** For the rest of this test (until `finishTest`), the two other boards come without board A's photo. */
export function withoutPhotoInThisTest(): void {
  photoInThisTest = false
}

interface Seeded {
  files: readonly CachedOtherBoardFile[]
  /** File names of the two boards without `.board.jsonl`: a history or copy of either carries one. */
  stems: string[]
  /** When each file was last written, by `rel`: a file written again with the same bytes is noticed too. */
  written: Map<string, number>
}

/** Every vault folder seen in this test, and what was put in it. */
const folders = new Map<string, { seeded: Seeded | null; checked: boolean }>()
const problems: string[] = []

const isBoardName = (n: string) => n.endsWith(BOARD_EXT) && !n.startsWith('.')

/** Notes a folder a vault is started on, so the end of the test checks it. */
export function watchFolder(folder: string): void {
  const root = path.resolve(folder)
  if (!folders.has(root)) folders.set(root, { seeded: null, checked: false })
}

/**
 * Puts the two other boards (and the image) in `folder`, a folder a vault has opened, when it has not
 * had them yet. Returns whether it did. Does nothing in the first shape.
 */
export function seedFromTheStart(folder: string, place: OtherBoardsPlace | null = otherBoardsPlace(), photo: boolean = photoInThisTest): boolean {
  return seed(folder, place, photo, true)
}

/**
 * Puts the two other boards in `folder` only once it holds a board of the test's own (how step 3-0
 * placed them, when today's code took the first board file as its board). Kept for the tests of the
 * recording itself.
 */
export function seedWhenOwnBoardExists(folder: string, place: OtherBoardsPlace | null = otherBoardsPlace(), photo: boolean = photoInThisTest): boolean {
  return seed(folder, place, photo, false)
}

function seed(folder: string, place: OtherBoardsPlace | null, photo: boolean, always: boolean): boolean {
  if (place === null || seeding) return false
  const root = path.resolve(folder)
  const entry = folders.get(root) ?? { seeded: null, checked: false }
  folders.set(root, entry)
  if (entry.seeded) return false
  seeding = true
  try {
    return seedNow(root, entry, place, photo, always)
  } finally {
    seeding = false
  }
}

/** Set while the two boards are written, so that a watched write of them does not seed again. */
let seeding = false

/**
 * A board file written by the test itself (not through the server) into a folder a vault was started
 * on: the two other boards follow at once, so that a fingerprint the test takes next already holds them.
 */
export function seedAfterWrite(file: string, place: OtherBoardsPlace | null = otherBoardsPlace()): void {
  if (place === null || seeding) return
  const full = path.resolve(file)
  if (!isBoardName(path.basename(full))) return
  const boards = path.dirname(full)
  if (path.basename(boards) !== 'boards') return
  const root = path.dirname(boards)
  if (folders.has(root)) seedWhenOwnBoardExists(root, place)
}

function seedNow(root: string, entry: { seeded: Seeded | null }, place: OtherBoardsPlace, photo: boolean, always: boolean): boolean {
  const files = cachedOtherBoardFiles(place, photo)
  const theirs = new Set(files.map((f) => path.posix.basename(f.rel)))
  let names: string[]
  try {
    names = fs.readdirSync(path.join(root, 'boards'))
  } catch {
    return false
  }
  if (!always && !names.some((n) => isBoardName(n) && !theirs.has(n))) return false
  const written = new Map<string, number>()
  for (const f of files) {
    const full = path.join(root, ...f.rel.split('/'))
    fs.mkdirSync(path.dirname(full), { recursive: true })
    // A folder the test copied from one that had them already holds them, byte for byte: they are checked as they are.
    let held: Buffer | null = null
    try {
      held = fs.readFileSync(full)
    } catch {
      /* not there yet */
    }
    if (held === null || !held.equals(f.bytes)) fs.writeFileSync(full, f.bytes, { flag: 'wx' })
    written.set(f.rel, fs.statSync(full).mtimeMs)
  }
  entry.seeded = { written, files, stems: files.filter((f) => f.rel.startsWith('boards/')).map((f) => path.posix.basename(f.rel).slice(0, -BOARD_EXT.length)) }
  return true
}

/** Every file (`dir: false`) and folder (`dir: true`) under `dir`, by path from the vault folder. */
function walk(dir: string, rel: string, out: Array<{ rel: string; dir: boolean }>): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const childRel = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) {
      out.push({ rel: childRel, dir: true })
      walk(path.join(dir, e.name), childRel, out)
    } else out.push({ rel: childRel, dir: false })
  }
}

/** What is wrong with the other boards of `folder` now, as sentences; empty when they were left alone. */
export function otherBoardsProblems(folder: string): string[] {
  const root = path.resolve(folder)
  const seeded = folders.get(root)?.seeded
  if (!seeded) return []
  const found: string[] = []
  const mine = new Set(seeded.files.map((f) => f.rel))
  for (const f of seeded.files) {
    const full = path.join(root, ...f.rel.split('/'))
    let now: Buffer | null = null
    try {
      now = fs.readFileSync(full)
    } catch {
      /* gone */
    }
    if (now === null) found.push(`${f.rel} is gone.`)
    else if (!now.equals(f.bytes)) found.push(`${f.rel} was changed.`)
    else if (fs.statSync(full).mtimeMs !== seeded.written.get(f.rel)) found.push(`${f.rel} was written again, with the same bytes.`)
  }
  // Step 4c: each board's reading file, by its path, with what that board gives.
  const readings = new Map<string, () => string>()
  for (const f of seeded.files) {
    const reading = f.reading
    if (!reading) continue
    readings.set(reading.rel, () => markdownOf(reading.file, reading.doc, listOrNone(path.join(root, 'assets'))))
  }
  const all: Array<{ rel: string; dir: boolean }> = []
  walk(root, '', all)
  for (const { rel, dir } of all) {
    if (mine.has(rel)) continue
    const gives = readings.get(rel)
    if (gives !== undefined && !dir) {
      let now: string | null = null
      try {
        now = fs.readFileSync(path.join(root, ...rel.split('/'))).toString('utf8')
      } catch {
        /* gone since the folder was read */
      }
      if (now !== null && now !== gives()) found.push(`${rel} is not what the other board gives.`)
      continue
    }
    // Anywhere in the path: a file or folder named by either board's name or id (history kept by board id, B24).
    const stem = seeded.stems.find((s) => rel.includes(s))
    if (stem !== undefined) {
      found.push(`${rel} appeared, named after the other board "${stem}".`)
      continue
    }
    const named = OTHER_BOARD_IDS.find((i) => rel.includes(i))
    if (named !== undefined) {
      found.push(`${rel} appeared, named by the id of the other board ${named}.`)
      continue
    }
    if (dir) continue
    let text: string
    try {
      const full = path.join(root, ...rel.split('/'))
      if (fs.statSync(full).size > 4 << 20) continue
      text = fs.readFileSync(full).toString('utf8')
    } catch {
      continue
    }
    const id = OTHER_BOARD_IDS.find((i) => text.includes(i))
    if (id !== undefined) found.push(`${rel} holds the id of the other board ${id}.`)
  }
  return found
}

/** The names in `dir`, or none. */
function listOrNone(dir: string): string[] {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

/** Checks one folder now (before it is removed); what is wrong is kept for `finishTest`. */
export function checkFolder(folder: string): void {
  const root = path.resolve(folder)
  const entry = folders.get(root)
  if (!entry || entry.checked) return
  entry.checked = true
  for (const p of otherBoardsProblems(root)) problems.push(`${root}: ${p}`)
}

/** Checks every folder under `target` (or `target` itself) before something removes it. */
export function checkBeforeRemoving(target: string): void {
  const t = path.resolve(target)
  for (const root of folders.keys()) if (root === t || root.startsWith(t + path.sep)) checkFolder(root)
}

/** The end of a test: checks the folders still there, forgets them all, and returns what was wrong. */
export function finishTest(): { problems: string[]; seeded: number } {
  let seeded = 0
  for (const [root, entry] of folders) {
    if (entry.seeded) seeded++
    if (!entry.checked && fs.existsSync(root)) checkFolder(root)
  }
  folders.clear()
  photoInThisTest = true
  return { problems: problems.splice(0), seeded }
}
