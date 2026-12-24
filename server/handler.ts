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
import { z } from 'zod'
import { parseDoc, referencedAssetIds } from '../src/model/doc.ts'
import { FONT_MAX_BYTES, isLibraryFontId, referencedFontIds } from '../src/model/fontLibrary.ts'
import { findImageFile, imageNameOfFile } from '../src/model/vaultNames.ts'
import { readDraft, type DraftImage, type DraftVideo, type Proposal } from '../src/model/proposals/index.ts'
import { resolveRows } from '../src/model/proposals/resolve.ts'
import { oneLineHeight } from '../src/model/sizes.ts'
import type { RenderDraftRequest } from '../src/render/protocol.ts'
import { imageInfo } from './imageInfo.ts'
import { pictureFromDisk } from './liveReading.ts'
import { NO_BROWSER, previewUnavailable, type PreviewRenderer } from './previewBrowser.ts'
import { newId } from '../src/model/id.ts'
import type { ActionAnswer, ActionRequest, FindAnswer, ImageUpload, LivePictureRequest, OtherVaultAnswer, PreviewAnswer, SaveAnswer, SaveRequest, VaultAnswer } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, FIND_PAGE_LIMIT, NEW_BOARD, PHONE_HEADER, PREVIEW_DRAWING_HEADER, PREVIEW_REVISION_HEADER, PREVIEW_UPDATED_HEADER, TOKEN_COOKIE, VAULT_HEADER, vaultTokenCookieName } from '../src/persistence/vaultApi.ts'
import { agentName } from './liveHub.ts'
import { errorCode, listNames } from './files.ts'
import type { LiveHub } from './liveHub.ts'
import { isPreviewDrawing, isPreviewRevision, pictureInfo, PREVIEW_LIMIT, previewIdRefusal } from './previews.ts'
import { requests, CardRefusal } from './requests.ts'
import { agentInbox } from './agentActivity.ts'
import { boardVersions, BoardVersionsError } from './boardVersions.ts'
import { decodedStills, MAX_PROPOSAL_VIDEOS, previewVideos, proposalVideoHash, stillAssets, videoData, type CachedVideoExtraction } from './previewVideos.ts'
import { proposalAssets } from './rejectedImages.ts'
import { VideoRefusal, videoHeaders } from './videoCapture.ts'
import { inboxAction, inboxImage, inboxVideoStat, saveVideo, StashCheckRefusal } from './inbox.ts'
import { imageAction } from './imageLibrary.ts'
import { boardDraftFingerprint, canonicalImageName, noBoardPass, noProposalPass, passArtifacts, proposalChangesFingerprint, proposalImageHash, reservationOf, sha256Hex, type PassArtifacts, type PreviewGate } from './previewGate.ts'
import { previewBoardFromOutline, readAgentBoard } from './agentBoards.ts'
import { linkDraft, renderLinks } from './draftLinks.ts'
import { confirmImages, confirmVideos, draftContextOf, PROPOSAL_ID, proposalRenderBase, readCollection, readDraftBody, readOutcomesBody, tiesRefusal } from './proposals.ts'
import { findInFolder } from './readingFolder.ts'
import { wikiIndex } from './wikiIndex.ts'
import { boardNameRefusal } from './vault.ts'
import type { ProposalArtifacts, Vault } from './vault.ts'
import { vaultFonts } from './vaultFonts.ts'
import { assetContentType, isVideoMime, parseRangeHeader, VIDEO_REMOTE_MAX_BYTES, VIDEO_VAULT_MAX_BYTES } from './videoMedia.ts'

/** A whole board, with long texts, stays far below this; an image may be large. */
const SAVE_LIMIT = 64 * 1024 * 1024
const IMAGE_LIMIT = 512 * 1024 * 1024
// 128 MiB of pictures take just over 170 MiB in base64, before fonts and the document.
const DRAFT_LIMIT = 192 * 1024 * 1024
/** A note's Markdown, sent to be created or saved (N13). A note over 256 KB already opens as one raw block. */
export const NOTE_LIMIT = 16 * 1024 * 1024

/** The answers of the note routes (N13) by their error. */
const NOTE_STATUS: Record<string, number> = {
  'bad-path': 400,
  'not-found': 404,
  exists: 409,
  conflict: 409,
  busy: 503,
  'cannot-write': 507,
}

/** The answers of the proposal routes (Slice 7, T22) by their error. */
const PROPOSAL_STATUS: Record<string, number> = {
  'bad-request': 400,
  'not-found': 404,
  newer: 409,
  unreadable: 409,
  'invalid-draft': 422,
  'no-pass': 409,
  superseded: 409,
  'waiting-changed': 409,
  'invalid-outcomes': 422,
  busy: 503,
  'cannot-write': 507,
}

/** The note actions, by the last segment of `/api/notes/<action>`; a note's own path always ends in `.md`. */
const NOTE_ACTIONS = new Set(['rename', 'delete', 'restore'])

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
  'being-edited': 409,
  decided: 409,
  superseded: 409,
}

/** The board actions of step 3b, by the last segment of `/api/boards/<file>/<action>`. */
const ACTIONS = new Set(['rename', 'duplicate', 'delete', 'direct-edits'])

