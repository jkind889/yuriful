import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import type * as HttpSdk from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { toolSession } from './mcp.ts'

const require = createRequire(import.meta.url)
const idleMs = 30 * 60_000

export type RemoteMcp = ReturnType<typeof createRemoteMcp>

/** Mounted only behind the named Mac check. Never use an editor cookie or the vault token here. */
export function createRemoteMcp(folder: string, digest: string) {
  if (!/^[a-f0-9]{64}$/i.test(digest)) throw Error('Check YURIFUL_MCP_TOKEN_SHA256. Expected a SHA-256 hex digest.')
  const expected = Buffer.from(digest, 'hex')
  const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js') as typeof HttpSdk
  const sessions = new Map<string, ReturnType<typeof createSession>>()

  function createSession() {
    const { server } = toolSession(folder, true)
    const id = randomUUID()
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => id,
      enableJsonResponse: true,
      // 32 MiB of pictures after base64 expansion, plus the outline and JSON.
      maxRequestBodySize: 48 * 1024 * 1024,
    })
    const timer = setTimeout(() => void server.close(), idleMs).unref()
    transport.onclose = () => {
      clearTimeout(timer)
      sessions.delete(id)
    }
    const session = { server, transport, timer }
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
    if (id !== undefined) {
      const session = typeof id === 'string' && sessions.get(id)
      if (!session || !session.transport.sessionId) {
        // Only this pre-dispatch refusal is safe for the Mac to retry, even on writes.
        res.setHeader('X-Yuriful-Session', 'expired')
        return refuse(404)
      }
      session.timer.refresh()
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
