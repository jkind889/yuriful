/**
 * The board file of a vault (agent canvas, Slice 2: docs/agent-canvas-slice-2-plan.md, rules 7 to
 * 10, 22c and 22f). Pure: no Node and no browser, so the tab and the server build the same text.
 *
 *   {"yuriful":"board","format":1,"id":…,"savedBy":…,"title":…,"appearance":{…}}
 *   {"kind":"frame","id":…,…}     one line per frame, back to front
 *   {"kind":"object","id":…,…}    one line per image or text, back to front
 *   {"kind":"wire","id":…,…}      one line per wire, in order
 *
 * A record's keys come in the order of `FIRST_KEYS`, then the rest alphabetically; keys inside a
 * nested value are alphabetical and lists keep their order. Plain line feeds, and one at the end.
 *
 * Reused, not rewritten: what is written is exactly what `serializeDoc` writes for the board as
 * `parseDoc` reads it, and what is read is whatever `parseDoc` makes of the lines put back
 * together. Nothing here knows the record rules. The view is never written.
 */
import { DEFAULT_VIEWPORT, parseDoc, serializeDoc } from './doc.ts'
import type { BoardState } from './ops.ts'
import { DOC_VERSION } from './types.ts'
import type { BoardDoc } from './types.ts'

export const BOARD_FILE_FORMAT = 1

/** Attribution travels with the board. Only the local operation log confers editing rights. */
export interface BoardOrigin {
  agent: string
  run: string
  at: number
  request: string
}

function originOf(value: unknown): { origin?: BoardOrigin } {
  if (!isObj(value)) return {}
  const { agent, run, at, request } = value
  if (typeof agent !== 'string' || !agent.trim() || agent.length > 40 ||
      typeof run !== 'string' || !/^[\w-]{1,128}$/.test(run) ||
      typeof at !== 'number' || !Number.isFinite(new Date(at).getTime()) ||
      typeof request !== 'string' || !request.trim() || request.length > 200 || /[\r\n]/.test(request)) return {}
  return { origin: { agent, run, at, request } }
}

export interface BoardFileMeta {
  origin?: BoardOrigin
  id: string // the board's own id, made when the file is first written
  savedBy: string // the device that saved it last (rule 22c)
}

export type ReadBoardFile =
  | { ok: true; board: BoardState; meta: BoardFileMeta } // the board as `parseDoc` gives it, without the view
  | { ok: false; reason: 'unreadable' | 'newer'; detail: string }

type Rec = Record<string, unknown>
type Kind = 'frame' | 'object' | 'wire'

const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

const FIRST_KEYS = ['id', 'code', 'type', 'name', 'frameId', 'assetId', 'captionOf', 'noteFile', 'left', 'top', 'width', 'height', 'angle', 'scaleX', 'scaleY']
const RANK = new Map(FIRST_KEYS.map((k, i) => [k, i]))
const KINDS: readonly string[] = ['frame', 'object', 'wire']
/** Keys no record has, and which an object read from a file must never be given. */
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype'])

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * JSON text of `value` with the keys of every object in alphabetical order, at every depth. A key
 * whose value is undefined is left out and an undefined list item is `null`, as `JSON.stringify` does.
 */
