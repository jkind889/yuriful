/// <reference types="node" />
/**
 * The vault's requests (agent canvas, Slice 2 plan, rules 14 to 19 and 28; Slice 3 plan, the routes
 * "Fixed for the tests", one board among many named by its file in each). A plain function of
 * Node's request and response, so that the Vite dev server can mount it (2c) and the test harness
 * can put it on a bare `http` server. Routes are listed in `src/persistence/vaultApi.ts`.
 *
 * Rule 28, on every route: the request is addressed to this server by its own name and port; one
 * that carries an `Origin` carries this server's own; and it carries the vault's token, as the
 * cookie `yuriful_token` (or the cookie named after this folder's key) or `Authorization: Bearer`.
 * Anything else is refused before anything is read or written.
 *
 * Rules 28a to 28d, after that: `GET /api/vault` gives this folder's key, and any other request that
 * carries a key in `X-Yuriful-Vault` which is not this folder's is refused (409, `other-vault`)
 * before its body is read or the folder is looked at. A request with no key is answered as before.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { imageTypeOfFileName } from '../src/model/vaultNames.ts'
import type { ActionAnswer, ActionRequest, FindAnswer, ImageUpload, LivePictureRequest, OtherVaultAnswer, PreviewAnswer, SaveAnswer, SaveRequest, VaultAnswer } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, FIND_PAGE_LIMIT, NEW_BOARD, PREVIEW_REVISION_HEADER, PREVIEW_UPDATED_HEADER, TOKEN_COOKIE, VAULT_HEADER, vaultTokenCookieName } from '../src/persistence/vaultApi.ts'
import type { LiveHub } from './liveHub.ts'
import { isPreviewRevision, pictureInfo, PREVIEW_LIMIT, previewIdRefusal } from './previews.ts'
import { findInFolder } from './readingFolder.ts'
import { boardNameRefusal } from './vault.ts'
import type { Vault } from './vault.ts'

/** A whole board, with long texts, stays far below this; an image may be large. */
const SAVE_LIMIT = 64 * 1024 * 1024
const IMAGE_LIMIT = 512 * 1024 * 1024

/** `VAULT_HEADER` as Node names it. */
const VAULT_KEY_HEADER = VAULT_HEADER.toLowerCase()

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i
const LOOPBACK_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i

const STATUS: Record<Exclude<SaveAnswer | ActionAnswer, { ok: true }>['error'], number> = {
  conflict: 409,
  'other-board': 409, // a list action's id is not the id of the board its file holds now; nothing was changed
  newer: 409,
  'need-board': 412,
  missing: 422,
  unstorable: 422,
  busy: 503,
  'cannot-write': 507, // rule W1: the folder refused the write; not a fault in Yuriful
  'bad-request': 400,
  deleted: 410, // B32: the board lies in this computer's bin
}

/** The board actions of step 3b, by the last segment of `/api/boards/<file>/<action>`. */
const ACTIONS = new Set(['rename', 'duplicate', 'delete'])