/** What a board action's body must be (`ActionRequest`), said when it is not. */
const ACTION_BODY: Record<string, string> = {
  'direct-edits': 'Give the board’s id and set enabled to true or false.',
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

/** `limit`: the most the request may carry, told where a client can use it (an agent's image is checked against it, Slice 7 T23). */
function tooLarge(res: ServerResponse, detail: string, limit?: number): void {
  res.setHeader('Connection', 'close')
  send(res, 413, { ok: false, error: 'bad-request', detail, ...(limit !== undefined && { limit }) })
}

const sendAnswer = (res: ServerResponse, answer: SaveAnswer | ActionAnswer) => send(res, answer.ok ? 200 : STATUS[answer.error], answer)

/** Rule L7: a frame that is not on the board as stored (or has no picture yet) is not found. */
const sendPreviewAnswer = (res: ServerResponse, answer: PreviewAnswer) => send(res, answer.ok ? 200 : answer.error === 'no-frame' ? 404 : STATUS[answer.error], answer)

const draftBody = z.object({
  outline: z.string().optional(),
  style: z.unknown().optional(),
  doc: z.unknown(),
  assets: z.array(z.object({ id: z.string().min(1), mimeType: z.string(), dataBase64: z.string().min(1) })).max(1000),
  fonts: z.array(z.object({ id: z.string(), dataBase64: z.string().min(1) })).max(1001),
})

function readPreviewDraft(input: unknown, gated: boolean): { draft: RenderDraftRequest; fingerprint?: string } | null {
  const parsed = draftBody.safeParse(input)
  if (!parsed.success) return null
  const { assets, fonts, outline, style } = parsed.data
  const pictures = []
  const doc = parseDoc(parsed.data.doc)
  if (!doc) return null
  const needed = referencedAssetIds(doc.objects)
  let remaining = 128 * 1024 * 1024
  for (const { id, mimeType, dataBase64 } of assets) {
    if (!needed.delete(id) || dataBase64.length > 4 * Math.ceil(remaining / 3)) return null
    const bytes = Buffer.from(dataBase64, 'base64')
    remaining -= bytes.length
    const info = imageInfo(bytes)
    if (remaining < 0 || bytes.toString('base64') !== dataBase64 || !info || info.type !== mimeType) return null
    if (gated) pictures.push({ id, width: info.width, height: info.height, hash: sha256Hex(bytes) })
  }
  if (needed.size) return null
  const supplied = new Set<string>()
  for (const { id, dataBase64 } of fonts) {
    if (!isLibraryFontId(id) || supplied.has(id) || dataBase64.length > 4 * Math.ceil(FONT_MAX_BYTES / 3)) return null
    const bytes = Buffer.from(dataBase64, 'base64')
    if (bytes.length > FONT_MAX_BYTES || bytes.toString('base64') !== dataBase64 || id !== 'font-' + createHash('sha256').update(bytes).digest('hex')) return null
    supplied.add(id)
  }
  if (gated && outline === undefined) return null
  const preview = gated && outline !== undefined ? previewBoardFromOutline(outline, style, pictures) : { doc, fingerprint: undefined }
  for (const id of referencedFontIds(preview.doc.objects)) if (!supplied.has(id)) return null
  return { draft: { doc: preview.doc, assets, fonts }, fingerprint: preview.fingerprint }
}

async function route(vault: Vault, key: string, req: IncomingMessage, res: ServerResponse, url: URL, limits: Limits, live: LiveHub | undefined, staging: ReturnType<typeof previewVideos>, renderer?: PreviewRenderer, gate?: PreviewGate): Promise<void> {
  const parts = url.pathname.split('/').slice(2) // after "/api/"
  const stash = parts[0] === 'stash' || parts[0] === 'inbox'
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
  } else if (parts[0] === 'fonts' && parts.length <= 2) {
    const fonts = vaultFonts(vault.folder)
    if (parts.length === 1 && method === 'POST') {
      try {
        const bytes = await readBody(req, FONT_MAX_BYTES)
        const name = decodeURIComponent(String(req.headers['x-yuriful-name'] ?? ''))
        send(res, 200, await fonts.importFont(name, bytes))
      } catch (e) {
        if (e instanceof TooLarge) return tooLarge(res, 'This font is larger than 16 MB.', FONT_MAX_BYTES)
        if (errorCode(e)) return send(res, 500, { ok: false, detail: 'Could not save the font in this folder.' })
        send(res, 400, { ok: false, detail: e instanceof Error ? e.message : 'Could not import the font.' })
      }
      return
    }
    req.resume()
    if (!only('GET')) return
    if (parts.length === 1) return send(res, 200, await fonts.list())
    const id = parts[1]
    if (!isLibraryFontId(id)) return send(res, 400, { ok: false, detail: 'Invalid font id.' })
    try {
      const bytes = await fonts.read(id)
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream', 'Content-Length': bytes.byteLength, 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff',
      })
      res.end(bytes)
    } catch {
      send(res, 404, { ok: false, detail: 'A saved font is missing or unreadable.' })
    }
  } else if (parts.length === 1 && parts[0] === 'links') {
    if (only('GET')) send(res, 200, { ok: true, ...await wikiIndex(vault.folder) })
  } else if (parts.length === 1 && parts[0] === 'agent-inbox') {
    req.resume()
    if (only('GET')) send(res, 200, await agentInbox(vault))
  } else if (parts[0] === 'preview' && parts[1] === 'video' && parts.length === 2) {
    if (!only('POST')) return void req.resume()
    try {
      const staged = await staging.stage(req, limits.video)
      if (res.destroyed) return staging.discard(staged.id)
      res.once('close', () => { if (!res.writableFinished) staging.discard(staged.id) })
      send(res, 200, { ok: true, ...staged })
    } catch (e) {
      req.resume()
      if (res.destroyed) return
      if (e instanceof VideoRefusal) return send(res, e.status, { ok: false, detail: e.message })
      throw e
    }
  } else if (parts[0] === 'preview' && parts[1] === 'video' && parts.length === 3) {
    req.resume()
    if (method === 'DELETE') {
      staging.discard(parts[2]!)
      return send(res, 200, { ok: true })
    }
    if (method !== 'HEAD' && !only('GET')) return
    return serveAsset(staging.stat(parts[2]!), req, res, method === 'HEAD')
  } else if (parts[0] === 'proposals' && parts[1] === 'abort-uploads' && parts.length === 2) {
    if (!only('POST')) return void req.resume()
    let ids: string[]
    try {
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8')) as { ids?: unknown }
      if (!Array.isArray(body?.ids) || body.ids.length > 200 || !body.ids.every((id): id is string => typeof id === 'string' && id !== '')) {
        return send(res, 400, { ok: false, detail: 'Expected a list of upload ids.' })
      }
      ids = body.ids
    } catch {
      return send(res, 400, { ok: false, detail: 'Expected a list of upload ids.' })
    }
    await vault.settleDraftUploads(agentName(req.headers[AGENT_HEADER.toLowerCase()]), ids, 'rejected')
    send(res, 200, { ok: true })
  } else if (stash && parts[1] === 'video' && parts.length === 3) {
    req.resume()
    if (method !== 'HEAD' && !only('GET')) return
    return serveAsset(inboxVideoStat(vault, parts[2]!), req, res, method === 'HEAD')
  } else if (stash && parts[1] === 'video' && parts.length === 2) {
    if (!only('POST')) return void req.resume()
    const limit = Math.min(limits.inboxVideo ?? VIDEO_REMOTE_MAX_BYTES, VIDEO_REMOTE_MAX_BYTES)
    try {
      const { name, type } = videoHeaders(req, limit)
      const source = req.headers.authorization ? agentName(req.headers[AGENT_HEADER.toLowerCase()]) : 'Yuriful'
      const item = await saveVideo(vault, req.iterator({ destroyOnReturn: false }), name, type, limit, source)
      live?.broadcastInbox?.()
      send(res, 200, { ok: true, item })
    } catch (e) {
      req.resume()
      if (req.readableAborted) return void res.destroy()
      if (e instanceof VideoRefusal) {
        if (e.status === 413) return tooLarge(res, e.message, limit)
        return send(res, e.status, { ok: false, detail: e.message })
      }
      const refused = vault.assetWriteRefusal(e)
      if (refused) return sendAnswer(res, refused)
      throw e
    }
  } else if (stash && (parts.length === 1 || (parts.length === 3 && parts[1] === 'image'))) {
    if (parts.length === 3) {
      if (!only('GET')) return void req.resume()
      try {
        const image = inboxImage(vault, parts[2]!)
        res.writeHead(200, {
          'Content-Type': image.type, 'Content-Length': image.bytes.length,
          'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff',
        })
        res.end(image.bytes)
      } catch {
        send(res, 404, { ok: false, detail: 'This stash picture is missing or unreadable.' })
      }
      return
    }
    if (method !== 'GET' && !only('POST')) return void req.resume()
    try {
      const input = method === 'GET' ? { action: 'list' } : JSON.parse((await readBody(req, 44 * 1024 * 1024)).toString('utf8'))
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Choose a stash action.')
      const agent = req.headers.authorization ? agentName(req.headers[AGENT_HEADER.toLowerCase()]) : null
      const localBoard = method === 'GET' ? url.searchParams.get('board') ?? undefined : undefined
      const answer = await inboxAction(vault, input, agent, file => proposalsChanged(live, file), localBoard, renderer, () => live?.broadcastInbox?.())
      send(res, 200, { ok: true, ...answer })
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, 'Choose a picture up to 32 MB.')
      if (e instanceof StashCheckRefusal) {
        return send(res, 422, {
          ok: false, error: 'check-failed', detail: e.message, refusals: e.refusals, warnings: e.warnings,
          overview: e.overview, ...(e.close && { close: e.close }),
        })
      }
      send(res, 400, { ok: false, detail: e instanceof Error ? e.message : 'Could not open the stash.' })
    }
  } else if (parts.length === 2 && parts[0] === 'images') {
    const action = parts[1]!
    const reading = method === 'GET' && action === 'details'
    if (!reading && !only('POST')) return void req.resume()
    try {
      const input = reading ? {asset:url.searchParams.get('asset'), look:url.searchParams.get('look') === '1'} : JSON.parse((await readBody(req, 32 * 1024)).toString('utf8'))
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Choose a picture.')
      if (action === 'details' && !reading) {
        input.asset = url.searchParams.get('asset')
        if (!('owner' in input)) throw Error('Give the words to save.')
      }
      const agent = req.headers.authorization ? agentName(req.headers[AGENT_HEADER.toLowerCase()]) : null
      const answer = await imageAction(vault, action, input, agent, () => res.destroyed)
      if (!res.destroyed) send(res, 200, {ok:true, ...answer})
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res,'This description is too long.')
      if (!res.destroyed) send(res, 400, {ok:false, detail:e instanceof Error ? e.message : 'Could not open this picture.'})
    }
  } else if (parts.length === 1 && parts[0] === 'agent-boards') {
    if (!only('POST')) return void req.resume()
    const agent = agentName(req.headers[AGENT_HEADER.toLowerCase()])
    let body: unknown
    let input
    try {
      body = JSON.parse((await readBody(req, limits.save)).toString('utf8'))
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('Check the board outline.')
      input = readAgentBoard(vault.folder, body as Record<string, unknown>)
      for (const id of referencedFontIds(input.doc.objects)) await vaultFonts(vault.folder).read(id)
    } catch (e) {
      if (gate) await vault.settleDraftUploads(agent, draftUploads(body), 'rejected')
      if (e instanceof TooLarge) return tooLarge(res, 'The outline is too large.')
      return send(res, 400, { ok: false, error: 'bad-request', detail: e instanceof Error ? e.message : 'Check the board outline.' })
    }
    const consume = gate && (() => {
      const hashes = uploadedHashes(vault.folder, input.images, false)
      return hashes !== null && gate.consumeBoardPass(agent, boardDraftFingerprint(input.outline, input.style, hashes))
    })
    const answer = await vault.createAgentBoard(input.doc, agent, input.request, input.run, consume)
    if (gate) await vault.settleDraftUploads(agent, draftUploads(body), answer.ok ? 'accepted' : 'rejected')
    if (!answer.ok) return send(res, answer.error === 'no-pass' ? 409 : 422, answer)
    live?.broadcastAgentInbox?.()
    send(res, 201, answer)
  } else if (parts.length === 1 && parts[0] === 'boards') {
    if (only('GET')) send(res, 200, await vault.list())
  } else if (parts.length === 1 && parts[0] === 'find') {
    // Slice 4 step 4e, point 1: the folder as saved, read by the code of the command's `find`; nothing is written.
    if (!only('GET')) return
    const found = await findInFolder(vault.folder, url.searchParams.get('q') ?? '', FIND_PAGE_LIMIT)
    send(res, 200, { ok: true, ...found } satisfies FindAnswer)
  } else if (url.pathname === '/api/preview/check') {
    if (!only('POST')) return void req.resume()
    if (!gate) return send(res, 200, { ok: true })
    const agent = agentName(req.headers[AGENT_HEADER.toLowerCase()])
    let check
    try {
      check = z.object({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/), board: z.string().optional(), passId: z.string().regex(PROPOSAL_ID).optional() }).parse(JSON.parse((await readBody(req, 4096)).toString('utf8')))
    } catch {
      return send(res, 400, { ok: false, detail: 'Check the preview request.' })
    }
    if (check.board === undefined) {
      if (!gate.hasBoardPass(agent, check.fingerprint)) return send(res, 409, noBoardPass)
    } else {
      const file = boardName(encodeURIComponent(check.board), false)
      if (!file) return
      const board = await vault.proposalBoard(file)
      if ('ok' in board) return send(res, PROPOSAL_STATUS[board.error] ?? 400, board)
      if (!gate.hasProposalPass(agent, board.id, board.rev, check.fingerprint, check.passId)) return send(res, 409, noProposalPass)
    }
    send(res, 200, { ok: true })
  } else if (url.pathname === '/api/preview/board') {
    if (!only('POST')) return void req.resume()
    let preview
    try {
      preview = readPreviewDraft(JSON.parse((await readBody(req, limits.draft ?? DRAFT_LIMIT)).toString('utf8')), !!gate)
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, 'This draft is too large to preview.')
    }
    if (!preview) return send(res, 400, { ok: false, detail: 'Check the draft board, pictures and fonts.' })
    if (!renderer) return send(res, 503, { ok: false, detail: NO_BROWSER })
    const { draft, fingerprint } = preview
    const result = await renderer.renderDraft(draft)
    if (result.ok) {
      const agent = agentName(req.headers[AGENT_HEADER.toLowerCase()])
      const { checks, ...picture } = result
      if (checks?.refusals.length) {
        if (fingerprint) gate?.consumeBoardPass(agent, fingerprint)
        const { dataBase64, mimeType, width, height } = picture
        return send(res, 422, { ok: false, error: 'check-failed', ...checks, dataBase64, mimeType, width, height })
      }
      if (fingerprint) gate?.grantBoardPass(agent, fingerprint)
      return send(res, 200, { ...picture, warnings: checks?.warnings ?? [] })
    }
    send(res, previewUnavailable(result.error) ? 503 : 422, { ok: false, detail: result.error })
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
    const answer = await live.picture(ask, agent)
    send(res, 200, !answer.ok && answer.reason === 'no-tab' ? await pictureFromDisk(vault.folder, ask, renderer) : answer)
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
    const drawing = Number(req.headers[PREVIEW_DRAWING_HEADER.toLowerCase()])
    let body: Buffer
    try {
      body = await readBody(req, limits.preview ?? PREVIEW_LIMIT)
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, 'This picture is too large.')
      throw e
    }
    if (pictureInfo(body)?.type !== type) return send(res, 415, { ok: false, error: 'bad-request', detail: `This is not an ${type} picture.` })
    sendPreviewAnswer(res, await vault.putPreview(name, id, frameId, body, revision, isPreviewDrawing(drawing) ? drawing : undefined))
  } else if (parts.length === 3 && parts[0] === 'boards' && parts[2] === 'versions') {
    if (!only('GET')) return
    const file = boardName(parts[1]!, false)
    if (!file) return
    const id = url.searchParams.get('id')
    if (!id) return send(res, 400, { ok: false, detail: 'Open the board again to see its history.' })
    try {
      const versions = await boardVersions(vault, file, id)
      send(res, 200, { ok: true, ...versions })
    } catch (e) {
      if (e instanceof BoardVersionsError) return send(res, e.reason === 'gone' ? 404 : 409, { ok: false, detail: e.message })
      send(res, 500, { ok: false, detail: 'Could not read the saved changes.' })
    }
  } else if (parts.length === 3 && parts[0] === 'boards' && parts[2] === 'requests') {
    const file = boardName(parts[1]!, false)
    if (!file) return void req.resume()
    if (method !== 'GET' && !only('POST')) return void req.resume()
    try {
      const action = method === 'POST' ? JSON.parse((await readBody(req, 128 * 1024)).toString('utf8')) : undefined
      const board = await vault.proposalBoard(file)
      if ('ok' in board) return send(res, 409, board)
      if (url.searchParams.get('id') !== board.id) return send(res, 409, { ok: false, detail: 'Open this board again.' })
      const agent = req.headers.authorization ? agentName(req.headers[AGENT_HEADER.toLowerCase()]) : null
      const result = requests(vault.folder, board, agent, action)
      if (method === 'POST') {
        live?.broadcastRequests?.(file)
        live?.broadcastAgentInbox?.()
      }
      send(res, 200, { ok: true, ...result })
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, 'This request is too large.')
      const detail = e instanceof CardRefusal ? e.message : 'Yuriful could not read or save the request. Check the folder.'
      send(res, 400, { ok: false, detail })
    }
  } else if (parts.length === 3 && parts[0] === 'boards' && parts[2] === 'preview-proposal') {
    if (!only('POST')) return void req.resume()
    const file = boardName(parts[1]!, false)
    if (!file) return void req.resume()
    await previewProposalRoute(vault, req, res, file, limits, staging, renderer, gate)
  } else if (parts.length === 6 && parts[0] === 'boards' && parts[2] === 'proposals' && parts[4] === 'preview') {
    req.resume()
    if (!only('GET')) return
    const file = boardName(parts[1]!, false)
    if (!file) return
    let id = ''
    let view = ''
    try {
      id = decodeURIComponent(parts[3]!)
      view = decodeURIComponent(parts[5]!)
    } catch { /* invalid path below */ }
    if (!PROPOSAL_ID.test(id) || (view !== 'overview' && view !== 'close')) {
      return send(res, 400, { ok: false, error: 'bad-request', detail: 'Use a proposal id and choose overview or close.' })
    }
    const bytes = await vault.proposalPreview(file, id, view, url.searchParams.get('id') ?? undefined)
    if (!bytes) return send(res, 404, { ok: false, error: 'not-found', detail: 'This preview is missing.' })
    res.writeHead(200, {
      'Content-Type': 'image/png', 'Content-Length': bytes.length,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    })
    res.end(bytes)
  } else if ((parts.length === 3 || parts.length === 5) && parts[0] === 'boards' && parts[2] === 'proposals' && (parts.length === 3 || parts[4] === 'outcomes')) {
    await proposalRoute(vault, req, res, url, parts, limits, live, method, boardName, gate)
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
    const phone = req.headers[PHONE_HEADER.toLowerCase()] !== undefined
    // A phone saves a board for one reason. The vault checks that what it names still waits.
    if (phone && (typeof body.accept !== 'object' || body.accept === null)) {
      return send(res, 400, { ok: false, error: 'bad-request', detail: 'A phone saves only the changes of a proposal it accepts.' })
    }
    const answer = await vault.save(name, body, event => live?.broadcastNote(event), phone ? () => live?.isBeingEdited(name, body.id ?? '') ?? false : undefined)
    if (answer.ok && typeof body.id === 'string') {
      const change = { type: 'board-changed' as const, boardId: body.id, boardFile: answer.file, ...(body.base !== null && { base: body.base }), rev: answer.rev }
      // A tab takes a phone's save as it takes an agent's. Of a tab's own saves only phones hear.
      if (phone) live?.broadcastBoard(change)
      else live?.tellListeners(change)
      if (body.accept) proposalsChanged(live, answer.file)
    }
    if (answer.ok && name !== NEW_BOARD && answer.file !== name) live?.broadcastAgentInbox?.()
    sendAnswer(res, answer)
  } else if (parts.length >= 3 && parts[0] === 'boards' && ACTIONS.has(parts[parts.length - 1]!)) {
    // Board actions require the id from the row the caller saw.
    if (!only('POST')) return
    const action = parts[parts.length - 1]!
    const name = boardName(parts.slice(1, -1).join('/'), false)
    if (name === null) {
      req.resume()
      return
    }
    let body: Partial<Record<keyof ActionRequest | 'enabled', unknown>> | null = null
    try {
      const parsed: unknown = JSON.parse((await readBody(req, limits.save)).toString('utf8'))
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) body = parsed
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge(res, action === 'rename' ? 'This title is too large.' : 'This request is too large.')
    }
    const id = body !== null && 'id' in body ? body.id : undefined
    const title = body?.title
    if (id !== null && typeof id !== 'string') {
      return send(res, 400, { ok: false, error: 'bad-request', detail: ACTION_BODY[action] })
    }
    if (action === 'direct-edits') {
      if (typeof body?.enabled !== 'boolean') return send(res, 400, { ok: false, error: 'bad-request', detail: ACTION_BODY[action] })
      const answer = await vault.setDirectEdits(name, id, body.enabled)
      if (!answer.ok) return sendAnswer(res, answer)
      const { boardId, boardFile, directEdits } = answer
      live?.broadcastBoard({ type: 'board-changed', boardId, boardFile, directEdits })
      return send(res, 200, { ok: true, directEdits })
    }
    if (action === 'rename') {
      if (typeof title !== 'string') return send(res, 400, { ok: false, error: 'bad-request', detail: ACTION_BODY[action] })
      const header = req.headers[AGENT_HEADER.toLowerCase()]
      const agent = header === undefined ? undefined : agentName(header)
      const answer = await vault.rename(name, title, id, agent ? {
        author: { kind: 'agent', name: agent, run: typeof body?.run === 'string' && /^[\w-]{1,128}$/.test(body.run) ? body.run : newId() },
        isBusy: () => live?.hasBusyBoard(name, id ?? '') ?? false,
      } : undefined)
      if (!answer.ok) return sendAnswer(res, answer)
      if (answer.changed) {
        const change = { type: 'board-changed' as const, boardId: answer.boardId, boardFile: answer.file, base: answer.base, rev: answer.rev, title: answer.title }
        if (agent) live?.broadcastBoard({ ...change, agent })
        else live?.tellListeners(change)
      }
      live?.broadcastAgentInbox?.()
      return sendAnswer(res, { ok: true, file: answer.file })
    }
    const answer = await (action === 'duplicate' ? vault.duplicate(name, id) : vault.delete(name, id))
    if (answer.ok && action !== 'duplicate') live?.broadcastAgentInbox?.()
    sendAnswer(res, answer)
  } else if (parts.length >= 3 && parts[0] === 'bin' && parts[parts.length - 1] === 'restore') {
    // `/api/bin/<bin>/restore`: the entry of this computer's bin by its whole name, which is a board file's name.
    if (!only('POST')) return
    req.resume()
    const name = boardName(parts.slice(1, -1).join('/'), false)
    if (name !== null) {
      const answer = await vault.restore(name)
      if (answer.ok) live?.broadcastAgentInbox?.()
      sendAnswer(res, answer)
    }
  } else if (parts.length >= 2 && parts[0] === 'boards') {
    if (!only('GET')) return
    const name = boardName(parts.slice(1).join('/'), false)
    if (name !== null) send(res, 200, await vault.load(name))
  } else if (parts[0] === 'notes' || parts[0] === 'notes-assets') {
    await noteRoute(vault, req, res, url, parts, limits, live, method)
  } else if (parts.length === 2 && parts[0] === 'assets') {
    let name: string
    try {
      name = decodeURIComponent(parts[1]!)
    } catch {
      req.resume()
      return send(res, 404, { ok: false, error: 'bad-request', detail: 'No such image.' })
    }
    if (method === 'GET' || method === 'HEAD') {
      req.resume()
      return serveAsset(vault.statAsset(name), req, res, method === 'HEAD')
    }
    if (method !== 'PUT') {
      req.resume()
      res.setHeader('Allow', 'GET, HEAD, PUT')
      return send(res, 405, { ok: false, error: 'bad-request', detail: 'Use GET, HEAD or PUT.' })
    }
    // The board the image is for, by file name, or `new` (Slice 3 plan, 'Settled while the tests of 3a were written').
    const board = url.searchParams.get('board')
    const boardRefused = board === null ? 'An image names the board it is for (?board=).' : board === NEW_BOARD ? null : boardNameRefusal(board)
    if (boardRefused !== null) {
      req.resume()
      return send(res, 400, { ok: false, error: 'bad-request', detail: boardRefused })
    }
    await putAsset(vault, name, board!, req, res, url, limits, !!gate)
  } else {
    send(res, 404, { ok: false, error: 'bad-request', detail: 'No such route.' })
  }
}

