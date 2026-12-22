import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { WebSocket } from 'ws'
import { describe, expect, it, vi } from 'vitest'
import { acceptRows, type Proposal } from '../src/model/proposals/index.ts'
import { readBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { RequestCard } from '../src/model/requests.ts'
import { ALREADY_DECIDED, BEING_EDITED, BoardConflictError } from '../src/persistence/boardStore.ts'
import { HttpBoardStore, NOT_ACCEPTED } from '../src/persistence/httpBoardStore.ts'
import type { BoardList } from '../src/persistence/vaultApi.ts'
import { openQuestionsFrom } from '../src/phone/decisions.ts'
import { agentInbox } from './agentActivity.ts'
import { accessLines, deviceAccess, inlineScriptSources, macEditor, type Role } from './macEditor.ts'
import type { RemoteMcp } from './remoteMcp.ts'
import { apiRequest, connectTab, makePng, postDraft, readStoredProposals, sendHttp, startProposalServer, STUDIO_COVER_ASSET_ID, type ProposalServer, type TabSocket } from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'
import { holdExclusively, removeDir, tempDir, wholeSave } from './testing.ts'
import { Vault } from './vault.ts'
import { videoBoard } from './video.testkit.ts'

// Rules S1 and S2 of the phone view in docs/expected-behavior.md, with V7 where looking must not write.
const host = 'studio.example.ts.net'
const login = 'owner@example.org'
const origin = 'https://' + host
const mac = '100.64.1.2'
const phone = '100.64.1.4'
const boot = 'document.title = "phone"'
const files = new Map([
  ['/index.html', { type: 'text/html', body: 'editor' }],
  ['/phone.html', { type: 'text/html', body: `<script>${boot}</script>phone` }],
  ['/render.html', { type: 'text/html', body: 'render' }],
  ['/assets/phone-1.js', { type: 'text/javascript', body: 'script' }],
  ['/assets/phone-1.css', { type: 'text/css', body: 'style' }],
  ['/assets/face-1.woff2', { type: 'font/woff2', body: 'font' }],
  ['/favicon.svg', { type: 'image/svg+xml', body: 'icon' }],
])
const as = (ip: string) => ({ Host: host, 'tailscale-user-login': login, 'x-forwarded-for': ip, 'x-forwarded-proto': 'https' })
const writing = (ip: string, key = 'test') => ({ ...as(ip), origin, 'x-yuriful-vault': key, 'content-type': 'application/json' })

async function start(folder: string, mcp?: RemoteMcp, served = files) {
  const roles = new Map<string, Role>([[mac, 'editor'], [phone, 'phone']])
  const server = macEditor(folder, { host, login, roleOf: async ip => roles.get(ip) }, served, mcp)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { port: (server.address() as AddressInfo).port, close: () => { server.close(); server.closeAllConnections() } }
}

const boardPath = (s: ProposalServer) => '/api/boards/' + encodeURIComponent(s.boardFile)
const choose = JSON.stringify({ action: 'choose', id: 'card-1', version: 1, choice: 'Matte' })

/** Every file under `dir` with its bytes. */
function contents(dir: string) {
  const names = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => fs.statSync(path.join(dir, name)).isFile())
  return Object.fromEntries(names.sort().map(name => [name, fs.readFileSync(path.join(dir, name)).toString('base64')]))
}

it('gives each named device the role its own system has, pinned by ID at startup', () => {
  const laptop = { DNSName: 'laptop.example.ts.net.', ID: 'a', UserID: 7, OS: 'macOS', TailscaleIPs: [mac] }
  const mobile = { DNSName: 'mobile.example.ts.net.', ID: 'b', UserID: 7, OS: 'iOS', TailscaleIPs: [phone, 'fd7a::4'] }
  const desk = { DNSName: 'desk.example.ts.net.', ID: 'c', UserID: 7, OS: 'windows', TailscaleIPs: ['100.64.1.9'] }
  const peers = [laptop, mobile, desk]
  const both = deviceAccess(7, ['laptop.example.ts.net', 'mobile.example.ts.net'], peers)
  expect([...both.roles]).toEqual([['laptop.example.ts.net', 'editor'], ['mobile.example.ts.net', 'phone']])
  expect(both.select(peers)).toEqual(new Map([[mac, 'editor'], [phone, 'phone'], ['fd7a::4', 'phone']]))

  const alone = deviceAccess(7, ['mobile.example.ts.net'], peers)
  expect(alone.select(peers)).toEqual(new Map([[phone, 'phone'], ['fd7a::4', 'phone']]))
  // An iPhone never becomes a Mac, or a Mac an iPhone, while the link runs.
  for (const change of [{ OS: 'macOS' }, { OS: 'android' }, { ID: 'z' }, { UserID: 8 }, { DNSName: 'other.example.ts.net.' }, { Expired: true }, { ShareeNode: true }]) {
    expect(alone.select([{ ...mobile, ...change }]).size).toBe(0)
  }
  expect(both.select([{ ...laptop, OS: 'iOS' }]).size).toBe(0)

  expect(() => deviceAccess(7, ['desk.example.ts.net'], peers)).toThrow('desk.example.ts.net runs windows. Only Macs, iPhones and iPads can open this link.')
  expect(() => deviceAccess(7, ['gone.example.ts.net'], peers)).toThrow('Check the device name gone.example.ts.net')
  for (const change of [{ UserID: 8 }, { Expired: true }, { ShareeNode: true }]) {
    expect(() => deviceAccess(7, ['mobile.example.ts.net'], [{ ...mobile, ...change }])).toThrow('Check the device name')
  }
})

it('says who gets the editor and who gets the phone view', () => {
  const link = 'on your Tailscale account at https://' + host + '/boards'
  expect(accessLines(new Map([['a.ts.net', 'editor'], ['b.ts.net', 'editor']]), host)).toEqual(['Editor for a, b ' + link])
  expect(accessLines(new Map([['a.ts.net', 'editor'], ['c.ts.net', 'phone'], ['d.ts.net', 'phone']]), host)).toEqual(['Editor for a ' + link, 'Phone view for c, d ' + link])
  expect(accessLines(new Map([['c.ts.net', 'phone']]), host)).toEqual(['Phone view for c ' + link])
})

it('gives a phone its own page at every address, and never the editor', async () => {
  const s = await start('missing')
  const get = (ip: string, at: string, headers = {}) => sendHttp(s.port, 'GET', at, { ...as(ip), ...headers })
  try {
    for (const at of ['/', '/index.html', '/boards', '/b/Last%20Train', '/b/new', '/b/index.html', '/boards?proposals=1', '/index.html?at=/new']) {
      const page = await get(phone, at)
      expect([at, page.status, page.text]).toEqual([at, 200, files.get('/phone.html')!.body])
      expect([at, (await get(mac, at)).text]).toEqual([at, 'editor'])
    }
    const link = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
    expect((await get(phone, '/boards', link)).text).toContain('phone')
    for (const at of ['/new', '/new?at=/boards', '/new/', '/n%65w', '/%6eew', '/%69ndex.html', '/index%2ehtml', '/Index.html', '/INDEX.HTML', '/index.html/', '/boards/',
      '//index.html', '/./index.html', '/b/../index.html', '/b/..%2findex.html/x', '/b/%2e%2e/new', '/b/%2e%2e/index.html', '/\\index.html', '/new#/boards',
      '/phone.html', '/phone.html?at=/new', '/render.html', '/src/main.tsx', '/@vite/client']) {
      const refused = await get(phone, at)
      expect([400, 404], at).toContain(refused.status)
      expect(refused.text, at).not.toMatch(/editor|render/)
    }
    // The Mac keeps what it had and is not given the phone page.
    expect((await get(mac, '/new')).text).toBe('editor')
    expect((await get(mac, '/phone.html')).status).toBe(404)
    for (const at of ['/assets/phone-1.js', '/assets/phone-1.css', '/assets/face-1.woff2', '/favicon.svg']) {
      expect(await get(phone, at)).toMatchObject({ status: 200, text: files.get(at)!.body })
    }
    for (const headers of [{ Host: 'localhost' }, { 'tailscale-user-login': 'guest' }, { 'x-forwarded-for': '100.64.1.3' }, { 'x-forwarded-for': phone + ', ' + mac },
      { 'x-forwarded-proto': 'http' }, { origin: 'https://other.test' }, { 'sec-fetch-site': 'cross-site' }]) {
      for (const at of ['/boards', '/api/vault']) expect((await get(phone, at, headers)).status).toBe(403)
    }

    const policy = String((await get(phone, '/boards')).headers['content-security-policy'])
    expect(policy).toContain("; script-src 'self'" + inlineScriptSources(`<script>${boot}</script>`) + ';')
    for (const part of ["default-src 'self'", "img-src 'self' blob: data:", "media-src 'self' blob:", "connect-src 'self' wss://" + host, "frame-ancestors 'none'"]) expect(policy).toContain(part)
    expect(policy.match(/script-src [^;]*/)?.[0]).not.toContain('unsafe-inline')
    expect(String((await get(mac, '/boards')).headers['content-security-policy'])).not.toContain('sha256')
  } finally { s.close() }
})

