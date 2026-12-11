/**
 * Rule N4 (docs/agent-canvas-slice-8-plan.md): a board shows a note on one card at most. Note names are
 * compared as file names are: on Windows and macOS `Pressing notes.md` and `pressing notes.md` are one file.
 */
import { describe, expect, it } from 'vitest'
import type { ObjectRecord, TextRecord } from '../types.ts'
import { cardOfNote, extraNoteCards } from './noteCards.ts'

const card = (id: string, noteFile?: string): TextRecord => ({ type: 'text', id, text: id, fontSize: 20, width: 200, left: 0, top: 0, angle: 0, ...(noteFile !== undefined && { noteFile }) })
const image: ObjectRecord = { type: 'image', id: 'img', left: 0, top: 0, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1 }

describe('N4: one card of a note on a board', () => {
  it('cardOfNote finds the first card in stored order that shows the note, whatever the case of its name', () => {
    const objects = [card('plain'), image, card('b', 'Tracklist.md'), card('a', 'pressing NOTES.md'), card('c', 'Pressing notes.md')]
    expect(cardOfNote(objects, 'Pressing notes.md')?.id).toBe('a')
    expect(cardOfNote(objects, 'Tracklist.md')?.id).toBe('b')
    expect(cardOfNote(objects, 'Liner.md')).toBeUndefined()
    expect(cardOfNote(objects, 'folder/Tracklist.md')).toBeUndefined()
  })

  it('N4.6: extraNoteCards gives every card after the first of its note, in stored order, names that differ only in case included', () => {
    const objects = [card('c1', 'Pressing notes.md'), card('t1', 'Tracklist.md'), card('plain'), card('c2', 'pressing notes.md'), image, card('t2', 'Tracklist.md'), card('c3', 'Pressing notes.md')]
    expect(extraNoteCards(objects).map((o) => o.id)).toEqual(['c2', 't2', 'c3'])
  })

  it('N4.6: a board with one card per note has no extra cards', () => {
    expect(extraNoteCards([card('c1', 'Pressing notes.md'), card('t1', 'Tracklist.md'), card('plain'), image])).toEqual([])
  })
})
