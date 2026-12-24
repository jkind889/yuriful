import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import type * as HttpSdk from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { VideoUpload } from './agentInbox.ts'
import { checkedVideo, videoHeaders, VideoRefusal } from './videoCapture.ts'
import { MAX_PROPOSAL_VIDEOS } from './previewVideos.ts'
import { toolSession } from './mcp.ts'

const require = createRequire(import.meta.url)
const idleMs = 30 * 60_000
/** How long an upload waits for its call once nothing more is being uploaded, and at most. */
const uploadIdleMs = 5 * 60_000
const uploadMaxMs = 30 * 60_000

export type RemoteMcp = ReturnType<typeof createRemoteMcp>

// Only a tool call in this session can take an attachment, once. Keep the same open file through upload.
export function videoSlot() {
  const pending = new Map<string, VideoUpload & { createdAt: number; timer?: NodeJS.Timeout }>()
  let busy = false
  let closed = false

  function take(id: string) {
    const upload = pending.get(id)
    if (!upload) return
    clearTimeout(upload.timer)
    pending.delete(id)
    return upload
  }
  const discard = (id: string) => void take(id)?.dispose().catch(() => {})
  /** The videos of one call arrive one after another, so each upload keeps the ones before it waiting. */
  function keepWaiting() {
    for (const [id, upload] of pending) {
      clearTimeout(upload.timer)
      const left = Math.min(uploadIdleMs, upload.createdAt + uploadMaxMs - Date.now())
      if (left <= 0) discard(id)
      else upload.timer = setTimeout(() => (busy ? keepWaiting() : discard(id)), left).unref()
    }
  }
  async function receive(req: IncomingMessage) {
    if (busy || closed || pending.size >= MAX_PROPOSAL_VIDEOS) throw new VideoRefusal('Upload unavailable.', 409)
    const { type, name } = videoHeaders(req)
    busy = true
    keepWaiting()
    try {
      const file = join(tmpdir(), 'yuriful-' + randomUUID() + '.tmp')
      const handle = await open(file, 'wx+', 0o600)
      const dispose = async () => {
        try { await handle.close() } finally { await rm(file, { force: true }) }
      }
      try {
        for await (const chunk of checkedVideo(req.iterator({ destroyOnReturn: false }), type)) await handle.writeFile(chunk)
        if (closed) throw new VideoRefusal('Session expired.', 404)
        const id = randomUUID()
        pending.set(id, { handle, type, name, dispose, createdAt: Date.now() })
        return id
      } catch (e) {
        await dispose()
        throw e
      }
    } finally {
      busy = false
      keepWaiting()
    }
  }
  return { receive, take, close() { closed = true; return Promise.all([...pending.keys()].map(id => take(id)!.dispose())) } }
}

/** Mounted only behind the named Mac check. Never use an editor cookie or the vault token here. */
export function createRemoteMcp(folder: string, digest: string) {
  if (!/^[a-f0-9]{64}$/i.test(digest)) throw Error('Check YURIFUL_MCP_TOKEN_SHA256. Expected a SHA-256 hex digest.')
  const expected = Buffer.from(digest, 'hex')
  const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js') as typeof HttpSdk
  const sessions = new Map<string, ReturnType<typeof createSession>>()

  function createSession() {
    const videos = videoSlot()
    const { server } = toolSession(folder, true, videos.take)
    const id = randomUUID()
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => id,
      enableJsonResponse: true,
      // 32 MiB of pictures after base64 expansion, plus the outline and JSON.
      maxRequestBodySize: 48 * 1024 * 1024,
    })
    const timer = setTimeout(() => void server.close(), idleMs).unref()
    transport.onclose = () => {
      void videos.close().catch(() => {})
      clearTimeout(timer)
      sessions.delete(id)
    }
    const session = { server, transport, timer, videos }
    sessions.set(id, session)
    return session
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const refuse = (status: number) => {
      req.resume()
      res.writeHead(status).end()
    }
    if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined) return refuse(403)
    const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1]
    if (!token || !timingSafeEqual(createHash('sha256').update(token).digest(), expected)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="Yuriful"')
      return refuse(401)
    }

    const id = req.headers['mcp-session-id']
    const uploading = req.url === '/mcp/upload'
    const abortUpload = req.url?.startsWith('/mcp/upload/') ? req.url.slice('/mcp/upload/'.length) : null
    if (uploading && (!id || req.method !== 'POST')) return refuse(400)
    if (abortUpload !== null && (!id || req.method !== 'DELETE')) return refuse(400)
    if (id !== undefined) {
      const session = typeof id === 'string' && sessions.get(id)
      if (!session || !session.transport.sessionId) {
        // Only this pre-dispatch refusal is safe for the Mac to retry, even on writes.
        res.setHeader('X-Yuriful-Session', 'expired')
        // An answer given while a video is still arriving can be lost with the connection.
        if (uploading && !req.destroyed) await once(req.resume(), 'end').catch(() => {})
        return refuse(404)
      }
      session.timer.refresh()
      if (abortUpload !== null) {
        req.resume()
        let uploadId: string
        try { uploadId = decodeURIComponent(abortUpload) } catch { return refuse(400) }
        await session.videos.take(uploadId)?.dispose()
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
        return
      }
      if (uploading) {
        try {
          const uploadId = await session.videos.receive(req)
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ uploadId }))
        } catch (e) {
          refuse(e instanceof VideoRefusal ? e.status : 503)
        }
        return
      }
      await session.transport.handleRequest(req, res)
      return
    }
    if (req.method !== 'POST') return refuse(400)
    if (sessions.size >= 32) return refuse(503)
    const { server, transport } = createSession()
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } finally {
      if (!transport.sessionId || res.statusCode >= 400) await server.close()
    }
  }

  return { handle, close: () => Promise.all([...sessions.values()].map(s => s.server.close())) }
}
