import fs from 'node:fs'
import path from 'node:path'
import { newId } from '../src/model/id.ts'
import { boundsOfTargets, isOpenQuestion } from '../src/model/requests.ts'
import type { AgentAction, CardAction, RequestCard, RequestTarget } from '../src/model/requests.ts'
import { boxOf } from '../src/model/sizes.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { flushDir, listNames, placeNew, tempPath, writeFlushed } from './files.ts'
import { previewStem } from './previews.ts'
import { isWaiting, modelName } from '../src/model/proposals/index.ts'
import { readListed } from './proposals.ts'

const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9_-]{1,128}$/.test(id)
const text = (s: unknown, max = 2000): s is string => typeof s === 'string' && !!s.trim() && s.length <= max
const point = (p: {x:number; y:number}) => Number.isFinite(p.x) && Number.isFinite(p.y)
const choicesOk = (v: string[]) => Array.isArray(v) && v.length >= 2 && v.length <= 10 && v.every(c => text(c, 200)) && new Set(v.map(c => c.trim())).size === v.length
const idsOk = (v: string[]) => Array.isArray(v) && v.length && v.every(id => text(id, 512)) && new Set(v).size === v.length
/** Who asked or answered, as far as it is known: its session's run and the model it says it is. */
const sourceOk = (v: { run?: unknown; model?: unknown }) => (v.run === undefined || text(v.run, 128)) && (v.model === undefined || modelName(v.model) === v.model)
function sourceOf(action: { run?: unknown; model?: unknown }) {
  const model = modelName(action.model)
  return { ...(text(action.run, 128) && { run: action.run }), ...(model && { model }) }
}
const threeIds = (v: unknown): v is string[] => Array.isArray(v) && v.length === 3 && v.every(id => text(id, 512)) && new Set(v).size === 3

function validTarget(t: RequestTarget) {
  if (!t || !idsOk(t.ids)) return false
  if (t.source !== undefined && (!t.source || !Number.isFinite(t.source.width) || t.source.width <= 0 ||
      !Number.isFinite(t.source.height) || t.source.height <= 0)) return false
  const r = t.region
  return r === undefined || (t.ids.length === 1 && r && point(r) && r.x >= 0 && r.y >= 0 &&
    Number.isFinite(r.width) && r.width > 0 && Number.isFinite(r.height) && r.height > 0)
}

function readCard(dir: string, file: string): RequestCard {
  const card: RequestCard = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
  if (!card || !validId(card.id) || file !== card.id + '.json' || !Number.isSafeInteger(card.version) ||
      !Number.isFinite(card.at) || !point(card) || !text(card.words) || !validTarget(card.target) ||
      (card.claimed !== undefined && !text(card.claimed)) || (card.arrangements !== undefined && card.arrangements !== true) ||
      (card.question !== undefined && (!card.question || !text(card.question.agent) || !choicesOk(card.question.choices) || !sourceOk(card.question) ||
        (card.question.proposal !== undefined && !text(card.question.proposal, 128)) ||
        (card.question.reply !== undefined && !card.question.choices.includes(card.question.reply)))) ||
      (card.answer !== undefined && (!card.answer || !text(card.answer.words, 16000) || !text(card.answer.agent) || !sourceOk(card.answer) ||
        !Number.isFinite(card.answer.at) || !Number.isFinite(new Date(card.answer.at).getTime()) ||
        (card.answer.proposal !== undefined && !text(card.answer.proposal)) ||
        (card.answer.arrangements !== undefined && (!threeIds(card.answer.arrangements) || card.answer.proposal !== undefined))))) throw Error('Invalid request file')
  return card
}

function list(dir: string) {
  const cards: RequestCard[] = []
  for (const file of listNames(dir)) {
    if (!file.endsWith('.json')) continue
    try { cards.push(readCard(dir, file)) } catch { /* Keep unrelated cards readable. Never overwrite a damaged file. */ }
  }
  return cards.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
}

export class CardRefusal extends Error {}

const requestsDir = (folder: string, boardId: string) => path.join(folder, '.yuriful', 'requests', previewStem(boardId))

