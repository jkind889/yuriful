// @vitest-environment node
/**
 * Multi-agent concurrency, race, crash-recovery, asset-receipt, pixel-region critique,
 * Stash handoff, remote-path safety, and 30-proposal stress tests.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { captureCardId } from '../src/model/inboxPlacement.ts'
import { acceptRows, resolvePendingBatch, type Proposal } from '../src/model/proposals/index.ts'
import { makeIdGen, makeSizer } from '../src/model/proposals/proposals.testkit.ts'
import { findImageFile } from '../src/model/vaultNames.ts'
import { AGENT_HEADER, PHONE_HEADER, TOKEN_COOKIE } from '../src/persistence/vaultApi.ts'
import { readCompanion, updateCompanion } from './imageCompanion.ts'
import { imageAction } from './imageLibrary.ts'
import { leasesOf } from './imageLeases.ts'
import { ProposalStore, readCollection, replaceRefusal, supersededRefusal } from './proposals.ts'
import {
  apiRequest, getProposals, makePng, postDraft, postOutcomes, proposalsDirOf,
  readProposalFiles, readStoredProposals, sendHttp, startProposalServer, stubPreviewRenderer,
  type ProposalServer, type StartServerOptions,
} from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'
import { sha } from './testing.ts'
import { Vault } from './vault.ts'

const running: ProposalServer[] = []
afterEach(async () => { for (const s of running.splice(0)) await s.close() })

const text = (words: string, more: object = {}) => ({ kind: 'add-text', words, ...more })
const makeMp4 = (tag: string) => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.from(`clip-${tag}-`.padEnd(64, '0'))])

function previewRendererWithChecks() {
  const plain = stubPreviewRenderer()
  return {
    ...plain,
    renderProposal: async (request: Parameters<typeof plain.renderProposal>[0]) => {
      const result = await plain.renderProposal(request)
      return result.ok ? { ...result, checks: { refusals: [], warnings: [] } } : result
    },
  }
}

async function open(opts: StartServerOptions = {}) {
  const s = await startProposalServer(opts)
  running.push(s)
  const board = s.boardFile
  const tool = (name: string, args: object, agent = 'Lead', run?: string, extra: { remote?: boolean } = {}) =>
    callTool(s.dir, name, args, { agent, ...(run && { run }), ...extra })
  const propose = async (agent: string, changes: unknown[], more: object = {}) => {
    s.advanceClock(1000)
    const res = await postDraft(s, board, { reason: `From ${agent}`, run: `run-${agent}`, changes, ...more } as never, { agent })
    expect(res.status, JSON.stringify(res.json)).toBe(201)
    return res.json!.proposal as Proposal
  }
  const list = async (state?: 'all') => {
    const res = await getProposals(s, board, state)
    expect(res.status).toBe(200)
    return res.json!.proposals as Array<Proposal & { supersededBy?: string; contributors?: unknown[] }>
  }
  const ownerRequest = (data: object, file = board, id = s.boardId) =>
    sendHttp(s.port, 'POST', `/api/boards/${encodeURIComponent(file)}/requests?id=${encodeURIComponent(id)}`,
      { Cookie: `${TOKEN_COOKIE}=${s.vault.token}`, 'Content-Type': 'application/json' }, JSON.stringify(data))
  const assetExists = (assetId: string) => findImageFile(assetId, fs.readdirSync(path.join(s.dir, 'assets'))) !== null
  const preview = async (agent: string, body: object, file = board) => {
    const look = await apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(file)}/preview-proposal`, {}, { [AGENT_HEADER]: agent })
    expect(look.status, JSON.stringify(look.json)).toBe(200)
    const seen = await apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(file)}/preview-proposal`, body, { [AGENT_HEADER]: agent })
    expect(seen.status, JSON.stringify(seen.json)).toBe(200)
    return seen
  }
  return { s, board, tool, propose, list, ownerRequest, assetExists, preview }
}

/** Builds a valid SaveRequest accepting `proposal`'s rows against the board currently on disk. */
async function buildAcceptSave(s: ProposalServer, proposal: Proposal, rows?: number[], genPrefix = 'acc') {
  const loaded = await s.vault.load(s.boardFile)
  expect(loaded.state).toBe('ok')
  if (loaded.state !== 'ok') throw new Error('expected ok board')
  const parsed = readBoardFile(loaded.text)
  if (!parsed.ok) throw new Error('expected parseable board')
  const ns = rows ?? proposal.items.map(i => i.n)
  const accepted = acceptRows(parsed.board, proposal, ns, makeSizer(60), makeIdGen(genPrefix))
  expect(accepted.applied).toEqual(ns)
  const nextText = writeBoardFile(accepted.board, { ...parsed.meta, savedBy: 'naky' })
  if (!nextText) throw new Error('expected writable board')
  const madeByN = new Map(accepted.made.map(m => [m.n, m.id]))
  const outcomes = ns.map(n => ({ n, state: 'accepted' as const, ...(madeByN.has(n) && { made: madeByN.get(n)! }) }))
  return { base: loaded.rev, rev: sha(nextText), text: nextText, id: s.boardId, outcomes, accepted }
}

