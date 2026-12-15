// @vitest-environment node
/// <reference types="node" />
/**
 * Rules for the `npm run vault` command (agent canvas, Slice 2 plan:
 * docs/agent-canvas-slice-2-plan.md, rules 1 to 5, 22, 22b, 28 and
 * "The tab and the command (2c)", points 1 to 5).
 *
 * Every test uses its own temporary folder and a free port chosen by the system,
 * never port 5173 or any folder outside the system temp directory.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { SaveRequest, VaultInfo } from '../src/persistence/vaultApi.ts'
import {
  createTempVaultDir,
  historyLineCountsUnderLocal,
  localSubdirs,
  removeDirQuietly,
  snapshotTree,
} from '../src/persistence/vaultRules.testkit.ts'
import { VITE_CACHE_DIR_ENV } from './command.ts'
import { getFreePort, launchVault, runVaultCommandToExit } from './vaultCommand.testkit.ts'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function canConnectTcp(host: string, port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    let done = false
    const finish = (connected: boolean) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(connected)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

/** Cap concurrent vault-command tests so parallel Vite startups stay fast without exhausting CPU/RAM. */
const MAX_CONCURRENT_SCOPES = 5
let activeScopes = 0
const scopeQueue: Array<() => void> = []

function acquireScopeSlot(): Promise<void> {
  if (activeScopes < MAX_CONCURRENT_SCOPES) {
    activeScopes++
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    scopeQueue.push(() => {
      activeScopes++
      resolve()
    })
  })
}

function releaseScopeSlot(): void {
  activeScopes--
  const next = scopeQueue.shift()
  if (next) next()
}

/** Tracks ephemeral ports claimed by in-flight concurrent tests so two tests never pick the same port. */
const claimedPorts = new Set<number>()

interface VaultCmdContext {
  makeTempDir(prefix?: string): string
  claimPort(): Promise<number>
  startVaultCommand(
    folder: string,
    port: number,
    extraArgs?: readonly string[],
    opts?: { npm?: boolean },
  ): ReturnType<typeof launchVault>
  runVaultCommandToExit(
    args: readonly string[],
    opts?: { npm?: boolean },
  ): ReturnType<typeof runVaultCommandToExit>
}

async function withVaultCmd(run: (ctx: VaultCmdContext) => Promise<void>): Promise<void> {
  await acquireScopeSlot()
  const activeProcesses: Array<() => Promise<void>> = []
  const tempDirs: string[] = []
  const ports: number[] = []

  const makeTempDir = (prefix = 'yuriful-cmd-'): string => {
    const dir = createTempVaultDir(prefix)
    tempDirs.push(dir)
    return dir
  }

  const claimPort = async (): Promise<number> => {
    for (;;) {
      const port = await getFreePort()
      if (!claimedPorts.has(port)) {
        claimedPorts.add(port)
        ports.push(port)
        return port
      }
    }
  }

  const childEnv = (): NodeJS.ProcessEnv => ({
    ...process.env,
    [VITE_CACHE_DIR_ENV]: makeTempDir('yuriful-vite-cache-'),
  })

  const ctx: VaultCmdContext = {
    makeTempDir,
    claimPort,
    async startVaultCommand(folder, port, extraArgs = [], opts = { npm: false }) {
      const proc = await launchVault(folder, port, extraArgs, { ...opts, env: childEnv() })
      activeProcesses.push(opts.npm ? async () => { await proc.stop() } : proc.kill)
      return proc
    },
    runVaultCommandToExit(args, opts = { npm: false }) {
      return runVaultCommandToExit(args, { ...opts, env: childEnv() })
    },
  }

  try {
    await run(ctx)
  } finally {
    try {
      await Promise.allSettled(activeProcesses.splice(0).reverse().map((cleanup) => cleanup()))
    } finally {
      for (const dir of tempDirs.splice(0).reverse()) {
        removeDirQuietly(dir)
      }
      for (const port of ports.splice(0)) {
        claimedPorts.delete(port)
      }
      releaseScopeSlot()
    }
  }
}

