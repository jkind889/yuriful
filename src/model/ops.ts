/**
 * A change to a board as a list of operations (agent canvas, Slice 1: docs/agent-canvas-slice-1-plan.md,
 * rules 1 to 16). Pure: nothing here reads or writes storage, and no argument is ever changed.
 *
 * Frames, items and wires are three separate stacks, each back to front, as a `BoardDoc` stores
 * them. A place in a stack is the id of the record directly behind, or null for the back, never an
 * index. Every operation carries what was there before it (`was`), read from the board at the
 * moment it applies, after the operations before it; that is what lets `invertOps` turn a list
 * around.
 *
 * Reused, not rewritten: `valuesEqual` and `sceneEqual` (the editor's own equality), and
 * `serializeDoc` with `parseDoc` (the store's own writer and loader) for rule 15.
 */
import { DEFAULT_VIEWPORT, parseDoc, sceneEqual, serializeDoc, valuesEqual } from './doc.ts'
import type { BoardAppearance } from './appearance.ts'
import { DOC_VERSION } from './types.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord, ObjectRecord } from './types.ts'

/** What operations act on: everything on the board except the view. A `BoardDoc` is one. */
export type BoardState = Pick<BoardDoc, 'frames' | 'objects' | 'wires' | 'title' | 'appearance'>

export type OpStack = 'frame' | 'object' | 'wire'
export type OpRecord = FrameRecord | ObjectRecord | FrameWireRecord
/** A place in a stack: the id of the record directly behind, or null for the back. */
export type OpPlace = string | null
/** Field values: `set` gives values, `unset` names fields that are absent. */
export interface OpFields {
  set?: Record<string, unknown>
  unset?: string[]
}

export type Op =
  | { op: 'add'; stack: OpStack; record: OpRecord; after: OpPlace }
  | { op: 'remove'; stack: OpStack; id: string; was: { record: OpRecord; after: OpPlace } }
  | ({ op: 'set'; stack: OpStack; id: string; was: OpFields } & OpFields)
  | { op: 'restack'; stack: OpStack; id: string; after: OpPlace; was: { after: OpPlace } }
  | { op: 'board'; title?: { to: string; was: string }; appearance?: { to: BoardAppearance | null; was: BoardAppearance | null } }

const STACKS: readonly OpStack[] = ['frame', 'object', 'wire']
const NOUN: Record<OpStack, string> = { frame: 'frame', object: 'item', wire: 'wire' }

type Rec = Record<string, unknown>
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

const listOf = (board: BoardState, stack: OpStack): readonly OpRecord[] =>
  stack === 'frame' ? board.frames : stack === 'object' ? board.objects : (board.wires ?? [])

/**
 * Gives `obj` the field `k`. Defined, never assigned: assigning a field named `__proto__` would
 * change the object's prototype instead of giving it a field.
 */
function put(obj: Rec, k: string, value: unknown): void {
  Object.defineProperty(obj, k, { value, enumerable: true, writable: true, configurable: true })
}

/** A deep copy without object keys whose value is `undefined` (records never store one). Every copied object is a plain one. */
function copy<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copy) as T
  if (isObj(value)) {
    const out: Rec = {}
    for (const k of Object.keys(value)) if (value[k] !== undefined) put(out, k, copy(value[k]))
    return out as T
  }
  return value
}

/** The field name no record has, and which an object cannot be given by assignment. */
const PROTO = '__proto__'

/** True when `value` holds a key named `__proto__` at any depth. */
function holdsProtoKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsProtoKey)
  if (isObj(value)) return Object.keys(value).some((k) => k === PROTO || holdsProtoKey(value[k]))
  return false
}

/**
 * One stack as a doubly linked list, so that placing, moving and removing a record by its
 * neighbour costs the same on a board of ten records as on one of ten thousand.
 */
class Chain {
  private readonly recs = new Map<string, OpRecord>()
  private readonly prev = new Map<string, string | null>()
  private readonly next = new Map<string, string | null>()
  private back: string | null = null

