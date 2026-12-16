import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, it } from 'vitest'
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
    return new Promise<{status: number; body: string}>((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, method: body === undefined ? 'GET' : 'POST', path: route, headers }, res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { text += chunk })
        res.on('end', () => resolve({ status: res.statusCode!, body: text }))
      })
      req.on('error', reject)
      req.end(body)
    })
  }
  const html = await request('/', identity)
  const key = html.body.match(/name="session" content="([a-f0-9]+)"/)?.[1]
  if (!key) throw Error('Missing session')
  const submit = { ...identity, origin, 'x-yuriful-capture': key, 'content-type': 'text/plain;charset=UTF-8' }
  return { server, request, submit }
}

it('only the signed-in owner and current page can submit, even after opening another folder', async () => {
  const a = await start('absent')
  const b = await start('other')
  try {
    expect((await a.request('/', { host })).status).toBe(403)
    expect((await a.request('/', { ...identity, 'tailscale-user-login': 'guest' })).status).toBe(403)
    expect((await a.request('/', { ...identity, host: 'localhost' })).status).toBe(403)
    expect((await a.request('/api/inbox', identity)).status).toBe(404)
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
    const ok = { status: 200, body: 'Saved to Inbox.' }
    expect(await request('/capture', submit, action)).toEqual(ok)
    expect(await request('/capture', submit, 'http://127.0.0.1/idea')).toEqual(ok)
    expect(await request('/capture', image, makePng(18, 24))).toEqual(ok)
    const saved = await apiRequest(vault, 'GET', '/api/inbox')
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