/** Fetches the page at `/`, extracts the `yuriful_token` cookie, and calls `GET /api/vault` with it. */
async function openPageAndQueryVault(url: string): Promise<{
  pageStatus: number
  pageContentType: string
  setCookies: string[]
  tokenCookiePair: string
  vaultStatus: number
  vaultInfo: VaultInfo
}> {
  const pageRes = await fetch(`${url}/`, { redirect: 'manual' })
  const setCookies = pageRes.headers.getSetCookie()
  const tokenHeader = setCookies.find((c) => /^yuriful_token=[^;]+/i.test(c))
  const tokenCookiePair = tokenHeader?.split(';')[0]?.trim() ?? ''
  const vaultRes = await fetch(`${url}/api/vault`, {
    headers: tokenCookiePair ? { Cookie: tokenCookiePair } : {},
  })
  const vaultInfo = (await vaultRes.json()) as VaultInfo
  return {
    pageStatus: pageRes.status,
    pageContentType: pageRes.headers.get('content-type') ?? '',
    setCookies,
    tokenCookiePair,
    vaultStatus: vaultRes.status,
    vaultInfo,
  }
}

/** Writes one simple board via `POST /api/boards/new/save` using the page's cookie, so history is recorded on disk. */
async function saveSimpleBoard(url: string, cookiePair: string, device: string, title: string): Promise<void> {
  const board: BoardState = {
    title,
    frames: [],
    objects: [{ type: 'text', id: 'txt-1', left: 40, top: 40, angle: 0, text: 'hello', fontSize: 20, width: 200 }],
  }
  const text = writeBoardFile(board, { id: 'cmd-test-board', savedBy: device })
  if (!text) throw new Error('writeBoardFile unexpectedly returned null')
  const req: SaveRequest = { base: null, rev: sha256(text), text }
  const res = await fetch(`${url}/api/boards/new/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
    body: JSON.stringify(req),
  })
  expect(res.status).toBe(200)
}

function rawHttpGet(
  port: number,
  target: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      // Each check should own its connection. A busy run can otherwise
      // pick up a socket just as the previous response's keep-alive ends.
      { host: '127.0.0.1', port, path: target, method: 'GET', headers, agent: false },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

describe.concurrent('vault command', () => {
  describe.concurrent('vault command: ready line, page cookie and auth (rules 1, 28; points 1, 3)', () => {
    it(
      'rule 1, rule 28, points 1 & 3: prints one ready line with address and folder name (nothing with http:// before it), refuses unauthenticated /api/vault, sets HttpOnly SameSite=Strict cookie on /, and answers /api/vault with that cookie',
      async () => {
        await withVaultCmd(async (ctx) => {
          const parent = ctx.makeTempDir('yuriful-cmd-ready-')
          const folder = path.join(parent, 'Reference Studio')
          const port = await ctx.claimPort()

          const proc = await ctx.startVaultCommand(folder, port, [], { npm: true })

          expect(proc.readyLine).toContain(`http://127.0.0.1:${port}`)
          expect(proc.readyLine).toContain('Reference Studio')
          for (const earlier of proc.linesBeforeReady) {
            expect(earlier, 'no stdout line before the ready line may contain http://').not.toMatch(/http:\/\//i)
          }

          // Without a token, GET /api/vault is refused (rule 28).
          const unauth = await fetch(`${proc.url}/api/vault`)
          expect(unauth.status).toBe(401)

          // GET / answers 200 (the app) and sets the yuriful_token cookie (HttpOnly, SameSite=Strict).
          const { pageStatus, pageContentType, setCookies, tokenCookiePair, vaultStatus, vaultInfo } =
            await openPageAndQueryVault(proc.url)
          expect(pageStatus).toBe(200)
          expect(pageContentType.toLowerCase()).toContain('text/html')

          const tokenSetCookie = setCookies.find((c) => /^yuriful_token=[^;]+/i.test(c))
          expect(tokenSetCookie, `expected yuriful_token Set-Cookie header, got: ${JSON.stringify(setCookies)}`).toBeDefined()
          expect(tokenSetCookie).toMatch(/\bHttpOnly\b/i)
          expect(tokenSetCookie).toMatch(/\bSameSite=Strict\b/i)
          expect(tokenCookiePair).toMatch(/^yuriful_token=\S+$/)

          // With that cookie, GET /api/vault answers 200 and names the folder.
          expect(vaultStatus).toBe(200)
          expect(vaultInfo.folder).toBe('Reference Studio')
          expect('board' in vaultInfo).toBe(false)
        })
      },
      60_000,
    )
  })

  describe.concurrent('vault command: refusals leave port free and folder unchanged (rules 1, 2, 3, 5; point 2)', () => {
    it(
      'rule 1, point 2: refuses with no folder given, exits non-zero with usage on stderr, and listens on nothing',
      async () => {
        await withVaultCmd(async (ctx) => {
          const port = await ctx.claimPort()
          const [bare, withPortOnly] = await Promise.all([
            // 1. No arguments at all (does not probe port 5173).
            ctx.runVaultCommandToExit([]),
            // 2. --port given without a folder: must refuse and leave that port closed.
            ctx.runVaultCommandToExit(['--port', String(port)]),
          ])

          expect(bare.code).not.toBe(0)
          expect(bare.stderr.trim().length).toBeGreaterThan(0)

          expect(withPortOnly.code).not.toBe(0)
          expect(withPortOnly.stderr.trim().length).toBeGreaterThan(0)
          expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
        })
      },
      60_000,
    )

    it(
      'rule 2, point 2: refuses a folder holding an unrelated file without --init (naming --init on stderr and leaving the folder untouched), and starts with --init',
      async () => {
        await withVaultCmd(async (ctx) => {
          const folder = ctx.makeTempDir('yuriful-cmd-init-')
          fs.writeFileSync(path.join(folder, 'notes.md'), 'keep me untouched\n', 'utf8')
          const before = snapshotTree(folder)
          const port = await ctx.claimPort()

          // Check the package script too. It must never opt a personal folder into --init.
          const refused = await ctx.runVaultCommandToExit([folder, '--port', String(port)], { npm: true })
          expect(refused.code).not.toBe(0)
          expect(refused.stderr).toContain('--init')
          expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
          expect(snapshotTree(folder)).toBe(before)
          expect(fs.existsSync(path.join(folder, 'boards'))).toBe(false)
          expect(fs.existsSync(path.join(folder, 'assets'))).toBe(false)
          expect(fs.existsSync(path.join(folder, '.yuriful'))).toBe(false)

          // With --init, the same folder starts as a vault and keeps the existing file intact.
          const proc = await ctx.startVaultCommand(folder, port, ['--init'])
          expect(proc.readyLine).toContain(`http://127.0.0.1:${port}`)
          expect(proc.readyLine).toContain(path.basename(folder))
          expect(fs.readFileSync(path.join(folder, 'notes.md'), 'utf8')).toBe('keep me untouched\n')
          expect(fs.existsSync(path.join(folder, 'boards'))).toBe(true)
          expect(fs.existsSync(path.join(folder, 'assets'))).toBe(true)
          expect(fs.existsSync(path.join(folder, '.yuriful'))).toBe(true)
        })
      },
      60_000,
    )

    it(
      'rule 3, point 2: refuses when the port is taken, naming the port on stderr, leaving the folder unchanged and picking no other port',
      async () => {
        await withVaultCmd(async (ctx) => {
          const folder = ctx.makeTempDir('yuriful-cmd-port-taken-')
          const before = snapshotTree(folder)
          const blocker = net.createServer()
          await new Promise<void>((resolve, reject) => {
            blocker.once('error', reject)
            blocker.listen(0, '127.0.0.1', () => resolve())
          })
          const port = (blocker.address() as AddressInfo).port
          try {
            const refused = await ctx.runVaultCommandToExit([folder, '--port', String(port)])
            expect(refused.code).not.toBe(0)
            expect(refused.stderr).toContain(String(port))
            // Per "Settled while 2c's tests were written" (A refusal changes nothing in the folder):
            // the port is checked before touching the folder, so no boards/, assets/ or .yuriful/ is made.
            expect(snapshotTree(folder)).toBe(before)
            expect(fs.existsSync(path.join(folder, 'boards'))).toBe(false)
            expect(fs.existsSync(path.join(folder, 'assets'))).toBe(false)
            expect(fs.existsSync(path.join(folder, '.yuriful'))).toBe(false)
          } finally {
            await new Promise<void>((resolve) => blocker.close(() => resolve()))
          }
          expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
        })
      },
      60_000,
    )

    it(
      'rule 5, point 2: refuses a second start on the same folder while the first runs, naming the first address on stderr and leaving the second port closed',
      async () => {
        await withVaultCmd(async (ctx) => {
          const folder = ctx.makeTempDir('yuriful-cmd-second-')
          const port1 = await ctx.claimPort()
          const port2 = await ctx.claimPort()

          const first = await ctx.startVaultCommand(folder, port1)
          const firstSnapshot = snapshotTree(folder)

          const second = await ctx.runVaultCommandToExit([folder, '--port', String(port2)])
          expect(second.code).not.toBe(0)
          expect(second.stderr).toContain(`http://127.0.0.1:${port1}`)
          expect(await canConnectTcp('127.0.0.1', port2)).toBe(false)
          expect(snapshotTree(folder)).toBe(firstSnapshot)

          // The first instance is still healthy and answering.
          const { vaultStatus, vaultInfo } = await openPageAndQueryVault(first.url)
          expect(vaultStatus).toBe(200)
          expect(vaultInfo.folder).toBe(path.basename(folder))
        })
      },
      60_000,
    )
  })

  describe.concurrent('vault command: folder initialization (rule 2, rule 6, rule 6a)', () => {
    it(
      'rule 2: creates a non-existent folder, turns an empty folder into a vault, and opens a folder holding only boards/ and assets/ without --init',
      async () => {
        await withVaultCmd(async (ctx) => {
          await Promise.all([
            // 1. Non-existent folder is created.
            (async () => {
              const parent = ctx.makeTempDir('yuriful-cmd-new-')
              const missing = path.join(parent, 'brand-new-vault')
              expect(fs.existsSync(missing)).toBe(false)
              const port1 = await ctx.claimPort()
              const proc1 = await ctx.startVaultCommand(missing, port1)
              expect(fs.existsSync(path.join(missing, 'boards'))).toBe(true)
              expect(fs.existsSync(path.join(missing, 'assets'))).toBe(true)
              expect(fs.existsSync(path.join(missing, '.yuriful', 'local', '.gitignore'))).toBe(true)
              expect((await openPageAndQueryVault(proc1.url)).vaultInfo.folder).toBe('brand-new-vault')
              await proc1.kill()
            })(),

            // 2. Empty existing folder becomes a vault.
            (async () => {
              const empty = ctx.makeTempDir('yuriful-cmd-empty-')
              const port2 = await ctx.claimPort()
              const proc2 = await ctx.startVaultCommand(empty, port2)
              expect(fs.existsSync(path.join(empty, 'boards'))).toBe(true)
              expect(fs.existsSync(path.join(empty, 'assets'))).toBe(true)
              expect(fs.existsSync(path.join(empty, '.yuriful', 'local', '.gitignore'))).toBe(true)
              await proc2.kill()
            })(),

            // 3. Folder holding only boards/ and assets/ (synced vault without .yuriful/) starts without --init.
            (async () => {
              const synced = ctx.makeTempDir('yuriful-cmd-synced-')
              fs.mkdirSync(path.join(synced, 'boards'))
              fs.mkdirSync(path.join(synced, 'assets'))
              const sentinelAsset = path.join(synced, 'assets', 'existing-12345678.png')
              fs.writeFileSync(sentinelAsset, Buffer.from([137, 80, 78, 71]))
              const port3 = await ctx.claimPort()
              const proc3 = await ctx.startVaultCommand(synced, port3)
              expect(fs.existsSync(path.join(synced, '.yuriful', 'local', '.gitignore'))).toBe(true)
              expect(fs.existsSync(sentinelAsset)).toBe(true)
              expect((await openPageAndQueryVault(proc3.url)).vaultInfo.folder).toBe(path.basename(synced))
              await proc3.kill()
            })(),
          ])
        })
      },
      90_000,
    )
  })

  describe.concurrent('vault command: running mark on normal stop vs kill (rule 5, point 4)', () => {
    it(
      'rule 5, point 4: ending the process normally removes the running mark; killing it leaves the mark and the next start on the same folder and port succeeds',
      async () => {
        await withVaultCmd(async (ctx) => {
          const folder = ctx.makeTempDir('yuriful-cmd-mark-')
          const port = await ctx.claimPort()

          const first = await ctx.startVaultCommand(folder, port)
          const { vaultInfo } = await openPageAndQueryVault(first.url)
          const markPath = path.join(folder, '.yuriful', 'local', vaultInfo.device, 'running.json')
          expect(fs.existsSync(markPath)).toBe(true)

          // Normal stop removes the running mark.
          const stopped = await first.stop()
          expect(stopped, 'expected vault command to exit cleanly on normal stop').toBe(0)
          expect(fs.existsSync(markPath), 'normal stop must remove running.json').toBe(false)
          expect(await canConnectTcp('127.0.0.1', port)).toBe(false)

          // Start again on the same folder and port, then hard-kill it.
          const second = await ctx.startVaultCommand(folder, port)
          expect(fs.existsSync(markPath)).toBe(true)
          await second.kill()
          expect(fs.existsSync(markPath), 'hard kill should leave running.json behind').toBe(true)
          expect(await canConnectTcp('127.0.0.1', port)).toBe(false)

          // A stale mark left by a killed Yuriful must not block the next start on the same folder and port.
          const third = await ctx.startVaultCommand(folder, port)
          const afterRestart = await openPageAndQueryVault(third.url)
          expect(afterRestart.vaultStatus).toBe(200)
          expect(afterRestart.vaultInfo.folder).toBe(path.basename(folder))
        })
      },
      90_000,
    )

    it(
      'rule 5, point 4: ending standard input without byte 3 does not stop Yuriful',
      async () => {
        await withVaultCmd(async (ctx) => {
          const folder = ctx.makeTempDir('yuriful-cmd-stdin-eof-')
          const port = await ctx.claimPort()

          const proc = await ctx.startVaultCommand(folder, port)
          // Per "Settled while 2c's tests were written": EOF on stdin must not stop Yuriful.
          proc.endStdin()
          // Fixed wait is the point here: confirm Yuriful stays up after stdin ends.
          await delay(1_000)

          const { vaultStatus, vaultInfo } = await openPageAndQueryVault(proc.url)
          expect(vaultStatus).toBe(200)
          expect(vaultInfo.folder).toBe(path.basename(folder))
          await proc.kill()
        })
      },
      60_000,
    )
  })

  describe.concurrent('vault command: device name and persistence (rules 22, 22b; point 5)', () => {
    it(
      'rule 22, rule 22b, point 5: default device name is lower case without .local and stores local state and history under .yuriful/local/<name>/',
      async () => {
        await withVaultCmd(async (ctx) => {
          const folder = ctx.makeTempDir('yuriful-cmd-device-default-')
          const port = await ctx.claimPort()

          const proc = await ctx.startVaultCommand(folder, port)
          const { tokenCookiePair, vaultInfo } = await openPageAndQueryVault(proc.url)
          const device = vaultInfo.device
          expect(device.length).toBeGreaterThan(0)
          expect(device).toBe(device.toLowerCase())
          expect(device.endsWith('.local')).toBe(false)

          await saveSimpleBoard(proc.url, tokenCookiePair, device, 'Default device board')

          expect(localSubdirs(folder)).toEqual([device])
          const historyCounts = historyLineCountsUnderLocal(folder)
          expect([...historyCounts.keys()].some((rel) => rel.startsWith(`${device}/`))).toBe(true)
          expect([...historyCounts.values()].some((count) => count >= 1)).toBe(true)
        })
      },
      60_000,
    )

    it(
      'rule 22, rule 22b, point 5: --device yoru stores local state and history under .yuriful/local/yoru/, remembers it in a file under .yuriful/local/ outside yoru/, and a later start without --device still uses yoru',
      async () => {
        await withVaultCmd(async (ctx) => {
          const folder = ctx.makeTempDir('yuriful-cmd-device-yoru-')
          const port = await ctx.claimPort()

          const first = await ctx.startVaultCommand(folder, port, ['--device', 'yoru'])
          const firstCheck = await openPageAndQueryVault(first.url)
          expect(firstCheck.vaultInfo.device).toBe('yoru')

          await saveSimpleBoard(first.url, firstCheck.tokenCookiePair, 'yoru', 'Yoru board')

          expect(localSubdirs(folder)).toEqual(['yoru'])
          const historyCounts = historyLineCountsUnderLocal(folder)
          expect([...historyCounts.keys()].some((rel) => rel.startsWith('yoru/'))).toBe(true)

          // Per "Settled while 2c's tests were written" (The file that remembers a device name):
          // check for a regular file directly under `.yuriful/local/` other than `.gitignore`, outside `yoru/`.
          const localRootEntries = fs.readdirSync(path.join(folder, '.yuriful', 'local'), { withFileTypes: true })
          const rememberedFiles = localRootEntries.filter((e) => e.isFile() && e.name !== '.gitignore')
          expect(rememberedFiles.length).toBeGreaterThanOrEqual(1)

          await first.kill()

          // Restart on the same folder WITHOUT --device: must still use `yoru`.
          const port2 = await ctx.claimPort()
          const second = await ctx.startVaultCommand(folder, port2)
          const secondCheck = await openPageAndQueryVault(second.url)
          expect(secondCheck.vaultInfo.device).toBe('yoru')
          expect(localSubdirs(folder)).toEqual(['yoru'])
        })
      },
      90_000,
    )
  })

  describe.concurrent('vault command: loopback only (rule 4)', () => {
    it(
      'rule 4: listens on 127.0.0.1 and refuses connections on non-loopback interfaces of this machine',
      async () => {
        await withVaultCmd(async (ctx) => {
          const folder = ctx.makeTempDir('yuriful-cmd-loopback-')
          const port = await ctx.claimPort()

          const proc = await ctx.startVaultCommand(folder, port)
          expect(await canConnectTcp('127.0.0.1', port)).toBe(true)

          const externalIps: string[] = []
          for (const infos of Object.values(os.networkInterfaces())) {
            for (const info of infos ?? []) {
              if (!info.internal && info.family === 'IPv4') externalIps.push(info.address)
            }
          }
          for (const ip of externalIps) {
            expect(await canConnectTcp(ip, port), `vault server must not listen on non-loopback ${ip}:${port}`).toBe(false)
          }
          await proc.kill()
        })
      },
      60_000,
    )
  })

  describe.concurrent('vault command: app page routes and rule 28 (Slice 3c-1, B1, point 8)', () => {
    it(
      'B1, point 8: serves the app page with Path=/ token cookies for /, /boards, /new, and every /b/… including spaces, dots, and encoded characters',
      async () => {
        await withVaultCmd(async (ctx) => {
          const parent = ctx.makeTempDir('yuriful-cmd-pages-')
          const folder = path.join(parent, 'Page Routes Vault')
          const port = await ctx.claimPort()

          const proc = await ctx.startVaultCommand(folder, port)
          fs.writeFileSync(
            path.join(folder, 'boards', 'v1.2.board.jsonl'),
            'VAULT_SECRET_BOARD_CONTENT\n',
            'utf8',
          )

          const browserAccept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
          const pagePaths = [
            '/',
            '/boards',
            '/new',
            '/b/Moodboard',
            '/b/Tour%20posters',
            '/b/v1.2',
            '/b/Album%20rev%202.5',
            '/b/Why%3F',
            '/b/%E3%82%B8%E3%83%A3%E3%82%B1%E3%83%83%E3%83%88%E6%A1%88',
          ]

          let cookieFromDotBoard = ''
          for (const target of pagePaths) {
            const res = await rawHttpGet(port, target, {
              Host: `127.0.0.1:${port}`,
              Accept: browserAccept,
            })
            expect(res.status, `GET ${target} status`).toBe(200)
            expect((res.headers['content-type'] ?? '').toLowerCase(), `GET ${target} content-type`).toContain('text/html')
            expect(res.body, `GET ${target} app root`).toContain('<div id="root"></div>')
            expect(res.body, `GET ${target} app entry`).toContain('/src/main.tsx')
            expect(res.body, `GET ${target} must not leak vault board bytes`).not.toContain('VAULT_SECRET_BOARD_CONTENT')

            const setCookies = res.headers['set-cookie'] ?? []
            const tokenHeader = setCookies.find((c) => /^yuriful_token=[^;]+/i.test(c))
            expect(tokenHeader, `GET ${target} must set yuriful_token cookie`).toBeDefined()
            expect(tokenHeader, `GET ${target} cookie Path=/`).toMatch(/\bPath=\//i)
            expect(tokenHeader, `GET ${target} cookie HttpOnly`).toMatch(/\bHttpOnly\b/i)
            expect(tokenHeader, `GET ${target} cookie SameSite=Strict`).toMatch(/\bSameSite=Strict\b/i)

            const vaultScopedCookie = setCookies.find((c) => /^yuriful_token_[0-9a-f]+=[^;]+/i.test(c))
            expect(vaultScopedCookie, `GET ${target} must also set vault-keyed token cookie`).toBeDefined()
            expect(vaultScopedCookie, `GET ${target} vault cookie Path=/`).toMatch(/\bPath=\//i)

            if (target === '/b/v1.2') {
              cookieFromDotBoard = tokenHeader!.split(';')[0]!.trim()
            }
          }

          // The cookie received from /b/v1.2 authenticates /api/vault.
          const vaultRes = await fetch(`${proc.url}/api/vault`, {
            headers: { Cookie: cookieFromDotBoard },
          })
          expect(vaultRes.status).toBe(200)
          const vaultInfo = (await vaultRes.json()) as VaultInfo
          expect(vaultInfo.folder).toBe('Page Routes Vault')
          await proc.kill()
        })
      },
      60_000,
    )

    it(
      'point 8, rule 28: never sets token cookies for another Host or non-page requests, never serves vault files outside /api/, and still refuses cross-origin or unauthenticated API calls',
      async () => {
        await withVaultCmd(async (ctx) => {
          const parent = ctx.makeTempDir('yuriful-cmd-pages-r28-')
          const folder = path.join(parent, 'Guarded Vault')
          const port = await ctx.claimPort()

          const proc = await ctx.startVaultCommand(folder, port)
          fs.writeFileSync(
            path.join(folder, 'boards', 'Secret.board.jsonl'),
            'VAULT_SECRET_BOARD_CONTENT\n',
            'utf8',
          )

          // Non-self Host must never receive token cookies on any app page address.
          for (const target of ['/', '/boards', '/new', '/b/Moodboard', '/b/v1.2']) {
            const res = await rawHttpGet(port, target, {
              Host: `evil.example:${port}`,
              Accept: 'text/html,application/xhtml+xml',
            })
            const setCookies = res.headers['set-cookie'] ?? []
            expect(setCookies.join(';'), `GET ${target} with non-self Host must not set token cookie`).not.toMatch(
              /yuriful_token/i,
            )
          }

          // A non-page asset request must not receive token cookies.
          const scriptRes = await rawHttpGet(port, '/src/main.tsx', {
            Host: `127.0.0.1:${port}`,
            Accept: '*/*',
          })
          expect((scriptRes.headers['set-cookie'] ?? []).join(';')).not.toMatch(/yuriful_token/i)

          // Requests outside /api/ targeting vault paths must never return vault board contents.
          for (const target of ['/boards/Secret.board.jsonl', '/b/Secret.board.jsonl', '/.yuriful/local/.gitignore']) {
            const res = await rawHttpGet(port, target, {
              Host: `127.0.0.1:${port}`,
              Accept: '*/*',
            })
            expect(res.body, `GET ${target} must not return vault board bytes`).not.toContain('VAULT_SECRET_BOARD_CONTENT')
          }

          // Rule 28 on /api/boards: unauthenticated is 401, cross-origin even with valid cookie is 403.
          const unauthBoards = await fetch(`${proc.url}/api/boards`)
          expect(unauthBoards.status).toBe(401)

          const { tokenCookiePair } = await openPageAndQueryVault(proc.url)
          const crossOrigin = await rawHttpGet(port, '/api/boards', {
            Host: `127.0.0.1:${port}`,
            Origin: 'https://evil.example',
            Cookie: tokenCookiePair,
          })
          expect(crossOrigin.status).toBe(403)
          await proc.kill()
        })
      },
      60_000,
    )
  })
})