it('serves a phone no page at all when the phone page is missing from the build', async () => {
  const s = await start('missing', undefined, new Map([['/index.html', files.get('/index.html')!]]))
  try {
    expect((await sendHttp(s.port, 'GET', '/boards', as(phone))).status).toBe(404)
  } finally { s.close() }
})

// Every route of the vault. A new one is refused to phones until it is added to their list and to this table.
const BOARD = '/api/boards/Study.board.jsonl'
const FONT = '/api/fonts/font-' + 'a'.repeat(64)
const ROUTES: Array<[method: string, path: string, editor: boolean, phone: boolean]> = [
  ['GET', '/api/vault', true, true],
  ['GET', '/api/boards', true, true],
  ['GET', BOARD, true, true],
  ['GET', BOARD + '/proposals?state=all', true, true],
  ['GET', BOARD + '/requests?id=x', true, true],
  ['GET', '/api/assets/clip.mp4', true, true],
  ['HEAD', '/api/assets/clip.mp4', true, true],
  ['GET', '/api/fonts', true, true],
  ['GET', FONT, true, true],
  ['GET', '/api/notes/Ideas/One.md', true, true],
  ['GET', '/api/notes-assets/assets/a.png?note=One.md', true, true],
  ['GET', '/api/images/details?asset=x', true, true],
  ['POST', BOARD + '/save', true, true],
  ['POST', BOARD + '/proposals/p1/outcomes', true, true],
  ['POST', BOARD + '/requests?id=x', true, true],

  ['GET', '/api/notes', true, false],
  ['GET', '/api/find?q=x', true, false],
  ['GET', '/api/links', true, false],
  ['GET', '/api/agent-inbox', true, false],
  ['GET', '/api/stash', true, false],
  ['GET', '/api/inbox', true, false],
  ['GET', '/api/stash/image/x', true, false],
  ['GET', '/api/stash/video/x', true, false],
  ['HEAD', '/api/stash/video/x', true, false],
  ['GET', BOARD + '/versions?id=x', true, false],
  ['GET', BOARD + '/previews/f1?id=x', true, false],
  ['PUT', BOARD + '/previews/f1?id=x', true, false],
  ['POST', '/api/boards/new/save', true, false],
  ['POST', '/api/boards/n%65w/save', true, false],
  ['POST', BOARD + '/rename', true, false],
  ['POST', BOARD + '/duplicate', true, false],
  ['POST', BOARD + '/delete', true, false],
  ['POST', BOARD + '/direct-edits', true, false],
  ['POST', '/api/bin/x.board.jsonl/restore', true, false],
  ['POST', '/api/notes', true, false],
  ['POST', '/api/notes/rename', true, false],
  ['POST', '/api/notes/delete', true, false],
  ['POST', '/api/notes/restore', true, false],
  ['PUT', '/api/notes/One.md', true, false],
  ['PUT', '/api/assets/x?board=Study.board.jsonl', true, false],
  ['POST', '/api/fonts', true, false],
  ['POST', '/api/images/details?asset=x', true, false],
  ['POST', '/api/images/similar', true, false],
  ['POST', '/api/stash', true, false],
  ['POST', '/api/stash/video', true, false],
  ['POST', '/api/inbox', true, false],

  ['GET', '/api/live', false, false],
  ['GET', '/api/live/context', false, false],
  ['POST', '/api/live/picture', false, false],
  ['POST', BOARD + '/proposals', false, false],
  ['POST', BOARD + '/preview-proposal', false, false],
  ['GET', BOARD + '/proposals/p1/preview/overview', false, false],
  ['POST', '/api/agent-boards', false, false],
  ['POST', '/api/images/claim', false, false],
  ['POST', '/api/images/describe', false, false],
  ['POST', '/api/preview/board', false, false],
  ['POST', '/api/preview/check', false, false],
  ['POST', '/api/preview/video', false, false],
  ['GET', '/api/preview/video/x', false, false],
  ['DELETE', '/api/preview/video/x', false, false],
  ['POST', '/api/proposals/abort-uploads', false, false],
  ['HEAD', '/api/vault', false, false],
  ['HEAD', BOARD, false, false],
  ['DELETE', BOARD, false, false],
  ['PATCH', BOARD, false, false],
  ['OPTIONS', BOARD + '/save', false, false],
  ['GET', '/api/something-new', false, false],
  ['POST', BOARD + '/something-new', false, false],
]

it('lets each role reach its own routes of the vault and no other', async () => {
  const s = await start('missing')
  try {
    // With no vault running, a route that is let through answers 503 and a refused one 404.
    for (const [method, at, editor, phoneMay] of ROUTES) {
      for (const [ip, may] of [[mac, editor], [phone, phoneMay]] as const) {
        const reply = await sendHttp(s.port, method, at, writing(ip), method === 'POST' || method === 'PUT' ? choose : undefined)
        expect(`${method} ${at} ${ip} ${reply.status}`).toBe(`${method} ${at} ${ip} ${may ? 503 : 404}`)
      }
    }
    for (const at of [BOARD + '/save', BOARD + '/proposals/p1/outcomes', BOARD + '/requests?id=x']) {
      const all = writing(phone)
      for (const headers of [{ ...as(phone), 'x-yuriful-vault': 'test' }, { ...as(phone), origin }, { ...all, origin: 'https://other.test' }, { ...all, 'sec-fetch-site': 'cross-site' }]) {
        expect((await sendHttp(s.port, 'POST', at, { 'content-type': 'application/json', ...headers }, choose)).status).toBe(403)
      }
    }
  } finally { s.close() }
})

it('refuses the agent tools to a phone, whatever key it sends', async () => {
  const handle = vi.fn<RemoteMcp['handle']>(async (_req, res) => { res.end('tools') })
  const s = await start('missing', { handle, close: async () => [] })
  try {
    for (const [method, at] of [['POST', '/mcp'], ['GET', '/mcp'], ['POST', '/mcp/upload'], ['DELETE', '/mcp/upload/x'], ['POST', '/%6dcp'], ['POST', '/mcp?x=1'], ['GET', '/mcp/']] as const) {
      const reply = await sendHttp(s.port, method, at, { ...as(phone), authorization: 'Bearer good' }, method === 'POST' ? '{}' : undefined)
      expect([403, 404], method + at).toContain(reply.status)
    }
    expect(handle).not.toHaveBeenCalled()
    expect((await sendHttp(s.port, 'POST', '/mcp', as(mac), '{}')).text).toBe('tools')
  } finally { s.close() }
})