  constructor(records: readonly OpRecord[]) {
    let p: string | null = null
    for (const r of records) {
      if (this.recs.has(r.id)) throw new DuplicateIdError(r.id)
      this.recs.set(r.id, r)
      this.prev.set(r.id, p)
      this.next.set(r.id, null)
      if (p === null) this.back = r.id
      else this.next.set(p, r.id)
      p = r.id
    }
  }

  has(id: string): boolean {
    return this.recs.has(id)
  }

  get(id: string): OpRecord | undefined {
    return this.recs.get(id)
  }

  /** The id directly behind `id` (which must be present), or null at the back. */
  behind(id: string): OpPlace {
    return this.prev.get(id) ?? null
  }

  replace(id: string, rec: OpRecord): void {
    this.recs.set(id, rec)
  }

  /** Places `rec` directly in front of `after` (null: at the back). `after` must be present and `rec.id` absent. */
  insert(rec: OpRecord, after: OpPlace): void {
    const id = rec.id
    const n = after === null ? this.back : (this.next.get(after) ?? null)
    this.recs.set(id, rec)
    this.prev.set(id, after)
    this.next.set(id, n)
    if (after === null) this.back = id
    else this.next.set(after, id)
    if (n !== null) this.prev.set(n, id)
  }

  /** Takes `id` (which must be present) out of the stack and returns its record. */
  remove(id: string): OpRecord {
    const rec = this.recs.get(id) as OpRecord
    const p = this.prev.get(id) ?? null
    const n = this.next.get(id) ?? null
    if (p === null) this.back = n
    else this.next.set(p, n)
    if (n !== null) this.prev.set(n, p)
    this.recs.delete(id)
    this.prev.delete(id)
    this.next.delete(id)
    return rec
  }

  toArray(): OpRecord[] {
    const out: OpRecord[] = []
    for (let id = this.back; id !== null; id = this.next.get(id) ?? null) out.push(this.recs.get(id) as OpRecord)
    return out
  }
}

/** A board whose stacks hold the same id twice: not one the app holds, so no operation can apply to it. */
class DuplicateIdError extends Error {
  readonly id: string
  constructor(id: string) {
    super(`the id "${id}" is used twice on the board`)
    this.id = id
  }
}

const chainsOf = (board: BoardState): Record<OpStack, Chain> => {
  const chains = { frame: new Chain(board.frames), object: new Chain(board.objects), wire: new Chain(board.wires ?? []) }
  const seen = new Set<string>()
  for (const s of STACKS)
    for (const r of listOf(board, s)) {
      if (seen.has(r.id)) throw new DuplicateIdError(r.id)
      seen.add(r.id)
    }
  return chains
}

/** Indexes (into `seq`) of one longest strictly increasing run, always the same one for the same input. O(n log n). */
function longestIncreasing(seq: readonly number[]): Set<number> {
  const tails: number[] = []
  const prev = new Int32Array(seq.length).fill(-1)
  for (let i = 0; i < seq.length; i++) {
    const v = seq[i] as number
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((seq[tails[mid] as number] as number) < v) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1] as number
    tails[lo] = i
  }
  const keep = new Set<number>()
  for (let i = tails.length > 0 ? (tails[tails.length - 1] as number) : -1; i >= 0; i = prev[i] as number) keep.add(i)
  return keep
}

/** An item that changes between image and text under one id is removed and added again (the one exception to rule 12). */
const sameKind = (a: OpRecord, b: OpRecord): boolean => ('type' in a ? a.type : undefined) === ('type' in b ? b.type : undefined)

const isEmpty = (f: OpFields): boolean => (f.set === undefined || Object.keys(f.set).length === 0) && (f.unset === undefined || f.unset.length === 0)

/** `{ set?, unset? }` with only the parts that hold something. */
function fields(set: Rec, unset: string[]): OpFields {
  return { ...(Object.keys(set).length > 0 && { set }), ...(unset.length > 0 && { unset }) }
}

