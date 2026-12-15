// @vitest-environment node
/// <reference types="node" />
/**
 * Rules for the proposal routes, storage, live announcements and Boards list count (agent canvas
 * Slice 7, Step 7b: rules B1 to B10 and B20 route half; plan rules A1, A3, A4, A28 to A30, T3, T4, P2, P11, P12).
 *
 * Every test drives the real HTTP handler, Vault, LiveHub WebSockets and temp folders on free ports.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseProposal } from '../src/model/proposals/index.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { BoardList, LiveServerMessage } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, NEW_BOARD, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import {
  EXISTING_NOTE_WORDS,
  MISSING_NOTE_FILE,
  STUDIO_BOARD_ID,
  apiRequest,
  connectTab,
  getProposals,
  makePng,
  pause,
  postDraft,
  postOutcomes,
  proposalsDirOf,
  readProposalFiles,
  sendHttp,
  startProposalServer,
  writeNoteOnDisk,
} from './proposals.testkit.ts'
import type { ProposalServer, TabSocket } from './proposals.testkit.ts'
import { holdExclusively } from './testing.ts'

const servers: ProposalServer[] = []
const tabs: TabSocket[] = []

async function start(opts: Parameters<typeof startProposalServer>[0] = {}): Promise<ProposalServer> {
  const srv = await startProposalServer(opts)
  servers.push(srv)
  return srv
}

async function openTab(srv: ProposalServer, boardFile: string, tabId = 't1'): Promise<TabSocket> {
  const tab = await connectTab(srv, boardFile, tabId)
  tabs.push(tab)
  return tab
}

afterEach(async () => {
  for (const t of tabs.splice(0)) t.close()
  for (const s of servers.splice(0)) await s.close()
})

const expectSentence = (s: unknown, label: string) => {
  expect(typeof s, `${label}: is a string`).toBe('string')
  const text = String(s).trim()
  expect(text.length, `${label}: non-empty`).toBeGreaterThan(0)
  expect(text.endsWith('.'), `${label}: ends with period`).toBe(true)
}

// ---- B1: POST /api/boards/<file>/proposals -------------------------------------------------------

describe('B1: POST /api/boards/<file>/proposals stores and answers a proposal in A1 form', () => {
  it('B1: stores v:1, id, board id (not file name), agent author from AGENT_HEADER, run, at, reason, base rev and items numbered from 1', async () => {
    const srv = await start({ startClockMs: Date.UTC(2026, 11, 10, 14, 30, 0) })
    const res = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Tidy sleeves and fix typo',
        run: 'run-session-1',
        changes: [
          { kind: 'add-text', words: 'Added reference note', place: { in: 'Sleeves' } },
          { kind: 'words', item: 'T6', words: 'Title on the spine' },
          { kind: 'words', item: 'GQ', words: 'Updated pressing schedule' },
        ],
      },
      { agent: 'Codex' },
    )

    expect(res.status).toBe(201)
    expect(res.json?.ok).toBe(true)
    const proposal = res.json?.proposal as Proposal
    expect(proposal).toBeDefined()
    expect(proposal.v).toBe(1)
    expect(typeof proposal.id).toBe('string')
    expect(proposal.id.length).toBeGreaterThan(0)
    expect(proposal.board).toBe(STUDIO_BOARD_ID)
    expect(proposal.board).not.toBe(srv.boardFile)
    expect(proposal.author).toEqual({ kind: 'agent', name: 'Codex' })
    expect(proposal.run).toBe('run-session-1')
    expect(proposal.at).toBe(Date.UTC(2026, 11, 10, 14, 30, 0))
    expect(proposal.reason).toBe('Tidy sleeves and fix typo')
    expect(proposal.base).toBe(srv.boardRev)
    expect(proposal.items).toHaveLength(3)
    expect(proposal.items.map((i) => i.n)).toEqual([1, 2, 3])
    expect(proposal.items[0]).toMatchObject({ n: 1, kind: 'add-text', words: 'Added reference note', place: { in: 'f-sleeves' } })
    expect(proposal.items[1]).toMatchObject({ n: 2, kind: 'words', item: 'tx-front', words: 'Title on the spine', saw: 'No title on the front' })
    // Existing note card saw equals the note file's words on disk.
    expect(proposal.items[2]).toMatchObject({ n: 3, kind: 'words', item: 'nt-pressing', words: 'Updated pressing schedule', saw: EXISTING_NOTE_WORDS })
    expect(parseProposal(proposal)).toEqual(proposal)
  })

  it('B1: omits run -> mints a non-empty run; omits or cleans AGENT_HEADER as liveHub does; accepts a 200-character reason', async () => {
    const srv = await start()
    const exact200 = 'r'.repeat(200)
    const noHeader = await postDraft(srv, srv.boardFile, {
      reason: exact200,
      changes: [{ kind: 'add-text', words: 'One' }],
    })
    expect(noHeader.status).toBe(201)
    const p1 = noHeader.json?.proposal as Proposal
    expect(p1.author).toEqual({ kind: 'agent', name: 'Agent' })
    expect(typeof p1.run).toBe('string')
    expect(p1.run.length).toBeGreaterThan(0)
    expect(p1.reason).toBe(exact200)

    // N4: a note the board does not show yet (it shows Pressing notes.md already).
    writeNoteOnDisk(srv.dir, 'Liner notes.md', 'Side A opens softly.\n')
    const messyHeader = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Clean agent name',
        changes: [{ kind: 'add-text', note: 'Liner notes.md' }],
      },
      { agent: '  Claude   Code  ' },
    )
    expect(messyHeader.status).toBe(201)
    const p2 = messyHeader.json?.proposal as Proposal
    expect(p2.author).toEqual({ kind: 'agent', name: 'Claude Code' })
    expect(p2.id).not.toBe(p1.id)
  })
})

// ---- B2: Atomic storage under .yuriful/proposals/<board id>/<proposal id>.json -------------------

describe('B2: stored at .yuriful/proposals/<board id>/<proposal id>.json whole and atomically', () => {
  it('B2: writes the file at the exact path with no stray temp files and parseProposal reads it back identically', async () => {
    const srv = await start()
    const res = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Move front text beside cover',
        changes: [{ kind: 'move', items: ['tx-front'], place: { beside: 'im-cover' } }],
      },
      { agent: 'Codex' },
    )
    expect(res.status).toBe(201)
    const proposal = res.json?.proposal as Proposal
    const dir = proposalsDirOf(srv.dir, srv.boardId)
    const entries = fs.readdirSync(dir)
    expect(entries).toEqual([`${proposal.id}.json`])

    const raw = fs.readFileSync(path.join(dir, `${proposal.id}.json`), 'utf8')
    const parsed = parseProposal(JSON.parse(raw))
    expect(parsed).toEqual(proposal)
  })

  it('B2: a failed write when .yuriful/proposals cannot be created leaves no partial file and announces nothing', async () => {
    const srv = await start()
    const tab = await openTab(srv, srv.boardFile)
    const blocker = path.join(srv.dir, '.yuriful', 'proposals')
    fs.mkdirSync(path.dirname(blocker), { recursive: true })
    fs.writeFileSync(blocker, 'blocked', 'utf8')

    const res = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Should fail cleanly',
        changes: [{ kind: 'add-text', words: 'Blocked' }],
      },
      { agent: 'Codex' },
    )
    expect(res.status).toBe(507)
    expect(res.json).toMatchObject({ ok: false, error: 'cannot-write' })
    expect(fs.readFileSync(blocker, 'utf8')).toBe('blocked')
    await pause(150)
    expect(tab.messages.filter((m) => m.type === 'proposals')).toEqual([])
  })

  it.runIf(process.platform === 'win32')('B2: a held proposal file during outcomes fails busy (503) and leaves the original file whole with no stray temp files', async () => {
    const srv = await start()
    const created = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Hold test',
        changes: [{ kind: 'add-text', words: 'Atomic check' }],
      },
      { agent: 'Codex' },
    )
    expect(created.status).toBe(201)
    const proposal = created.json?.proposal as Proposal
    const filePath = path.join(proposalsDirOf(srv.dir, srv.boardId), `${proposal.id}.json`)
    const beforeBytes = fs.readFileSync(filePath)

    const release = await holdExclusively(filePath)
    let res
    try {
      res = await postOutcomes(srv, srv.boardFile, proposal.id, [{ n: 1, state: 'rejected' }])
    } finally {
      await release()
    }
    expect(res.status).toBe(503)
    expect(res.json).toMatchObject({ ok: false, error: 'busy' })
    expect(fs.readFileSync(filePath).equals(beforeBytes)).toBe(true)
    expect(fs.readdirSync(proposalsDirOf(srv.dir, srv.boardId))).toEqual([`${proposal.id}.json`])
    expect(parseProposal(JSON.parse(fs.readFileSync(filePath, 'utf8')))).toEqual(proposal)
  })
})

// ---- B3: Drafts readDraft refuses ----------------------------------------------------------------

describe('B3: a draft readDraft refuses is not stored and answers every refusal sentence', () => {
  it('B3: multiple bad changes alongside a valid one answer one refusal sentence per bad change and write nothing', async () => {
    const srv = await start()
    const res = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Mixed bad draft',
        changes: [
          { kind: 'fly', target: 'tx-front' },
          { kind: 'move', items: ['tx-locked'], place: { in: 'Sleeves' } },
          { kind: 'add-text', words: 'Valid change that must not be stored' },
          { kind: 'words', item: 'no-such-card', words: 'Ghost' },
        ],
      },
      { agent: 'Codex' },
    )
    expect(res.status).toBe(422)
    expect(res.json?.ok).toBe(false)
    expect(res.json?.error).toBe('invalid-draft')
    const refusals = res.json?.refusals as string[]
    expect(Array.isArray(refusals)).toBe(true)
    expect(refusals).toHaveLength(3)
    expect(refusals[0]).toMatch(/^Change 1:/)
    expect(refusals[1]).toMatch(/^Change 2:.*locked/i)
    expect(refusals[2]).toMatch(/^Change 4:/)
    expect(readProposalFiles(srv.dir, srv.boardId)).toEqual([])
  })

  it('B3: empty changes, over 100 changes, T15 conflict, and T4 image refusal with another bad change are each refused with nothing written', async () => {
    const srv = await start()

    const empty = await postDraft(srv, srv.boardFile, { reason: 'Empty', changes: [] }, { agent: 'Codex' })
    expect(empty.status).toBe(422)
    expect(empty.json).toMatchObject({ ok: false, error: 'invalid-draft' })
    expect((empty.json?.refusals as string[]).length).toBeGreaterThan(0)

    const tooMany = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Too many',
        changes: Array.from({ length: 101 }, (_, i) => ({ kind: 'add-text', words: `Card ${i}` })),
      },
      { agent: 'Codex' },
    )
    expect(tooMany.status).toBe(422)
    expect((tooMany.json?.refusals as string[]).length).toBeGreaterThan(0)

    const conflict = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Two edits to same card',
        changes: [
          { kind: 'words', item: 'tx-front', words: 'First edit' },
          { kind: 'delete', item: 'tx-front' },
        ],
      },
      { agent: 'Codex' },
    )
    expect(conflict.status).toBe(422)
    expect(conflict.json?.refusals).toEqual([expect.stringMatching(/^Change 2:.*already changed by change 1/)])

    const imgAndBad = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Bad image and bad words',
        changes: [
          { kind: 'add-image', file: '/tmp/nope.png' },
          { kind: 'words', item: 'im-cover', words: 'Not a text' },
        ],
        images: { '/tmp/nope.png': { refusal: '/tmp/nope.png was not found.' } },
      },
      { agent: 'Codex' },
    )
    expect(imgAndBad.status).toBe(422)
    const imgRefusals = imgAndBad.json?.refusals as string[]
    expect(imgRefusals).toHaveLength(2)
    expect(imgRefusals[0]).toContain('/tmp/nope.png was not found.')
    expect(imgRefusals[1]).toMatch(/^Change 2:.*not a text/i)

    expect(readProposalFiles(srv.dir, srv.boardId)).toEqual([])
  })

  it('B3 (T23): a draft naming an image that was never stored in assets/ is refused with a sentence naming the file, and nothing is stored', async () => {
    const srv = await start()
    const tab = await openTab(srv, srv.boardFile)
    const res = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Image the folder never received',
        changes: [{ kind: 'add-image', file: 'x.png' }],
        images: { 'x.png': { asset: 'never-stored', width: 10, height: 10 } },
      },
      { agent: 'Codex' },
    )
    expect(res.status).toBe(422)
    expect(res.json).toMatchObject({ ok: false, error: 'invalid-draft' })
    const refusals = res.json?.refusals as string[]
    expect(refusals).toHaveLength(1)
    expect(refusals[0]).toContain('x.png')
    expectSentence(refusals[0], 'never-stored image')
    expect(readProposalFiles(srv.dir, srv.boardId)).toEqual([])
    await pause(100)
    expect(tab.messages.filter((m) => m.type === 'proposals')).toEqual([])
  })

  it('B3 (T23): an uploaded image named in a draft with a wrong width and height is stored with the size read from its file', async () => {
    const srv = await start()
    const id = 'uploaded01'
    const upload = Buffer.concat([Buffer.from(`${JSON.stringify({ name: 'scan.png', type: 'image/png', base: null, ids: [id] })}\n`, 'utf8'), makePng(320, 240)])
    const put = await apiRequest(srv, 'PUT', `/api/assets/${id}?board=${NEW_BOARD}`, upload, { 'Content-Type': 'application/octet-stream' })
    expect(put.status).toBe(200)
    expect(put.json?.ok).toBe(true)

    const res = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'An image told the wrong size',
        changes: [{ kind: 'add-image', file: 'scan.png' }],
        images: { 'scan.png': { asset: id, width: 999, height: 777 } },
      },
      { agent: 'Codex' },
    )
    expect(res.status).toBe(201)
    const item = (res.json?.proposal as Proposal).items[0]!
    expect(item).toMatchObject({ kind: 'add-image', asset: id, sourceWidth: 320, sourceHeight: 240 })
    const stored = readProposalFiles(srv.dir, srv.boardId)
    expect(stored).toHaveLength(1)
    expect(stored[0]!.parsed?.items[0]).toMatchObject({ kind: 'add-image', asset: id, sourceWidth: 320, sourceHeight: 240 })
  })
})

// ---- B4: Route refusals and the guard ------------------------------------------------------------

describe('B4: missing board, new placeholder, bad JSON/size/reason, and rule 28 guard', () => {
  it('B4: refuses missing board (404), new placeholder (400), and invalid board file names (400) with a sentence and nothing written', async () => {
    const srv = await start()
    const validBody = { reason: 'Add note', changes: [{ kind: 'add-text', words: 'Hi' }] }

    const missingPost = await postDraft(srv, 'Ghost.board.jsonl', validBody, { agent: 'Codex' })
    expect(missingPost.status).toBe(404)
    expect(missingPost.json?.ok).toBe(false)
    expectSentence(missingPost.json?.detail, 'missing board POST')

    const missingGet = await getProposals(srv, 'Ghost.board.jsonl')
    expect(missingGet.status).toBe(404)
    expectSentence(missingGet.json?.detail, 'missing board GET')

    const missingOut = await postOutcomes(srv, 'Ghost.board.jsonl', 'p1', [{ n: 1, state: 'accepted' }])
    expect(missingOut.status).toBe(404)
    expectSentence(missingOut.json?.detail, 'missing board outcomes')

    for (const bad of [NEW_BOARD, 'notes.txt', '.hidden.board.jsonl', '../escape.board.jsonl']) {
      const rPost = await postDraft(srv, bad, validBody, { agent: 'Codex' })
      expect(rPost.status, `POST ${bad}`).toBe(400)
      expect(rPost.json?.ok, `POST ${bad}`).toBe(false)
      expectSentence(rPost.json?.detail, `POST ${bad}`)

      const rGet = await getProposals(srv, bad)
      expect(rGet.status, `GET ${bad}`).toBe(400)

      const rOut = await postOutcomes(srv, bad, 'p1', [{ n: 1, state: 'accepted' }])
      expect(rOut.status, `outcomes ${bad}`).toBe(400)
    }

    expect(fs.existsSync(path.join(srv.dir, '.yuriful', 'proposals'))).toBe(false)
  })

  it('B4: refuses non-JSON bodies, wrong JSON shapes, bad reasons, and wrong HTTP methods with a sentence and nothing written', async () => {
    const srv = await start()
    const target = `/api/boards/${encodeURIComponent(srv.boardFile)}/proposals`

    for (const raw of ['not json', '{broken', '', '[]', 'null', '42', '"string"']) {
      const res = await apiRequest(srv, 'POST', target, raw, { 'Content-Type': 'application/json', [AGENT_HEADER]: 'Codex' })
      expect(res.status, `raw body ${JSON.stringify(raw)}`).toBe(400)
      expect(res.json?.ok).toBe(false)
      expectSentence(res.json?.detail, `raw body ${JSON.stringify(raw)}`)
    }

    const badReasons: unknown[] = [undefined, null, 42, '', '   ', '\t', 'a'.repeat(201), 'line 1\nline 2', 'line 1\rline 2', 'line 1\r\nline 2']
    for (const reason of badReasons) {
      const body = reason === undefined
        ? { changes: [{ kind: 'add-text', words: 'Hello' }] }
        : { reason, changes: [{ kind: 'add-text', words: 'Hello' }] }
      const res = await postDraft(srv, srv.boardFile, body, { agent: 'Codex' })
      expect(res.status, `reason ${JSON.stringify(reason)}`).toBe(400)
      expect(res.json?.ok).toBe(false)
      expectSentence(res.json?.detail, `reason ${JSON.stringify(reason)}`)
    }

    expect((await apiRequest(srv, 'DELETE', target)).status).toBe(405)
    expect((await apiRequest(srv, 'PUT', target, {})).status).toBe(405)
    expect((await apiRequest(srv, 'GET', `${target}/p1/outcomes`)).status).toBe(405)
    expect(readProposalFiles(srv.dir, srv.boardId)).toEqual([])
  })

  it('B4: refuses a draft or outcomes body over the size limit (413), writes nothing, and serves the next request', async () => {
    const srv = await start({ limits: { save: 200, image: 200, note: 200 } })
    const huge = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Oversized draft',
        changes: [{ kind: 'add-text', words: 'x'.repeat(2000) }],
      },
      { agent: 'Codex' },
    )
    expect(huge.status).toBe(413)
    expect(huge.json).toMatchObject({ ok: false, error: 'bad-request' })
    expectSentence(huge.json?.detail, 'oversized draft')
    expect(readProposalFiles(srv.dir, srv.boardId)).toEqual([])

    const next = await apiRequest(srv, 'GET', '/api/vault')
    expect(next.status).toBe(200)
  })

  it('B4: rule 28 and 28d guard refuses unauthenticated, wrong-token, foreign-host, foreign-origin/referer/fetch-site and other-vault requests on every proposal route', async () => {
    const srv = await start()
    const created = await postDraft(srv, srv.boardFile, { reason: 'Seed', changes: [{ kind: 'add-text', words: 'One' }] }, { agent: 'Codex' })
    expect(created.status).toBe(201)
    const id = (created.json?.proposal as Proposal).id
    const beforeFiles = readProposalFiles(srv.dir, srv.boardId)
    const auth = { Authorization: `Bearer ${srv.vault.token}` }
    const port = srv.port
    const base = `/api/boards/${encodeURIComponent(srv.boardFile)}/proposals`

    const routes: Array<[string, string, string | undefined]> = [
      ['POST', base, JSON.stringify({ reason: 'Intruder', changes: [{ kind: 'add-text', words: 'No' }] })],
      ['GET', `${base}?state=all`, undefined],
      ['POST', `${base}/${encodeURIComponent(id)}/outcomes`, JSON.stringify({ outcomes: [{ n: 1, state: 'rejected' }] })],
    ]

    const cases: Array<[number, Record<string, string>]> = [
      [401, {}],
      [401, { Authorization: 'Bearer wrong' }],
      [401, { Cookie: 'yuriful_token=wrong; other=1' }],
      [403, { ...auth, Host: `evil.example:${port}` }],
      [403, { ...auth, Host: `localhost:${port + 1}` }],
      [403, { ...auth, Host: 'localhost' }],
      [403, { ...auth, Origin: 'https://evil.example' }],
      [403, { ...auth, Origin: 'null' }],
      [403, { ...auth, Origin: `http://localhost:${port + 1}` }],
      [403, { ...auth, Origin: `https://127.0.0.1:${port}` }],
      [403, { ...auth, 'Sec-Fetch-Site': 'cross-site' }],
      [403, { ...auth, Referer: 'https://evil.example/page' }],
      [403, { ...auth, Referer: `http://localhost:${port + 1}/` }],
      [403, { ...auth, Referer: 'not an address' }],
      [409, { ...auth, [VAULT_HEADER]: 'f'.repeat(32) }],
    ]

    for (const [method, route, body] of routes) {
      for (const [status, headers] of cases) {
        const res = await sendHttp(port, method, route, { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers }, body)
        expect(res.status, `${method} ${route} with ${JSON.stringify(headers)}`).toBe(status)
      }
    }

    // Cookie auth and own VAULT_HEADER are accepted.
    const byCookie = await sendHttp(port, 'GET', base, { Cookie: `yuriful_token=${srv.vault.token}`, [VAULT_HEADER]: srv.key })
    expect(byCookie.status).toBe(200)
    // Nothing changed on disk.
    expect(readProposalFiles(srv.dir, srv.boardId)).toEqual(beforeFiles)
  })
})

// ---- B5: GET /api/boards/<file>/proposals --------------------------------------------------------

describe('B5: GET /api/boards/<file>/proposals filters pending vs all, oldest first, skips unreadable files untouched', () => {
  it('B5: defaults to pending, returns oldest first, moves decided proposals out of pending while keeping them in all', async () => {
    const srv = await start({ startClockMs: Date.UTC(2026, 11, 10, 10, 0, 0) })
    const r1 = await postDraft(srv, srv.boardFile, {
      reason: 'First proposal',
      changes: [{ kind: 'add-text', words: 'First' }, { kind: 'add-text', words: 'First B' }],
    }, { agent: 'Codex' })
    srv.advanceClock(5_000)
    const r2 = await postDraft(srv, srv.boardFile, {
      reason: 'Second proposal',
      changes: [{ kind: 'add-text', words: 'Second' }],
    }, { agent: 'Codex' })
    srv.advanceClock(5_000)
    const r3 = await postDraft(srv, srv.boardFile, {
      reason: 'Third proposal',
      changes: [{ kind: 'add-text', words: 'Third' }],
    }, { agent: 'Codex' })

    expect(r1.status).toBe(201)
    expect(r2.status).toBe(201)
    expect(r3.status).toBe(201)
    const p1 = r1.json?.proposal as Proposal
    const p2 = r2.json?.proposal as Proposal
    const p3 = r3.json?.proposal as Proposal

    // Initially all three are pending, oldest first.
    const defList = await getProposals(srv, srv.boardFile)
    expect(defList.status).toBe(200)
    expect((defList.json?.proposals as Proposal[]).map((p) => p.id)).toEqual([p1.id, p2.id, p3.id])

    const pendList = await getProposals(srv, srv.boardFile, 'pending')
    expect(pendList.status).toBe(200)
    expect((pendList.json?.proposals as Proposal[]).map((p) => p.id)).toEqual([p1.id, p2.id, p3.id])

    // Decide 1 of 2 items of p1 (still pending), and the only item of p2 (no longer pending).
    expect((await postOutcomes(srv, srv.boardFile, p1.id, [{ n: 1, state: 'accepted', made: 'm1' }])).status).toBe(200)
    expect((await postOutcomes(srv, srv.boardFile, p2.id, [{ n: 1, state: 'rejected' }])).status).toBe(200)

    const afterDefault = await getProposals(srv, srv.boardFile)
    expect((afterDefault.json?.proposals as Proposal[]).map((p) => p.id)).toEqual([p1.id, p3.id])

    const afterPending = await getProposals(srv, srv.boardFile, 'pending')
    expect((afterPending.json?.proposals as Proposal[]).map((p) => p.id)).toEqual([p1.id, p3.id])

    const afterAll = await getProposals(srv, srv.boardFile, 'all')
    expect((afterAll.json?.proposals as Proposal[]).map((p) => p.id)).toEqual([p1.id, p2.id, p3.id])

    // Invalid state parameter is refused.
    const badState = await getProposals(srv, srv.boardFile, 'bogus')
    expect(badState.status).toBe(400)
    expect(badState.json?.ok).toBe(false)
  })

  it('B5: unreadable proposal files are skipped and their exact bytes are untouched after listing and after outcomes on another proposal', async () => {
    const srv = await start()
    const created = await postDraft(srv, srv.boardFile, { reason: 'Valid one', changes: [{ kind: 'add-text', words: 'Good' }] }, { agent: 'Codex' })
    expect(created.status).toBe(201)
    const valid = created.json?.proposal as Proposal
    const dir = proposalsDirOf(srv.dir, srv.boardId)

    const badFiles: Array<[string, Buffer]> = [
      ['corrupt-json.json', Buffer.from('{not valid json\n', 'utf8')],
      ['wrong-version.json', Buffer.from(`${JSON.stringify({ ...valid, id: 'wrong-version', v: 2 })}\n`, 'utf8')],
      ['empty-items.json', Buffer.from(`${JSON.stringify({ ...valid, id: 'empty-items', items: [] })}\n`, 'utf8')],
      ['other-board.json', Buffer.from(`${JSON.stringify({ ...valid, id: 'other-board', board: 'some-other-board' })}\n`, 'utf8')],
    ]
    for (const [name, bytes] of badFiles) fs.writeFileSync(path.join(dir, name), bytes)

    const pend = await getProposals(srv, srv.boardFile, 'pending')
    expect(pend.status).toBe(200)
    expect((pend.json?.proposals as Proposal[]).map((p) => p.id)).toEqual([valid.id])

    const all = await getProposals(srv, srv.boardFile, 'all')
    expect(all.status).toBe(200)
    expect((all.json?.proposals as Proposal[]).map((p) => p.id)).toEqual([valid.id])

    // Record an outcome on the valid proposal.
    expect((await postOutcomes(srv, srv.boardFile, valid.id, [{ n: 1, state: 'accepted', made: 'new-1' }])).status).toBe(200)

    // Every bad file still exists with byte-for-byte identical contents.
    for (const [name, bytes] of badFiles) {
      const full = path.join(dir, name)
      expect(fs.existsSync(full), `${name} still exists`).toBe(true)
      expect(fs.readFileSync(full).equals(bytes), `${name} bytes unchanged`).toBe(true)
    }
  })
})

// ---- B6: POST /api/boards/<file>/proposals/<id>/outcomes -----------------------------------------

describe('B6: POST /api/boards/<file>/proposals/<id>/outcomes records decisions all-or-nothing', () => {
  it('B6: records accepted/rejected with server timestamp and made on accepted additions, persisting across parseProposal', async () => {
    const srv = await start({ startClockMs: Date.UTC(2026, 11, 10, 12, 0, 0) })
    const coverPath = path.join(srv.dir, 'assets', 'extra-ext01.png')
    fs.writeFileSync(coverPath, makePng(100, 80))

    const created = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Additions and edits',
        changes: [
          { kind: 'add-text', words: 'Card one' },
          { kind: 'add-frame', title: 'New spread', name: 'spread' },
          { kind: 'add-image', file: 'local.png' },
          { kind: 'add-text', words: 'Card two without made' },
          { kind: 'words', item: 'tx-front', words: 'Updated front' },
        ],
        images: { 'local.png': { asset: 'ext01', width: 100, height: 80 } },
      },
      { agent: 'Codex' },
    )
    expect(created.status).toBe(201)
    const p = created.json?.proposal as Proposal

    const t1 = srv.advanceClock(10_000)
    const step1 = await postOutcomes(srv, srv.boardFile, p.id, [
      { n: 1, state: 'accepted', made: 'rec-text-1' },
      { n: 2, state: 'accepted', made: 'rec-frame-1' },
    ])
    expect(step1.status).toBe(200)
    expect(step1.json?.ok).toBe(true)
    const pAfter1 = step1.json?.proposal as Proposal
    expect(pAfter1.items[0]!.outcome).toEqual({ state: 'accepted', at: t1, made: 'rec-text-1' })
    expect(pAfter1.items[1]!.outcome).toEqual({ state: 'accepted', at: t1, made: 'rec-frame-1' })
    expect(pAfter1.items[2]!.outcome).toBeUndefined()
    expect(pAfter1.items[3]!.outcome).toBeUndefined()
    expect(pAfter1.items[4]!.outcome).toBeUndefined()

    const t2 = srv.advanceClock(15_000)
    const step2 = await postOutcomes(srv, srv.boardFile, p.id, [
      { n: 3, state: 'accepted', made: 'rec-img-1' },
      { n: 4, state: 'accepted' },
      { n: 5, state: 'rejected' },
    ])
    expect(step2.status).toBe(200)
    const pAfter2 = step2.json?.proposal as Proposal
    expect(pAfter2.items[2]!.outcome).toEqual({ state: 'accepted', at: t2, made: 'rec-img-1' })
    expect(pAfter2.items[3]!.outcome).toEqual({ state: 'accepted', at: t2 })
    expect(pAfter2.items[4]!.outcome).toEqual({ state: 'rejected', at: t2 })

    // Re-read from disk with parseProposal.
    const stored = readProposalFiles(srv.dir, srv.boardId)
    expect(stored).toHaveLength(1)
    expect(stored[0]!.parsed).toEqual(pAfter2)
  })

  it('B6: refuses every invalid entry alone and mixed with valid entries, across undecided, partially decided and fully decided proposals, changing nothing', async () => {
    const srv = await start({ startClockMs: Date.UTC(2026, 11, 10, 12, 0, 0) })
    const created = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Outcome refusal matrix',
        changes: [
          { kind: 'add-text', words: 'Addition 1' },
          { kind: 'add-frame', title: 'Frame 2' },
          { kind: 'words', item: 'tx-front', words: 'Reword 3' },
          { kind: 'move', items: ['tx-loose'], place: { in: 'Sleeves' } },
          { kind: 'resize', item: 'f-notes', width: 500 },
          { kind: 'caption', image: 'im-cover', words: 'New cap' },
          { kind: 'add-wire', from: 'f-sleeves', to: 'f-notes' },
          { kind: 'delete', item: 'nt-pressing' },
        ],
      },
      { agent: 'Codex' },
    )
    expect(created.status).toBe(201)
    const p = created.json?.proposal as Proposal
    const filePath = path.join(proposalsDirOf(srv.dir, srv.boardId), `${p.id}.json`)
    const snapshot = () => fs.readFileSync(filePath, 'utf8')

    // Unknown proposal id -> 404.
    expect((await postOutcomes(srv, srv.boardFile, 'no-such-proposal', [{ n: 1, state: 'accepted' }])).status).toBe(404)

    // Bad request shapes -> 400.
    for (const badBody of ['not json', {}, { outcomes: 'nope' }, { outcomes: [] }]) {
      const res = await apiRequest(srv, 'POST', `/api/boards/${encodeURIComponent(srv.boardFile)}/proposals/${p.id}/outcomes`, badBody)
      expect(res.status, `bad body ${JSON.stringify(badBody)}`).toBe(400)
    }

    // 1. State: NONE decided. Test each invalid entry alone, and mixed with a valid item (n: 1).
    const beforeNone = snapshot()
    const badEntriesNone: Array<[string, unknown]> = [
      ['n=0', { n: 0, state: 'accepted' }],
      ['n=99', { n: 99, state: 'accepted' }],
      ['n=-1', { n: -1, state: 'rejected' }],
      ['n=1.5', { n: 1.5, state: 'accepted' }],
      ['n="1"', { n: '1', state: 'accepted' }],
      ['state=pending', { n: 2, state: 'pending' }],
      ['state=out-of-date', { n: 2, state: 'out-of-date' }],
      ['state=""', { n: 2, state: '' }],
      ['made on rejected add-text', { n: 1, state: 'rejected', made: 'm1' }],
      ['made on rejected add-frame', { n: 2, state: 'rejected', made: 'm2' }],
      ['made on accepted words', { n: 3, state: 'accepted', made: 'm3' }],
      ['made on accepted move', { n: 4, state: 'accepted', made: 'm4' }],
      ['made on accepted resize', { n: 5, state: 'accepted', made: 'm5' }],
      ['made on accepted caption', { n: 6, state: 'accepted', made: 'm6' }],
      ['made on accepted add-wire', { n: 7, state: 'accepted', made: 'm7' }],
      ['made on accepted delete', { n: 8, state: 'accepted', made: 'm8' }],
      ['empty made on accepted add-text', { n: 1, state: 'accepted', made: '' }],
      ['non-string made', { n: 1, state: 'accepted', made: 123 }],
      ['P2 rejection reason disallowed', { n: 3, state: 'rejected', reason: 'not needed' }],
    ]

    for (const [label, entry] of badEntriesNone) {
      // Alone
      const alone = await postOutcomes(srv, srv.boardFile, p.id, [entry])
      expect(alone.status, `alone ${label}`).toBe(422)
      expect(alone.json).toMatchObject({ ok: false, error: 'invalid-outcomes' })
      expect((alone.json?.refusals as string[]).length, `alone ${label} refusals`).toBeGreaterThanOrEqual(1)
      expect(snapshot(), `alone ${label} unchanged`).toBe(beforeNone)

      // Mixed with a valid decision on another item (n: 2 unless entry uses n: 2, then n: 1)
      const otherN = (entry as { n?: unknown }).n === 1 ? 2 : 1
      const mixed = await postOutcomes(srv, srv.boardFile, p.id, [{ n: otherN, state: 'accepted' }, entry])
      expect(mixed.status, `mixed ${label}`).toBe(422)
      expect((mixed.json?.refusals as string[]).length, `mixed ${label} refusals`).toBeGreaterThanOrEqual(1)
      expect(snapshot(), `mixed ${label} unchanged`).toBe(beforeNone)
    }

    // Duplicate n in one batch -> refused, nothing changed.
    const dup = await postOutcomes(srv, srv.boardFile, p.id, [
      { n: 1, state: 'accepted' },
      { n: 1, state: 'rejected' },
    ])
    expect(dup.status).toBe(422)
    expect(snapshot()).toBe(beforeNone)

    // Multiple bad entries in one call -> one sentence per bad entry, valid item untouched.
    const multiBad = await postOutcomes(srv, srv.boardFile, p.id, [
      { n: 1, state: 'accepted' },
      { n: 99, state: 'accepted' },
      { n: 2, state: 'maybe' },
      { n: 3, state: 'accepted', made: 'illegal' },
    ])
    expect(multiBad.status).toBe(422)
    const multiRefusals = multiBad.json?.refusals as string[]
    expect(multiRefusals).toHaveLength(3)
    for (const sentence of multiRefusals) expectSentence(sentence, 'multiBad refusal')
    expect(snapshot()).toBe(beforeNone)

    // 2. State: SOME decided (decide items 1 accepted and 2 rejected).
    expect((await postOutcomes(srv, srv.boardFile, p.id, [
      { n: 1, state: 'accepted', made: 'rec-1' },
      { n: 2, state: 'rejected' },
    ])).status).toBe(200)
    const beforeSome = snapshot()

    for (const [label, batch] of [
      ['re-accept accepted item alone', [{ n: 1, state: 'accepted' }]],
      ['flip accepted to rejected alone', [{ n: 1, state: 'rejected' }]],
      ['re-reject rejected item alone', [{ n: 2, state: 'rejected' }]],
      ['flip rejected to accepted alone', [{ n: 2, state: 'accepted' }]],
      ['undecided item mixed with already accepted item', [{ n: 3, state: 'accepted' }, { n: 1, state: 'rejected' }]],
      ['undecided item mixed with already rejected item', [{ n: 3, state: 'rejected' }, { n: 2, state: 'accepted' }]],
      ['both already decided items mixed with undecided', [{ n: 4, state: 'accepted' }, { n: 1, state: 'accepted' }, { n: 2, state: 'rejected' }]],
    ] as const) {
      const res = await postOutcomes(srv, srv.boardFile, p.id, batch)
      expect(res.status, label).toBe(422)
      expect(res.json).toMatchObject({ ok: false, error: 'invalid-outcomes' })
      expect((res.json?.refusals as string[]).length, `${label} refusals`).toBeGreaterThanOrEqual(1)
      expect(snapshot(), `${label} unchanged`).toBe(beforeSome)
    }

    // 3. State: ALL decided.
    expect((await postOutcomes(srv, srv.boardFile, p.id, [
      { n: 3, state: 'accepted' },
      { n: 4, state: 'rejected' },
      { n: 5, state: 'accepted' },
      { n: 6, state: 'rejected' },
      { n: 7, state: 'accepted' },
      { n: 8, state: 'rejected' },
    ])).status).toBe(200)
    const beforeAll = snapshot()

    const retryAll = await postOutcomes(srv, srv.boardFile, p.id, [
      { n: 1, state: 'accepted' },
      { n: 8, state: 'accepted' },
    ])
    expect(retryAll.status).toBe(422)
    expect((retryAll.json?.refusals as string[])).toHaveLength(2)
    expect(snapshot()).toBe(beforeAll)
  })
})

// ---- B7: A proposal changes nothing --------------------------------------------------------------

describe('B7: posting, listing and recording outcomes never change the board, its revision, its history or its row time', () => {
  it('B7: board bytes, rev, history, reading .md file and row changed time are identical throughout', async () => {
    const srv = await start({ startClockMs: Date.UTC(2026, 11, 10, 12, 0, 0) })
    const boardPath = path.join(srv.dir, 'boards', srv.boardFile)
    const mdPath = path.join(srv.dir, 'boards', srv.boardFile.replace(/\.board\.jsonl$/, '.md'))

    const beforeBytes = fs.readFileSync(boardPath)
    const beforeMd = fs.readFileSync(mdPath)
    const beforeMtime = fs.statSync(boardPath).mtimeMs
    const beforeLoad = await apiRequest(srv, 'GET', `/api/boards/${encodeURIComponent(srv.boardFile)}`)
    const beforeHistory = await srv.vault.history(srv.boardFile)
    const beforeList = (await apiRequest(srv, 'GET', '/api/boards')).json as unknown as BoardList
    const beforeChanged = beforeList.boards.find((b) => b.file === srv.boardFile)!.changed

    // Advance clock before every proposal step so any accidental rewrite would also shift mtime / changed.
    srv.advanceClock(60_000)
    const created = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Suggested edits',
        changes: [
          { kind: 'add-text', words: 'Never lands on board without accept' },
          { kind: 'words', item: 'tx-front', words: 'Proposed words' },
        ],
      },
      { agent: 'Codex' },
    )
    expect(created.status).toBe(201)
    const id = (created.json?.proposal as Proposal).id

    srv.advanceClock(60_000)
    expect((await getProposals(srv, srv.boardFile, 'pending')).status).toBe(200)
    expect((await getProposals(srv, srv.boardFile, 'all')).status).toBe(200)

    srv.advanceClock(60_000)
    expect((await postOutcomes(srv, srv.boardFile, id, [
      { n: 1, state: 'accepted', made: 'rec-1' },
      { n: 2, state: 'rejected' },
    ])).status).toBe(200)

    const afterLoad = await apiRequest(srv, 'GET', `/api/boards/${encodeURIComponent(srv.boardFile)}`)
    const afterHistory = await srv.vault.history(srv.boardFile)
    const afterList = (await apiRequest(srv, 'GET', '/api/boards')).json as unknown as BoardList
    const afterChanged = afterList.boards.find((b) => b.file === srv.boardFile)!.changed

    expect(fs.readFileSync(boardPath).equals(beforeBytes)).toBe(true)
    expect(fs.readFileSync(mdPath).equals(beforeMd)).toBe(true)
    expect(fs.statSync(boardPath).mtimeMs).toBe(beforeMtime)
    expect(afterLoad.json).toEqual(beforeLoad.json)
    expect(afterHistory).toEqual(beforeHistory)
    expect(afterChanged).toBe(beforeChanged)
  })
})

// ---- B8: Proposals belong to the board's id ------------------------------------------------------

describe('B8: proposals follow the board id across renames and stay isolated from other boards', () => {
  it('B8: after renaming the board, proposals list and accept outcomes under the new file name; a second board never sees them', async () => {
    const srv = await start({ withSecondBoard: true })
    const secondFile = srv.secondFile!

    const created = await postDraft(
      srv,
      srv.boardFile,
      { reason: 'Before rename', changes: [{ kind: 'add-text', words: 'Follows board id' }] },
      { agent: 'Codex' },
    )
    expect(created.status).toBe(201)
    const p = created.json?.proposal as Proposal

    // Second board never lists Studio's proposals.
    expect((await getProposals(srv, secondFile, 'all')).json).toEqual({ ok: true, proposals: [], images: [] })

    // Rename Studio -> Renamed Studio.
    const renamed = await apiRequest(srv, 'POST', `/api/boards/${encodeURIComponent(srv.boardFile)}/rename`, {
      id: srv.boardId,
      title: 'Renamed Studio',
    })
    expect(renamed.status).toBe(200)
    const newFile = renamed.json?.file as string
    expect(newFile).toBe('Renamed Studio.board.jsonl')

    // Listed under the new file name; old file name is 404.
    const listed = await getProposals(srv, newFile, 'pending')
    expect(listed.status).toBe(200)
    expect((listed.json?.proposals as Proposal[]).map((x) => x.id)).toEqual([p.id])
    expect((await getProposals(srv, srv.boardFile, 'all')).status).toBe(404)

    // Outcomes work under the new file name.
    const decided = await postOutcomes(srv, newFile, p.id, [{ n: 1, state: 'accepted', made: 'rec-renamed' }])
    expect(decided.status).toBe(200)

    // Second board still sees nothing.
    expect((await getProposals(srv, secondFile, 'all')).json).toEqual({ ok: true, proposals: [], images: [] })
  })
})

// ---- B9: Live link announcements -----------------------------------------------------------------

describe('B9: live link announces { type: "proposals", boardFile } and nothing else on changes, never on refusals', () => {
  it('B9: arrival and recorded outcomes notify every connected tab with only type and boardFile; refusals and GET notify nothing', async () => {
    const srv = await start({ withSecondBoard: true })
    const tabA = await openTab(srv, srv.boardFile, 'tab-a')
    const tabB = await openTab(srv, srv.secondFile!, 'tab-b')

    // Wait for initial 'agents' greeting on both tabs.
    await tabA.next((m) => m.type === 'agents')
    await tabB.next((m) => m.type === 'agents')

    // 1. Valid proposal arrives -> both tabs hear exact { type: 'proposals', boardFile }.
    const created = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Secret reason words that must not travel over live link',
        changes: [{ kind: 'add-text', words: 'Secret card text' }],
      },
      { agent: 'Codex' },
    )
    expect(created.status).toBe(201)
    const id = (created.json?.proposal as Proposal).id

    const msgA1 = await tabA.next((m) => m.type === 'proposals')
    const msgB1 = await tabB.next((m) => m.type === 'proposals')
    expect(msgA1).toEqual({ type: 'proposals', boardFile: srv.boardFile })
    expect(msgB1).toEqual({ type: 'proposals', boardFile: srv.boardFile })
    expect(Object.keys(msgA1).sort()).toEqual(['boardFile', 'type'])
    expect(Object.keys(msgB1).sort()).toEqual(['boardFile', 'type'])

    // 2. Recording an outcome -> both tabs hear exact { type: 'proposals', boardFile }.
    expect((await postOutcomes(srv, srv.boardFile, id, [{ n: 1, state: 'rejected' }])).status).toBe(200)
    const msgA2 = await tabA.next((m) => m.type === 'proposals')
    const msgB2 = await tabB.next((m) => m.type === 'proposals')
    expect(msgA2).toEqual({ type: 'proposals', boardFile: srv.boardFile })
    expect(msgB2).toEqual({ type: 'proposals', boardFile: srv.boardFile })

    // 3. Refused draft, refused outcome, bad reason, and GET -> no further proposals messages.
    const countBefore = (m: LiveServerMessage[]) => m.filter((x) => x.type === 'proposals').length
    const aBefore = countBefore(tabA.messages)
    const bBefore = countBefore(tabB.messages)

    expect((await postDraft(srv, srv.boardFile, { reason: 'Bad', changes: [{ kind: 'delete', item: 'f-sleeves' }] }, { agent: 'Codex' })).status).toBe(422)
    expect((await postDraft(srv, srv.boardFile, { reason: '', changes: [{ kind: 'add-text', words: 'No' }] }, { agent: 'Codex' })).status).toBe(400)
    expect((await postOutcomes(srv, srv.boardFile, id, [{ n: 1, state: 'accepted' }])).status).toBe(422)
    expect((await getProposals(srv, srv.boardFile, 'all')).status).toBe(200)

    await pause(200)
    expect(countBefore(tabA.messages)).toBe(aBefore)
    expect(countBefore(tabB.messages)).toBe(bBefore)
  })
})

// ---- B10: GET /api/boards pending count ----------------------------------------------------------

describe('B10: GET /api/boards rows carry pending count', () => {
  it('B10: starts at 0, increments per pending proposal, ignores unreadable proposal files, drops only when the last item of a proposal is decided', async () => {
    const srv = await start({ withSecondBoard: true })
    const secondFile = srv.secondFile!
    // Also place an unreadable board file in boards/ to ensure listing handles it with pending: 0.
    fs.writeFileSync(path.join(srv.dir, 'boards', 'Broken.board.jsonl'), 'not json\n', 'utf8')

    const pendingMap = async () => {
      const res = await apiRequest(srv, 'GET', '/api/boards')
      expect(res.status).toBe(200)
      const list = res.json as unknown as BoardList
      return Object.fromEntries(list.boards.map((b) => [b.file, b.pending]))
    }

    expect(await pendingMap()).toEqual({ [srv.boardFile]: 0, [secondFile]: 0, 'Broken.board.jsonl': 0 })

    // Proposal 1 (2 items) and Proposal 2 (1 item) on Studio.
    const r1 = await postDraft(srv, srv.boardFile, {
      reason: 'Two items',
      changes: [{ kind: 'add-text', words: 'A' }, { kind: 'add-text', words: 'B' }],
    }, { agent: 'Codex' })
    const p1 = r1.json?.proposal as Proposal
    expect(await pendingMap()).toEqual({ [srv.boardFile]: 1, [secondFile]: 0, 'Broken.board.jsonl': 0 })

    const r2 = await postDraft(srv, srv.boardFile, {
      reason: 'One item',
      changes: [{ kind: 'add-text', words: 'C' }],
    }, { agent: 'Codex' })
    const p2 = r2.json?.proposal as Proposal

    // Drop a corrupt proposal file in Studio's proposals folder: must not be counted.
    fs.writeFileSync(path.join(proposalsDirOf(srv.dir, srv.boardId), 'broken.json'), '{bad', 'utf8')
    expect(await pendingMap()).toEqual({ [srv.boardFile]: 2, [secondFile]: 0, 'Broken.board.jsonl': 0 })

    // Decide 1 of 2 items of p1 -> still 2 pending proposals!
    expect((await postOutcomes(srv, srv.boardFile, p1.id, [{ n: 1, state: 'accepted', made: 'm1' }])).status).toBe(200)
    expect(await pendingMap()).toEqual({ [srv.boardFile]: 2, [secondFile]: 0, 'Broken.board.jsonl': 0 })

    // Decide the 2nd (last) item of p1 -> drops to 1.
    expect((await postOutcomes(srv, srv.boardFile, p1.id, [{ n: 2, state: 'rejected' }])).status).toBe(200)
    expect(await pendingMap()).toEqual({ [srv.boardFile]: 1, [secondFile]: 0, 'Broken.board.jsonl': 0 })

    // Decide the only item of p2 -> drops to 0.
    expect((await postOutcomes(srv, srv.boardFile, p2.id, [{ n: 1, state: 'rejected' }])).status).toBe(200)
    expect(await pendingMap()).toEqual({ [srv.boardFile]: 0, [secondFile]: 0, 'Broken.board.jsonl': 0 })
  })
})

// ---- A board whose proposals cannot be listed never stops the folder from opening ----------------

describe('A board whose place for proposals cannot be listed: the Boards list still answers, and only that board has none', () => {
  it('with a file standing where one board’s proposals folder should be, every route answers without a 500', async () => {
    const srv = await start({ withSecondBoard: true })
    const secondFile = srv.secondFile!
    const other = await postDraft(srv, secondFile, { reason: 'On the second board', changes: [{ kind: 'add-text', words: 'Second' }] }, { agent: 'Codex' })
    expect(other.status).toBe(201)
    const blocked = proposalsDirOf(srv.dir, srv.boardId)
    fs.mkdirSync(path.dirname(blocked), { recursive: true })
    fs.writeFileSync(blocked, 'not a folder\n', 'utf8')

    const boards = await apiRequest(srv, 'GET', '/api/boards')
    expect(boards.status).toBe(200)
    const rows = (boards.json as unknown as BoardList).boards
    expect(Object.fromEntries(rows.map((b) => [b.file, b.pending]))).toEqual({ [srv.boardFile]: 0, [secondFile]: 1 })

    for (const state of ['pending', 'all']) {
      const listed = await getProposals(srv, srv.boardFile, state)
      expect(listed.status, state).toBe(200)
      expect(listed.json, state).toEqual({ ok: true, proposals: [], images: [] })
    }
    const otherListed = await getProposals(srv, secondFile, 'all')
    expect(otherListed.status).toBe(200)
    expect((otherListed.json?.proposals as Proposal[]).map((p) => p.id)).toEqual([(other.json?.proposal as Proposal).id])

    // A draft or an outcome for that board is refused as a folder that cannot be written is.
    const draft = await postDraft(srv, srv.boardFile, { reason: 'Blocked', changes: [{ kind: 'add-text', words: 'Nope' }] }, { agent: 'Codex' })
    expect(draft.status).toBe(507)
    expect(draft.json).toMatchObject({ ok: false, error: 'cannot-write' })
    const outcome = await postOutcomes(srv, srv.boardFile, 'some-proposal', [{ n: 1, state: 'rejected' }])
    expect(outcome.status).toBe(507)
    expect(outcome.json).toMatchObject({ ok: false, error: 'cannot-write' })
    expect(fs.readFileSync(blocked, 'utf8')).toBe('not a folder\n')
  })
})

// ---- B20 (route): missing note words refusal -----------------------------------------------------

describe('B20 (route): proposing to change the words of a missing note is refused with the P12 sentence', () => {
  it('B20: POST /api/boards/<file>/proposals refuses words on a missing note with "<file> is missing, so its words cannot be changed." and writes nothing', async () => {
    const srv = await start()
    const tab = await openTab(srv, srv.boardFile)
    await tab.next((m) => m.type === 'agents')

    const res = await postDraft(
      srv,
      srv.boardFile,
      {
        reason: 'Edit missing note',
        changes: [{ kind: 'words', item: 'nt-missing', words: 'Cannot write this' }],
      },
      { agent: 'Codex' },
    )
    expect(res.status).toBe(422)
    expect(res.json).toEqual({
      ok: false,
      error: 'invalid-draft',
      refusals: [`Change 1: ${MISSING_NOTE_FILE} is missing, so its words cannot be changed.`],
    })
    expect(readProposalFiles(srv.dir, srv.boardId)).toEqual([])
    await pause(150)
    expect(tab.messages.filter((m) => m.type === 'proposals')).toEqual([])
  })
})