/** What a board action's body must be (`ActionRequest`), said when it is not. */
const ACTION_BODY: Record<string, string> = {
  rename: 'A rename is JSON with the board’s id and the new title: { "id": "…", "title": "…" }.',
  duplicate: 'A duplicate is JSON with the board’s id: { "id": "…" }.',
  delete: 'A delete is JSON with the board’s id: { "id": "…" }.',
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

/**
 * Rule 28b: the key of this folder on this computer. The same folder gives the same key however its
 * path was typed (its real path, in one case where names ignore case); another folder, a copy of
 * this one included, gives another, because the path is part of it. Made from the token, which it
 * does not give away.
 */
export function vaultKey(folder: string, token: string): string {
  let where = path.resolve(folder)
  try {
    where = fs.realpathSync.native(where)
  } catch {
    /* not there: as typed, made whole */
  }
  if (process.platform === 'win32' || process.platform === 'darwin') where = where.toLowerCase()
  return createHmac('sha256', token).update(`yuriful vault key\0${where}`).digest('hex').slice(0, 32)
}

/** Rule 28: why this request is refused, or null when it may be answered. `key`: this folder's, whose own cookie also carries the token. */
export function refusal(req: IncomingMessage, token: string, key?: string): { status: number; error: string } | null {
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
  const named = key === undefined ? undefined : cookie(req.headers.cookie, vaultTokenCookieName(key))
  const given = [bearer, cookie(req.headers.cookie, TOKEN_COOKIE), named].filter((t): t is string => t !== undefined)
  // Every candidate is compared, so the time taken does not say which one was wrong.
  if (!given.map((t) => sameToken(t, token)).includes(true)) return { status: 401, error: 'This request does not carry the vault’s token.' }
  return null
}

/** The cookie that hands the token to the app's page (rule 28): scripts cannot read it and other sites cannot send it. */
export function tokenCookie(token: string): string {
  return `${TOKEN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict`
}

/** The token again, in the cookie named after this folder's key, which the page of another folder does not replace (rule 28e). */
export function vaultTokenCookie(key: string, token: string): string {
  return `${vaultTokenCookieName(key)}=${token}; Path=/; HttpOnly; SameSite=Strict`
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

const sendAnswer = (res: ServerResponse, answer: SaveAnswer | ActionAnswer) => send(res, answer.ok ? 200 : STATUS[answer.error], answer)

/** Rule L7: a frame that is not on the board as stored (or has no picture yet) is not found. */
const sendPreviewAnswer = (res: ServerResponse, answer: PreviewAnswer) => send(res, answer.ok ? 200 : answer.error === 'no-frame' ? 404 : STATUS[answer.error], answer)

async function route(vault: Vault, key: string, req: IncomingMessage, res: ServerResponse, url: URL, limits: Limits, live: LiveHub | undefined): Promise<void> {
  const parts = url.pathname.split('/').slice(2) // after "/api/"
  const method = req.method ?? 'GET'
  const only = (allowed: string) => {
    if (method === allowed) return true
    res.setHeader('Allow', allowed)
    send(res, 405, { ok: false, error: 'bad-request', detail: `Use ${allowed}.` })
    return false
  }
  /** A board's file name from the address (B1), or null once a refusal is sent: 400 for a name that is not a plain board file name. */
  const boardName = (raw: string, allowNew: boolean): string | null => {
    let name: string
    try {
      name = decodeURIComponent(raw)
    } catch {
      send(res, 400, { ok: false, error: 'bad-request', detail: 'This board name cannot be read.' })
      return null
    }
    if (allowNew && name === NEW_BOARD) return name
    const refused = boardNameRefusal(name)
    if (refused) {
      send(res, 400, { ok: false, error: 'bad-request', detail: refused })
      return null
    }
    return name
  }
  if (parts.length === 1 && parts[0] === 'vault') {
    if (only('GET')) send(res, 200, { ...(await vault.info()), vault: key } satisfies VaultAnswer)
  } else if (parts.length === 1 && parts[0] === 'boards') {
    if (only('GET')) send(res, 200, await vault.list())
  } else if (parts.length === 1 && parts[0] === 'find') {
    // Slice 4 step 4e, point 1: the folder as saved, read by the code of the command's `find`; nothing is written.
    if (!only('GET')) return
    const found = await findInFolder(vault.folder, url.searchParams.get('q') ?? '', FIND_PAGE_LIMIT)
    send(res, 200, { ok: true, ...found } satisfies FindAnswer)
  } else if (live && parts.length === 2 && parts[0] === 'live' && (parts[1] === 'context' || parts[1] === 'picture')) {
    // Rules L8 and L11 of the Slice 6 plan: what an open tab shows, and a picture it draws; `AGENT_HEADER` pulses the headers (V1).
    const named = req.headers[AGENT_HEADER.toLowerCase()]
    const agent = typeof named === 'string' ? named : null
    if (parts[1] === 'context') {
      if (only('GET')) send(res, 200, live.context(agent))
      return void req.resume()
    }
    if (!only('POST')) return void req.resume()
    let ask: LivePictureRequest | null = null
    try {
      const body: unknown = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'))
      const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      const fine =
        typeof b.target === 'string' && b.target.trim() !== '' && b.target.length <= 2000 &&
        (b.boardFile === undefined || (typeof b.boardFile === 'string' && boardNameRefusal(b.boardFile) === null)) &&
        (b.labels === undefined || typeof b.labels === 'boolean') &&
        (b.width === undefined || (typeof b.width === 'number' && Number.isInteger(b.width)))
      if (fine) ask = { target: b.target as string, ...(b.boardFile !== undefined && { boardFile: b.boardFile as string }), ...(b.labels !== undefined && { labels: b.labels as boolean }), ...(b.width !== undefined && { width: b.width as number }) }
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, 'This request is too large.')
    }
    if (!ask) return send(res, 400, { ok: false, reason: 'bad-request', message: 'A picture is asked for as JSON: { "target": "…", "boardFile"?: "…", "labels"?: true, "width"?: 1024 }.' })
    send(res, 200, await live.picture(ask, agent))
  } else if (parts.length === 4 && parts[0] === 'boards' && parts[2] === 'previews') {
    // Rule L7 of the Slice 6 plan: `/api/boards/<file>/previews/<frameId>?id=<boardId>`, a frame's picture.
    if (method !== 'GET' && method !== 'PUT') {
      req.resume()
      res.setHeader('Allow', 'GET, PUT')
      return send(res, 405, { ok: false, error: 'bad-request', detail: 'Use GET or PUT.' })
    }
    const name = boardName(parts[1]!, false)
    if (name === null) return void req.resume()
    let frameId = ''
    try {
      frameId = decodeURIComponent(parts[3]!)
    } catch {
      /* refused below */
    }
    const idRefused = previewIdRefusal(frameId)
    if (idRefused !== null) {
      req.resume()
      return send(res, 400, { ok: false, error: 'bad-request', detail: idRefused })
    }
    const id = url.searchParams.get('id') ?? undefined
    if (method === 'GET') {
      req.resume()
      const found = await vault.preview(name, id, frameId)
      if (!found.ok) return sendPreviewAnswer(res, found)
      res.writeHead(200, {
        'Content-Type': found.type,
        'Content-Length': found.bytes.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        [PREVIEW_UPDATED_HEADER]: String(found.entry.updatedAt),
        [PREVIEW_REVISION_HEADER]: found.entry.revision,
      })
      return void res.end(found.bytes)
    }
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
    const revision = req.headers[PREVIEW_REVISION_HEADER.toLowerCase()] ?? ''
    if (type !== 'image/webp' && type !== 'image/png') {
      req.resume()
      return send(res, 415, { ok: false, error: 'bad-request', detail: 'A frame picture is sent as image/webp or image/png.' })
    }
    if (!isPreviewRevision(revision)) {
      req.resume()
      return send(res, 400, { ok: false, error: 'bad-request', detail: `${PREVIEW_REVISION_HEADER} is a board revision (a SHA-256 hash).` })
    }
    let body: Buffer
    try {
      body = await readBody(req, limits.preview ?? PREVIEW_LIMIT)
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, 'This picture is too large.')
      throw e
    }
    if (pictureInfo(body)?.type !== type) return send(res, 415, { ok: false, error: 'bad-request', detail: `This is not an ${type} picture.` })
    sendPreviewAnswer(res, await vault.putPreview(name, id, frameId, body, revision))
  } else if (parts.length >= 3 && parts[0] === 'boards' && parts[parts.length - 1] === 'save') {
    // `/api/boards/<file>/save`; a raw slash in the name makes it more than one segment, and is refused as a name.
    if (!only('POST')) return
    const name = boardName(parts.slice(1, -1).join('/'), true)
    if (name === null) {
      req.resume()
      return
    }
    let body: SaveRequest
    try {
      body = JSON.parse((await readBody(req, limits.save)).toString('utf8')) as SaveRequest
      if (typeof body !== 'object' || body === null) throw new SyntaxError()
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, 'This save is too large.')
      return send(res, 400, { ok: false, error: 'bad-request', detail: 'A save is JSON.' })
    }
    sendAnswer(res, await vault.save(name, body))
  } else if (parts.length >= 3 && parts[0] === 'boards' && ACTIONS.has(parts[parts.length - 1]!)) {
    // `/api/boards/<file>/rename`, `/duplicate` and `/delete` (Slice 3 plan, "Fixed for the tests").
    if (!only('POST')) return
    const action = parts[parts.length - 1]!
    const name = boardName(parts.slice(1, -1).join('/'), false)
    if (name === null) {
      req.resume()
      return
    }
    // The body is an `ActionRequest`: the id the list's row had (a string, or null for a row without one), and a rename's title.
    let body: Partial<Record<keyof ActionRequest, unknown>> | null = null
    try {
      const parsed: unknown = JSON.parse((await readBody(req, limits.save)).toString('utf8'))
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) body = parsed
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, action === 'rename' ? 'This title is too large.' : 'This request is too large.')
    }
    const id = body !== null && 'id' in body ? body.id : undefined
    const title = body?.title
    if ((id !== null && typeof id !== 'string') || (action === 'rename' && typeof title !== 'string')) {
      return send(res, 400, { ok: false, error: 'bad-request', detail: ACTION_BODY[action] })
    }
    sendAnswer(res, await (action === 'rename' ? vault.rename(name, title as string, id) : action === 'duplicate' ? vault.duplicate(name, id) : vault.delete(name, id)))
  } else if (parts.length >= 3 && parts[0] === 'bin' && parts[parts.length - 1] === 'restore') {
    // `/api/bin/<bin>/restore`: the entry of this computer's bin by its whole name, which is a board file's name.
    if (!only('POST')) return
    req.resume()
    const name = boardName(parts.slice(1, -1).join('/'), false)
    if (name !== null) sendAnswer(res, await vault.restore(name))
  } else if (parts.length >= 2 && parts[0] === 'boards') {
    if (!only('GET')) return
    const name = boardName(parts.slice(1).join('/'), false)
    if (name !== null) send(res, 200, await vault.load(name))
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
      // The board the image is for, by file name, or `new` (Slice 3 plan, 'Settled while the tests of 3a were written').
      const board = url.searchParams.get('board')
      const boardRefused = board === null ? 'An image names the board it is for (?board=).' : board === NEW_BOARD ? null : boardNameRefusal(board)
      if (boardRefused !== null) {
        req.resume()
        return send(res, 400, { ok: false, error: 'bad-request', detail: boardRefused })
      }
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
      sendAnswer(res, await vault.putImage({ id: name, name: head.name, type: head.type, bytes: body.subarray(cut + 1) }, { base: head.base, mine, ids: head.ids, id: head.id }, board!))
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
  /** A frame picture (rule L7); `PREVIEW_LIMIT` when absent. */
  preview?: number
}

