/// <reference types="node" />
/**
 * The `vault` command (agent canvas, Slice 2 plan, rules 1 to 5, 22 and 28, and "The tab and the
 * command (2c)", points 1 to 5): `npm run vault -- <folder> [--port <n>] [--device <name>] [--init]`.
 * Started by `vault.mjs`, which loads this file through Vite. Node only.
 *
 * It serves the app through the same development server as `npm run dev`, together with the vault's
 * routes, from one address on 127.0.0.1 and one listening port. Hot reload is off (`HOT_RELOAD`). In order:
 *
 * 1. The arguments are read. No folder: how to use it, before any port or folder is looked at.
 * 2. The folder is looked at without touching it: a file, a folder of other files without `--init`,
 *    or a Yuriful already running on it refuses.
 * 3. The port is taken. Already in use: refused; another port is never picked (rule 3).
 * 4. Only then is the vault opened, which creates what it needs in the folder. A folder it cannot
 *    write to, or a full disk, refuses in one sentence naming the folder's whole path (rule W7).
 * 5. The development server is attached, and one line is printed with the address and the folder.
 *
 * Every refusal prints its reason to standard error, exits with 1 and leaves the folder as it was.
 *
 * It stops normally (removing the running mark) on Ctrl+C, on being ended, on its terminal window
 * closing, and on byte 3 arriving on an input that is not a terminal: on Windows a program that
 * started Yuriful cannot send it Ctrl+C. The end of its input does not stop it, so a launcher may
 * start it with no input at all.
 */
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import net from 'node:net'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { createLogger, createServer as createViteServer } from 'vite'
import type { ViteDevServer } from 'vite'
import { cannotWriteSentence } from '../src/persistence/cannotWrite.ts'
import { CannotWriteError } from './files.ts'
import { addressedToSelf, createVaultHandler, tokenCookie, vaultKey, vaultTokenCookie } from './handler.ts'
import { createPreviewGate } from './previewGate.ts'
import { createPreviewBrowser } from './previewBrowser.ts'
import { createLiveHub, linkNotes } from './liveHub.ts'
import { deviceName, findRunning, rememberDevice, rememberedDevice, VaultError } from './local.ts'
import { QUIET_CLIENT, VITE_CLIENT_PATH } from './quietClient.ts'
import { Vault, vaultRefusal } from './vault.ts'

export const USAGE = 'Usage: npm run vault -- <folder> [--port <n>] [--device <name>] [--init]'
const DEFAULT_PORT = 5173

/**
 * Hot reload in a vault. Off: the page has no hot-reload link to the server (the live link of
 * `liveHub.ts` never reloads a page), so an edited source file
 * does not reach an open tab until it is reloaded, and the page never reloads by itself when
 * Yuriful stops or comes back (rule 29: the save goes through by itself). On: as `npm run dev`,
 * sharing the one port, and the page reloads by itself when Yuriful comes back after a stop.
 */
const HOT_RELOAD = false

export interface VaultArgs {
  folder: string
  port: number
  device?: string
  init: boolean
}

/** The command's arguments, or why they cannot be used. */
export function parseArgs(argv: readonly string[]): VaultArgs | { error: string } {
  let folder: string | undefined
  let port = DEFAULT_PORT
  let device: string | undefined
  let init = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--init') init = true
    else if (arg === '--port' || arg === '--device') {
      const value = argv[++i]
      if (value === undefined || value === '') return { error: `${arg} needs a value.` }
      if (arg === '--device') device = value
      else {
        port = /^\d{1,5}$/.test(value) ? Number(value) : NaN
        if (!(port >= 1 && port <= 65535)) return { error: '--port needs a number from 1 to 65535.' }
      }
    } else if (arg.startsWith('--')) return { error: `${arg} is not an option.` }
    else if (folder === undefined) folder = arg
    else return { error: `Give one folder. ${arg} is a second.` }
  }
  if (folder === undefined) return { error: 'Give the folder to start Yuriful on.' }
  return { folder, port, ...(device !== undefined && { device }), init }
}

class Refusal extends Error {}