it('passes on the exact choose action and stops every other card action before the vault', async () => {
  const s = await startProposalServer()
  const link = await start(s.dir)
  const at = boardPath(s) + '/requests?id=' + s.boardId
  const cards = async () => (await sendHttp(link.port, 'GET', at, as(phone))).json!.cards as Array<{ id: string; version: number }>
  try {
    const choices = ['Matte “velvet”', 'Gloss']
    expect((await callTool(s.dir, 'ask_question', { board: s.boardFile, items: ['K4'], words: 'Finish?', choices }, { agent: 'Luna' })).isError).toBe(false)
    const [card] = await cards()
    const { id, version } = card!
    const good = { action: 'choose', id, version, choice: choices[0]! }
    const body = JSON.stringify(good)
    const post = (data: string | Buffer, headers = {}) => sendHttp(link.port, 'POST', at, { ...writing(phone, s.key), ...headers }, data)
    const reached = vi.spyOn(s.vault, 'proposalBoard')
    const bad: Array<string | Buffer> = [
      JSON.stringify({ action: 'delete', id, version }),
      JSON.stringify({ action: 'move', id, version, x: 1, y: 2 }),
      JSON.stringify({ action: 'create', target: { ids: ['K4'] }, words: 'Hello', x: 0, y: 0 }),
      JSON.stringify({ action: 'claim', id }),
      // Another action with exactly the keys of a choice.
      ...['delete', 'move', 'claim', 'answer', 'Choose', ''].map(action => JSON.stringify({ ...good, action })),
      // The vault keeps the last of two equal keys.
      body.replace('}', ',"action":"delete"}'),
      '{"action":"delete",' + body.slice(1),
      '{"\\u0061ction":"delete",' + body.slice(1),
      body.replace('}', ',"id":"other"}'),
      JSON.stringify({ ...good, words: 'more' }),
      body.replace('}', ',"__proto__":{"action":"delete"}}'),
      JSON.stringify({ action: 'choose', id, version }),
      JSON.stringify({ ...good, version: String(version) }),
      JSON.stringify({ ...good, choice: ['Gloss'] }),
      JSON.stringify({ ...good, id: { toString: 1 } }),
      JSON.stringify([good]),
      'null', '"choose"', '7', '', '{', body + body, body + ' ', '﻿' + body,
      Buffer.concat([Buffer.from(body.slice(0, -2)), Buffer.from([0xff]), Buffer.from('"}')]),
      JSON.stringify({ ...good, choice: 'x'.repeat(5000) }),
      Buffer.alloc(3 * 1024 * 1024, 0x20),
    ]
    for (const data of bad) expect((await post(data)).status, String(data).slice(0, 90)).toBe(400)
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/json-patch+json', 'application/json; charset=utf-16', '']) {
      expect((await post(body, { 'content-type': type })).status, type).toBe(400)
    }
    expect(reached).not.toHaveBeenCalled()
    expect(await cards()).toEqual([card])

    expect((await post(body, { 'content-type': 'application/json; charset=utf-8' })).json).toMatchObject({ ok: true, card: { question: { reply: choices[0] } } })
    // The vault's own check of a card that changed since still answers.
    expect(await post(body)).toMatchObject({ status: 400, json: { ok: false, detail: 'The request changed. Try again.' } })
    // The Mac still sends every action.
    expect((await sendHttp(link.port, 'POST', at, writing(mac, s.key), JSON.stringify({ action: 'delete', id, version: version + 1 }))).json).toMatchObject({ ok: true })
  } finally {
    link.close()
    await s.close()
  }
})

it('counts each board’s open questions in the list, by the phone’s own rule and apart from its proposals', async () => {
  const s = await startProposalServer({ withSecondBoard: true })
  const link = await start(s.dir)
  const row = async (id = s.boardId) => {
    const { boards } = (await sendHttp(link.port, 'GET', '/api/boards', as(phone))).json as unknown as BoardList
    const { pending, questions } = boards.find(b => b.id === id)!
    return { pending, questions }
  }
  const at = boardPath(s) + '/requests?id=' + s.boardId
  const cards = async () => (await sendHttp(link.port, 'GET', at, as(phone))).json!.cards as RequestCard[]
  try {
    expect(await row()).toEqual({ pending: 0 })
    const ask = (words: string) => callTool(s.dir, 'ask_question', { board: s.boardFile, items: ['K4'], words, choices: ['Matte', 'Gloss'] }, { agent: 'Luna' })
    for (const words of ['Finish?', 'Weight?', 'Sleeve?']) expect((await ask(words)).isError).toBe(false)
    // The owner's own request to an agent is nothing to answer.
    const request = JSON.stringify({ action: 'create', target: { ids: ['tx-loose'] }, words: 'What is missing?', x: 0, y: 0 })
    expect((await sendHttp(link.port, 'POST', at, writing(mac, s.key), request)).json).toMatchObject({ ok: true })
    expect(await row()).toEqual({ pending: 0, questions: 3 })
    expect((await postDraft(s, s.boardFile, { reason: 'Credit', changes: [{ kind: 'add-text', words: 'Credit' }] })).status).toBe(201)
    expect(await row()).toEqual({ pending: 1, questions: 3 })
    expect(await row(s.secondId)).toEqual({ pending: 0 })
    // Every phone asks for the list again and again: a card that did not change is not read again.
    const reading = vi.spyOn(fs, 'readFileSync')
    expect(await row()).toEqual({ pending: 1, questions: 3 })
    expect(reading.mock.calls.map(([file]) => String(file)).filter(file => /[\\/]requests[\\/]/.test(file))).toEqual([])
    reading.mockRestore()

    for (let left = 2; left >= 0; left--) {
      const [open] = openQuestionsFrom(await cards())
      const { version } = (await cards()).find(c => c.id === open!.id)!
      const answer = JSON.stringify({ action: 'choose', id: open!.id, version, choice: 'Matte' })
      expect((await sendHttp(link.port, 'POST', at, writing(phone, s.key), answer)).json).toMatchObject({ ok: true })
      expect(openQuestionsFrom(await cards())).toHaveLength(left)
      expect(await row()).toEqual({ pending: 1, ...(left && { questions: left }) })
    }
  } finally {
    link.close()
    await s.close()
  }
})

it('writes nothing to the folder while a phone looks', async () => {
  const s = await startProposalServer()
  const link = await start(s.dir)
  const get = (at: string, ip = phone) => sendHttp(link.port, 'GET', at, as(ip))
  try {
    const { board } = videoBoard(s.dir)
    const assets = path.join(s.dir, 'assets')
    const companions = () => fs.readdirSync(assets).filter(name => name.endsWith('.md'))
    // A picture added by hand has no details file yet.
    for (const name of companions()) fs.rmSync(path.join(assets, name))
    const cover = fs.readdirSync(assets).find(name => name.includes(STUDIO_COVER_ASSET_ID))!
    // The first opening after files changed by hand brings the vault's own history and Markdown up to date, whoever opens the board.
    for (const at of ['/api/boards/' + board, boardPath(s)]) expect((await get(at, mac)).status).toBe(200)
    const before = contents(s.dir)
    for (const at of ['/api/vault', '/api/boards', '/api/boards/' + board, boardPath(s), boardPath(s) + '/proposals', boardPath(s) + '/requests?id=' + s.boardId,
      '/api/fonts', '/api/notes/Pressing%20notes.md', '/api/assets/' + encodeURIComponent(cover)]) {
      expect([at, (await get(at)).status]).toEqual([at, 200])
    }
    const details = '/api/images/details?asset=' + STUDIO_COVER_ASSET_ID
    expect((await get(details)).json).toMatchObject({ ok: true, details: { owner: '', source: 'blonde-cover.png' } })
    expect(contents(s.dir)).toEqual(before)
    // On a computer, opening Image details makes the file, as before.
    expect((await get(details, mac)).status).toBe(200)
    expect(companions()).toHaveLength(1)
    expect((await get(details)).json).toEqual((await get(details, mac)).json)
  } finally {
    link.close()
    await s.close()
  }
})