describe('1. Parallel multi-agent frame appending, preview reservation & direct-edit guard', () => {
  it('handles 3 simultaneous agents appending to the same frame, reversed acceptance, atomic history, and clean reload', async () => {
    const { s, board, tool, list } = await open()
    const pngPath = path.join(s.dir, 'agent-upload.png')
    fs.writeFileSync(pngPath, makePng(80, 60))
    fs.writeFileSync(path.join(s.dir, 'stash', 'StashShot.png'), makePng(90, 70))
    const stashItems = (await apiRequest(s, 'GET', '/api/stash')).json!.items as Array<{ id: string }>
    const stashId = stashItems[0]!.id

    // 3 simultaneous agents target the same named frame ("Sleeves") via propose_changes & propose_capture.
    const [r1, r2, r3] = await Promise.all([
      tool('propose_changes', { board, reason: 'Luna text', changes: [text('Luna frame note', { place: { in: 'Sleeves' } })] }, 'Luna', 'run-luna'),
      tool('propose_changes', { board, reason: 'June picture', changes: [{ kind: 'add-image', file: pngPath, caption: 'June cap', place: { in: 'Sleeves' } }] }, 'June', 'run-june'),
      tool('propose_capture', { id: stashId, board, frame: 'Sleeves', reason: 'Nova stash' }, 'Nova', 'run-nova'),
    ])
    expect(r1.isError, r1.text).toBe(false)
    expect(r2.isError, r2.text).toBe(false)
    expect(r3.isError, r3.text).toBe(false)

    const waiting = await list()
    expect(waiting).toHaveLength(3)
    expect(new Set(waiting.map(p => p.author.name))).toEqual(new Set(['Luna', 'June', 'Nova']))

    // Batch placement places every waiting card & caption without collisions.
    const batch = resolvePendingBatch(s.boardDoc, waiting, makeSizer(60))
    expect(batch.proposals).toHaveLength(3)
    expect(batch.waiting.length).toBeGreaterThanOrEqual(4) // text + image + caption + stash image
    for (let i = 0; i < batch.waiting.length; i++) {
      for (let j = i + 1; j < batch.waiting.length; j++) {
        const a = batch.waiting[i]!, b = batch.waiting[j]!
        const hit = a.left < b.right - 0.01 && b.left < a.right - 0.01 && a.top < b.bottom - 0.01 && b.top < a.bottom - 0.01
        expect(hit, `waiting box ${i} collided with ${j}`).toBe(false)
      }
    }

    // Accept in REVERSED order (3rd, 2nd, 1st), saving the board and recording outcomes each time.
    const revOrder = [...waiting].reverse()
    for (let idx = 0; idx < revOrder.length; idx++) {
      const p = revOrder[idx]!
      const save = await buildAcceptSave(s, p, undefined, `rev-${idx}`)
      const saved = await s.vault.save(board, { base: save.base, rev: save.rev, text: save.text, id: s.boardId })
      expect(saved.ok).toBe(true)
      const decided = await postOutcomes(s, board, p.id, save.outcomes)
      expect(decided.status).toBe(200)
    }

    expect(await list()).toEqual([])
    // Atomic board history: initial seed + 3 separate accepted saves, each valid.
    const hist = await s.vault.history(board)
    expect(hist).toHaveLength(4)

    // Clean reload in a fresh Vault instance on the same folder (after closing current server).
    const dir = s.dir
    await s.vault.idle()
    s.hub.close()
    s.vault.close()
    const reloaded = await Vault.open(dir, { device: 'naky', busyWaitMs: 200 })
    try {
      const after = await reloaded.load(board)
      expect(after.state).toBe('ok')
      if (after.state === 'ok') {
        const doc = readBoardFile(after.text)
        expect(doc.ok).toBe(true)
        if (doc.ok) {
          expect(doc.board.objects.some(o => o.type === 'text' && o.text === 'Luna frame note' && o.frameId === 'f-sleeves')).toBe(true)
          expect(doc.board.objects.some(o => o.type === 'text' && o.text === 'June cap' && o.frameId === 'f-sleeves')).toBe(true)
          expect(doc.board.objects.some(o => o.id === captureCardId(stashId) && o.frameId === 'f-sleeves')).toBe(true)
        }
      }
      expect(await reloaded.proposals(board, 'pending')).toMatchObject({ ok: true, proposals: [] })
    } finally {
      reloaded.close()
    }
  })

  it('invalidates preview reservation when a placement sibling lands between preview and submit, but ignores non-placement siblings', async () => {
    const { s, board, preview, propose } = await open({ previewGate: true, previewRenderer: previewRendererWithChecks() })
    // 3 agents preview concurrently against the same board state.
    const c1 = [text('First', { place: { in: 'Sleeves' } })]
    const c2 = [text('Second', { place: { in: 'Sleeves' } })]
    const c3 = [{ kind: 'words', item: 'T6', words: 'Updated title' }]
    await Promise.all([
      preview('Luna', { changes: c1 }),
      preview('June', { changes: c2 }),
      preview('Nova', { changes: c3 }),
    ])
    // Non-placement change ('words') lands first: does NOT change reservationOf(others) for Luna/June!
    await propose('Nova', c3)
    // Luna's placement pass still succeeds because Nova took no placement space.
    await propose('Luna', c1)
    // June's placement pass is now refused with 409 waiting-changed because Luna took placement space.
    const stale = await postDraft(s, board, { reason: 'June stale', changes: c2 }, { agent: 'June' })
    expect(stale.status).toBe(409)
    expect(stale.json).toMatchObject({ ok: false, error: 'waiting-changed' })
    // Re-previewing after Luna landed gives a fresh reservation and lets June submit cleanly.
    await preview('June', { changes: c2 })
    await propose('June', c2)
    expect((await getProposals(s, board)).json!.proposals).toHaveLength(3)
  })

  it('auto-retries concurrent propose_capture calls when sibling captures arrive during preview rendering', async () => {
    const plain = stubPreviewRenderer()
    let renders = 0
    const { s, board, tool, list } = await open({
      previewRenderer: {
        ...plain,
        renderProposal: async (request) => {
          renders++
          // Yield briefly so the 3 concurrent propose_capture calls overlap their render windows.
          await new Promise(resolve => setTimeout(resolve, 15))
          return plain.renderProposal(request)
        },
      },
    })
    fs.writeFileSync(path.join(s.dir, 'stash', 'Cap1.png'), makePng(80, 50))
    fs.writeFileSync(path.join(s.dir, 'stash', 'Cap2.png'), makePng(82, 50))
    fs.writeFileSync(path.join(s.dir, 'stash', 'Cap3.png'), makePng(84, 50))
    const items = (await apiRequest(s, 'GET', '/api/stash')).json!.items as Array<{ id: string }>
    expect(items).toHaveLength(3)

    const results = await Promise.all(
      items.map((item, idx) => tool('propose_capture', { id: item.id, board, frame: 'Sleeves', reason: `Concurrent cap ${idx}` }, `Agent${idx}`, `run-${idx}`)),
    )
    expect(results).toHaveLength(3)
    for (const r of results) expect(r.isError, r.text).toBe(false)
    expect(renders).toBeGreaterThanOrEqual(3)
    expect(await list()).toHaveLength(3)
  })

  it('forces pending human review for supersedes and request proposals even on an agent-created board with directEdits enabled', async () => {
    const { s, tool, ownerRequest } = await open()
    const created = await tool('create_board', { title: 'Agent Direct', request: 'Build moodboard', outline: '## Focus\nBase note' }, 'Builder')
    expect(created.isError, created.text).toBe(false)
    const boards = (await apiRequest(s, 'GET', '/api/boards')).json!.boards as Array<{ file: string; id: string; title: string }>
    const agentBoard = boards.find(b => b.title === 'Agent Direct')!
    expect(agentBoard).toBeDefined()

    // Enable Allow direct edits on the agent-created board.
    const enabled = await apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(agentBoard.file)}/direct-edits`, { id: agentBoard.id, enabled: true })
    expect(enabled.status).toBe(200)
    expect(enabled.json).toMatchObject({ ok: true, directEdits: true })

    // 1. Plain proposal DOES apply directly (mutates board & marks item accepted).
    const beforePlain = await s.vault.load(agentBoard.file)
    expect(beforePlain.state).toBe('ok')
    const plainRes = await postDraft(s, agentBoard.file, { reason: 'Direct add', changes: [text('Applied straight away', { place: { in: 'Focus' } })] }, { agent: 'Luna' })
    expect(plainRes.status, JSON.stringify(plainRes.json)).toBe(201)
    const plainProposal = plainRes.json!.proposal as Proposal
    expect(plainProposal.items[0]?.outcome?.state).toBe('accepted')
    const afterPlain = await s.vault.load(agentBoard.file)
    expect(afterPlain.state === 'ok' && beforePlain.state === 'ok' && afterPlain.rev !== beforePlain.rev).toBe(true)

    // 2. Critique-linked proposal (`request`) stays PENDING without changing the board.
    const doc = afterPlain.state === 'ok' ? readBoardFile(afterPlain.text) : null
    const frameId = doc?.ok ? doc.board.frames[0]!.id : ''
    const reqRes = await ownerRequest({ action: 'create', target: { ids: [frameId] }, x: 0, y: 0, words: 'Explore two moods' }, agentBoard.file, agentBoard.id)
    expect(reqRes.status).toBe(200)
    const requestId = (reqRes.json!.card as { id: string }).id

    const alt1 = await postDraft(s, agentBoard.file, { reason: 'Mood A', request: requestId, changes: [text('Warm mood', { place: { in: 'Focus' } })] } as never, { agent: 'Luna' })
    const alt2 = await postDraft(s, agentBoard.file, { reason: 'Mood B', request: requestId, changes: [text('Cool mood', { place: { in: 'Focus' } })] } as never, { agent: 'June' })
    expect(alt1.status).toBe(201)
    expect(alt2.status).toBe(201)
    const p1 = alt1.json!.proposal as Proposal
    const p2 = alt2.json!.proposal as Proposal
    expect(p1.items[0]?.outcome).toBeUndefined()
    expect(p2.items[0]?.outcome).toBeUndefined()

    // 3. Consolidated proposal (`supersedes`) ALSO stays PENDING without changing the board.
    const mergedRes = await postDraft(s, agentBoard.file, {
      reason: 'Combined moods', supersedes: [p1.id, p2.id],
      changes: [{ kind: 'reuse', proposal: p1.id, n: 1 }, { kind: 'reuse', proposal: p2.id, n: 1 }],
    } as never, { agent: 'Lead' })
    expect(mergedRes.status, JSON.stringify(mergedRes.json)).toBe(201)
    const merged = mergedRes.json!.proposal as Proposal
    expect(merged.items.every(i => i.outcome === undefined)).toBe(true)
    expect(merged.request).toBe(requestId)
    const afterAll = await s.vault.load(agentBoard.file)
    expect(afterAll.state === 'ok' && afterPlain.state === 'ok' && afterAll.rev).toBe(afterPlain.state === 'ok' ? afterPlain.rev : '')
    const pending = (await getProposals(s, agentBoard.file)).json!.proposals as Proposal[]
    expect(pending.map(p => p.id)).toEqual([merged.id])

    // 4. Direct edit also validates preview reservation: a request-linked sibling landing between preview and submit invalidates the pass.
    const gated = await open({ previewGate: true, previewRenderer: previewRendererWithChecks() })
    expect((await gated.tool('preview_board', { outline: '## Focus\n\nInitial' }, 'Luna')).isError).toBe(false)
    const gCreate = await gated.tool('create_board', { title: 'Gated Direct', request: 'Make board', outline: '## Focus\n\nInitial' }, 'Luna')
    expect(gCreate.isError, gCreate.text).toBe(false)
    const gList = (await apiRequest(gated.s, 'GET', '/api/boards')).json!.boards as Array<{ id: string; file: string; title: string }>
    const gBoard = gList.find(b => b.title === 'Gated Direct')!
    expect((await apiRequest(gated.s, 'POST', `/api/boards/${encodeURIComponent(gBoard.file)}/direct-edits`, { id: gBoard.id, enabled: true })).status).toBe(200)
    const gLoaded = await gated.s.vault.load(gBoard.file)
    const gDoc = gLoaded.state === 'ok' ? readBoardFile(gLoaded.text) : null
    const gFrameId = gDoc?.ok ? gDoc.board.frames[0]!.id : ''
    const gReq = await gated.ownerRequest({ action: 'create', target: { ids: [gFrameId] }, x: 0, y: 0, words: 'Side branch' }, gBoard.file, gBoard.id)
    const gReqId = (gReq.json!.card as { id: string }).id

    expect((await gated.tool('preview_proposal', { board: gBoard.file }, 'Nova')).isError).toBe(false)
    expect((await gated.tool('preview_proposal', { board: gBoard.file, changes: [text('Direct placement', { place: { in: 'Focus' } })] }, 'Nova')).isError).toBe(false)
    // Sibling lands a request-linked pending placement (board rev stays unchanged).
    expect((await gated.tool('preview_proposal', { board: gBoard.file }, 'June')).isError).toBe(false)
    expect((await gated.tool('preview_proposal', { board: gBoard.file, request: gReqId, changes: [text('Pending alt', { place: { in: 'Focus' } })] }, 'June')).isError).toBe(false)
    expect((await gated.tool('propose_changes', { board: gBoard.file, request: gReqId, reason: 'Alt', changes: [text('Pending alt', { place: { in: 'Focus' } })] }, 'June')).isError).toBe(false)
    // Nova's direct edit must be refused with waiting-changed rather than saving on stale placement.
    const staleDirect = await gated.tool('propose_changes', { board: gBoard.file, reason: 'Direct placement', changes: [text('Direct placement', { place: { in: 'Focus' } })] }, 'Nova')
    expect(staleDirect.isError).toBe(true)
    expect(staleDirect.text).toMatch(/arrived or was decided after your preview|preview them again/i)
  })
})

describe('2. Consolidation races, concurrent decisions & crash recovery', () => {
  it('elects an exact single winner when two Central Reviewers race to supersede overlapping sets via Promise.all', async () => {
    const { s, board, propose, list } = await open()
    for (let round = 0; round < 3; round++) {
      const a = await propose('Luna', [text(`A-${round}`)])
      const b = await propose('June', [text(`B-${round}`)])
      const c = await propose('Nova', [text(`C-${round}`)])

      const [r1, r2] = await Promise.all([
        postDraft(s, board, { reason: 'Lead 1', supersedes: [a.id, b.id], changes: [{ kind: 'reuse', proposal: a.id, n: 1 }, { kind: 'reuse', proposal: b.id, n: 1 }] } as never, { agent: 'Lead1' }),
        postDraft(s, board, { reason: 'Lead 2', supersedes: [b.id, c.id], changes: [{ kind: 'reuse', proposal: b.id, n: 1 }, { kind: 'reuse', proposal: c.id, n: 1 }] } as never, { agent: 'Lead2' }),
      ])
      const statuses = [r1.status, r2.status].sort((x, y) => x - y)
      expect(statuses).toEqual([201, 409])
      const loser = r1.status === 409 ? r1 : r2
      const winner = r1.status === 201 ? r1 : r2
      expect(loser.json).toMatchObject({ ok: false, error: 'superseded' })
      // Every proposal JSON file on disk parses cleanly with zero corruption.
      const files = readProposalFiles(s.dir, s.boardId)
      expect(files.every(f => f.parsed !== null)).toBe(true)
      // Reject the active proposals from this round to isolate the next round cleanly.
      const winnerId = (winner.json!.proposal as Proposal).id
      const survivorId = winner === r1 ? c.id : a.id
      const waiting = (await list()).map(p => p.id)
      expect(waiting).toContain(winnerId)
      expect(waiting).toContain(survivorId)
      expect(waiting).not.toContain(b.id)
      await postOutcomes(s, board, winnerId, [{ n: 1, state: 'rejected' }, { n: 2, state: 'rejected' }])
      await postOutcomes(s, board, survivorId, [{ n: 1, state: 'rejected' }])
      expect(await list()).toEqual([])
    }
  })

  it('races supersession against desktop Accept, desktop Reject, phone Accept, and concurrent device decisions atomically', async () => {
    const { s, board, propose, list } = await open()

    // A. Supersede vs desktop Accept
    const pAccept = await propose('Luna', [text('Race accept')])
    const [supA, decA] = await Promise.all([
      postDraft(s, board, { reason: 'Replace A', supersedes: [pAccept.id], changes: [text('Replaced A')] } as never, { agent: 'Lead' }),
      postOutcomes(s, board, pAccept.id, [{ n: 1, state: 'accepted', made: 'tx-made-a' }]),
    ])
    expect([supA.status === 201, decA.status === 200].filter(Boolean)).toHaveLength(1)
    if (supA.status === 201) expect(decA.json).toMatchObject({ ok: false, error: 'superseded' })
    else expect(supA.status).toBe(400)

    // B. Supersede vs desktop Reject
    const pReject = await propose('Luna', [text('Race reject')])
    const [supR, decR] = await Promise.all([
      postDraft(s, board, { reason: 'Replace R', supersedes: [pReject.id], changes: [text('Replaced R')] } as never, { agent: 'Lead' }),
      postOutcomes(s, board, pReject.id, [{ n: 1, state: 'rejected' }]),
    ])
    expect([supR.status === 201, decR.status === 200].filter(Boolean)).toHaveLength(1)
    if (supR.status === 201) expect(decR.json).toMatchObject({ ok: false, error: 'superseded' })
    else expect(supR.status).toBe(400)

    // C. Supersede vs phone Accept (`SaveRequest.accept`)
    const pPhone = await propose('Luna', [text('Race phone')])
    const phoneSave = await buildAcceptSave(s, pPhone, [1], 'phone')
    const [supP, phoneRes] = await Promise.all([
      postDraft(s, board, { reason: 'Replace P', supersedes: [pPhone.id], changes: [text('Replaced P')] } as never, { agent: 'Lead' }),
      apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(board)}/save`, {
        base: phoneSave.base, rev: phoneSave.rev, text: phoneSave.text, id: s.boardId,
        accept: { proposal: pPhone.id, outcomes: phoneSave.outcomes },
      }, { [PHONE_HEADER]: '1' }),
    ])
    expect([supP.status === 201, phoneRes.status === 200].filter(Boolean)).toHaveLength(1)
    const loadedAfterPhone = await s.vault.load(board)
    expect(loadedAfterPhone.state).toBe('ok')
    if (supP.status === 201) {
      expect(phoneRes.status).toBe(409)
      expect(phoneRes.json).toMatchObject({ ok: false, error: 'superseded' })
      // Board was NOT modified because supersession won before write ran.
      expect(loadedAfterPhone.state === 'ok' && loadedAfterPhone.rev).toBe(phoneSave.base)
    } else {
      expect(supP.status).toBe(400)
      expect(loadedAfterPhone.state === 'ok' && loadedAfterPhone.rev).toBe(phoneSave.rev)
    }

    // D. Two devices deciding concurrently (phone Accept vs desktop Reject)
    const pTwo = await propose('Luna', [text('Two devices')])
    const devSave = await buildAcceptSave(s, pTwo, [1], 'dev')
    const [devPhone, devDesktop] = await Promise.all([
      apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(board)}/save`, {
        base: devSave.base, rev: devSave.rev, text: devSave.text, id: s.boardId,
        accept: { proposal: pTwo.id, outcomes: devSave.outcomes },
      }, { [PHONE_HEADER]: '1' }),
      postOutcomes(s, board, pTwo.id, [{ n: 1, state: 'rejected' }]),
    ])
    expect([devPhone.status === 200, devDesktop.status === 200].filter(Boolean)).toHaveLength(1)

    // E. Rejecting a replacement NEVER revives predecessors, even after reopening the vault.
    const pOld = await propose('Luna', [text('Never revive')])
    const pNew = await propose('Lead', [text('Replacement')], { supersedes: [pOld.id] })
    const rej = await postOutcomes(s, board, pNew.id, [{ n: 1, state: 'rejected' }])
    expect(rej.status).toBe(200)
    expect((await list()).some(p => p.id === pOld.id || p.id === pNew.id)).toBe(false)
    expect((await postOutcomes(s, board, pOld.id, [{ n: 1, state: 'accepted' }])).json).toMatchObject({ error: 'superseded' })
  })

  it('recovers cleanly from preview PNG crash, unsettled/landed accepting notes, unreadable/held files, malformed predecessors, and chains', async () => {
    const { s, board, propose, list } = await open()
    const propDir = proposalsDirOf(s.dir, s.boardId)

    // 1. Orphan preview PNGs left by a crash before JSON publish do not corrupt state or hide predecessors.
    const a = await propose('Luna', [text('Predecessor A')])
    fs.writeFileSync(path.join(propDir, 'crashed-replacement.overview.png'), makePng(4, 4))
    fs.writeFileSync(path.join(propDir, 'crashed-replacement.close.png'), makePng(4, 4))
    expect((await list()).map(p => p.id)).toEqual([a.id])

    // 2. If publishing fails before `.json` is placed (e.g. `.close.png` collision), `.overview.png` written so far is cleaned up.
    const localDir = path.join(s.dir, '.yuriful', 'local', 'naky')
    const directStore = new ProposalStore({
      folder: s.dir, local: localDir, device: 'naky', waitMs: 50, now: () => Date.now(),
      mark: () => ({}), landed: () => false,
    })
    const collidingId = 'collide-preview-test'
    fs.writeFileSync(path.join(propDir, `${collidingId}.close.png`), makePng(1, 1))
    await expect(directStore.create(
      { ...a, id: collidingId, preview: { overview: true, close: true } },
      { overviewPng: makePng(2, 2), closePng: makePng(2, 2) },
    )).rejects.toThrow(/already stored/)
    expect(fs.existsSync(path.join(propDir, `${collidingId}.overview.png`))).toBe(false)
    expect(fs.existsSync(path.join(propDir, `${collidingId}.json`))).toBe(false)
    fs.rmSync(path.join(propDir, `${collidingId}.close.png`))

    // 2b. Duplicate predecessor IDs and partial decisions are cleanly refused.
    const twoRows = await propose('June', [text('Row 1'), text('Row 2')])
    expect((await postDraft(s, board, { reason: 'Dup', supersedes: [twoRows.id, twoRows.id], changes: [text('x')] } as never, { agent: 'Lead' })).status).toBe(400)
    expect((await postOutcomes(s, board, twoRows.id, [{ n: 1, state: 'accepted', made: 'tx-part' }])).status).toBe(200)
    expect((await postDraft(s, board, { reason: 'Partial', supersedes: [twoRows.id], changes: [text('x')] } as never, { agent: 'Lead' })).status).toBe(400)
    expect((await postOutcomes(s, board, twoRows.id, [{ n: 2, state: 'rejected' }])).status).toBe(200)

    // 3. Unsettled local accepting/ note where landed() returns true settles the proposal and refuses supersession;
    //    where landed() returns null (file held), open set blocks supersession with busy!
    const acceptingDir = path.join(localDir, 'accepting')
    fs.mkdirSync(acceptingDir, { recursive: true })
    const openNotePath = path.join(acceptingDir, `${a.id}.json`)
    fs.writeFileSync(openNotePath, JSON.stringify({
      board: s.boardId, proposal: a.id, rev: 'f'.repeat(64), after: {}, at: 123, outcomes: [{ n: 1, state: 'accepted' }],
    }))
    const heldStore = new ProposalStore({
      folder: s.dir, local: localDir, device: 'naky', waitMs: 50, now: () => Date.now(),
      mark: () => ({}), landed: () => null,
    })
    const heldPublish = await heldStore.publish(s.boardId, (all, open) => {
      const ref = replaceRefusal(all, [a.id], open)
      return ref ? { refused: ref } : { proposal: { ...a, id: 'never' } }
    })
    expect(heldPublish).toMatchObject({ ok: false, error: 'busy' })
    fs.rmSync(openNotePath)

    // Unsettled local note whose board rev ALREADY landed on disk -> settleNow records accepted outcome and blocks supersession.
    const aLanded = await propose('Luna', [text('Landed crash')])
    fs.writeFileSync(path.join(acceptingDir, `${aLanded.id}.json`), JSON.stringify({
      board: s.boardId, proposal: aLanded.id, rev: s.boardRev, after: {}, at: 789, outcomes: [{ n: 1, state: 'accepted', made: 'tx-crash' }],
    }))
    const blockedBySettled = await postDraft(s, board, { reason: 'Supersede after landed crash', supersedes: [aLanded.id], changes: [text('x')] } as never, { agent: 'Lead' })
    expect(blockedBySettled.status).toBe(400)
    expect(blockedBySettled.json?.detail).toContain('already has accepted')
    expect(fs.existsSync(path.join(acceptingDir, `${aLanded.id}.json`))).toBe(false)

    // 4. Landed note from another device marks predecessor accepted and blocks supersession.
    const otherAccepting = path.join(s.dir, '.yuriful', 'local', 'other-mac', 'accepting')
    fs.mkdirSync(otherAccepting, { recursive: true })
    const landedNote = path.join(otherAccepting, `${a.id}.landed.json`)
    fs.writeFileSync(landedNote, JSON.stringify({
      board: s.boardId, proposal: a.id, rev: s.boardRev, after: {}, at: 456, outcomes: [{ n: 1, state: 'accepted', made: 'tx-x' }],
    }))
    const blockedByLanded = await postDraft(s, board, { reason: 'Try supersede landed', supersedes: [a.id], changes: [text('x')] } as never, { agent: 'Lead' })
    expect(blockedByLanded.status).toBe(400)
    expect(blockedByLanded.json?.detail).toContain('already has accepted')

    // 4b. Malformed `.landed.json` receipts (invalid JSON, shallow-bad outcomes `[{}]`, or out-of-range outcomes) fail closed with busy AND are NEVER deleted by settle.
    const localLanded = path.join(acceptingDir, `${a.id}.landed.json`)
    fs.rmSync(landedNote)
    for (const payload of [
      '{broken landed json',
      JSON.stringify({ board: s.boardId, proposal: a.id, rev: s.boardRev, after: {}, at: 456, outcomes: [{}] }),
      JSON.stringify({ board: s.boardId, proposal: a.id, rev: s.boardRev, after: {}, at: 456, outcomes: [{ n: 99, state: 'accepted' }] }),
    ]) {
      fs.writeFileSync(localLanded, payload)
      const blockedByBadLanded = await postDraft(s, board, { reason: 'Try supersede malformed landed', supersedes: [a.id], changes: [text('x')] } as never, { agent: 'Lead' })
      expect(blockedByBadLanded.status).toBe(503)
      expect(blockedByBadLanded.json).toMatchObject({ ok: false, error: 'busy' })
      expect(fs.existsSync(localLanded)).toBe(true)
    }
    fs.rmSync(localLanded)

    // 4c. Unreadable `.landed.json` receipt (e.g. a directory / held read failure at that path) fails closed with busy.
    fs.mkdirSync(landedNote)
    const blockedByUnreadLanded = await postDraft(s, board, { reason: 'Try supersede unreadable landed', supersedes: [a.id], changes: [text('x')] } as never, { agent: 'Lead' })
    expect(blockedByUnreadLanded.status).toBe(503)
    expect(blockedByUnreadLanded.json).toMatchObject({ ok: false, error: 'busy' })
    fs.rmdirSync(landedNote)

    // 5. Held file (`text: null`) in Collection fails closed with busy in supersededRefusal & replaceRefusal.
    const colWithHeld = { ...readCollection(s.dir, s.boardId), unread: [{ id: 'locked-by-av', text: null }] }
    expect(supersededRefusal(colWithHeld, a.id)).toMatchObject({ ok: false, error: 'busy' })
    expect(replaceRefusal(colWithHeld, [a.id])).toMatchObject({ ok: false, error: 'busy' })

    // 6. Malformed predecessor file fails closed with unreadable.
    const badPredPath = path.join(propDir, 'bad-predecessor.json')
    fs.writeFileSync(badPredPath, '{not valid json')
    const badPredRes = await postDraft(s, board, { reason: 'Bad pred', supersedes: ['bad-predecessor'], changes: [text('x')] } as never, { agent: 'Lead' })
    expect(badPredRes.status).toBe(409)
    expect(badPredRes.json).toMatchObject({ ok: false, error: 'unreadable' })
    fs.rmSync(badPredPath)

    // 7. Supersession chain: a -> b -> c (and unreadable replacement blocks phone Accept too).
    const b = await propose('Lead1', [text('Chain B')], { supersedes: [a.id] })
    const c = await propose('Lead2', [text('Chain C')], { supersedes: [b.id] })
    expect((await list()).map(p => p.id)).toEqual([c.id])
    expect((await postOutcomes(s, board, a.id, [{ n: 1, state: 'accepted' }])).json).toMatchObject({ error: 'superseded' })
    expect((await postOutcomes(s, board, b.id, [{ n: 1, state: 'accepted' }])).json).toMatchObject({ error: 'superseded' })

    // Corrupt c.json while it still mentions b.id -> phone Accept on b fails closed!
    const cPath = path.join(propDir, `${c.id}.json`)
    const cRaw = fs.readFileSync(cPath, 'utf8')
    fs.writeFileSync(cPath, cRaw.slice(0, -10))
    const phoneOnB = await buildAcceptSave(s, b, [1], 'corrupt')
    const phoneRefused = await apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(board)}/save`, {
      base: phoneOnB.base, rev: phoneOnB.rev, text: phoneOnB.text, id: s.boardId,
      accept: { proposal: b.id, outcomes: phoneOnB.outcomes },
    }, { [PHONE_HEADER]: '1' })
    expect(phoneRefused.status).toBe(400)
    expect(phoneRefused.json?.ok).toBe(false)
    // Restore c.json, reject c, and verify neither a nor b revives.
    fs.writeFileSync(cPath, cRaw)
    expect((await postOutcomes(s, board, c.id, [{ n: 1, state: 'rejected' }])).status).toBe(200)
    expect(await list()).toEqual([])
  })
})

