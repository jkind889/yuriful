// @vitest-environment node
/**
 * Several agents on one board: a combined proposal replaces its predecessors for good, alternatives for one
 * request, reuse of waiting rows, the snapshot of what waits, and the Stash as a source of pictures.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Proposal } from '../src/model/proposals/index.ts'
import { findImageFile } from '../src/model/vaultNames.ts'
import { AGENT_HEADER, TOKEN_COOKIE } from '../src/persistence/vaultApi.ts'
import {
  STUDIO_COVER_ASSET_ID, apiRequest, getProposals, makePng, postDraft, postOutcomes, proposalsDirOf, readStoredProposals, sendHttp,
  startProposalServer, stubPreviewRenderer, type ProposalServer, type StartServerOptions,
} from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'

const running: ProposalServer[] = []
afterEach(async () => { for (const s of running.splice(0)) await s.close() })

async function open(opts: StartServerOptions = {}) {
  const s = await startProposalServer(opts)
  running.push(s)
  const board = s.boardFile
  const tool = (name: string, args: object, agent = 'Lead', run?: string) => callTool(s.dir, name, args, { agent, ...(run && { run }) })
  const propose = async (agent: string, changes: unknown[], more: object = {}) => {
    s.advanceClock(1000)
    const res = await postDraft(s, board, { reason: `From ${agent}`, run: `run-${agent}`, changes, ...more } as never, { agent })
    expect(res.status, JSON.stringify(res.json)).toBe(201)
    return res.json!.proposal as Proposal
  }
  const refused = async (changes: unknown[], more: object) => {
    const res = await postDraft(s, board, { reason: 'Together', changes, ...more } as never, { agent: 'Lead' })
    expect(res.json?.ok).toBe(false)
    return JSON.stringify(res.json)
  }
  const list = async (state?: 'all') => {
    const res = await getProposals(s, board, state)
    return res.json!.proposals as Array<Proposal & { supersededBy?: string; contributors?: unknown[] }>
  }
  const owner = (data: object) => sendHttp(s.port, 'POST', `/api/boards/${encodeURIComponent(board)}/requests?id=${s.boardId}`,
    { Cookie: `${TOKEN_COOKIE}=${s.vault.token}`, 'Content-Type': 'application/json' }, JSON.stringify(data))
  const critique = async () => {
    const res = await owner({ action: 'create', target: { ids: ['f-sleeves'] }, x: 0, y: 0, words: 'What is missing?' })
    return (res.json!.card as { id: string }).id
  }
  return { s, board, tool, propose, refused, list, owner, critique }
}
const text = (words: string, more: object = {}) => ({ kind: 'add-text', words, ...more })

it('replaces its predecessors for good: they leave every list and count, refuse a decision, and stay when it is rejected', async () => {
  const { s, board, propose, list } = await open()
  const a = await propose('Luna', [text('Day')], { model: '  Opus 5  ' })
  const b = await propose('June', [text('Night')])
  const files = () => [a, b].map(p => JSON.stringify(readStoredProposals(s.dir, s.boardId).find(x => x.id === p.id)))
  const before = files()
  const both = await propose('Lead', [
    { kind: 'reuse', proposal: a.id, n: 1, name: 'day' }, { kind: 'reuse', proposal: b.id, n: 1, place: { below: '#day' } }, text('Dusk'),
  ], { supersedes: [a.id, b.id] })
  expect(both.items.map(i => [i.kind, 'words' in i && i.words])).toEqual([['add-text', 'Day'], ['add-text', 'Night'], ['add-text', 'Dusk']])
  expect(files()).toEqual(before)
  expect(await list()).toMatchObject([{ id: both.id, contributors: [{ id: a.id, agent: 'Luna', model: 'Opus 5', run: 'run-Luna' }, { id: b.id, agent: 'June' }] }])
  expect((await list('all')).filter(p => p.supersededBy === both.id).map(p => p.id)).toEqual([a.id, b.id])
  const boards = await apiRequest(s, 'GET', '/api/boards')
  expect((boards.json!.boards as Array<{ file: string; pending?: number }>).find(x => x.file === board)).toMatchObject({ pending: 1 })

  for (const state of ['accepted', 'rejected'] as const) {
    const answer = await postOutcomes(s, board, a.id, [{ n: 1, state }])
    expect(answer.status).toBe(409)
    expect(answer.json).toMatchObject({ ok: false, error: 'superseded' })
  }
  expect((await postOutcomes(s, board, both.id, [1, 2, 3].map(n => ({ n, state: 'rejected' as const })))).status).toBe(200)
  expect(await list()).toEqual([])
  expect((await postOutcomes(s, board, b.id, [{ n: 1, state: 'accepted' }])).json).toMatchObject({ error: 'superseded' })
})

it('refuses predecessors that are unknown, repeated, decided or already replaced, and stores nothing', async () => {
  const { s, board, propose, refused } = await open()
  const a = await propose('Luna', [text('Day'), text('Dawn')])
  const b = await propose('June', [text('Night')])
  const count = () => readStoredProposals(s.dir, s.boardId).length
  await postOutcomes(s, board, a.id, [{ n: 1, state: 'rejected' }])
  await refused([text('x')], { supersedes: ['no-such-id'] })
  await refused([text('x')], { supersedes: [b.id, b.id] })
  await refused([text('x')], { supersedes: [a.id] })
  expect(count()).toBe(2)
  await propose('Lead', [text('Both')], { supersedes: [b.id] })
  await refused([text('x')], { supersedes: [b.id] })
  expect(count()).toBe(3)
})

it('fails closed while a file that may replace the proposal cannot be read', async () => {
  const { s, board, propose, refused } = await open()
  const a = await propose('Luna', [text('Day')])
  const both = await propose('Lead', [text('Both')], { supersedes: [a.id] })
  const file = path.join(proposalsDirOf(s.dir, s.boardId), `${both.id}.json`)
  const whole = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, whole.slice(0, -5))
  const answer = await postOutcomes(s, board, a.id, [{ n: 1, state: 'accepted' }])
  expect(answer.json?.ok).toBe(false)
  await refused([text('x')], { supersedes: [a.id] })
  expect(readStoredProposals(s.dir, s.boardId).find(p => p.id === a.id)?.items[0]?.outcome).toBeUndefined()
})

it('takes over rows only from the proposals it replaces, and only what is still an addition there', async () => {
  const { propose, refused } = await open()
  const a = await propose('Luna', [text('Day'), { kind: 'words', item: 'T6', words: 'New title' }])
  const other = await propose('June', [text('Night')])
  await refused([{ kind: 'reuse', proposal: a.id, n: 1 }], {})
  await refused([{ kind: 'reuse', proposal: other.id, n: 1 }], { supersedes: [a.id] })
  await refused([{ kind: 'reuse', proposal: a.id, n: 2 }], { supersedes: [a.id] })
  await refused([{ kind: 'reuse', proposal: a.id, n: 9 }], { supersedes: [a.id] })
  await refused([{ kind: 'reuse', proposal: a.id, n: 1, asset: 'mine' }], { supersedes: [a.id] })
})

it('waits for the owner when it combines or answers a request, even where agents may edit directly', async () => {
  const { s, board, propose, critique, list } = await open()
  const request = await critique()
  const a = await propose('Luna', [text('Day')], { request })
  const b = await propose('June', [text('Night')], { request })
  expect((await list()).map(p => p.request)).toEqual([request, request])
  const both = await propose('Lead', [text('Both')], { supersedes: [a.id, b.id] })
  expect(both.request).toBe(request)
  expect(await s.vault.load(board)).toMatchObject({ rev: s.boardRev })
})

it('refuses to combine work for different requests, or for only some of them without saying which', async () => {
  const { propose, critique, refused } = await open()
  const [first, second] = [await critique(), await critique()]
  const a = await propose('Luna', [text('Day')], { request: first })
  const b = await propose('June', [text('Night')], { request: second })
  const c = await propose('June', [text('Noon')])
  expect(await refused([text('x')], { supersedes: [a.id, b.id] })).toContain('different requests')
  expect(await refused([text('x')], { supersedes: [a.id, c.id] })).toContain(first)
  await refused([text('x')], { request: 'no-such-request' })
  expect((await propose('Lead', [text('x')], { supersedes: [a.id, c.id], request: first })).request).toBe(first)
})

it('lists the alternatives of a claimed request without touching its card, and closes it only by an answer', async () => {
  const { s, board, tool, propose, critique } = await open()
  const request = await critique()
  await tool('claim_request', { board, id: request }, 'Sol')
  const card = async () => {
    const res = await apiRequest(s, 'GET', `/api/boards/${encodeURIComponent(board)}/requests?id=${s.boardId}`)
    return (res.json!.cards as object[])[0]
  }
  const before = await card()
  const a = await propose('Luna', [text('Day')], { request })
  const b = await propose('June', [text('Night')], { request })
  expect(await card()).toEqual(before)
  const review = await tool('list_requests', { board, review: true })
  expect(review.text).toContain(a.id)
  expect(review.text).toContain(b.id)
  expect((await tool('list_requests', { board })).text).not.toContain(a.id)
  await tool('answer_request', { board, id: request, words: 'Two tries.' }, 'Sol')
  expect((await tool('list_requests', { board })).text).not.toContain(request)
})

it('reviews provenance with each row’s handle, and leaves the plain list as it was', async () => {
  const { board, tool, propose } = await open()
  const a = await propose('Luna', [text('Day')], { model: 'Opus 5' })
  const plain = await tool('list_proposals', { board })
  expect(plain.text).not.toContain('Opus 5')
  const review = await tool('list_proposals', { board, review: true })
  expect(review.text).toContain('Opus 5')
  expect(review.text).toContain(a.id)
  const both = await propose('Lead', [text('Both')], { supersedes: [a.id] })
  const all = await tool('list_proposals', { board, state: 'all', review: true })
  expect(all.text).toContain(both.id)
  expect(all.text).toContain('Luna')
})

it('asks once about a proposal, and other agents read the reply only with scope all', async () => {
  const { s, board, tool, propose, owner } = await open()
  const a = await propose('Luna', [text('Day')])
  const ask = { board, items: ['K4'], words: 'Warmer?', choices: ['Yes', 'No'], proposal: a.id, model: 'Opus 5' }
  const asked = await tool('ask_question', ask, 'Luna', 'run-1')
  expect(asked.isError, asked.text).toBe(false)
  expect((await tool('ask_question', ask, 'Luna', 'run-1')).isError).toBe(false)
  const res = await apiRequest(s, 'GET', `/api/boards/${encodeURIComponent(board)}/requests?id=${s.boardId}`)
  const cards = res.json!.cards as Array<{ id: string; version: number; question: object }>
  expect(cards).toHaveLength(1)
  expect(cards[0]!.question).toMatchObject({ proposal: a.id, run: 'run-1', model: 'Opus 5' })
  await owner({ action: 'choose', id: cards[0]!.id, version: cards[0]!.version, choice: 'Yes' })
  expect((await tool('list_replies', { board }, 'June')).text).not.toContain('Warmer?')
  const all = await tool('list_replies', { board, scope: 'all' }, 'June')
  for (const part of ['Luna', 'Warmer?', 'Yes', 'No', a.id]) expect(all.text).toContain(part)
  expect((await tool('ask_question', { ...ask, proposal: 'nope' }, 'Luna')).isError).toBe(true)
})

it('refuses a pass once another placement waits, unless that is what the draft replaces', async () => {
  const plain = stubPreviewRenderer()
  const { s, board, propose } = await open({
    previewGate: true,
    previewRenderer: { ...plain, renderProposal: async (request) => {
      const result = await plain.renderProposal(request)
      return result.ok ? { ...result, checks: { refusals: [], warnings: [] } } : result
    } },
  })
  const preview = (agent: string, body: object) => apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(board)}/preview-proposal`, body, { [AGENT_HEADER]: agent })
  const look = async (agent: string, body: object) => {
    await preview(agent, {})
    const seen = await preview(agent, body)
    expect(seen.status, JSON.stringify(seen.json)).toBe(200)
  }
  await look('Luna', { changes: [text('Day')] })
  await look('June', { changes: [text('Night')] })
  const a = await propose('Luna', [text('Day')])
  expect(a.checks).toMatchObject({ state: 'passed' })
  const late = await postDraft(s, board, { reason: 'x', changes: [text('Night')] }, { agent: 'June' })
  expect(late.status).toBe(409)
  expect(late.json).toMatchObject({ error: 'waiting-changed' })
  const changes = [{ kind: 'reuse', proposal: a.id, n: 1 }]
  await look('Lead', { changes, supersedes: [a.id] })
  // The ties are part of what was previewed.
  expect((await postDraft(s, board, { reason: 'x', changes: [text('Day')] }, { agent: 'Lead' })).json?.ok).toBe(false)
  await propose('Lead', changes, { supersedes: [a.id] })
})

it('gives no checks when nothing was checked', async () => {
  const { propose } = await open()
  expect(await propose('Luna', [text('Day')])).not.toHaveProperty('checks')
})

it('cleans up an upload only its replaced proposal used, and keeps the one the replacement took over', async () => {
  const { s, board, tool } = await open()
  const send = async (agent: string, width: number) => {
    s.advanceClock(1000)
    const file = path.join(s.dir, `${agent}.png`)
    fs.writeFileSync(file, makePng(width, 32))
    const sent = await tool('propose_changes', { board, reason: agent, changes: [{ kind: 'add-image', file }] }, agent)
    expect(sent.isError, sent.text).toBe(false)
    const p = readStoredProposals(s.dir, s.boardId).find(x => x.author.name === agent)!
    return { id: p.id, asset: (p.items[0] as { asset: string }).asset }
  }
  const a = await send('Luna', 40), b = await send('June', 50)
  const there = (asset: string) => findImageFile(asset, fs.readdirSync(path.join(s.dir, 'assets'))) !== null
  const both = await tool('propose_changes', { board, reason: 'Keep Luna’s', supersedes: [a.id, b.id], changes: [{ kind: 'reuse', proposal: a.id, n: 1 }] })
  expect(both.isError, both.text).toBe(false)
  expect([there(a.asset), there(b.asset)]).toEqual([true, false])
  const kept = readStoredProposals(s.dir, s.boardId).find(p => p.supersedes)!
  expect(kept.items[0]).toMatchObject({ kind: 'add-image', asset: a.asset })
  await postOutcomes(s, board, kept.id, [{ n: 1, state: 'rejected' }])
  expect(there(a.asset)).toBe(false)
})

it('describes and finds Stash pictures by scope, holds a claim per run, and lets others propose a claimed one', async () => {
  const { s, board, tool } = await open()
  fs.writeFileSync(path.join(s.dir, 'stash', 'Sleeve.png'), makePng(120, 60))
  const items = (await apiRequest(s, 'GET', '/api/stash')).json!.items as Array<{ id: string; image: { asset: string } }>
  const { id, image: { asset } } = items[0]!
  expect((await tool('list_undescribed', {})).text).toContain('Available to claim: 1')
  expect((await tool('list_undescribed', { scope: 'all' })).text).toContain('Available to claim: 2')
  expect((await tool('claim_images', { limit: 10 }, 'Sol', 'other')).text).not.toContain(asset)
  const claimed = await tool('claim_images', { limit: 10, scope: 'stash' }, 'Luna', 'one')
  expect(claimed.text).toContain(asset)
  expect(claimed.text).not.toContain(STUDIO_COVER_ASSET_ID)
  const describe = (run: string) => tool('describe_image', { asset, description: 'A plain sleeve' }, 'Luna', run)
  expect((await describe('two')).isError).toBe(true)

  const placed = await tool('propose_capture', { id, board, model: 'Opus 5' }, 'June', 'run-June')
  expect(placed.isError, placed.text).toBe(false)
  const first = readStoredProposals(s.dir, s.boardId)[0]!
  expect(first).toMatchObject({ inbox: id, model: 'Opus 5', run: 'run-June' })
  const listed = await tool('list_stash', {})
  expect(listed.text).toContain(first.id)
  expect(listed.text).not.toContain(s.dir)

  const described = await describe('one')
  expect(described.isError, described.text).toBe(false)
  expect((await tool('find_similar', { asset, scope: 'all' })).isError).toBe(false)

  // The capture stays known through a combined spread.
  const both = await tool('propose_changes', { board, reason: 'Spread', supersedes: [first.id], changes: [text('Lead line'), { kind: 'reuse', proposal: first.id, n: 1 }] })
  expect(both.isError, both.text).toBe(false)
  const spread = readStoredProposals(s.dir, s.boardId).find(p => p.supersedes)!
  expect(spread.captures).toEqual([{ n: 2, id }])
  expect(spread).not.toHaveProperty('inbox')
})

it.each([[1, false], [9, true]])('places a capture again when %i proposals arrive while it is drawn', async (arrivals, gaveUp) => {
  const plain = stubPreviewRenderer()
  let left = arrivals, renders = 0
  let arrive = async () => {}
  const { s, board, tool, propose } = await open({ previewRenderer: { ...plain, renderProposal: async (request) => {
    renders++
    if (left-- > 0) await arrive()
    return plain.renderProposal(request)
  } } })
  arrive = async () => { await propose('Luna', [text('Day')]) }
  fs.writeFileSync(path.join(s.dir, 'stash', 'Sleeve.png'), makePng(120, 60))
  const items = (await apiRequest(s, 'GET', '/api/stash')).json!.items as Array<{ id: string }>
  const placed = await tool('propose_capture', { id: items[0]!.id, board }, 'June')
  expect(placed.isError, placed.text).toBe(gaveUp)
  expect(renders).toBe(gaveUp ? 3 : 2)
  expect(readStoredProposals(s.dir, s.boardId).some(p => p.inbox)).toBe(!gaveUp)
})
