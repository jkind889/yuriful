import { useCallback, useEffect, useState } from 'react'
import { changeRefs, itemWords, proposedWords } from '../model/proposals/index.ts'
import type { Proposal } from '../model/proposals/index.ts'
import { isOpenQuestion } from '../model/requests.ts'
import type { RequestCard } from '../model/requests.ts'
import type { Decided } from '../editor/pendingProposals.ts'
import { ALREADY_DECIDED, SUPERSEDED } from '../persistence/boardStore.ts'
import { VAULT_HEADER } from '../persistence/vaultApi.ts'
import type { AnswerResult, DecisionAnswer, PhoneChange, PhoneDecision } from './contract.ts'

export type PhoneQuestion = Extract<PhoneDecision, { kind: 'question' }>

export interface PhoneQuestionBoard {
  file: string
  id: string
  vault?: string
}

const EMPTY_QUESTIONS: PhoneQuestion[] = []

function boardKeyOf(board: PhoneQuestionBoard | null): string {
  if (!board) return ''
  return `${board.file}\0${board.id}\0${board.vault ?? ''}`
}

function requestsUrl(board: PhoneQuestionBoard): string {
  return '/api/boards/' + encodeURIComponent(board.file) + '/requests?id=' + encodeURIComponent(board.id)
}

function plainSentence(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const firstLine = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  return firstLine || fallback
}

/** The card there is another one than the phone knows, or none: the cards are read again. */
function isStale(status: number, body: { detail?: unknown; error?: unknown } | null): boolean {
  if (body?.error === 'stale' || body?.error === 'conflict') return true
  const detail = typeof body?.detail === 'string' ? body.detail : ''
  if (/request changed|request is missing|stale|version/i.test(detail)) return true
  if (status === 409 && !detail) return true
  return false
}

function sameQuestion(a: RequestCard, b: RequestCard): boolean {
  if (a.words !== b.words || !a.question || !b.question) return false
  if (a.question.agent !== b.question.agent) return false
  if (a.question.choices.length !== b.question.choices.length) return false
  return a.question.choices.every((choice, i) => choice === b.question!.choices[i])
}

/** D2: the changes of a proposal still to decide, in the words of the computer's Proposals panel. */
export function phoneChanges(proposal: Proposal): PhoneChange[] {
  const name = changeRefs(proposal)
  return proposal.items
    .filter((item) => !item.outcome)
    .map((item) => {
      const says = itemWords(item, name)
      const words = proposedWords(item)
      const replaces = item.kind === 'words' || (item.kind === 'caption' && item.saw !== null)
      return { says: says.charAt(0).toUpperCase() + says.slice(1), ...(words !== undefined && { words }), ...(replaces && { replaces }) }
    })
}

/** What the sheet is told of a proposal's answer (D3). `waits`: the proposal is still among those to decide. */
export function proposalResult(given: DecisionAnswer, { applied, notApplied }: Decided, waits: boolean): AnswerResult {
  const why = notApplied[0]?.why
  if (applied.length > 0) return why === undefined ? null : `Saved ${applied.length} of ${applied.length + notApplied.length} changes. ${why}`
  // An Accept says itself when it came too late. A Reject only finds nothing left to reject.
  if (why === ALREADY_DECIDED || (given.kind === 'reject' && !waits)) return { gone: ALREADY_DECIDED }
  if (why === SUPERSEDED) return { gone: SUPERSEDED }
  return why ?? 'The board is still updating. Try again.'
}

const ANSWERED = { gone: 'This question was already answered.' }
const NOT_WAITING = { gone: 'This question is no longer waiting.' }

/** The questions still to answer, oldest first. */
export function openQuestionsFrom(cards: readonly RequestCard[]): PhoneQuestion[] {
  const open = cards.filter(isOpenQuestion)
  open.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
  return open.map((card) => ({
    kind: 'question',
    id: card.id,
    agent: card.question.model ?? card.question.agent,
    words: card.words,
    choices: [...card.question.choices],
  }))
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await res.json()
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function fetchCards(board: PhoneQuestionBoard, fetchImpl: typeof fetch): Promise<RequestCard[] | null> {
  try {
    const res = await fetchImpl(requestsUrl(board), {
      method: 'GET',
      cache: 'no-store',
      headers: { ...(board.vault && { [VAULT_HEADER]: board.vault }) },
    })
    const body = await readJson(res)
    if (!res.ok || !body || body.ok !== true || !Array.isArray(body.cards)) return null
    return body.cards as RequestCard[]
  } catch {
    return null
  }
}

type PostOutcome =
  | { ok: true; card?: RequestCard }
  | { ok: false; stale: boolean; detail: string }

async function postChoice(
  board: PhoneQuestionBoard,
  id: string,
  version: number,
  choice: string,
  fetchImpl: typeof fetch,
): Promise<PostOutcome> {
  try {
    const res = await fetchImpl(requestsUrl(board), {
      method: 'POST',
      cache: 'no-store',
      headers: {
        ...(board.vault && { [VAULT_HEADER]: board.vault }),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'choose', id, version, choice }),
    })
    const body = await readJson(res)
    if (res.ok && body?.ok === true) {
      return { ok: true, card: body.card as RequestCard | undefined }
    }
    const stale = isStale(res.status, body)
    return {
      ok: false,
      stale,
      detail: plainSentence(body?.detail, 'Could not save your answer. Try again.'),
    }
  } catch {
    return { ok: false, stale: false, detail: 'Could not save your answer. Try again.' }
  }
}

/**
 * Plain non-React state & fetch controller for a phone board's open agent questions.
 * Keeps the last questions on failed reads, retries stale versions once if the question is unchanged,
 * and ignores any response that lands after the current board changed.
 */