it('plays a video on a phone: HEAD, ranges and the whole file', async () => {
  const s = await startProposalServer()
  const link = await start(s.dir)
  const clip = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.from('0123456789'.repeat(10))])
  fs.writeFileSync(path.join(s.dir, 'assets', 'clip-v1.mp4'), clip)
  const at = '/api/assets/clip-v1.mp4'
  try {
    const head = await sendHttp(link.port, 'HEAD', at, as(phone))
    expect(head).toMatchObject({ status: 200, text: '', headers: { 'accept-ranges': 'bytes', 'content-length': String(clip.length), 'content-type': 'video/mp4' } })
    // Safari asks for the first two bytes before it plays anything.
    const probe = await sendHttp(link.port, 'GET', at, { ...as(phone), Range: 'bytes=0-1' })
    expect(probe).toMatchObject({ status: 206, headers: { 'content-range': `bytes 0-1/${clip.length}`, 'content-length': '2' } })
    expect((await sendHttp(link.port, 'GET', at, { ...as(phone), Range: 'bytes=9999-' })).status).toBe(416)
    expect((await sendHttp(link.port, 'GET', at, as(phone))).text).toHaveLength(clip.length)
  } finally {
    link.close()
    await s.close()
  }
})

/** The page's own `fetch`, as it arrives from a phone through Tailscale Serve. Notes each request and its answer. */
function phoneFetch(port: number, log: string[]) {
  return async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input)
    const method = init.method ?? 'GET'
    const body = init.body == null ? undefined : Buffer.from(await new Response(init.body).arrayBuffer())
    return new Promise((resolve, reject) => {
      const headers = { ...as(phone), ...(body && { origin, 'Content-Length': body.length }), ...(init.headers as Record<string, string>) }
      const req = http.request({ host: '127.0.0.1', port, method, path: url.pathname + url.search, headers }, res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          log.push(`${method} ${decodeURIComponent(url.pathname)} ${res.statusCode}`)
          resolve(new Response(method === 'HEAD' ? null : Buffer.concat(chunks), { status: res.statusCode, headers: { 'Content-Type': res.headers['content-type'] ?? '' } }))
        })
      })
      req.on('error', reject)
      req.end(body)
    })
  }
}

it('accepts a picture and a video through the real board store without uploading anything', async () => {
  const s = await startProposalServer()
  const link = await start(s.dir)
  const log: string[] = []
  vi.stubGlobal('fetch', phoneFetch(link.port, log))
  try {
    videoBoard(s.dir)
    fs.writeFileSync(path.join(s.dir, 'assets', 'scan-ext01.png'), makePng(320, 240))
    const video = { asset: 'ocean', posterAsset: 'poster', keyframeAssets: ['first'], width: 640, height: 360, durationSec: 12, posterTimeSec: 0 }
    const drafted = await postDraft(s, s.boardFile, {
      reason: 'Add the scan and the clip', images: { 'scan.png': { asset: 'ext01', width: 320, height: 240 } }, videos: { 'clip.mp4': video },
      changes: [{ kind: 'add-image', file: 'scan.png' }, { kind: 'add-video', file: 'clip.mp4' }],
    }, { agent: 'Luna' })
    expect(drafted.status, drafted.text).toBe(201)

    const open = () => new HttpBoardStore({ baseUrl: 'http://127.0.0.1:' + link.port, vault: { key: s.key, folder: 'x' }, board: s.boardFile })
    const store = open()
    const loaded = (await store.load())!
    const listed = await store.proposals.list(s.boardFile)
    if (!listed.ok) throw Error(listed.error)
    for (const [id, file] of listed.images) expect(await store.proposals.image(id, file!)).not.toBeNull()
    for (const [id, file] of listed.videos!) expect(await store.proposals.video(id, file!)).not.toBeNull()
    const proposal: Proposal = listed.proposals[0]!
    let next = 0
    const result = acceptRows(loaded.doc, proposal, [1, 2], { textHeight: () => 20 }, () => 'made-' + ++next)
    expect(result).toMatchObject({ applied: [1, 2], notApplied: [] })

    const bytes = vi.fn(() => undefined)
    const accept = { proposal: proposal.id, outcomes: result.made.map(({ n, id }) => ({ n, state: 'accepted' as const, made: id })) }
    const rejection = await postDraft(s, s.boardFile, { reason: 'Credit', changes: [{ kind: 'add-text', words: 'Credit' }] }, { agent: 'Luna' })
    await store.save({ ...loaded.doc, ...result.board }, loaded.token, bytes, undefined, accept)
    expect(bytes).not.toHaveBeenCalled()
    const other = rejection.json!.proposal as Proposal
    expect(await store.proposals.list(s.boardFile)).toMatchObject({ proposals: [{ id: other.id }] })
    expect(log.filter(line => !line.endsWith(' 200') || line.startsWith('PUT'))).toEqual([])
    expect((await open().load())!.doc.objects.map(o => o.id)).toEqual(expect.arrayContaining(['made-1', 'made-2']))

    // The board changed since: nothing is overwritten.
    const late = { proposal: other.id, outcomes: [{ n: 1, state: 'accepted' as const, made: 'made-3' }] }
    await expect(store.save({ ...loaded.doc, title: 'Older' }, loaded.token, bytes, undefined, late)).rejects.toBeInstanceOf(BoardConflictError)
  } finally {
    link.close()
    await s.close()
  }
})

it('saves nothing when a proposed picture is gone from the folder, rather than taking an upload', async () => {
  const s = await startProposalServer()
  const link = await start(s.dir)
  const log: string[] = []
  vi.stubGlobal('fetch', phoneFetch(link.port, log))
  try {
    const store = new HttpBoardStore({ baseUrl: 'http://127.0.0.1:' + link.port, vault: { key: s.key, folder: 'x' }, board: s.boardFile })
    const loaded = (await store.load())!
    const image = { ...loaded.doc.objects.find(o => o.type === 'image')!, id: 'late', assetId: 'gone01', code: 'Z9' }
    const asset = { id: 'gone01', name: 'gone.png', type: 'image/png', bytes: new Uint8Array(makePng(4, 4)).buffer }
    const saved = await store.save({ ...loaded.doc, objects: [...loaded.doc.objects, image] }, loaded.token, id => id === 'gone01' ? asset : undefined).then(() => true, () => false)
    expect(saved).toBe(false)
    expect(log.at(-1)).toBe('PUT /api/assets/gone01 404')
    expect(await s.vault.load(s.boardFile)).toMatchObject({ rev: s.boardRev })
    expect(fs.readdirSync(path.join(s.dir, 'assets')).join()).not.toContain('gone01')
  } finally {
    link.close()
    await s.close()
  }
})

it('saves for a phone with the vault’s own key and revision checks, and makes no new board', async () => {
  const s = await startProposalServer()
  const link = await start(s.dir)
  const post = (at: string, body: unknown, key = s.key) => sendHttp(link.port, 'POST', at, writing(phone, key), JSON.stringify(body))
  try {
    const accept = await waiting(s)
    const save = { ...wholeSave({ ...s.boardDoc, objects: s.boardDoc.objects.slice(0, -1) }, s.boardRev, 'studio-pc', s.boardId), accept }
    expect((await post(boardPath(s) + '/save', save, 'other')).status).toBe(409)
    const saved = await post(boardPath(s) + '/save', save)
    expect(saved.json).toMatchObject({ ok: true, file: s.boardFile })
    const stale = { ...wholeSave({ ...s.boardDoc, title: 'Older' }, s.boardRev, 'studio-pc', s.boardId), accept: await waiting(s) }
    expect(await post(boardPath(s) + '/save', stale)).toMatchObject({ status: 409, json: { error: 'conflict' } })
    expect(await s.vault.load(s.boardFile)).toMatchObject({ rev: saved.json!.rev })
    // A copy of a browser's own board would arrive as a new board.
    const fresh = { ...wholeSave({ ...s.boardDoc, title: 'Copied' }, null, 'studio-pc', 'board-copied'), accept: await waiting(s) }
    expect((await post('/api/boards/new/save', fresh)).status).toBe(404)
    expect((await post('/api/boards/Copied.board.jsonl/save', fresh)).json?.ok).toBe(false)
    expect((await s.vault.list()).boards).toHaveLength(1)
  } finally {
    link.close()
    await s.close()
  }
})

