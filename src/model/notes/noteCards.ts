import type { ObjectRecord, TextRecord } from '../types.ts'
import { foldCase } from '../vaultNames.ts'

/**
 * Rule N4 (docs/agent-canvas-slice-8-plan.md): a board shows a note on one card at most. Note paths are
 * compared as file names are (`foldCase`): on Windows and macOS `Pressing notes.md` and `pressing notes.md`
 * are one file.
 */

const namesNote = (o: ObjectRecord, key: string): o is TextRecord => o.type === 'text' && o.noteFile !== undefined && foldCase(o.noteFile) === key

/** The first card of `objects`, in stored order, that shows the note `file`. */
export function cardOfNote(objects: readonly ObjectRecord[], file: string): TextRecord | undefined {
  const key = foldCase(file)
  return objects.find((o): o is TextRecord => namesNote(o, key))
}

/** N4.6: the cards of `objects` that show a note an earlier card (in stored order) shows too, in stored order. */
export function extraNoteCards(objects: readonly ObjectRecord[]): TextRecord[] {
  const seen = new Set<string>()
  const extra: TextRecord[] = []
  for (const o of objects) {
    if (o.type !== 'text' || o.noteFile === undefined) continue
    const key = foldCase(o.noteFile)
    if (seen.has(key)) extra.push(o)
    else seen.add(key)
  }
  return extra
}
