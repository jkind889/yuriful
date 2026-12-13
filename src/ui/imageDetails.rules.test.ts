/**
 * Image details on a folder board (agent canvas spec rules 11 to 13, 30, 76; Slice 11): the requests the panel
 * sends, and the owner's description while it is typed. Typed words are never lost: a failed save keeps them,
 * and words typed during a save are saved next.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VAULT_HEADER } from '../persistence/vaultApi.ts'
import {
  boardName, findSimilar, loadDetails, matchAddress, OWNER_LIMIT, OwnerDraft, ownerDraft, draftKey, forgetDrafts,
  SAVE_PAUSE_MS, saveOwnerDescription, shownMatches,
} from './ImageDetails.tsx'
import type { ImageDetailsData, SimilarMatch } from './ImageDetails.tsx'

const details = (owner: string, revision: string): ImageDetailsData => ({ owner, agent: 'A dusk street', source: 'https://example.test/p', colours: ['#112233'], revision })
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('requests', () => {
  it('reads details with the vault key, no-store, the asset in the query', async () => {
    const fetchFn = vi.fn(async () => json(200, { ok: true, details: details('mine', 'r1') }))
    await expect(loadDetails('a/b c.png', 'key-1', fetchFn)).resolves.toEqual(details('mine', 'r1'))
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/images/details?asset=a%2Fb%20c.png')
    expect(init.cache).toBe('no-store')
    expect(new Headers(init.headers).get(VAULT_HEADER)).toBe('key-1')
    expect(init.method).toBeUndefined()
  })

  it('saves the owner description as JSON with its revision, kept alive across a page change', async () => {
    const fetchFn = vi.fn(async () => json(200, { ok: true, details: details('new', 'r2') }))
    await saveOwnerDescription('x', 'new', 'r1', undefined, fetchFn)
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ owner: 'new', revision: 'r1' })
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
    expect(new Headers(init.headers).has(VAULT_HEADER)).toBe(false)
    expect(init.keepalive).toBe(true)
  })

  it('asks for similar pictures by asset', async () => {
    const fetchFn = vi.fn(async () => json(200, { ok: true, matches: [], skipped: 2 }))
    await expect(findSimilar('x', 'k', fetchFn)).resolves.toEqual({ matches: [], skipped: 2 })
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/images/similar')
    expect(JSON.parse(init.body as string)).toEqual({ asset: 'x' })
  })

  it.each([
    ['a refusal with a sentence', async () => json(409, { ok: false, detail: 'Changed in another tab.' }), 'Changed in another tab.'],
    ['ok:false with status 200', async () => json(200, { ok: false, detail: 'No model.' }), 'No model.'],
    ['a refusal without a sentence', async () => json(500, { ok: false }), 'Could not reach Yuriful.'],
    ['a body that is not JSON', async () => new Response('<html>', { status: 502 }), 'Could not reach Yuriful.'],
    ['no answer at all', async () => { throw new TypeError('Failed to fetch') }, 'Could not reach Yuriful.'],
  ])('a failure says why: %s', async (_, answer, sentence) => {
    await expect(loadDetails('x', undefined, vi.fn(answer))).rejects.toThrow(sentence)
  })

  it('a stopped search stays an abort, not a failure sentence', async () => {
    const abort = new AbortController()
    abort.abort()
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      return json(200, { ok: true, matches: [], skipped: 0 })
    })
    await expect(findSimilar('x', undefined, fetchFn as typeof fetch, abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('matches', () => {
  const m = (file: string, item: string, score: number): SimilarMatch => ({ file, item, score, title: item, asset: item, description: '', thumbnail: 'data:,' })

  it('best first, without the picture itself (the same item on the same board)', () => {
    const shown = shownMatches([m('a.board.jsonl', 'low', 0.2), m('a.board.jsonl', 'self', 1), m('b.board.jsonl', 'self', 0.9), m('a.board.jsonl', 'high', 0.8)], { file: 'a.board.jsonl', item: 'self' })
    expect(shown.map(s => `${s.file}#${s.item}`)).toEqual(['b.board.jsonl#self', 'a.board.jsonl#high', 'a.board.jsonl#low'])
  })

  it('a match opens its board at the item, as board search does', () => {
    expect(matchAddress({ file: 'Night walks.board.jsonl', item: 'i 1' })).toBe('/b/Night%20walks#i%201')
    expect(boardName('trips/Night walks.board.jsonl')).toBe('Night walks')
  })
})

describe('the owner description while typed', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => { vi.useRealTimers(); forgetDrafts() })

  const setup = (send: (owner: string, revision: string) => Promise<ImageDetailsData>, reload = async () => details('theirs', 'r9')) =>
    new OwnerDraft('a1', 'r1', 'old', vi.fn(send), vi.fn(reload))

  it('saves after a pause, once, with the revision it was typed on', async () => {
    const send = vi.fn(async (owner: string) => details(owner, 'r2'))
    const d = new OwnerDraft('a1', 'r1', 'old', send, async () => details('', 'r'))
    d.type('o'); d.type('ol'); d.type('old words')
    expect(d.get().status).toBe('waiting')
    await vi.advanceTimersByTimeAsync(SAVE_PAUSE_MS - 1)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledExactlyOnceWith('old words', 'r1')
    expect(d.get()).toEqual({ text: 'old words', status: 'saved', error: '' })
  })

  it('typing back to the saved words sends nothing', async () => {
    const send = vi.fn(async (owner: string) => details(owner, 'r2'))
    const d = new OwnerDraft('a1', 'r1', 'old', send, async () => details('', 'r'))
    d.type('olde'); d.type('old')
    await vi.advanceTimersByTimeAsync(SAVE_PAUSE_MS * 2)
    await d.flush()
    expect(send).not.toHaveBeenCalled()
    expect(d.get().status).toBe('saved')
  })

  it('leaving the field saves at once; words typed during the save are saved next with the new revision', async () => {
    let finish!: (v: ImageDetailsData) => void
    const send = vi.fn((owner: string, revision: string) => revision === 'r1' ? new Promise<ImageDetailsData>(r => { finish = r }) : Promise.resolve(details(owner, 'r3')))
    const d = new OwnerDraft('a1', 'r1', 'old', send, async () => details('', 'r'))
    d.type('first')
    const saving = d.flush()
    expect(d.get().status).toBe('saving')
    d.type('first and more')
    await d.flush() // already saving: waits its turn
    finish(details('first', 'r2'))
    await saving
    await vi.runAllTimersAsync()
    expect(send.mock.calls).toEqual([['first', 'r1'], ['first and more', 'r2']])
    expect(d.get()).toEqual({ text: 'first and more', status: 'saved', error: '' })
  })

  it('a failed save keeps the words and the reason; typing on does not resend until asked', async () => {
    const send = vi.fn(async () => { throw Error('Changed in another tab.') })
    const d = setup(send)
    d.type('mine')
    await d.flush()
    expect(d.get()).toEqual({ text: 'mine', status: 'failed', error: 'Changed in another tab.' })
    d.type('mine, still')
    await vi.advanceTimersByTimeAsync(SAVE_PAUSE_MS * 3)
    await d.flush()
    expect(send).toHaveBeenCalledTimes(1)
    expect(d.get()).toMatchObject({ text: 'mine, still', status: 'failed' })
  })

  it('Try again reads the current revision, keeps the typed words and saves them', async () => {
    const send = vi.fn(async (owner: string, revision: string) => {
      if (revision === 'r1') throw Error('Changed in another tab.')
      return details(owner, 'r10')
    })
    const d = setup(send)
    d.type('mine')
    await d.flush()
    await d.retry()
    expect(send.mock.calls.at(-1)).toEqual(['mine', 'r9'])
    expect(d.get()).toEqual({ text: 'mine', status: 'saved', error: '' })
  })

  it('Try again that cannot reach the server stays failed with the words', async () => {
    const d = setup(async () => { throw Error('Could not reach Yuriful.') }, async () => { throw Error('Could not reach Yuriful.') })
    d.type('mine')
    await d.flush()
    await d.retry()
    expect(d.get()).toEqual({ text: 'mine', status: 'failed', error: 'Could not reach Yuriful.' })
  })

  it(`the description stops at ${OWNER_LIMIT} characters`, () => {
    const d = setup(async (o) => details(o, 'r2'))
    d.type('x'.repeat(OWNER_LIMIT + 50))
    expect(d.get().text).toHaveLength(OWNER_LIMIT)
  })

  it('newer details replace the field only when nothing waits to be saved', async () => {
    const d = setup(async (o) => details(o, 'r2'))
    d.adopt(details('from another tab', 'r5'))
    expect(d.get()).toMatchObject({ text: 'from another tab', status: 'saved' })
    d.type('typing')
    d.adopt(details('later elsewhere', 'r6'))
    expect(d.get().text).toBe('typing')
  })

  it('a draft outlives the panel: opening the picture again finds the unsaved words', async () => {
    const make = () => setup(async () => { throw Error('Offline') })
    const first = ownerDraft(draftKey('a1', 'k'), make)
    first.type('unsaved')
    await first.flush()
    const again = ownerDraft(draftKey('a1', 'k'), make)
    expect(again).toBe(first)
    again.adopt(details('server copy', 'r7'))
    expect(again.get()).toMatchObject({ text: 'unsaved', status: 'failed' })
    expect(ownerDraft(draftKey('a1', 'other vault'), make)).not.toBe(first)
  })
})
