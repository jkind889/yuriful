import { createHash } from 'node:crypto'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { LIVE_PATH, PREVIEW_DRAWING_HEADER, PREVIEW_REVISION_HEADER, PREVIEW_UPDATED_HEADER, TOKEN_COOKIE, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { findRunningVault } from './local.ts'
import type { RemoteMcp } from './remoteMcp.ts'

// Serve replaces X-Forwarded-For with the peer's tailnet IP. Only accept one
// exact address from the owner's current peer list. A login alone includes
// phones, and a DNS name can be reused after a machine is removed.
interface Peer {
  ID: string
  DNSName: string
  OS: string
  UserID: number
  TailscaleIPs: string[]
  Expired?: boolean
  ShareeNode?: boolean
}
export function macAccess(owner: number, names: string[], initial: Peer[]) {
  const eligible = (p: Peer) => p.ID && p.UserID === owner && !p.Expired && !p.ShareeNode && p.OS.toLowerCase() === 'macos'
  const pinned = new Map<string, string>()
  for (const name of names) {
    const peer = initial.find(p => p.DNSName === name + '.' && eligible(p))
    if (!peer) throw Error('Check the Mac name ' + name + ' and sign in with the same Tailscale account.')
    pinned.set(peer.DNSName, peer.ID)
  }
  return (peers: Peer[]) => {
    const allowed = new Set<string>()
    for (const peer of peers) {
      if (eligible(peer) && pinned.get(peer.DNSName) === peer.ID) {
        for (const ip of peer.TailscaleIPs) allowed.add(ip)
      }
    }
    return allowed
  }
}

export interface EditorAccess {
  host: string
  login: string
  allows: (ip: string) => Promise<boolean>
}

export type EditorFiles = Map<string, { type: string; body: string | Uint8Array }>

const editorPage = (path: string) => /^\/(|index\.html|boards|new|b\/[^/]+)$/.test(path)

async function trustedMac(req: IncomingMessage, access: EditorAccess): Promise<boolean> {
  const h = req.headers
  const ip = h['x-forwarded-for']
  if (h.host !== access.host || h['x-forwarded-proto'] !== 'https' || h['tailscale-user-login'] !== access.login ||
      typeof ip !== 'string' || !ip || ip.includes(',')) return false
  return access.allows(ip)
}

async function authorized(req: IncomingMessage, access: EditorAccess, page = false): Promise<boolean> {
  const h = req.headers
  const origin = 'https://' + access.host
  if (h.origin !== undefined && h.origin !== origin) return false
  // A video element asks for its bytes with HEAD and GET, and sends no Origin.
  const reading = req.method === 'GET' || req.method === 'HEAD'
  if ((!reading || h.upgrade) && h.origin !== origin) return false
  // A bookmark or a link from chat can open the editor. Only the editor
  // origin may then fetch data, write, or attach its live socket.
  const openPage = page && req.method === 'GET' && h['sec-fetch-mode'] === 'navigate' && h['sec-fetch-dest'] === 'document'
  if (!openPage && h['sec-fetch-site'] && !['same-origin', 'none'].includes(h['sec-fetch-site'])) return false
  return trustedMac(req, access)
}

// Restrict the loopback service to the operations used by a tab. In
// particular, a tab may decide a proposal but never submit one as an agent.
function editorRoute(method: string, path: string) {
  switch (method) {
    case 'GET':
      return /^\/api\/(vault|boards|find|links|fonts(\/font-[0-9a-f]{64})?|images\/details|agent-inbox|(stash|inbox)(\/(image|video)\/[^/]+)?|assets\/[^/]+|notes|notes(-assets)?\/.+|boards\/[^/]+(\/(versions|requests|proposals|previews\/[^/]+))?)$/.test(path)
    case 'HEAD':
      return /^\/api\/(assets|(stash|inbox)\/video)\/[^/]+$/.test(path)
    case 'POST':
      return /^\/api\/(fonts|(stash|inbox)(\/video)?|images\/(details|similar)|notes(\/(delete|restore|rename))?|bin\/[^/]+\/restore|boards\/[^/]+\/(save|rename|direct-edits|duplicate|delete|requests|proposals\/[^/]+\/outcomes))$/.test(path)
    case 'PUT':
      return /^\/api\/(assets\/[^/]+|notes\/.+|boards\/[^/]+\/previews\/[^/]+)$/.test(path)
    default:
      return false
  }
}

function targetOf(req: IncomingMessage, host: string) {
  const raw = req.url ?? ''
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || raw.includes('#')) return null
  const url = new URL(raw, 'https://' + host)
  return url.pathname === raw.split('?')[0] ? url : null
}

function refuse(req: IncomingMessage, res: ServerResponse, status: number) {
  req.resume()
  if (res.headersSent || res.destroyed) return res.destroy()
  // chooseStore must never mistake a disconnected vault for browser storage.
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ ok: false, error: status === 503 ? 'unavailable' : 'refused' }))
}

type Running = { port: number; token: string }
const cookie = (running: Running) => TOKEN_COOKIE + '=' + running.token

