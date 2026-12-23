import { describe, expect, it } from 'vitest'
import type { WikiBoard, WikiIndex } from '../model/wikiIndex.ts'
import type { WikiTarget } from '../model/wikiLinks.ts'
import { boardsWith, destinationOf, linkResolves, linkSources, noteKey, placeAddress, sourceDestination } from './VaultLinks.tsx'

const note = (name: string): WikiTarget => ({ kind: 'note', name })
const frame = (board: string, name: string): WikiTarget => ({ kind: 'frame', board, name })
const board = (id: string, title: string, parts: Partial<WikiBoard> = {}): WikiBoard => ({ id, file: `${title}.board.jsonl`, title, frames: [], cards: [], wires: [], ...parts })

// This board (Covers) and two others. "Pressing notes" is on Covers and Tour; "Proof schedule" on Tour and Merch.
const covers = board('B1', 'Covers', {
  frames: [{ id: 'F1', name: 'Warm sleeves' }],
  cards: [
    { id: 'c-press', label: 'Pressing notes', noteFile: 'Pressing notes.md', links: [note('Proof schedule')] },
    { id: 'c-text', label: 'See the proof', links: [note('Pressing notes')] },
    { id: 'c-plain', label: 'Border idea', links: [] },
  ],
  wires: [{ from: 'c-plain', to: 'c-press' }, { from: 'c-press', to: 'c-plain' }],
})
const tour = board('B2', 'Tour', {
  frames: [{ id: 'F2', name: 'Posters' }],
  cards: [
    { id: 't-press', label: 'Pressing notes', noteFile: 'Pressing notes.md', links: [note('Proof schedule')] },
    { id: 't-proof', label: 'Proof schedule', noteFile: 'Proof schedule.md', links: [] },
    { id: 't-text', label: 'Remember', links: [note('pressing NOTES')] },
  ],
  wires: [{ from: 't-proof', to: 't-press' }],
})
const merch = board('B3', 'Merch', { cards: [{ id: 'm-proof', label: 'Proof schedule', noteFile: 'Proof schedule.md', links: [] }] })
const notes: WikiIndex['notes'] = [
  { path: 'Pressing notes.md', links: [note('Proof schedule')] },
  { path: 'Proof schedule.md', links: [] },
  { path: 'Ideas/Loose.md', links: [note('Pressing notes')] },
  { path: 'Orphan.md', links: [] },
]
const boards = [covers, tour, merch]

describe('following a written link (X1, X4)', () => {
  it('1. a note with a card on this board goes to that card', () => {
    expect(destinationOf(note('Pressing notes'), boards, notes, 'B1')).toEqual({ kind: 'here', id: 'c-press' })
  })
  it('2. names match with case folded and an optional .md, under notes/', () => {
    expect(destinationOf(note('pressing NOTES.md'), boards, notes, 'B1')).toEqual({ kind: 'here', id: 'c-press' })
    expect(noteKey('Ideas/Loose.md')).toBe(noteKey('ideas/loose'))
    expect(noteKey('Notes/Ideas/Loose.md')).not.toBe(noteKey('ideas/loose'))
  })
  it('3. a note only on other boards goes there, one place per board, in board order', () => {
    const to = destinationOf(note('Proof schedule'), boards, notes, 'B1')
    expect(to.kind).toBe('away')
    expect(to.kind === 'away' && to.places.map((p) => [p.board.id, p.id])).toEqual([['B2', 't-proof'], ['B3', 'm-proof']])
  })
  it('4. a note file on no board offers Insert note here', () => {
    expect(destinationOf(note('Orphan'), boards, notes, 'B1')).toEqual({ kind: 'unplaced', path: 'Orphan.md' })
    expect(destinationOf(note('Ideas/Loose'), boards, notes, 'B1')).toEqual({ kind: 'unplaced', path: 'Ideas/Loose.md' })
  })
  it('5. a note that does not exist is made, named as written without .md', () => {
    expect(destinationOf(note('Sleeve ideas.md'), boards, notes, 'B1')).toEqual({ kind: 'new-note', name: 'Sleeve ideas' })
  })
  it('6. a frame on this board, named by title or left empty, goes to the frame', () => {
    expect(destinationOf(frame('covers', 'warm SLEEVES'), boards, notes, 'B1')).toEqual({ kind: 'here', id: 'F1' })
    expect(destinationOf(frame('', 'Warm sleeves'), boards, notes, 'B1')).toEqual({ kind: 'here', id: 'F1' })
  })
  it('7. a frame on another board goes to that board at the frame', () => {
    const to = destinationOf(frame('Tour', 'Posters'), boards, notes, 'B1')
    expect(to.kind === 'away' && to.places.map(placeAddress)).toEqual(['/b/Tour#F2'])
  })
  it('8. a missing frame or board never makes a note', () => {
    expect(destinationOf(frame('Tour', 'Nope'), boards, notes, 'B1')).toEqual({ kind: 'no-frame', board: null, name: 'Nope' })
    expect(destinationOf(frame('Elsewhere', 'Posters'), boards, notes, 'B1')).toEqual({ kind: 'no-frame', board: 'Elsewhere', name: 'Posters' })
  })
  it('9. missing notes and frames are what is drawn dimmer', () => {
    expect(linkResolves(note('Orphan'), boards, notes, 'B1')).toBe(true)
    expect(linkResolves(note('Nope'), boards, notes, 'B1')).toBe(false)
    expect(linkResolves(frame('Tour', 'Nope'), boards, notes, 'B1')).toBe(false)
  })
  it('10. this board as the editor has it replaces its saved entry (a note placed here but not saved yet)', () => {
    const live = { ...covers, cards: [...covers.cards, { id: 'c-proof', label: 'Proof schedule', noteFile: 'Proof schedule.md', links: [] }] }
    const merged = boardsWith({ notes, boards }, live)
    expect(merged.map((b) => b.id)).toEqual(['B1', 'B2', 'B3'])
    expect(destinationOf(note('Proof schedule'), merged, notes, 'B1')).toEqual({ kind: 'here', id: 'c-proof' })
  })
})

