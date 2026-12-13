// @vitest-environment node
/// <reference types="node" />
/**
 * The outline image fetcher (agent canvas Slice 9; rules 54 and 83): only public http and https
 * addresses, checked again on every redirect, within a size and time limit, with no credentials sent.
 * No test touches the network: names are looked up by a stub, and connections go to a server on this
 * computer through the `connect` hook, so the address checks run on the public addresses the stub gives.
 */
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fetchOutlineImageWith, imageName, isPublicAddress, OutlineImageError, type FetchDeps, type ResolvedAddress } from './outlineImage.ts'

const PUBLIC = '93.184.216.34'
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)])

let server: http.Server
let port = 0
const seen: http.IncomingHttpHeaders[] = []

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push(req.headers)
    const path = req.url ?? '/'
    if (path === '/hang') return // never answers
    if (path.startsWith('/redirect-to?')) {
      res.writeHead(302, { location: decodeURIComponent(path.slice('/redirect-to?'.length)) })
      res.end()
      return
    }
    if (path.startsWith('/loop')) {
      res.writeHead(301, { location: '/loop' })
      res.end()
      return
    }
    if (path === '/no-location') {
      res.writeHead(302)
      res.end()
      return
    }
    if (path === '/missing.png') {
      res.writeHead(404, 'Not Found')
      res.end('nope')
      return
    }
    if (path === '/big-declared.png') {
      res.writeHead(200, { 'content-length': '5000', 'content-type': 'image/png' })
      res.end(Buffer.alloc(5000))
      return
    }
    if (path === '/big-streamed.png') {
      res.writeHead(200, { 'content-type': 'image/png' }) // chunked, no length
      res.write(Buffer.alloc(3000))
      res.end(Buffer.alloc(3000))
      return
    }
    if (path === '/cut.png') {
      res.writeHead(200, { 'content-length': '1000' })
      res.write(Buffer.alloc(100))
      res.destroy()
      return
    }
    res.writeHead(200, { 'content-type': 'image/png', 'set-cookie': 'session=abc' })
    res.end(PNG)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

/** Dependencies whose names resolve from `names` and whose connections all reach the fixture server. */
function deps(names: Record<string, string[]> = { 'pics.example': [PUBLIC] }, extra: Partial<FetchDeps> = {}) {
  const connect = vi.fn(() => net.connect(port, '127.0.0.1'))
  const resolve = vi.fn(async (host: string): Promise<ResolvedAddress[]> => {
    const found = names[host]
    if (!found) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
    return found.map((address) => ({ address, family: net.isIP(address) }))
  })
  return { connect, resolve, timeoutMs: 2000, maxRedirects: 5, ...extra }
}

async function failure(promise: Promise<unknown>): Promise<OutlineImageError> {
  const e = await promise.then(
    () => null,
    (error: unknown) => error,
  )
  expect(e).toBeInstanceOf(OutlineImageError)
  return e as OutlineImageError
}

describe('fetching a public image', () => {
  it('returns the bytes and the file name from the address', async () => {
    const d = deps()
    const got = await fetchOutlineImageWith('http://pics.example/art/cat%20sketch.png?w=2#top', 10_000, d)
    expect(got.bytes.equals(PNG)).toBe(true)
    expect(got.name).toBe('cat sketch.png')
    expect(d.connect).toHaveBeenCalledWith(expect.objectContaining({ address: PUBLIC, port: 80, host: 'pics.example', secure: false }))
  })

  it('allows an image of exactly the limit', async () => {
    const got = await fetchOutlineImageWith('http://pics.example/a.png', PNG.length, deps())
    expect(got.bytes.length).toBe(PNG.length)
  })

  it('sends no cookie or authorization, asks for an image and does not reuse connections', async () => {
    seen.length = 0
    const d = deps()
    await fetchOutlineImageWith('http://pics.example/a.png', 10_000, d)
    await fetchOutlineImageWith('http://pics.example/a.png', 10_000, d)
    expect(seen).toHaveLength(2)
    expect(d.connect).toHaveBeenCalledTimes(2)
    for (const headers of seen) {
      expect(headers.cookie).toBeUndefined()
      expect(headers.authorization).toBeUndefined()
      expect(headers.accept).toBe('image/*')
      expect(headers.host).toBe('pics.example')
    }
  })

  it('follows redirects and names the image from the final address', async () => {
    const d = deps({ 'pics.example': [PUBLIC], 'cdn.example': ['2606:4700::1111'] })
    const to = encodeURIComponent('http://cdn.example/final/photo.jpg')
    const got = await fetchOutlineImageWith(`http://pics.example/redirect-to?${to}`, 10_000, d)
    expect(got.name).toBe('photo.jpg')
    expect(d.resolve).toHaveBeenCalledWith('cdn.example')
    expect(d.connect).toHaveBeenLastCalledWith(expect.objectContaining({ address: '2606:4700::1111', host: 'cdn.example' }))
  })

  it('follows a relative redirect', async () => {
    const to = encodeURIComponent('/other/pic.gif')
    const got = await fetchOutlineImageWith(`http://pics.example/redirect-to?${to}`, 10_000, deps())
    expect(got.name).toBe('pic.gif')
  })

  it('gives "image" when the address has no file name', async () => {
    const got = await fetchOutlineImageWith('http://pics.example/', 10_000, deps())
    expect(got.name).toBe('image')
  })

  it('connects to a public IP address written in the address without looking it up', async () => {
    const d = deps()
    await fetchOutlineImageWith(`http://${PUBLIC}:8080/a.png`, 10_000, d)
    expect(d.resolve).not.toHaveBeenCalled()
    expect(d.connect).toHaveBeenCalledWith(expect.objectContaining({ address: PUBLIC, port: 8080 }))
  })
})

