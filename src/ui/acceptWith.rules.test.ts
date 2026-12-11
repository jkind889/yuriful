/**
 * T65 (decision 9, A26): a row's Accept button names the still-undecided rows of its proposal that Accept takes with
 * it, as `acceptRows` does (`withDependencies`): one frame the proposal adds, or the changes by number.
 */
import { describe, expect, it } from 'vitest'
import type { Proposal, ProposalItem } from '../model/proposals/index.ts'
import { acceptWith } from './acceptWith.ts'

const frame = (n: number, name: string): ProposalItem => ({ n, kind: 'add-frame', title: name, name })
const text = (n: number, extra: Partial<Extract<ProposalItem, { kind: 'add-text' }>> = {}): ProposalItem => ({ n, kind: 'add-text', words: `Card ${n}`, ...extra }) as ProposalItem
const proposalOf = (items: ProposalItem[]): Proposal => ({ v: 1, id: 'p', board: 'b', author: { kind: 'agent', name: 'Codex' }, run: 'r', at: 1, reason: 'why', base: 'x', items })

describe('T65: what Accept says it takes along', () => {
  it('T65: a row needing nothing reads Accept', () => {
    const p = proposalOf([frame(1, 'tour'), text(2)])
    expect(acceptWith(p, p.items[0]!)).toEqual({ words: 'Accept', name: 'Accept change 1' })
    expect(acceptWith(p, p.items[1]!)).toEqual({ words: 'Accept', name: 'Accept change 2' })
  })

  it('T65: a row needing one frame the proposal adds reads Accept with the frame', () => {
    const p = proposalOf([frame(1, 'tour'), text(2, { place: { in: '#tour' } })])
    expect(acceptWith(p, p.items[1]!)).toEqual({ words: 'Accept with the frame', name: 'Accept change 2 with the frame' })
  })

  it('T65: a row needing another kind of row, or more than one, names them by number, ascending, with commas and "and"', () => {
    const p = proposalOf([
      text(1, { name: 'base' }),
      text(2, { place: { below: '#base' } }),
      frame(3, 'left'),
      frame(4, 'right'),
      { n: 5, kind: 'add-wire', from: '#left', to: '#right' },
      text(6, { name: 'top' }),
      text(7, { name: 'mid', place: { below: '#top' } }),
      text(8, { place: { below: '#mid' } }),
    ])
    expect(acceptWith(p, p.items[1]!)).toEqual({ words: 'Accept with change 1', name: 'Accept change 2 with change 1' })
    expect(acceptWith(p, p.items[4]!)).toEqual({ words: 'Accept with changes 3 and 4', name: 'Accept change 5 with changes 3 and 4' })
    // A26 follows the chain: 8 needs 7, which needs 6.
    expect(acceptWith(p, p.items[7]!)).toEqual({ words: 'Accept with changes 6 and 7', name: 'Accept change 8 with changes 6 and 7' })
  })

  it('T65: three needed rows are written "2, 4 and 5"', () => {
    const p = proposalOf([
      text(1),
      text(2, { name: 'a' }),
      text(3),
      text(4, { name: 'b', place: { below: '#a' } }),
      text(5, { name: 'c', place: { below: '#b' } }),
      text(6, { place: { below: '#c' } }),
    ])
    expect(acceptWith(p, p.items[5]!)).toEqual({ words: 'Accept with changes 2, 4 and 5', name: 'Accept change 6 with changes 2, 4 and 5' })
  })

  it('T65: once the needed row is decided, the row reads Accept again', () => {
    for (const state of ['accepted', 'rejected'] as const) {
      const p = proposalOf([{ ...frame(1, 'tour'), outcome: { state, at: 2 } }, text(2, { place: { in: '#tour' } })])
      expect(acceptWith(p, p.items[1]!), state).toEqual({ words: 'Accept', name: 'Accept change 2' })
    }
  })
})
