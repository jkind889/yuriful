import type { BoardOrigin } from '../src/model/boardFile.ts'
import { newId } from '../src/model/id.ts'
import { withItemCodes } from '../src/model/itemCodes.ts'
import { diffBoards } from '../src/model/ops.ts'
import { acceptRows, withDependencies } from '../src/model/proposals/index.ts'
import type { Proposal, ProposalItem } from '../src/model/proposals/index.ts'
import { oneLineHeight } from '../src/model/sizes.ts'
import type { BoardDoc } from '../src/model/types.ts'
import type { HistoryLine } from '../src/persistence/vaultApi.ts'
import { decideOutcomes, draftContextOf } from './proposals.ts'
import { docOf } from './readingFolder.ts'

/** D6. A gap in the local history means we can't tell whose work this is. */
function protectedItems(origin: BoardOrigin, history: HistoryLine[], rev: string): Set<string> | null {
  const first = history[0]
  if (first?.author.kind !== 'agent' || first.author.run !== origin.run || first.author.name !== origin.agent || first.at !== origin.at) return null
  const touched = new Set<string>()
  let last: string | null = null
  for (const line of history) {
    if (line.base !== last || line.author.kind === 'unrecorded') return null
    last = line.rev
    if (line.author.kind === 'agent') continue
    for (const op of line.ops) {
      if (op.op !== 'board') touched.add(op.op === 'add' ? op.record.id : op.id)
    }
  }
  return last === rev ? touched : null
}

export function directChanges(folder: string, doc: BoardDoc, origin: BoardOrigin, history: HistoryLine[], proposal: Proposal) {
  const touched = protectedItems(origin, history, proposal.base)
  if (!touched) return null
  // A file-backed note may have been edited outside Yuriful. Never write it on an agent's behalf.
  for (const o of doc.objects) if (o.type === 'text' && o.noteFile) touched.add(o.id)
  const { noteWords } = draftContextOf(folder, doc, new Map())
  const apply = (items: ProposalItem[]) => acceptRows(doc, proposal, items.map(i => i.n), {
    textHeight: rec => rec.drawnHeight ?? oneLineHeight(rec),
  }, newId, noteWords)
  const eligible: ProposalItem[] = []
  const blocked = new Set<number>()
  for (const item of proposal.items) {
    const dependencies = withDependencies(proposal, [item])
    if (dependencies.some(dep => blocked.has(dep.n)) || (item.kind === 'caption' && touched.has(item.image))) {
      blocked.add(item.n)
      continue
    }
    // Check effects too. Moving a frame moves its contents and removing a picture can remove its caption.
    const result = apply([...eligible, item])
    if (result.notApplied.length || diffBoards(doc, result.board).some(op => op.op !== 'board' && op.op !== 'add' && touched.has(op.id))) {
      blocked.add(item.n)
    } else eligible.push(item)
  }
  if (!eligible.length) return null
  const result = apply(eligible)
  const made = new Map(result.made.map(row => [row.n, row.id]))
  const outcomes = decideOutcomes(proposal, result.applied.map(n => ({ n, state: 'accepted', made: made.get(n) })), proposal.at)
  if (!outcomes.ok || !diffBoards(doc, result.board).length) return null
  return { board: withItemCodes(doc, docOf(result.board)), proposal: outcomes.proposal }
}