/**
 * Rules 7 to 12: the operations that turn `a` into `b`. Never changes its arguments; every record
 * and value in the list is a copy. The order is fixed: the board operation, then every remove,
 * then every set, then the adds and restacks of each stack in `b`'s order. Throws only for a board
 * that holds an id twice, which the app never stores.
 */
export function diffBoards(a: BoardState, b: BoardState): Op[] {
  const ops: Op[] = []
  const title = a.title !== b.title ? { to: b.title, was: a.title } : undefined
  const fromLook = a.appearance ?? null
  const toLook = b.appearance ?? null
  const appearance = valuesEqual(fromLook, toLook) ? undefined : { to: copy(toLook), was: copy(fromLook) }
  if (title || appearance) ops.push({ op: 'board', ...(title && { title }), ...(appearance && { appearance }) })

  const chains = chainsOf(a)
  chainsOf(b) // refuses a target with an id twice
  const plans = STACKS.map((stack) => {
    const before = listOf(a, stack)
    const after = listOf(b, stack)
    const aIndex = new Map(before.map((r, i) => [r.id, i]))
    const bById = new Map(after.map((r) => [r.id, r]))
    const replaced = new Set<string>()
    for (const r of before) {
      const next = bById.get(r.id)
      if (next && !sameKind(r, next)) replaced.add(r.id)
    }
    const keeps = (id: string) => aIndex.has(id) && !replaced.has(id)
    return { stack, before, after, aIndex, bById, keeps }
  })

  // Removes, back to front, each with the neighbour it has once the removes before it are done.
  for (const { stack, before, bById, keeps } of plans) {
    const chain = chains[stack]
    for (const r of before) {
      if (bById.has(r.id) && keeps(r.id)) continue
      ops.push({ op: 'remove', stack, id: r.id, was: { record: copy(r), after: chain.behind(r.id) } })
      chain.remove(r.id)
    }
  }

  // Sets: the fields of a kept record that changed, in name order.
  for (const { stack, before, after, aIndex, keeps } of plans) {
    for (const r of after) {
      if (!keeps(r.id)) continue
      const o = before[aIndex.get(r.id) as number] as unknown as Rec
      const n = r as unknown as Rec
      const set: Rec = {}
      const unset: string[] = []
      const wasSet: Rec = {}
      const wasUnset: string[] = []
      for (const k of [...new Set([...Object.keys(o), ...Object.keys(n)])].sort()) {
        if (valuesEqual(o[k], n[k])) continue
        if (n[k] === undefined) unset.push(k)
        else put(set, k, copy(n[k]))
        if (o[k] === undefined) wasUnset.push(k)
        else put(wasSet, k, copy(o[k]))
      }
      if (unset.length > 0 || Object.keys(set).length > 0) ops.push({ op: 'set', stack, id: r.id, ...fields(set, unset), was: fields(wasSet, wasUnset) })
    }
  }

  // Adds and restacks: the longest run of kept records already in order stays; every other record
  // is placed directly in front of the record behind it in `b`, in `b`'s order.
  for (const { stack, after, aIndex, keeps } of plans) {
    const chain = chains[stack]
    const kept = after.filter((r) => keeps(r.id))
    const stay = longestIncreasing(kept.map((r) => aIndex.get(r.id) as number))
    const staying = new Set([...stay].map((i) => (kept[i] as OpRecord).id))
    let prev: OpPlace = null
    for (const r of after) {
      if (!keeps(r.id)) {
        ops.push({ op: 'add', stack, record: copy(r), after: prev })
        chain.insert(r, prev)
      } else if (!staying.has(r.id)) {
        const was = chain.behind(r.id)
        if (was !== prev) {
          ops.push({ op: 'restack', stack, id: r.id, after: prev, was: { after: was } })
          chain.remove(r.id)
          chain.insert(r, prev)
        }
      }
      prev = r.id
    }
  }
  return ops
}

