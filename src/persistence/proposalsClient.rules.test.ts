/**
 * Rules of `src/persistence/proposalsClient.ts` (Step 7c, Slice 7 plan: A28, T22, T30, T33 to T35,
 * T39, T43): typed calls to the proposal routes over a `request` function, mirroring `noteApi.ts`,
 * plus verifying that `HttpBoardStore` never re-uploads a proposed image it fetched via
 * `proposals.image`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeBoardFile } from '../model/boardFile.ts'
import { createEmptyDoc } from '../model/doc.ts'
import type { Proposal } from '../model/proposals/index.ts'
import type { StoredAsset } from '../model/types.ts'
import { imageNameOfFile } from '../model/vaultNames.ts'
import { VaultUnreachableError } from './boardStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import { createProposalsApi } from './proposalsClient.ts'
import type { ProposalsApi } from './proposalsClient.ts'
import { textRevision } from './sha256.ts'
import type { LoadAnswer, ProposalOutcomeEntry, ProposalOutcomesAnswer, SaveAnswer } from './vaultApi.ts'

type ListAnswer = Awaited<ReturnType<ProposalsApi['list']>>

interface RecordedCall {
  path: string
  init?: RequestInit
}

function fakeRequest(reply: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: RecordedCall[] = []
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    calls.push({ path, ...(init !== undefined && { init }) })
    return reply(path, init)
  })
  return { request, calls }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const SAMPLE_PROPOSAL: Proposal = {
  v: 1,
  id: 'prop-1',
  board: 'board-studio',
  author: { kind: 'agent', name: 'Codex' },
  run: 'run-1',
  at: 1_765_000_000_000,
  reason: 'Add pressing note below cover sleeve',
  base: 'rev-1',
  items: [{ n: 1, kind: 'add-text', words: 'Check gatefold weight' }],
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('A28, T22, T30, T39, T43: createProposalsApi.list', () => {
  it('A28, T30, T39, T43: sends GET to /api/boards/<encoded file>/proposals with optional state query and returns proposals and images', async () => {
    const answer: ListAnswer = {
      ok: true,
      proposals: [SAMPLE_PROPOSAL],
      images: [['asset-insert', 'insert-assetinsert.png']],
    }
    const { request, calls } = fakeRequest(() => jsonResponse(answer, 200))
    const api = createProposalsApi(request)

    const gotDefault = await api.list('Studio.board.jsonl')
    expect(gotDefault).toEqual(answer)
    expect(calls[0]!.init?.method ?? 'GET').toBe('GET')
    const urlDefault = new URL(calls[0]!.path, 'http://127.0.0.1')
    expect(urlDefault.pathname).toBe('/api/boards/Studio.board.jsonl/proposals')
    expect([null, 'pending']).toContain(urlDefault.searchParams.get('state'))

    const gotPending = await api.list('Studio.board.jsonl', 'pending')
    expect(gotPending).toEqual(answer)
    expect(calls[1]!.init?.method ?? 'GET').toBe('GET')
    const urlPending = new URL(calls[1]!.path, 'http://127.0.0.1')
    expect(urlPending.pathname).toBe('/api/boards/Studio.board.jsonl/proposals')
    expect(urlPending.searchParams.get('state')).toBe('pending')

    const gotAll = await api.list('Studio.board.jsonl', 'all')
    expect(gotAll).toEqual(answer)
    expect(calls[2]!.init?.method ?? 'GET').toBe('GET')
    const urlAll = new URL(calls[2]!.path, 'http://127.0.0.1')
    expect(urlAll.pathname).toBe('/api/boards/Studio.board.jsonl/proposals')
    expect(urlAll.searchParams.get('state')).toBe('all')
  })

  it('A28: encodes spaces, punctuation, hash, query and Unicode in the board file segment', async () => {
    const boardFile = 'Sleeve & pressing #1? 50% 盤.board.jsonl'
    const { request, calls } = fakeRequest(() => jsonResponse({ ok: true, proposals: [], images: [] }))
    const api = createProposalsApi(request)

    await api.list(boardFile, 'all')
    expect(calls[0]!.path).toBe(`/api/boards/${encodeURIComponent(boardFile)}/proposals?state=all`)
  })

  it('T22: returns a structured JSON refusal answer whatever its HTTP status', async () => {
    const cases: Array<[number, ListAnswer]> = [
      [404, { ok: false, error: 'not-found', detail: 'Board not found.' }],
      [503, { ok: false, error: 'busy', detail: 'Board file is open in another program.' }],
      [409, { ok: false, error: 'newer', detail: 'Board was saved by a newer Yuriful.' }],
      [422, { ok: false, error: 'unreadable', detail: 'Board file could not be read.' }],
      [400, { ok: false, error: 'bad-request', detail: 'Bad board name.' }],
      [507, { ok: false, error: 'cannot-write', reason: 'permission', place: 'Studio/boards', code: 'EACCES' }],
    ]
    for (const [status, expected] of cases) {
      const { request } = fakeRequest(() => jsonResponse(expected, status))
      const api = createProposalsApi(request)
      expect(await api.list('Studio.board.jsonl'), `status ${status}`).toEqual(expected)
    }
  })

  it('T22: rejects when the response is not a JSON answer with boolean ok, and propagates request failures', async () => {
    const badReplies: Array<[string, Response]> = [
      ['HTML gateway error', new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })],
      ['empty 500 body', new Response('', { status: 500 })],
      ['JSON null', jsonResponse(null, 200)],
      ['JSON primitive', jsonResponse('ok', 200)],
      ['JSON array', jsonResponse([], 200)],
      ['JSON object without ok', jsonResponse({ proposals: [] }, 200)],
      ['JSON object with non-boolean ok', jsonResponse({ ok: 'true', proposals: [] }, 200)],
    ]
    for (const [label, res] of badReplies) {
      const { request } = fakeRequest(() => res)
      const api = createProposalsApi(request)
      await expect(api.list('Studio.board.jsonl'), label).rejects.toThrow(Error)
    }

    const unreachable = new VaultUnreachableError()
    const failing = createProposalsApi(() => Promise.reject(unreachable))
    await expect(failing.list('Studio.board.jsonl')).rejects.toBe(unreachable)
  })
})

describe('A28, T3, T22, T33, T34: createProposalsApi.decide', () => {
  it('A28, T3: sends POST to /api/boards/<file>/proposals/<id>/outcomes with JSON { outcomes } and encodes both segments', async () => {
    const boardFile = 'Sleeves & notes #2?.board.jsonl'
    const proposalId = 'prop/2?x=1#frag 50%'
    const outcomes: ProposalOutcomeEntry[] = [
      { n: 1, state: 'accepted', made: 'fr-new-1' },
      { n: 2, state: 'accepted', made: 'tx-new-2' },
      { n: 3, state: 'rejected' },
    ]
    const answer: ProposalOutcomesAnswer = { ok: true, proposal: SAMPLE_PROPOSAL }
    const { request, calls } = fakeRequest(() => jsonResponse(answer, 200))
    const api = createProposalsApi(request)

    const got = await api.decide(boardFile, proposalId, outcomes)
    expect(got).toEqual(answer)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.path).toBe(`/api/boards/${encodeURIComponent(boardFile)}/proposals/${encodeURIComponent(proposalId)}/outcomes`)
    expect(calls[0]!.init?.method).toBe('POST')
    const headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get('content-type')).toMatch(/^application\/json\b/i)
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ outcomes })
  })

  it('T22, T35: returns structured refusal answers whatever the HTTP status, including invalid-outcomes, busy and cannot-write', async () => {
    const cases: Array<[number, ProposalOutcomesAnswer]> = [
      [422, { ok: false, error: 'invalid-outcomes', refusals: ['Change 1 was already decided.'] }],
      [404, { ok: false, error: 'not-found', detail: 'Proposal not found.' }],
      [503, { ok: false, error: 'busy', detail: 'Proposal file is busy.' }],
      [507, { ok: false, error: 'cannot-write', reason: 'full', place: 'Studio/.yuriful/proposals', code: 'ENOSPC' }],
      [400, { ok: false, error: 'bad-request', detail: 'Malformed outcomes.' }],
    ]
    for (const [status, expected] of cases) {
      const { request } = fakeRequest(() => jsonResponse(expected, status))
      const api = createProposalsApi(request)
      expect(await api.decide('Studio.board.jsonl', 'prop-1', [{ n: 1, state: 'rejected' }]), `status ${status}`).toEqual(expected)
    }
  })

  it('T22: rejects when decide gets a non-answer response, and propagates request failures', async () => {
    const badReplies: Array<[string, Response]> = [
      ['plain text 500', new Response('Internal error', { status: 500 })],
      ['JSON null', jsonResponse(null, 500)],
      ['JSON object without ok', jsonResponse({ proposal: SAMPLE_PROPOSAL }, 200)],
      ['JSON object with numeric ok', jsonResponse({ ok: 1 }, 200)],
    ]
    for (const [label, res] of badReplies) {
      const { request } = fakeRequest(() => res)
      const api = createProposalsApi(request)
      await expect(api.decide('Studio.board.jsonl', 'prop-1', [{ n: 1, state: 'accepted' }]), label).rejects.toThrow(Error)
    }

    const unreachable = new VaultUnreachableError()
    const failing = createProposalsApi(() => Promise.reject(unreachable))
    await expect(failing.decide('Studio.board.jsonl', 'prop-1', [{ n: 1, state: 'accepted' }])).rejects.toBe(unreachable)
  })
})

describe('T39: createProposalsApi.image and HttpBoardStore no-reupload', () => {
  it('T39: sends GET to /api/assets/<encoded file> and returns a StoredAsset with the given id, derived name, type and exact bytes', async () => {
    const file = 'Gatefold & insert #1? 50%-assetinsert01.png'
    const raw = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 99, 42])
    const { request, calls } = fakeRequest(
      () => new Response(raw, { status: 200, headers: { 'Content-Type': 'image/png' } }),
    )
    const api = createProposalsApi(request)

    const asset = await api.image('asset-insert-01', file)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.init?.method ?? 'GET').toBe('GET')
    expect(calls[0]!.path).toBe(`/api/assets/${encodeURIComponent(file)}`)
    expect(asset).not.toBeNull()
    expect(asset!.id).toBe('asset-insert-01')
    expect(asset!.name).toBe(imageNameOfFile(file))
    expect(asset!.type).toBe('image/png')
    expect(Array.from(new Uint8Array(asset!.bytes))).toEqual(Array.from(raw))
  })

  it('T39: returns null when /api/assets/<file> answers 404, and rejects on server failure or network error', async () => {
    const { request: missingReq } = fakeRequest(() => jsonResponse({ ok: false, error: 'bad-request', detail: 'No such image.' }, 404))
    expect(await createProposalsApi(missingReq).image('asset-gone', 'gone-assetgone.png')).toBeNull()

    const { request: errReq } = fakeRequest(() => new Response('Server error', { status: 500 }))
    await expect(createProposalsApi(errReq).image('asset-err', 'err-asseterr.png')).rejects.toThrow(Error)

    const unreachable = new VaultUnreachableError()
    await expect(createProposalsApi(() => Promise.reject(unreachable)).image('asset-net', 'net-assetnet.png')).rejects.toBe(unreachable)
  })

  it('T39: an image fetched through HttpBoardStore.proposals.image is marked held and never uploaded a second time on save', async () => {
    const file = 'Studio.board.jsonl'
    const initial = { title: 'Studio', frames: [], objects: [] }
    const initialText = writeBoardFile(initial, { id: 'b-studio', savedBy: 'naky' })!
    const initialRev = textRevision(initialText)
    const imgId = 'asset-insert-99'
    const imgFile = `insert-${imgId.replace(/-/g, '')}.png`
    const imgBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])

    const seen: Array<{ method: string; path: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, 'http://127.0.0.1')
        const method = init?.method ?? 'GET'
        seen.push({ method, path: url.pathname + url.search })
        if (url.pathname === `/api/boards/${encodeURIComponent(file)}` && method === 'GET') {
          const ans: LoadAnswer = { state: 'ok', device: 'naky', file, rev: initialRev, text: initialText, images: [] }
          return jsonResponse(ans, 200)
        }
        if (url.pathname === `/api/assets/${encodeURIComponent(imgFile)}` && method === 'GET') {
          return new Response(imgBytes, { status: 200, headers: { 'Content-Type': 'image/png' } })
        }
        if (url.pathname === `/api/boards/${encodeURIComponent(file)}/save` && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as { rev: string }
          const ans: SaveAnswer = { ok: true, rev: body.rev, file }
          return jsonResponse(ans, 200)
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`)
      }),
    )

    const store = new HttpBoardStore({ baseUrl: 'http://127.0.0.1', board: file })
    const loaded = await store.load()
    expect(loaded).not.toBeNull()
    expect(store.proposals).toBeDefined()

    const fetched = await store.proposals!.image(imgId, imgFile)
    expect(fetched).not.toBeNull()

    const nextDoc = {
      ...createEmptyDoc(),
      title: 'Studio',
      objects: [
        {
          type: 'image' as const,
          id: 'im-new',
          assetId: imgId,
          left: 40,
          top: 40,
          angle: 0,
          scaleX: 1,
          scaleY: 1,
          sourceWidth: 200,
          sourceHeight: 150,
        },
      ],
    }
    const assetsById = new Map<string, StoredAsset>([[imgId, fetched!]])
    await store.save(nextDoc, loaded!.token, (id) => assetsById.get(id))

    // Zero PUT /api/assets/... calls: the image was already in assets/ and must not be uploaded again.
    expect(seen.filter((r) => r.method === 'PUT' && r.path.startsWith('/api/assets/'))).toEqual([])
    expect(seen.some((r) => r.method === 'POST' && r.path === `/api/boards/${encodeURIComponent(file)}/save`)).toBe(true)
  })
})
