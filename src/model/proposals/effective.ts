import type { Proposal } from './types.ts'

/**
 * What one board's proposals mean together. A proposal that names others in `supersedes` replaces them for
 * good, also once it is accepted or rejected itself. The files replaced are never rewritten and get no
 * outcome, so every reader works it out here from the whole collection. Pure.
 */

/** A proposal a combined one was made from, as its details name it. */
export interface Contributor {
  id: string
  agent: string
  model?: string
  run: string
}

/** A proposal as the lists give it. The two added fields are worked out at each reading and never stored. */
export type ListedProposal = Proposal & {
  /** The proposal that replaced it. */
  supersededBy?: string
  /** The proposals it replaced, in the order it names them. */
  contributors?: Contributor[]
}

/** How a combined proposal says what it was made from. */
export const combinedWords = (n: number): string => `Combined ${n} ${n === 1 ? 'proposal' : 'proposals'}`

const oldestFirst = (a: Proposal, b: Proposal) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** For each proposal replaced, the first one that did. */
export function supersessions(proposals: readonly Proposal[]): Map<string, string> {
  const by = new Map<string, string>()
  for (const p of proposals.filter((p) => p.supersedes).sort(oldestFirst)) {
    for (const id of p.supersedes!) if (id !== p.id && !by.has(id)) by.set(id, p.id)
  }
  return by
}

/** Whether a proposal has a row nobody has decided. A replaced one still can: see `activeOf`. */
export const isUndecided = (p: Proposal): boolean => p.items.some((item) => item.outcome === undefined)

/** Whether a proposal, as the lists give it, waits for the owner. */
export const isWaiting = (p: ListedProposal): boolean => p.supersededBy === undefined && isUndecided(p)

/** The proposals that wait for the owner: with an undecided row, and not replaced. */
export function activeOf<T extends Proposal>(proposals: readonly T[], by: ReadonlyMap<string, string> = supersessions(proposals)): T[] {
  return proposals.filter((p) => isUndecided(p) && !by.has(p.id))
}

/** Each proposal with what the others say of it. */
export function withLineage(proposals: readonly Proposal[]): ListedProposal[] {
  const by = supersessions(proposals)
  const byId = new Map(proposals.map((p) => [p.id, p]))
  return proposals.map((p) => {
    const supersededBy = by.get(p.id)
    const contributors = p.supersedes?.flatMap((id) => {
      const from = byId.get(id)
      return from ? [{ id, agent: from.author.name, ...(from.model && { model: from.model }), run: from.run }] : []
    })
    if (supersededBy === undefined && !contributors?.length) return p
    return { ...p, ...(supersededBy !== undefined && { supersededBy }), ...(contributors?.length && { contributors }) }
  })
}