/** Read the saved cards without opening the board. An inaccessible folder belongs to this board alone. */
export function readBoardRequests(folder: string, boardId: string): RequestCard[] {
  try { return list(requestsDir(folder, boardId)) }
  catch { return [] }
}

/**
 * How many questions of a board wait for an answer. The boards list asks this of every board, and answered cards
 * stay on disk, so a card is read once and again only when its file is another one.
 */
export class OpenQuestions {
  private readonly boards = new Map<string, Map<string, { file: string; open: boolean }>>()

  constructor(private readonly folder: string) {}

  count(boardId: string): number {
    const known = this.boards.get(boardId)
    const cards = new Map<string, { file: string; open: boolean }>()
    try {
      const dir = requestsDir(this.folder, boardId)
      for (const name of listNames(dir)) {
        if (!name.endsWith('.json')) continue
        try {
          const { ino, size, mtimeMs, ctimeMs } = fs.statSync(path.join(dir, name))
          const file = [ino, size, mtimeMs, ctimeMs].join()
          const was = known?.get(name)
          cards.set(name, was?.file === file ? was : { file, open: isOpenQuestion(readCard(dir, name)) })
        } catch { /* Damaged or held just now. Tried again the next time. */ }
      }
    } catch { /* As `readBoardRequests`: nothing is known of this board. */ }
    this.boards.set(boardId, cards)
    return [...cards.values()].filter(card => card.open).length
  }
}