/** The most an upload's line of JSON may be before its bytes; it lists the ids of every image of the board. */
const HEAD_LINE_LIMIT = 8 * 1024 * 1024

const NO_HEAD = 'An image comes after a line of JSON that says what it is.'

type Chunks = AsyncIterator<Buffer>

/** Reads what is left of a request and drops it, so the tab hears the answer rather than a cut connection. Never throws. */
async function drain(chunks: Chunks): Promise<void> {
  try {
    while (!(await chunks.next()).done) {
      /* dropped */
    }
  } catch {
    /* the tab went away */
  }
}

/** The line of JSON an upload starts with and the bytes after it in the same chunk; `none`: the request ended first; `long`: over `max` with no line end. */
async function headLine(chunks: Chunks, max: number): Promise<{ line: Buffer; rest: Buffer } | 'none' | 'long'> {
  const taken: Buffer[] = []
  let size = 0
  for (;;) {
    const next = await chunks.next()
    if (next.done) return 'none'
    const chunk = next.value
    const cut = chunk.indexOf(0x0a)
    if (cut >= 0) {
      if (size + cut > max) return 'long'
      taken.push(chunk.subarray(0, cut))
      return { line: Buffer.concat(taken), rest: chunk.subarray(cut + 1) }
    }
    size += chunk.length
    if (size > max) return 'long'
    taken.push(chunk)
  }
}

