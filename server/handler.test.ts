// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { diffBoards } from '../src/model/ops.ts'
import { compactOps } from '../src/model/opsCompact.ts'
import { createVaultHandler, tokenCookie } from './handler.ts'
import { board, note, picture, removeDir, sha, tempDir, wholeSave } from './testing.ts'
import { Vault } from './vault.ts'

let dir: string
let vault: Vault
let server: http.Server
let port: number
let passedOn: string[]

beforeEach(async () => {
  dir = tempDir('yuriful-handler-')
  vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 200 })
  const handler = createVaultHandler(vault)
  passedOn = []
  server = http.createServer((req, res) =>
    handler(req, res, () => {
      passedOn.push(req.url ?? '')
      res.end('the page')
    }),
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterEach(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
  vault.close()
  removeDir(dir)
})

function send(method: string, target: string, headers: Record<string, string> = {}, body?: string | Buffer): Promise<{ status: number; json: Record<string, unknown> | null; text: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(body)
    const req = http.request(
      { host: '127.0.0.1', port, path: target, method, headers: { Host: `127.0.0.1:${port}`, ...headers, ...(data && { 'Content-Length': String(data.length) }) } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json: Record<string, unknown> | null = null
          try {
            json = JSON.parse(text) as Record<string, unknown>
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 0, json, text })
        })
      },
    )
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

const auth = () => ({ Authorization: `Bearer ${vault.token}` })
const imageBody = (head: object, bytes: number[]) => Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), Buffer.from(bytes)])

