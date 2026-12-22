// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHANGED_MEANWHILE, NOT_REACHED } from '../editor/Editor.ts'
import type { RequestCard } from '../model/requests.ts'
import type { Proposal, ProposalItem } from '../model/proposals/index.ts'
import { ALREADY_DECIDED, BEING_EDITED } from '../persistence/boardStore.ts'
import { VAULT_HEADER } from '../persistence/vaultApi.ts'
import type { AnswerResult } from './contract.ts'
import {
  PhoneQuestionsController,
  phoneChanges,
  proposalResult,
  usePhoneQuestions,
  type PhoneQuestion,
  type PhoneQuestionBoard,
} from './decisions.ts'

function makeCard(overrides: Partial<RequestCard> & { id: string }): RequestCard {
  return {
    version: 1,
    at: 100,
    x: 0,
    y: 0,
    target: { ids: ['item-1'] },
    words: 'Which splash should the next board follow?',
    ...overrides,
  }
}

function makeQuestionCard(
  id: string,
  opts: {
    version?: number
    at?: number
    agent?: string
    words?: string
    choices?: string[]
    reply?: string
  } = {},
): RequestCard {
  return makeCard({
    id,
    version: opts.version ?? 1,
    at: opts.at ?? 100,
    words: opts.words ?? 'Which splash should the next board follow?',
    question: {
      agent: opts.agent ?? 'Claude',
      choices: opts.choices ?? ['The foamy plume', 'The thin glassy fan', 'Neither'],
      ...(opts.reply !== undefined ? { reply: opts.reply } : {}),
    },
  })
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const boardA: PhoneQuestionBoard = { file: 'Study #2.board.jsonl', id: 'board-a', vault: 'vault-key-1' }
const boardB: PhoneQuestionBoard = { file: 'Second.board.jsonl', id: 'board-b', vault: 'vault-key-1' }

describe('phoneChanges', () => {
  const of = (...items: object[]) =>
    phoneChanges({ items: items.map((item, i) => ({ n: i + 1, labels: { t1: '“Quay”', i1: 'the image “Boats”' }, ...item }) as unknown as ProposalItem) } as Proposal)

  it('gives the words each change writes, and marks those that replace others', () => {
    expect(
      of(
        { kind: 'words', item: 't1', words: '# Harbour\n\nat six', saw: 'Old' },
        { kind: 'add-text', words: 'Photo by Ines' },
        { kind: 'caption', image: 'i1', words: 'Boats at rest', saw: 'Boats' },
        { kind: 'caption', image: 'i1', words: 'Boats at rest', saw: null },
        { kind: 'add-image', asset: 'a', sourceWidth: 1, sourceHeight: 1, caption: 'Low water' },
      ).map(({ words, replaces }) => [words, replaces]),
    ).toEqual([['# Harbour\n\nat six', true], ['Photo by Ines', undefined], ['Boats at rest', true], ['Boats at rest', undefined], ['Low water', undefined]])
  })

  it('leaves every other change as its line alone, and drops what is decided', () => {
    expect(
      of(
        { kind: 'words', item: 't1', words: 'New', saw: 'Old', outcome: { state: 'accepted', at: 1 } },
        { kind: 'style', item: 't1', target: 'text', style: { fontSize: 30 }, saw: {} },
        { kind: 'delete', item: 't1', saw: {} },
        { kind: 'add-frame', title: 'Night' },
      ),
    ).toEqual([{ says: 'Styles “Quay” with size 30' }, { says: 'Deletes “Quay”' }, { says: 'Adds the frame “Night” wherever it fits' }])
  })
})

describe('proposalResult', () => {
  const [accept, reject] = [{ kind: 'accept' }, { kind: 'reject' }] as const
  const no = (why?: string) => ({ applied: [], notApplied: why === undefined ? [] : [{ n: 1, why }] })

  it('tells an Accept that was taken, one worth trying again and one that came too late apart', () => {
    expect(proposalResult(accept, { applied: [1, 2], notApplied: [] }, false)).toBeNull()
    expect(proposalResult(accept, { applied: [1], notApplied: [{ n: 2, why: 'Its text changed.' }] }, true)).toBe('Saved 1 of 2 changes. Its text changed.')
    for (const waits of [true, false]) {
      expect(proposalResult(accept, no(ALREADY_DECIDED), waits)).toEqual({ gone: ALREADY_DECIDED })
      for (const why of [BEING_EDITED, NOT_REACHED, CHANGED_MEANWHILE]) expect(proposalResult(accept, no(why), waits)).toBe(why)
      expect(proposalResult(accept, no(), waits)).toBe('The board is still updating. Try again.')
    }
  })

  it('says a Reject came too late when the proposal no longer waits', () => {
    expect(proposalResult(reject, { applied: [1], notApplied: [] }, false)).toBeNull()
    expect(proposalResult(reject, no(), true)).toBe('The board is still updating. Try again.')
    expect(proposalResult(reject, no(), false)).toEqual({ gone: ALREADY_DECIDED })
  })
})

describe('PhoneQuestionsController', () => {
  it('reads open questions oldest first with encoded URL and vault header', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        ok: true,
        cards: [
          makeQuestionCard('q-newer', { at: 300, agent: 'Sol', words: 'Second?', choices: ['A', 'B'] }),
          makeQuestionCard('q-replied', { at: 50, reply: 'A', choices: ['A', 'B'] }),
          makeCard({ id: 'plain-request', at: 10 }),
          makeQuestionCard('q-empty', { at: 20, choices: [] }),
          makeQuestionCard('q-older', { at: 100, agent: 'Claude', words: 'First?', choices: ['Yes', 'No'] }),
        ],
      }),
    )

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    const ok = await ctrl.load()

    expect(ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/boards/Study%20%232.board.jsonl/requests?id=board-a',
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        headers: { [VAULT_HEADER]: 'vault-key-1' },
      }),
    )
    expect(ctrl.getQuestions()).toEqual([
      { kind: 'question', id: 'q-older', agent: 'Claude', words: 'First?', choices: ['Yes', 'No'] },
      { kind: 'question', id: 'q-newer', agent: 'Sol', words: 'Second?', choices: ['A', 'B'] },
    ])
  })

  it('posts exact choose body with current version and required headers', async () => {
    const card = makeQuestionCard('q1', { version: 4, choices: ['Warm', 'Cool'] })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [card] }))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          card: { ...card, version: 5, question: { ...card.question!, reply: 'Warm' } },
        }),
      )

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    await ctrl.load()

    const result = await ctrl.choose('q1', 'Warm')
    expect(result).toBeNull()
    expect(ctrl.getQuestions()).toEqual([])

    const [url, init] = fetchMock.mock.calls[1]!
    expect(url).toBe('/api/boards/Study%20%232.board.jsonl/requests?id=board-a')
    expect(init?.method).toBe('POST')
    expect(init?.cache).toBe('no-store')
    expect(init?.headers).toEqual({
      [VAULT_HEADER]: 'vault-key-1',
      'Content-Type': 'application/json',
    })
    const parsed = JSON.parse(String(init?.body))
    expect(Object.keys(parsed).sort()).toEqual(['action', 'choice', 'id', 'version'])
    expect(parsed).toEqual({ action: 'choose', id: 'q1', version: 4, choice: 'Warm' })
  })

  it('retries once with the new version when stale and the question is unchanged', async () => {
    const v1 = makeQuestionCard('q1', { version: 2, choices: ['Warm', 'Cool'] })
    const v2 = makeQuestionCard('q1', { version: 3, choices: ['Warm', 'Cool'] })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [v1] }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, detail: 'The request changed. Try again.' }, 400))
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [v2] }))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          card: { ...v2, version: 4, question: { ...v2.question!, reply: 'Cool' } },
        }),
      )

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    await ctrl.load()

    const result = await ctrl.choose('q1', 'Cool')
    expect(result).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({
      action: 'choose',
      id: 'q1',
      version: 2,
      choice: 'Cool',
    })
    expect(JSON.parse(String(fetchMock.mock.calls[3]![1]?.body))).toEqual({
      action: 'choose',
      id: 'q1',
      version: 3,
      choice: 'Cool',
    })
    expect(ctrl.getQuestions()).toEqual([])
  })

  it('reports when a stale question was already answered without retrying', async () => {
    const v1 = makeQuestionCard('q1', { version: 2, choices: ['Warm', 'Cool'] })
    const answered = makeQuestionCard('q1', { version: 3, choices: ['Warm', 'Cool'], reply: 'Warm' })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [v1] }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, detail: 'The request changed. Try again.' }, 400))
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [answered] }))

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    await ctrl.load()

    const result = await ctrl.choose('q1', 'Cool')
    expect(result).toEqual({ gone: 'This question was already answered.' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(ctrl.getQuestions()).toEqual([])
  })

  it('stops without retrying when a stale question changed its wording or choices', async () => {
    const v1 = makeQuestionCard('q1', { version: 2, words: 'Old question?', choices: ['Warm', 'Cool'] })
    const v2 = makeQuestionCard('q1', { version: 3, words: 'Different question?', choices: ['Warm', 'Cool'] })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [v1] }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, detail: 'The request changed. Try again.' }, 400))
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [v2] }))

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    await ctrl.load()

    const result = await ctrl.choose('q1', 'Warm')
    expect(result).toMatch(/changed/i)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps the last questions when a later read fails', async () => {
    const card = makeQuestionCard('q1', { version: 1, choices: ['A', 'B'] })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [card] }))
      .mockRejectedValueOnce(new Error('offline'))

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    await ctrl.load()
    expect(ctrl.getQuestions()).toHaveLength(1)

    const ok = await ctrl.load()
    expect(ok).toBe(false)
    expect(ctrl.getQuestions()).toHaveLength(1)
    expect(ctrl.getQuestions()[0]!.id).toBe('q1')
  })

  it('returns one plain sentence on network failure or refusal', async () => {
    const card = makeQuestionCard('q1', { version: 1, choices: ['A', 'B'] })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [card] }))
      .mockRejectedValueOnce(new Error('network down'))

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    await ctrl.load()

    const err = await ctrl.choose('q1', 'A')
    expect(typeof err).toBe('string')
    expect(err).not.toBe('')
    expect(err).not.toContain('\n')
    expect(ctrl.getQuestions()).toHaveLength(1)
  })

  it('ignores late read and choose answers for a board that is no longer current', async () => {
    const getA = deferred<Response>()
    const postA = deferred<Response>()
    const cardA = makeQuestionCard('qa', { words: 'Board A?', choices: ['Yes', 'No'] })
    const cardB = makeQuestionCard('qb', { words: 'Board B?', choices: ['Left', 'Right'] })

    const fetchMock = vi.fn<typeof fetch>().mockImplementation((url, init) => {
      const s = String(url)
      if (s.includes('board-a') && init?.method === 'GET') return getA.promise
      if (s.includes('board-a') && init?.method === 'POST') return postA.promise
      if (s.includes('board-b') && init?.method === 'GET') return Promise.resolve(jsonResponse({ ok: true, cards: [cardB] }))
      throw Error('Unexpected ' + s)
    })

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    const loadA = ctrl.load()

    // Switch to board B before board A responds.
    ctrl.setBoard(boardB)
    await ctrl.load()
    expect(ctrl.getQuestions().map((q) => q.id)).toEqual(['qb'])

    // Now board A's late GET resolves.
    getA.resolve(jsonResponse({ ok: true, cards: [cardA] }))
    await loadA
    expect(ctrl.getQuestions().map((q) => q.id)).toEqual(['qb'])

    // Start a choose on board B, then switch away before it finishes.
    const postB = deferred<Response>()
    fetchMock.mockImplementationOnce(() => postB.promise)
    const choosingB = ctrl.choose('qb', 'Left')
    ctrl.setBoard(null)
    postB.resolve(jsonResponse({ ok: false, detail: 'Too late.' }, 400))
    const res = await choosingB
    expect(res).toBeNull()
    expect(ctrl.getQuestions()).toEqual([])
  })

  it('retries stale version at most once and handles non-JSON errors and deleted cards with one plain sentence', async () => {
    const v1 = makeQuestionCard('q1', { version: 1, choices: ['A', 'B'] })
    const v2 = makeQuestionCard('q1', { version: 2, choices: ['A', 'B'] })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [v1] }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, detail: 'The request changed. Try again.' }, 400))
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [v2] }))
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))

    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard({ file: 'Plain.board.jsonl', id: 'b1' })
    await ctrl.load()

    // Also verifies vault header is omitted when board.vault is absent.
    expect(fetchMock.mock.calls[0]![1]?.headers).toEqual({})

    const err = await ctrl.choose('q1', 'A')
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(err).toBe('Could not save your answer. Try again.')

    // If stale and card was deleted on re-read, reports it without retrying.
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: false, detail: 'The request changed. Try again.' }, 400))
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [] }))

    const gone = await ctrl.choose('q1', 'A')
    expect(gone).toEqual({ gone: 'This question is no longer waiting.' })
    expect(fetchMock).toHaveBeenCalledTimes(6)
    expect(ctrl.getQuestions()).toEqual([])
  })

  it('looks again when the computer can’t find the question, and says when it no longer waits', async () => {
    const card = makeQuestionCard('q1', { choices: ['A', 'B'] })
    const missing = () => jsonResponse({ ok: false, detail: 'This request is missing or unreadable.' }, 400)
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [card] }))
      .mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [card] })) // its file was only held for a moment
      .mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [] }))
    const ctrl = new PhoneQuestionsController(fetchMock)
    ctrl.setBoard(boardA)
    await ctrl.load()
    expect(await ctrl.choose('q1', 'A')).toBe('This request is missing or unreadable.')
    expect(await ctrl.choose('q1', 'A')).toEqual({ gone: 'This question is no longer waiting.' })
    expect(ctrl.getQuestions()).toEqual([])
  })
})

describe('usePhoneQuestions', () => {
  let host: HTMLElement
  let root: Root
  let latest: { questions: PhoneQuestion[]; choose: (id: string, choice: string) => Promise<AnswerResult> }
  const fetchMock = vi.fn<typeof fetch>()

  function Harness({ board, revision }: { board: PhoneQuestionBoard | null; revision: number }) {
    latest = usePhoneQuestions(board, revision)
    return <div data-count={latest.questions.length} />
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  it('reloads on revision changes and when the page becomes visible', async () => {
    const q1 = makeQuestionCard('q1', { at: 10, choices: ['A', 'B'] })
    const q2 = makeQuestionCard('q2', { at: 20, choices: ['C', 'D'] })
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [q1] }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [q1, q2] }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, cards: [q2] }))

    await act(async () => root.render(<Harness board={boardA} revision={0} />))
    expect(latest.questions.map((q) => q.id)).toEqual(['q1'])

    await act(async () => root.render(<Harness board={boardA} revision={1} />))
    expect(latest.questions.map((q) => q.id)).toEqual(['q1', 'q2'])

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(latest.questions.map((q) => q.id)).toEqual(['q2'])
  })
})