describe('addresses that are refused before connecting', () => {
  it.each([
    ['file:///etc/passwd', /not an http or https address/],
    ['ftp://pics.example/a.png', /not an http or https address/],
    ['data:image/png;base64,iVBORw0KGgo=', /not an http or https address/],
    ['javascript:alert(1)', /not an http or https address/],
    ['not a url', /is not a valid web address/],
    ['http://user:secret@pics.example/a.png', /user name or password/],
    ['http://127.0.0.1/a.png', /this computer or a private network/],
    ['http://127.1/a.png', /this computer or a private network/],
    ['http://2130706433/a.png', /this computer or a private network/],
    ['http://0.0.0.0/a.png', /this computer or a private network/],
    ['http://10.1.2.3/a.png', /this computer or a private network/],
    ['http://172.20.0.1/a.png', /this computer or a private network/],
    ['http://192.168.1.10/a.png', /this computer or a private network/],
    ['http://169.254.169.254/latest/meta-data', /this computer or a private network/],
    ['http://100.64.0.1/a.png', /this computer or a private network/],
    ['http://[::1]/a.png', /this computer or a private network/],
    ['http://[::ffff:127.0.0.1]/a.png', /this computer or a private network/],
    ['http://[fd00::1]/a.png', /this computer or a private network/],
    ['http://[fe80::1]/a.png', /this computer or a private network/],
    ['http://localhost/a.png', /this computer or a private network/],
    ['http://Images.LocalHost./a.png', /this computer or a private network/],
  ])('%s', async (address, message) => {
    const d = deps()
    const e = await failure(fetchOutlineImageWith(address, 10_000, d))
    expect(e.message).toMatch(message)
    expect(d.connect).not.toHaveBeenCalled()
  })

  it('never shows the password in the message', async () => {
    const e = await failure(fetchOutlineImageWith('http://user:secret@pics.example/a.png', 10_000, deps()))
    expect(e.message).not.toContain('secret')
  })

  it('refuses a name that resolves to a private address', async () => {
    const d = deps({ 'evil.example': ['10.0.0.5'] })
    const e = await failure(fetchOutlineImageWith('http://evil.example/a.png', 10_000, d))
    expect(e.message).toMatch(/points to 10\.0\.0\.5/)
    expect(d.connect).not.toHaveBeenCalled()
  })

  it('refuses a name when any one of its addresses is private', async () => {
    const d = deps({ 'mixed.example': [PUBLIC, '::1'] })
    const e = await failure(fetchOutlineImageWith('http://mixed.example/a.png', 10_000, d))
    expect(e.message).toMatch(/this computer or a private network/)
    expect(d.connect).not.toHaveBeenCalled()
  })

  it('says when a name cannot be found', async () => {
    const e = await failure(fetchOutlineImageWith('http://nowhere.example/a.png', 10_000, deps()))
    expect(e.message).toBe('Could not find nowhere.example. Check the address.')
  })

  it('refuses a limit that is not a positive number', async () => {
    await failure(fetchOutlineImageWith('http://pics.example/a.png', 0, deps()))
    await failure(fetchOutlineImageWith('http://pics.example/a.png', Number.NaN, deps()))
  })
})

describe('every redirect is checked again', () => {
  it.each([
    ['a private IP address', 'http://192.168.0.1/a.png', {}],
    ['this computer', 'http://[::1]:3000/a.png', {}],
    ['a name that resolves privately', 'http://inside.example/a.png', { 'inside.example': ['127.0.0.1'] }],
  ])('refuses a redirect to %s', async (_label, target, names) => {
    const d = deps({ 'pics.example': [PUBLIC], ...names })
    const e = await failure(fetchOutlineImageWith(`http://pics.example/redirect-to?${encodeURIComponent(target)}`, 10_000, d))
    expect(e.message).toMatch(/this computer or a private network/)
    expect(d.connect).toHaveBeenCalledTimes(1)
  })

  it('refuses a redirect to another kind of address', async () => {
    const e = await failure(fetchOutlineImageWith(`http://pics.example/redirect-to?${encodeURIComponent('file:///etc/hosts')}`, 10_000, deps()))
    expect(e.message).toMatch(/not an http or https address/)
  })

  it('gives up after too many redirects', async () => {
    const d = deps(undefined, { maxRedirects: 3 })
    const e = await failure(fetchOutlineImageWith('http://pics.example/loop', 10_000, d))
    expect(e.message).toBe('http://pics.example/loop redirected more than 3 times.')
    expect(d.connect).toHaveBeenCalledTimes(4)
  })

  it('says when a redirect gives no destination', async () => {
    const e = await failure(fetchOutlineImageWith('http://pics.example/no-location', 10_000, deps()))
    expect(e.message).toMatch(/redirected without saying where to/)
  })
})