/** `live`: the live link of open tabs (Slice 6 plan, L8), whose two routes answer only when it is given. */
export function createVaultHandler(vault: Vault, limits: Limits = { save: SAVE_LIMIT, image: IMAGE_LIMIT }, live?: LiveHub): VaultHandler {
  const key = vaultKey(vault.folder, vault.token)
  return (req, res, next) => {
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      // A target that cannot be read as a path: refused like any other request first, otherwise a bad request.
      const refused = refusal(req, vault.token, key)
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
    const refused = refusal(req, vault.token, key)
    if (refused) {
      res.setHeader('Connection', 'close')
      req.resume()
      send(res, refused.status, { ok: false, error: 'refused', detail: refused.error })
      return
    }
    // Rule 28d: a tab that opened another folder is told so, and nothing here is read or written.
    const sentKey = req.headers[VAULT_KEY_HEADER]
    if (sentKey !== undefined && url.pathname !== '/api/vault' && sentKey !== key) {
      res.setHeader('Connection', 'close')
      req.resume()
      send(res, 409, { ok: false, error: 'other-vault', folder: vault.name, detail: `Yuriful is running on ${vault.name}, not on the folder this tab opened.` } satisfies OtherVaultAnswer)
      return
    }
    route(vault, key, req, res, url, limits, live).catch((e: unknown) => {
      if (res.headersSent) res.destroy()
      else send(res, 500, { ok: false, error: 'internal', detail: e instanceof Error ? e.message : String(e) })
    })
  }
}