describe('Linked from (X5, X3)', () => {
  const keys = (selected: string, current = 'B1', bs = boards) => linkSources(selected, bs, notes, current).map((s) => s.key)
  it('1. a note card lists cards and notes linking to the note, and wires to any of its cards, each once', () => {
    // c-text (here) links by words; Border idea wires to it here; Proof schedule wires to its Tour card and is a
    // note; Remember (Tour) links by words; Ideas/Loose links from its file only.
    expect(keys('c-press')).toEqual(['card:B1/c-plain', 'card:B1/c-text', 'note:ideas/loose', 'note:proof schedule', 'card:B2/t-text'])
  })
  it('2. a note never links to itself, and wires leaving the card are not links to it', () => {
    expect(keys('c-press')).not.toContain('note:pressing notes')
  })
  it('3. a note linking from several cards and its file is one entry, with all its places', () => {
    const proof = linkSources('t-proof', boards, notes, 'B2').find((s) => s.key === 'note:pressing notes')
    expect(proof?.places.map((p) => p.id)).toEqual(['c-press', 't-press'])
    expect(proof && sourceDestination(proof, 'B2')).toEqual({ kind: 'here', id: 't-press' })
  })
  it('the live note supersedes its stale file and other copies after a link is removed', () => {
    const live = { ...tour, cards: tour.cards.map(c => ({ ...c, links: [] })) }
    expect(keys('t-proof', 'B2', [live, covers, merch])).not.toContain('note:pressing notes')
  })
  it('4. an entry for a note on no board offers Insert note here', () => {
    const loose = linkSources('c-press', boards, notes, 'B1').find((s) => s.key === 'note:ideas/loose')
    expect(loose && sourceDestination(loose, 'B1')).toEqual({ kind: 'unplaced', path: 'Ideas/Loose.md' })
  })
  it('5. a card that is not a note lists the wires drawn to it, not words naming its label', () => {
    expect(keys('c-plain')).toEqual(['note:pressing notes'])
    expect(keys('c-text')).toEqual([])
  })
  it('6. this board first, then by name; entries elsewhere go to their board', () => {
    const list = linkSources('c-press', boards, notes, 'B1')
    const remember = list.find((s) => s.key === 'card:B2/t-text')!
    expect(sourceDestination(remember, 'B1')).toMatchObject({ kind: 'away' })
    expect(list.slice(0, 2).every((s) => s.places.some((p) => p.board.id === 'B1'))).toBe(true)
  })
  it('7. nothing for a card the board does not have', () => {
    expect(keys('nope')).toEqual([])
  })
})
