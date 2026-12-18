/**
 * The names of a vault's files (agent canvas, Slice 2: docs/agent-canvas-slice-2-plan.md, rules
 * 11, 12, 12a and 22f, and "Worked examples: file names"). Pure: no Node, no browser.
 *
 * Every name that comes out is safe on Windows and macOS alike: in Unicode form NFC; no character
 * Windows refuses (`< > : " / \ | ? *` and control characters); not ending in a dot or a space; not
 * starting with a dot (a hidden file, which sync tools skip); never a name Windows reserves (`CON`,
 * `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9`, with or without an extension). Its name
 * part is at most 60 UTF-16 code units, never cut inside a surrogate pair.
 *
 * An image is found by the id in its file name: whatever follows the last `-` before the extension.
 * The id is written there as its letters and digits only (`reducedId`), so the hyphens of the
 * app's UUIDs are never taken for that last `-`. The whole reduced id is written, and a file is an
 * image's only when its id part is exactly that image's reduced id, case included (the owner's
 * choice of 3 December 2026: "The whole id in an image's name").
 */

const REFUSED = /[<>:"/\\|?*\p{Cc}]/gu
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i
const NAME_MAX = 60

/** The type each extension Yuriful writes stands for, and back. */
const TYPES: ReadonlyArray<[type: string, ext: string]> = [
  ['image/png', 'png'],
  ['image/apng', 'apng'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/avif', 'avif'],
  ['image/svg+xml', 'svg'],
  ['image/bmp', 'bmp'],
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
]
const EXT_OF = new Map(TYPES)
const TYPE_OF = new Map(TYPES.map(([type, ext]) => [ext, type]))

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff

/** The first `max` UTF-16 code units of `s`, one fewer when the last would split a surrogate pair. */
function cutTo(s: string, max: number): string {
  if (s.length <= max) return s
  return s.slice(0, isHigh(s.charCodeAt(max - 1)) ? max - 1 : max)
}

/** True when Windows reserves a file name starting with `name` (its part before the first dot). */
const isReserved = (name: string): boolean => RESERVED.test((name.split('.')[0] ?? '').trimEnd())

const tidyEnds = (s: string): string => s.replace(/^[\s.]+|[\s.]+$/gu, '')

/** A name as written, made safe (see the top of the file), or '' when nothing usable is left. */
function safeName(raw: string): string {
  const s = tidyEnds(cutTo(tidyEnds(String(raw).normalize('NFC').replace(REFUSED, '')), NAME_MAX)).normalize('NFC')
  return s === '' || isReserved(s) ? '' : s
}

/** The extension a file of this type is written with (rule 12). */
function extensionOf(type: string, ownExt: string): string {
  const known = EXT_OF.get(String(type).split(';')[0]?.trim().toLowerCase() ?? '')
  if (known) return known
  const own = ownExt.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return own === '' ? 'bin' : cutTo(own, 16)
}

/** An id as it is written into a file name: its letters and digits only. */
export const reducedId = (id: string): string => String(id).replace(/[^\p{L}\p{N}]/gu, '')

/**
 * An id as a board's reading form writes it after `^` (agent canvas Slice 4, "The Markdown
 * itself"): like `reducedId`, its letters and digits of any script, and its hyphens as well.
 */
export const anchorId = (id: string): string => String(id).replace(/[^\p{L}\p{N}-]/gu, '')

/**
 * A file name as rule 12 reads it: the name part before the last `-` before the extension, the id
 * part after it, and the extension with its dot ('' when there is none). Null when it has no `-`.
 */
function partsOf(fileName: string): { name: string; id: string; ext: string } | null {
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  const dash = stem.lastIndexOf('-')
  return dash < 0 ? null : { name: stem.slice(0, dash), id: stem.slice(dash + 1), ext: dot > 0 ? fileName.slice(dot) : '' }
}

/** The id part of a file name: whatever follows the last `-` before the extension, or null when it has no `-`. */
export function idPartOf(fileName: string): string | null {
  // The Markdown companion carries the same id as its picture.
  return /\.md$/i.test(fileName) ? null : partsOf(fileName)?.id ?? null
}

/**
 * The name an image loaded from a folder has: its file's name with the id part and the `-` before
 * it taken off, the extension as the file has it (`Train window-3f2a….png` gives `Train window.png`).
 * `image` stands in for an empty name part, as for a file dropped with no name. A file Yuriful wrote
 * gives a name that `imageFileName` turns back into that same file name, so saving it again never
 * adds a second id. A file with no `-` (never one found by its id) keeps its whole name.
 */
export function imageNameOfFile(fileName: string): string {
  const parts = partsOf(fileName)
  return parts === null ? fileName : `${parts.name || 'image'}${parts.ext}`
}

/**
 * Rule 12: `<name>-<id>.<ext>`. The image's own name without its extension, as written but made
 * safe (`image` when nothing usable is left); every letter and digit of its id, in order and case;
 * an extension that follows its type.
 */
export function imageFileName(asset: { id: string; name: string; type: string }): string {
  const name = String(asset.name ?? '')
  const dot = name.lastIndexOf('.')
  const stem = dot >= 0 ? name.slice(0, dot) : name
  const ext = extensionOf(asset.type, dot >= 0 ? name.slice(dot + 1) : '')
  return `${safeName(stem) || 'image'}-${reducedId(asset.id)}.${ext}`.normalize('NFC')
}

/** The image or video type a file name stands for; '' when its extension is not a type Yuriful writes. */
export function imageTypeOfFileName(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot < 0 ? '' : (TYPE_OF.get(fileName.slice(dot + 1).toLowerCase()) ?? '')
}

/** Lower case; every run of anything but letters (with their marks) and digits of any script becomes one hyphen; no hyphen at either end. */
const tidy = (s: string): string =>
  String(s)
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')

/**
 * Rule 12a: the name given to a pasted image, without id or extension: the board, then the frame it
 * landed in, tidied; `image` when nothing is left. `frameName` is null outside a frame.
 */
export function pastedImageName(boardTitle: string, frameName: string | null): string {
  const parts = [tidy(boardTitle), frameName === null ? '' : tidy(frameName)].filter((p) => p !== '')
  const name = cutTo(parts.join('-'), NAME_MAX).replace(/-+$/, '').normalize('NFC')
  return name === '' || isReserved(name) ? 'image' : name
}

/** A name as Windows and macOS compare it, erring towards calling two names the same (`ΟΣ1` and `οσ1`, `ß` and `SS`). Also how two titles are compared whatever the case (Slice 3 plan, B35). */
export const foldCase = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase()

/**
 * Rule 11: the title as written, made safe, then `.board.jsonl`; `Board` when nothing usable is
 * left. When that name is taken, ` 2`, ` 3` and so on before `.board.jsonl`. `taken` holds the file
 * names already in `boards/`, compared in NFC without regard to case (see `fold`).
 */
export function boardFileName(title: string, taken: ReadonlySet<string>): string {
  const base = safeName(title) || 'Board'
  const used = new Set([...taken].map(foldCase))
  for (let n = 1; ; n++) {
    const name = `${base}${n === 1 ? '' : ` ${n}`}.board.jsonl`
    if (!used.has(foldCase(name))) return name
  }
}

/**
 * Slice 3 plan, B20: whether a board file's name is right for its title. It is when, without
 * `.board.jsonl`, it is exactly what `boardFileName` gives for the title with no other file in the
 * way, or that followed by a space and a number from 2 up ("Moodboard 2" for "Moodboard"). Case counts.
 */
export function isNamedAfter(fileName: string, title: string): boolean {
  const ext = '.board.jsonl'
  if (!fileName.endsWith(ext)) return false
  const stem = fileName.slice(0, -ext.length).normalize('NFC')
  const base = boardFileName(title, new Set()).slice(0, -ext.length)
  if (stem === base) return true
  const n = stem.startsWith(`${base} `) ? stem.slice(base.length + 1) : ''
  return /^[1-9]\d*$/.test(n) && Number(n) >= 2
}

/** The files of a folder by id part, each file once. Read once and shared by every id looked up. */
function filesByPart(fileNames: readonly string[]): Map<string, string[]> {
  const index = new Map<string, string[]>()
  for (const file of new Set(fileNames)) {
    const part = idPartOf(file)
    if (part === null) continue
    const files = index.get(part)
    if (files) files.push(file)
    else index.set(part, [file])
  }
  return index
}

/** The one file whose id part is exactly this id's letters and digits, or null when none is, two are, or the id has none. */
function candidate(id: string, index: Map<string, string[]>): string | null {
  const reduced = typeof id === 'string' ? reducedId(id) : ''
  const files = reduced === '' ? undefined : index.get(reduced)
  return files?.length === 1 ? (files[0] as string) : null
}

/**
 * Which of `fileNames` holds the image with this id, answered for this one id on its own, or null
 * when none does or the names cannot tell (then it counts as missing; never a guess). A file holds
 * the image when its id part is exactly the reduced id, upper and lower case as written. Two files
 * with that id part give null, and so does an id with no letter or digit.
 *
 * A board is loaded with `findImageFiles`, which also gives no file to two of its images whose ids
 * have the same letters and digits.
 */
export function findImageFile(id: string, fileNames: readonly string[]): string | null {
  return candidate(id, filesByPart(fileNames))
}

/**
 * A board's images matched to files all together: one entry per distinct id, in the order given.
 * Each id's candidate is what `findImageFile` gives; a file that is the candidate of two or more
 * ids (ids with the same letters and digits, such as `a-1` and `a1`) is given to none of them.
 */
export function findImageFiles(ids: Iterable<string>, fileNames: readonly string[]): Map<string, string | null> {
  const index = filesByPart(fileNames)
  const found = new Map<string, string | null>()
  for (const id of ids) found.set(id, candidate(id, index)) // a repeated id keeps its first place
  const claims = new Map<string, number>()
  for (const file of found.values()) if (file !== null) claims.set(file, (claims.get(file) ?? 0) + 1)
  for (const [id, file] of found) if (file !== null && (claims.get(file) ?? 0) > 1) found.set(id, null)
  return found
}