it('attaches a phone to the live link only as a listener, whatever its address asks for', async () => {
  const s = await startProposalServer()
  const link = await start(s.dir)
  const board = '&board=' + encodeURIComponent(s.boardFile)
  const rest = '&vault=' + s.key + board
  const ws = (query: string, headers = {}) => new WebSocket(`ws://127.0.0.1:${link.port}/api/live?${query}`, { headers: { ...as(phone), origin, ...headers } })
  const refused = async (query: string, headers = {}) => {
    const denied = ws(query, headers)
    await expect(once(denied, 'open'), query).rejects.toThrow()
    denied.terminate()
  }
  const noTab = async () => {
    expect((await apiRequest(s, 'GET', '/api/live/context')).json).toEqual({ ok: false, reason: 'no-tab' })
    expect([s.hub.hasBoard(s.boardFile, s.boardId), s.hub.hasBusyBoard(s.boardFile, s.boardId), s.hub.agents()]).toEqual([false, false, []])
  }
  const context = JSON.stringify({ type: 'context', boardFile: s.boardFile, boardId: s.boardId, busy: true, selectedIds: [], visibleIds: [], active: true, at: 1,
    viewport: { zoom: 1, panX: 0, panY: 0 }, canvasSize: { width: 390, height: 844 } })
  try {
    await refused('role=tab' + rest, { origin: 'https://other.test' })
    await refused('role=tab' + rest, { 'x-forwarded-for': '100.64.1.3' })
    for (const query of ['role=agent' + rest, 'role=agent&name=Luna' + rest, 'r%6fle=%61gent' + rest, 'role=agent&role=tab' + rest,
      'role=tab' + board, 'role=tab&vault=' + board, 'role=tab&vault=other' + board, 'role=tab&vault=other' + rest,
      'role=tab&vault=' + s.key, 'role=tab&board=' + rest]) await refused(query)

    const before = contents(s.dir)
    const phones: Array<{ query: string; socket: WebSocket; heard: Array<{ type: string }> }> = []
    for (const query of ['role=tab&tabId=t1' + rest, 'role=viewer' + rest, 'role=tab&role=tab' + rest, 'role=viewer&role=tab' + rest, 'role=tab&role=agent&name=Luna' + rest,
      'role=tab' + rest + '&role=tab', 'r%6fle=tab' + rest, 'role=TAB' + rest, 'role=' + rest, 'role=painter' + rest, 'role=tab;role=agent' + rest,
      'role=tab%26role%3Dagent' + rest, 'role=tab&vault=' + s.key + '&board=x%26role%3Dtab', rest.slice(1)]) {
      const socket = ws(query)
      const heard: Array<{ type: string }> = []
      socket.on('message', data => heard.push(JSON.parse(String(data))))
      await once(socket, 'open')
      phones.push({ query, socket, heard })
      for (const message of ['{', '[]', '{"type":"save","text":"x"}', '{"type":"render-response","requestId":"none","ok":true}', context,
        JSON.stringify({ type: 'note-changed', path: 'Pressing notes.md', content: 'x' }), JSON.stringify({ type: 'board-changed', boardId: s.boardId, boardFile: s.boardFile })]) socket.send(message)
      socket.ping()
      await once(socket, 'pong')
      await noTab()
    }
    expect(contents(s.dir)).toEqual(before)
    expect((await postDraft(s, s.boardFile, { reason: 'Credit', changes: [{ kind: 'add-text', words: 'Credit' }] }, { agent: 'Luna' })).status).toBe(201)
    for (const { query, heard } of phones) await vi.waitFor(() => expect(heard, query).toContainEqual({ type: 'proposals', boardFile: s.boardFile }))
    for (const { socket } of phones) socket.terminate()

    // A Mac still attaches as a tab, and as nothing else.
    for (const query of ['role=viewer' + rest, 'role=agent' + rest, 'role=viewer&role=tab' + rest, rest.slice(1)]) await refused(query, as(mac))
    const tab = ws('role=tab' + rest, as(mac))
    await once(tab, 'open')
    tab.send(context)
    await vi.waitFor(() => expect(s.hub.context()).toMatchObject({ ok: true, context: { boardId: s.boardId } }))
    expect(s.hub.hasBusyBoard(s.boardFile, s.boardId)).toBe(true)
    tab.terminate()
    await vi.waitFor(noTab)
  } finally {
    link.close()
    await s.close()
  }
})

// Rules D3, V8 and S2 between a phone and the computer's own tabs: who is told of a save, and when a phone's save waits.

/** Says what the tab on the computer is doing, and waits until the server has taken it in. */
async function says(tab: TabSocket, s: ProposalServer, state: { busy: boolean; readOnly?: boolean }) {
  tab.send({ type: 'context', boardFile: s.boardFile, boardId: s.boardId, ...state, selectedIds: [], visibleIds: [], active: true, at: 1,
    viewport: { zoom: 1, panX: 0, panY: 0 }, canvasSize: { width: 800, height: 600 } })
  const pong = once(tab.ws, 'pong')
  tab.ws.ping()
  await pong
}

/** A proposal waiting on the board, as the phone's save names it when it accepts it. */
async function waiting(s: ProposalServer, words = 'Credit') {
  const drafted = await postDraft(s, s.boardFile, { reason: words, changes: [{ kind: 'add-text', words }] }, { agent: 'Luna' })
  return { proposal: (drafted.json!.proposal as Proposal).id, outcomes: [{ n: 1, state: 'accepted' as const, made: 'made-' + words }] }
}

/** A tab on the computer, a phone listening through the private link, and saves sent through the link by either device. */
async function together() {
  const s = await startProposalServer()
  const link = await start(s.dir)
  const tab = await connectTab(s, s.boardFile)
  await says(tab, s, { busy: false })
  const heard: Array<{ type: string }> = []
  const listener = new WebSocket(`ws://127.0.0.1:${link.port}/api/live?role=tab&vault=${s.key}&board=phone`, { headers: { ...as(phone), origin } })
  listener.on('message', data => heard.push(JSON.parse(String(data))))
  await once(listener, 'open')
  return {
    s, link, tab, heard,
    /** A save of the studio board with `change` made to it. */
    saveOf: (change: Partial<BoardState>, base = s.boardRev) => ({ ...wholeSave({ ...s.boardDoc, ...change }, base, 'naky', s.boardId), id: s.boardId }),
    save: (ip: string, body: object, headers = {}) => sendHttp(link.port, 'POST', boardPath(s) + '/save', { ...writing(ip, s.key), ...headers }, JSON.stringify(body)),
    /** The changed boards the tab and the phone have heard of by now. */
    told: async () => {
      for (const ws of [tab.ws, listener]) {
        const pong = once(ws, 'pong')
        ws.ping()
        await pong
      }
      const [toTab, toPhone] = [tab.messages, heard].map(all => all.filter(m => m.type === 'board-changed'))
      return { tab: toTab!, phone: toPhone! }
    },
    close: async () => {
      tab.close()
      listener.terminate()
      link.close()
      await s.close()
    },
  }
}

