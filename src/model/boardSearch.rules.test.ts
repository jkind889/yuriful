/**
 * Rules for the words and addresses of search on the board list (agent canvas Slice 4, step 4e:
 * "Settled before the tests of 4e were written" points 4 to 8 and 10, and "Settled while the tests of
 * 4e were written" points 3 and 4, in docs/agent-canvas-slice-4-plan.md). Pure.
 */
import { describe, expect, it } from 'vitest'
import { boardsOf, hitAddress, idOfHash, notSearched, nothingFound, searchAddress, SHOWING_FIRST, whereOf, wordsOf } from './boardSearch.ts'
import type { Hit } from './reading/find.ts'

const hit = (patch: Partial<Hit>): Hit => ({ file: 'Grain board.board.jsonl', title: 'Grain', frame: null, id: 'tx-1', kind: 'text', line: 'grain', ...patch })

describe('step 4e: the words and addresses of search on the board list', () => {
  it('point 4: where a hit is, for every kind, in a frame and in none', () => {
    expect(whereOf(hit({ kind: 'board' }))).toBe('The board’s title')
    expect(whereOf(hit({ kind: 'frame', frame: 'Sleeves' }))).toBe('Frame')
    expect(whereOf(hit({ kind: 'text', frame: 'Sleeves' }))).toBe('Sleeves')
    expect(whereOf(hit({ kind: 'text', frame: null }))).toBe('In no frame')
    expect(whereOf(hit({ kind: 'caption', frame: 'Sleeves' }))).toBe('Sleeves · caption')
    expect(whereOf(hit({ kind: 'caption', frame: null }))).toBe('In no frame · caption')
    expect(whereOf(hit({ kind: 'image', frame: 'Scans' }))).toBe('Scans · image')
    expect(whereOf(hit({ kind: 'image', frame: null }))).toBe('In no frame · image')
  })

  it('point 5 and point 4 of the second section: a hit goes to the board’s address, `#` and its id as an address carries it; the title to the board alone', () => {
    expect(hitAddress(hit({ kind: 'board', id: 'board-grain' }))).toBe('/b/Grain%20board')
    expect(hitAddress(hit({ kind: 'text', id: 'tx loose#1' }))).toBe('/b/Grain%20board#tx%20loose%231')
    expect(hitAddress(hit({ kind: 'frame', id: 'fr-1' }))).toBe('/b/Grain%20board#fr-1')
    expect(hitAddress(hit({ file: 'Album: rev 2?.board.jsonl', kind: 'image', id: 'im/1?' }))).toBe('/b/Album%3A%20rev%202%3F#im%2F1%3F')
  })

  it('point 10: the id of a `#…` is read back as it was written; none, or one that cannot be read, is no id', () => {
    for (const id of ['tx-far', 'tx enc#1', 'im/1?', 'Обложки', '100%']) expect(idOfHash(`#${encodeURIComponent(id)}`)).toBe(id)
    expect(idOfHash('')).toBeNull()
    expect(idOfHash('#')).toBeNull()
    expect(idOfHash('#%E0%A4%A')).toBeNull()
    expect(idOfHash('#plain-id')).toBe('plain-id')
  })

  it('point 4: hits board by board in the answer’s order, with the file shown only when another board found has exactly the same title', () => {
    const hits = [
      hit({ file: 'Moodboard.board.jsonl', title: 'Moodboard', id: 'a' }),
      hit({ file: 'Moodboard.board.jsonl', title: 'Moodboard', id: 'b' }),
      hit({ file: 'Moodboard 2.board.jsonl', title: 'Moodboard', id: 'c' }),
      hit({ file: 'Lowercase.board.jsonl', title: 'moodboard', id: 'd' }),
      hit({ file: 'Sleeves.board.jsonl', title: 'Sleeves', id: 'e' }),
    ]
    expect(boardsOf(hits).map((b) => [b.file, b.showsFile, b.hits.map((h) => h.id)])).toEqual([
      ['Moodboard.board.jsonl', true, ['a', 'b']],
      ['Moodboard 2.board.jsonl', true, ['c']],
      ['Lowercase.board.jsonl', false, ['d']],
      ['Sleeves.board.jsonl', false, ['e']],
    ])
    expect(boardsOf(hits.slice(0, 2)).map((b) => b.showsFile)).toEqual([false])
    expect(boardsOf([])).toEqual([])
  })

  it('point 8 and point 4 of the second section: the address holds the words as typed; words with no term are an empty field', () => {
    expect(searchAddress('warm')).toBe('/boards?q=warm')
    expect(searchAddress('warm grain')).toBe('/boards?q=warm%20grain')
    expect(searchAddress('"warm grain" #42 50% a+b')).toBe(`/boards?q=${encodeURIComponent('"warm grain" #42 50% a+b')}`)
    expect(searchAddress(' warm ')).toBe('/boards?q=%20warm%20')
    for (const empty of ['', '   ', '""', '  "   "  ', '“”']) expect(searchAddress(empty)).toBe('/boards')
    for (const words of ['warm grain', '"warm grain" #42 50% a+b', 'Обложки']) expect(wordsOf(searchAddress(words).slice('/boards'.length))).toBe(words)
    expect(wordsOf('')).toBe('')
    expect(wordsOf('?q=a+b')).toBe('a b')
  })

  it('point 6: the sentences', () => {
    expect(nothingFound('letterpress')).toBe('Nothing found for “letterpress”.')
    expect(SHOWING_FIRST).toBe('Showing the first 50. Add a word to narrow it down.')
    expect(notSearched(['Broken.board.jsonl'])).toBe('Not searched, because it can’t be read: Broken.board.jsonl.')
    expect(notSearched(['Alpha future.board.jsonl', 'Broken.board.jsonl'])).toBe('Not searched, because they can’t be read: Alpha future.board.jsonl, Broken.board.jsonl.')
  })
})
