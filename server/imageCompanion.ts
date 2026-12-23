/// <reference types="node" />
/**
 * An image's companion file (agent canvas Slice 11, rules 11 to 13 and 76 in
 * docs/agent-canvas-spec.md): `assets/<image stem>.md`, beside the picture, holding your
 * description, an agent's description, the source the picture came from and its main colours.
 *
 * The file is plain Markdown a person can read and edit in any editor:
 *
 * ```text
 * ---
 * image: "hero-ref-3f2a.png"
 * source: "https://example.com/page"
 * colours: ["#c8402a", "#1d2b44"]
 * ---
 *
 * ## Your description
 *
 * Warm grain, like a photo left in the sun.
 *
 * ## Agent description
 *
 * A red sleeve on a navy ground.
 * ```
 *
 * - The `image` line marks the file as this picture's companion. A `.md` file at that path without
 *   it, or naming another picture, is someone else's: it is read as no companion and never written.
 * - Only the two known headings divide the body. Anything before the first one, and any other
 *   front-matter line, is kept exactly as it was on every write. A line in a description that is
 *   exactly a known heading is written with a leading backslash and read back without it.
 * - Your description and the agent's are separate (rule 12). An agent can only fill a missing agent
 *   description; it never touches yours. Your edits name the `revision` they were made against (a
 *   short hash of your description, '' when there is none); an edit made against older words is refused.
 * - The picture's bytes are only ever read (rule 13). Colours are worked out once from a small
 *   copy of the picture and stored; a picture that cannot be decoded is remembered for as long as
 *   the server runs, so it is not decoded again until its file changes.
 * - Every write goes to a temporary file in `assets/` and is moved over the companion only while the
 *   companion is still the one that was read, so a manual edit or another writer in between is never
 *   lost: the change is worked out again on what is there now. A stop part way leaves the old file.
 *
 * Node only.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { imageTypeOfFileName } from '../src/model/vaultNames.ts'
import { asCannotWrite, placeNew, readOrNull, replaceWithRetry, tempPath, writeFlushed, writingIn } from './files.ts'
import { imageInfo } from './imageInfo.ts'

export interface ImageDetails {
  /** Your description; '' when there is none. */
  owner: string
  /** An agent's description; '' when there is none. */
  agent: string
  /** The page or file the picture came from; '' when it is not known. */
  source: string
  /** The picture's main colours as `#rrggbb`, most of the picture first; none until worked out or when it cannot be decoded. */
  colours: string[]
  /** What an edit of your description names to show it was made against these words; '' when there is no description. */
  revision: string
}

/** `check` runs right before an agent's description is written, on the details it will be written into, and throws to refuse. */
export type CompanionEdit = { owner: string; revision: string } | { agent: string; check?: (now: { revision: string }) => void }

export const OWNER_HEADING = '## Your description'
export const AGENT_HEADING = '## Agent description'

/** A picture file larger than this is not decoded for its colours. */
export const COLOUR_SOURCE_MAX_BYTES = 64 * 1024 * 1024
/** A picture with more pixels than this, by its header, is not decoded for its colours. */
export const COLOUR_SOURCE_MAX_PIXELS = 120_000_000
/** The longest side of the small copy colours are counted on. */
export const COLOUR_SAMPLE_SIDE = 64
/** At most this many colours are kept. */
export const MAX_COLOURS = 5
/** How long a companion held by another program is waited for before a write gives up. */
const HELD_WAIT_MS = 2000
/** How many times a write is worked out again when the companion changed under it. */
const WRITE_ATTEMPTS = 5

const EMPTY: ImageDetails = { owner: '', agent: '', source: '', colours: [], revision: '' }

type Canvas = typeof import('@napi-rs/canvas')
/** The vault command's Vite runner closes after startup: load the native decoder through Node, as `vault.ts` does. */
const canvasLib = (): Canvas => createRequire(import.meta.url)('@napi-rs/canvas') as Canvas

// ---------------------------------------------------------------------------------------------
// Names