function forward(req: IncomingMessage, res: ServerResponse, running: Running) {
  // Construct a local tab request from scratch. In particular, never forward
  // Authorization, agent identity, cookies or arbitrary connection headers.
  const headers: http.OutgoingHttpHeaders = { cookie: cookie(running) }
  for (const name of ['content-type', 'range', 'x-yuriful-name', VAULT_HEADER, PREVIEW_REVISION_HEADER, PREVIEW_DRAWING_HEADER]) {
    const value = req.headers[name.toLowerCase()]
    if (typeof value === 'string') headers[name] = value
  }
  const upstream = http.request({ hostname: '127.0.0.1', port: running.port, method: req.method, path: req.url, headers }, reply => {
    for (const name of ['content-type', 'content-length', 'accept-ranges', 'content-range', 'content-security-policy', PREVIEW_REVISION_HEADER, PREVIEW_UPDATED_HEADER]) {
      const value = reply.headers[name.toLowerCase()]
      if (value !== undefined) res.setHeader(name, value)
    }
    res.writeHead(reply.statusCode ?? 502)
    reply.on('error', () => res.destroy())
    reply.pipe(res)
  })
  upstream.on('error', () => refuse(req, res, 503))
  res.once('close', () => upstream.destroy())
  req.pipe(upstream)
}

function live(req: IncomingMessage, socket: Duplex, head: Buffer, running: Running) {
  const key = req.headers['sec-websocket-key']
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') return socket.destroy()
  // Negotiate an uncompressed tab socket. Only the WebSocket accept value
  // travels back across Serve, never a local cookie or a raw HTTP response.
  const upstream = http.request({
    hostname: '127.0.0.1', port: running.port, path: req.url, method: 'GET', agent: false,
    headers: { cookie: cookie(running), Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
  })
  socket.once('close', () => upstream.destroy())
  upstream.on('error', () => socket.destroy())
  upstream.on('response', reply => { reply.resume(); socket.destroy() })
  upstream.on('upgrade', (reply, remote, extra) => {
    const accept = reply.headers['sec-websocket-accept']
    if (!accept || socket.destroyed) { remote.destroy(); socket.destroy(); return }
    remote.on('error', () => socket.destroy())
    remote.once('close', () => socket.destroy())
    socket.once('close', () => remote.destroy())
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    if (extra.length) socket.write(extra)
    if (head.length) remote.write(head)
    socket.pipe(remote).pipe(socket)
  })
  upstream.end()
}

/** The page's own inline scripts (the studio theme set before the first paint), each allowed by its hash alone. */
export function inlineScriptSources(html: string): string {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => " 'sha256-" + createHash('sha256').update(m[1]!.replace(/\r\n?/g, '\n')).digest('base64') + "'")
    .join('')
}

// Dedicated loopback target for Tailscale Serve. No Vite development server,
// source files, arbitrary filesystem lookup or second writer on the folder.
export function macEditor(folder: string, access: EditorAccess, files: EditorFiles, mcp?: RemoteMcp) {
  const html = files.get('/index.html')?.body
  const inline = inlineScriptSources(typeof html === 'string' ? html : html ? new TextDecoder().decode(html) : '')
  const scripts = inline ? "; script-src 'self'" + inline : ''
  const server = http.createServer(async (req, res) => {
    req.on('error', () => res.destroy())
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'" + scripts + "; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' wss://" + access.host + "; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'")
    try {
      const url = targetOf(req, access.host)
      if (!url) return refuse(req, res, 400)
      const path = url.pathname
      if (mcp && (req.url === '/mcp' || req.url === '/mcp/upload' || (req.method === 'DELETE' && req.url?.startsWith('/mcp/upload/')))) {
        if (!await trustedMac(req, access)) return refuse(req, res, 403)
        await mcp.handle(req, res)
        return
      }
      const page = editorPage(path)
      if (!await authorized(req, access, page)) return refuse(req, res, 403)
      if (path.startsWith('/api/')) {
        if (!editorRoute(req.method ?? '', path)) return refuse(req, res, 404)
        if (req.method !== 'GET' && req.method !== 'HEAD' && !req.headers[VAULT_HEADER.toLowerCase()]) return refuse(req, res, 403)
        const running = await findRunningVault(folder)
        if (!running) return refuse(req, res, 503)
        if (!res.destroyed) forward(req, res, running)
        return
      }
      const file = files.get(page ? '/index.html' : path)
      if (req.method !== 'GET' || !file) return refuse(req, res, 404)
      res.writeHead(200, { 'Content-Type': file.type })
      res.end(file.body)
    } catch {
      refuse(req, res, 503)
    }
  })
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    try {
      const url = targetOf(req, access.host)
      if (req.method !== 'GET' || url?.pathname !== LIVE_PATH || url.searchParams.get('role') !== 'tab' ||
          !url.searchParams.get('vault') || !await authorized(req, access)) return socket.destroy()
      const running = await findRunningVault(folder)
      if (!running || socket.destroyed) return socket.destroy()
      live(req, socket, head, running)
    } catch {
      socket.destroy()
    }
  })
  return server
}