it('tells the tabs and the phones of a phone’s save, and what it was made from', async () => {
  const t = await together()
  const { s } = t
  try {
    const [accept, next] = [await waiting(s), await waiting(s, 'Date')]
    const asked = () => [t.tab.messages, t.heard].map(all => all.filter(m => m.type === 'proposals').length)
    await t.told()
    const before = asked()
    const body = t.saveOf({ objects: s.boardDoc.objects.slice(0, -1) })
    expect((await t.save(phone, { ...body, accept })).json).toMatchObject({ ok: true, rev: body.rev })
    const change = { type: 'board-changed', boardId: s.boardId, boardFile: s.boardFile, base: s.boardRev, rev: body.rev }
    expect(await t.told()).toEqual({ tab: [change], phone: [change] })
    expect(asked()).toEqual(before.map(n => n + 1)) // and that a proposal no longer waits
    // A refused save is told to nobody.
    expect((await t.save(phone, { ...t.saveOf({ title: 'Older' }), accept: next })).json).toMatchObject({ error: 'conflict' })
    expect(await t.told()).toEqual({ tab: [change], phone: [change] })
  } finally { await t.close() }
})

it('refuses a phone’s save before writing anything while a tab is being edited, and takes it once the tab is idle', async () => {
  const t = await together()
  const { s, tab } = t
  try {
    const drafted = await postDraft(s, s.boardFile, { reason: 'Credit', changes: [{ kind: 'add-text', words: 'Credit' }] }, { agent: 'Luna' })
    const { id } = drafted.json!.proposal as Proposal
    const body = { ...t.saveOf({ objects: s.boardDoc.objects.slice(0, -1) }), accept: await waiting(s, 'Date') }
    await says(tab, s, { busy: true })
    const before = contents(s.dir)
    expect(await t.save(phone, body)).toMatchObject({ status: 409, json: { ok: false, error: 'being-edited' } })
    expect(contents(s.dir)).toEqual(before)
    expect(await t.told()).toEqual({ tab: [], phone: [] })

    // Reading, rejecting and answering go on.
    const post = (at: string, data: object) => sendHttp(t.link.port, 'POST', boardPath(s) + at, writing(phone, s.key), JSON.stringify(data))
    expect((await sendHttp(t.link.port, 'GET', boardPath(s), as(phone))).status).toBe(200)
    expect((await post(`/proposals/${id}/outcomes`, { outcomes: [{ n: 1, state: 'rejected' }] })).status).toBe(200)
    expect((await callTool(s.dir, 'ask_question', { board: s.boardFile, items: ['K4'], words: 'Finish?', choices: ['Matte', 'Gloss'] }, { agent: 'Luna' })).isError).toBe(false)
    const cards = '/requests?id=' + s.boardId
    const [card] = (await sendHttp(t.link.port, 'GET', boardPath(s) + cards, as(phone))).json!.cards as Array<{ id: string; version: number }>
    expect((await post(cards, { action: 'choose', id: card!.id, version: card!.version, choice: 'Matte' })).json).toMatchObject({ ok: true })

    await says(tab, s, { busy: false })
    expect((await t.save(phone, body)).json).toMatchObject({ ok: true })
    // A save that landed and is asked about again, its answer lost, is still a yes, whatever the tab does since.
    await says(tab, s, { busy: true })
    expect((await t.save(phone, { ...body, mine: [body.rev] })).json).toMatchObject({ ok: true, rev: body.rev })
  } finally { await t.close() }
})

it('does not wait for a tab that has stopped saving, or for one on another board', async () => {
  const t = await together()
  const { s } = t
  try {
    await says(t.tab, s, { busy: true, readOnly: true })
    const other = await connectTab(s, 'Another.board.jsonl', 'other')
    expect(s.hub.hasBusyBoard(s.boardFile, s.boardId)).toBe(true) // an agent's direct edit still waits
    expect((await t.save(phone, { ...t.saveOf({ objects: s.boardDoc.objects.slice(1) }), accept: await waiting(s) })).json).toMatchObject({ ok: true })
    other.close()
  } finally { await t.close() }
})

it('marks every save of a phone and none of a Mac, whatever their pages send', async () => {
  const t = await together()
  const { s } = t
  try {
    await says(t.tab, s, { busy: true })
    const plain = t.saveOf({ objects: s.boardDoc.objects.slice(1) })
    const body = { ...plain, accept: await waiting(s) }
    for (const headers of [{}, { 'X-Yuriful-Phone': '' }, { 'X-Yuriful-Phone': '0' }, { 'x-yuriful-phone': 'false' }, { Connection: 'X-Yuriful-Phone' }]) {
      expect((await t.save(phone, body, headers)).json, JSON.stringify(headers)).toMatchObject({ error: 'being-edited' })
      expect((await t.save(phone, plain, headers)).status, JSON.stringify(headers)).toBe(400)
    }
    // A Mac's save goes in beside a busy tab as before. Phones hear of it and tabs don't.
    expect((await t.save(mac, plain, { 'X-Yuriful-Phone': '1' })).json).toMatchObject({ ok: true, rev: body.rev })
    expect(await t.told()).toEqual({ tab: [], phone: [{ type: 'board-changed', boardId: s.boardId, boardFile: s.boardFile, base: s.boardRev, rev: body.rev }] })
  } finally { await t.close() }
})

it('tells phones at once of a save or a rename made on the computer, and tells tabs nothing new', async () => {
  const t = await together()
  const { s } = t
  try {
    const body = t.saveOf({ objects: s.boardDoc.objects.slice(1) })
    expect((await apiRequest(s, 'POST', boardPath(s) + '/save', body)).json).toMatchObject({ ok: true })
    const saved = { type: 'board-changed', boardId: s.boardId, boardFile: s.boardFile, base: s.boardRev, rev: body.rev }
    expect(await t.told()).toEqual({ tab: [], phone: [saved] })
    const renamed = (await apiRequest(s, 'POST', boardPath(s) + '/rename', { id: s.boardId, title: 'Night sleeves' })).json!
    const told = await t.told()
    expect(told.phone[1]).toMatchObject({ boardId: s.boardId, boardFile: renamed.file, base: body.rev, title: 'Night sleeves' })
    expect(told.tab).toEqual([])
  } finally { await t.close() }
})

/** Holds a proposal's file as another program does: Windows refuses to replace it. Elsewhere the refusal is made. */
async function holdProposal(s: ProposalServer, id: string): Promise<() => Promise<void>> {
  if (process.platform === 'win32') return holdExclusively(path.join(s.dir, '.yuriful', 'proposals', s.boardId, id + '.json'), 'Read')
  const rename = fs.renameSync
  const held = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (path.basename(String(to)) === id + '.json') throw Object.assign(Error('held'), { code: 'EPERM', syscall: 'rename' })
    rename(from, to)
  })
  return async () => held.mockRestore()
}