describe('rule 28 on every route', () => {
  const routes: Array<[string, string, string | Buffer | undefined]> = [
    ['GET', '/api/vault', undefined],
    ['GET', '/api/boards', undefined],
    ['GET', '/api/boards/A.board.jsonl', undefined],
    ['GET', '/api/assets/cover-a1.png', undefined],
    ['PUT', '/api/assets/a1?board=new', imageBody({ name: 'cover.png', type: 'image/png', base: null, ids: [] }, [1])],
    ['POST', '/api/boards/new/save', JSON.stringify(wholeSave(board('Refused'), null, 'naky'))],
    ['POST', '/api/boards/A.board.jsonl/save', JSON.stringify(wholeSave(board('Refused'), sha('any'), 'naky'))],
    ['GET', '/api/nothing-here', undefined],
  ]

  for (const [method, route, body] of routes) {
    it(`${method} ${route}: refused without the token, with a wrong one, from another name, port or page; nothing written`, async () => {
      const before = JSON.stringify(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort())
      const cases: Array<[number, Record<string, string>]> = [
        [401, {}],
        [401, { Authorization: 'Bearer wrong' }],
        [401, { Cookie: 'yuriful_token=wrong; other=1' }],
        [403, { ...auth(), Host: `evil.example:${port}` }],
        [403, { ...auth(), Host: `localhost:${port + 1}` }],
        [403, { ...auth(), Host: 'localhost' }],
        [403, { ...auth(), Origin: 'https://evil.example' }],
        [403, { ...auth(), Origin: 'null' }],
        [403, { ...auth(), Origin: `http://localhost:${port + 1}` }],
        [403, { ...auth(), Origin: `https://127.0.0.1:${port}` }],
        [403, { ...auth(), 'Sec-Fetch-Site': 'cross-site' }],
        [403, { ...auth(), Referer: 'https://evil.example/page' }],
        [403, { ...auth(), Referer: `http://localhost:${port + 1}/` }],
        [403, { ...auth(), Referer: 'not an address' }],
      ]
      for (const [status, headers] of cases) {
        const res = await send(method, route, headers, body)
        expect(res.status, JSON.stringify(headers)).toBe(status)
      }
      expect(JSON.stringify(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort())).toBe(before)
    })
  }

  it('answers the cookie and the bearer token, from its own page or none, by any of its own names', async () => {
    const accepted: Array<Record<string, string>> = [
      { Cookie: `other=1; yuriful_token=${vault.token}` },
      { ...auth(), Origin: `http://localhost:${port}` },
      { ...auth(), Host: `localhost:${port}`, 'Sec-Fetch-Site': 'same-origin' },
      { ...auth(), Host: `[::1]:${port}`, Origin: `http://[::1]:${port}` },
      { ...auth(), Referer: `http://127.0.0.1:${port}/index.html?x=1` },
      { ...auth(), Origin: `http://localhost:${port}`, Referer: `http://localhost:${port}/` },
    ]
    for (const headers of accepted) {
      const res = await send('GET', '/api/vault', headers)
      expect(res.status, JSON.stringify(headers)).toBe(200)
      expect(res.json).toMatchObject({ format: 1, folder: path.basename(dir), device: 'naky' })
      expect(res.json).not.toHaveProperty('board') // which boards the folder holds is told by GET /api/boards (B40)
    }
  })

  it('a target that cannot be read as a path is refused like any other without the token, and otherwise answered 400, never thrown', async () => {
    const CRLF = '\r\n'
    const raw = (target: string, headers: string[]) =>
      new Promise<string>((resolve, reject) => {
        const head = [`GET ${target} HTTP/1.1`, `Host: 127.0.0.1:${port}`, ...headers, 'Connection: close', '', ''].join(CRLF)
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => socket.write(head))
        let text = ''
        socket.on('data', (d: Buffer) => (text += d.toString('utf8')))
        socket.on('end', () => resolve(text))
        socket.on('error', reject)
      })
    const status = async (target: string, headers: string[]) => (await raw(target, headers)).split(CRLF)[0]
    const bearer = `Authorization: Bearer ${vault.token}`
    for (const target of ['http://[bad', '//[']) {
      expect(await status(target, []), target).toBe('HTTP/1.1 401 Unauthorized')
      expect(await status(target, ['Origin: https://evil.example']), target).toBe('HTTP/1.1 403 Forbidden')
      expect(await status(target, [bearer, 'Referer: https://evil.example/']), target).toBe('HTTP/1.1 403 Forbidden')
      const answered = await raw(target, [bearer])
      expect(answered.split(CRLF)[0], target).toBe('HTTP/1.1 400 Bad Request')
      expect(answered).toContain('"error":"bad-request"')
    }
    expect(passedOn).toEqual([])
    expect((await send('GET', '/api/vault', auth())).status).toBe(200)
  })

  it('passes anything outside /api/ to the page server untouched, and hands the token as a cookie scripts cannot read', async () => {
    expect((await send('GET', '/index.html')).text).toBe('the page')
    expect(passedOn).toEqual(['/index.html'])
    expect(tokenCookie('abc')).toBe('yuriful_token=abc; Path=/; HttpOnly; SameSite=Strict')
  })
})

