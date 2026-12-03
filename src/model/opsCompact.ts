/**
 * The small form of a list of operations (agent canvas, Slice 2: docs/agent-canvas-slice-2-plan.md,
 * rule 23). The history file stores it and the tab sends it (rule 14a). Pure: no Node, no browser.
 *
 * ## The shape
 *
 * A JSON array with one entry per operation, in the same order. Each entry is the operation of
 * Slice 1 (`src/model/ops.ts`) exactly as it is, except a `set` that changes a long value. There,
 * a field whose old and new values are both text, or both lists or objects, and whose change costs
 * fewer bytes than the two values, leaves `set` and `was.set` and is stated in `d` instead:
 *
 *   {"op":"set","stack":"object","id":"t1","was":{},"d":{"text":["s",29999,29999,"o2r4vb",""," and five more words here"]}}
 *
 * (five words added to a 5,000-word card: 120 bytes, where the operation itself is 60,108).
 *
 * `d[field]` is `[kind, at, length, check, removed, inserted]`:
 *
 * - `kind`: `"s"` when the field is text, cut as it is; `"j"` when it is a list or an object, cut as
 *   its JSON text with the keys of every object in alphabetical order and no spaces (`sortedJson`);
 *   `"o"` when it is a list of ranges (every item has whole-number `start` and `end`, as a text's
 *   `spans`), cut as the JSON text of the list with each `start` counted from the `start` before it
 *   (the first from 0) and each `end` from its own `start`. Words typed in the middle of a long card
 *   then change one range of that text instead of every range after them.
 * - `at`: where the change starts, in UTF-16 code units of that text. Never inside a surrogate pair.
 * - `length` and `check`: the length of the old text and its 32-bit FNV-1a hash in base 36, so that a
 *   change is never made whole onto a value other than the one it was made on.
 * - `removed`: the old text from `at` that the change replaced; `inserted`: the text put in its place.
 *
 * The old value is the field as the board holds it; the new one is
 * `old.slice(0, at) + inserted + old.slice(at + removed.length)`, read back for `"j"` and `"o"`.
 * `set` and `was.set` are left out when nothing is left in them; `was` is always there.
 *
 * Nothing is lost: given the board before, every line expands to the operation it was. A line can
 * also be taken back from the board after it alone, since the new text holds `inserted` at `at`.
 * A removed record is kept whole for that reason, even when it is long.
 *
 * Reused, not rewritten: `applyOps` (the apply rules and their checks, for every operation) and
 * `OpError`; `sortedJson` from the board file.
 */
import { sortedJson } from './boardFile.ts'
import { valuesEqual } from './doc.ts'
import { applyOps, OpError } from './ops.ts'
import type { BoardState, Op, OpStack } from './ops.ts'

/** The small form of rule 23, as documented above. Kept `unknown` so that anything may be handed to `expandOps`. */
export type CompactOp = unknown

/** `[kind, at, length, check, removed, inserted]`, as documented above. */
export type CompactDelta = [kind: 's' | 'j' | 'o', at: number, length: number, check: string, removed: string, inserted: string]

type Rec = Record<string, unknown>
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff
const size = (v: unknown): number => JSON.stringify(v).length
const STACKS: readonly string[] = ['frame', 'object', 'wire']
const NOUN: Record<OpStack, string> = { frame: 'frame', object: 'item', wire: 'wire' }
/** Deeper than any operation the app makes (a rich text nests blocks six deep); deeper is refused. */
const MAX_DEPTH = 100

