/**
 * Rule tests for N4.5 (one card of a note on a board: docs/agent-canvas-slice-8-plan.md, rule N4
 * point 5) against the pure proposal model (`readDraft`, `statusOf`, `acceptRows`).
 */
import { describe, expect, it } from 'vitest'
import { clone, makeCompactText } from '../opsRules.testkit.ts'
import type { TextRecord } from '../types.ts'
import { acceptRows } from './accept.ts'
import { readDraft } from './draft.ts'
import { makeDraftContext, makeIdGen, makeProposal, makeProposalBoard, makeSizer } from './proposals.testkit.ts'
import { statusOf } from './status.ts'
import type { AddTextItem, DraftChange } from './types.ts'

describe('N4.5: proposals refuse a note already on the board, refuse adding the same note twice, and mark added notes out of date', () => {
  // Holds N4.5: a draft adding a note the board already shows is refused with a sentence naming the note and ending "is already on this board.".
  it('N4.5: readDraft refuses add-text for a note the board already shows', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const draft: DraftChange[] = [{ kind: 'add-text', note: 'Liner draft.md' }]

    const res = readDraft(draft, ctx)
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.refusals.length).toBeGreaterThanOrEqual(1)
    expect(res.refusals[0]).toMatch(/^Change 1: /)
    expect(res.refusals[0]).toContain('Liner draft.md')
    expect(res.refusals[0]!.endsWith('is already on this board.')).toBe(true)
  })

  // Holds N4.5: a draft whose two changes add the same note (not yet on the board) is refused with a sentence naming the note.
  it('N4.5: readDraft refuses a draft whose two changes add the same note', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const draft: DraftChange[] = [
      { kind: 'add-text', note: 'Existing note.md' },
      { kind: 'add-text', note: 'Existing note.md', place: { in: 'f2' } },
    ]

    const res = readDraft(draft, ctx)
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.refusals.some((r) => r.includes('Existing note.md'))).toBe(true)
  })

  // Holds N4.5: a draft adding a note not yet on the board is accepted as today and accepts onto the board with one card of that note.
  it('N4.5: readDraft accepts add-text for a note not on the board, and acceptRows adds one card of it', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const draft: DraftChange[] = [{ kind: 'add-text', note: 'Existing note.md', place: { in: 'f2' } }]

    const res = readDraft(draft, ctx)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.items).toHaveLength(1)
    expect(res.items[0]).toMatchObject({ n: 1, kind: 'add-text', note: 'Existing note.md' })

    const proposal = makeProposal(res.items)
    const accepted = acceptRows(board, proposal, [1], makeSizer(), makeIdGen('n4'), (f) => notes.get(f) ?? null)
    expect(accepted.applied).toEqual([1])
    expect(accepted.notApplied).toEqual([])
    const noteFiles = accepted.board.objects.filter((o): o is TextRecord => o.type === 'text' && o.noteFile !== undefined).map((o) => o.noteFile!)
    expect(noteFiles).toContain('Existing note.md')
    expect(new Set(noteFiles).size).toBe(noteFiles.length)
  })

  // Holds N4.5: a pending add-text for a note becomes out of date with "... was added to this board since." once the note is placed on the board.
  it('N4.5: statusOf marks a pending add-text note row out of date once that note is added to the board', () => {
    const { board, notes, images } = makeProposalBoard()
    const noteWords = (f: string) => notes.get(f) ?? null
    const read = readDraft([{ kind: 'add-text', note: 'Existing note.md' }], makeDraftContext(board, notes, images))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const item = read.items[0] as AddTextItem
    const proposal = makeProposal([item])

    // Still pending while the note is not on the board.
    expect(statusOf(item, proposal, board, noteWords)).toEqual({ state: 'pending' })

    // Once a card of that note is added to the board, the row is out of date with the required sentence.
    const withNote = clone(board)
    withNote.objects.push(
      makeCompactText('t-added-later', {
        text: 'Reference note',
        left: 100,
        top: 600,
        noteFile: 'Existing note.md',
      }),
    )
    const status = statusOf(item, proposal, withNote, noteWords)
    expect(status.state).toBe('out-of-date')
    if (status.state !== 'out-of-date') return
    expect(status.why).toContain('Existing note.md')
    expect(status.why.endsWith('was added to this board since.')).toBe(true)
  })

  // Holds N4.5: an already-rejected add-text note row keeps its rejected state even after the note is on the board.
  it('N4.5: a decided add-text note row keeps its decided outcome when the note is later placed on the board', () => {
    const { board, notes } = makeProposalBoard()
    const noteWords = (f: string) => notes.get(f) ?? null
    const rejected: AddTextItem = {
      n: 1,
      kind: 'add-text',
      note: 'Liner draft.md',
      outcome: { state: 'rejected', at: 1_765_000_010_000 },
    }
    const proposal = makeProposal([rejected])

    expect(statusOf(rejected, proposal, board, noteWords)).toEqual({ state: 'rejected' })
  })
})
