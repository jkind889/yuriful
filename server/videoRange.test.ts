// @vitest-environment node
/// <reference types="node" />
/** Video V1-B: videos streamed into `assets/`, and served back in the byte ranges a browser plays them in. */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boardVersions } from './boardVersions.ts'
import { createVaultHandler } from './handler.ts'
import type { Limits } from './handler.ts'
import { removeDir, sha, tempDir, wholeSave, board } from './testing.ts'
import { Vault } from './vault.ts'
import { assetContentType, detectVideoContainer, isVideoMime, parseRangeHeader, VIDEO_VAULT_MAX_BYTES } from './videoMedia.ts'

describe('parseRangeHeader', () => {
  const size = 100
  it.each([
    ['bytes=0-1', { kind: 'ok', start: 0, end: 1 }], // Safari's first probe
    ['bytes=10-', { kind: 'ok', start: 10, end: 99 }],
    ['bytes=5-15', { kind: 'ok', start: 5, end: 15 }],
    ['bytes=5-9999', { kind: 'ok', start: 5, end: 99 }],
    ['bytes=99-99', { kind: 'ok', start: 99, end: 99 }],
    ['bytes=-10', { kind: 'ok', start: 90, end: 99 }],
    ['bytes=-9999', { kind: 'ok', start: 0, end: 99 }],
    ['bytes=0-9007199254740992', { kind: 'ok', start: 0, end: 99 }],
    ['bytes=-9007199254740992', { kind: 'ok', start: 0, end: 99 }],
    ['  BYTES=0-1  ', { kind: 'ok', start: 0, end: 1 }],
    ['bytes=-0', { kind: 'unsatisfiable' }],
    ['bytes=10-5', { kind: 'unsatisfiable' }],
    ['bytes=100-', { kind: 'unsatisfiable' }],
    ['bytes=100-200', { kind: 'unsatisfiable' }],
    ['bytes=99999999999999999999-', { kind: 'unsatisfiable' }],
    ['bytes=0-1, 4-5', { kind: 'ignore' }],
    ['bytes=0-1,4-5', { kind: 'ignore' }],
    ['items=0-1', { kind: 'ignore' }],
    ['0-1', { kind: 'ignore' }],
    ['bytes=', { kind: 'ignore' }],
    ['bytes=-', { kind: 'ignore' }],
    ['bytes=a-b', { kind: 'ignore' }],
    ['bytes=1-2-3', { kind: 'ignore' }],
  ])('%s', (header, expected) => {
    expect(parseRangeHeader(header, size)).toEqual(expected)
  })

  it('an empty file satisfies no range, and an unreadable range is still ignored', () => {
    expect(parseRangeHeader('bytes=0-1', 0)).toEqual({ kind: 'unsatisfiable' })
    expect(parseRangeHeader('bytes=-5', 0)).toEqual({ kind: 'unsatisfiable' })
    expect(parseRangeHeader('bytes=x', 0)).toEqual({ kind: 'ignore' })
  })
})

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))
/** The first bytes of an MP4 (`ftyp` box, brand `isom`), then a counting pattern. */
const mp4 = (length: number, brand = 'isom') => {
  const bytes = Buffer.alloc(length)
  for (let i = 0; i < length; i++) bytes[i] = i % 251
  Buffer.from([0, 0, 0, 0x20, ...ascii('ftyp'), ...ascii(brand)]).copy(bytes)
  return bytes
}
/** The first bytes of a WebM (EBML magic), then a counting pattern. */
const webm = (length: number) => {
  const bytes = Buffer.alloc(length)
  for (let i = 0; i < length; i++) bytes[i] = (i * 7) % 253
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(bytes)
  return bytes
}

