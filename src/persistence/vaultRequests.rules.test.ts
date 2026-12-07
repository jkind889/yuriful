// @vitest-environment node
/// <reference types="node" />
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { ABSENT } from './boardStore.ts'
import type { RevisionToken } from './boardStore.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import { makeEntry, none, plainDoc, snapshotTree, withVault } from './vaultRules.testkit.ts'
import { makeBoard } from '../model/opsRules.testkit.ts'

interface CapturedWrite {
  url: string
  method: string
  headers: Record<string, string>
  body: Buffer
}

const STRIPPED_HEADERS = new Set(['authorization', 'cookie', 'origin', 'host', 'referer', 'content-length'])

/**
 * Captures the real write HTTP request that `harness.store().save(...)` would send, without letting it reach
 * the server, so tests exercise an actual write endpoint without hardcoding routes beyond `/api/vault`.
 */
async function captureWriteRequest(
  harness: VaultHarness,
  beforeTitle: string,
  afterTitle: string,
  expected: RevisionToken,
): Promise<CapturedWrite> {
  const realFetch = globalThis.fetch
  let captured: CapturedWrite | undefined
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input.clone() : new Request(input, init)
    if (req.method === 'GET' || req.method === 'HEAD') return realFetch(input, init)
    const headers: Record<string, string> = {}
    req.headers.forEach((value, key) => {
      if (!STRIPPED_HEADERS.has(key.toLowerCase())) headers[key] = value
    })
    const body = Buffer.from(await req.arrayBuffer())
    captured = { url: req.url, method: req.method, headers, body }
    throw new Error('captured write request before network')
  })
  try {
    const before = plainDoc(beforeTitle)
    const after = plainDoc(afterTitle)
    await harness
      .store()
      .save(after, expected, none, makeEntry(before, after, expected, harness.device))
      .catch(() => {})
  } finally {
    spy.mockRestore()
  }
  if (!captured) throw new Error('Expected BoardStore.save() to issue a write HTTP request via fetch')
  return captured
}

/** Sends a raw HTTP/1.1 request over `127.0.0.1` so custom `Host` headers (stripped by Fetch) reach the server verbatim. */
function rawLoopbackRequest(
  port: number,
  targetPath: string,
  method: string,
  headers: Record<string, string>,
  body?: Buffer,
): Promise<{ status: number; bodyText: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: targetPath,
        method,
        headers: body && body.byteLength > 0 ? { ...headers, 'Content-Length': String(body.byteLength) } : headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, bodyText: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('error', reject)
    if (body && body.byteLength > 0) req.write(body)
    req.end()
  })
}

async function expectRefusedAndUnchanged(folder: string, send: () => Promise<{ status: number }>, label: string): Promise<void> {
  const before = snapshotTree(folder)
  const res = await send()
  expect(res.status, `${label}: refused with 4xx`).toBeGreaterThanOrEqual(400)
  expect(res.status, `${label}: refused with 4xx`).toBeLessThan(500)
  expect(snapshotTree(folder), `${label}: vault folder unchanged`).toBe(before)
}

