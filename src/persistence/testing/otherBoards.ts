/// <reference types="node" />
/**
 * Step 3-0 of the Slice 3 plan: the two other boards of the second shape, and the check that they were
 * never touched. Node only. See `otherBoardsShape.ts` for the switch and the files that run this way.
 *
 * When they arrive. A folder gets them at the first moment it holds a board of the test's own: before
 * the server opens it when the test put a board there first, otherwise straight after the request that
 * wrote the test's first board. Until then the folder stays empty, because on today's code an empty
 * folder that holds two other boards is a folder whose board is one of them (rule 22g), and nothing
 * about the test's own board could be recorded on it.
 *
 * What is checked. At the end of every test, and before anything removes the folder: both board files
 * and their image are byte for byte what was written, and were not written again; no other file or
 * folder has either board's name or id anywhere in its path (no history of them, kept by name or by
 * id); and no other file holds either board's id (no copy of them, no temporary file holding one).
 *
 * The tests that list every file in assets/ get the two boards without board A's photo (see
 * `WITHOUT_PHOTO_WHY` in `otherBoardsShape.ts`); for them the check covers the two board files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { readBoardFile, writeBoardFile } from '../../model/boardFile.ts'
import type { BoardState } from '../../model/ops.ts'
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

/**
 * The two board files and the image one of them names, built by the code the app writes boards with.
 * Without the photo (`photo: false`, for the tests that list assets/), board A is the same board with
 * its photo taken off it: it names no image, and no image file comes with it.
 */
export function otherBoardFiles(place: OtherBoardsPlace, { photo = true }: { photo?: boolean } = {}): OtherBoardFile[] {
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
  const out: OtherBoardFile[] = []
  const taken = new Set<string>()
  for (const [board, id] of [
    [a, OTHER_BOARD_IDS[0]],
    [b, OTHER_BOARD_IDS[1]],
  ] as const) {
    const text = writeBoardFile(board, { id, savedBy: 'elsewhere' })
    if (text === null || !readBoardFile(text).ok) throw new Error(`The other board "${board.title}" would not load.`)
    const file = boardFileName(board.title, taken)
    taken.add(file)
    out.push({ rel: `boards/${file}`, bytes: Buffer.from(text, 'utf8') })
  }
  if (photo) out.push({ rel: `assets/${imageFileName(IMAGE)}`, bytes: PNG })
  return out
}

/** Whether this test's folders get board A with its photo; the setup turns it off for a test that lists assets/. */
let photoInThisTest = true

/** For the rest of this test (until `finishTest`), the two other boards come without board A's photo. */
export function withoutPhotoInThisTest(): void {
  photoInThisTest = false
}

interface Seeded {
  files: OtherBoardFile[]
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
 * Puts the two other boards (and the image) in `folder` when it holds a board of the test's own and
 * has not had them yet. Returns whether it did. Does nothing in the first shape.
 */
export function seedWhenOwnBoardExists(folder: string, place: OtherBoardsPlace | null = otherBoardsPlace(), photo: boolean = photoInThisTest): boolean {
  if (place === null || seeding) return false
  const root = path.resolve(folder)
  const entry = folders.get(root) ?? { seeded: null, checked: false }
  folders.set(root, entry)
  if (entry.seeded) return false
  seeding = true
  try {
    return seedNow(root, entry, place, photo)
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

function seedNow(root: string, entry: { seeded: Seeded | null }, place: OtherBoardsPlace, photo: boolean): boolean {
  const files = otherBoardFiles(place, { photo })
  const theirs = new Set(files.map((f) => path.posix.basename(f.rel)))
  let names: string[]
  try {
    names = fs.readdirSync(path.join(root, 'boards'))
  } catch {
    return false
  }
  if (!names.some((n) => isBoardName(n) && !theirs.has(n))) return false
  const written = new Map<string, number>()
  for (const f of files) {
    const full = path.join(root, ...f.rel.split('/'))
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, f.bytes, { flag: 'wx' })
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
  const all: Array<{ rel: string; dir: boolean }> = []
  walk(root, '', all)
  for (const { rel, dir } of all) {
    if (mine.has(rel)) continue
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