describe('detectVideoContainer and the types of assets', () => {
  it('knows an MP4 by its ftyp box and a WebM by its EBML magic', () => {
    expect(detectVideoContainer(mp4(64))).toBe('video/mp4')
    expect(detectVideoContainer(mp4(12, 'mp42'))).toBe('video/mp4')
    expect(detectVideoContainer(Buffer.from([0, 0, 0, 1, ...ascii('ftypisom')]))).toBe('video/mp4') // a 64-bit box size
    expect(detectVideoContainer(Buffer.from([0, 0, 0, 0, ...ascii('ftypM4V ')]))).toBe('video/mp4') // a box to the end of the file
    expect(detectVideoContainer(webm(4))).toBe('video/webm')
  })

  it('knows nothing else as a video', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii('IHDR')])
    expect(detectVideoContainer(png)).toBeNull()
    expect(detectVideoContainer(Buffer.from('<!doctype html><html><body>video</body></html>'))).toBeNull()
    expect(detectVideoContainer(Buffer.from('just some text that is long enough'))).toBeNull()
    expect(detectVideoContainer(mp4(64).subarray(0, 11))).toBeNull()
    expect(detectVideoContainer(webm(64).subarray(0, 3))).toBeNull()
    expect(detectVideoContainer(Buffer.from([0, 0, 0, 4, ...ascii('ftypisom')]))).toBeNull() // a box smaller than its header
    expect(detectVideoContainer(Buffer.from([0, 0, 0, 0x20, ...ascii('ftyp'), 0, 1, 2, 3]))).toBeNull() // a brand that is not text
    expect(detectVideoContainer(new Uint8Array())).toBeNull()
  })

  it('takes MP4 and WebM as video types, with parameters or in capitals, and serves each file by its extension', () => {
    expect(['video/mp4', 'video/webm', 'VIDEO/MP4', 'video/webm; codecs="vp9"'].map(isVideoMime)).toEqual([true, true, true, true])
    expect(['video/quicktime', 'image/png', '', 'video/mp4x'].map(isVideoMime)).toEqual([false, false, false, false])
    expect(['a-1.mp4', 'a-1.WEBM', 'a-1.png', 'a-1.svg', 'a-1.bin'].map(assetContentType)).toEqual(['video/mp4', 'video/webm', 'image/png', 'image/svg+xml', 'application/octet-stream'])
  })
})

let dir: string
let vault: Vault
let server: http.Server | undefined
let port: number

async function serve(limits?: Limits): Promise<void> {
  const handler = createVaultHandler(vault, limits)
  const listening = http.createServer((req, res) => handler(req, res))
  server = listening
  await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve))
  port = (listening.address() as AddressInfo).port
}

beforeEach(async () => {
  dir = tempDir('yuriful-video-')
  vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 200 })
})

afterEach(async () => {
  const open = server
  server = undefined
  if (open) {
    await new Promise<void>((resolve) => {
      open.close(() => resolve())
      open.closeAllConnections()
    })
  }
  vault.close()
  removeDir(dir)
})

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
  json: Record<string, unknown> | null
}

