/// <reference types="node" />
/**
 * The vault's requests (agent canvas, Slice 2 plan, rules 14 to 19 and 28). A plain function of
 * Node's request and response, so that the Vite dev server can mount it (2c) and the test harness
 * can put it on a bare `http` server. Routes are listed in `src/persistence/vaultApi.ts`.
 *
 * Rule 28, on every route: the request is addressed to this server by its own name and port; one
 * that carries an `Origin` carries this server's own; and it carries the vault's token, as the
 * cookie `yuriful_token` or `Authorization: Bearer`. Anything else is refused before anything is
 * read or written.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { imageTypeOfFileName } from '../src/model/vaultNames.ts'
import type { ImageUpload, SaveAnswer, SaveRequest } from '../src/persistence/vaultApi.ts'
import { TOKEN_COOKIE } from '../src/persistence/vaultApi.ts'
import type { Vault } from './vault.ts'

/** A whole board, with long texts, stays far below this; an image may be large. */
const SAVE_LIMIT = 64 * 1024 * 1024
const IMAGE_LIMIT = 512 * 1024 * 1024

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i
const LOOPBACK_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i

const STATUS: Record<Exclude<SaveAnswer, { ok: true }>['error'], number> = {
  conflict: 409,
  newer: 409,
  'need-board': 412,
  missing: 422,
  unstorable: 422,
  busy: 503,
  'bad-request': 400,
}

class TooLarge extends Error {}

const digest = (s: string) => createHash('sha256').update(s).digest()

/** Compared in constant time, whatever the lengths. */
function sameToken(given: string, token: string): boolean {
  return timingSafeEqual(digest(given), digest(token))
}

function cookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return undefined
}

/** The origin a Referer names, or '' when it cannot be read as an address. */
function originOf(referer: string): string {
  try {
    return new URL(referer).origin
  } catch {
    return ''
  }
}

/** Rule 28, first part: the request is addressed to this server by its own name and port. */
export function addressedToSelf(req: IncomingMessage): boolean {
  const m = LOOPBACK_HOST.exec(req.headers.host ?? '')
  return m !== null && Number(m[1] ?? 80) === req.socket.localPort
}

/** Rule 28: why this request is refused, or null when it may be answered. */
export function refusal(req: IncomingMessage, token: string): { status: number; error: string } | null {
  const port = req.socket.localPort
  const own = (m: RegExpExecArray | null) => m !== null && Number(m[1] ?? 80) === port
  if (!addressedToSelf(req)) return { status: 403, error: 'This server answers only to its own address.' }
  const origin = req.headers.origin
  if (origin !== undefined && !own(LOOPBACK_ORIGIN.exec(origin))) return { status: 403, error: 'This server answers only its own page.' }
  // Without an Origin, a Referer that names another site still says where the request came from.
  if (origin === undefined && req.headers.referer !== undefined && !own(LOOPBACK_ORIGIN.exec(originOf(req.headers.referer)))) return { status: 403, error: 'This server answers only its own page.' }
  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return { status: 403, error: 'This server answers only its own page.' }
  const bearer = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '')?.[1]
  const given = [bearer, cookie(req.headers.cookie, TOKEN_COOKIE)].filter((t): t is string => t !== undefined)
  // Every candidate is compared, so the time taken does not say which one was wrong.
  if (!given.map((t) => sameToken(t, token)).includes(true)) return { status: 401, error: 'This request does not carry the vault’s token.' }
  return null
}