describe('3. Asset receipt & cleanup invariants under consolidation', () => {
  it('keeps reused video + poster + keyframes while removing unused video + stills from superseded predecessors', async () => {
    const { s, board, tool, assetExists } = await open({ previewGate: true, previewRenderer: previewRendererWithChecks() })
    const vidA = path.join(s.dir, 'keep.mp4')
    const vidB = path.join(s.dir, 'drop.mp4')
    fs.writeFileSync(vidA, makeMp4('keep'))
    fs.writeFileSync(vidB, makeMp4('drop'))

    const sendVideo = async (agent: string, file: string) => {
      s.advanceClock(1000)
      expect((await tool('preview_proposal', { board }, agent)).isError).toBe(false)
      const prev = await tool('preview_proposal', { board, changes: [{ kind: 'add-video', file }] }, agent)
      expect(prev.isError, prev.text).toBe(false)
      const sent = await tool('propose_changes', { board, reason: agent, changes: [{ kind: 'add-video', file }] }, agent)
      expect(sent.isError, sent.text).toBe(false)
      const p = readStoredProposals(s.dir, s.boardId).find(x => x.author.name === agent)!
      const row = p.items[0] as Extract<Proposal['items'][number], { kind: 'add-video' }>
      return { id: p.id, assets: [row.asset, row.posterAsset, ...(row.keyframeAssets ?? [])] }
    }

    const a = await sendVideo('Luna', vidA)
    const b = await sendVideo('June', vidB)
    for (const id of [...a.assets, ...b.assets]) expect(assetExists(id)).toBe(true)

    // Consolidate reusing Luna's video and dropping June's video.
    const changes = [{ kind: 'reuse', proposal: a.id, n: 1 }]
    expect((await tool('preview_proposal', { board }, 'Lead')).isError).toBe(false)
    const prevMerged = await tool('preview_proposal', { board, supersedes: [a.id, b.id], changes }, 'Lead')
    expect(prevMerged.isError, prevMerged.text).toBe(false)
    const merged = await tool('propose_changes', { board, reason: 'Keep Luna video', supersedes: [a.id, b.id], changes }, 'Lead')
    expect(merged.isError, merged.text).toBe(false)

    // Luna's video, poster, and keyframe ALL survive; June's video, poster, and keyframe are ALL removed.
    for (const id of a.assets) expect(assetExists(id), `reused ${id} should survive`).toBe(true)
    for (const id of b.assets) expect(assetExists(id), `unused ${id} should be removed`).toBe(false)

    // Rejecting the consolidated spread cleans up Luna's video + poster + keyframe too.
    const spread = readStoredProposals(s.dir, s.boardId).find(p => p.supersedes)!
    expect((await postOutcomes(s, board, spread.id, [{ n: 1, state: 'rejected' }])).status).toBe(200)
    for (const id of a.assets) expect(assetExists(id), `rejected ${id} should be removed`).toBe(false)
  })

  it('preserves owner-modified companion, cross-board shared, accepted, Stash-backed, and unreadable-vault assets during consolidation cleanup', async () => {
    const { s, board, tool, assetExists } = await open({ withSecondBoard: true })
    const uploadDraft = async (agent: string, width: number) => {
      s.advanceClock(1000)
      const file = path.join(s.dir, `${agent}-${width}.png`)
      fs.writeFileSync(file, makePng(width, 40))
      const res = await tool('propose_changes', { board, reason: agent, changes: [{ kind: 'add-image', file }] }, agent)
      expect(res.isError, res.text).toBe(false)
      const p = readStoredProposals(s.dir, s.boardId).find(x => x.author.name === agent && x.reason === agent)!
      return { id: p.id, asset: (p.items[0] as { asset: string }).asset }
    }

    // 1. Owner-modified companion survives supersession without reuse.
    const edited = await uploadDraft('EditedAgent', 41)
    const editedFile = findImageFile(edited.asset, fs.readdirSync(path.join(s.dir, 'assets')))!
    const companionFile = path.join(s.dir, 'assets', `${editedFile.slice(0, editedFile.lastIndexOf('.'))}.md`)
    fs.writeFileSync(companionFile, fs.readFileSync(companionFile, 'utf8').replace('## Your description\n', '## Your description\n\nOwner note kept\n'))

    // 2. Shared-across-boards asset survives supersession without reuse.
    const shared = await uploadDraft('SharedAgent', 42)
    const secondLoaded = await s.vault.load(s.secondFile!)
    expect(secondLoaded.state).toBe('ok')
    if (secondLoaded.state === 'ok') {
      const parsed = readBoardFile(secondLoaded.text)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) {
        const nextDoc = {
          ...parsed.board,
          objects: [...parsed.board.objects, { id: 'im-shared', type: 'image' as const, assetId: shared.asset, left: 40, top: 40, scaleX: 1, scaleY: 1, angle: 0, sourceWidth: 42, sourceHeight: 40 }],
        }
        const nextText = writeBoardFile(nextDoc, { ...parsed.meta, savedBy: 'naky' })!
        const saved = await s.vault.save(s.secondFile!, { base: secondLoaded.rev, rev: sha(nextText), text: nextText, id: s.secondId! })
        expect(saved.ok).toBe(true)
      }
    }

    // 3. Stash-backed capture asset survives supersession without reuse.
    fs.writeFileSync(path.join(s.dir, 'stash', 'ProtectedStash.png'), makePng(43, 40))
    const stashList = (await apiRequest(s, 'GET', '/api/stash')).json!.items as Array<{ id: string; image: { asset: string } }>
    const stashItem = stashList[0]!
    expect((await tool('propose_capture', { id: stashItem.id, board }, 'StashAgent')).isError).toBe(false)
    const stashProp = readStoredProposals(s.dir, s.boardId).find(p => p.inbox === stashItem.id)!

    // 4. Plain unused upload (control) DOES get cleaned up.
    const disposable = await uploadDraft('DropAgent', 44)

    // Consolidate all 4 into a text-only spread (reusing NONE of the images).
    const consolidated = await tool('propose_changes', {
      board, reason: 'Text only spread', supersedes: [edited.id, shared.id, stashProp.id, disposable.id],
      changes: [text('Final text summary')],
    }, 'Lead')
    expect(consolidated.isError, consolidated.text).toBe(false)

    expect(assetExists(edited.asset)).toBe(true)
    expect(assetExists(shared.asset)).toBe(true)
    expect(assetExists(stashItem.image.asset)).toBe(true)
    expect(assetExists(disposable.asset)).toBe(false)

    // 5. Accepted asset survives future cleanup; unreadable proposal file fails closed on cleanup too.
    const accepted = await uploadDraft('KeepAccepted', 45)
    const accSave = await buildAcceptSave(s, readStoredProposals(s.dir, s.boardId).find(p => p.id === accepted.id)!, [1], 'keep-acc')
    expect((await s.vault.save(board, { base: accSave.base, rev: accSave.rev, text: accSave.text, id: s.boardId })).ok).toBe(true)
    expect((await postOutcomes(s, board, accepted.id, accSave.outcomes)).status).toBe(200)
    expect(assetExists(accepted.asset)).toBe(true)

    const guardUpload = await uploadDraft('FailClosed', 46)
    const brokenFile = path.join(proposalsDirOf(s.dir, s.boardId), 'broken-unreadable.json')
    fs.writeFileSync(brokenFile, '{corrupt')
    const supUnderCorrupt = await tool('propose_changes', {
      board, reason: 'Try under corrupt', supersedes: [guardUpload.id], changes: [text('Under corrupt')],
    }, 'Lead')
    // Superseding still succeeds if corrupt file doesn't name guardUpload.id, OR fails closed on cleanup!
    // Either way, protectReferences throws on corrupt proposal JSON so guardUpload.asset MUST remain on disk!
    expect(supUnderCorrupt.isError).toBe(false)
    expect(assetExists(guardUpload.asset)).toBe(true)
    fs.rmSync(brokenFile)
  })
})