/** Throws unless `file` is the plain name of a picture (no folder, an image extension). */
function checkImageName(file: string): void {
  if (typeof file !== 'string' || file === '' || file !== path.basename(file) || file.includes('/') || file.includes('\\') || file === '.' || file === '..') {
    throw new Error(`"${String(file)}" is not the name of a picture in assets/; give the file name alone, such as hero-ref-3f2a.png.`)
  }
  if (!imageTypeOfFileName(file)) throw new Error(`"${file}" is not a picture Yuriful reads; companions belong to image files in assets/.`)
}

const stemOf = (file: string): string => file.slice(0, file.lastIndexOf('.'))

/** The companion's path for the picture `file` in `folder`. */
export function companionPath(folder: string, file: string): string {
  checkImageName(file)
  return path.join(folder, 'assets', `${stemOf(file)}.md`)
}

// ---------------------------------------------------------------------------------------------
// The file's text

interface Parsed {
  /** Front-matter lines that are not ours, in order, exactly as found. */
  extraMeta: string[]
  /** Whatever came before the first known heading, exactly as found (without the blank line before it). */
  preamble: string
  /** Whether the known headings were found in the file. */
  hasOwner: boolean
  hasAgent: boolean
  /** Which known heading came first, so a rewrite keeps the person's order. */
  agentFirst: boolean
  details: Omit<ImageDetails, 'revision'>
}

const KNOWN = new Set([OWNER_HEADING.toLowerCase(), AGENT_HEADING.toLowerCase()])
const headingOf = (line: string): 'owner' | 'agent' | null => {
  const l = line.trim().toLowerCase()
  return l === OWNER_HEADING.toLowerCase() ? 'owner' : l === AGENT_HEADING.toLowerCase() ? 'agent' : null
}

/** Whether a line would read as one of the known headings once any leading backslashes are taken off. */
const headingLike = (line: string): boolean => KNOWN.has(line.trim().replace(/^\\+/, '').trim().toLowerCase())

/** A description's text for the file: a line that would read as a known heading gets one more leading backslash. */
const escapeText = (text: string): string =>
  text
    .split('\n')
    .map((line) => (headingLike(line) ? `\\${line}` : line))
    .join('\n')

/** The inverse of `escapeText`. */
const unescapeText = (text: string): string =>
  text
    .split('\n')
    .map((line) => (line.trim().startsWith('\\') && headingLike(line) ? line.replace('\\', '') : line))
    .join('\n')

/** Line endings as `\n`, no byte-order mark, no blank lines at either end, no trailing spaces on the last line. */
const tidyText = (text: string): string => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, '')