export function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : sortedJson(v))).join(',')}]`
  if (isObj(value)) {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(byName)
    return `{${keys.map((k) => `${JSON.stringify(k)}:${sortedJson(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function recordLine(kind: Kind, rec: object): string {
  const r = rec as Rec
  const keys = Object.keys(r)
    .filter((k) => r[k] !== undefined)
    .sort((a, b) => (RANK.get(a) ?? FIRST_KEYS.length) - (RANK.get(b) ?? FIRST_KEYS.length) || byName(a, b))
  return `{"kind":${JSON.stringify(kind)}${keys.map((k) => `,${JSON.stringify(k)}:${sortedJson(r[k])}`).join('')}}`
}

const docOf = (board: BoardState): BoardDoc => ({
  version: DOC_VERSION,
  title: board.title,
  frames: board.frames,
  objects: board.objects,
  ...(board.wires && board.wires.length > 0 && { wires: board.wires }),
  viewport: { ...DEFAULT_VIEWPORT },
  ...(board.appearance && { appearance: board.appearance }),
})

const stateOf = (doc: BoardDoc): BoardState => ({
  frames: doc.frames,
  objects: doc.objects,
  ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
  title: doc.title,
  ...(doc.appearance && { appearance: doc.appearance }),
})

/**
 * The text of a board file (rule 7), or null when this board would not load again (rule 9) or the
 * meta could not be read back (an empty id, a device name that is not text). The view is not written.
 *
 * The board is first read the way a load reads it (`parseDoc` of what `serializeDoc` stores), so
 * what is written is already what a read gives back: reading the file and writing it again gives
 * the same text, even for a board holding something a load drops (a caption of a missing image).
 */
export function writeBoardFile(board: BoardState, meta: BoardFileMeta): string | null {
  if (typeof meta?.id !== 'string' || meta.id === '' || typeof meta.savedBy !== 'string') return null
  if (meta.origin !== undefined && !originOf(meta.origin).origin) return null
  let stored
  try {
    // `parseDoc` refuses exactly what `isLoadableDoc` refuses: it is the same walk.
    const loaded = parseDoc(serializeDoc(docOf(board)))
    if (!loaded) return null
    stored = serializeDoc(loaded)
  } catch {
    return null
  }
  const head =
    `{"yuriful":"board","format":${BOARD_FILE_FORMAT},"id":${JSON.stringify(meta.id)},"savedBy":${JSON.stringify(meta.savedBy)},` +
    `"title":${JSON.stringify(stored.title)}${meta.origin ? `,"origin":${sortedJson(meta.origin)}` : ''}${stored.appearance ? `,"appearance":${sortedJson(stored.appearance)}` : ''}}`
  const lines = [head]
  if ('frames' in stored) for (const f of stored.frames) lines.push(recordLine('frame', f))
  for (const o of stored.objects) lines.push(recordLine('object', o))
  if ('wires' in stored) for (const w of stored.wires ?? []) lines.push(recordLine('wire', w))
  return `${lines.join('\n')}\n`
}

const unreadable = (detail: string): ReadBoardFile => ({ ok: false, reason: 'unreadable', detail })

/** The first forbidden key held anywhere in `value`, or null. */
function forbiddenKey(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const v of value) {
      const k = forbiddenKey(v)
      if (k) return k
    }
    return null
  }
  if (!isObj(value)) return null
  for (const k of Object.keys(value)) {
    if (FORBIDDEN.has(k)) return k
    const inner = forbiddenKey(value[k])
    if (inner) return inner
  }
  return null
}

/** One line read as a record, or why it cannot be. `n` is the line's number, counted from 1. */
function readLine(line: string, n: number): Rec | string {
  let v: unknown
  try {
    v = JSON.parse(line)
  } catch {
    return line.trim() === '' ? `line ${n} is empty` : `line ${n} is not JSON`
  }
  if (!isObj(v)) return `line ${n} is not a record`
  const k = forbiddenKey(v)
  return k ? `line ${n} holds a key named "${k}"` : v
}

const docFrom = (head: Rec, lists: Record<Kind, Rec[]>): Rec => ({
  version: 5, // the newest stored shape: frames, wires and videos are always read
  title: head.title,
  frames: lists.frame,
  objects: lists.object,
  wires: lists.wire,
  viewport: { ...DEFAULT_VIEWPORT },
  ...(head.appearance !== undefined && { appearance: head.appearance }),
})

/** Why the loader refuses these records, as a person could read it. Run only once it has. */
function refusal(rows: Array<{ kind: Kind; rec: Rec; n: number }>): string {
  const empty = (): Record<Kind, Rec[]> => ({ frame: [], object: [], wire: [] })
  const noun: Record<Kind, string> = { frame: 'frame', object: 'item', wire: 'wire' }
  for (const { kind, rec, n } of rows) {
    const lists = empty()
    lists[kind].push(rec)
    if (!parseDoc(docFrom({}, lists))) return `line ${n}: this ${noun[kind]} cannot be loaded`
  }
  const seen = new Map<unknown, number>()
  for (const { rec, n } of rows) {
    const first = seen.get(rec.id)
    if (first !== undefined) return `lines ${first} and ${n} use the same id`
    seen.set(rec.id, n)
  }
  return 'the board in it cannot be loaded'
}

function read(text: string): ReadBoardFile {
  if (typeof text !== 'string') return unreadable('it is not text')
  const lines = (text.startsWith('\uFEFF') ? text.slice(1) : text).split(/\r?\n/)
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  if (lines.length === 0) return unreadable('it is empty')

  const head = readLine(lines[0] as string, 1)
  if (typeof head === 'string' || head.yuriful !== 'board') return unreadable('its first line is not the line of a Yuriful board')
  if (typeof head.format === 'number' && head.format > BOARD_FILE_FORMAT) return { ok: false, reason: 'newer', detail: `it was saved by a newer Yuriful (format ${head.format})` }
  if (head.format !== BOARD_FILE_FORMAT) return unreadable(`its format is ${JSON.stringify(head.format) ?? 'missing'}`)
  if (typeof head.id !== 'string' || head.id === '') return unreadable('its first line does not give the board an id')
  if (head.savedBy !== undefined && typeof head.savedBy !== 'string') return unreadable('its first line names the device that saved it with something other than text')

  const lists: Record<Kind, Rec[]> = { frame: [], object: [], wire: [] }
  const rows: Array<{ kind: Kind; rec: Rec; n: number }> = []
  for (let i = 1; i < lines.length; i++) {
    const row = readLine(lines[i] as string, i + 1)
    if (typeof row === 'string') return unreadable(row)
    const { kind, ...rec } = row
    if (typeof kind !== 'string' || !KINDS.includes(kind)) return unreadable(`line ${i + 1} is not a frame, an item or a wire`)
    lists[kind as Kind].push(rec)
    rows.push({ kind: kind as Kind, rec, n: i + 1 })
  }
  const doc = parseDoc(docFrom(head, lists))
  if (!doc) return unreadable(refusal(rows))
  return { ok: true, board: stateOf(doc), meta: { id: head.id, savedBy: typeof head.savedBy === 'string' ? head.savedBy : '', ...originOf(head.origin) } }
}

/**
 * Reads a board file. Accepts `\n` and `\r\n` (and a leading byte order mark). Never throws: a file
 * from a newer Yuriful gives `newer`, anything else that is not a board file gives `unreadable`
 * with a short reason.
 */
export function readBoardFile(text: string): ReadBoardFile {
  try {
    return read(text)
  } catch {
    // A value too deep to walk, or anything else no file of ours holds.
    return unreadable('it holds something that cannot be read')
  }
}
