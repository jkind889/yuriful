// @vitest-environment node
/// <reference types="node" />
/**
 * Capturing a link (agent canvas Slice 12; section 12.1, I2; rule 83): the page's title and preview
 * picture, read as inert text, fetched only from public addresses. No test touches the network: names
 * are looked up by a stub, and connections go to a server on this computer through the `connect` hook.
 */
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { captureLinkWith, CaptureLinkError, readPreview, TITLE_MAX_LENGTH } from './captureLink.ts'
import type { FetchDeps, ResolvedAddress } from './outlineImage.ts'

const PUBLIC = '93.184.216.34'
/** A 1×1 PNG with a real header, so `imageInfo` accepts it. */
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a6d2d4c00000000049454e44ae426082',
  'hex',
)

const pages: Record<string, { type?: string; body: string | Buffer; status?: number; location?: string }> = {
  '/article': {
    type: 'text/html; charset=utf-8',
    body: `<!doctype html><html><head><title>Plain title</title>
      <meta property="og:title" content="  Painted   &amp; drawn  ">
      <meta property="og:image" content="/img/cover.png">
      <script>window.evil = 1</script></head><body>hi</body></html>`,
  },
  '/titled': { type: 'text/html', body: '<html><head><title>\n  Only a &lt;title&gt;\n</title></head></html>' },
  '/twitter': {
    type: 'text/html',
    body: '<head><meta name="twitter:title" content="Tweet title"><meta name="twitter:image" content="https://cdn.example/t.png"></head>',
  },
  '/based': {
    type: 'text/html',
    body: '<head><base href="https://cdn.example/assets/"><meta property="og:image" content="cover.png"><title>B</title></head>',
  },
  '/redirected-page': { status: 302, location: '/deep/page', body: '' },
  '/deep/page': { type: 'text/html', body: '<head><meta property="og:image" content="pic.png"><title>Deep</title></head>' },
  '/no-picture': { type: 'text/html', body: '<html><head><title>Words only</title></head></html>' },
  '/bad-picture': {
    type: 'text/html',
    body: '<head><title>T</title><meta property="og:image" content="/img/not-an-image.png"><meta property="og:image" content="/img/cover.png"></head>',
  },
  '/private-picture': { type: 'text/html', body: '<head><title>T</title><meta property="og:image" content="http://10.0.0.5/x.png"></head>' },
  '/data-picture': { type: 'text/html', body: '<head><title>T</title><meta property="og:image" content="data:image/png;base64,AAAA"></head>' },
  '/missing-picture': { type: 'text/html', body: '<head><title>T</title><meta property="og:image" content="/img/gone.png"></head>' },
  '/svg-title': { type: 'text/html', body: '<body><svg><title>Icon</title></svg></body>' },
  '/latin1': { type: 'text/html; charset=iso-8859-1', body: Buffer.from('<title>Caf\xe9</title>', 'latin1') },
  '/meta-charset': { type: 'text/html', body: Buffer.from('<meta charset="windows-1252"><title>Na\xefve</title>', 'latin1') },
  '/error': { status: 500, body: 'oops' },
  '/img/cover.png': { type: 'image/png', body: PNG },
  '/img/not-an-image.png': { type: 'image/png', body: '<html>nope</html>' },
  '/photos/direct%20shot.png': { type: 'application/octet-stream', body: PNG },
  '/deep/pic.png': { type: 'image/png', body: PNG },
  '/t.png': { type: 'image/png', body: PNG },
  '/assets/cover.png': { type: 'image/png', body: PNG },
}