describe('each route’s answers and refusals', () => {
  it('refuses a wrong method and an unknown route', async () => {
    expect((await send('POST', '/api/vault', auth(), '{}')).status).toBe(405)
    expect((await send('POST', '/api/boards', auth(), '{}')).status).toBe(405)
    expect((await send('GET', '/api/boards/new/save', auth())).status).toBe(405)
    expect((await send('PUT', '/api/boards/A.board.jsonl', auth(), '{}')).status).toBe(405)
    expect((await send('DELETE', '/api/assets/x', auth())).status).toBe(405)
    // The routes of one board per folder are gone (Slice 3 plan, "Fixed for the tests").
    expect((await send('GET', '/api/board', auth())).status).toBe(404)
    expect((await send('POST', '/api/save', auth(), '{}')).status).toBe(404)
    expect((await send('GET', '/api/nothing-here', auth())).status).toBe(404)
  })

  it('POST /api/boards/<file>/save: every refusal, each with nothing written', async () => {
    const first = wholeSave(board('A', [note('n', 'x')]), null, 'naky')
    expect((await send('POST', '/api/boards/new/save', auth(), JSON.stringify(first))).json).toEqual({ ok: true, rev: first.rev, file: 'A.board.jsonl' })
    const snapshot = () => JSON.stringify(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort().map((f) => [f, fs.statSync(path.join(dir, f)).isFile() ? sha(fs.readFileSync(path.join(dir, f))) : '']))
    const before = snapshot()
    const next = wholeSave(board('A', [note('n', 'y')]), first.rev, 'naky')
    const expectations: Array<[number, string, unknown]> = [
      [400, 'bad-request', 'not json'],
      [400, 'bad-request', { base: first.rev, rev: next.rev }],
      [400, 'bad-request', { ...next, rev: 'short' }],
      [409, 'conflict', { ...next, base: sha('stale') }],
      [409, 'conflict', { ...next, base: null }],
      [412, 'need-board', { base: first.rev, rev: next.rev, ops: compactOps(diffBoards(board('A', [note('n', 'x')]), board('A', [note('n', 'z')]))) }],
      [422, 'missing', wholeSave(board('A', [picture('p', 'ghost-image')]), first.rev, 'naky')],
      [422, 'unstorable', { base: first.rev, rev: sha(`${next.text} `), text: `${next.text} ` }],
    ]
    for (const [status, error, body] of expectations) {
      const res = await send('POST', '/api/boards/A.board.jsonl/save', auth(), typeof body === 'string' ? body : JSON.stringify(body))
      expect(res.status, error).toBe(status)
      expect(res.json?.error, error).toBe(error)
    }
    expect(snapshot()).toBe(before)
  })

  it('POST /api/boards/<file>/save: busy while another program holds the board file (rule 17)', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows refuses to replace a file another program holds open')
    const first = wholeSave(board('A'), null, 'naky')
    await send('POST', '/api/boards/new/save', auth(), JSON.stringify(first))
    const fd = fs.openSync(path.join(dir, 'boards', 'A.board.jsonl'), 'r')
    try {
      const res = await send('POST', '/api/boards/A.board.jsonl/save', auth(), JSON.stringify(wholeSave(board('B'), first.rev, 'naky')))
      expect(res.status).toBe(503)
      expect(res.json).toEqual({ ok: false, error: 'busy', file: 'A.board.jsonl' })
    } finally {
      fs.closeSync(fd)
    }
  })

  it('PUT /api/assets/<id>?board= and GET /api/assets/<file>: bytes exactly as sent; refusals', async () => {
    const put = await send('PUT', '/api/assets/a1?board=new', auth(), imageBody({ name: 'moodboard: final?.png', type: 'image/png', base: null, ids: ['a1'] }, [0, 10, 13, 255]))
    expect(put.json).toEqual({ ok: true, file: 'moodboard final-a1.png' })
    const got = await new Promise<Buffer>((resolve) => {
      http.get({ host: '127.0.0.1', port, path: `/api/assets/${encodeURIComponent('moodboard final-a1.png')}`, headers: auth() }, (res) => {
        expect(res.headers['content-type']).toBe('image/png')
        expect(res.headers['content-security-policy']).toContain('sandbox')
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks)))
      })
    })
    expect([...got]).toEqual([0, 10, 13, 255])
    expect((await send('PUT', '/api/assets/a2?board=new', auth(), 'no header line')).status).toBe(400)
    // An image names the board it is for: without ?board=, or with a name that is not a board file's, it is refused.
    const named = imageBody({ name: 'x.png', type: 'image/png', base: null, ids: [] }, [1])
    expect((await send('PUT', '/api/assets/a2', auth(), named)).status).toBe(400)
    expect((await send('PUT', '/api/assets/a2?board=..%2Fsecret.board.jsonl', auth(), named)).status).toBe(400)
    expect((await send('PUT', '/api/assets/a2?board=notes.txt', auth(), named)).status).toBe(400)
    // An image for new with a base is refused; one for a board that is not there is that board changed outside.
    expect((await send('PUT', '/api/assets/a2?board=new', auth(), imageBody({ name: 'x.png', type: 'image/png', base: sha('stale'), ids: [] }, [1]))).status).toBe(400)
    const gone = await send('PUT', '/api/assets/a2?board=Gone.board.jsonl', auth(), imageBody({ name: 'x.png', type: 'image/png', base: sha('stale'), ids: [] }, [1]))
    expect([gone.status, gone.json?.error, gone.json?.outside]).toEqual([409, 'conflict', true])
    expect((await send('GET', '/api/assets/missing-a9.png', auth())).status).toBe(404)
    expect((await send('GET', `/api/assets/${encodeURIComponent('../boards/x')}`, auth())).status).toBe(404)
    expect((await send('GET', '/api/assets/%E0%A4%A', auth())).status).toBe(404)
    expect(fs.readdirSync(path.join(dir, 'assets'))).toEqual(['moodboard final-a1.png'])
  })

  it('a save or image over the size limit is answered 413, all of it read, nothing written, and the next request served', async () => {
    const small = createVaultHandler(vault, { save: 200, image: 200 })
    const limited = http.createServer((req, res) => small(req, res))
    await new Promise<void>((resolve) => limited.listen(0, '127.0.0.1', resolve))
    const mainPort = port
    port = (limited.address() as AddressInfo).port
    try {
      const before = JSON.stringify(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort())
      const hugeSave = JSON.stringify(wholeSave(board('A', Array.from({ length: 50 }, (_, i) => note(`n${i}`, 'x'.repeat(100)))), null, 'naky'))
      const save = await send('POST', '/api/boards/new/save', auth(), hugeSave)
      expect(save.status).toBe(413)
      expect(save.json).toMatchObject({ ok: false, error: 'bad-request' })
      const image = await send('PUT', '/api/assets/a1?board=new', auth(), imageBody({ name: 'c.png', type: 'image/png', base: null, ids: ['a1'] }, Array.from({ length: 300_000 }, () => 7)))
      expect(image.status).toBe(413)
      expect(JSON.stringify(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort())).toBe(before)
      expect((await send('GET', '/api/vault', auth())).status).toBe(200)
    } finally {
      port = mainPort
      await new Promise<void>((resolve) => {
        limited.close(() => resolve())
        limited.closeAllConnections()
      })
    }
  })

  it('GET /api/boards/<file>: gone, then the board with where its images are, then newer and unreadable as found', async () => {
    expect((await send('GET', '/api/boards/A.board.jsonl', auth())).json).toEqual({ state: 'gone', device: 'naky' })
    const first = wholeSave(board('A', [picture('p', 'a1')]), null, 'naky')
    expect((await send('POST', '/api/boards/new/save', auth(), JSON.stringify(first))).json?.error).toBe('missing')
    await send('PUT', '/api/assets/a1?board=new', auth(), imageBody({ name: 'c.png', type: 'image/png', base: null, ids: ['a1'] }, [1]))
    await send('POST', '/api/boards/new/save', auth(), JSON.stringify(first))
    expect((await send('GET', '/api/boards/A.board.jsonl', auth())).json).toEqual({ state: 'ok', device: 'naky', file: 'A.board.jsonl', rev: first.rev, text: first.text, images: [['a1', 'c-a1.png']] })
    fs.writeFileSync(path.join(dir, 'boards', 'A.board.jsonl'), '{"yuriful":"board","format":9,"id":"x"}\n')
    expect((await send('GET', '/api/boards/A.board.jsonl', auth())).json).toMatchObject({ state: 'newer' })
    fs.writeFileSync(path.join(dir, 'boards', 'A.board.jsonl'), 'garbage\n')
    expect((await send('GET', '/api/boards/A.board.jsonl', auth())).json).toMatchObject({ state: 'unreadable' })
    expect(fs.readFileSync(path.join(dir, 'boards', 'A.board.jsonl'), 'utf8')).toBe('garbage\n')
  })
})
