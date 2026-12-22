// @vitest-environment node
/// <reference types="node" />
/**
 * Rules of the live link (agent canvas, Slice 6 plan, rules L8, L9 and L11; spec rules 28, 31 and 85,
 * section 7.1 V1): `/api/live` as a WebSocket for open tabs and connected agents, under rule 28 before
 * any socket is accepted; `GET /api/live/context` and `POST /api/live/picture` answered from the open
 * tabs and never guessed; `findRunningVault`, which only reads. And the agent tools' own link: the MCP
 * server connects as an agent named by its client, and answers `read_picture` with an image.
 *
 * Every test runs a real vault on a real port in this process, with real sockets, and removes its
 * folder afterwards.
 */
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import WebSocket from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { LiveContext, LiveServerMessage } from '../src/persistence/vaultApi.ts'
import { createVaultHandler, tokenCookie, vaultKey } from './handler.ts'
import { agentName, createLiveHub } from './liveHub.ts'
import type { LiveHub } from './liveHub.ts'
import { findRunningVault } from './local.ts'
import { isRecord, startMcpServer } from './mcp.testkit.ts'
import type { McpProcess } from './mcp.testkit.ts'
import { snapshotFolderWithMtimes } from './readingCommand.testkit.ts'
import { removeDir, tempDir } from './testing.ts'
import { Vault } from './vault.ts'

interface Live {
  dir: string
  vault: Vault
  hub: LiveHub
  port: number
  key: string
  close(): Promise<void>
}

const running: Live[] = []
const mcps: McpProcess[] = []
const sockets: WebSocket[] = []

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  for (const m of mcps.splice(0)) await m.kill()
  for (const live of running.splice(0)) await live.close()
})

async function startLive(renderTimeoutMs = 10_000): Promise<Live> {
  const dir = tempDir('yuriful-live-')
  const vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 200 })
  const key = vaultKey(vault.folder, vault.token)
  const hub = createLiveHub({ token: vault.token, key, renderTimeoutMs })
  const handler = createVaultHandler(vault, undefined, hub)
  const server = http.createServer((req, res) => handler(req, res))
  server.on('upgrade', (req, socket, head) => {
    if (!hub.upgrade(req, socket, head)) socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  vault.announce(port)
  const live: Live = {
    dir,
    vault,
    hub,
    port,
    key,
    close: async () => {
      hub.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      vault.close()
      removeDir(dir)
    },
  }
  running.push(live)
  return live
}

interface Client {
  ws: WebSocket
  messages: LiveServerMessage[]
  /** The next message after the last one `next` gave (already received or still to come) that passes `test`. */
  next(test: (m: LiveServerMessage) => boolean, timeoutMs?: number): Promise<LiveServerMessage>
  send(message: unknown): void
  closed: Promise<void>
}

function connect(live: Live, query: string, headers: Record<string, string> = { Authorization: `Bearer ${live.vault.token}` }): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${live.port}/api/live?${query}`, { headers })
    sockets.push(ws)
    const messages: LiveServerMessage[] = []
    let cursor = 0
    const waiters: Array<() => void> = []
    ws.on('message', (data) => {
      messages.push(JSON.parse(String(data)) as LiveServerMessage)
      for (const w of waiters.splice(0)) w()
    })
    const closed = new Promise<void>((done) => ws.once('close', () => done()))
    ws.once('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)))
    ws.once('error', (e) => reject(e))
    ws.once('open', () =>
      resolve({
        ws,
        messages,
        closed,
        send: (m) => ws.send(JSON.stringify(m)),
        next: (test, timeoutMs = 3000) =>
          new Promise((done, fail) => {
            const look = () => {
              for (; cursor < messages.length; cursor++) {
                if (test(messages[cursor]!)) {
                  clearTimeout(timer)
                  return done(messages[cursor++]!)
                }
              }
              waiters.push(look)
            }
            const timer = setTimeout(() => fail(new Error('no such message')), timeoutMs)
            look()
          }),
      }),
    )
  })
}

/** The status a refused upgrade answers with. */
function refusedWith(live: Live, query: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${live.port}/api/live?${query}`, { headers })
    sockets.push(ws)
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
    ws.once('open', () => reject(new Error('the upgrade was accepted')))
    ws.once('error', () => {
      /* the refusal closes the socket after its answer */
    })
  })
}

