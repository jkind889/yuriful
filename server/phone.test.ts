import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, it } from 'vitest'
import { checkedVideo } from './videoCapture.ts'
import { phoneServer } from './phone.ts'
import { apiRequest, makePng, startProposalServer } from './proposals.testkit.ts'

const host = 'studio.example.ts.net:8443'
const login = 'owner@example.org'
const origin = 'https://' + host
const identity = { host, 'tailscale-user-login': login }

async function start(dir: string) {
  const server = phoneServer(dir, host, login)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  function request(route: string, headers: Record<string, string>, body?: string | Buffer) {
    return new Promise<{status: number; body: string; csp?: string}>((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, method: body === undefined ? 'GET' : 'POST', path: route, headers }, res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { text += chunk })
        res.on('end', () => resolve({ status: res.statusCode!, body: text, ...(route === '/' && { csp: String(res.headers['content-security-policy']) }) }))
      })
      req.on('error', reject)
      req.end(body)
    })
  }
  const html = await request('/', identity)
  const key = html.body.match(/name="session" content="([a-f0-9]+)"/)?.[1]
  if (!key) throw Error('Missing session')
  const submit = { ...identity, origin, 'x-yuriful-capture': key, 'content-type': 'text/plain;charset=UTF-8' }
  return { server, request, submit, html }
}

it('only the signed-in owner and current page can submit, even after opening another folder', async () => {
  const a = await start('absent')
  const b = await start('other')
  try {
    expect((await a.request('/', { host })).status).toBe(403)
    expect((await a.request('/', { ...identity, 'tailscale-user-login': 'guest' })).status).toBe(403)
    expect((await a.request('/', { ...identity, host: 'localhost' })).status).toBe(403)
    for (const route of ['/api/stash', '/api/inbox', '/api/agent-inbox']) {
      expect((await a.request(route, identity)).status).toBe(404)
    }
    expect((await a.request('/capture', identity)).status).toBe(404)
    expect((await a.request('/capture', { ...a.submit, origin: 'https://other.test' }, 'draft')).status).toBe(403)
    expect((await b.request('/capture', a.submit, 'draft')).status).toBe(403)
    expect((await a.request('/capture', a.submit, 'draft')).status).toBe(503)
  } finally {
    a.server.close()
    b.server.close()
  }
})

it('sends only captures to a real vault and returns no board data or local credentials', async () => {
  const vault = await startProposalServer()
  const { request, server, submit } = await start(vault.dir)
  try {
    const board = path.join(vault.dir, 'boards', vault.boardFile)
    const before = fs.readFileSync(board)
    const image = { ...submit, 'content-type': 'application/octet-stream' }
    expect((await request('/capture', image, 'broken')).status).toBe(400)
    expect((await request('/capture', submit, 'a'.repeat(200_001))).status).toBe(400)
    const action = '{"action":"list"}'
    expect((await request('/capture', { ...submit, 'content-type': 'application/json' }, action)).status).toBe(400)
    const ok = { status: 200, body: 'Saved to Stash.' }
    expect(await request('/capture', submit, action)).toEqual(ok)
    expect(await request('/capture', submit, 'http://127.0.0.1/idea')).toEqual(ok)
    expect(await request('/capture', image, makePng(18, 24))).toEqual(ok)
    const saved = await apiRequest(vault, 'GET', '/api/stash')
    expect(saved.json?.items).toHaveLength(3)
    expect(saved.json?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'Phone', text: action }),
      expect.objectContaining({ url: 'http://127.0.0.1/idea' }),
      expect.objectContaining({ image: expect.objectContaining({ width: 18, height: 24 }) }),
    ]))
    expect(fs.readFileSync(board)).toEqual(before)
  } finally {
    server.close()
    await vault.close()
  }
})

it('streams only matching phone videos, with a private receipt and a local preview', async () => {
  const vault = await startProposalServer()
  const { request, server, submit, html } = await start(vault.dir)
  try {
    expect(html.csp).toContain('media-src blob:')
    expect(html.body).toContain('image/*,video/mp4,video/webm')
    const headers = { ...submit, 'content-type': 'video/mp4', 'x-yuriful-name': encodeURIComponent('夏 day.mp4') }
    expect((await request('/capture', headers, 'broken')).status).toBe(400)
    expect((await request('/capture', { ...headers, 'content-length': String(100 * 1024 * 1024 + 1) }, '')).status).toBe(413)
    const bytes = Buffer.alloc(150_000)
    bytes.write('ftypisom', 4)
    expect(await request('/capture', headers, bytes)).toEqual({ status: 200, body: 'Saved to Stash.' })
    expect((await request('/capture', { ...submit, 'content-type': 'video/webm' }, Buffer.from('1a45dfa3', 'hex'))).status).toBe(200)
    const saved = await apiRequest(vault, 'GET', '/api/stash')
    expect(saved.json?.items).toHaveLength(2)
    expect(saved.json?.items).toContainEqual(expect.objectContaining({
      source: 'Phone', video: expect.objectContaining({ name: '夏 day.mp4', type: 'video/mp4', size: bytes.length }),
    }))
  } finally {
    server.close()
    await vault.close()
  }
})

it('accepts exactly 100 MB in a chunked video and refuses the next byte', async () => {
  const chunk = Buffer.alloc(1024 * 1024)
  chunk.write('ftypisom', 4)
  async function* body(extra: boolean) {
    yield chunk.subarray(0, 5)
    yield chunk.subarray(5)
    for (let i = 1; i < 100; i++) yield chunk
    if (extra) yield Buffer.of(0)
  }
  const count = async (extra: boolean) => {
    let size = 0
    for await (const bytes of checkedVideo(body(extra), 'video/mp4')) size += bytes.length
    return size
  }
  expect(await count(false)).toBe(100 * 1024 * 1024)
  await expect(count(true)).rejects.toMatchObject({ status: 413 })
})