// After the vault has checked the board id, the entire read/decide/replace runs in one
// synchronous turn. Even two simultaneous claims on the same server have one winner.
export function requests(folder: string, board: {id:string; doc:BoardDoc}, agent: string | null, action?: CardAction | AgentAction) {
  const dir = requestsDir(folder, board.id)
  if (action === undefined) return { cards: list(dir) }
  if (!action || typeof action !== 'object') throw new CardRefusal('Choose a request action.')
  const isAgent = ['ask', 'claim', 'answer'].includes(action.action)
  if (isAgent !== (agent !== null)) throw new CardRefusal('That action is unavailable here.')
  let card: RequestCard
  const creating = action.action === 'create' || action.action === 'ask'
  if (creating) {
    const target: RequestTarget = action.action === 'ask' ? { ids: action.items } : action.target
    if (!validTarget(target) || !text(action.words)) throw new CardRefusal('Choose a target and give a question of up to 2,000 characters.')
    const records = [...board.doc.frames, ...board.doc.objects]
    const targets = target.ids.map(id => {
      const item = records.find(o => o.id === id)
      if (!item) throw new CardRefusal('Wait for the selection to save and try again.')
      return item
    })
    const r = target.region
    const image = targets[0]!
    if (r && (!('type' in image) || image.type !== 'image' ||
        (image.sourceWidth && r.x + r.width > image.sourceWidth + .01) ||
        (image.sourceHeight && r.y + r.height > image.sourceHeight + .01))) throw new CardRefusal('Mark a region of the picture.')
    const box = boundsOfTargets(targets.map(o => boxOf(o, board.doc)))!
    const source = r && 'type' in image && image.type === 'image' && image.sourceWidth && image.sourceHeight
      ? { width:image.sourceWidth, height:image.sourceHeight } : target.source
    card = { id: newId(), version: 1, at: Date.now(), target: { ids: target.ids, ...(r && { region: r, source }) },
      words: action.words.trim(), x: box.right + 32, y: box.top }
    if (action.action === 'ask') {
      if (!choicesOk(action.choices)) throw new CardRefusal('Give 2 to 10 distinct choices of up to 200 characters each.')
      const { proposal } = action
      const choices = action.choices.map(c => c.trim())
      if (proposal !== undefined) {
        const about = readListed(folder, board.id).find(p => p.id === proposal)
        if (about?.supersededBy) throw new CardRefusal(`Proposal ${about.id} was combined into proposal ${about.supersededBy}. Ask about that one.`)
        // One that combines several agents' work is anybody's to ask about.
        if (!about || !isWaiting(about) || (about.author.name !== agent && !about.supersedes)) throw new CardRefusal('Ask about one of your own waiting proposals on this board, or a combined one.')
        // The same question sent again after a lost answer stays one card.
        const again = list(dir).find(c => c.question?.agent === agent && c.question.proposal === proposal && c.question.reply === undefined &&
          c.words === card.words && c.question.choices.join('\n') === choices.join('\n') && c.target.ids.join('\n') === target.ids.join('\n'))
        if (again) return { card: again }
      }
      card.question = { agent: agent!, choices, ...(proposal !== undefined && { proposal }), ...sourceOf(action) }
    } else {
      if (!point(action)) throw new CardRefusal('Choose a place for the request.')
      if (action.arrangements !== undefined && action.arrangements !== true) throw new CardRefusal('Ask for three arrangements or none.')
      card.x = action.x
      card.y = action.y
      if (action.arrangements) card.arrangements = true
    }
    // Leave earlier conversations at this target accessible when a second one arrives.
    const nearby = list(dir).filter(c => Math.abs(c.x - card.x) < 240).sort((a, b) => a.y - b.y)
    for (const other of nearby) if (Math.abs(other.y - card.y) < 136) card.y = other.y + 148
  } else {
    if (!validId(action.id)) throw new CardRefusal('Give the request id.')
    try { card = readCard(dir, action.id + '.json') } catch { throw new CardRefusal('This request is missing or unreadable.') }
    if (!isAgent && (!('version' in action) || action.version !== card.version)) throw new CardRefusal('The request changed. Try again.')
    switch (action.action) {
      case 'move':
        if (!point(action)) throw new CardRefusal('Choose a place for the request.')
        card.x = action.x
        card.y = action.y
        break
      case 'delete':
        fs.unlinkSync(path.join(dir, card.id + '.json'))
        flushDir(dir)
        return { deleted: card.id }
      case 'choose':
        if (!card.question || card.question.reply || !card.question.choices.includes(action.choice)) throw new CardRefusal('Choose an available answer.')
        card.question.reply = action.choice
        break
      case 'claim':
      case 'answer':
        if (card.question || card.answer) throw new CardRefusal('This request is no longer open.')
        if (card.claimed && card.claimed !== agent) throw new CardRefusal(card.claimed + ' has claimed this request.')
        if (action.action === 'answer') {
          if (!text(action.words, 16000)) throw new CardRefusal('Give an answer of up to 16,000 characters.')
          const { proposal, arrangements } = action
          if (card.arrangements && arrangements === undefined) throw new CardRefusal('This request needs three arrangements. Link all three proposals together.')
          const own = proposal !== undefined || arrangements !== undefined ? readListed(folder, board.id).filter(p => p.author.name === agent) : []
          if (proposal !== undefined && !own.some(p => p.id === proposal)) {
            throw new CardRefusal('Link one of your own proposals on this board.')
          }
          const replaced = own.find(p => p.id === proposal)?.supersededBy
          if (replaced) throw new CardRefusal(`That proposal was combined into proposal ${replaced}.`)
          if (arrangements !== undefined) {
            if (proposal !== undefined) throw new CardRefusal('Choose either a single proposal or three arrangements.')
            if (!card.arrangements) throw new CardRefusal('This request asks for one answer. Link a single proposal instead.')
            if (!threeIds(arrangements) || !arrangements.every(id => own.some(p => p.id === id && isWaiting(p)))) {
              throw new CardRefusal('Link three different open proposals of your own on this board.')
            }
          }
          card.answer = { agent: agent!, words: action.words.trim(), at: Date.now(), ...(proposal && { proposal }), ...(arrangements && { arrangements }), ...sourceOf(action) }
        }
        card.claimed = agent!
        break
      default: throw new CardRefusal('Choose a request action.')
    }
    card.version++
  }
  fs.mkdirSync(dir, { recursive: true })
  const dest = path.join(dir, card.id + '.json')
  const temp = tempPath(dir, 'request')
  try {
    writeFlushed(temp, JSON.stringify(card) + '\n')
    if (creating) {
      if (!placeNew(temp, dest)) throw new CardRefusal('Try sending the request again.')
    } else fs.renameSync(temp, dest)
    flushDir(dir)
  } finally { fs.rmSync(temp, { force: true }) }
  return { card }
}
