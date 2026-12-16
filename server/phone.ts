import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { CAPTURE_LIMIT_BYTES, captureOf, type Capture } from '../src/model/inbox.ts'
import { ask } from './agentProposals.ts'
import { findRunningVault } from './local.ts'
import { imageInfo } from './imageInfo.ts'

// A separate loopback listener behind Tailscale Serve. Never pass through
// remote requests, headers, paths or replies to/from the vault.
const asset = (name: string) => readFileSync(new URL('./phone/' + name, import.meta.url), 'utf8')
const unknownSave = 'Could not confirm the save. Check Inbox before sending again.'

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
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const send = (status: number, body: string, type = 'text/plain') => {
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
      const item = await capture(req)
      if (!item) return send(400, 'Send words, a link or a photo up to 32 MB. Try JPEG or PNG.')
      const running = await findRunningVault(folder)
      if (!running) return send(503, 'Open this folder in Yuriful on your PC, then try again.')
      const body = JSON.stringify({ action: 'capture', ...item })
      const result = await ask(running, 'POST', '/api/inbox', body, 'application/json', 'Phone')
      if (!result) return send(502, unknownSave)
      if (result.status !== 200 || result.json.ok !== true) {
        return send(400, 'Yuriful couldn’t save this reference. Check the link, text length or photo format.')
      }
      send(200, 'Saved to Inbox.')
    } catch {
      if (!res.destroyed) send(502, unknownSave)
    } finally {
      busy = false
    }
  })
  server.requestTimeout = 120_000
  return server
}
