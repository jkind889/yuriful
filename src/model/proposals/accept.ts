import type { BoardState } from '../ops.ts'
import type { Sizer } from './placement.ts'
import { Scene } from './scene.ts'
import type { ResolvedItem } from './types.ts'

/**
 * Accepted proposal rows applied to a board (agent canvas Slice 7, rules A18, A20, A24, A26, F6). Pure: a new
 * board is returned and nothing given is changed (A3).
 */

/**
 * One resolved row applied to `scene`: an addition or a move at the place resolving drew for it; everything
 * that depends on the board (owners, whether a caption exists, where a picture is, a text's height) worked out
 * on `scene` as it is. Null when done, else why the row could not be applied. Resolving uses this too, so
 * a later row is placed against the board exactly as accepting the earlier ones leaves it (F5).
 */
export function applyRow(scene: Scene, r: ResolvedItem): string | null {
  switch (r.kind) {
    case 'add-text':
      return scene.addText(r.record, r.box.bottom - r.box.top, r.placedIn)
    case 'add-image':
      return scene.addImage(r.record, r.caption, r.captionHeight, r.placedIn)
    case 'add-frame':
      return scene.addFrame(r.record)
    case 'add-wire':
      return scene.addWire(r.record)
    case 'move': {
      if (r.moves.some((m) => !scene.record(m.id))) return 'Something it moves is gone.'
      const direct = new Set(r.moves.map((m) => m.id))
      const frames = new Set(r.moves.filter((m) => scene.hasFrame(m.id)).map((m) => m.id))
      for (const m of r.moves) scene.moveOne(m.id, m.left, m.top, direct, frames, r.placedIn)
      return null
    }
    case 'resize':
      return scene.resize(r.id, r.patch)
    case 'words':
      return scene.setWords(r.id, r.words)
    case 'delete':
      return scene.remove(r.id)
    case 'caption':
      return scene.caption(r.imageId, r.words, r.newCaptionId)
  }
}

/** What accepting rows did: the next board, the rows applied, and each accepted row that was not, with why. */
export interface AcceptResult {
  board: BoardState
  applied: number[]
  notApplied: Array<{ n: number; why: string }>
}

/**
 * What the editor calls when the person accepts the ticked rows of a proposal (A18, A20, A24, A26, F6).
 *
 * - `resolved` is `resolveItems` of every pending row of the proposal, on this same `board`: it is what the
 *   person was shown, so an addition or a move lands at the place drawn for it.
 * - `accept` are the numbers (`n`) of the rows the person accepted. A pending `#name` addition an accepted row
 *   depends on is accepted with it (A26). Rows are applied in proposal order.
 * - Everything that depends on the board is worked out on the board with only the accepted rows applied: the
 *   owner ("in F" gives F, else `ownerAfterManipulation`), whether a caption exists, where a picture is, and a
 *   text's height (measured by `sizer`; without one, what is stored stands in).
 * - Every accepted row is either in `applied` or in `notApplied` with a sentence: none is dropped silently.
 *   Of two accepted `caption` rows on one picture, the later one's words win.
 *
 * The caller checks first that the proposal is for this board and that every accepted row is still pending
 * (`statusOf`); this function does not. Whatever it is given, the board it returns reads back through
 * `serializeDoc` and `parseDoc` unchanged (A20).
 */
export function acceptRows(board: BoardState, resolved: readonly ResolvedItem[], accept: readonly number[], sizer?: Sizer): AcceptResult {
  const byN = new Map(resolved.map((r) => [r.n, r]))
  const wanted = new Set<number>()
  const pull = (n: number) => {
    if (wanted.has(n)) return
    wanted.add(n)
    for (const dep of byN.get(n)?.dependsOn ?? []) pull(dep)
  }
  for (const n of accept) pull(n)
  const scene = new Scene(board, sizer)
  const applied: number[] = []
  const notApplied: Array<{ n: number; why: string }> = []
  for (const n of [...wanted].sort((a, b) => a - b)) {
    const r = byN.get(n)
    const why = r ? applyRow(scene, r) : 'It could not be placed on the board as it is now.'
    if (why === null) applied.push(n)
    else notApplied.push({ n, why })
  }
  return { board: scene.state(board), applied, notApplied }
}

/**
 * Applies every row in `resolved` to `board` (`acceptRows` with all of them accepted) and returns the next
 * board. The same contract as `acceptRows`; the editor calls `acceptRows`, which also says what it applied.
 */
export function acceptItems(board: BoardState, resolved: readonly ResolvedItem[], sizer?: Sizer): BoardState {
  return acceptRows(board, resolved, resolved.map((r) => r.n), sizer).board
}
