// Each test owns its vault, files and live hub; within a worker, normal tests reuse
// a single ephemeral HTTP/WS listener on `workerVaultPort` so Chromium's HTTP and V8
// bytecode caches stay hot across vault tests. Explicit `stop()` closes the TCP
// listener so outage/restart/plain-app tests observe a real ECONNREFUSED.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { addressedToSelf, createVaultHandler, tokenCookie, vaultKey, vaultTokenCookie } from '../server/handler.ts'
import { createLiveHub, linkNotes } from '../server/liveHub.ts'
import { deviceName } from '../server/local.ts'
import { Vault } from '../server/vault.ts'

type Assets = Map<string, [string, string]>
let snapshot: Assets | undefined

interface ActiveVaultDelegate {
  vault: Vault
  live: ReturnType<typeof createLiveHub>
  handler: ReturnType<typeof createVaultHandler>
  cookies: string[]
  files: Assets
}

export interface FastVaultHandle {
  readonly port: number
  /** Normal test teardown: detaches delegate & closes vault while keeping the worker listener hot. */
  close(): Promise<void>
  /** Explicit outage/stop: genuinely closes the TCP listener so the browser sees ECONNREFUSED. */
  stop(): Promise<void>
}

export interface PlainAppServerHandle {
  readonly port: number
  readonly url: string
  stop(): Promise<void>
}

let workerServer: http.Server | null = null
let workerVaultPort: number | null = null
let activeDelegate: ActiveVaultDelegate | null = null
const extraVaultOrigins = new Set<string>()
let exitHookRegistered = false

function registerExitCleanup(): void {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.once('exit', () => {
    try {
      activeDelegate?.live.close()
      activeDelegate?.vault.close()
    } catch {
      /* best-effort shutdown */
    }
    activeDelegate = null
    try {
      workerServer?.closeAllConnections()
      workerServer?.close()
    } catch {
      /* best-effort shutdown */
    }
    workerServer = null
  })
}

async function appFiles(baseURL: string): Promise<Assets> {
  if (!snapshot) {
    const response = await fetch(new URL('/__test_bundle', baseURL))
    if (!response.ok) throw new Error(`Could not load the test app (${response.status})`)
    snapshot = new Map(await response.json() as [string, [string, string]][])
  }
  return snapshot
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, files: Assets, cookies?: string[]): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end()
    return
  }
  const path = (req.url ?? '/').split('?')[0]!
  const page = path === '/' || path === '/index.html' || Boolean(req.headers.accept?.includes('text/html'))
  if (page && cookies && addressedToSelf(req)) res.setHeader('Set-Cookie', cookies)
  const asset = files.get(path) ?? (page ? files.get('/') : undefined)
  if (!asset) {
    res.writeHead(404).end()
    return
  }
  const [type, body] = asset
  const cacheControl = page || path === '/src/main.tsx' ? 'no-store' : 'private, max-age=3600, immutable'
  res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': cacheControl })
  res.end(body)
}

function listenServer(server: http.Server, port: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve((server.address() as AddressInfo).port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, '127.0.0.1')
  })
}

function createDelegatingServer(): http.Server {
  const server = http.createServer((req, res) => {
    const delegate = activeDelegate
    if (!delegate) {
      res.writeHead(503, { Connection: 'close' }).end()
      return
    }
    delegate.handler(req, res, () => serveStatic(req, res, delegate.files, delegate.cookies))
  })
  server.on('upgrade', (req, socket: Duplex, head) => {
    const delegate = activeDelegate
    if (!delegate || !delegate.live.upgrade(req, socket, head)) socket.destroy()
  })
  return server
}

async function closeHttpServer(server: http.Server): Promise<void> {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()))
  server.closeAllConnections()
  await closed
}

/** Origin of this worker's reusable vault port (kept across `stop()` so storage cleanup still clears it). */
export function getWorkerVaultOrigin(): string | null {
  return workerVaultPort !== null ? `http://127.0.0.1:${workerVaultPort}` : null
}

/** Returns and clears any extra standalone vault origins opened in this worker since the last reset. */
export function drainExtraVaultOrigins(): string[] {
  if (extraVaultOrigins.size === 0) return []
  const origins = [...extraVaultOrigins]
  extraVaultOrigins.clear()
  return origins
}

/** Closes the worker's idle reusable vault HTTP listener at worker teardown. */
export async function closeWorkerVaultServer(): Promise<void> {
  const srv = workerServer
  workerServer = null
  if (srv) await closeHttpServer(srv)
}

