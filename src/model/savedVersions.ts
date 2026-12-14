/**
 * Versions (agent canvas, Slice 15): a board's saved history, read and replayed without writing
 * anything. Pure. The history is replayed with the board's own operations (`applyOps`), from an
 * empty board, exactly as the server replays it (`readHistory`).
 *
 * Memory: one board is kept every `STEP` saves, and the board last shown. Boards share every record
 * the saves between them did not change, so a long history costs little more than its operations.
 * Scrubbing forward replays from the board last shown; going back replays from the kept board before.
 */
import { applyOps } from './ops.ts'
import type { BoardState } from './ops.ts'
import { DEFAULT_TITLE } from './types.ts'
import type { HistoryLine } from '../persistence/vaultApi.ts'

/** Answer to `GET /api/boards/<file>/versions?id=<boardId>`. */
export interface SavedVersions {
  /** Every save of this computer's history of the board, oldest first, with its operations in full. */
  entries: HistoryLine[]
  /** Each image any save names, with its file in `assets/` now, or null when it has none (as `LoadAnswer.images`). */
  images: Array<[string, string | null]>
}

const EMPTY: BoardState = Object.freeze({ title: DEFAULT_TITLE, frames: Object.freeze([]) as never, objects: Object.freeze([]) as never })
const STEP = 32

/** Freezes `value` and everything in it. A board's records are made by `applyOps`, never shared with the history. */
function freeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const v of Object.values(value)) freeze(v)
  return value
}

/**
 * The board after each save of `entries`: `at(index)` is the board after save `index` (zero-based).
 * Every save is replayed once here, so a broken history is refused before anything is shown. The
 * boards it answers are frozen and must not be changed.
 */
export function savedTimeline(entries: readonly HistoryLine[]): (index: number) => BoardState {
  if (!Array.isArray(entries)) throw new Error('This history cannot be read: it is not a list of saves.')
  const count = entries.length
  const step = (board: BoardState, i: number): BoardState => {
    const ops = (entries[i] as HistoryLine | undefined)?.ops
    try {
      return applyOps(board, ops as HistoryLine['ops'])
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      throw new Error(`This history is broken: save ${i + 1} of ${count} does not follow from the save before (${why}).`, { cause: e })
    }
  }
  const kept: BoardState[] = [] // kept[k] is the board after save k * STEP
  let board = EMPTY
  for (let i = 0; i < count; i++) {
    board = step(board, i)
    if (i % STEP === 0) kept.push(freeze(board))
  }
  let last: { index: number; board: BoardState } | null = null

  return (index: number): BoardState => {
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new RangeError(count === 0 ? 'This board has no saved versions yet.' : `There is no save ${String(index + 1)}: this board has ${count} saved version${count === 1 ? '' : 's'}.`)
    }
    const k = Math.floor(index / STEP)
    let at = k * STEP
    let b = kept[k]!
    if (last && last.index <= index && last.index > at) ({ index: at, board: b } = last)
    for (let i = at + 1; i <= index; i++) b = step(b, i)
    last = { index, board: freeze(b) }
    return last.board
  }
}