/** Thrown by `applyOps` when what it is given in place of a list of operations is not a list. */
class NotAListError extends TypeError {
  constructor() {
    super('what was given as a list of operations is not a list')
  }
}

/** Why a value could not be read, in words, from what reading it threw (which may itself be unreadable). */
function unreadable(e: unknown): string {
  if (e instanceof RangeError) return 'it holds a value nested too deep, or one that contains itself'
  let detail: string
  try {
    detail = e instanceof Error ? e.message : String(e)
  } catch {
    detail = ''
  }
  return detail ? `it holds a value that cannot be read (${detail})` : 'it holds a value that cannot be read'
}

/** Thrown by `applyOps`: `index` is the operation at fault, `message` says why. */
export class OpError extends Error {
  readonly index: number
  constructor(index: number, message: string) {
    super(message)
    this.name = 'OpError'
    this.index = index
  }
}

/** A value as a person could read it in a message, cut short when long. */
function shown(value: unknown): string {
  if (value === undefined) return 'absent'
  let s: string
  try {
    s = JSON.stringify(value) ?? String(value)
  } catch {
    s = String(value)
  }
  return s.length > 60 ? `${s.slice(0, 57)}...` : s
}

const placeText = (place: OpPlace): string => (place === null ? 'at the back' : `in front of "${place}"`)

/** "set item "t1"", "board change": how a message names an operation. */
function labelOf(op: Rec): string {
  if (op.op === 'board') return 'board change'
  const noun = typeof op.stack === 'string' && op.stack in NOUN ? NOUN[op.stack as OpStack] : 'record'
  const id = op.op === 'add' ? (isObj(op.record) ? op.record.id : undefined) : op.id
  return `${String(op.op)} ${noun} "${String(id)}"`
}

const isPlace = (v: unknown): v is OpPlace => v === null || (typeof v === 'string' && v !== '')
const isFieldNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((k) => typeof k === 'string')

/** What is wrong with the shape of `fs` as `{ set?, unset? }`, or null. */
function fieldsFault(fs: unknown, what: string): string | null {
  if (!isObj(fs)) return `${what} is not a list of fields`
  if (fs.set !== undefined && !isObj(fs.set)) return `${what} gives values that are not a list of fields`
  if (fs.unset !== undefined && !isFieldNames(fs.unset)) return `${what} takes away fields that are not named`
  const set = (fs.set ?? {}) as Rec
  const unset = (fs.unset ?? []) as string[]
  if (unset.includes(PROTO)) return `${what} takes away a field named "${PROTO}", which no record has`
  for (const k of Object.keys(set)) {
    if (set[k] === undefined) return `${what} gives the field "${k}" no value (take it away instead)`
    if (unset.includes(k)) return `${what} both gives and takes away the field "${k}"`
  }
  return null
}

/** What is wrong with the shape of an operation, or null. Only shape: whether it fits the board is checked as it applies. */
function shapeFault(op: unknown): string | null {
  if (!isObj(op)) return 'it is not an operation'
  if (holdsProtoKey(op)) return `it holds a field named "${PROTO}", which no record has`
  if (op.op === 'board') {
    const { title, appearance } = op
    if (title !== undefined && (!isObj(title) || typeof title.to !== 'string' || typeof title.was !== 'string')) return 'its title is not a change from one title to another'
    const look = (v: unknown) => v === null || isObj(v)
    if (appearance !== undefined && (!isObj(appearance) || !look(appearance.to) || !look(appearance.was))) return 'its appearance is not a change from one appearance to another'
    return null
  }
  if (op.op !== 'add' && op.op !== 'remove' && op.op !== 'set' && op.op !== 'restack') return `"${String(op.op)}" is not a kind of operation`
  if (typeof op.stack !== 'string' || !(STACKS as readonly string[]).includes(op.stack)) return `"${String(op.stack)}" is not a stack (frame, object or wire)`
  if (op.op === 'add') {
    if (!isObj(op.record) || typeof op.record.id !== 'string' || op.record.id === '') return 'it does not add a record with an id'
    return isPlace(op.after) ? null : 'it does not say where the record goes'
  }
  if (typeof op.id !== 'string' || op.id === '') return 'it does not name a record'
  const was = op.was
  if (op.op === 'remove') {
    if (!isObj(was) || !isObj(was.record) || !isPlace(was.after)) return 'it does not carry the record it removes and where it was'
    return null
  }
  if (op.op === 'restack') {
    if (!isPlace(op.after)) return 'it does not say where the record goes'
    return isObj(was) && isPlace(was.after) ? null : 'it does not carry where the record was'
  }
  const fault = fieldsFault(op, 'it') ?? fieldsFault(was, 'its "before"')
  if (fault) return fault
  if (Object.keys((op.set ?? {}) as Rec).includes('id') || ((op.unset ?? []) as string[]).includes('id')) return 'a set cannot change the id of a record'
  return null
}