export async function startFastVaultServer(folder: string, baseURL: string, listenPort = 0): Promise<FastVaultHandle> {
  const files = await appFiles(baseURL)
  const vault = await Vault.open(folder, { device: deviceName(), init: false })
  const key = vaultKey(vault.folder, vault.token)
  const live = createLiveHub({ token: vault.token, key })
  const handler = createVaultHandler(vault, undefined, live)
  const cookies = [tokenCookie(vault.token), vaultTokenCookie(key, vault.token)]
  const delegate: ActiveVaultDelegate = { vault, live, handler, cookies, files }

  const canUseWorkerServer =
    activeDelegate === null && (listenPort === 0 || (workerVaultPort !== null && listenPort === workerVaultPort))

  if (canUseWorkerServer) {
    let port: number
    let createdFreshServer = false
    try {
      if (workerServer !== null && workerVaultPort !== null) {
        port = workerVaultPort
        workerServer.ref()
      } else {
        let srv = createDelegatingServer()
        createdFreshServer = true
        if (listenPort !== 0) {
          port = await listenServer(srv, listenPort)
        } else if (workerVaultPort !== null) {
          try {
            port = await listenServer(srv, workerVaultPort)
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') throw err
            extraVaultOrigins.add(`http://127.0.0.1:${workerVaultPort}`)
            srv = createDelegatingServer()
            port = await listenServer(srv, 0)
            workerVaultPort = port
          }
        } else {
          port = await listenServer(srv, 0)
          workerVaultPort = port
        }
        workerServer = srv
        registerExitCleanup()
      }

      activeDelegate = delegate
      linkNotes(vault, live)
      vault.announce(port)
    } catch (error) {
      if (activeDelegate === delegate) activeDelegate = null
      live.close()
      if (createdFreshServer && workerServer) {
        const srv = workerServer
        workerServer = null
        await closeHttpServer(srv).catch(() => {})
      } else {
        workerServer?.unref()
      }
      try {
        await vault.idle()
      } finally {
        vault.close()
      }
      throw error
    }

    let ended = false
    async function close(): Promise<void> {
      if (ended) return
      ended = true
      if (activeDelegate === delegate) activeDelegate = null
      live.close()
      const srv = workerServer
      if (srv) {
        srv.closeAllConnections()
        srv.unref()
      }
      try {
        await vault.idle()
      } finally {
        vault.close()
      }
    }

    async function stop(): Promise<void> {
      if (ended) return
      ended = true
      if (activeDelegate === delegate) activeDelegate = null
      live.close()
      const srv = workerServer
      workerServer = null
      try {
        if (srv) await closeHttpServer(srv)
        await vault.idle()
      } finally {
        vault.close()
      }
    }

    return { port, close, stop }
  }

  // Concurrent second vault or explicit non-worker port: own dedicated server.
  const server = http.createServer((req, res) =>
    handler(req, res, () => serveStatic(req, res, files, cookies)),
  )
  server.on('upgrade', (req, socket: Duplex, head) => {
    if (!live.upgrade(req, socket, head)) socket.destroy()
  })

  let ended = false
  async function shutdownStandalone(): Promise<void> {
    if (ended) return
    ended = true
    live.close()
    try {
      await closeHttpServer(server)
      await vault.idle()
    } finally {
      vault.close()
    }
  }

  try {
    linkNotes(vault, live)
    const port = await listenServer(server, listenPort)
    extraVaultOrigins.add(`http://127.0.0.1:${port}`)
    vault.announce(port)
    return { port, close: shutdownStandalone, stop: shutdownStandalone }
  } catch (error) {
    await shutdownStandalone()
    throw error
  }
}

/**
 * In-process plain app server serving the immutable `/__test_bundle` assets without `/api/vault`.
 * Keeps non-`@vault-process` tests off the slow Vite dev server while exercising real origin/storage behaviour.
 */
export async function startPlainAppServer(listenPort: number, baseURL: string): Promise<PlainAppServerHandle> {
  const files = await appFiles(baseURL)
  const server = http.createServer((req, res) => serveStatic(req, res, files))
  try {
    const port = await listenServer(server, listenPort)
    let stopped = false
    return {
      port,
      url: `http://127.0.0.1:${port}`,
      async stop() {
        if (stopped) return
        stopped = true
        await closeHttpServer(server)
      },
    }
  } catch (error) {
    await closeHttpServer(server).catch(() => {})
    throw error
  }
}