it('counts what a phone accepted as accepted everywhere while the proposal’s file is held, and records it once it is free', async () => {
  const s = await startProposalServer()
  let release = async () => {}
  try {
    const accept = await waiting(s)
    const text = { type: 'text' as const, id: 'made-Credit', text: 'Credit', left: 0, top: 0, angle: 0, width: 200, fontSize: 16 }
    const body = { ...wholeSave({ ...s.boardDoc, objects: [...s.boardDoc.objects, text] }, s.boardRev, 'naky', s.boardId), id: s.boardId, accept }
    const seen = async () => ({
      count: (await s.vault.list()).boards.find(b => b.id === s.boardId)!.pending,
      inbox: (await agentInbox(s.vault)).proposals.length,
      agent: String(JSON.stringify(await callTool(s.dir, 'list_proposals'))).includes(accept.proposal),
      waiting: await s.vault.proposals(s.boardFile, 'pending'),
    })
    expect(await seen()).toMatchObject({ count: 1, inbox: 1, agent: true, waiting: { proposals: [{ id: accept.proposal }] } })
    release = await holdProposal(s, accept.proposal)
    expect(await s.vault.save(s.boardFile, body)).toMatchObject({ ok: true })
    const nothing = { count: 0, inbox: 0, agent: false, waiting: { ok: true, proposals: [] } }
    expect(await seen()).toMatchObject(nothing)
    expect(decisions(s)).toEqual({ Credit: [undefined] }) // the file itself still says it waits
    expect(await s.vault.proposals(s.boardFile, 'all')).toMatchObject({ proposals: [{ items: [{ outcome: { state: 'accepted', made: 'made-Credit' } }] }] })
    for (const state of ['accepted', 'rejected']) {
      expect(await s.vault.decideProposal(s.boardFile, accept.proposal, [{ n: 1, state }])).toMatchObject({ ok: false, error: 'invalid-outcomes' })
    }
    // Sent again it is done, and another phone's Accept of the same rows is a second decision.
    expect(await s.vault.save(s.boardFile, body)).toMatchObject({ ok: true, rev: body.rev })
    const other = { ...wholeSave({ ...s.boardDoc, objects: [...s.boardDoc.objects, { ...text, id: 'twice' }] }, body.rev, 'naky', s.boardId), id: s.boardId, accept }
    expect(await s.vault.save(s.boardFile, other)).toMatchObject({ ok: false, error: 'decided' })
    // A save on the computer meanwhile changes nothing about it.
    const later = { ...wholeSave({ ...s.boardDoc, title: 'Moved on' }, body.rev, 'naky', s.boardId), id: s.boardId }
    const moved = await s.vault.save(s.boardFile, later)
    if (!moved.ok) throw Error(moved.error)
    s.boardFile = moved.file
    expect(await seen()).toMatchObject(nothing)
    await release()
    release = async () => {}
    expect(await seen()).toMatchObject(nothing)
    expect(decisions(s)).toEqual({ Credit: [['accepted', 'made-Credit']] })
    expect(fs.readdirSync(path.join(s.dir, '.yuriful', 'local', 'naky', 'accepting'))).toEqual([])
  } finally {
    await release()
    await s.close()
  }
}, 60_000)

it('stops a phone’s save when a tab starts editing just before the file is replaced', async () => {
  const dir = tempDir()
  let editing = false
  const vault = await Vault.open(dir, { device: 'naky', onStep(step) { if (step === 'temp') editing = true } })
  try {
    const board = { title: 'Study', frames: [], objects: [] }
    const first = await vault.save('new', wholeSave(board, null, 'naky', 'board-1'))
    if (!first.ok) throw Error(first.error)
    editing = false
    const next = { ...wholeSave({ ...board, title: 'Study two' }, first.rev, 'naky', 'board-1'), id: 'board-1' }
    const before = contents(path.join(dir, 'boards'))
    expect(await vault.save(first.file, next, undefined, () => editing)).toEqual({ ok: false, error: 'being-edited' })
    expect(contents(path.join(dir, 'boards'))).toEqual(before)
    expect(await vault.save(first.file, next, undefined, () => false)).toMatchObject({ ok: true })
  } finally {
    vault.close()
    removeDir(dir)
  }
})

it('gives a refused save a sentence, whoever refused it', async () => {
  const t = await together()
  const { s, link, tab } = t
  vi.stubGlobal('fetch', phoneFetch(link.port, []))
  const store = new HttpBoardStore({ baseUrl: 'http://127.0.0.1:' + link.port, vault: { key: s.key, folder: 'x' }, board: s.boardFile })
  try {
    const loaded = (await store.load())!
    const doc = { ...loaded.doc, objects: loaded.doc.objects.slice(1) }
    const accept = await waiting(s)
    const outcome = (d = doc, bytes: Parameters<HttpBoardStore['save']>[2] = () => undefined) => store.save(d, loaded.token, bytes, undefined, accept).then(() => 'saved', (e?: Error) => e?.message)
    await says(tab, s, { busy: true })
    expect(await outcome()).toBe(BEING_EDITED)
    await says(tab, s, { busy: false })
    // A proposed picture that has gone from the folder: the link takes no upload from a phone.
    const image = { ...loaded.doc.objects.find(o => o.type === 'image')!, id: 'late', assetId: 'gone01', code: 'Z9' }
    const asset = { id: 'gone01', name: 'gone.png', type: 'image/png', bytes: new Uint8Array(makePng(4, 4)).buffer }
    expect(await outcome({ ...doc, objects: [...doc.objects, image] }, id => id === 'gone01' ? asset : undefined)).toBe(NOT_ACCEPTED)
    for (const status of [400, 403, 404]) {
      vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: false, error: 'refused' }), { status }))
      expect(await outcome(), String(status)).toBe(NOT_ACCEPTED)
    }
    vi.stubGlobal('fetch', phoneFetch(link.port, []))
    expect(await outcome()).toBe('saved')
    expect(await outcome({ ...doc, title: 'Again' })).toBe(ALREADY_DECIDED)
  } finally { await t.close() }
})

// Rule D3: accepting on a phone is one request, and one decision of the board and the proposal.

/** What each proposal of the board came to, by its reason. */
const decisions = (s: ProposalServer) => Object.fromEntries(readStoredProposals(s.dir, s.boardId).map(p => [p.reason, p.items.map(i => i.outcome && [i.outcome.state, i.outcome.made])]))
const wordsIn = async (s: ProposalServer) => {
  const loaded = await s.vault.load(s.boardFile)
  if (loaded.state !== 'ok') throw Error(loaded.state)
  const read = readBoardFile(loaded.text)
  if (!read.ok) throw Error(read.detail)
  return read.board.objects.flatMap(o => o.type === 'text' ? [o.text] : [])
}