/** The rest of a request after `first`, all in memory; null once it passes `limit` (the request is still read to its end). */
async function restOf(chunks: Chunks, first: Buffer, limit: number): Promise<Buffer | null> {
  const taken = [first]
  let size = first.length
  for (;;) {
    if (size > limit) {
      void drain(chunks)
      return null
    }
    const next = await chunks.next()
    if (next.done) return Buffer.concat(taken)
    taken.push(next.value)
    size += next.value.length
  }
}

/**
 * The rest of a request after `first`, written to `handle` as it arrives, one chunk at a time, and flushed
 * at the end. `too-large` once it passes `limit` (the request is still read to its end); a failure of the
 * request or of the disk is thrown. The caller closes the file.
 */
async function streamTo(chunks: Chunks, first: Buffer, handle: fs.promises.FileHandle, limit: number, digest?: ReturnType<typeof createHash>): Promise<number | 'too-large'> {
  let size = 0
  let chunk: Buffer = first
  for (;;) {
    size += chunk.length
    if (size > limit) {
      void drain(chunks)
      return 'too-large'
    }
    digest?.update(chunk)
    for (let at = 0; at < chunk.length; ) at += (await handle.write(chunk, at, chunk.length - at)).bytesWritten
    const next = await chunks.next()
    if (next.done) break
    chunk = next.value
  }
  await handle.sync()
  return size
}

/**
 * `PUT /api/assets/<id>?board=<file>`: a line of JSON that says what the file is, then its bytes. A picture is
 * read into memory as before; a video (Video V1-B) is streamed into a temporary file in `assets/`, flushed,
 * and placed there, so 250 MB never sits in memory. The temporary file never stays behind.
 */
