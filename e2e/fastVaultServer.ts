// Each test owns its server, files, live hub and port. Only the immutable
// browser code from serve.mjs is shared. No request from a vault is forwarded.
import { once } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { addressedToSelf, createVaultHandler, tokenCookie, vaultKey, vaultTokenCookie } from '../server/handler.ts'
import { createLiveHub, linkNotes } from '../server/liveHub.ts'
import { deviceName } from '../server/local.ts'
import { Vault } from '../server/vault.ts'

type Assets = Map<string, [string, string]>
let snapshot: Assets | undefined

async function appFiles(baseURL: string): Promise<Assets> {
  if (!snapshot) {
    const response = await fetch(new URL('/__test_bundle', baseURL))
    if (!response.ok) throw new Error(`Could not load the test app (${response.status})`)
    snapshot = new Map(await response.json() as [string, [string, string]][])
  }
  return snapshot
}

export async function startFastVaultServer(folder: string, baseURL: string, listenPort = 0) {
  const files = await appFiles(baseURL)
  const vault = await Vault.open(folder, { device: deviceName(), init: false })
  const key = vaultKey(vault.folder, vault.token)
  const live = createLiveHub({ token: vault.token, key })
  const handler = createVaultHandler(vault, undefined, live)
  const cookies = [tokenCookie(vault.token), vaultTokenCookie(key, vault.token)]
  const server = http.createServer((req, res) =>
    handler(req, res, () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
      const path = (req.url ?? '/').split('?')[0]!
      const page = path === '/' || path === '/index.html' || req.headers.accept?.includes('text/html')
      if (page && addressedToSelf(req)) res.setHeader('Set-Cookie', cookies)
      const asset = files.get(path) ?? (page && files.get('/'))
      if (!asset) return res.writeHead(404).end()
      const [type, body] = asset
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': page ? 'no-store' : 'private, max-age=3600, immutable' })
      res.end(body)
    }),
  )
  server.on('upgrade', (req, socket: Duplex, head) => {
    if (!live.upgrade(req, socket, head)) socket.destroy()
  })

  async function close() {
    live.close()
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    server.closeAllConnections()
    try {
      await closed
      await vault.idle()
    } finally {
      vault.close()
    }
  }

  try {
    linkNotes(vault, live)
    server.listen(listenPort, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    vault.announce(port)
    return { port, close }
  } catch (error) {
    await close()
    throw error
  }
}