/** Applies one well-shaped operation to the stacks, or returns why it does not fit the board. */
function applyOne(op: Op, chains: Record<OpStack, Chain>, board: { title: string; appearance: BoardAppearance | null }): string | null {
  if (op.op === 'board') {
    if (op.title && op.title.was !== board.title) return `the title was said to be ${shown(op.title.was)} but is ${shown(board.title)}`
    if (op.appearance && !valuesEqual(op.appearance.was, board.appearance)) return `the appearance was said to be ${shown(op.appearance.was)} but is ${shown(board.appearance)}`
    if (op.title) board.title = op.title.to
    if (op.appearance) board.appearance = copy(op.appearance.to)
    return null
  }
  const chain = chains[op.stack]
  const noun = NOUN[op.stack]
  const elsewhere = (id: string) => {
    const other = STACKS.find((s) => s !== op.stack && chains[s].has(id))
    return other ? ` ("${id}" is a ${NOUN[other]})` : ''
  }
  const missing = (id: string) => `there is no ${noun} "${id}" on the board${elsewhere(id)}`
  const noNeighbour = (place: OpPlace) => (place !== null && !chain.has(place) ? `there is no ${noun} "${place}" for it to go in front of${elsewhere(place)}` : null)

  if (op.op === 'add') {
    const id = op.record.id
    const taken = STACKS.find((s) => chains[s].has(id))
    if (taken) return `the id "${id}" is already taken by a ${NOUN[taken]}`
    const fault = noNeighbour(op.after)
    if (fault) return fault
    chain.insert(copy(op.record), op.after)
    return null
  }
  const rec = chain.get(op.id)
  if (!rec) return missing(op.id)
  if (op.op === 'remove') {
    if (!valuesEqual(op.was.record, rec)) {
      const r = rec as unknown as Rec
      const w = op.was.record as unknown as Rec
      const differ = [...new Set([...Object.keys(r), ...Object.keys(w)])].sort().filter((k) => !valuesEqual(r[k], w[k]))
      return `the record it carries is not the one on the board (${differ.map((k) => `"${k}"`).join(', ')} differ)`
    }
    const at = chain.behind(op.id)
    if (at !== op.was.after) return `it was said to be ${placeText(op.was.after)} but is ${placeText(at)}`
    chain.remove(op.id)
    return null
  }
  if (op.op === 'restack') {
    const at = chain.behind(op.id)
    if (at !== op.was.after) return `it was said to be ${placeText(op.was.after)} but is ${placeText(at)}`
    if (op.after === op.id) return 'it cannot go in front of itself'
    const fault = noNeighbour(op.after)
    if (fault) return fault
    chain.remove(op.id)
    chain.insert(rec, op.after)
    return null
  }
  // A set: its "before" names exactly the fields it changes, each as the board has it now.
  const r = rec as unknown as Rec
  const changed = [...Object.keys(op.set ?? {}), ...(op.unset ?? [])].sort()
  const wasSet = op.was.set ?? {}
  const wasUnset = op.was.unset ?? []
  const described = [...Object.keys(wasSet), ...wasUnset].sort()
  if (!valuesEqual(changed, described)) return `its "before" names the fields ${described.map((k) => `"${k}"`).join(', ') || 'none'}, not the fields it changes (${changed.map((k) => `"${k}"`).join(', ') || 'none'})`
  for (const k of changed) {
    const now = r[k]
    if (wasUnset.includes(k) ? now !== undefined : now === undefined || !valuesEqual(wasSet[k], now)) {
      return `the field "${k}" was said to be ${wasUnset.includes(k) ? 'absent' : shown(wasSet[k])} but is ${shown(now)}`
    }
  }
  const next: Rec = { ...r }
  for (const [k, v] of Object.entries(op.set ?? {})) put(next, k, copy(v))
  for (const k of op.unset ?? []) delete next[k]
  chain.replace(op.id, next as unknown as OpRecord)
  return null
}