describe('4. Multi-agent pinned pixel-region critiques & 3-arrangements', () => {
  it('supports concurrent alternatives on a pinned pixel-region critique, exclusive answer ownership, 3-arrangements, and consolidated ask_question', async () => {
    const { s, board, tool, propose, ownerRequest } = await open()
    const region = { x: 20, y: 15, width: 120, height: 90 }
    const created = await ownerRequest({
      action: 'create', target: { ids: ['im-cover'], region }, x: 450, y: 40, words: 'Fix highlight clipping in this crop',
    })
    expect(created.status).toBe(200)
    const cardId = (created.json!.card as { id: string }).id

    // Sol claims the pinned critique.
    expect((await tool('claim_request', { board, id: cardId }, 'Sol')).isError).toBe(false)
    const getCard = async () => {
      const res = await apiRequest(s, 'GET', `/api/boards/${encodeURIComponent(board)}/requests?id=${s.boardId}`)
      return (res.json!.cards as Array<{ id: string; version: number; claimed?: string; answer?: object }>).find(c => c.id === cardId)!
    }
    const before = await getCard()
    expect(before.claimed).toBe('Sol')

    // 3 agents concurrently attach competing alternatives to the claimed pinned pixel-region critique.
    const [a1, a2, a3] = await Promise.all([
      postDraft(s, board, { reason: 'Alt 1', request: cardId, model: 'Model A', changes: [text('Soften grain')] } as never, { agent: 'Luna' }),
      postDraft(s, board, { reason: 'Alt 2', request: cardId, model: 'Model B', changes: [text('Lift midtones')] } as never, { agent: 'June' }),
      postDraft(s, board, { reason: 'Alt 3', request: cardId, model: 'Model C', changes: [text('Warm highlight')] } as never, { agent: 'Nova' }),
    ])
    expect([a1.status, a2.status, a3.status]).toEqual([201, 201, 201])
    const [p1, p2, p3] = [a1.json!.proposal as Proposal, a2.json!.proposal as Proposal, a3.json!.proposal as Proposal]

    // Request version and open state are untouched by competing proposals.
    const afterAlts = await getCard()
    expect(afterAlts.version).toBe(before.version)
    expect(afterAlts.answer).toBeUndefined()

    // list_requests(review: true) exposes the exact pixel region and all 3 alternatives.
    const reviewed = await tool('list_requests', { board, review: true }, 'Lead')
    expect(reviewed.isError).toBe(false)
    expect(reviewed.text).toContain(JSON.stringify(region))
    for (const id of [p1.id, p2.id, p3.id]) expect(reviewed.text).toContain(id)

    // Another agent cannot steal claim or answer Sol's claimed critique.
    expect((await tool('claim_request', { board, id: cardId }, 'Luna')).isError).toBe(true)
    expect((await tool('answer_request', { board, id: cardId, words: 'Hijack' }, 'Luna')).isError).toBe(true)

    // Consolidating p1 & p2 inherits cardId; any agent can ask_question about the consolidated proposal and retries deduplicate.
    const combined = await propose('Lead', [{ kind: 'reuse', proposal: p1.id, n: 1 }, { kind: 'reuse', proposal: p2.id, n: 1 }], { supersedes: [p1.id, p2.id] })
    expect(combined.request).toBe(cardId)

    // Asking about a superseded predecessor is refused naming the combined proposal.
    const askOld = await tool('ask_question', { board, items: ['K4'], words: 'Keep?', choices: ['Yes', 'No'], proposal: p1.id }, 'June')
    expect(askOld.isError).toBe(true)
    expect(askOld.text).toContain(combined.id)

    // Another agent (June, not Lead) can ask about the consolidated proposal, and duplicate calls stay one card.
    const qArgs = { board, items: ['K4'], words: 'Prefer warm or neutral?', choices: ['Warm', 'Neutral'], proposal: combined.id, model: 'June-v2' }
    const [q1, q2] = [await tool('ask_question', qArgs, 'June', 'run-q'), await tool('ask_question', qArgs, 'June', 'run-q')]
    expect(q1.isError, q1.text).toBe(false)
    expect(q2.isError, q2.text).toBe(false)
    const allCards = (await apiRequest(s, 'GET', `/api/boards/${encodeURIComponent(board)}/requests?id=${s.boardId}`)).json!.cards as Array<{ question?: { proposal?: string } }>
    expect(allCards.filter(c => c.question?.proposal === combined.id)).toHaveLength(1)

    // Mixed-request consolidation is refused.
    const req2 = (await ownerRequest({ action: 'create', target: { ids: ['f-notes'] }, x: 620, y: 20, words: 'Notes pass' })).json!.card as { id: string }
    const otherAlt = await propose('Nova', [text('For notes')], { request: req2.id })
    const mixed = await postDraft(s, board, { reason: 'Mixed', supersedes: [p3.id, otherAlt.id], changes: [text('x')] } as never, { agent: 'Lead' })
    expect(mixed.status).toBe(400)
    expect(mixed.json?.detail).toContain('different requests')

    // Sol answers and closes the pinned critique exclusively.
    expect((await tool('answer_request', { board, id: cardId, words: 'Consolidated best options.' }, 'Sol')).isError).toBe(false)
    expect((await getCard()).answer).toBeDefined()

    // 3-arrangements request still requires exactly 3 distinct open proposals by the answering agent.
    const arrCard = (await ownerRequest({ action: 'create', target: { ids: ['f-sleeves'] }, x: 0, y: 0, words: 'Show 3 layouts', arrangements: true })).json!.card as { id: string }
    const [o1, o2, o3, o4] = [
      await propose('Sol', [text('Arr 1')]),
      await propose('Sol', [text('Arr 2')]),
      await propose('Sol', [text('Arr 3')]),
      await propose('Sol', [text('Arr 4')]),
    ]
    // Single proposal refused, superseded proposal refused, 3 open proposals succeed.
    expect((await tool('answer_request', { board, id: arrCard.id, words: 'One', proposal: o1.id }, 'Sol')).isError).toBe(true)
    const supO4 = await propose('Lead', [text('Superseded 4')], { supersedes: [o4.id] })
    expect(supO4.id).toBeDefined()
    expect((await tool('answer_request', { board, id: arrCard.id, words: 'With superseded', arrangements: [o1.id, o2.id, o4.id] }, 'Sol')).isError).toBe(true)
    expect((await tool('answer_request', { board, id: arrCard.id, words: 'Three layouts ready', arrangements: [o1.id, o2.id, o3.id] }, 'Sol')).isError).toBe(false)
  })
})