const quote = (s: string): string => JSON.stringify(s)
const unquote = (raw: string): string => {
  const v = raw.trim()
  if (v.startsWith('"')) {
    try {
      const out: unknown = JSON.parse(v)
      if (typeof out === 'string') return out
    } catch {
      /* read as written */
    }
    return v.replace(/^"|"$/g, '')
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'")
  return v
}
const coloursOf = (raw: string): string[] => (raw.match(/#[0-9a-fA-F]{6}\b/g) ?? []).map((c) => c.toLowerCase())

/** The companion's text read as ours for the picture `file`; null when it is not this picture's companion. */
function parse(text: string, file: string): Parsed | null {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  if (lines[0]?.trim() !== '---') return null
  const close = lines.findIndex((l, i) => i > 0 && (l.trim() === '---' || l.trim() === '...'))
  if (close < 0) return null

  let image: string | null = null
  let source = ''
  let colours: string[] = []
  const extraMeta: string[] = []
  for (const line of lines.slice(1, close)) {
    const m = /^(image|source|colours):(.*)$/.exec(line)
    if (!m) {
      extraMeta.push(line)
      continue
    }
    const value = m[2]!
    if (m[1] === 'image') image = unquote(value)
    else if (m[1] === 'source') source = unquote(value)
    else colours = coloursOf(value)
  }
  if (image !== file) return null

  const body = lines.slice(close + 1)
  const sections: { owner: string[] | null; agent: string[] | null } = { owner: null, agent: null }
  const preamble: string[] = []
  let current: string[] = preamble
  let agentFirst = false
  for (const line of body) {
    const h = headingOf(line)
    if (h && sections[h] === null) {
      if (h === 'agent' && sections.owner === null) agentFirst = true
      sections[h] = []
      current = sections[h]!
      continue
    }
    current.push(line)
  }
  const section = (s: string[] | null) => (s === null ? '' : unescapeText(tidyText(s.join('\n'))))
  return {
    extraMeta,
    preamble: preamble.join('\n').replace(/^\n+/, '').replace(/\s+$/, ''),
    hasOwner: sections.owner !== null,
    hasAgent: sections.agent !== null,
    agentFirst,
    details: { owner: section(sections.owner), agent: section(sections.agent), source, colours },
  }
}

/** The companion's text: our front matter, the person's other lines and preamble kept, then the two descriptions. */
function render(file: string, p: Parsed): string {
  const d = p.details
  const meta = [`image: ${quote(file)}`, `source: ${quote(d.source)}`, `colours: [${d.colours.map(quote).join(', ')}]`, ...p.extraMeta]
  const block = (heading: string, text: string) => (text ? `${heading}\n\n${escapeText(text)}\n` : `${heading}\n`)
  const owner = block(OWNER_HEADING, d.owner)
  const agent = block(AGENT_HEADING, d.agent)
  const parts = ['---', ...meta, '---', '']
  if (p.preamble) parts.push(p.preamble, '')
  parts.push(...(p.agentFirst ? [agent, owner] : [owner, agent]).join('\n').split('\n'))
  return `${parts.join('\n').replace(/\n+$/, '')}\n`
}

const revisionOf = (owner: string): string => (owner ? createHash('sha256').update(owner, 'utf8').digest('hex').slice(0, 12) : '')

const withRevision = (d: Omit<ImageDetails, 'revision'>): ImageDetails => ({ ...d, colours: [...d.colours], revision: revisionOf(d.owner) })

/** Exact bytes expected for a newly generated proposal companion, without any personal edits. */
export function proposalCompanion(file: string, source: string, colours: string[]): string {
  const p = fresh()
  p.details.source = oneLine(source)
  p.details.colours = colours
  return render(file, p)
}

const fresh = (): Parsed => ({ extraMeta: [], preamble: '', hasOwner: false, hasAgent: false, agentFirst: false, details: { owner: '', agent: '', source: '', colours: [] } })

// ---------------------------------------------------------------------------------------------
// Reading

/**
 * What the companion of the picture `file` (a name in `folder/assets/`) holds. Writes nothing.
 * Gives empty details when there is no companion, when the file there is not this picture's
 * companion, or when it cannot be read.
 */
export function readCompanion(folder: string, file: string): ImageDetails {
  const target = companionPath(folder, file)
  let bytes: Buffer | null
  try {
    if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) return { ...EMPTY, colours: [] }
    bytes = readOrNull(target)
  } catch {
    return { ...EMPTY, colours: [] }
  }
  const parsed = bytes === null ? null : parse(bytes.toString('utf8'), file)
  return parsed ? withRevision(parsed.details) : { ...EMPTY, colours: [] }
}

// ---------------------------------------------------------------------------------------------
// Colours

/** Colours worked out per picture file, with the file's size and time, so a picture is decoded once while it is unchanged. */
const colourCache = new Map<string, { size: number; mtimeMs: number; colours: string[] }>()
const COLOUR_CACHE_LIMIT = 1000

const hex = (r: number, g: number, b: number): string => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`

/**
 * The main colours of an RGBA pixel buffer, most of the picture first: pixels counted in buckets of
 * 16 levels a channel, near buckets merged, each colour the average of its pixels. Mostly see-through
 * pixels are not counted; a colour covering under 2% of the counted pixels is dropped.
 */
export function paletteOf(rgba: Uint8ClampedArray | Uint8Array): string[] {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  let total = 0
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3]! < 128) continue
    const r = rgba[i]!
    const g = rgba[i + 1]!
    const b = rgba[i + 2]!
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const s = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    s.n++
    s.r += r
    s.g += g
    s.b += b
    buckets.set(key, s)
    total++
  }
  if (total === 0) return []
  const sorted = [...buckets.values()].sort((a, b) => b.n - a.n)
  const groups: { n: number; r: number; g: number; b: number }[] = []
  const near = 48 * 48
  for (const s of sorted) {
    const [r, g, b] = [s.r / s.n, s.g / s.n, s.b / s.n]
    const into = groups.find((c) => {
      const dr = c.r / c.n - r
      const dg = c.g / c.n - g
      const db = c.b / c.n - b
      return dr * dr + dg * dg + db * db < near
    })
    if (into) {
      into.n += s.n
      into.r += s.r
      into.g += s.g
      into.b += s.b
    } else groups.push({ ...s })
  }
  return groups
    .filter((c) => c.n / total >= 0.02)
    .sort((a, b) => b.n - a.n)
    .slice(0, MAX_COLOURS)
    .map((c) => hex(c.r / c.n, c.g / c.n, c.b / c.n))
}

/** The picture's main colours, decoded from a small copy; none when it is too large or cannot be decoded. Remembered while the file is unchanged. */
async function coloursOfPicture(picturePath: string): Promise<string[]> {
  // Videos share the Markdown companion format. Never decode them as raster images.
  if (imageTypeOfFileName(picturePath).startsWith('video/')) return []
  const stat = await fs.promises.stat(picturePath)
  const known = colourCache.get(picturePath)
  if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return [...known.colours]
  let colours: string[] = []
  try {
    if (stat.size <= COLOUR_SOURCE_MAX_BYTES) {
      const bytes = await fs.promises.readFile(picturePath)
      const header = imageInfo(bytes)
      if (header && header.width * header.height <= COLOUR_SOURCE_MAX_PIXELS) {
        const lib = canvasLib()
        const picture = await lib.loadImage(bytes)
        if (picture.width > 0 && picture.height > 0) {
          const scale = Math.min(1, COLOUR_SAMPLE_SIDE / Math.max(picture.width, picture.height))
          const w = Math.max(1, Math.round(picture.width * scale))
          const h = Math.max(1, Math.round(picture.height * scale))
          const canvas = lib.createCanvas(w, h)
          const ctx = canvas.getContext('2d')
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(picture, 0, 0, w, h)
          colours = paletteOf(ctx.getImageData(0, 0, w, h).data)
        }
      }
    }
  } catch {
    colours = []
  }
  if (colourCache.size >= COLOUR_CACHE_LIMIT) colourCache.delete(colourCache.keys().next().value!)
  colourCache.set(picturePath, { size: stat.size, mtimeMs: stat.mtimeMs, colours })
  return [...colours]
}

/** Forgets every remembered colour; for tests. */
export function forgetColoursForTests(): void {
  colourCache.clear()
}

// ---------------------------------------------------------------------------------------------
// Writing

/** One write at a time per companion in this server, so two of its own writes never race. */
const queues = new Map<string, Promise<unknown>>()
function oneAtATime<T>(key: string, run: () => Promise<T>): Promise<T> {
  const before = queues.get(key) ?? Promise.resolve()
  const next = before.then(run, run)
  const settled = next.then(
    () => undefined,
    () => undefined,
  )
  queues.set(key, settled)
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return next
}

/** The picture's path; throws a helpful Error when it is not in `assets/`. */
function picturePathOf(folder: string, file: string): string {
  const full = path.join(folder, 'assets', file)
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(full)
  } catch {
    throw new Error(`There is no picture named ${file} in assets/.`)
  }
  if (!stat.isFile()) throw new Error(`There is no picture named ${file} in assets/.`)
  return full
}

/**
 * Applies `change` to the companion and writes it when it changed, again on what is there now if the
 * file changed under the write. `change` gets the companion as read (a fresh one when there is none)
 * and may throw to refuse. A file that is someone else's is never written: `foreign` decides what then.
 */
async function rewrite(folder: string, file: string, change: (p: Parsed) => void, foreign: () => ImageDetails): Promise<ImageDetails> {
  const target = companionPath(folder, file)
  const assets = path.dirname(target)
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw Error('The description path is already in use.')
    const before = readOrNull(target)
    const found = before === null ? fresh() : parse(before.toString('utf8'), file)
    if (found === null) return foreign()
    const was = JSON.stringify(found.details)
    change(found)
    // Nothing to change: the file is left exactly as it is, however the person laid it out.
    if (before !== null && JSON.stringify(found.details) === was) return withRevision(found.details)
    const text = render(file, found)

    const temp = tempPath(assets, 'companion')
    writingIn(assets, () => writeFlushed(temp, text))
    try {
      if (before === null) {
        if (writingIn(assets, () => placeNew(temp, target))) return withRevision(found.details)
        continue
      }
      let moved: 'moved' | 'busy' | 'changed'
      try {
        moved = await replaceWithRetry(temp, target, HELD_WAIT_MS, () => {
          try {
            const now = readOrNull(target)
            return now !== null && now.equals(before)
          } catch {
            return null
          }
        })
      } catch (e) {
        throw asCannotWrite(e, assets)
      }
      if (moved === 'moved') return withRevision(found.details)
      if (moved === 'busy') throw new Error(`${path.basename(target)} is held by another program; try again when it lets go.`)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
  throw new Error(`${path.basename(target)} kept changing while Yuriful wrote it; try again.`)
}

const oneLine = (s: string | undefined): string => String(s ?? '').replace(/[\r\n]+/g, ' ').trim()

/**
 * The companion of the picture `file`, made or completed: its colours worked out once, and `source`
 * and an initial agent description `agent` remembered only where it has none. Anything already in it
 * is kept. A file at the companion's path that is someone else's is left alone, and the details are
 * given with the colours only. Throws a helpful Error when there is no such picture.
 */
export async function ensureCompanion(folder: string, file: string, source?: string, agent?: string): Promise<ImageDetails> {
  const target = companionPath(folder, file)
  return oneAtATime(target, async () => {
    const picture = picturePathOf(folder, file)
    const wanted = { source: oneLine(source), agent: tidyText(String(agent ?? '')) }
    // Colours are worked out before the write so the write itself never waits on a decode.
    const current = readCompanion(folder, file)
    const colours = current.colours.length > 0 ? current.colours : await coloursOfPicture(picture)
    return rewrite(
      folder,
      file,
      (p) => {
        if (p.details.colours.length === 0) p.details.colours = [...colours]
        if (!p.details.source && wanted.source) p.details.source = wanted.source
        if (!p.details.agent && wanted.agent) p.details.agent = wanted.agent
      },
      () => ({ ...EMPTY, colours }),
    )
  })
}

/**
 * Changes one party's description of the picture `file`, keeping the other's, the source and the
 * colours (made first when the companion has none).
 *
 * - `{ owner, revision }`: your description becomes `owner` ('' clears it). Refused when `revision`
 *   is not the current one, because your description changed since the edit began.
 * - `{ agent }`: fills a missing agent description. Refused when there already is one, and when
 *   `agent` is empty. It never touches your description.
 *
 * Throws a plain Error saying why when an edit is refused, when there is no such picture, or when
 * the file at the companion's path is not Yuriful's.
 */
export async function updateCompanion(folder: string, file: string, edit: CompanionEdit): Promise<ImageDetails> {
  const target = companionPath(folder, file)
  return oneAtATime(target, async () => {
    const picture = picturePathOf(folder, file)
    const current = readCompanion(folder, file)
    const colours = current.colours.length > 0 ? current.colours : await coloursOfPicture(picture)
    const isOwner = 'owner' in edit
    const words = tidyText(String(isOwner ? edit.owner : edit.agent))
    if (!isOwner && !words) throw new Error(`An agent description of ${file} needs some words.`)
    return rewrite(
      folder,
      file,
      (p) => {
        if (p.details.colours.length === 0) p.details.colours = [...colours]
        if (isOwner) {
          if (String(edit.revision ?? '') !== revisionOf(p.details.owner)) {
            throw new Error(`The description of ${file} changed since this edit began. Choose Try again to replace the newer description with your words.`)
          }
          p.details.owner = words
        } else {
          edit.check?.({ revision: revisionOf(p.details.owner) })
          if (p.details.agent) throw new Error(`${file} already has an agent description; an agent can only fill a missing one.`)
          p.details.agent = words
        }
      },
      () => {
        throw new Error(`${path.basename(target)} in assets/ is not Yuriful's companion of ${file}, so Yuriful leaves it alone.`)
      },
    )
  })
}
