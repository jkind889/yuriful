import { readingItems } from '../src/model/reading/boardToMarkdown.ts'
import { readingOrderOf } from '../src/model/reading/order.ts'
import { findReadingItem, idOf } from '../src/model/reading/readingViews.ts'
import { requestRegion, type RequestCard } from '../src/model/requests.ts'
import { ask } from './agentProposals.ts'
import type { Proposer } from './agentProposals.ts'
import { agentName } from './liveHub.ts'
import { headerAgent } from './liveReading.ts'
import type { LiveAnswer } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { checkFolder, chooseBoard, readableBoards } from './readingFolder.ts'

interface RequestInput {
  action: 'list' | 'claim' | 'answer' | 'ask' | 'replies'
  board?: string
  id?: string
  words?: string
  choices?: string[]
  items?: string[]
  proposal?: string
  arrangements?: string[]
}

export async function agentRequest(folder: string, input: RequestInput, context: Proposer = {}): Promise<LiveAnswer> {
  try {
    checkFolder(folder)
    const running = await findRunningVault(folder)
    if (!running) throw Error('Start Yuriful on this folder to use requests.')
    const { action, id, words, choices, proposal, arrangements } = input
    const listing = action === 'list' || action === 'replies'
    if (!listing && !input.board) throw Error('Name the board.')
    const boards = input.board ? [await chooseBoard(folder, input.board)] : await readableBoards(folder)
    const agent = agentName(headerAgent(context.agent ?? 'Agent'))
    const lines: string[] = []
    for (const board of boards) {
      let items: string[] | undefined
      if (action === 'ask') {
        if (!Array.isArray(input.items) || !input.items.length) throw Error('Name the frames or cards to ask about.')
        const all = readingItems(board.doc, readingOrderOf(board.doc))
        items = input.items.map(name => {
          if (typeof name !== 'string') throw Error('Give each item by name, label or id.')
          const hit = findReadingItem(all, name)
          const key = hit.found && idOf(hit.item)
          if (!key) throw Error('Name one frame or card instead of “' + name + '”.')
          return key
        })
      }
      const route = '/api/boards/' + encodeURIComponent(board.file) + '/requests?id=' + encodeURIComponent(board.id)
      const result = await ask(running, listing ? 'GET' : 'POST', route, listing ? '' : JSON.stringify({ action, id, items, words, choices, proposal, arrangements }), 'application/json', agent)
      if (!result?.json.ok) throw Error(String(result?.json.detail ?? 'Check the request in Yuriful before trying again.'))
      if (!listing) {
        const card = result.json.card as RequestCard
        const verb = action === 'ask' ? 'Asked' : action === 'claim' ? 'Claimed' : 'Answered'
        lines.push(verb + ' ' + card.id + ' on ' + board.file + '.')
        continue
      }
      for (const card of result.json.cards as RequestCard[]) {
        const q = card.question
        if (action === 'replies' ? !q?.reply || q.agent !== agent : !!q || !!card.answer) continue
        const status = q ? 'Reply: ' + q.reply : card.claimed ? 'Claimed by ' + card.claimed : 'Open'
        const item = card.target.region && board.doc.objects.find(o => o.id === card.target.ids[0])
        const region = requestRegion(card.target, item?.type === 'image' ? item : undefined)
        const where = card.target.ids.join(', ') + (region ? ' · source pixels ' + JSON.stringify(region) : '')
        const wants = card.arrangements ? ['Wants three arrangements. Make separate proposals against the same board, then answer with all three ids in arrangements.'] : []
        lines.push([board.file + ' · ' + card.id, 'About ' + where, card.words, ...wants, status].join('\n'))
      }
    }
    return { ok: true, text: (lines.join('\n\n') || (action === 'replies' ? 'No replies yet.' : 'No open requests.')) + '\n' }
  } catch (e) {
    return { ok: false, sentence: e instanceof Error ? e.message : 'Yuriful could not handle that request.' }
  }
}