function request(live: Live, method: string, target: string, headers: Record<string, string> = {}, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = http.request(
      {
        host: '127.0.0.1',
        port: live.port,
        path: target,
        method,
        headers: { Authorization: `Bearer ${live.vault.token}`, ...headers, ...(data && { 'Content-Type': 'application/json', 'Content-Length': String(data.length) }) },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown> }))
      },
    )
    req.on('error', reject)
    req.end(data)
  })
}

const contextOf = (boardFile: string, over: Partial<LiveContext> = {}): LiveContext & { type: 'context' } => ({
  type: 'context',
  boardFile,
  boardId: `id-${boardFile}`,
  selectedIds: ['t1'],
  visibleIds: ['f1', 't1'],
  viewport: { zoom: 1, panX: 0, panY: 0 },
  canvasSize: { width: 800, height: 600 },
  active: true,
  at: Date.now(),
  ...over,
})

const tabQuery = (board: string, tabId: string) => `role=tab&board=${encodeURIComponent(board)}&tabId=${tabId}`

/** Waits until the hub has taken the tab's context (messages from a socket arrive in order, after its open). */
async function contextTaken(live: Live, boardFile: string) {
  for (let i = 0; i < 100; i++) {
    const answer = live.hub.context()
    if (answer.ok && answer.context.boardFile === boardFile) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('the hub never took the context')
}

describe('L8, rule 28: the live link is refused before any socket is accepted', () => {
  it('without the token, from another page, at another address, or for another folder: refused with the status, nothing connects', async () => {
    const live = await startLive()
    const token = live.vault.token
    expect(await refusedWith(live, tabQuery('A.board.jsonl', 't'), {})).toBe(401)
    expect(await refusedWith(live, tabQuery('A.board.jsonl', 't'), { Authorization: 'Bearer nope' })).toBe(401)
    expect(await refusedWith(live, 'role=agent&name=Codex', { Authorization: `Bearer ${token}`, Origin: 'https://evil.example' })).toBe(403)
    expect(await refusedWith(live, 'role=agent&name=Codex', { Authorization: `Bearer ${token}`, Host: `evil.example:${live.port}` })).toBe(403)
    expect(await refusedWith(live, 'role=agent&name=Codex', { Authorization: `Bearer ${token}`, 'Sec-Fetch-Site': 'cross-site' })).toBe(403)
    expect(await refusedWith(live, `${tabQuery('A.board.jsonl', 't')}&vault=0123456789abcdef0123456789abcdef`, { Authorization: `Bearer ${token}` })).toBe(409)
    expect(await refusedWith(live, 'role=painter', { Authorization: `Bearer ${token}` })).toBe(400)
    expect(await refusedWith(live, 'role=tab&tabId=t', { Authorization: `Bearer ${token}` })).toBe(400)
    expect(live.hub.agents()).toEqual([])
    expect(live.hub.context()).toEqual({ ok: false, reason: 'no-tab' })
  })

  it('the page’s own cookie, a bearer token, and this folder’s key are each let in', async () => {
    const live = await startLive()
    const origin = `http://127.0.0.1:${live.port}`
    const byCookie = await connect(live, `${tabQuery('A.board.jsonl', 'a')}&vault=${live.key}`, { Cookie: tokenCookie(live.vault.token).split(';')[0]!, Origin: origin })
    expect(byCookie.ws.readyState).toBe(WebSocket.OPEN)
    const byBearer = await connect(live, 'role=agent&name=Codex')
    expect(byBearer.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('the two routes answer only under rule 28 too', async () => {
    const live = await startLive()
    expect((await request(live, 'GET', '/api/live/context', { Authorization: '' })).status).toBe(401)
    expect((await request(live, 'POST', '/api/live/picture', { Authorization: '' }, { target: 'viewport' })).status).toBe(401)
    expect((await request(live, 'GET', '/api/live/context', { Origin: 'https://evil.example' })).status).toBe(403)
  })
})

describe('L8, V1: connected agents are told to every open tab', () => {
  it('a tab hears the agents as it connects, as each agent connects, and as each disconnects', async () => {
    const live = await startLive()
    const tab = await connect(live, tabQuery('A.board.jsonl', 'a'))
    await tab.next((m) => m.type === 'agents' && m.agents.length === 0)
    const codex = await connect(live, 'role=agent&name=Codex')
    const one = await tab.next((m) => m.type === 'agents' && m.agents.length === 1)
    expect(one.type === 'agents' && one.agents.map((a) => a.name)).toEqual(['Codex'])
    const claude = await connect(live, `role=agent&name=${encodeURIComponent('Claude Code')}`)
    await tab.next((m) => m.type === 'agents' && m.agents.length === 2)
    expect(live.hub.agents().map((a) => a.name)).toEqual(['Codex', 'Claude Code'])

    // A second tab, opened later, hears who is already connected.
    const late = await connect(live, tabQuery('B.board.jsonl', 'b'))
    const told = await late.next((m) => m.type === 'agents')
    expect(told.type === 'agents' && told.agents.map((a) => a.name)).toEqual(['Codex', 'Claude Code'])

    codex.ws.close()
    const after = await tab.next((m) => m.type === 'agents' && m.agents.length === 1 && m.agents[0]!.name === 'Claude Code')
    expect(after.type).toBe('agents')
    claude.ws.terminate() // gone without a goodbye, as a killed process
    await tab.next((m) => m.type === 'agents' && m.agents.length === 0)
    expect(live.hub.agents()).toEqual([])
  })

  it('an agent’s name is trimmed, cleaned of control characters, kept short, and "Agent" when there is none', () => {
    expect(agentName('  Codex  ')).toBe('Codex')
    expect(agentName('Claude\u0000 Code\n')).toBe('Claude Code')
    expect(agentName('')).toBe('Agent')
    expect(agentName('   ')).toBe('Agent')
    expect(agentName(undefined)).toBe('Agent')
    expect(agentName(42)).toBe('Agent')
    expect(agentName('x'.repeat(200)).length).toBeLessThanOrEqual(40)
  })
})

describe('L11, spec rule 31: live context comes from the open tab and is never guessed', () => {
  it('no tab, a tab that has told nothing yet, and a tab that has gone: no-tab; a tab that told its context: that context', async () => {
    const live = await startLive()
    expect(await request(live, 'GET', '/api/live/context')).toEqual({ status: 200, json: { ok: false, reason: 'no-tab' } })
    const tab = await connect(live, tabQuery('A.board.jsonl', 'a'))
    expect((await request(live, 'GET', '/api/live/context')).json).toEqual({ ok: false, reason: 'no-tab' })
    const sent = contextOf('A.board.jsonl')
    tab.send(sent)
    await contextTaken(live, 'A.board.jsonl')
    const answer = await request(live, 'GET', '/api/live/context')
    expect(answer.status).toBe(200)
    const expected: Record<string, unknown> = { ...sent }
    delete expected.type
    expect(answer.json).toEqual({ ok: true, context: expected })

    tab.ws.close()
    await tab.closed
    for (let i = 0; i < 100 && live.hub.context().ok; i++) await new Promise((r) => setTimeout(r, 10))
    expect((await request(live, 'GET', '/api/live/context')).json).toEqual({ ok: false, reason: 'no-tab' })
  })

  it('of two tabs, the one used most recently answers, even when no window has the focus now', async () => {
    const live = await startLive()
    const a = await connect(live, tabQuery('A.board.jsonl', 'a'))
    const b = await connect(live, tabQuery('B.board.jsonl', 'b'))
    a.send(contextOf('A.board.jsonl', { active: true }))
    await contextTaken(live, 'A.board.jsonl')
    b.send(contextOf('B.board.jsonl', { active: true }))
    await contextTaken(live, 'B.board.jsonl')
    // A loses the focus and then changes its selection; B, used last, still answers.
    a.send(contextOf('A.board.jsonl', { active: false, selectedIds: ['x'] }))
    b.send(contextOf('B.board.jsonl', { active: false }))
    await new Promise((r) => setTimeout(r, 50))
    expect(live.hub.context()).toMatchObject({ ok: true, context: { boardFile: 'B.board.jsonl' } })
    a.send(contextOf('A.board.jsonl', { active: true }))
    await contextTaken(live, 'A.board.jsonl')
    expect(live.hub.context()).toMatchObject({ ok: true, context: { boardFile: 'A.board.jsonl', active: true } })
  })

  it('a malformed message from a tab is ignored and changes nothing', async () => {
    const live = await startLive()
    const tab = await connect(live, tabQuery('A.board.jsonl', 'a'))
    tab.ws.send('not json')
    tab.send({ type: 'context', boardFile: 'A.board.jsonl' })
    tab.send({ ...contextOf('A.board.jsonl'), selectedIds: 'all' })
    await new Promise((r) => setTimeout(r, 50))
    expect(live.hub.context()).toEqual({ ok: false, reason: 'no-tab' })
    expect(tab.ws.readyState).toBe(WebSocket.OPEN)
  })
})

describe('V1: the header pulses when an agent reads live context or takes a picture', () => {
  it('a named agent reading context or asking for a picture pulses every tab; a request without a name does not', async () => {
    const live = await startLive(2000)
    const tab = await connect(live, tabQuery('A.board.jsonl', 'a'))
    const other = await connect(live, tabQuery('B.board.jsonl', 'b'))
    tab.send(contextOf('A.board.jsonl'))
    await contextTaken(live, 'A.board.jsonl')
    await request(live, 'GET', '/api/live/context')
    await request(live, 'GET', '/api/live/context', { 'X-Yuriful-Agent': 'Codex' })
    const pulse = await other.next((m) => m.type === 'pulse')
    expect(pulse).toMatchObject({ type: 'pulse', agent: 'Codex', what: 'context' })
    expect(tab.messages.filter((m) => m.type === 'pulse')).toHaveLength(1)

    tab.ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as LiveServerMessage
      if (m.type === 'render-request') tab.send({ type: 'render-response', requestId: m.requestId, ok: false, error: 'Nothing is selected.' })
    })
    await request(live, 'POST', '/api/live/picture', { 'X-Yuriful-Agent': 'Claude Code' }, { target: 'selection' })
    expect(await other.next((m) => m.type === 'pulse' && m.what === 'picture')).toMatchObject({ agent: 'Claude Code' })
  })
})

describe('L11: a picture is drawn by a tab that has the board open', () => {
  it('goes to the tab of the board asked for, carries the target, labels and width, and gives back what the tab drew', async () => {
    const live = await startLive()
    const a = await connect(live, tabQuery('A.board.jsonl', 'a'))
    const b = await connect(live, tabQuery('B.board.jsonl', 'b'))
    a.send(contextOf('A.board.jsonl'))
    b.send(contextOf('B.board.jsonl'))
    await contextTaken(live, 'B.board.jsonl')
    b.ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as LiveServerMessage
      if (m.type !== 'render-request') return
      expect(m).toMatchObject({ target: 'K4', labels: false, width: 512 })
      b.send({ type: 'render-response', requestId: m.requestId, ok: true, mimeType: 'image/webp', dataBase64: 'UklGRg==', width: 512, height: 300, legend: [{ code: 'K4', id: 'f1', kind: 'frame' }] })
    })
    const answer = await request(live, 'POST', '/api/live/picture', {}, { boardFile: 'B.board.jsonl', target: 'K4', labels: false, width: 512 })
    expect(answer).toEqual({
      status: 200,
      json: { ok: true, boardFile: 'B.board.jsonl', mimeType: 'image/webp', dataBase64: 'UklGRg==', width: 512, height: 300, legend: [{ code: 'K4', id: 'f1', kind: 'frame' }] },
    })
    expect(a.messages.some((m) => m.type === 'render-request')).toBe(false)
  })

  it('defaults: labels on and 1024 pixels wide, to the most recently used tab', async () => {
    const live = await startLive()
    const a = await connect(live, tabQuery('A.board.jsonl', 'a'))
    a.send(contextOf('A.board.jsonl'))
    await contextTaken(live, 'A.board.jsonl')
    a.ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as LiveServerMessage
      if (m.type === 'render-request') a.send({ type: 'render-response', requestId: m.requestId, ok: true, mimeType: 'image/webp', dataBase64: 'AA==', width: m.width, height: 10, legend: [] })
    })
    const answer = await request(live, 'POST', '/api/live/picture', {}, { target: 'viewport' })
    expect(answer.json).toMatchObject({ ok: true, boardFile: 'A.board.jsonl', width: 1024 })
    const req = await a.next((m) => m.type === 'render-request')
    expect(req).toMatchObject({ target: 'viewport', labels: true, width: 1024 })
  })

  it('no tab on the board, a tab that cannot draw it, one that never answers, one that closes: each refused plainly', async () => {
    const live = await startLive(300)
    expect((await request(live, 'POST', '/api/live/picture', {}, { target: 'viewport' })).json).toMatchObject({ ok: false, reason: 'no-tab' })
    const a = await connect(live, tabQuery('A.board.jsonl', 'a'))
    a.send(contextOf('A.board.jsonl'))
    await contextTaken(live, 'A.board.jsonl')
    expect((await request(live, 'POST', '/api/live/picture', {}, { boardFile: 'B.board.jsonl', target: 'viewport' })).json).toMatchObject({ ok: false, reason: 'no-tab' })

    // Never answers: refused once the wait is over.
    expect((await request(live, 'POST', '/api/live/picture', {}, { target: 'viewport' })).json).toMatchObject({ ok: false, reason: 'timeout' })

    // Cannot draw it: the tab's own sentence.
    const handler = (data: WebSocket.RawData) => {
      const m = JSON.parse(String(data)) as LiveServerMessage
      if (m.type === 'render-request') a.send({ type: 'render-response', requestId: m.requestId, ok: false, error: 'Nothing on this board is called “Q9”.' })
    }
    a.ws.on('message', handler)
    expect((await request(live, 'POST', '/api/live/picture', {}, { target: 'Q9' })).json).toEqual({ ok: false, reason: 'target', message: 'Nothing on this board is called “Q9”.' })
    a.ws.off('message', handler)

    // Closes while drawing.
    a.ws.once('message', () => a.ws.close())
    expect((await request(live, 'POST', '/api/live/picture', {}, { target: 'viewport' })).json).toMatchObject({ ok: false, reason: 'tab-closed' })
  })

  it('a picture request that is not JSON with a target is a bad request', async () => {
    const live = await startLive()
    expect((await request(live, 'POST', '/api/live/picture', {}, { labels: true })).status).toBe(400)
    expect((await request(live, 'POST', '/api/live/picture', {}, { target: 'viewport', width: 'wide' })).status).toBe(400)
    expect((await request(live, 'GET', '/api/live/picture')).status).toBe(405)
  })
})