async function putAsset(vault: Vault, id: string, board: string, req: IncomingMessage, res: ServerResponse, url: URL, limits: Limits, gated: boolean): Promise<void> {
  const chunks = (req as AsyncIterable<Buffer>)[Symbol.asyncIterator]()
  const found = await headLine(chunks, Math.min(HEAD_LINE_LIMIT, limits.image))
  if (found === 'long' && limits.image <= HEAD_LINE_LIMIT) {
    void drain(chunks)
    return tooLarge(res, 'This image is too large.', limits.image)
  }
  let head: ImageUpload
  try {
    if (typeof found === 'string') throw new SyntaxError()
    head = JSON.parse(found.line.toString('utf8')) as ImageUpload
    if (typeof head.name !== 'string' || typeof head.type !== 'string' || !Array.isArray(head.ids) || (head.base !== null && typeof head.base !== 'string')) throw new SyntaxError()
  } catch {
    void drain(chunks)
    return send(res, 400, { ok: false, error: 'bad-request', detail: NO_HEAD })
  }
  const { line, rest } = found as { line: Buffer; rest: Buffer }
  // The whole request, its line included, stays within `limits.image`, as it did when it was read at once.
  const room = limits.image - line.length - 1
  const mine = Array.isArray(head.mine) ? head.mine.filter((m) => typeof m === 'string') : []
  const upload = { base: head.base, mine, ids: head.ids, id: head.id }
  const draftUpload = board === NEW_BOARD && (url.searchParams.get('proposal') === '1' || (gated && url.searchParams.get('agentBoard') === '1')) &&
    sameToken(/^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '')?.[1] ?? '', vault.token)
  const asset = {
    id,
    name: head.name,
    type: head.type,
    source: typeof head.source === 'string' ? head.source : undefined,
    proposalUpload: draftUpload,
    draftAgent: gated && draftUpload ? agentName(req.headers[AGENT_HEADER.toLowerCase()]) : undefined,
    agentDescription: req.headers.authorization && typeof head.agentDescription === 'string' ? head.agentDescription : undefined,
  }
  if (!isVideoMime(head.type)) {
    const bytes = await restOf(chunks, rest, room)
    if (bytes === null) return tooLarge(res, 'This image is too large.', limits.image)
    return sendAnswer(res, await vault.putImage({ ...asset, bytes }, upload, board))
  }
  const videoLimit = Math.min(limits.video ?? VIDEO_VAULT_MAX_BYTES, limits.image)
  const begun = await vault.beginAssetStream()
  if ('ok' in begun) {
    void drain(chunks)
    return sendAnswer(res, begun)
  }
  let handleClosed = false
  let handedOff = false
  try {
    const digest = draftUpload ? createHash('sha256') : undefined
    const size = await streamTo(chunks, rest, begun.handle, Math.min(videoLimit, room), digest)
    handleClosed = true
    await begun.handle.close()
    if (size === 'too-large') {
      await fs.promises.rm(begun.temp, { force: true }).catch(() => undefined)
      return tooLarge(res, 'This video is too large.', videoLimit)
    }
    handedOff = true
    return sendAnswer(res, await vault.putImageFromTemp({ ...asset, tempFile: begun.temp, size, uploadDigest: digest?.digest() }, upload, board))
  } catch (e) {
    if (!handleClosed) await begun.handle.close().catch(() => undefined)
    await fs.promises.rm(begun.temp, { force: true }).catch(() => undefined)
    if (req.readableAborted || (!req.complete && req.destroyed)) return void res.destroy() // the tab went away part way
    void drain(chunks)
    const refused = vault.assetWriteRefusal(e)
    if (refused) return sendAnswer(res, refused)
    throw e
  } finally {
    if (!handedOff) await fs.promises.rm(begun.temp, { force: true }).catch(() => undefined)
  }
}

/**
 * `GET` and `HEAD /api/assets/<file>`: a file of `assets/`, read from the disk as it is sent. A video is
 * asked for in byte ranges (`Range: bytes=…`) as it plays: one range is answered 206 with those bytes,
 * one outside the file 416, and anything else with the whole file.
 */
async function serveAsset(stat: ReturnType<Vault['statAsset']>, req: IncomingMessage, res: ServerResponse, headOnly: boolean): Promise<void> {
  if (!stat) return send(res, 404, { ok: false, error: 'bad-request', detail: 'No such image.' })
  const headers = {
    'Content-Type': stat.type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened at this address must not run as a page of this origin.
    'Content-Security-Policy': "sandbox; default-src 'none'",
  }
  if (headOnly) {
    res.writeHead(200, { ...headers, 'Content-Length': stat.size })
    return void res.end()
  }
  let closed = false
  const onEarlyClose = () => {
    closed = true
  }
  res.once('close', onEarlyClose)
  let handle: fs.promises.FileHandle
  try {
    handle = await fs.promises.open(stat.path, 'r')
  } catch (e) {
    res.off('close', onEarlyClose)
    if (closed || res.destroyed || res.writableEnded) return
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return send(res, 404, { ok: false, error: 'bad-request', detail: 'No such image.' })
    throw e
  }
  if (closed || res.destroyed || res.writableEnded) {
    res.off('close', onEarlyClose)
    await handle.close().catch(() => undefined)
    return
  }
  let size: number
  try {
    size = (await handle.stat()).size // the size of the file as opened, should it have changed since
  } catch (e) {
    res.off('close', onEarlyClose)
    await handle.close().catch(() => undefined)
    throw e
  }
  res.off('close', onEarlyClose)
  if (closed || res.destroyed || res.writableEnded) {
    await handle.close().catch(() => undefined)
    return
  }
  const range = typeof req.headers.range === 'string' ? parseRangeHeader(req.headers.range, size) : ({ kind: 'ignore' } as const)
  if (range.kind === 'unsatisfiable') {
    await handle.close().catch(() => undefined)
    res.writeHead(416, {
      'Content-Range': `bytes */${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': 0,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    return void res.end()
  }
  if (range.kind === 'ok') {
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${size}`, 'Content-Length': range.end - range.start + 1 })
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': size })
    if (size === 0) {
      await handle.close().catch(() => undefined)
      return void res.end()
    }
  }
  const stream = handle.createReadStream(range.kind === 'ok' ? { start: range.start, end: range.end } : {})
  stream.on('error', () => {
    stream.destroy()
    res.destroy()
  })
  res.once('close', () => stream.destroy())
  if (res.destroyed || res.writableEnded) {
    stream.destroy()
    return
  }
  stream.pipe(res)
}

/** Only the agent's own fresh receipts authorize cleanup, including on a malformed draft. */
function draftUploads(body: unknown) {
  const ids = new Set<string>()
  if (body && typeof body === 'object') {
    for (const field of ['images', 'videos'] as const) {
      const files = (body as Record<string, unknown>)[field]
      if (!files || typeof files !== 'object' || Array.isArray(files)) continue
      for (const item of Object.values(files)) {
        if (typeof item?.asset === 'string') ids.add(item.asset)
      }
    }
  }
  return ids
}

/** Hash stored bytes under the write lock, independently of the caller's upload check. */
function uploadedHashes(folder: string, images: ReadonlyMap<string, DraftImage>, includeName: boolean) {
  const hashes = new Map<string, string>()
  if (!images.size) return hashes
  const dir = path.join(folder, 'assets')
  const names = listNames(dir)
  let remaining = 128 * 1024 * 1024
  for (const [file, image] of images) {
    const stored = 'asset' in image && typeof image.asset === 'string' && findImageFile(image.asset, names)
    if (!stored) return null
    try {
      const full = path.join(dir, stored)
      const stat = fs.lstatSync(full)
      remaining -= stat.size
      if (!stat.isFile() || remaining < 0) return null
      const bytes = fs.readFileSync(full)
      hashes.set(file, includeName ? proposalImageHash(bytes, imageNameOfFile(stored)) : sha256Hex(bytes))
    } catch {
      return null
    }
  }
  return hashes
}

const proposalPreviewBody = z.object({
  supersedes: z.array(z.string()).optional(),
  request: z.string().optional(),
  passId: z.string().regex(PROPOSAL_ID).optional(),
  videos: z.array(z.object({ file: z.string().min(1), name: z.string().min(1).optional(), previewVideoId: z.string().min(1) })).max(MAX_PROPOSAL_VIDEOS).default([]),
  changes: z.array(z.unknown()).default([]),
  assets: z.array(z.object({ file: z.string().min(1), name: z.string().min(1).optional(), mimeType: z.string(), dataBase64: z.string().min(1) })).max(100).default([]),
})