describe('D3: an Accept on a phone', () => {
  const added = (t: Awaited<ReturnType<typeof together>>, id: string, base = t.s.boardRev) =>
    t.saveOf({ objects: [...t.s.boardDoc.objects, { type: 'text', id, text: 'By ' + id, left: 40, top: 900, angle: 0, width: 200, fontSize: 16 }] }, base)
  const outcomes = (t: Awaited<ReturnType<typeof together>>, id: string, list: object[]) =>
    sendHttp(t.link.port, 'POST', `${boardPath(t.s)}/proposals/${id}/outcomes`, writing(phone, t.s.key), JSON.stringify({ outcomes: list }))

  it('stores the board and the outcome with one request', async () => {
    const t = await together()
    try {
      const accept = await waiting(t.s)
      expect((await t.save(phone, { ...added(t, 'made-Credit'), accept })).json).toMatchObject({ ok: true })
      expect(await wordsIn(t.s)).toContain('By made-Credit')
      expect(decisions(t.s)).toEqual({ Credit: [['accepted', 'made-Credit']] })
    } finally { await t.close() }
  })

  it('is applied once when two phones accept at the same moment', async () => {
    const t = await together()
    try {
      const accept = await waiting(t.s)
      const both = await Promise.all(['one', 'two'].map(id =>
        t.save(phone, { ...added(t, id), accept: { ...accept, outcomes: [{ n: 1, state: 'accepted', made: id }] } })))
      expect(both.map(r => r.json!.ok).sort()).toEqual([false, true])
      expect(both.find(r => !r.json!.ok)).toMatchObject({ status: 409, json: { error: 'decided' } })
      const won = both[0]!.json!.ok ? 'one' : 'two'
      expect((await wordsIn(t.s)).filter(w => w.startsWith('By '))).toEqual(['By ' + won])
      expect(decisions(t.s)).toEqual({ Credit: [['accepted', won]] })
    } finally { await t.close() }
  })

  it('writes nothing after a Reject, and a Reject after it changes nothing', async () => {
    const t = await together()
    try {
      const [first, second] = [await waiting(t.s), await waiting(t.s, 'Date')]
      expect((await outcomes(t, first.proposal, [{ n: 1, state: 'rejected' }])).status).toBe(200)
      const before = contents(t.s.dir)
      expect(await t.save(phone, { ...added(t, 'late'), accept: first })).toMatchObject({ status: 409, json: { error: 'decided' } })
      expect(contents(t.s.dir)).toEqual(before)
      expect(await t.told()).toEqual({ tab: [], phone: [] })

      expect((await t.save(phone, { ...added(t, 'made-Date'), accept: second })).json).toMatchObject({ ok: true })
      expect((await outcomes(t, second.proposal, [{ n: 1, state: 'rejected' }])).json).toMatchObject({ ok: false })
      expect(decisions(t.s)).toEqual({ Credit: [['rejected', undefined]], Date: [['accepted', 'made-Date']] })
    } finally { await t.close() }
  })

  it('is one of the two when a Reject arrives at the same moment', async () => {
    const t = await together()
    try {
      const accept = await waiting(t.s)
      const [saved] = await Promise.all([t.save(phone, { ...added(t, 'raced'), accept }), outcomes(t, accept.proposal, [{ n: 1, state: 'rejected' }])])
      expect(decisions(t.s).Credit![0]![0]).toBe(saved.json!.ok ? 'accepted' : 'rejected')
      expect((await wordsIn(t.s)).includes('By raced')).toBe(saved.json!.ok)
    } finally { await t.close() }
  })

  it('is answered as done when it is sent again, also after the board moved on, and never applied twice', async () => {
    const t = await together()
    try {
      const body = { ...added(t, 'made-Credit'), accept: await waiting(t.s) }
      expect((await t.save(phone, body)).json).toMatchObject({ ok: true })
      expect((await t.save(phone, { ...body, mine: [body.rev] })).json).toMatchObject({ ok: true, rev: body.rev })
      const gone = t.saveOf({ objects: t.s.boardDoc.objects.slice(1) }, body.rev)
      expect((await t.save(mac, gone)).json).toMatchObject({ ok: true })
      expect((await t.save(phone, body)).json).toMatchObject({ ok: true, rev: body.rev })
      expect(await wordsIn(t.s)).not.toContain('By made-Credit')
      // Another save for the same rows is a second decision.
      expect((await t.save(phone, { ...added(t, 'again', gone.rev), accept: body.accept })).json).toMatchObject({ error: 'decided' })
    } finally { await t.close() }
  })

  it('is refused with nothing written unless it accepts rows of a proposal on this board', async () => {
    const t = await together()
    try {
      const accept = await waiting(t.s)
      const before = contents(t.s.dir)
      const body = added(t, 'x')
      for (const bad of [undefined, null, 'x', {}, { ...accept, proposal: 'none' }, { ...accept, proposal: '../x' }, { ...accept, outcomes: [] }, { proposal: accept.proposal },
        { ...accept, outcomes: [{ n: 1, state: 'rejected' }] }, { ...accept, outcomes: [{ n: 2, state: 'accepted' }] }, { ...accept, outcomes: [null] }]) {
        expect([bad, (await t.save(phone, { ...body, accept: bad })).status]).toEqual([bad, 400])
      }
      expect(contents(t.s.dir)).toEqual(before)
    } finally { await t.close() }
  })
})

it.each([
  ['image', false], ['temp', false], ['move', true], ['history', true], ['answer', true],
] as const)('settles an Accept that Yuriful stopped in the middle of, at “%s”, when it starts again', async (stop, landed) => {
  const dir = tempDir()
  let armed = false
  const first = await Vault.open(dir, { device: 'naky', onStep(step) { if (armed && step === stop) throw Error('stopped') } })
  try {
    const board = { title: 'Study', frames: [], objects: [] }
    const made = await first.save('new', wholeSave(board, null, 'naky', 'board-1'))
    if (!made.ok) throw Error(made.error)
    const drafted = await first.propose(made.file, { reason: 'Credit', changes: [{ kind: 'add-text', words: 'Credit' }] }, 'Luna')
    if (!('ok' in drafted) || !drafted.ok) throw Error('no draft')
    const text = { type: 'text' as const, id: 'made-1', text: 'Credit', left: 0, top: 0, angle: 0, width: 200, fontSize: 16 }
    const accept = { proposal: drafted.proposal.id, outcomes: [{ n: 1, state: 'accepted' as const, made: 'made-1' }] }
    const body = { ...wholeSave({ ...board, objects: [text] }, made.rev, 'naky', 'board-1'), id: 'board-1', accept }
    armed = true
    await expect(first.save(made.file, body)).rejects.toThrow('stopped')
    first.abandon()

    const again = await Vault.open(dir, { device: 'naky' })
    try {
      const [stored] = readStoredProposals(dir, 'board-1')
      expect(stored!.items[0]!.outcome).toEqual(landed ? { state: 'accepted', at: expect.any(Number), made: 'made-1' } : undefined)
      expect(await again.load(made.file)).toMatchObject({ rev: landed ? body.rev : made.rev })
      expect(fs.readdirSync(path.join(dir, '.yuriful', 'local', 'naky', 'accepting'))).toEqual([])
      // Sent again, it is done now if it was not then.
      expect(await again.save(made.file, body)).toMatchObject({ ok: true, rev: body.rev })
      expect(readStoredProposals(dir, 'board-1')[0]!.items[0]!.outcome).toMatchObject({ state: 'accepted', made: 'made-1' })
    } finally { again.close() }
  } finally { removeDir(dir) }
})

// The words go back to what they once were, so the board to be saved has the revision of an older one.
it.each([
  ['image', false], ['temp', false], ['move', true], ['history', true], ['answer', true],
] as const)('takes no older board for the one an Accept was to save, stopped at “%s”', async (stop, landed) => {
  const dir = tempDir()
  let armed = false
  const first = await Vault.open(dir, { device: 'naky', onStep(step) { if (armed && step === stop) throw Error('stopped') } })
  try {
    const saying = (words: string) => ({ title: 'Study', frames: [], objects: [{ type: 'text' as const, id: 'card', text: words, left: 0, top: 0, angle: 0, width: 200, fontSize: 16 }] })
    const once = await first.save('new', wholeSave(saying('After'), null, 'naky', 'board-1'))
    if (!once.ok) throw Error(once.error)
    const now = await first.save(once.file, { ...wholeSave(saying('Before'), once.rev, 'naky', 'board-1'), id: 'board-1' })
    if (!now.ok) throw Error(now.error)
    const drafted = await first.propose(once.file, { reason: 'Words', changes: [{ kind: 'words', item: 'card', words: 'After' }] }, 'Luna')
    if (!('ok' in drafted) || !drafted.ok) throw Error('no draft')
    const accept = { proposal: drafted.proposal.id, outcomes: [{ n: 1, state: 'accepted' as const }] }
    const body = { ...wholeSave(saying('After'), now.rev, 'naky', 'board-1'), id: 'board-1', accept }
    expect(body.rev).toBe(once.rev)
    armed = true
    await expect(first.save(once.file, body)).rejects.toThrow('stopped')
    first.abandon()

    const again = await Vault.open(dir, { device: 'naky' })
    try {
      expect(readStoredProposals(dir, 'board-1')[0]!.items[0]!.outcome?.state).toBe(landed ? 'accepted' : undefined)
      expect(await again.load(once.file)).toMatchObject({ rev: landed ? body.rev : now.rev })
      expect(await again.proposals(once.file, 'pending')).toMatchObject({ proposals: landed ? [] : [{ id: accept.proposal }] })
      expect(await again.save(once.file, body)).toMatchObject({ ok: true, rev: body.rev })
      expect(readStoredProposals(dir, 'board-1')[0]!.items[0]!.outcome?.state).toBe('accepted')
    } finally { again.close() }
  } finally { removeDir(dir) }
})