describe('5. Multi-agent Stash -> Research Map handoffs & remote Mac path safety', () => {
  it('enforces per-run leases, expiry, restart clearing, owner preservation, concurrent propose/similar, captures[] Accept/Undo, and zero host path leaks', async () => {
    const { s, board, tool } = await open()
    fs.writeFileSync(path.join(s.dir, 'stash', 'TextureA.png'), makePng(120, 80))
    fs.writeFileSync(path.join(s.dir, 'stash', 'TextureB.png'), makePng(100, 90))

    const stashBefore = (await apiRequest(s, 'GET', '/api/stash')).json!.items as Array<{ id: string; image: { asset: string } }>
    expect(stashBefore).toHaveLength(2)
    const [itemA, itemB] = [stashBefore[0]!, stashBefore[1]!]

    // Scope counts: 2 in stash, 3 in all (2 stash + 1 board cover).
    expect((await tool('list_undescribed', { scope: 'stash' }, 'Luna', 'run-1')).text).toContain('Available to claim: 2')
    expect((await tool('list_undescribed', { scope: 'all' }, 'Luna', 'run-1')).text).toContain('Available to claim: 3')

    // Agent A (Luna/run-1) claims 1 stash image.
    const claimed = await tool('claim_images', { scope: 'stash', limit: 1 }, 'Luna', 'run-1')
    expect(claimed.isError, claimed.text).toBe(false)
    const claimedAsset = claimed.text.includes(itemA.image.asset) ? itemA.image.asset : itemB.image.asset
    const otherItem = claimedAsset === itemA.image.asset ? itemB : itemA
    const otherAsset = otherItem.image.asset
    expect((await tool('list_undescribed', { scope: 'stash' }, 'June', 'run-j')).text).toContain('Available to claim: 1')

    // Same-name distinct session run AND different agent are both rejected from describing claimedAsset.
    expect((await tool('describe_image', { asset: claimedAsset, description: 'Wrong run' }, 'Luna', 'run-2')).isError).toBe(true)
    expect((await tool('describe_image', { asset: claimedAsset, description: 'Wrong agent' }, 'June', 'run-j')).isError).toBe(true)

    // Meanwhile Agent B concurrently lists Stash, runs find_similar (stash & all), and proposes BOTH Stash captures even while Agent A holds the lease!
    const [listedStash, simStash, simAll, propA, propB] = await Promise.all([
      tool('list_stash', {}, 'June', 'run-j'),
      tool('find_similar', { asset: claimedAsset, scope: 'stash' }, 'June', 'run-j'),
      tool('find_similar', { asset: claimedAsset, scope: 'all' }, 'June', 'run-j'),
      tool('propose_capture', { id: itemA.id, board, frame: 'Sleeves', reason: 'Place A' }, 'June', 'run-j'),
      tool('propose_capture', { id: itemB.id, board, frame: 'Sleeves', reason: 'Place B' }, 'Nova', 'run-n'),
    ])
    expect(listedStash.isError, listedStash.text).toBe(false)
    expect(listedStash.text).toContain('Luna is describing it')
    expect(simStash.isError, simStash.text).toBe(false)
    expect(simStash.text).toContain(`Stash capture ${otherItem.id}`)
    expect(simStash.text).not.toContain('^im-cover')
    expect(simAll.isError, simAll.text).toBe(false)
    expect(simAll.text).toContain('^im-cover')
    expect(simAll.text).toContain(`Stash capture ${otherItem.id}`)
    expect(propA.isError, propA.text).toBe(false)
    expect(propB.isError, propB.text).toBe(false)

    // Owner saves their own description on claimedAsset's companion -> Luna/run-1 describes -> owner's description is preserved alongside agent's!
    const claimedFile = findImageFile(claimedAsset, fs.readdirSync(path.join(s.dir, 'assets')))!
    await updateCompanion(s.dir, claimedFile, { owner: 'Owner tactile wool note', revision: '' })
    expect((await tool('describe_image', { asset: claimedAsset, description: 'Agent colour study' }, 'Luna', 'run-1')).isError).toBe(false)
    const afterBoth = readCompanion(s.dir, claimedFile)
    expect(afterBoth).toMatchObject({ owner: 'Owner tactile wool note', agent: 'Agent colour study' })

    // Lease expiry: Luna claims otherAsset, lease expires -> Luna's describe fails, June claims & describes!
    expect((await tool('claim_images', { scope: 'stash', limit: 1 }, 'Luna', 'run-1')).text).toContain(otherAsset)
    leasesOf(s.vault).get(otherAsset)!.until = Date.now() - 1
    expect((await tool('describe_image', { asset: otherAsset, description: 'Too late' }, 'Luna', 'run-1')).isError).toBe(true)
    expect((await tool('claim_images', { scope: 'stash', limit: 1 }, 'June', 'run-j')).text).toContain(otherAsset)

    // Remote Mac MCP responses NEVER leak host filesystem paths (s.dir).
    const remoteCalls = await Promise.all([
      tool('list_stash', {}, 'MacAgent', 'mac-1', { remote: true }),
      tool('list_undescribed', { scope: 'all' }, 'MacAgent', 'mac-1', { remote: true }),
      tool('claim_images', { scope: 'all', limit: 1 }, 'MacAgent', 'mac-1', { remote: true }),
      tool('find_similar', { asset: claimedAsset, scope: 'all' }, 'MacAgent', 'mac-1', { remote: true }),
      tool('list_proposals', { board, review: true }, 'MacAgent', 'mac-1', { remote: true }),
    ])
    for (const r of remoteCalls) {
      expect(r.isError, r.text).toBe(false)
      expect(r.text).not.toContain(s.dir)
      expect(r.text).not.toContain(path.join('assets', path.sep))
    }

    // Consolidate both Stash capture proposals into one spread with captures[] -> Accept -> duplicate prevention -> Undo returns both to Stash!
    const [pA, pB] = readStoredProposals(s.dir, s.boardId)
    const combinedRes = await tool('propose_changes', {
      board, reason: 'Research Map spread', supersedes: [pA!.id, pB!.id],
      changes: [
        { kind: 'reuse', proposal: pA!.id, n: 1, name: 'first' },
        { kind: 'reuse', proposal: pB!.id, n: 1, place: { beside: '#first' } },
      ],
    }, 'Lead')
    expect(combinedRes.isError, combinedRes.text).toBe(false)
    const spread = readStoredProposals(s.dir, s.boardId).find(p => p.supersedes)!
    expect(spread.captures).toHaveLength(2)
    expect(spread).not.toHaveProperty('inbox')

    const beforeAccept = await s.vault.load(board)
    expect(beforeAccept.state).toBe('ok')
    const acc = await buildAcceptSave(s, spread, [1, 2], 'map')
    expect(acc.accepted.made.map(m => m.id).sort()).toEqual([captureCardId(itemA.id), captureCardId(itemB.id)].sort())
    expect((await s.vault.save(board, { base: acc.base, rev: acc.rev, text: acc.text, id: s.boardId })).ok).toBe(true)
    expect((await postOutcomes(s, board, spread.id, acc.outcomes)).status).toBe(200)

    // Both captures left Stash.
    expect((await tool('list_stash', {}, 'June')).text).toContain('The stash is empty.')

    // Duplicate capture acceptance on the updated board is skipped cleanly.
    const dupCheck = acceptRows(acc.accepted.board, { ...spread, id: 'dup-spread' }, [1, 2], makeSizer(60), makeIdGen('dup'))
    expect(dupCheck.applied).toEqual([])
    expect(dupCheck.notApplied).toHaveLength(2)

    // Undo (restoring pre-accept board state) returns BOTH items to Stash!
    if (beforeAccept.state === 'ok') {
      const undoSave = await s.vault.save(board, { base: acc.rev, rev: beforeAccept.rev, text: beforeAccept.text, id: s.boardId })
      expect(undoSave.ok).toBe(true)
    }
    const backInStash = (await apiRequest(s, 'GET', '/api/stash')).json!.items as Array<{ id: string }>
    expect(backInStash.map(i => i.id).sort()).toEqual([itemA.id, itemB.id].sort())

    // Restart clears transient leases: otherAsset (held by June above) becomes immediately claimable on a reopened Vault!
    const dir = s.dir
    s.hub.close()
    s.vault.close()
    const restarted = await Vault.open(dir, { device: 'naky', busyWaitMs: 200 })
    try {
      expect(leasesOf(restarted).size).toBe(0)
      const listAfter = await imageAction(restarted, 'list', { scope: 'stash' }, 'Nova', () => false) as { available: number }
      expect(listAfter.available).toBe(1)
      const claimAfter = await imageAction(restarted, 'claim', { scope: 'stash', limit: 1, run: 'post-restart' }, 'Nova', () => false) as { batch: Array<{ asset: string }> }
      expect(claimAfter.batch.map(b => b.asset)).toEqual([otherAsset])
    } finally {
      restarted.close()
    }
  })
})

