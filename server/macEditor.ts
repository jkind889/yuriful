import { createHash } from 'node:crypto'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { LIVE_PATH, PHONE_HEADER, PREVIEW_DRAWING_HEADER, PREVIEW_REVISION_HEADER, PREVIEW_UPDATED_HEADER, TOKEN_COOKIE, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { findRunningVault } from './local.ts'
import type { RemoteMcp } from './remoteMcp.ts'

/** A Mac gets the editor. An iPhone or iPad gets the phone view and never the editor. */
export type Role = 'editor' | 'phone'
const ROLES = new Map<string, Role>([['macos', 'editor'], ['ios', 'phone']])

// Serve replaces X-Forwarded-For with the peer's tailnet IP. Only accept one
// exact address from the owner's current peer list. A login alone says nothing
// of the device, and a DNS name can be reused after a machine is removed.
interface Peer {
  ID: string
  DNSName: string
  OS: string
  UserID: number
  TailscaleIPs: string[]
  Expired?: boolean
  ShareeNode?: boolean
}
export function deviceAccess(owner: number, names: string[], initial: Peer[]) {
  const owned = (p: Peer) => p.ID && p.UserID === owner && !p.Expired && !p.ShareeNode
  const roleOf = (p: Peer) => ROLES.get(p.OS.toLowerCase())
  const pinned = new Map<string, { id: string; role: Role }>()
  const roles = new Map<string, Role>()
  for (const name of names) {
    const peer = initial.find(p => p.DNSName === name + '.' && owned(p))
    if (!peer) throw Error('Check the device name ' + name + ' and sign in with the same Tailscale account.')
    const role = roleOf(peer)
    if (!role) throw Error(name + ' runs ' + (peer.OS || 'an unknown system') + '. Only Macs, iPhones and iPads can open this link.')
    pinned.set(peer.DNSName, { id: peer.ID, role })
    roles.set(name, role)
  }
  // The role is pinned with the ID, so a device that reports another system loses access instead of changing role.
  const select = (peers: Peer[]) => {
    const allowed = new Map<string, Role>()
    for (const peer of peers) {
      const pin = pinned.get(peer.DNSName)
      if (pin && owned(peer) && pin.id === peer.ID && pin.role === roleOf(peer)) {
        for (const ip of peer.TailscaleIPs) allowed.set(ip, pin.role)
      }
    }
    return allowed
  }
  return { roles, select }
}

/** What the command prints: which of the named devices get the editor and which the phone view. */
export function accessLines(roles: ReadonlyMap<string, Role>, host: string): string[] {
  const line = (role: Role, words: string) => {
    const names = [...roles].filter(([, r]) => r === role).map(([name]) => name.split('.')[0])
    return names.length ? [words + ' for ' + names.join(', ') + ' on your Tailscale account at https://' + host + '/boards'] : []
  }
  return [...line('editor', 'Editor'), ...line('phone', 'Phone view')]
}

export interface EditorAccess {
  host: string
  login: string
  /** The role of the device at this address, or undefined when it may not open the link. */
  roleOf: (ip: string) => Promise<Role | undefined>
}

export type EditorFiles = Map<string, { type: string; body: string | Uint8Array }>

const editorPage = (path: string) => /^\/(|index\.html|boards|new|b\/[^/]+)$/.test(path)

/** The bundled file a role gets at `path`. Both pages share their addresses, so neither role can ask for the other's by name. */
function fileAt(role: Role, path: string): string | null {
  if (role === 'editor') return editorPage(path) ? '/index.html' : path === '/phone.html' ? null : path
  if (path === '/new') return null
  return editorPage(path) ? '/phone.html' : path.endsWith('.html') ? null : path
}

async function trustedDevice(req: IncomingMessage, access: EditorAccess): Promise<Role | undefined> {
  const h = req.headers
  const ip = h['x-forwarded-for']
  if (h.host !== access.host || h['x-forwarded-proto'] !== 'https' || h['tailscale-user-login'] !== access.login ||
      typeof ip !== 'string' || !ip || ip.includes(',')) return undefined
  return access.roleOf(ip)
}

async function authorized(req: IncomingMessage, access: EditorAccess, page = false): Promise<Role | undefined> {
  const h = req.headers
  const origin = 'https://' + access.host
  if (h.origin !== undefined && h.origin !== origin) return undefined
  // A video element asks for its bytes with HEAD and GET, and sends no Origin.
  const reading = req.method === 'GET' || req.method === 'HEAD'
  if ((!reading || h.upgrade) && h.origin !== origin) return undefined
  // A bookmark or a link from chat can open the editor. Only the editor
  // origin may then fetch data, write, or attach its live socket.
  const openPage = page && req.method === 'GET' && h['sec-fetch-mode'] === 'navigate' && h['sec-fetch-dest'] === 'document'
  if (!openPage && h['sec-fetch-site'] && !['same-origin', 'none'].includes(h['sec-fetch-site'])) return undefined
  return trustedDevice(req, access)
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

// A phone reads what the phone view shows, accepts or rejects what waits and answers questions.
// The vault takes a phone's `save` only with the waiting proposal it accepts.
// Add nothing here that the view does not ask for. A board is named by its file,
// so a phone can't make one through `new`.
function phoneRoute(method: string, path: string) {
  switch (method) {
    case 'GET':
      return /^\/api\/(vault|boards|fonts(\/font-[0-9a-f]{64})?|images\/details|assets\/[^/]+|notes(-assets)?\/.+|boards\/[^/]+(\/(requests|proposals))?)$/.test(path)
    case 'HEAD':
      return /^\/api\/assets\/[^/]+$/.test(path)
    case 'POST':
      return /^\/api\/boards\/[^/]+\.board\.jsonl\/(save|requests|proposals\/[^/]+\/outcomes)$/.test(path)
    default:
      return false
  }
}

const CHOOSE_LIMIT = 4096

/** The body of a phone's answer to a question, or null for any other card action. */
async function chooseBody(req: IncomingMessage): Promise<Buffer | null> {
  if (!/^application\/json(; ?charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) return null
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > CHOOSE_LIMIT) return null
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  let card: Record<string, unknown> | null
  try {
    card = JSON.parse(bytes.toString('utf8'))
  } catch {
    return null
  }
  if (!card || Object.keys(card).sort().join() !== 'action,choice,id,version' || card.action !== 'choose' ||
      typeof card.id !== 'string' || typeof card.version !== 'number' || typeof card.choice !== 'string') return null
  // Two equal keys would hide one from this check. Only the text JSON.stringify writes is taken, and it never has them.
  return Buffer.from(JSON.stringify(card)).equals(bytes) ? bytes : null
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

/** `body`: the bytes already read from the request, sent on as they came. */
function forward(req: IncomingMessage, res: ServerResponse, running: Running, role: Role, path = req.url, body?: Buffer) {
  // Construct a local tab request from scratch. In particular, never forward
  // Authorization, agent identity, cookies or arbitrary connection headers.
  const headers: http.OutgoingHttpHeaders = { cookie: cookie(running), ...(role === 'phone' && { [PHONE_HEADER]: '1' }) }
  for (const name of ['content-type', 'range', 'x-yuriful-name', VAULT_HEADER, PREVIEW_REVISION_HEADER, PREVIEW_DRAWING_HEADER]) {
    const value = req.headers[name.toLowerCase()]
    if (typeof value === 'string') headers[name] = value
  }
  const upstream = http.request({ hostname: '127.0.0.1', port: running.port, method: req.method, path, headers }, reply => {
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
  if (body) upstream.end(body)
  else req.pipe(upstream)
}

/**
 * The address a device's live link is opened at, or null when it is refused. A Mac attaches as a tab. A phone's
 * page asks for a tab too, but it only listens: its request is written afresh, so nothing else it asks for
 * gets through, a second `role` included.
 */
function liveTarget(role: Role, url: URL, raw: string): string | null {
  const asked = url.searchParams.get('role')
  const vault = url.searchParams.get('vault')
  if (!vault || asked === 'agent') return null
  if (role === 'editor') return asked === 'tab' ? raw : null
  return LIVE_PATH + '?' + new URLSearchParams({ role: 'viewer', vault, board: url.searchParams.get('board') ?? '' })
}

function live(req: IncomingMessage, socket: Duplex, head: Buffer, running: Running, path: string) {
  const key = req.headers['sec-websocket-key']
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') return socket.destroy()
  // Negotiate an uncompressed socket. Only the WebSocket accept value
  // travels back across Serve, never a local cookie or a raw HTTP response.
  const upstream = http.request({
    hostname: '127.0.0.1', port: running.port, path, method: 'GET', agent: false,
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
  const policyOf = (page: string) => {
    const html = files.get(page)?.body
    const inline = inlineScriptSources(typeof html === 'string' ? html : html ? new TextDecoder().decode(html) : '')
    const scripts = inline ? "; script-src 'self'" + inline : ''
    return "default-src 'self'" + scripts + "; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' wss://" + access.host + "; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'"
  }
  const policies = { editor: policyOf('/index.html'), phone: policyOf('/phone.html') }
  const server = http.createServer(async (req, res) => {
    req.on('error', () => res.destroy())
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', policies.editor)
    try {
      const url = targetOf(req, access.host)
      if (!url) return refuse(req, res, 400)
      const path = url.pathname
      if (mcp && (req.url === '/mcp' || req.url === '/mcp/upload' || (req.method === 'DELETE' && req.url?.startsWith('/mcp/upload/')))) {
        if (await trustedDevice(req, access) !== 'editor') return refuse(req, res, 403)
        await mcp.handle(req, res)
        return
      }
      const role = await authorized(req, access, editorPage(path))
      if (!role) return refuse(req, res, 403)
      res.setHeader('Content-Security-Policy', policies[role])
      if (path.startsWith('/api/')) {
        const routeFor = role === 'phone' ? phoneRoute : editorRoute
        if (!routeFor(req.method ?? '', path)) return refuse(req, res, 404)
        if (req.method !== 'GET' && req.method !== 'HEAD' && !req.headers[VAULT_HEADER.toLowerCase()]) return refuse(req, res, 403)
        let body: Buffer | undefined
        if (role === 'phone' && req.method === 'POST' && path.endsWith('/requests')) {
          const choice = await chooseBody(req)
          if (!choice) return refuse(req, res, 400)
          body = choice
        }
        // Asking for a picture's details makes its details file. A phone only looks.
        if (role === 'phone' && path === '/api/images/details') url.searchParams.set('look', '1')
        const running = await findRunningVault(folder)
        if (!running) return refuse(req, res, 503)
        if (!res.destroyed) forward(req, res, running, role, role === 'phone' ? url.pathname + url.search : req.url, body)
        return
      }
      const name = fileAt(role, path)
      const file = name === null ? undefined : files.get(name)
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
      if (req.method !== 'GET' || url?.pathname !== LIVE_PATH) return socket.destroy()
      const role = await authorized(req, access)
      const path = role && liveTarget(role, url, req.url!)
      if (!path) return socket.destroy()
      const running = await findRunningVault(folder)
      if (!running || socket.destroyed) return socket.destroy()
      live(req, socket, head, running, path)
    } catch {
      socket.destroy()
    }
  })
  return server
}