async function previewProposalRoute(vault: Vault, req: IncomingMessage, res: ServerResponse, file: string, limits: Limits, staging: ReturnType<typeof previewVideos>, renderer?: PreviewRenderer, gate?: PreviewGate) {
  let input
  let body: unknown
  try {
    body = JSON.parse((await readBody(req, limits.draft ?? DRAFT_LIMIT)).toString('utf8'))
    input = proposalPreviewBody.parse(body)
  } catch (e) {
    if (body && typeof body === 'object' && 'videos' in body && Array.isArray(body.videos)) {
      for (const video of body.videos) {
        if (typeof video?.previewVideoId === 'string' && staging.claim(video.previewVideoId)) staging.discard(video.previewVideoId)
      }
    }
    if (e instanceof TooLarge) return tooLarge(res, 'This draft is too large to preview.')
    return send(res, 400, { ok: false, detail: 'Check the list of changes, pictures and videos.' })
  }
  const claimed = new Set<string>()
  const release = () => { for (const id of claimed) staging.discard(id) }
  res.once('close', release)
  try {
    for (const { previewVideoId } of input.videos) {
      if (staging.claim(previewVideoId)) claimed.add(previewVideoId)
    }
    if (claimed.size !== input.videos.length) {
      return send(res, 422, { ok: false, error: 'invalid-draft', refusals: ['A video preview is missing or expired. Attach the videos again.'] })
    }
    await renderProposalPreview(vault, req, res, file, input, staging, renderer, gate)
  } finally {
    res.off('close', release)
    release()
  }
}

async function renderProposalPreview(vault: Vault, req: IncomingMessage, res: ServerResponse, file: string,
  input: z.infer<typeof proposalPreviewBody>, staging: ReturnType<typeof previewVideos>, renderer?: PreviewRenderer, gate?: PreviewGate) {
  const agent = agentName(req.headers[AGENT_HEADER.toLowerCase()])
  const board = await vault.proposalBoard(file)
  if ('ok' in board) return send(res, PROPOSAL_STATUS[board.error] ?? 400, board)
  const { changes } = input
  if (changes.length && gate && !gate.hasLooked(agent, board.id, board.rev)) {
    return send(res, 409, { ok: false, error: 'look-first', detail: 'Look at this board first with preview_proposal (without changes) before previewing changes.' })
  }
  // Checked before anything is drawn, and all of it again under the locks when the changes are sent.
  const ties = tiesRefusal(input)
  if (ties !== null) return send(res, 400, { ok: false, error: 'bad-request', detail: ties })
  const links = linkDraft(vault.folder, board.id, input, readCollection(vault.folder, board.id))
  if (!links.ok) return send(res, PROPOSAL_STATUS[links.refused.error] ?? 400, links.refused)
  const { linked } = links
  if (!renderer) return send(res, 503, { ok: false, detail: NO_BROWSER })

  const boardVer = gate?.boardVersion(board.id)
  const extractedVideos = new Map<string, CachedVideoExtraction>()
  const request = proposalRenderBase(vault.folder, board.doc)
  const { doc, assets } = request
  const hashes = new Map<string, string>()
  const fontIds = new Set(request.fontIds)
  let proposal: Proposal | undefined
  let noteWords: Record<string, string> | undefined
  if (changes.length) {
    const invalid = (refusals: string[]) => send(res, 422, { ok: false, error: 'invalid-draft', refusals })
    const images = new Map<string, DraftImage>()
    let remaining = 128 * 1024 * 1024
    for (const { file, name, mimeType, dataBase64 } of input.assets) {
      const bytes = Buffer.from(dataBase64, 'base64')
      remaining -= bytes.length
      const info = imageInfo(bytes)
      if (remaining < 0 || !info || info.type !== mimeType || bytes.toString('base64') !== dataBase64 || images.has(file)) {
        return invalid(['Check the draft pictures. Preview up to 128 MB at a time.'])
      }
      const id = newId()
      assets.push({ id, mimeType, dataBase64 })
      hashes.set(file, proposalImageHash(bytes, canonicalImageName(name ?? path.basename(file), mimeType)))
      images.set(file, { asset: id, width: info.width, height: info.height })
    }
    const videos = new Map<string, DraftVideo>()
    const files = new Set(changes.flatMap(change => change && typeof change === 'object' && 'kind' in change &&
      change.kind === 'add-video' && 'file' in change ? [change.file] : []))
    for (const { file, name: givenName, previewVideoId } of input.videos) {
      const staged = staging.stat(previewVideoId)
      if (!staged || !files.has(file) || hashes.has(file)) return invalid(['Check the video attachments. Each file needs a separate name.'])
      const { hash, type } = staged
      const name = givenName ?? staged.name
      try {
        let stills = extractedVideos.get(hash)
        if (!stills) {
          const result = await renderer.extractVideo({ url: '/api/preview/video/' + encodeURIComponent(previewVideoId), name })
          if (!result.ok) return invalid([name + ': ' + result.error])
          stills = { hash, name, type, ...decodedStills(result) }
          extractedVideos.set(hash, stills)
        }
        const video = videoData(newId(), stills)
        assets.push({ id: video.posterAsset, mimeType: stills.poster.mimeType, dataBase64: stills.poster.bytes.toString('base64') })
        hashes.set(file, hash)
        videos.set(file, video)
      } catch (e) {
        return invalid([name + ': ' + (e instanceof Error ? e.message : 'Could not decode this video.')])
      } finally { staging.discard(previewVideoId) }
    }
    // A picture of the vault stands under the name `expandReuse` gave it, whatever the draft calls its own files.
    for (const [file, image] of confirmImages(vault.folder, linked.images)) images.set(file, image)
    for (const [file, video] of confirmVideos(vault.folder, linked.videos)) videos.set(file, video)
    const context = { ...draftContextOf(vault.folder, board.doc, images, videos), literalRows: linked.literalRows }
    const read = readDraft(linked.changes, context)
    if (!read.ok) return invalid(read.refusals)
    proposal = {
      v: 1, board: board.id, base: board.rev, author: { kind: 'agent', name: agent },
      id: newId(), run: newId(), reason: 'Preview', at: Date.now(), items: read.items,
      ...(linked.request !== undefined && { request: linked.request }), ...(linked.captures.length && { captures: linked.captures }),
    }
    // Check targets before launching Chromium; Chromium re-resolves after measuring real card heights.
    const check = resolveRows(read.items, proposal, doc, { textHeight: rec => rec.drawnHeight ?? oneLineHeight(rec) }, newId, context.noteWords)
    if (check.unresolved.length) return invalid(check.unresolved.map(r => `${r.n}. ${r.why}`))
    for (const item of read.items) {
      const font = item.kind === 'style' ? item.style.font : item.kind === 'add-text' ? item.font : undefined
      if (isLibraryFontId(font)) fontIds.add(font)
      if (item.kind === 'add-text' && item.note) {
        const words = context.noteWords?.(item.note)
        if (typeof words === 'string') (noteWords ??= Object.create(null))[item.note] = words
      }
    }
  }
  const extra = proposal && renderLinks(vault.folder, linked.others, proposal.items)
  const result = await renderer.renderProposal({
    ...request, fontIds: [...new Set([...fontIds, ...extra?.fontIds ?? []])],
    assetUrls: Object.assign(request.assetUrls, extra?.assetUrls),
    ...(proposal && { proposal }),
    ...(extra?.waiting && { waiting: extra.waiting }),
    ...((noteWords || Object.keys(extra?.noteWords ?? {}).length) && { noteWords: { ...extra?.noteWords, ...noteWords } }),
  })
  if (res.destroyed) return
  if (!result.ok) {
    if (result.refusals) return send(res, 422, { ok: false, error: 'invalid-draft', refusals: result.refusals })
    return send(res, previewUnavailable(result.error) ? 503 : 422, { ok: false, detail: result.error })
  }
  if (gate && gate.boardVersion(board.id) !== boardVer) {
    return send(res, 409, { ok: false, error: 'conflict', detail: 'The board changed while drawing the preview. Look at the board again.' })
  }
  const base = { ok: true, boardFile: file, boardId: board.id, rev: board.rev, overview: result.overview }
  if (!changes.length) {
    gate?.recordLook(agent, board.id, board.rev)
    return send(res, 200, { ...base, mode: 'look' })
  }
  const fingerprint = proposalChangesFingerprint(changes, hashes, { supersedes: input.supersedes, request: linked.request, rows: linked.rows })
  if (result.checks?.refusals.length) {
    gate?.consumeProposalPass(agent, board.id, board.rev, fingerprint, input.passId)
    return send(res, 422, { ok: false, error: 'check-failed', ...result.checks, overview: result.overview, ...(result.close && { close: result.close }) })
  }
  if (!result.close) return send(res, 422, { ok: false, detail: 'Yuriful could not draw the close view.' })
  gate?.grantProposalPass(agent, board.id, board.rev, fingerprint, { ...passArtifacts(result), reservation: reservationOf(linked.others), ...(extractedVideos.size && { extractedVideos }) }, input.passId)
  send(res, 200, { ...base, mode: 'changes', close: result.close, boxes: result.boxes, warnings: result.checks?.warnings ?? [], ...(extra?.waiting && { waiting: extra.waiting.length }) })
}

