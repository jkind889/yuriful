import { captureCardId } from '../inboxPlacement.ts'
import type { BoardState } from '../ops.ts'
import type { Sizer } from './placement.ts'
import { resolveRows } from './resolve.ts'
import type { Proposal } from './types.ts'

/**
 * Accepted proposal rows applied to a board (agent canvas Slice 7, rules A18, A20, A24, A26, T12). Pure: a new
 * board is returned and nothing given is changed (A3).
 */

/**
 * What accepting rows did: the next board, the rows applied, each accepted row that was not with why, and the
 * record each applied addition made (T20), in row order, so the editor can record it without replaying rows.
 */
export interface AcceptResult {
  board: BoardState
  applied: number[]
  notApplied: Array<{ n: number; why: string }>
  made: Array<{ n: number; id: string }>
}

/**
 * What the editor calls when the person accepts the ticked rows of a proposal (A18, A20, A24, A26, T12).
 *
 * - `accept` are the numbers (`n`) of the rows the person accepted. A pending `#name` addition an accepted row
 *   depends on is accepted with it (A26).
 * - Accepting some rows gives exactly what accepting all of a proposal holding only those rows would give
 *   (T12): the rows are resolved on their own against `board`, in proposal order, each where its own words
 *   say on the board as the accepted rows before it leave it, and all of them applied. A card proposed below
 *   K goes below K as K is, whether or not a row resizing K was accepted too.
 * - `sizer` measures texts as the tab draws them; `newId` makes the ids of new records; `noteWords` gives a
 *   proposed note card its file's words (T6).
 * - Every accepted row is either in `applied` or in `notApplied` with a sentence: none is dropped silently.
 *   `made` gives the id of each card or frame added (T20).
 *
 * The caller checks first that the proposal is for this board and that every accepted row is still pending
 * (`statusOf`); this function does not. Whatever it is given, the board it returns reads back through
 * `serializeDoc` and `parseDoc` unchanged (A20).
 */
export function acceptRows(
  board: BoardState,
  proposal: Proposal,
  accept: readonly number[],
  sizer: Sizer,
  newId: () => string,
  noteWords?: (file: string) => string | null,
): AcceptResult {
  const wanted = new Set(accept)
  // A captured card keeps its capture's id, so the saved board alone says that it left Stash. Its caption has an ordinary one.
  const captures = new Map((proposal.captures ?? []).map((c) => [c.n, captureCardId(c.id)]))
  if (proposal.inbox && proposal.items[0]) captures.set(proposal.items[0].n, captureCardId(proposal.inbox))
  const placed = new Map([...captures].filter(([, id]) => board.objects.some((o) => o.id === id)))
  // A capture placed meanwhile stays where it is, and the rows that name its card find it there.
  const current: Proposal = placed.size === 0 ? proposal : {
    ...proposal,
    items: proposal.items.map((item) => {
      const made = placed.get(item.n)
      return made === undefined || item.outcome ? item : { ...item, outcome: { state: 'accepted', at: 0, made } }
    }),
  }
  const already = [...wanted].filter((n) => placed.has(n)).map((n) => ({ n, why: 'This capture is already on this board.' }))
  const items = current.items.filter((item) => wanted.has(item.n) && !placed.has(item.n))
  const allocate = (row?: number) => (row !== undefined && captures.get(row)) || newId()
  const { resolved, unresolved, board: next } = resolveRows(items, current, board, sizer, allocate, noteWords)
  const missing = [...wanted].filter((n) => !proposal.items.some((item) => item.n === n)).map((n) => ({ n, why: `The proposal has no change ${n}.` }))
  const applied: number[] = []
  const notApplied = [...already, ...unresolved, ...missing]
  for (const row of resolved) {
    if (row.kind === 'resize' && row.keptSize) notApplied.push({ n: row.n, why: 'The frame layout keeps this item at its current size.' })
    else applied.push(row.n)
  }
  notApplied.sort((a, b) => a.n - b.n)
  const made = resolved.flatMap((r) => (r.kind === 'add-text' || r.kind === 'add-image' || r.kind === 'add-video' || r.kind === 'add-frame' ? [{ n: r.n, id: r.record.id }] : []))
  return { board: next, applied, notApplied, made }
}