/** Rules 13 and 14. Returns a new board; never changes `board`. Throws `OpError`. */
export function applyOps(board: BoardState, ops: readonly Op[]): BoardState {
  if (!Array.isArray(ops)) throw new NotAListError()
  const chains = chainsOf(board)
  const meta = { title: board.title, appearance: board.appearance ?? null }
  for (let index = 0; index < ops.length; index++) {
    const op: unknown = ops[index]
    let fault: string | null
    try {
      const shape = shapeFault(op)
      fault = shape ? `operation: ${shape}` : applyOne(op as Op, chains, meta)
      if (fault && !shape) fault = `${labelOf(op as Rec)}: ${fault}`
    } catch (e) {
      // Whatever the operation holds that cannot be read or copied (a value that contains itself,
      // one nested too deep, one that throws when it is read) refuses it, never escapes as a crash.
      fault = `operation: ${unreadable(e)}`
    }
    if (fault) throw new OpError(index, fault)
  }
  const wires = chains.wire.toArray() as FrameWireRecord[]
  return {
    frames: chains.frame.toArray() as FrameRecord[],
    objects: chains.object.toArray() as ObjectRecord[],
    ...(wires.length > 0 && { wires }),
    title: meta.title,
    ...(meta.appearance && { appearance: meta.appearance }),
  }
}

export type ApplyResult =
  | { ok: true; board: BoardState }
  /** `index` is null when the fault is in the resulting board (rule 15); `recordId` is then the record that would not read back, when one can be named. */
  | { ok: false; index: number | null; recordId?: string; reason: string }

const docOf = (board: BoardState): BoardDoc => ({
  version: DOC_VERSION,
  title: board.title,
  frames: board.frames,
  objects: board.objects,
  ...(board.wires && board.wires.length > 0 && { wires: board.wires }),
  viewport: { ...DEFAULT_VIEWPORT },
  ...(board.appearance && { appearance: board.appearance }),
})

/** The board as the store would write it and the loader read it back, or null when the loader refuses it. Throws when it cannot be written at all. */
function readBack(board: BoardState): BoardDoc | null {
  return parseDoc(structuredClone(serializeDoc(docOf(board))))
}

const refusedAlone = (board: BoardState): boolean => {
  try {
    return readBack(board) === null
  } catch {
    return true
  }
}

