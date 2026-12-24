import type { AgentInboxAnswer } from '../src/persistence/vaultApi.ts'
import { isWaiting } from '../src/model/proposals/index.ts'
import { readListed } from './proposals.ts'
import { readBoardRequests } from './requests.ts'
import type { Vault } from './vault.ts'

/** Read saved activity without opening boards or reconciling their local history. */
export async function agentInbox(vault: Vault): Promise<AgentInboxAnswer> {
  const inbox: AgentInboxAnswer = { ok: true, proposals: [], questions: [], boards: [], completed: [] }
  for (const row of (await vault.list()).boards) {
    if (row.state !== 'ok' || row.id === null) continue
    const board = { boardId: row.id, boardFile: row.file, boardTitle: row.title ?? row.file }
    if (row.origin) {
      const { agent, request, at } = row.origin
      inbox.boards.push({ ...board, agent, request, at })
    }
    for (const p of readListed(vault.folder, row.id)) {
      if (!isWaiting(p)) continue
      inbox.proposals.push({
        ...board, proposalId: p.id, agent: p.model ?? p.author.name, reason: p.reason,
        waiting: p.items.filter(item => !item.outcome).length, at: p.at,
      })
    }
    for (const card of readBoardRequests(vault.folder, row.id)) {
      const request = { ...board, requestId: card.id, targetId: card.target.ids[0] ?? '' }
      if (card.question && card.question.reply === undefined) {
        inbox.questions.push({
          ...request, agent: card.question.model ?? card.question.agent, words: card.words, choices: card.question.choices, at: card.at,
        })
      }
      if (card.answer) {
        const { agent, model, words, at, proposal, arrangements } = card.answer
        inbox.completed.push({
          ...request, question: card.words, agent: model ?? agent, answer: words, at, hasProposal: Boolean(proposal || arrangements?.length),
        })
      }
    }
  }
  for (const items of [inbox.proposals, inbox.questions, inbox.boards, inbox.completed]) items.sort((a, b) => b.at - a.at)
  return inbox
}