export class PhoneQuestionsController {
  private readonly fetchImpl: typeof fetch
  private listener: ((questions: PhoneQuestion[], boardKey: string) => void) | null = null
  private board: PhoneQuestionBoard | null = null
  private boardKey = ''
  private generation = 0
  private loadSeq = 0
  private appliedSeq = 0
  private cards = new Map<string, RequestCard>()
  private questions: PhoneQuestion[] = EMPTY_QUESTIONS

  constructor(fetchImpl: typeof fetch = (...args) => fetch(...args)) {
    this.fetchImpl = fetchImpl
  }

  setListener(listener: ((questions: PhoneQuestion[], boardKey: string) => void) | null) {
    this.listener = listener
  }

  setBoard(board: PhoneQuestionBoard | null): boolean {
    const key = boardKeyOf(board)
    if (key === this.boardKey) return false
    this.board = board ? { file: board.file, id: board.id, ...(board.vault !== undefined ? { vault: board.vault } : {}) } : null
    this.boardKey = key
    this.generation += 1
    this.loadSeq = 0
    this.appliedSeq = 0
    this.cards = new Map()
    this.questions = EMPTY_QUESTIONS
    this.listener?.(this.questions, this.boardKey)
    return true
  }

  getQuestions(): PhoneQuestion[] {
    return this.questions
  }

  private applyCards(cards: readonly RequestCard[], seq: number) {
    this.appliedSeq = Math.max(this.appliedSeq, seq)
    this.cards = new Map(cards.map((card) => [card.id, card]))
    this.questions = openQuestionsFrom(cards)
    this.listener?.(this.questions, this.boardKey)
  }

  private applyAnswered(origCard: RequestCard, choice: string, updated: RequestCard | undefined) {
    const seq = ++this.loadSeq
    this.appliedSeq = seq
    const nextCard: RequestCard =
      updated ?? {
        ...origCard,
        version: origCard.version + 1,
        question: origCard.question ? { ...origCard.question, reply: choice } : undefined,
      }
    this.cards.set(nextCard.id, nextCard)
    this.questions = openQuestionsFrom([...this.cards.values()])
    this.listener?.(this.questions, this.boardKey)
  }

  async load(): Promise<boolean> {
    const board = this.board
    const gen = this.generation
    if (!board) return false
    const seq = ++this.loadSeq
    const cards = await fetchCards(board, this.fetchImpl)
    if (this.generation !== gen || seq < this.appliedSeq) return false
    if (!cards) return false
    this.applyCards(cards, seq)
    return true
  }

  async choose(id: string, choice: string): Promise<AnswerResult> {
    const board = this.board
    const gen = this.generation
    if (!board) return 'Open this board again.'

    let card = this.cards.get(id)
    if (!card) {
      const seq = ++this.loadSeq
      const freshCards = await fetchCards(board, this.fetchImpl)
      if (this.generation !== gen) return null
      if (!freshCards) return 'Could not check this question. Try again.'
      this.applyCards(freshCards, seq)
      card = this.cards.get(id)
    }

    if (!card || !card.question) return NOT_WAITING
    if (card.question.reply) return ANSWERED

    const origCard = card
    const first = await postChoice(board, id, origCard.version, choice, this.fetchImpl)
    if (this.generation !== gen) return null

    if (first.ok) {
      this.applyAnswered(origCard, choice, first.card)
      return null
    }

    if (!first.stale) {
      return first.detail
    }

    const seq = ++this.loadSeq
    const freshCards = await fetchCards(board, this.fetchImpl)
    if (this.generation !== gen) return null
    if (!freshCards) return 'Could not check this question. Try again.'
    this.applyCards(freshCards, seq)

    const fresh = this.cards.get(id)
    if (!fresh || !fresh.question) return NOT_WAITING
    if (fresh.question.reply) return ANSWERED
    if (!sameQuestion(origCard, fresh) || !fresh.question.choices.includes(choice)) {
      return 'This question changed. Look again.'
    }
    if (fresh.version === origCard.version) {
      return first.detail
    }

    const retry = await postChoice(board, id, fresh.version, choice, this.fetchImpl)
    if (this.generation !== gen) return null
    if (retry.ok) {
      this.applyAnswered(fresh, choice, retry.card)
      return null
    }
    return retry.detail
  }
}

export function usePhoneQuestions(
  board: { file: string; id: string; vault?: string } | null,
  revision: number,
): { questions: Extract<PhoneDecision, { kind: 'question' }>[]; choose(id: string, choice: string): Promise<AnswerResult> } {
  const [controller] = useState(() => new PhoneQuestionsController())
  const file = board?.file ?? null
  const id = board?.id ?? null
  const vault = board?.vault
  const currentKey = file && id ? boardKeyOf({ file, id, vault }) : ''
  const [state, setState] = useState<{ key: string; questions: PhoneQuestion[] }>({
    key: '',
    questions: EMPTY_QUESTIONS,
  })

  useEffect(() => {
    controller.setListener((questions, key) => setState({ key, questions }))
    return () => controller.setListener(null)
  }, [controller])

  useEffect(() => {
    const target = file && id ? { file, id, ...(vault !== undefined ? { vault } : {}) } : null
    controller.setBoard(target)
    if (!target) return
    void controller.load()
  }, [controller, file, id, vault, revision])

  useEffect(() => {
    if (!file || !id) return
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void controller.load()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [controller, file, id, vault])

  const choose = useCallback((qid: string, choice: string) => controller.choose(qid, choice), [controller])
  return {
    questions: state.key === currentKey ? state.questions : EMPTY_QUESTIONS,
    choose,
  }
}
