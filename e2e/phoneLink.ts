/**
 * A phone's way to a test's vault: the real private link (`server/macEditor.ts`) on a free port, with a small
 * stand-in for Tailscale Serve in front of it, which only says who is asking, as Serve does. So the phone's
 * page is the one the link serves, its saves carry the link's own mark, and it hears the live link as a listener.
 */
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { macEditor } from '../server/macEditor.ts'
import type { EditorFiles } from '../server/macEditor.ts'

const HOST = 'studio.example.ts.net'
const LOGIN = 'owner@example.org'
const PHONE = '100.64.1.4'

const listen = (server: http.Server) =>
  new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })

export interface PhoneLink {
  /** Where the phone's browser opens it. */
  url: string
  close(): void
}

export async function startPhoneLink(folder: string, baseURL: string): Promise<PhoneLink> {
  const bundle = (await (await fetch(new URL('/__test_bundle', baseURL))).json()) as Array<[string, [string, string]]>
  const files: EditorFiles = new Map(bundle.map(([at, [type, body]]) => [at === '/' ? '/index.html' : at, { type, body }]))
  const relay = macEditor(folder, { host: HOST, login: LOGIN, roleOf: async (ip) => (ip === PHONE ? 'phone' : undefined) }, files)
  const port = await listen(relay)

  const headers = (given: http.IncomingHttpHeaders): http.OutgoingHttpHeaders => ({
    ...given,
    host: HOST,
    ...(given.origin !== undefined && { origin: `https://${HOST}` }),
    'x-forwarded-for': PHONE,
    'x-forwarded-proto': 'https',
    'tailscale-user-login': LOGIN,
  })
  const front = http.createServer((req, res) => {
    const on = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: headers(req.headers) }, (reply) => {
      res.writeHead(reply.statusCode!, reply.headers)
      reply.on('error', () => res.destroy())
      reply.pipe(res)
    })
    on.on('error', () => res.destroy())
    res.once('close', () => on.destroy())
    req.pipe(on)
  })
  const sockets = new Set<net.Socket>()
  front.on('upgrade', (req, socket: net.Socket, head) => {
    const on = net.connect(port, '127.0.0.1')
    for (const [one, other] of [[socket, on], [on, socket]] as const) {
      sockets.add(one)
      one.on('error', () => other.destroy())
      one.once('close', () => (sockets.delete(one), other.destroy()))
    }
    const lines = Object.entries(headers(req.headers)).map(([name, value]) => `${name}: ${String(value)}`)
    on.write([`GET ${req.url} HTTP/1.1`, ...lines, '', ''].join('\r\n'))
    on.write(head)
    on.pipe(socket).pipe(on)
  })
  const url = `http://127.0.0.1:${await listen(front)}`
  return {
    url,
    close() {
      for (const socket of sockets) socket.destroy()
      for (const server of [front, relay]) {
        server.close()
        server.closeAllConnections()
      }
    },
  }
}
