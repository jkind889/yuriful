import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { CAPTURE_LIMIT_BYTES, captureOf, type Capture } from '../src/model/inbox.ts'
import { sendVideo, videoHeaders, VideoRefusal } from './videoCapture.ts'
import { isVideoMime } from './videoMedia.ts'
import { ask } from './agentProposals.ts'
import { findRunningVault } from './local.ts'
import { imageInfo } from './imageInfo.ts'

// A separate loopback listener behind Tailscale Serve. Never pass through
// remote requests, headers, paths or replies to/from the vault.
const asset = (name: string) => readFileSync(new URL('./phone/' + name, import.meta.url), 'utf8')
const unknownSave = 'Could not confirm the save. Check Stash before sending again.'

async function capture(req: IncomingMessage): Promise<Capture | null> {
  const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  const picture = type === 'application/octet-stream'
  if (!picture && type !== 'text/plain') return null
  const limit = picture ? CAPTURE_LIMIT_BYTES : 200_000
  if (Number(req.headers['content-length']) > limit) return null
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) return null
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  if (!picture) return captureOf(bytes.toString('utf8'))
  const info = imageInfo(bytes)
  if (!info || info.type === 'image/svg+xml') return null
  return { image: { name: 'Photo.' + info.type.slice(6), base64: bytes.toString('base64') } }
}

export function phoneServer(folder: string, host: string, login: string) {
  if (!login || !host) throw Error('Sign in to Tailscale first.')
  // A page left open for another folder must never silently post here.
  const session = randomBytes(24).toString('hex')
  const pages = new Map([
    ['/', { type: 'text/html', body: asset('index.html').replace('SESSION_KEY', session) }],
    ['/phone.css', { type: 'text/css', body: asset('phone.css') }],
    ['/phone.js', { type: 'text/javascript', body: asset('phone.js') }],
  ])
  let busy = false
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src blob:; media-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const send = (status: number, body: string, type = 'text/plain') => {
      if (status === 413) res.setHeader('Connection', 'close')
      req.resume()
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' })
      res.end(body)
    }
    if (req.headers.host !== host || req.headers['tailscale-user-login'] !== login) {
      return send(403, 'Use the Tailscale account that runs Yuriful.')
    }
    const page = pages.get(req.url ?? '')
    if (req.method === 'GET' && page) return send(200, page.body, page.type)
    if (req.method !== 'POST' || req.url !== '/capture') return send(404, 'Page not found.')
    if (req.headers.origin !== 'https://' + host || req.headers['x-yuriful-capture'] !== session) {
      return send(403, 'This page expired. Copy your draft, then reload.')
    }
    if (busy) return send(429, 'Another reference is saving. Try again in a moment.')
    busy = true
    try {
      const video = isVideoMime(req.headers['content-type'] ?? '') ? videoHeaders(req) : null
      const item = video ? null : await capture(req)
      if (!video && !item) return send(400, 'Send words, a link, a photo up to 32 MB, or an MP4 or WebM video up to 100 MB.')
      const running = await findRunningVault(folder)
      if (!running) return send(503, 'Open this folder in Yuriful on your PC, then try again.')
      const result = video
        ? await sendVideo(running, req.iterator({ destroyOnReturn: false }), video.type, video.name, 'Phone')
        : await ask(running, 'POST', '/api/stash', JSON.stringify({ action: 'capture', ...item }), 'application/json', 'Phone')
      if (!result) return send(502, unknownSave)
      if (result.status !== 200 || result.json.ok !== true) {
        return send(400, 'Yuriful couldn’t save this reference. Check the link, text length or file format.')
      }
      send(200, 'Saved to Stash.')
    } catch (error) {
      if (error instanceof VideoRefusal) return send(error.status, 'Choose an MP4 or WebM video up to 100 MB.')
      if (!res.destroyed) send(502, unknownSave)
    } finally {
      busy = false
    }
  })
  server.requestTimeout = 120_000
  return server
}