describe('a listener (role=viewer) hears what a tab hears and is never taken for one', () => {
  const viewerQuery = (board: string) => `role=viewer&board=${encodeURIComponent(board)}&tabId=phone`
  /** A pong arrives after everything sent before it was handled. */
  const handled = async (client: Client) => {
    const pong = once(client.ws, 'pong')
    client.ws.ping()
    await pong
  }

  it('is let in under the same checks as a tab, and names its board', async () => {
    const live = await startLive()
    const token = { Authorization: `Bearer ${live.vault.token}` }
    expect(await refusedWith(live, viewerQuery('A.board.jsonl'), {})).toBe(401)
    expect(await refusedWith(live, viewerQuery('A.board.jsonl'), { ...token, Origin: 'https://evil.example' })).toBe(403)
    expect(await refusedWith(live, `${viewerQuery('A.board.jsonl')}&vault=0123456789abcdef0123456789abcdef`, token)).toBe(409)
    expect(await refusedWith(live, 'role=viewer', token)).toBe(400)
    expect(await refusedWith(live, 'role=viewer&board=', token)).toBe(400)
    const listener = await connect(live, `${viewerQuery('A.board.jsonl')}&vault=${live.key}`)
    expect(listener.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('hears every broadcast a tab hears, in the same order, and answers pings', async () => {
    const live = await startLive()
    const { hub } = live
    const tab = await connect(live, tabQuery('A.board.jsonl', 'a'))
    const listener = await connect(live, viewerQuery('A.board.jsonl'))
    const agent = await connect(live, 'role=agent&name=Codex')
    await listener.next((m) => m.type === 'agents' && m.agents.length === 1)
    hub.broadcastBoard({ type: 'board-changed', boardId: 'a', boardFile: 'A.board.jsonl', rev: 'r2' })
    hub.broadcastNote({ type: 'note-deleted', path: 'One.md' })
    hub.broadcastProposals('A.board.jsonl')
    hub.broadcastRequests!('A.board.jsonl')
    hub.broadcastInbox!()
    hub.broadcastAgentInbox!()
    hub.context('Codex')
    agent.ws.close()
    for (const each of [tab, listener]) {
      await each.next((m) => m.type === 'pulse')
      await each.next((m) => m.type === 'agents' && m.agents.length === 0)
    }
    expect(listener.messages.map((m) => m.type)).toEqual(['agents', 'agents', 'board-changed', 'note-deleted', 'proposals', 'requests', 'inbox', 'agent-inbox', 'pulse', 'agents'])
    expect(listener.messages).toEqual(tab.messages)
    await handled(listener)

    // One that connects later hears who is already there.
    await connect(live, 'role=agent&name=Luna')
    const late = await connect(live, viewerQuery('B.board.jsonl'))
    expect(await late.next((m) => m.type === 'agents')).toMatchObject({ agents: [{ name: 'Luna' }] })
  })

  it('alone, it changes no answer an agent gets, whatever it says it shows', async () => {
    const live = await startLive(300)
    const answers = async () => [
      live.hub.hasBoard('A.board.jsonl', 'id-A.board.jsonl'),
      live.hub.hasBusyBoard('A.board.jsonl', 'id-A.board.jsonl'),
      await request(live, 'GET', '/api/live/context'),
      await request(live, 'POST', '/api/live/picture', {}, { target: 'viewport' }),
      await request(live, 'POST', '/api/live/picture', {}, { boardFile: 'A.board.jsonl', target: 'K4' }),
    ]
    const none = await answers()
    expect(none).toMatchObject([false, false, { json: { reason: 'no-tab' } }, { json: { reason: 'no-tab' } }, { json: { ok: false } }])
    const listener = await connect(live, viewerQuery('A.board.jsonl'))
    expect(await answers()).toEqual(none)
    for (const busy of [true, false]) listener.send(contextOf('A.board.jsonl', { busy }))
    await handled(listener)
    expect(await answers()).toEqual(none)
    expect(listener.messages.some((m) => m.type === 'render-request')).toBe(false)
  })

  it('beside a tab, nothing it sends reaches the tab’s context or its picture', async () => {
    const live = await startLive()
    const tab = await connect(live, tabQuery('A.board.jsonl', 'a'))
    tab.send(contextOf('A.board.jsonl', { busy: false }))
    await contextTaken(live, 'A.board.jsonl')
    const listener = await connect(live, viewerQuery('A.board.jsonl'))
    const before = live.hub.context()
    const drawn = (requestId: string, dataBase64: string) => ({ type: 'render-response', requestId, ok: true, mimeType: 'image/webp', dataBase64, width: 9, height: 9, legend: [] })
    listener.ws.send('not json')
    for (const m of [null, [], contextOf('A.board.jsonl', { busy: true, selectedIds: ['fake'] }), contextOf('B.board.jsonl'), drawn('none', 'AA==')]) listener.send(m)
    await handled(listener)
    expect(live.hub.context()).toEqual(before)
    expect(live.hub.hasBusyBoard('A.board.jsonl', '')).toBe(false)
    expect(live.hub.hasBoard('B.board.jsonl', 'id-B.board.jsonl')).toBe(false)

    // Even with the request's own id, its picture is not the answer.
    const answer = request(live, 'POST', '/api/live/picture', {}, { target: 'viewport' })
    const asked = await tab.next((m) => m.type === 'render-request')
    if (asked.type !== 'render-request') return
    listener.send(drawn(asked.requestId, 'ZmFrZQ=='))
    await handled(listener)
    tab.send(drawn(asked.requestId, 'UklGRg=='))
    expect((await answer).json).toMatchObject({ ok: true, dataBase64: 'UklGRg==' })
    expect(listener.messages.some((m) => m.type === 'render-request')).toBe(false)
  })

  it('may send a large board’s context but nothing near the size of a tab’s picture', async () => {
    const live = await startLive()
    const tab = await connect(live, tabQuery('A.board.jsonl', 'a'))
    const listener = await connect(live, viewerQuery('A.board.jsonl'))
    listener.send(contextOf('A.board.jsonl', { visibleIds: Array.from({ length: 10_000 }, (_, i) => `object-${i}`.padEnd(36, 'x')) }))
    await handled(listener)
    const big = 'x'.repeat(2 * 1024 * 1024)
    tab.ws.send(big)
    await handled(tab)
    listener.ws.on('error', () => {
      /* its link is cut mid-message */
    })
    listener.ws.send(big)
    await listener.closed
    expect(tab.ws.readyState).toBe(WebSocket.OPEN)
  })
})

describe('L8: findRunningVault finds the running server of a folder and writes nothing', () => {
  it('gives the port and token of a running vault, null for a folder nothing runs on, and changes no file', async () => {
    const live = await startLive()
    const before = snapshotFolderWithMtimes(live.dir)
    expect(await findRunningVault(live.dir)).toEqual({ port: live.port, token: live.vault.token, boardDesign: true, customStyles: true })
    expect(snapshotFolderWithMtimes(live.dir)).toBe(before)

    const empty = tempDir('yuriful-live-none-')
    try {
      fs.mkdirSync(path.join(empty, 'boards'))
      expect(await findRunningVault(empty)).toBeNull()
      expect(fs.readdirSync(empty)).toEqual(['boards'])
    } finally {
      removeDir(empty)
    }
  })

  it('a running mark left by a process that has gone is not a running vault', async () => {
    const dir = tempDir('yuriful-live-dead-')
    try {
      const local = path.join(dir, '.yuriful', 'local', 'naky')
      fs.mkdirSync(local, { recursive: true })
      fs.writeFileSync(path.join(local, 'running.json'), JSON.stringify({ pid: 999_999_99, host: 'elsewhere', port: 1 }))
      fs.writeFileSync(path.join(local, 'token'), `${'a'.repeat(64)}\n`)
      expect(await findRunningVault(dir)).toBeNull()
    } finally {
      removeDir(dir)
    }
  })
})

describe('L8, L11: the agent tools connect as an agent and answer read_picture with an image', () => {
  it('after initialize the header hears the client’s name; read_picture gives a text and an image block; the name goes when the tools stop', async () => {
    const live = await startLive()
    // A board on disk, so the picture's text can name it.
    const text = writeBoardFile({ title: 'Sleeves', frames: [{ id: 'f1', name: 'Covers', left: 0, top: 0, width: 400, height: 300, code: 'K4' }], objects: [] }, { id: 'b-1', savedBy: 'naky' })
    fs.writeFileSync(path.join(live.dir, 'boards', 'Sleeves.board.jsonl'), text!)

    const tab = await connect(live, tabQuery('Sleeves.board.jsonl', 'a'))
    tab.send(contextOf('Sleeves.board.jsonl', { selectedIds: [], visibleIds: ['f1'] }))
    await contextTaken(live, 'Sleeves.board.jsonl')
    tab.ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as LiveServerMessage
      if (m.type === 'render-request') tab.send({ type: 'render-response', requestId: m.requestId, ok: true, mimeType: 'image/webp', dataBase64: 'UklGRg==', width: 640, height: 480, legend: [{ code: 'K4', id: 'f1', kind: 'frame' }] })
    })

    const mcp = startMcpServer(live.dir)
    mcps.push(mcp)
    await mcp.initialize()
    const joined = await tab.next((m) => m.type === 'agents' && m.agents.length === 1, 10_000)
    expect(joined.type === 'agents' && joined.agents[0]!.name).toBe('yuriful-mcp-test')

    const res = await mcp.request('tools/call', { name: 'read_picture', arguments: { target: 'K4', width: 640 } })
    expect(res.error).toBeUndefined()
    expect(isRecord(res.result)).toBe(true)
    if (!isRecord(res.result)) return
    expect(res.result.isError === undefined || res.result.isError === false).toBe(true)
    const content = res.result.content as Array<Record<string, unknown>>
    expect(content).toHaveLength(2)
    expect(content[0]!.type).toBe('text')
    expect(String(content[0]!.text)).toContain('K4')
    expect(content[1]).toEqual({ type: 'image', data: 'UklGRg==', mimeType: 'image/webp' })
    expect(await tab.next((m) => m.type === 'pulse')).toMatchObject({ agent: 'yuriful-mcp-test', what: 'picture' })

    const exit = await mcp.closeInputAndWait()
    expect(exit.timedOut).toBe(false)
    await tab.next((m) => m.type === 'agents' && m.agents.length === 0, 10_000)
  }, 40_000)
})
