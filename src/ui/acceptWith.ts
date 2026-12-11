import { withDependencies } from '../model/proposals/index.ts'
import type { Proposal, ProposalItem } from '../model/proposals/index.ts'

/**
 * T65 (decision 9, A26): what a row's Accept button reads, and its name for assistive technology. A row that
 * Accept would take together with other still-undecided rows of its proposal (the same rows `acceptRows` takes,
 * `withDependencies`) says so: `Accept with the frame` when what it needs is one frame the proposal adds,
 * otherwise `Accept with change 2`, `Accept with changes 2 and 4`, `Accept with changes 2, 4 and 5`.
 */
export function acceptWith(proposal: Proposal, item: ProposalItem): { words: string; name: string } {
  const needs = withDependencies(proposal, [item])
    .filter((i) => i.n !== item.n)
    .sort((a, b) => a.n - b.n)
  if (needs.length === 0) return { words: 'Accept', name: `Accept change ${item.n}` }
  if (needs.length === 1 && needs[0]!.kind === 'add-frame') return { words: 'Accept with the frame', name: `Accept change ${item.n} with the frame` }
  const ns = needs.map((i) => String(i.n))
  const list = ns.length === 1 ? `change ${ns[0]}` : `changes ${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`
  return { words: `Accept with ${list}`, name: `Accept change ${item.n} with ${list}` }
}