/** FNV-1a over the UTF-16 code units of `s`, in base 36. */
function checksum(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

/** The part of `b` that differs from `a`: `[at, removed, inserted]`, never cutting a surrogate pair. */
function cut(a: string, b: string): [number, string, string] {
  const max = Math.min(a.length, b.length)
  let p = 0
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++
  if (p > 0 && isHigh(a.charCodeAt(p - 1))) p--
  let s = 0
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++
  if (s > 0 && isLow(a.charCodeAt(a.length - s))) s--
  return [p, a.slice(p, a.length - s), b.slice(p, b.length - s)]
}

type Kind = CompactDelta[0]

const isRanges = (v: unknown): v is Rec[] => Array.isArray(v) && v.every((r) => isObj(r) && Number.isSafeInteger(r.start) && Number.isSafeInteger(r.end))

/** A list of ranges with each `start` counted from the one before and each `end` from its `start`, or back (`back`). */
function shifted(list: Rec[], back: boolean): Rec[] {
  let prev = 0
  return list.map((r) => {
    const start = back ? prev + (r.start as number) : (r.start as number) - prev
    const end = back ? start + (r.end as number) : (r.end as number) - (r.start as number)
    prev = back ? start : (r.start as number)
    return { ...r, start, end }
  })
}

/** The text a delta of this kind cuts, or null when `v` is not a value of that kind. */
function textOf(kind: Kind, v: unknown): string | null {
  if (kind === 's') return typeof v === 'string' ? v : null
  if (kind === 'o') return isRanges(v) ? sortedJson(shifted(v, false)) : null
  return typeof v === 'object' && v !== null ? sortedJson(v) : null
}

/** The value a text of this kind stands for. Throws when it stands for none. */
function valueOf(kind: Kind, text: string): unknown {
  if (kind === 's') return text
  const v: unknown = JSON.parse(text)
  if (kind === 'j') return v
  if (!isRanges(v)) throw new Error('not a list of ranges')
  return shifted(v, true)
}

/** The change from `was` to `to` as a delta, or null when it cannot be stated as one exactly. */
function deltaOf(was: unknown, to: unknown): CompactDelta | null {
  const kind: Kind = typeof was === 'string' ? 's' : isRanges(was) && isRanges(to) ? 'o' : 'j'
  const a = textOf(kind, was)
  const b = textOf(kind, to)
  if (a === null || b === null || a === b) return null
  // Only a value that its text gives back exactly (no NaN, no undefined in a list).
  if (kind !== 's' && !valuesEqual(valueOf(kind, b), to)) return null
  const [at, removed, inserted] = cut(a, b)
  return [kind, at, a.length, checksum(a), removed, inserted]
}

type SetOp = Extract<Op, { op: 'set' }>

function compactOne(op: Op): unknown {
  const copied = structuredClone(op)
  if (op.op !== 'set' || !isObj(op.set) || !isObj(op.was?.set)) return copied
  const whole = copied as SetOp
  const set: Rec = { ...whole.set }
  const wasSet: Rec = { ...whole.was.set }
  const d: Rec = {}
  for (const k of Object.keys(set)) {
    if (!Object.hasOwn(wasSet, k)) continue
    const delta = deltaOf(wasSet[k], set[k])
    const key = size(k) + 1
    if (!delta || size(delta) + key >= size(wasSet[k]) + size(set[k]) + 2 * key) continue
    d[k] = delta
    delete set[k]
    delete wasSet[k]
  }
  if (Object.keys(d).length === 0) return whole
  const { op: kind, stack, id, unset } = whole
  const small = {
    op: kind,
    stack,
    id,
    ...(Object.keys(set).length > 0 && { set }),
    ...(unset && { unset }),
    was: { ...(Object.keys(wasSet).length > 0 && { set: wasSet }), ...(whole.was.unset && { unset: whole.was.unset }) },
    d,
  }
  return size(small) < size(whole) ? small : whole
}

/**
 * Rule 23: the small form of a list of operations. Needs nothing but the operations: each already
 * carries what was there before. Never larger than the list itself; never changes its argument.
 */
export function compactOps(ops: readonly Op[]): CompactOp[] {
  return ops.map(compactOne)
}

/** A plain copy of a value read from the small form, or an `OpError` at `index` when no list of operations holds it. */
function plain(v: unknown, index: number, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new OpError(index, 'operation: it holds a value nested too deep')
  if (v === null || v === undefined || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number') return v
  if (Array.isArray(v)) return Array.from(v, (x) => plain(x, index, depth + 1))
  const proto: unknown = typeof v === 'object' ? Object.getPrototypeOf(v) : undefined
  if (proto !== Object.prototype && proto !== null) throw new OpError(index, 'operation: it holds something that is not a value')
  const out: Rec = {}
  for (const k of Object.keys(v as Rec)) {
    if (k === '__proto__') throw new OpError(index, 'operation: it holds a field named "__proto__", which no record has')
    const x = (v as Rec)[k]
    if (x !== undefined) out[k] = plain(x, index, depth + 1)
  }
  return out
}

const isDelta = (v: unknown): v is CompactDelta =>
  Array.isArray(v) &&
  v.length === 6 &&
  (v[0] === 's' || v[0] === 'j' || v[0] === 'o') &&
  Number.isSafeInteger(v[1]) &&
  Number.isSafeInteger(v[2]) &&
  typeof v[3] === 'string' &&
  typeof v[4] === 'string' &&
  typeof v[5] === 'string' &&
  v[1] >= 0 &&
  v[1] + v[4].length <= v[2]

/** A `set` with deltas, made whole from the record the board holds now. */
function expandSet(c: Rec, board: BoardState, index: number): Op {
  if (typeof c.stack !== 'string' || !STACKS.includes(c.stack)) throw new OpError(index, `operation: "${String(c.stack)}" is not a stack (frame, object or wire)`)
  if (typeof c.id !== 'string' || c.id === '') throw new OpError(index, 'operation: it does not name a record')
  const stack = c.stack as OpStack
  const fault = (why: string) => new OpError(index, `set ${NOUN[stack]} "${String(c.id)}": ${why}`)
  const { d, set = {}, was } = c
  if (!isObj(d) || !isObj(set) || !isObj(was) || (was.set !== undefined && !isObj(was.set))) throw fault('its changes are not lists of fields')
  const list = stack === 'frame' ? board.frames : stack === 'object' ? board.objects : (board.wires ?? [])
  const rec = list.find((r) => r.id === c.id) as Rec | undefined
  if (!rec) throw fault(`there is no ${NOUN[stack]} "${c.id}" on the board`)
  const to: Rec = { ...set }
  const before: Rec = { ...(was.set as Rec | undefined) }
  const named = (k: string, names: unknown) => Array.isArray(names) && names.includes(k)
  for (const k of Object.keys(d)) {
    const delta = d[k]
    if (k === 'id') throw fault('a set cannot change the id of a record')
    if (Object.hasOwn(to, k) || Object.hasOwn(before, k) || named(k, c.unset) || named(k, was.unset)) throw fault(`it changes the field "${k}" twice`)
    if (!isDelta(delta)) throw fault(`its change to the field "${k}" is not a change to a text`)
    const [kind, at, length, check, removed, inserted] = delta
    const now = rec[k]
    const text = textOf(kind, now)
    if (text === null) throw fault(`the field "${k}" is not ${kind === 's' ? 'text' : kind === 'o' ? 'a list of ranges' : 'a list or an object'}`)
    if (text.length !== length || checksum(text) !== check || text.slice(at, at + removed.length) !== removed) throw fault(`the field "${k}" does not hold what the change replaces`)
    let value: unknown
    try {
      value = valueOf(kind, text.slice(0, at) + inserted + text.slice(at + removed.length))
    } catch {
      throw fault(`the change to the field "${k}" does not give a value`)
    }
    to[k] = plain(value, index)
    before[k] = plain(now, index)
  }
  const out: Rec = { ...c, ...(Object.keys(to).length > 0 && { set: to }), was: { ...was, ...(Object.keys(before).length > 0 && { set: before }) } }
  delete out.d
  return out as unknown as Op
}

/**
 * The operations a small form stands for. `board` is the board the list starts from. Throws an
 * `OpError` carrying the index of the operation at fault when the small form does not fit that
 * board (a record is missing, a field does not hold what a change says it replaced, an operation
 * does not apply), or is not a small form at all. Never returns a list that does not apply.
 */
export function expandOps(compact: readonly CompactOp[], board: BoardState): Op[] {
  if (!Array.isArray(compact)) throw new OpError(0, 'what was given as a list of operations is not a list')
  const out: Op[] = []
  let state = board
  let applied = 0
  // Every operation is applied by `applyOps`, in runs: a set with deltas needs the board as the
  // operations before it leave it, so the run before it is applied first.
  const flush = () => {
    if (applied === out.length) return
    try {
      state = applyOps(state, out.slice(applied))
    } catch (e) {
      if (e instanceof OpError) throw new OpError(applied + e.index, e.message)
      throw new OpError(applied, `the board cannot take these operations (${e instanceof Error ? e.message : 'unknown fault'})`)
    }
    applied = out.length
  }
  for (let index = 0; index < compact.length; index++) {
    let c: unknown
    try {
      c = plain(compact[index], index)
    } catch (e) {
      if (e instanceof OpError) throw e
      throw new OpError(index, 'operation: it holds a value that cannot be read')
    }
    if (isObj(c) && c.op === 'set' && c.d !== undefined) {
      flush()
      out.push(expandSet(c, state, index))
    } else out.push(c as Op)
  }
  flush()
  return out
}