describe('limits and errors', () => {
  it('refuses an image whose declared size is over the limit', async () => {
    const e = await failure(fetchOutlineImageWith('http://pics.example/big-declared.png', 4096, deps()))
    expect(e.message).toBe('The image at http://pics.example/big-declared.png is larger than the 4 KB limit.')
  })

  it('stops downloading an image that grows past the limit', async () => {
    const e = await failure(fetchOutlineImageWith('http://pics.example/big-streamed.png', 4096, deps()))
    expect(e.message).toMatch(/larger than the 4 KB limit/)
  })

  it('reports an error answer', async () => {
    const e = await failure(fetchOutlineImageWith('http://pics.example/missing.png', 10_000, deps()))
    expect(e.message).toBe('http://pics.example/missing.png answered with an error (404 Not Found).')
  })

  it('reports a download cut short', async () => {
    const e = await failure(fetchOutlineImageWith('http://pics.example/cut.png', 10_000, deps()))
    expect(e.message).toMatch(/stopped before it finished|Could not connect/)
  })

  it('gives up on a server that does not answer in time', async () => {
    const started = Date.now()
    const e = await failure(fetchOutlineImageWith('http://pics.example/hang', 10_000, deps(undefined, { timeoutMs: 200 })))
    expect(e.message).toBe('http://pics.example/hang took longer than 0.2 seconds to download.')
    expect(Date.now() - started).toBeLessThan(1500)
  })

  it('gives up on a name lookup that does not finish in time', async () => {
    const d = deps(undefined, { timeoutMs: 200, resolve: () => new Promise<ResolvedAddress[]>(() => {}) })
    const e = await failure(fetchOutlineImageWith('http://slow.example/a.png', 10_000, d))
    expect(e.message).toMatch(/took longer than/)
  })
})

describe('isPublicAddress', () => {
  it.each([
    ['93.184.216.34', true],
    ['8.8.8.8', true],
    ['2606:4700::1111', true],
    ['2a00:1450:4001:80b::200e', true],
    ['::ffff:8.8.8.8', true],
    ['64:ff9b::808:808', true],
    ['127.0.0.1', false],
    ['127.255.255.254', false],
    ['10.0.0.1', false],
    ['172.31.255.255', false],
    ['172.32.0.1', true],
    ['192.168.0.1', false],
    ['169.254.169.254', false],
    ['100.64.0.1', false],
    ['0.0.0.0', false],
    ['224.0.0.1', false],
    ['255.255.255.255', false],
    ['198.18.0.1', false],
    ['::', false],
    ['::1', false],
    ['fc00::1', false],
    ['fd12:3456::1', false],
    ['fe80::1', false],
    ['fe80::1%eth0', false],
    ['ff02::1', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:7f00:1', false],
    ['::ffff:10.0.0.1', false],
    ['64:ff9b::7f00:1', false],
    ['64:ff9b:1::a00:1', false],
    ['2002:7f00:1::', false],
    ['2002:c0a8:101::1', false],
    ['2001:db8::1', false],
    ['2001::1', false],
    ['::127.0.0.1', false],
    ['not-an-ip', false],
    ['', false],
  ])('%s → %s', (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected)
  })
})

describe('imageName', () => {
  it.each([
    ['http://a.example/x/y/photo.jpg', 'photo.jpg'],
    ['http://a.example/x/y/photo.jpg/', 'photo.jpg'],
    ['http://a.example/%E3%81%AD%E3%81%93.png', 'ねこ.png'],
    ['http://a.example/a%2F..%2F..%2Fetc%2Fpasswd', 'a....etcpasswd'],
    ['http://a.example/..%5C..%5Cwin.ini', 'win.ini'],
    ['http://a.example/bad%E0%A4%A.png', 'bad%E0%A4%A.png'],
    ['http://a.example/', 'image'],
    ['http://a.example/%2E%2E', 'image'],
  ])('%s → %s', (address, expected) => {
    expect(imageName(new URL(address))).toBe(expected)
  })

  it('shortens a long name and keeps its extension', () => {
    const name = imageName(new URL(`http://a.example/${'x'.repeat(300)}.webp`))
    expect(name).toHaveLength(120)
    expect(name.endsWith('.webp')).toBe(true)
  })
})