let server: http.Server
let port = 0
const requested: string[] = []

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requested.push(`${req.headers.host}${req.url}`)
    const page = pages[req.url ?? '/']
    if (!page) {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(page.status ?? 200, { ...(page.type ? { 'content-type': page.type } : {}), ...(page.location ? { location: page.location } : {}) })
    res.end(page.body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

function deps(names: Record<string, string[]> = { 'site.example': [PUBLIC], 'cdn.example': [PUBLIC] }): FetchDeps & { connect: ReturnType<typeof vi.fn> } {
  const connect = vi.fn(() => net.connect(port, '127.0.0.1'))
  const resolve = vi.fn(async (host: string): Promise<ResolvedAddress[]> => {
    const found = names[host]
    if (!found) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
    return found.map((address) => ({ address, family: net.isIP(address) }))
  })
  return { connect, resolve, timeoutMs: 2000, maxRedirects: 5 }
}

describe('refusing what is not a web address', () => {
  it.each([
    ['', 'The link is empty.'],
    ['not a link', 'is not a valid web address'],
    ['ftp://site.example/file', 'is not an http or https address'],
    ['javascript:alert(1)', 'is not an http or https address'],
    ['file:///C:/secret.txt', 'is not an http or https address'],
    ['https://me:hunter2@site.example/', 'user name or password'],
  ])('refuses %j', async (address, message) => {
    const d = deps()
    const error = await captureLinkWith(address, d).then(
      () => null,
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(CaptureLinkError)
    expect((error as Error).message).toContain(message)
    expect((error as Error).message).not.toContain('hunter2')
    expect(d.connect).not.toHaveBeenCalled()
  })
})

describe('a page with a preview', () => {
  it('takes the open graph title and picture, resolving the picture against the page', async () => {
    const got = await captureLinkWith('  http://site.example/article#part  ', deps())
    expect(got.url).toBe('http://site.example/article#part')
    expect(got.title).toBe('Painted & drawn')
    expect(got.image?.bytes.equals(PNG)).toBe(true)
    expect(got.image?.name).toBe('cover.png')
  })

  it('takes the twitter title and an absolute picture on another host', async () => {
    const got = await captureLinkWith('http://site.example/twitter', deps())
    expect(got).toMatchObject({ title: 'Tweet title', image: { name: 't.png' } })
  })

  it('resolves a relative picture against the page after redirects', async () => {
    requested.length = 0
    const got = await captureLinkWith('http://site.example/redirected-page', deps())
    expect(got.url).toBe('http://site.example/redirected-page')
    expect(got.title).toBe('Deep')
    expect(got.image?.name).toBe('pic.png')
    expect(requested).toContain('site.example/deep/pic.png')
  })

  it('resolves a relative picture against the page’s base address', async () => {
    requested.length = 0
    const got = await captureLinkWith('http://site.example/based', deps())
    expect(got.image?.name).toBe('cover.png')
    expect(requested).toContain('cdn.example/assets/cover.png')
  })

  it('tries the next picture when the first is not an image', async () => {
    const got = await captureLinkWith('http://site.example/bad-picture', deps())
    expect(got.image?.bytes.equals(PNG)).toBe(true)
  })
})

describe('a page without a usable picture', () => {
  it.each(['/no-picture', '/private-picture', '/data-picture', '/missing-picture'])('%s keeps the title and has no picture', async (path) => {
    const d = deps()
    const got = await captureLinkWith(`http://site.example${path}`, d)
    expect(got.image).toBeUndefined()
    expect(got.title).toBe(path === '/no-picture' ? 'Words only' : 'T')
    for (const call of d.connect.mock.calls) expect((call as unknown as [{ address: string }])[0].address).toBe(PUBLIC)
  })

  it('uses the page’s <title> when there is no preview title, entities decoded and whitespace collapsed', async () => {
    expect((await captureLinkWith('http://site.example/titled', deps())).title).toBe('Only a <title>')
  })

  it('ignores a title inside an svg', async () => {
    expect((await captureLinkWith('http://site.example/svg-title', deps())).title).toBe('http://site.example/svg-title')
  })

  it.each([
    ['/latin1', 'Café'],
    ['/meta-charset', 'Naïve'],
  ])('reads %s in the charset it names', async (path, title) => {
    expect((await captureLinkWith(`http://site.example${path}`, deps())).title).toBe(title)
  })
})

describe('an address that is a picture', () => {
  it('captures the picture itself, named from its address, whatever its content type', async () => {
    const got = await captureLinkWith('http://site.example/photos/direct%20shot.png', deps())
    expect(got.image?.bytes.equals(PNG)).toBe(true)
    expect(got).toMatchObject({ title: 'direct shot.png', image: { name: 'direct shot.png' } })
  })
})

describe('a page that cannot be fetched', () => {
  it.each([
    ['an error answer', 'http://site.example/error', undefined],
    ['an unknown host', 'http://nowhere.example/page', undefined],
    ['this computer', 'http://localhost:5173/board', undefined],
    ['a private address', 'http://192.168.1.10/', undefined],
    ['a name that resolves privately', 'http://intranet.example/', { 'intranet.example': ['10.1.2.3'] }],
  ])('falls back to the address for %s', async (_label, address, names) => {
    const d = deps(names)
    const got = await captureLinkWith(address, d)
    expect(got).toEqual({ url: new URL(address).href, title: new URL(address).href })
    expect(d.connect).not.toHaveBeenCalledWith(expect.objectContaining({ address: expect.not.stringMatching(PUBLIC) }))
  })
})

describe('reading a page', () => {
  it('never takes a picture from a script, a template or a non-http address', () => {
    const html = `<head><script>document.write('<meta property="og:image" content="/s.png">')</script>
      <template><meta property="og:image" content="/t.png"></template>
      <meta property="og:image" content="javascript:alert(1)"><link rel="image_src" href="/l.png"></head>`
    expect(readPreview(html, 'https://site.example/a/b').images).toEqual(['https://site.example/l.png'])
  })

  it('ignores a base address that is not http or https', () => {
    const html = '<base href="javascript:alert(1)"><meta property="og:image" content="x.png">'
    expect(readPreview(html, 'https://site.example/a/b').images).toEqual(['https://site.example/a/x.png'])
  })

  it('cuts a very long title', () => {
    const title = readPreview(`<title>${'word '.repeat(200)}</title>`, 'https://site.example/').title
    expect(title.length).toBe(TITLE_MAX_LENGTH)
    expect(title.endsWith('…')).toBe(true)
  })
})