function proposalsChanged(live: LiveHub | undefined, file: string) {
  live?.broadcastProposals(file)
  live?.broadcastAgentInbox?.()
}

/**
 * The proposal routes (Slice 7, A28, A29, T22), after rule 28 and the folder's key like every route:
 *
 * - `POST /api/boards/<file>/proposals`               an agent's draft: 201 with the stored proposal, or 422 with every refusal
 * - `GET  /api/boards/<file>/proposals?state=…`       the board's proposals, oldest first: `pending` (when not given) or `all`
 * - `POST /api/boards/<file>/proposals/<id>/outcomes` the tab's decisions, all or nothing
 *
 * A proposal or decision tells every tab to refresh the board's proposals and the agent inbox.
 * A refusal tells nobody.
 */
async function proposalRoute(
  vault: Vault,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  parts: readonly string[],
  limits: Limits,
  live: LiveHub | undefined,
  method: string,
  boardName: (raw: string, allowNew: boolean) => string | null,
  gate?: PreviewGate,
): Promise<void> {
  const answer = (body: { ok: boolean; error?: string }, okStatus = 200) => send(res, body.ok ? okStatus : (PROPOSAL_STATUS[body.error ?? ''] ?? 500), body)
  const allowed = parts.length === 3 ? 'GET, POST' : 'POST'
  if (!allowed.split(', ').includes(method)) {
    req.resume()
    res.setHeader('Allow', allowed)
    return send(res, 405, { ok: false, error: 'bad-request', detail: `Use ${allowed.split(', ').join(' or ')}.` })
  }
  const name = boardName(parts[1]!, false)
  if (name === null) return void req.resume()
  if (method === 'GET') {
    req.resume()
    const state = url.searchParams.get('state') ?? 'pending'
    if (state !== 'pending' && state !== 'all') return send(res, 400, { ok: false, error: 'bad-request', detail: 'The state asked for is “pending” or “all”.' })
    return answer(await vault.proposals(name, state))
  }
  let body: unknown
  try {
    body = JSON.parse((await readBody(req, limits.proposal ?? limits.save)).toString('utf8'))
  } catch (e) {
    if (e instanceof TooLarge) return tooLarge(res, parts.length === 3 ? 'This proposal is too large.' : 'These outcomes are too large.')
    body = undefined
  }
  if (parts.length === 3) {
    const agent = agentName(req.headers[AGENT_HEADER.toLowerCase()])
    const uploads = draftUploads(body)
    const draft = readDraftBody(body)
    if (typeof draft === 'string') {
      if (gate) await vault.settleDraftUploads(agent, uploads, 'rejected')
      return send(res, 400, { ok: false, error: 'bad-request', detail: draft })
    }
    const follow = url.searchParams.get('followUp')
    const isBusy = (boardId: string) => live?.hasBusyBoard(name, boardId) ?? false
    const images = new Map<string, DraftImage>()
    const videos = new Map<string, string>()
    for (const change of draft.changes) {
      if ((change?.kind !== 'add-image' && change?.kind !== 'add-video') || typeof change.file !== 'string') continue
      if (change.kind === 'add-image' && draft.images && Object.hasOwn(draft.images, change.file)) {
        images.set(change.file, draft.images[change.file]!)
      }
      if (change.kind === 'add-video' && draft.videos && Object.hasOwn(draft.videos, change.file)) {
        const video = draft.videos[change.file]!
        if ('asset' in video && typeof video.asset === 'string') videos.set(change.file, video.asset)
      }
    }
    // A direct edit may fall back to pending after checking the draft. Materialize only once.
    let fingerprint: string | undefined
    let matched: PassArtifacts | undefined
    let forget: (() => void) | undefined
    const artifactsFor: ProposalArtifacts | undefined = gate && (async (boardId, rev, writeStill) => {
      if (matched) return matched
      if (draft.changes.some(c => (c?.kind === 'add-image' && !images.has(c.file)) || (c?.kind === 'add-video' && !videos.has(c.file)))) return
      const hashes = uploadedHashes(vault.folder, images, true)
      if (!hashes || videos.size > MAX_PROPOSAL_VIDEOS) return
      const names = videos.size ? listNames(path.join(vault.folder, 'assets')) : []
      for (const [file, id] of videos) {
        const stored = findImageFile(id, names)
        if (!stored || hashes.has(file)) return
        const full = path.join(vault.folder, 'assets', stored)
        const stat = fs.lstatSync(full, { throwIfNoEntry: false })
        if (!stat?.isFile() || stat.size > VIDEO_VAULT_MAX_BYTES || !isVideoMime(assetContentType(stored))) return
        hashes.set(file, await proposalVideoHash(fs.createReadStream(full), imageNameOfFile(stored)))
      }
      // The rows taken over and the request as they are now. A change to them since the preview finds no pass.
      const links = linkDraft(vault.folder, boardId, draft, readCollection(vault.folder, boardId))
      if (!links.ok) return
      fingerprint = proposalChangesFingerprint(draft.changes, hashes, { supersedes: draft.supersedes, request: links.linked.request, rows: links.linked.rows })
      matched = gate.proposalPassArtifacts(agent, boardId, rev, fingerprint, draft.passId)
      if (!matched) return
      forget = () => gate.consumeProposalPass(agent, boardId, rev, fingerprint!, draft.passId)
      for (const [file, id] of videos) {
        const stills = matched.extractedVideos?.get(hashes.get(file)!)
        if (!stills) return
        const video = videoData(id, stills)
        draft.videos![file] = video
        for (const asset of stillAssets(video, stills, stills.name)) {
          uploads.add(asset.id)
          const written = await writeStill({ ...asset, proposalUpload: true, draftAgent: agent })
          if (!written.ok) throw Error('detail' in written ? written.detail : 'Could not save the video stills.')
        }
      }
      return matched
    })
    const consume = gate && ((boardId: string, rev: string) =>
      !!fingerprint && !!matched && gate.proposalPassArtifacts(agent, boardId, rev, fingerprint, draft.passId) === matched &&
      gate.consumeProposalPass(agent, boardId, rev, fingerprint, draft.passId))
    let result
    try {
      result = follow
        ? await vault.followUp(name, follow, draft, agent, () => live?.hasBoard(name, follow) ?? true, isBusy, consume, artifactsFor)
        : await vault.propose(name, draft, agent, undefined, isBusy, consume, artifactsFor)
    } finally {
      // Nothing else can use a pass kept for this submission. Its pictures would stay in memory for 30 minutes.
      if (draft.passId !== undefined && !result?.ok) forget?.()
      if (gate && uploads.size) {
        if (!result?.ok) await vault.settleDraftUploads(agent, uploads, 'rejected')
        else {
          const accepted = result.proposal.items.filter(item => item.outcome?.state === 'accepted').flatMap(proposalAssets)
          await vault.settleDraftUploads(agent, accepted, 'accepted')
          await vault.settleDraftUploads(agent, uploads, 'pending')
        }
      }
    }
    const { changedBoard, ...proposed } = result
    if (changedBoard) live?.broadcastBoard({ type: 'board-changed', ...changedBoard, agent })
    if (proposed.ok) {
      proposalsChanged(live, name)
      await vault.settleReplaced(proposed.proposal)
    }
    return answer(proposed, 201)
  }
  let id = ''
  try {
    id = decodeURIComponent(parts[3]!)
  } catch {
    /* no proposal has that id */
  }
  const entries = readOutcomesBody(body)
  if (typeof entries === 'string') return send(res, 400, { ok: false, error: 'bad-request', detail: entries })
  const decided = await vault.decideProposal(name, id, entries)
  if (decided.ok) proposalsChanged(live, name)
  answer(decided)
}

/** A note route's answer, with the status its error has (N13). */
const sendNote = (res: ServerResponse, answer: { ok: boolean; error?: string }, okStatus = 200) =>
  send(res, answer.ok ? okStatus : (NOTE_STATUS[answer.error ?? ''] ?? 500), answer)