/** True when something already answers on this port on this machine, over IPv4 or IPv6 (the dev server of `npm run dev` may listen on either). */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    const done = (yes: boolean) => {
      socket.destroy()
      resolve(yes)
    }
    socket.setTimeout(500, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

const portTaken = (port: number) => new Refusal(`Port ${port} is already in use. Stop what is using it, or choose another port with --port.`)

async function listen(server: http.Server, port: number): Promise<void> {
  if ((await answers('127.0.0.1', port)) || (await answers('::1', port))) throw portTaken(port)
  await new Promise<void>((resolve, reject) => {
    const failed = (e: NodeJS.ErrnoException) => {
      server.off('listening', ok)
      reject(e.code === 'EADDRINUSE' ? portTaken(port) : e.code === 'EACCES' ? new Refusal(`Port ${port} cannot be used on this computer. Choose another with --port.`) : e)
    }
    const ok = () => {
      server.off('error', failed)
      resolve()
    }
    server.once('error', failed)
    server.once('listening', ok)
    server.listen(port, '127.0.0.1') // rule 4: this machine only
  })
}

/** The request is for the app's page itself (not a script, style or image it loads): the token cookie goes with it (rule 28). */
function isPage(req: IncomingMessage): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  const target = (req.url ?? '/').split('?')[0]
  return target === '/' || target === '/index.html' || (req.headers.accept ?? '').includes('text/html')
}

/** Slice 3 plan, B1: the addresses the app's page is served at besides `/`, whatever a board's name holds (dots, or letters that do not decode). */
const PAGE_ADDRESS = /^\/(?:boards|new|b\/.*)$/

/** Sets the vault's Vite cache folder (an absolute path) in place of `<root>/.vite/vault`. */
export const VITE_CACHE_DIR_ENV = 'YURIFUL_VITE_CACHE_DIR'

/**
 * The vault's Vite cache folder: `<root>/.vite/vault`, unless `YURIFUL_VITE_CACHE_DIR` names another.
 * The variable is for the browser tests, which start many vaults at once: each Playwright worker gives the
 * vaults it starts a folder of their own (`e2e/vaultCaches.ts`), so that one never replaces the dependencies another is serving.
 */
export function viteCacheDir(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const given = env[VITE_CACHE_DIR_ENV]
  return given ? path.resolve(given) : path.join(root, '.vite', 'vault')
}

export interface CommandOptions {
  /** The repository: where the app and its Vite config are. */
  root: string
}

