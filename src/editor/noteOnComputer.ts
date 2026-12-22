import type { BoardState } from '../model/ops.ts'
import type { TextRecord } from '../model/types.ts'
import { blocksOfText } from './noteSync.ts'

/** Why the phone view can't accept a proposal that would write to a note's file (D4 of the phone view). */
export const NOTE_CHANGES = 'This changes a note. Accept it on the computer.'
export const NOTE_GOES = 'This deletes the board’s last card for a note. Accept it on the computer.'

const cardsByNote = (board: BoardState) => {
  const out = new Map<string, TextRecord[]>()
  for (const o of board.objects) if (o.type === 'text' && o.noteFile !== undefined) out.set(o.noteFile, [...(out.get(o.noteFile) ?? []), o])
  return out
}
const words = (rec: TextRecord) => JSON.stringify(blocksOfText(rec))

/**
 * Going from one board to the other would write a note's file, which only the editor does: a card for it has
 * other words, or its last card here is gone and the file goes to the bin. Another board may still show the
 * note, but a phone can't know, so this board alone decides. Null when no note is written.
 */
export function noteOnComputer(before: BoardState, after: BoardState): string | null {
  const now = cardsByNote(after)
  let gone = false
  for (const [file, cards] of cardsByNote(before)) {
    const kept = now.get(file)
    if (!kept) gone = true
    else if (cards.some((card) => kept.some((k) => k.id === card.id && words(k) !== words(card)))) return NOTE_CHANGES
  }
  return gone ? NOTE_GOES : null
}