/** The cookie that hands the token to the app's page (rule 28): scripts cannot read it and other sites cannot send it. */
export function tokenCookie(token: string): string {
  return `${TOKEN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict`
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(json)
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const take = (chunk: Buffer) => {
      size += chunk.length
      if (size <= limit) return void chunks.push(chunk)
      // Too large: the rest is read and dropped, so the tab hears 413 rather than a cut connection.
      req.off('data', take)
      req.resume()
      reject(new TooLarge())
    }
    req.on('data', take)
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function tooLarge(res: ServerResponse, detail: string): void {
  res.setHeader('Connection', 'close')
  send(res, 413, { ok: false, error: 'bad-request', detail })
}

const sendAnswer = (res: ServerResponse, answer: SaveAnswer | { ok: true; file: string }) => send(res, answer.ok ? 200 : STATUS[answer.error], answer)

async function route(vault: Vault, req: IncomingMessage, res: ServerResponse, url: URL, limits: Limits): Promise<void> {
  const parts = url.pathname.split('/').slice(2) // after "/api/"
  const method = req.method ?? 'GET'
  const only = (allowed: string) => {
    if (method === allowed) return true
    res.setHeader('Allow', allowed)
    send(res, 405, { ok: false, error: 'bad-request', detail: `Use ${allowed}.` })
    return false
  }
  if (parts.length === 1 && parts[0] === 'vault') {
    if (only('GET')) send(res, 200, await vault.info())
  } else if (parts.length === 1 && parts[0] === 'board') {
    if (only('GET')) send(res, 200, await vault.load())
  } else if (parts.length === 1 && parts[0] === 'save') {
    if (!only('POST')) return
    let body: SaveRequest
    try {
      body = JSON.parse((await readBody(req, limits.save)).toString('utf8')) as SaveRequest
      if (typeof body !== 'object' || body === null) throw new SyntaxError()
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, 'This save is too large.')
      return send(res, 400, { ok: false, error: 'bad-request', detail: 'A save is JSON.' })
    }
    sendAnswer(res, await vault.save(body))
  } else if (parts.length === 2 && parts[0] === 'assets') {
    let name: string
    try {
      name = decodeURIComponent(parts[1]!)
    } catch {
      return send(res, 404, { ok: false, error: 'bad-request', detail: 'No such image.' })
    }
    if (method === 'GET') {
      const bytes = vault.readImage(name)
      if (!bytes) return send(res, 404, { ok: false, error: 'bad-request', detail: 'No such image.' })
      res.writeHead(200, {
        'Content-Type': imageTypeOfFileName(name) || 'application/octet-stream',
        'Content-Length': bytes.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        // An SVG opened at this address must not run as a page of this origin.
        'Content-Security-Policy': "sandbox; default-src 'none'",
      })
      res.end(bytes)
    } else if (only('PUT')) {
      let body: Buffer
      try {
        body = await readBody(req, limits.image)
      } catch (e) {
        if (e instanceof TooLarge) return tooLarge(res, 'This image is too large.')
        throw e
      }
      const cut = body.indexOf(0x0a)
      let head: ImageUpload
      try {
        head = JSON.parse(body.subarray(0, cut < 0 ? 0 : cut).toString('utf8')) as ImageUpload
        if (cut < 0 || typeof head.name !== 'string' || typeof head.type !== 'string' || !Array.isArray(head.ids) || (head.base !== null && typeof head.base !== 'string')) throw new SyntaxError()
      } catch {
        return send(res, 400, { ok: false, error: 'bad-request', detail: 'An image comes after a line of JSON that says what it is.' })
      }
      const mine = Array.isArray(head.mine) ? head.mine.filter((m) => typeof m === 'string') : []
      sendAnswer(res, await vault.putImage({ id: name, name: head.name, type: head.type, bytes: body.subarray(cut + 1) }, { base: head.base, mine, ids: head.ids }))
    }
  } else {
    send(res, 404, { ok: false, error: 'bad-request', detail: 'No such route.' })
  }
}

export type VaultHandler = (req: IncomingMessage, res: ServerResponse, next?: (err?: unknown) => void) => void

/** Answers every request under `/api/`; anything else goes to `next` (the dev server), or is not found. */
/** The largest body each kind of request may carry, in bytes. */
export interface Limits {
  save: number
  image: number
}

export function createVaultHandler(vault: Vault, limits: Limits = { save: SAVE_LIMIT, image: IMAGE_LIMIT }): VaultHandler {
  return (req, res, next) => {
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      // A target that cannot be read as a path: refused like any other request first, otherwise a bad request.
      const refused = refusal(req, vault.token)
      res.setHeader('Connection', 'close')
      req.resume()
      send(res, refused?.status ?? 400, { ok: false, error: refused ? 'refused' : 'bad-request', detail: refused?.error ?? 'This address cannot be read.' })
      return
    }
    if (!url.pathname.startsWith('/api/')) {
      if (next) next()
      else send(res, 404, { ok: false, error: 'bad-request', detail: 'No such route.' })
      return
    }
    const refused = refusal(req, vault.token)
    if (refused) {
      res.setHeader('Connection', 'close')
      req.resume()
      send(res, refused.status, { ok: false, error: 'refused', detail: refused.error })
      return
    }
    route(vault, req, res, url, limits).catch((e: unknown) => {
      if (res.headersSent) res.destroy()
      else send(res, 500, { ok: false, error: 'internal', detail: e instanceof Error ? e.message : String(e) })
    })
  }
}