/** The JSON object a note request carries, or null once a refusal is sent (413 too large, 400 not an object). */
async function noteBody(req: IncomingMessage, res: ServerResponse, limit: number, form: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse((await readBody(req, limit)).toString('utf8'))
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch (e) {
    if (e instanceof TooLarge) {
      tooLarge(res, 'This note is too large.')
      return null
    }
  }
  send(res, 400, { ok: false, error: 'bad-request', detail: form })
  return null
}

/**
 * A path under `notes/` (or the vault folder) from the segments of an address, each decoded on its own
 * and joined with `/`, or null once a refusal is sent: a segment that cannot be decoded, or that holds
 * a slash or backslash once decoded (`%2f`, `%5c`), is a bad path. `notes.ts` checks the rest.
 */
function pathOfSegments(res: ServerResponse, segments: readonly string[]): string | null {
  const decoded: string[] = []
  for (const raw of segments) {
    let seg: string
    try {
      seg = decodeURIComponent(raw)
    } catch {
      seg = '/'
    }
    if (seg.includes('/') || seg.includes('\\')) {
      send(res, 400, { ok: false, error: 'bad-path', detail: 'This path cannot be read.' })
      return null
    }
    decoded.push(seg)
  }
  return decoded.join('/')
}

/**
 * The note routes (Slice 5, N13), after rule 28 and the folder's key like every route:
 *
 * - `GET  /api/notes`                  every note and the recently deleted ones
 * - `POST /api/notes`                  `{ name, content, unique? }`: a new note (201)
 * - `POST /api/notes/rename`           `{ from, to }`: a note renamed, its cards following (T9); tabs are told
 * - `POST /api/notes/delete`           `{ path }`: a note into the bin (T7)
 * - `POST /api/notes/restore`          `{ binId }`: a note out of the bin (T10)
 * - `GET  /api/notes/<path>`           a note's Markdown and revision
 * - `PUT  /api/notes/<path>`           `{ content, baseRevision }`: a note saved over the revision it was edited from
 * - `GET  /api/notes-assets/<path>`    an image a note shows (`?note=<note path>` for a path relative to that note)
 */
async function noteRoute(vault: Vault, req: IncomingMessage, res: ServerResponse, url: URL, parts: readonly string[], limits: Limits, live: LiveHub | undefined, method: string): Promise<void> {
  const allow = (allowed: string) => {
    req.resume()
    res.setHeader('Allow', allowed)
    send(res, 405, { ok: false, error: 'bad-request', detail: `Use ${allowed.split(', ').join(' or ')}.` })
  }
  const limit = limits.note ?? NOTE_LIMIT
  if (parts[0] === 'notes-assets') {
    if (method !== 'GET') return allow('GET')
    req.resume()
    const assetPath = parts.length >= 2 ? pathOfSegments(res, parts.slice(1)) : ''
    if (assetPath === null) return
    const found = await vault.readNoteAsset(assetPath, url.searchParams.get('note'))
    if (!found.ok) {
      const status = found.reason === 'not-found' ? 404 : found.reason === 'busy' ? 503 : found.reason === 'unsupported-type' ? 415 : 400
      return send(res, status, { ok: false, error: found.reason, detail: found.reason === 'not-found' ? 'No such image.' : found.reason === 'busy' ? 'This image is held by another program.' : 'Only images inside this folder can be shown.' })
    }
    res.writeHead(200, {
      'Content-Type': found.mimeType,
      'Content-Length': found.bytes.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    })
    return void res.end(found.bytes)
  }

  if (parts.length === 1) {
    if (method === 'GET') {
      req.resume()
      return send(res, 200, await vault.listNotes())
    }
    if (method !== 'POST') return allow('GET, POST')
    const form = 'A new note is JSON: { "name": "…", "content": "…", "unique"?: true }.'
    const body = await noteBody(req, res, limit, form)
    if (body === null) return
    if (typeof body.name !== 'string' || typeof body.content !== 'string' || (body.unique !== undefined && typeof body.unique !== 'boolean')) return send(res, 400, { ok: false, error: 'bad-request', detail: form })
    return sendNote(res, await vault.createNote({ name: body.name, content: body.content, ...(body.unique === true && { unique: true }) }), 201)
  }

  if (parts.length === 2 && NOTE_ACTIONS.has(parts[1]!)) {
    if (method !== 'POST') return allow('POST')
    const action = parts[1]!
    if (action === 'rename') {
      const form = 'A note’s rename is JSON: { "from": "<path>.md", "to": "<path>.md" }.'
      const body = await noteBody(req, res, 64 * 1024, form)
      if (body === null) return
      if (typeof body.from !== 'string' || typeof body.to !== 'string') return send(res, 400, { ok: false, error: 'bad-request', detail: form })
      const renamed = await vault.renameNote(body.from, body.to)
      // T9: open tabs follow the rename, and reload the boards whose cards were changed.
      if (renamed.ok && renamed.from !== renamed.to) live?.broadcastNote({ type: 'note-renamed', from: renamed.from, to: renamed.to, updatedBoards: renamed.updatedBoards })
      return sendNote(res, renamed)
    }
    if (action === 'delete') {
      const form = 'A note’s delete is JSON: { "path": "<path>.md", "onlyIfUnreferenced"?: true, "ignoreBoard"?: "<board file>" }.'
      const body = await noteBody(req, res, 64 * 1024, form)
      if (body === null) return
      if (typeof body.path !== 'string' || (body.onlyIfUnreferenced !== undefined && typeof body.onlyIfUnreferenced !== 'boolean') || (body.ignoreBoard !== undefined && typeof body.ignoreBoard !== 'string')) {
        return send(res, 400, { ok: false, error: 'bad-request', detail: form })
      }
      return sendNote(res, await vault.deleteNote(body.path, { ...(body.onlyIfUnreferenced === true && { onlyIfUnreferenced: true }), ...(typeof body.ignoreBoard === 'string' && { ignoreBoard: body.ignoreBoard }) }))
    }
    const form = 'A note’s restore is JSON: { "binId": "…" }.'
    const body = await noteBody(req, res, 64 * 1024, form)
    if (body === null) return
    if (typeof body.binId !== 'string') return send(res, 400, { ok: false, error: 'bad-request', detail: form })
    return sendNote(res, await vault.restoreNote(body.binId))
  }

  if (method !== 'GET' && method !== 'PUT') return allow('GET, PUT')
  const notePath = pathOfSegments(res, parts.slice(1))
  if (notePath === null) return void req.resume()
  if (method === 'GET') {
    req.resume()
    return sendNote(res, await vault.readNote(notePath))
  }
  const form = 'A note is saved as JSON: { "content": "…", "baseRevision": "<revision it was edited from>" }.'
  const body = await noteBody(req, res, limit, form)
  if (body === null) return
  if (typeof body.content !== 'string' || typeof body.baseRevision !== 'string') return send(res, 400, { ok: false, error: 'bad-request', detail: form })
  sendNote(res, await vault.writeNote(notePath, { content: body.content, baseRevision: body.baseRevision }))
}

export type VaultHandler = (req: IncomingMessage, res: ServerResponse, next?: (err?: unknown) => void) => void

/** Answers every request under `/api/`; anything else goes to `next` (the dev server), or is not found. */
/** The largest body each kind of request may carry, in bytes. */
export interface Limits {
  save: number
  image: number
  /** A frame picture (rule L7); `PREVIEW_LIMIT` when absent. */
  preview?: number
  draft?: number
  /** A note's Markdown (N13); `NOTE_LIMIT` when absent. */
  note?: number
  /** An agent's proposal or a tab's outcomes (Slice 7, T22); `save` when absent. */
  proposal?: number
  /** A video's bytes (Video V1-B), never more than `image`; `VIDEO_VAULT_MAX_BYTES` when absent. */
  video?: number
  inboxVideo?: number
}

/** `live`: the live link of open tabs (Slice 6 plan, L8), whose two routes answer only when it is given. */
export function createVaultHandler(vault: Vault, limits: Limits = { save: SAVE_LIMIT, image: IMAGE_LIMIT }, live?: LiveHub, renderer?: PreviewRenderer, gate?: PreviewGate): VaultHandler {
  const key = vaultKey(vault.folder, vault.token)
  const staging = previewVideos(path.join(vault.folder, '.yuriful', 'local', vault.device))
  if (gate) vault.onBoardMutated(boardId => gate.invalidateBoard(boardId))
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
    route(vault, key, req, res, url, limits, live, staging, renderer, gate).catch((e: unknown) => {
      if (res.headersSent) res.destroy()
      else send(res, 500, { ok: false, error: 'internal', detail: e instanceof Error ? e.message : String(e) })
    })
  }
}