/** A request whose body is sent in pieces of `piece` bytes, as a large upload arrives. */
function request(method: string, target: string, headers: Record<string, string> = {}, body?: Buffer, piece = 64 * 1024): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: target,
        method,
        headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${vault.token}`, ...headers, ...(body && { 'Content-Length': String(body.length) }) },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const all = Buffer.concat(chunks)
          let json: Record<string, unknown> | null = null
          try {
            json = JSON.parse(all.toString('utf8')) as Record<string, unknown>
          } catch {
            /* bytes */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: all, json })
        })
      },
    )
    req.on('error', reject)
    if (body) for (let at = 0; at < body.length; at += piece) req.write(body.subarray(at, at + piece))
    req.end()
  })
}

const upload = (head: object, bytes: Buffer) => Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), bytes])
const putVideo = (id: string, name: string, type: string, bytes: Buffer, boardFile = 'new', base: string | null = null) =>
  request('PUT', `/api/assets/${id}?board=${boardFile}`, {}, upload({ name, type, base, ids: [id] }, bytes))
const assets = () => fs.readdirSync(path.join(dir, 'assets')).sort()
const temps = () => assets().filter((n) => n.startsWith('.yuriful-tmp-'))

describe('PUT /api/assets/<id>: a video streamed into assets/', () => {
  it('writes an MP4 and a WebM byte for byte under their own extensions, leaving no temporary file', async () => {
    await serve()
    const clip = mp4(3 * 1024 * 1024 + 17)
    const loop = webm(200_000)
    expect((await putVideo('v1', 'Train window.mp4', 'video/mp4', clip)).json).toEqual({ ok: true, file: 'Train window-v1.mp4' })
    expect((await putVideo('v2', 'loop', 'video/webm; codecs="vp9"', loop)).json).toEqual({ ok: true, file: 'loop-v2.webm' })
    expect(assets()).toEqual(['Train window-v1.mp4', 'loop-v2.webm'])
    expect(fs.readFileSync(path.join(dir, 'assets', 'Train window-v1.mp4')).equals(clip)).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'assets', 'loop-v2.webm')).equals(loop)).toBe(true)
    // Sent again (a save that did not finish): the file there stands.
    expect((await putVideo('v1', 'Train window.mp4', 'video/mp4', clip)).json).toEqual({ ok: true, file: 'Train window-v1.mp4' })
    expect(temps()).toEqual([])
  })

  it('refuses bytes that are not the video their type says, writing nothing', async () => {
    await serve()
    const html = Buffer.from('<!doctype html><script>alert(1)</script>'.padEnd(500, ' '))
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(200).fill(0)])
    for (const [type, bytes] of [['video/mp4', html], ['video/mp4', png], ['video/mp4', webm(500)], ['video/webm', mp4(500)], ['video/webm', Buffer.alloc(0)]] as const) {
      const put = await putVideo('f1', 'fake.mp4', type, bytes)
      expect([put.status, put.json]).toEqual([400, { ok: false, error: 'bad-request', detail: 'This file is not a valid MP4 or WebM video.' }])
    }
    expect(assets()).toEqual([])
  })

  it('answers a video over the limit 413, writes nothing, and serves the next request', async () => {
    await serve({ save: 64 * 1024 * 1024, image: 512 * 1024 * 1024, video: 100_000 })
    const put = await putVideo('v1', 'big.mp4', 'video/mp4', mp4(400_000))
    expect([put.status, put.json]).toEqual([413, { ok: false, error: 'bad-request', detail: 'This video is too large.', limit: 100_000 }])
    expect(assets()).toEqual([])
    expect((await putVideo('v2', 'small.mp4', 'video/mp4', mp4(100_000))).json).toEqual({ ok: true, file: 'small-v2.mp4' })
    expect(assets()).toEqual(['small-v2.mp4'])
  })

  it('never takes a video over 250 MB or over the image limit, whichever is smaller', async () => {
    await serve({ save: 1024, image: 50_000 })
    const put = await putVideo('v1', 'big.mp4', 'video/mp4', mp4(60_000))
    expect([put.status, put.json?.limit]).toEqual([413, 50_000])
    expect(VIDEO_VAULT_MAX_BYTES).toBe(250 * 1024 * 1024)
    expect(assets()).toEqual([])
  })

  it('a video for a board changed elsewhere is refused 409, and its temporary file removed', async () => {
    await serve()
    const first = wholeSave(board('A'), null, 'naky')
    expect((await vault.save('new', first)).ok).toBe(true)
    const stale = await putVideo('v1', 'clip.mp4', 'video/mp4', mp4(10_000), 'A.board.jsonl', sha('stale'))
    expect([stale.status, stale.json?.error]).toEqual([409, 'conflict'])
    const fine = await putVideo('v2', 'clip.mp4', 'video/mp4', mp4(10_000), 'A.board.jsonl', first.rev)
    expect(fine.json).toEqual({ ok: true, file: 'clip-v2.mp4' })
    expect(assets()).toEqual(['clip-v2.mp4'])
  })

  it('a tab that goes away part way leaves no temporary file', async () => {
    await serve()
    const head = Buffer.from(`${JSON.stringify({ name: 'cut.mp4', type: 'video/mp4', base: null, ids: ['v1'] })}\n`)
    await new Promise<void>((resolve) => {
      const req = http.request({
        host: '127.0.0.1', port, path: '/api/assets/v1?board=new', method: 'PUT',
        headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${vault.token}`, 'Content-Length': String(head.length + 5_000_000) },
      })
      req.on('error', () => resolve())
      req.write(head)
      req.write(mp4(300_000), () => setTimeout(() => {
        req.destroy()
        resolve()
      }, 100))
    })
    for (let i = 0; i < 40 && temps().length > 0; i++) await new Promise((r) => setTimeout(r, 50))
    expect(assets()).toEqual([])
  })
})