/** Rule 15: why `board` would not be stored and read back exactly as it is, or null when it would. */
function readBackFault(board: BoardState): { recordId?: string; reason: string } | null {
  let back: BoardDoc | null
  try {
    back = readBack(board)
  } catch {
    back = null
  }
  const lead = 'the board it would give would not read back as it is'
  if (!back) {
    // Name the record the loader refuses: each frame alone, each item alone, each wire alone.
    const alone: Array<[OpStack, OpRecord, BoardState]> = [
      ...board.frames.map((f): [OpStack, OpRecord, BoardState] => ['frame', f, { title: board.title, frames: [f], objects: [] }]),
      ...board.objects.map((o): [OpStack, OpRecord, BoardState] => ['object', o, { title: board.title, frames: [], objects: [{ ...o, frameId: undefined }] }]),
      ...(board.wires ?? []).map((w): [OpStack, OpRecord, BoardState] => ['wire', w, { title: board.title, frames: [], objects: [], wires: [w] }]),
    ]
    const bad = alone.find(([, , b]) => refusedAlone(b))
    if (bad) return { recordId: bad[1].id, reason: `${lead}: the loader would refuse ${NOUN[bad[0]]} "${bad[1].id}"` }
    return { reason: `${lead}: the loader would refuse it` }
  }
  for (const stack of STACKS) {
    const got = new Map(listOf(back, stack).map((r) => [r.id, r]))
    for (const r of listOf(board, stack)) {
      const g = got.get(r.id)
      if (!g) return { recordId: r.id, reason: `${lead}: ${NOUN[stack]} "${r.id}" would be dropped` }
      if (!valuesEqual(g, r)) {
        const x = r as unknown as Rec
        const y = g as unknown as Rec
        const differ = [...new Set([...Object.keys(x), ...Object.keys(y)])].sort().filter((k) => !valuesEqual(x[k], y[k]))
        return { recordId: r.id, reason: `${lead}: ${NOUN[stack]} "${r.id}" would change (${differ.map((k) => `"${k}"`).join(', ')})` }
      }
    }
  }
  if (back.title !== board.title) return { reason: `${lead}: the title would read back as ${shown(back.title)}` }
  if (!valuesEqual(back.appearance ?? null, board.appearance ?? null)) return { reason: `${lead}: the appearance would read back as ${shown(back.appearance ?? null)}` }
  if (!sceneEqual(back, board)) return { reason: `${lead}: the order of its records would change` }
  return null
}

/** Rules 13 to 16. Never throws for a bad list. */
export function applyOpsChecked(board: BoardState, ops: readonly Op[]): ApplyResult {
  let out: BoardState
  try {
    out = applyOps(board, ops)
  } catch (e) {
    if (e instanceof OpError) return { ok: false, index: e.index, reason: e.message }
    if (e instanceof DuplicateIdError) return { ok: false, index: null, recordId: e.id, reason: e.message }
    if (e instanceof NotAListError) return { ok: false, index: null, reason: e.message }
    throw e
  }
  let fault: { recordId?: string; reason: string } | null
  try {
    fault = readBackFault(out)
  } catch (e) {
    fault = { reason: `the board it would give could not be checked: ${unreadable(e)}` }
  }
  return fault ? { ok: false, index: null, ...fault } : { ok: true, board: out }
}

/** Rules 5 and 9: `applyOps(b, invertOps(diffBoards(a, b)))` equals `a`. Every value in the result is a copy. */
export function invertOps(ops: readonly Op[]): Op[] {
  return ops
    .map((op): Op => {
      switch (op.op) {
        case 'add':
          return { op: 'remove', stack: op.stack, id: op.record.id, was: { record: copy(op.record), after: op.after } }
        case 'remove':
          return { op: 'add', stack: op.stack, record: copy(op.was.record), after: op.was.after }
        case 'restack':
          return { op: 'restack', stack: op.stack, id: op.id, after: op.was.after, was: { after: op.after } }
        case 'set': {
          const back = copy(op.was)
          const was = copy({ ...(op.set && { set: op.set }), ...(op.unset && { unset: op.unset }) })
          return { op: 'set', stack: op.stack, id: op.id, ...(!isEmpty(back) && back), was }
        }
        case 'board':
          return {
            op: 'board',
            ...(op.title && { title: { to: op.title.was, was: op.title.to } }),
            ...(op.appearance && { appearance: { to: copy(op.appearance.was), was: copy(op.appearance.to) } }),
          }
      }
    })
    .reverse()
}