/** Runs the command. Resolves once Yuriful is ready; a refusal prints its reason and exits. */
export async function main(argv: readonly string[], opts: CommandOptions): Promise<void> {
  const refuse = (message: string, code = 1): never => {
    process.stderr.write(`${message}\n`)
    process.exit(code)
  }

  const args = parseArgs(argv)
  if ('error' in args) return refuse(`${args.error}\n${USAGE}`, 2)
  const folder = path.resolve(args.folder)
  const name = path.basename(folder)

  // Looked at, not touched: each refusal leaves the folder exactly as it was.
  const notVault = vaultRefusal(folder, args.init)
  if (notVault) return refuse(notVault.message)
  const device = args.device !== undefined ? deviceName(args.device) : (rememberedDevice(folder) ?? deviceName())
  const running = await findRunning(folder)
  if (running) return refuse(running.message)

  const server = http.createServer()
  // Requests that arrive before the app is attached wait for it.
  let app: ((req: IncomingMessage, res: ServerResponse) => void) | null = null
  const waiting: Array<[IncomingMessage, ServerResponse]> = []
  server.on('request', (req: IncomingMessage, res: ServerResponse) => (app ? app(req, res) : waiting.push([req, res])))
  try {
    await listen(server, args.port)
  } catch (e) {
    return refuse(e instanceof Refusal ? e.message : `Yuriful could not start: ${e instanceof Error ? e.message : String(e)}`)
  }

  let vault: Vault
  try {
    vault = await Vault.open(folder, { device, init: args.init })
  } catch (e) {
    server.close()
    // Rule W7: a folder Yuriful cannot write to, or a full disk, is one sentence naming the folder by its whole path.
    if (e instanceof CannotWriteError) return refuse(cannotWriteSentence({ reason: e.reason, place: folder, code: e.code }, folder))
    return refuse(e instanceof VaultError ? e.message : `Yuriful could not open ${name}: ${e instanceof Error ? e.message : String(e)}`)
  }
  // However the process ends from here, the running mark goes with it, except when it is killed (rule 5).
  process.on('exit', () => vault.close())
  if (args.device !== undefined) {
    try {
      rememberDevice(folder, device)
    } catch {
      /* the name is used this time and not remembered */
    }
  }

  let vite: ViteDevServer
  try {
    vite = await createViteServer({
      root: opts.root,
      configFile: path.join(opts.root, 'vite.config.ts'),
      // Its own cache, so that a vault never re-optimises the dependencies under a running `npm run dev`; in
      // the checkout and not under node_modules, which several checkouts may share through a link. The browser
      // tests name another folder with YURIFUL_VITE_CACHE_DIR, so that the vaults they start at once do not share one.
      cacheDir: viteCacheDir(opts.root),
      appType: 'spa',
      clearScreen: false,
      // Nothing on standard output before the ready line (Vite's own lines name addresses); warnings go to standard error.
      customLogger: createLogger('warn', { allowClearScreen: false }),
      // With hot reload off there is no live link at all (`ws: false`): no second port, nothing to reconnect.
      server: HOT_RELOAD ? { middlewareMode: true, hmr: { server }, host: '127.0.0.1' } : { middlewareMode: true, hmr: false, ws: false, host: '127.0.0.1' },
    })
  } catch (e) {
    server.close()
    vault.close()
    return refuse(`Yuriful could not start the app: ${e instanceof Error ? e.message : String(e)}`)
  }

  // Slice 6 plan, L8: the live link of open tabs and agents' tools, on the same port, under rule 28 like every route.
  const live = createLiveHub({ token: vault.token, key: vaultKey(vault.folder, vault.token) })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!live.upgrade(req, socket, head) && !HOT_RELOAD) socket.destroy()
  })
  // Slice 5 plan, N14: a note changed, deleted or renamed outside Yuriful is told to every open tab.
  // The watcher stops with the vault (`vault.close()`).
  linkNotes(vault, live)
  const port = (server.address() as net.AddressInfo).port
  const previews = createPreviewBrowser({ pageUrl: () => `http://127.0.0.1:${port}/render.html`, token: vault.token })
  const handler = createVaultHandler(vault, undefined, live, previews, createPreviewGate())
  // Rule 28e: the token also goes in a cookie named after this folder's key, which another folder's page does not replace.
  const cookies = [tokenCookie(vault.token), vaultTokenCookie(vaultKey(vault.folder, vault.token), vault.token)]
  app = (req, res) =>
    handler(req, res, () => {
      if (isPage(req) && addressedToSelf(req)) res.setHeader('Set-Cookie', cookies)
      if (isPage(req) && PAGE_ADDRESS.test((req.url ?? '').split('?')[0]!)) req.url = '/'
      if (!HOT_RELOAD && (req.url ?? '').split('?')[0] === VITE_CLIENT_PATH) {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' })
        res.end(req.method === 'HEAD' ? undefined : QUIET_CLIENT)
        return
      }
      vite.middlewares(req, res)
    })
  for (const [req, res] of waiting.splice(0)) app(req, res)

  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    const exit = () => {
      vault.close()
      process.exit(0)
    }
    setTimeout(exit, 3000).unref() // never hang on the way out
    live.close()
    server.close()
    server.closeAllConnections()
    // A save already under way finishes before the mark goes.
    void Promise.allSettled([vault.idle().then(() => vite.close()), previews.close()])
      .finally(exit)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])] as NodeJS.Signals[]) process.on(signal, stop)
  if (!process.stdin.isTTY) {
    // Byte 3 is Ctrl+C sent down a pipe. The end of the input is not a stop: no listener for it.
    process.stdin.on('data', (chunk: Buffer | string) => {
      if ((typeof chunk === 'string' ? chunk.includes('\x03') : chunk.includes(3))) stop()
    })
    process.stdin.on('error', () => {})
  }

  vault.announce(port)
  process.stdout.write(`Yuriful is running on ${name} at http://127.0.0.1:${port}\n`)
}