describe('GET and HEAD /api/assets/<file>: a video served from the disk in ranges', () => {
  const clip = mp4(1000)
  const file = 'clip-v1.mp4'
  const target = `/api/assets/${file}`

  beforeEach(async () => {
    await serve()
    expect((await putVideo('v1', 'clip.mp4', 'video/mp4', clip)).json).toEqual({ ok: true, file })
  })

  it('HEAD gives the size, the type and that ranges are taken, with no body', async () => {
    const head = await request('HEAD', target)
    expect(head.status).toBe(200)
    expect(head.headers).toMatchObject({ 'accept-ranges': 'bytes', 'content-length': '1000', 'content-type': 'video/mp4', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    expect(head.headers['content-security-policy']).toContain('sandbox')
    expect(head.body.length).toBe(0)
    expect((await request('HEAD', '/api/assets/missing-v9.mp4')).status).toBe(404)
  })

  it('GET without a range gives the whole file', async () => {
    const got = await request('GET', target)
    expect(got.status).toBe(200)
    expect(got.headers).toMatchObject({ 'accept-ranges': 'bytes', 'content-length': '1000', 'content-type': 'video/mp4' })
    expect(got.body.equals(clip)).toBe(true)
  })

  it.each([
    ['bytes=0-1', 0, 1], // Safari's probe
    ['bytes=16-31', 16, 31],
    ['bytes=20-', 20, 999],
    ['bytes=-8', 992, 999],
    ['bytes=990-5000', 990, 999],
  ])('GET with Range %s gives exactly those bytes, 206', async (range, start, end) => {
    const got = await request('GET', target, { Range: range })
    expect(got.status).toBe(206)
    expect(got.headers).toMatchObject({ 'content-range': `bytes ${start}-${end}/1000`, 'content-length': String(end - start + 1), 'accept-ranges': 'bytes', 'content-type': 'video/mp4' })
    expect(got.body.equals(clip.subarray(start, end + 1))).toBe(true)
  })

  it('GET with a range outside the file is 416; with several ranges or another unit, the whole file', async () => {
    const outside = await request('GET', target, { Range: 'bytes=9999-' })
    expect(outside.status).toBe(416)
    expect(outside.headers).toMatchObject({ 'content-range': 'bytes */1000', 'content-length': '0' })
    expect(outside.body.length).toBe(0)
    for (const range of ['bytes=0-1, 4-5', 'items=0-1']) {
      const whole = await request('GET', target, { Range: range })
      expect([whole.status, whole.body.equals(clip)]).toEqual([200, true])
    }
  })

  it('a picture is still served whole, and an empty file as nothing', async () => {
    fs.writeFileSync(path.join(dir, 'assets', 'empty-e1.png'), '')
    const empty = await request('GET', '/api/assets/empty-e1.png')
    expect([empty.status, empty.headers['content-length'], empty.headers['content-type'], empty.body.length]).toEqual([200, '0', 'image/png', 0])
    expect((await request('GET', '/api/assets/empty-e1.png', { Range: 'bytes=0-1' })).status).toBe(416)
    expect((await request('DELETE', target)).status).toBe(405)
  })

  it('closes the file handle when the client cancels a GET before open resolves', async () => {
    const realOpen = fs.promises.open.bind(fs.promises)
    let releaseOpen!: () => void
    const openBlocked = new Promise<void>((r) => { releaseOpen = r })
    let openCalled!: () => void
    const opened = new Promise<void>((r) => { openCalled = r })
    let closedHandle = false
    const spy = vi.spyOn(fs.promises, 'open').mockImplementation(async (p, flags, mode) => {
      openCalled()
      await openBlocked
      const fh = await realOpen(p, flags, mode)
      const realClose = fh.close.bind(fh)
      fh.close = async () => {
        closedHandle = true
        return realClose()
      }
      return fh
    })
    try {
      const req = http.request({
        host: '127.0.0.1', port, path: target, method: 'GET',
        headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${vault.token}`, Range: 'bytes=0-511' },
      })
      req.on('error', () => undefined)
      req.end()
      await opened
      req.destroy()
      await new Promise((r) => setTimeout(r, 80))
      releaseOpen()
      for (let i = 0; i < 40 && !closedHandle; i++) await new Promise((r) => setTimeout(r, 25))
      expect(closedHandle).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('removes the temp file when closing the streamed video upload throws EIO', async () => {
    const realBegin = vault.beginAssetStream.bind(vault)
    const spy = vi.spyOn(vault, 'beginAssetStream').mockImplementation(async () => {
      const begun = await realBegin()
      if ('ok' in begun) return begun
      const realClose = begun.handle.close.bind(begun.handle)
      begun.handle.close = async () => {
        await realClose()
        const err = Object.assign(new Error('close EIO'), { code: 'EIO', syscall: 'close' })
        throw err
      }
      return begun
    })
    try {
      const res = await putVideo('v-eio', 'fail.mp4', 'video/mp4', mp4(1024))
      expect([500, 507]).toContain(res.status)
      expect(temps()).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  it('boardVersions resolves video, poster, and keyframe asset files from history', async () => {
    const posterBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    await vault.putImage({ id: 'p1', name: 'poster.png', type: 'image/png', bytes: posterBytes }, { base: null, ids: ['v1', 'p1', 'k1'] }, 'new')
    await vault.putImage({ id: 'k1', name: 'kf1.png', type: 'image/png', bytes: posterBytes }, { base: null, ids: ['v1', 'p1', 'k1'] }, 'new')
    const vid = { type: 'video' as const, id: 'obj1', left: 0, top: 0, angle: 0, assetId: 'v1', posterAssetId: 'p1', keyframeAssetIds: ['k1'], scaleX: 1, scaleY: 1 }
    const first = wholeSave({ ...board('Reel'), objects: [vid] }, null, 'naky')
    const saved = await vault.save('new', first)
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    const loaded = await vault.load(saved.file)
    expect(loaded.state).toBe('ok')
    if (loaded.state !== 'ok') return
    const id = (JSON.parse(loaded.text.split('\n')[0]!) as { id: string }).id
    const versions = await boardVersions(vault, saved.file, id)
    expect(new Map(versions.images)).toEqual(new Map([
      ['v1', 'clip-v1.mp4'],
      ['p1', 'poster-p1.png'],
      ['k1', 'kf1-k1.png'],
    ]))
  })
})
