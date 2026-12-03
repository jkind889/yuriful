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
 * app's UUIDs are never taken for that last `-`, and a file's id part is compared with an id
 * reduced the same way. Eight characters of the reduced id, or more where eight would be shared;
 * a reduced id shorter than eight is written whole and matches only itself.
 */

const REFUSED = /[<>:"/\\|?*\p{Cc}]/gu
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i
const NAME_MAX = 60
const ID_LENGTH = 8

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
const reducedId = (id: string): string => String(id).replace(/[^\p{L}\p{N}]/gu, '')

/** The id part of a file name: whatever follows the last `-` before the extension, or null when it has no `-`. */
export function idPartOf(fileName: string): string | null {
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  const dash = stem.lastIndexOf('-')
  return dash < 0 ? null : stem.slice(dash + 1)
}

/**
 * Rule 12: `<name>-<id>.<ext>`. The image's own name without its extension, as written but made
 * safe (`image` when nothing usable is left); eight characters of its reduced id, or all of a shorter one;
 * an extension that follows its type. `idPart` is for the server, from `imageIdPart`, when eight
 * characters are already taken by another image.
 */
export function imageFileName(asset: { id: string; name: string; type: string }, idPart?: string): string {
  const name = String(asset.name ?? '')
  const dot = name.lastIndexOf('.')
  const stem = dot >= 0 ? name.slice(0, dot) : name
  const ext = extensionOf(asset.type, dot >= 0 ? name.slice(dot + 1) : '')
  return `${safeName(stem) || 'image'}-${reducedId(idPart ?? reducedId(asset.id).slice(0, ID_LENGTH))}.${ext}`.normalize('NFC')
}

/** The image type a file name stands for; '' when its extension is not an image type Yuriful writes. */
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

/** A name as Windows and macOS compare it, erring towards calling two names the same (`ΟΣ1` and `οσ1`, `ß` and `SS`). */
const fold = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase()

/**
 * Rule 11: the title as written, made safe, then `.board.jsonl`; `Board` when nothing usable is
 * left. When that name is taken, ` 2`, ` 3` and so on before `.board.jsonl`. `taken` holds the file
 * names already in `boards/`, compared in NFC without regard to case (see `fold`).
 */
export function boardFileName(title: string, taken: ReadonlySet<string>): string {
  const base = safeName(title) || 'Board'
  const used = new Set([...taken].map(fold))
  for (let n = 1; ; n++) {
    const name = `${base}${n === 1 ? '' : ` ${n}`}.board.jsonl`
    if (!used.has(fold(name))) return name
  }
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

/**
 * The one matching rule. A part of eight or more characters fits a reduced id that begins with it,
 * and the longest fitting part wins; a shorter part fits only the whole reduced id. Two files with
 * the winning part, or none, give null.
 */
function candidate(id: string, index: Map<string, string[]>): string | null {
  const reduced = typeof id === 'string' ? reducedId(id) : ''
  if (reduced === '') return null
  let files = reduced.length < ID_LENGTH ? index.get(reduced) : undefined
  for (let n = reduced.length; n >= ID_LENGTH && !files; n--) files = index.get(reduced.slice(0, n))
  return files?.length === 1 ? (files[0] as string) : null
}

/**
 * Which of `fileNames` holds the image with this id, answered for this one id on its own, or null
 * when none does or the names cannot tell (then it counts as missing; never a guess). Each file's id
 * part is compared with the reduced id: a part of eight or more characters matches when the reduced
 * id begins with it, and the longest such part wins; a shorter part matches only the whole reduced
 * id. Two files with the longest part give null, and so does an id with no letter or digit.
 *
 * A board is loaded with `findImageFiles`, never with this one image at a time: with a file not yet
 * arrived, one id alone can fit another image's file.
 */
export function findImageFile(id: string, fileNames: readonly string[]): string | null {
  return candidate(id, filesByPart(fileNames))
}

/**
 * A board's images matched to files all together: one entry per distinct id, in the order given.
 * Each id's candidate is what `findImageFile` gives; a file that is the candidate of two or more
 * ids is given to none of them, so a picture that has not arrived never shows as another picture.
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

/**
 * For the server: the id part a new image file needs so that `findImageFile` finds it, and finds
 * every other image where it did before. Works on reduced ids throughout, so it never holds a `-`.
 * It is the shortest beginning of the reduced id, eight characters or more, longer than any part in
 * `fileNames` that the reduced id begins with (a file no board uses any more counts too), and the
 * beginning of no other id in `otherIds` (the other images the vault knows). A reduced id shorter
 * than eight is its own part.
 *
 * Null when no part can tell this id from another: an id with no letter or digit, two ids that
 * reduce to the same text, or a reduced id that is the beginning of another's. The app never makes
 * such ids (a known limit).
 */
export function imageIdPart(id: string, fileNames: readonly string[], otherIds: Iterable<string>): string | null {
  const reduced = reducedId(id)
  const others = [...otherIds].filter((o) => o !== id).map(reducedId)
  if (reduced === '' || others.includes(reduced)) return null
  if (reduced.length < ID_LENGTH) return reduced
  let shortest = ID_LENGTH
  for (const file of fileNames) {
    const part = idPartOf(file)
    if (part !== null && part.length >= ID_LENGTH && reduced.startsWith(part)) shortest = Math.max(shortest, part.length + 1)
  }
  for (let n = shortest; n <= reduced.length; n++) {
    const part = reduced.slice(0, n)
    if (!others.some((o) => o.startsWith(part))) return part
  }
  return null
}