function canConnectTcp(host: string, port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    let done = false
    const finish = (connected: boolean) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(connected)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

describe('rule 28 and grid "Who may ask"', () => {
  it('row 1 (from the app page, with the token): answers /api/vault and writes for both cookie and bearer token', async () => {
    await withVault('yuriful-req-row1-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Initial')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))

      // GET /api/vault with Origin = harness.url, cookie and bearer.
      const resCookie = await fetch(`${harness.url}/api/vault`, {
        headers: { Origin: harness.url, Cookie: `yuriful_token=${harness.token}` },
      })
      expect(resCookie.status).toBe(200)
      expect(await resCookie.json()).toBeTypeOf('object')

      const resBearer = await fetch(`${harness.url}/api/vault`, {
        headers: { Origin: harness.url, Authorization: `Bearer ${harness.token}` },
      })
      expect(resBearer.status).toBe(200)
      expect(await resBearer.json()).toBeTypeOf('object')

      // Write with Origin = harness.url + cookie.
      const writeCookie = await captureWriteRequest(harness, 'Initial', 'Written with cookie', t1)
      const w1 = await fetch(writeCookie.url, {
        method: writeCookie.method,
        headers: { ...writeCookie.headers, Origin: harness.url, Cookie: `yuriful_token=${harness.token}` },
        body: new Uint8Array(writeCookie.body),
      })
      expect(w1.ok).toBe(true)
      // B20: the write retitled the board and its file followed; a new store finds it (a store that follows a rename is step 3d).
      const afterW1 = await harness.store().load()
      expect(afterW1?.doc.title).toBe('Written with cookie')

      // Write with Origin = harness.url + bearer.
      const writeBearer = await captureWriteRequest(harness, 'Written with cookie', 'Written with bearer', afterW1!.token)
      const w2 = await fetch(writeBearer.url, {
        method: writeBearer.method,
        headers: { ...writeBearer.headers, Origin: harness.url, Authorization: `Bearer ${harness.token}` },
        body: new Uint8Array(writeBearer.body),
      })
      expect(w2.ok).toBe(true)
      expect((await harness.store().load())?.doc.title).toBe('Written with bearer')
    })
  })

  it('row 2 (from the app page, without the token): refuses /api/vault and writes (missing or wrong token) and changes nothing', async () => {
    await withVault('yuriful-req-row2-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Protected')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))
      const write = await captureWriteRequest(harness, 'Protected', 'Unauthorized write', t1)

      const badAuthHeaders: Array<[string, Record<string, string>]> = [
        ['no token', { Origin: harness.url }],
        ['wrong cookie token', { Origin: harness.url, Cookie: 'yuriful_token=wrong-token' }],
        ['wrong bearer token', { Origin: harness.url, Authorization: 'Bearer wrong-token' }],
      ]

      for (const [label, auth] of badAuthHeaders) {
        await expectRefusedAndUnchanged(harness.folder, () => fetch(`${harness.url}/api/vault`, { headers: auth }), `GET /api/vault (${label})`)
        await expectRefusedAndUnchanged(
          harness.folder,
          () => fetch(write.url, { method: write.method, headers: { ...write.headers, ...auth }, body: new Uint8Array(write.body) }),
          `write (${label})`,
        )
      }
      expect((await store.load())?.doc.title).toBe('Protected')
    })
  })

  it('row 3 (from a page of any other site, with or without the token): refuses /api/vault and writes and changes nothing', async () => {
    await withVault('yuriful-req-row3-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Origin guarded')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))
      const write = await captureWriteRequest(harness, 'Origin guarded', 'Cross-site write', t1)

      const otherPort = Number(new URL(harness.url).port) === 65534 ? 65533 : Number(new URL(harness.url).port) + 1
      const crossOrigins = ['https://evil.example', `http://127.0.0.1:${otherPort}`]
      const tokenVariants: Array<[string, Record<string, string>]> = [
        ['without token', {}],
        ['with cookie token', { Cookie: `yuriful_token=${harness.token}` }],
        ['with bearer token', { Authorization: `Bearer ${harness.token}` }],
      ]

      for (const origin of crossOrigins) {
        for (const [label, auth] of tokenVariants) {
          const headers = { Origin: origin, ...auth }
          await expectRefusedAndUnchanged(harness.folder, () => fetch(`${harness.url}/api/vault`, { headers }), `GET /api/vault (${origin}, ${label})`)
          await expectRefusedAndUnchanged(
            harness.folder,
            () => fetch(write.url, { method: write.method, headers: { ...write.headers, ...headers }, body: new Uint8Array(write.body) }),
            `write (${origin}, ${label})`,
          )
        }
      }
      expect((await store.load())?.doc.title).toBe('Origin guarded')
    })
  })

  it('row 4 (from no page, with the token): answers /api/vault and writes for bearer and cookie, and refuses without the token', async () => {
    await withVault('yuriful-req-row4-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Script base')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))

      // No Origin, no token -> still refused and changes nothing.
      const blockedWrite = await captureWriteRequest(harness, 'Script base', 'No token script write', t1)
      await expectRefusedAndUnchanged(harness.folder, () => fetch(`${harness.url}/api/vault`), 'GET /api/vault (no origin, no token)')
      await expectRefusedAndUnchanged(
        harness.folder,
        () => fetch(blockedWrite.url, { method: blockedWrite.method, headers: blockedWrite.headers, body: new Uint8Array(blockedWrite.body) }),
        'write (no origin, no token)',
      )

      // No Origin, with bearer token -> answered.
      const resBearer = await fetch(`${harness.url}/api/vault`, { headers: { Authorization: `Bearer ${harness.token}` } })
      expect(resBearer.status).toBe(200)
      expect(await resBearer.json()).toBeTypeOf('object')

      const w1 = await fetch(blockedWrite.url, {
        method: blockedWrite.method,
        headers: { ...blockedWrite.headers, Authorization: `Bearer ${harness.token}` },
        body: new Uint8Array(blockedWrite.body),
      })
      expect(w1.ok).toBe(true)
      // B20: the write retitled the board and its file followed; a new store finds it (a store that follows a rename is step 3d).
      const afterW1 = await harness.store().load()
      expect(afterW1?.doc.title).toBe('No token script write')

      // No Origin, with cookie token -> answered.
      const resCookie = await fetch(`${harness.url}/api/vault`, { headers: { Cookie: `yuriful_token=${harness.token}` } })
      expect(resCookie.status).toBe(200)
      expect(await resCookie.json()).toBeTypeOf('object')

      const write2 = await captureWriteRequest(harness, 'No token script write', 'Cookie script write', afterW1!.token)
      const w2 = await fetch(write2.url, {
        method: write2.method,
        headers: { ...write2.headers, Cookie: `yuriful_token=${harness.token}` },
        body: new Uint8Array(write2.body),
      })
      expect(w2.ok).toBe(true)
      expect((await harness.store().load())?.doc.title).toBe('Cookie script write')
    })
  })

  it('row 5 (addressed by any other Host name): refuses /api/vault and writes even with valid token and changes nothing', async () => {
    await withVault('yuriful-req-row5-', { device: 'naky' }, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Host guarded')
      const t1 = await store.save(b1, ABSENT, none, makeEntry(makeBoard(), b1, ABSENT, harness.device))
      const write = await captureWriteRequest(harness, 'Host guarded', 'Rebound write', t1)

      const parsedUrl = new URL(harness.url)
      const port = Number(parsedUrl.port)
      const wrongPort = port === 65534 ? 65533 : port + 1
      const writeUrl = new URL(write.url)
      const writePath = `${writeUrl.pathname}${writeUrl.search}`

      const badHosts = [`evil.example:${port}`, 'evil.example', `127.0.0.1:${wrongPort}`, `192.168.1.50:${port}`]
      const authVariants: Array<[string, Record<string, string>]> = [
        ['bearer, no origin', { Authorization: `Bearer ${harness.token}` }],
        ['cookie, app origin', { Origin: harness.url, Cookie: `yuriful_token=${harness.token}` }],
      ]

      for (const badHost of badHosts) {
        for (const [label, auth] of authVariants) {
          await expectRefusedAndUnchanged(
            harness.folder,
            () => rawLoopbackRequest(port, '/api/vault', 'GET', { Host: badHost, ...auth }),
            `GET /api/vault (Host=${badHost}, ${label})`,
          )
          await expectRefusedAndUnchanged(
            harness.folder,
            () => rawLoopbackRequest(port, writePath, write.method, { ...write.headers, Host: badHost, ...auth }, write.body),
            `write (Host=${badHost}, ${label})`,
          )
        }
      }
      expect((await store.load())?.doc.title).toBe('Host guarded')
    })
  })

  it('rules 4 and 28: answers only on 127.0.0.1 and accepts localhost, 127.0.0.1, and [::1] Host headers for its own port', async () => {
    await withVault('yuriful-req-loopback-', { device: 'naky' }, async (harness) => {
      const parsed = new URL(harness.url)
      expect(parsed.protocol).toBe('http:')
      expect(parsed.hostname).toBe('127.0.0.1')
      const port = Number(parsed.port)
      expect(port).toBeGreaterThan(0)

      for (const hostHeader of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
        const res = await rawLoopbackRequest(port, '/api/vault', 'GET', {
          Host: hostHeader,
          Authorization: `Bearer ${harness.token}`,
        })
        expect(res.status, `Host=${hostHeader} answered 200`).toBe(200)
        expect(() => JSON.parse(res.bodyText), `Host=${hostHeader} JSON body`).not.toThrow()
      }

      // Non-loopback interfaces on this machine must not accept connections to the server's port.
      const externalIps: string[] = []
      for (const infos of Object.values(os.networkInterfaces())) {
        for (const info of infos ?? []) {
          if (!info.internal && info.family === 'IPv4') externalIps.push(info.address)
        }
      }
      for (const ip of externalIps) {
        expect(await canConnectTcp(ip, port), `server must not listen on non-loopback ${ip}:${port}`).toBe(false)
      }
    })
  })
})