describe('6. Hot-path stress & benchmark (30 concurrent proposals)', () => {
  it('handles 30 concurrent proposals, listing, board counts, and 15-way consolidation + cleanup well within budget', async () => {
    const { s, board, tool, assetExists } = await open()
    const startMs = performance.now()

    // Prepare 15 distinct PNG files for half the agents, and 15 text proposals for the other half.
    const files = Array.from({ length: 15 }, (_, i) => {
      const p = path.join(s.dir, `stress-${i}.png`)
      fs.writeFileSync(p, makePng(32 + i, 32))
      return p
    })

    // Fire 30 concurrent proposals via Promise.all across 6 agents.
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => {
      const agent = `Agent-${i % 6}`
      const changes = i < 15
        ? [{ kind: 'add-image', file: files[i]!, place: { in: 'Sleeves' } }]
        : [text(`Stress note ${i}`, { place: { in: 'Notes' } })]
      return tool('propose_changes', { board, reason: `Stress ${i}`, changes }, agent, `run-${i}`)
    }))
    for (const r of results) expect(r.isError, r.text).toBe(false)

    const stored = readStoredProposals(s.dir, s.boardId)
    expect(stored).toHaveLength(30)
    const boardsRes = await apiRequest(s, 'GET', '/api/boards')
    expect((boardsRes.json!.boards as Array<{ file: string; pending?: number }>).find(b => b.file === board)?.pending).toBe(30)

    // Consolidate all 15 image proposals: reuse 5, drop 10.
    const imgProposals = stored.filter(p => p.items[0]?.kind === 'add-image')
    expect(imgProposals).toHaveLength(15)
    const keep5 = imgProposals.slice(0, 5)
    const drop10 = imgProposals.slice(5)
    const merged = await tool('propose_changes', {
      board, reason: 'Top 5 of 15', supersedes: imgProposals.map(p => p.id),
      changes: keep5.map((p, idx) => ({ kind: 'reuse', proposal: p.id, n: 1, name: `k${idx}` })),
    }, 'Lead')
    expect(merged.isError, merged.text).toBe(false)

    const pendingAfter = (await getProposals(s, board)).json!.proposals as Proposal[]
    expect(pendingAfter).toHaveLength(16) // 15 text proposals + 1 consolidated spread
    for (const p of keep5) expect(assetExists((p.items[0] as { asset: string }).asset)).toBe(true)
    for (const p of drop10) expect(assetExists((p.items[0] as { asset: string }).asset)).toBe(false)

    const elapsedMs = performance.now() - startMs
    expect(elapsedMs).toBeLessThan(10_000)
  })
})
