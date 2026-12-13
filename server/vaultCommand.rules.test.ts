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
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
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

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const READY_TIMEOUT_MS = 45_000
const REFUSAL_TIMEOUT_MS = 20_000
const STOP_TIMEOUT_MS = 10_000

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function getFreePort(): Promise<number> {
  const srv = net.createServer()
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (srv.address() as AddressInfo).port
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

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

async function waitForPortClosed(port: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!(await canConnectTcp('127.0.0.1', port, 250))) return
    await delay(100)
  }
}

/**
 * Resolves how to invoke `npm run vault` cleanly across platforms.
 * On Windows, Node 24 throws EINVAL when spawning `.cmd` files without a shell and warns (DEP0190)
 * when passing args with `shell: true`; invoking Node on `npm-cli.js` directly avoids both and
 * preserves spaces in folder paths. Falls back to `npm.cmd` with `shell: true` if `npm-cli.js` is absent.
 */
function npmSpawnSpec(vaultArgs: readonly string[]): { command: string; args: string[]; shell: boolean } {
  const npmArgs = vaultArgs.length > 0 ? ['run', 'vault', '--', ...vaultArgs] : ['run', 'vault']
  if (process.platform === 'win32') {
    const envExec = process.env.npm_execpath
    if (envExec && /\.[cm]?js$/i.test(envExec) && fs.existsSync(envExec)) {
      return { command: process.execPath, args: [envExec, ...npmArgs], shell: false }
    }
    const bundledCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (fs.existsSync(bundledCli)) {
      return { command: process.execPath, args: [bundledCli, ...npmArgs], shell: false }
    }
    return { command: 'npm.cmd', args: npmArgs, shell: true }
  }
  return { command: 'npm', args: npmArgs, shell: false }
}

/** Finds any live server PID written to `.yuriful/local/<device>/running.json` inside `folder`. */
function readRunningPids(folder: string): number[] {
  const localRoot = path.join(folder, '.yuriful', 'local')
  if (!fs.existsSync(localRoot)) return []
  const pids: number[] = []
  for (const entry of fs.readdirSync(localRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const markPath = path.join(localRoot, entry.name, 'running.json')
    if (!fs.existsSync(markPath)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(markPath, 'utf8')) as { pid?: unknown }
      if (typeof parsed.pid === 'number' && parsed.pid > 0) pids.push(parsed.pid)
    } catch {
      /* ignore unreadable mark */
    }
  }
  return pids
}

function killPidQuietly(pid: number, signal: NodeJS.Signals = 'SIGKILL'): void {
  try {
    process.kill(pid, signal)
  } catch {
    /* already gone or inaccessible */
  }
}

function forceKillProcessTree(child: ChildProcessWithoutNullStreams, folder?: string): void {
  if (folder) {
    for (const pid of readRunningPids(folder)) killPidQuietly(pid, 'SIGKILL')
  }
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform === 'win32') {
    killPidQuietly(pid, 'SIGKILL')
    try {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' })
    } catch {
      /* best-effort tree kill */
    }
  } else {
    killPidQuietly(-pid, 'SIGKILL')
    killPidQuietly(pid, 'SIGKILL')
  }
}

interface RunningVault {
  readonly url: string
  readonly port: number
  readonly folder: string
  readonly folderName: string
  readonly readyLine: string
  readonly linesBeforeReady: readonly string[]
  stdout(): string
  stderr(): string
  /**
   * Ends the process normally so it can clean up its running mark (point 4).
   *
   * Per "Settled while 2c's tests were written" (Stopping Yuriful from a program): on POSIX,
   * `SIGINT` stops it; on Windows, when stdin is not a terminal, the Ctrl+C character (byte 3,
   * `\x03`) on stdin stops it cleanly and removes the running mark (EOF on stdin does not stop it).
   */
  stop(): Promise<{ exitedCleanly: boolean; code: number | null; signal: NodeJS.Signals | null }>
  /** Closes standard input without sending byte 3 (used to verify EOF does not stop Yuriful). */
  endStdin(): void
  /** Force-kills the vault server and child tree (leaving `running.json` behind, point 4). */
  kill(): Promise<void>
}

const activeProcesses: Array<() => Promise<void>> = []
const tempDirs: string[] = []

function makeTempDir(prefix = 'yuriful-cmd-'): string {
  const dir = createTempVaultDir(prefix)
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const cleanup of activeProcesses.splice(0).reverse()) {
    await cleanup()
  }
  for (const dir of tempDirs.splice(0).reverse()) {
    removeDirQuietly(dir)
  }
})

async function startVaultCommand(
  folder: string,
  port: number,
  extraArgs: readonly string[] = [],
): Promise<RunningVault> {
  const spec = npmSpawnSpec([folder, '--port', String(port), ...extraArgs])
  const child = spawn(spec.command, spec.args, {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: spec.shell,
    detached: process.platform !== 'win32',
    windowsHide: true,
  })

  let stdoutAll = ''
  let stderrAll = ''
  let lineBuf = ''
  const seenLines: string[] = []
  let exited = false
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => {
      exited = true
      exitInfo = { code, signal }
      resolve(exitInfo)
    })
  })

  const expectedAddress = `http://127.0.0.1:${port}`
  const ready = new Promise<{ readyLine: string; linesBeforeReady: string[] }>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for ready line containing ${expectedAddress}.\nstdout:\n${stdoutAll}\nstderr:\n${stderrAll}`,
        ),
      )
    }, READY_TIMEOUT_MS)

    const onLine = (line: string) => {
      if (line.includes(expectedAddress)) {
        clearTimeout(timer)
        resolve({ readyLine: line, linesBeforeReady: [...seenLines] })
      } else {
        seenLines.push(line)
      }
    }

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stdoutAll += text
      lineBuf += text
      const parts = lineBuf.split(/\r?\n/)
      lineBuf = parts.pop() ?? ''
      for (const line of parts) onLine(line)
    })

    child.stderr.on('data', (chunk: Buffer) => {
      stderrAll += chunk.toString('utf8')
    })

    child.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })

    void exitPromise.then((info) => {
      if (lineBuf.length > 0) {
        const last = lineBuf
        lineBuf = ''
        onLine(last)
      }
      clearTimeout(timer)
      reject(
        new Error(
          `Vault command exited before ready (code=${String(info.code)}, signal=${String(info.signal)}).\nstdout:\n${stdoutAll}\nstderr:\n${stderrAll}`,
        ),
      )
    })
  })

  const forceKill = async (): Promise<void> => {
    if (!exited) {
      forceKillProcessTree(child, folder)
      await Promise.race([exitPromise, delay(5_000)])
    } else {
      // Ensure no detached grandchild server survived even if the npm wrapper exited.
      for (const pid of readRunningPids(folder)) killPidQuietly(pid, 'SIGKILL')
    }
    await waitForPortClosed(port)
  }

  activeProcesses.push(forceKill)

  let readyLine: string
  let linesBeforeReady: string[]
  try {
    const res = await ready
    readyLine = res.readyLine
    linesBeforeReady = res.linesBeforeReady
  } catch (err) {
    await forceKill()
    throw err
  }

  return {
    url: expectedAddress,
    port,
    folder,
    folderName: path.basename(folder),
    readyLine,
    linesBeforeReady,
    stdout: () => stdoutAll,
    stderr: () => stderrAll,
    async stop() {
      if (exited && exitInfo) {
        await waitForPortClosed(port)
        return { exitedCleanly: true, ...exitInfo }
      }
      if (process.platform === 'win32') {
        // Per "Settled while 2c's tests were written": byte 3 (\x03) on non-TTY stdin stops Yuriful.
        try {
          child.stdin.write('\x03')
        } catch {
          /* stdin may already be closed */
        }
      } else {
        for (const pid of readRunningPids(folder)) killPidQuietly(pid, 'SIGINT')
        if (child.pid !== undefined) killPidQuietly(-child.pid, 'SIGINT')
      }

      const settled = await Promise.race([
        exitPromise.then((info) => ({ exitedCleanly: true, ...info })),
        delay(STOP_TIMEOUT_MS).then(() => ({ exitedCleanly: false, code: null, signal: null })),
      ])
      if (settled.exitedCleanly) {
        await waitForPortClosed(port)
      }
      return settled
    },
    endStdin() {
      child.stdin.end()
    },
    async kill() {
      await forceKill()
    },
  }
}

async function runVaultCommandToExit(
  vaultArgs: readonly string[],
  folderForCleanup?: string,
): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; timedOut: boolean }> {
  const spec = npmSpawnSpec(vaultArgs)
  const child = spawn(spec.command, spec.args, {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: spec.shell,
    detached: process.platform !== 'win32',
    windowsHide: true,
  })
  // Close stdin immediately so a refusing command never blocks waiting on input.
  child.stdin.end()

  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (c: Buffer) => {
    stdout += c.toString('utf8')
  })
  child.stderr.on('data', (c: Buffer) => {
    stderr += c.toString('utf8')
  })

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })

  const outcome = await Promise.race([
    exitPromise.then((r) => ({ ...r, timedOut: false })),
    delay(REFUSAL_TIMEOUT_MS).then(() => ({ code: null, signal: null, timedOut: true })),
  ])

  if (outcome.timedOut) {
    forceKillProcessTree(child, folderForCleanup)
    await Promise.race([exitPromise, delay(3_000)])
  }
  return { ...outcome, stdout, stderr }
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

describe('npm run vault: ready line, page cookie and auth (rules 1, 28; points 1, 3)', () => {
  it('rule 1, rule 28, points 1 & 3: prints one ready line with address and folder name (nothing with http:// before it), refuses unauthenticated /api/vault, sets HttpOnly SameSite=Strict cookie on /, and answers /api/vault with that cookie', async () => {
    const parent = makeTempDir('yuriful-cmd-ready-')
    const folder = path.join(parent, 'Reference Studio')
    const port = await getFreePort()

    const proc = await startVaultCommand(folder, port)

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
  }, 60_000)
})

describe('npm run vault: refusals leave port free and folder unchanged (rules 1, 2, 3, 5; point 2)', () => {
  it('rule 1, point 2: refuses with no folder given, exits non-zero with usage on stderr, and listens on nothing', async () => {
    // 1. No arguments at all (does not probe port 5173).
    const bare = await runVaultCommandToExit([])
    expect(bare.timedOut).toBe(false)
    expect(bare.code).not.toBe(0)
    expect(bare.stderr.trim().length).toBeGreaterThan(0)

    // 2. --port given without a folder: must refuse and leave that port closed.
    const port = await getFreePort()
    const withPortOnly = await runVaultCommandToExit(['--port', String(port)])
    expect(withPortOnly.timedOut).toBe(false)
    expect(withPortOnly.code).not.toBe(0)
    expect(withPortOnly.stderr.trim().length).toBeGreaterThan(0)
    expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
  }, 60_000)

  it('rule 2, point 2: refuses a folder holding an unrelated file without --init (naming --init on stderr and leaving the folder untouched), and starts with --init', async () => {
    const folder = makeTempDir('yuriful-cmd-init-')
    fs.writeFileSync(path.join(folder, 'notes.md'), 'keep me untouched\n', 'utf8')
    const before = snapshotTree(folder)
    const port = await getFreePort()

    const refused = await runVaultCommandToExit([folder, '--port', String(port)], folder)
    expect(refused.timedOut).toBe(false)
    expect(refused.code).not.toBe(0)
    expect(refused.stderr).toContain('--init')
    expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
    expect(snapshotTree(folder)).toBe(before)
    expect(fs.existsSync(path.join(folder, 'boards'))).toBe(false)
    expect(fs.existsSync(path.join(folder, 'assets'))).toBe(false)
    expect(fs.existsSync(path.join(folder, '.yuriful'))).toBe(false)

    // With --init, the same folder starts as a vault and keeps the existing file intact.
    const proc = await startVaultCommand(folder, port, ['--init'])
    expect(proc.readyLine).toContain(`http://127.0.0.1:${port}`)
    expect(proc.readyLine).toContain(path.basename(folder))
    expect(fs.readFileSync(path.join(folder, 'notes.md'), 'utf8')).toBe('keep me untouched\n')
    expect(fs.existsSync(path.join(folder, 'boards'))).toBe(true)
    expect(fs.existsSync(path.join(folder, 'assets'))).toBe(true)
    expect(fs.existsSync(path.join(folder, '.yuriful'))).toBe(true)
  }, 60_000)

  it('rule 3, point 2: refuses when the port is taken, naming the port on stderr, leaving the folder unchanged and picking no other port', async () => {
    const folder = makeTempDir('yuriful-cmd-port-taken-')
    const before = snapshotTree(folder)
    const blocker = net.createServer()
    await new Promise<void>((resolve, reject) => {
      blocker.once('error', reject)
      blocker.listen(0, '127.0.0.1', () => resolve())
    })
    const port = (blocker.address() as AddressInfo).port
    try {
      const refused = await runVaultCommandToExit([folder, '--port', String(port)], folder)
      expect(refused.timedOut).toBe(false)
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
  }, 60_000)

  it('rule 5, point 2: refuses a second start on the same folder while the first runs, naming the first address on stderr and leaving the second port closed', async () => {
    const folder = makeTempDir('yuriful-cmd-second-')
    const port1 = await getFreePort()
    const port2 = await getFreePort()

    const first = await startVaultCommand(folder, port1)
    const firstSnapshot = snapshotTree(folder)

    const second = await runVaultCommandToExit([folder, '--port', String(port2)])
    expect(second.timedOut).toBe(false)
    expect(second.code).not.toBe(0)
    expect(second.stderr).toContain(`http://127.0.0.1:${port1}`)
    expect(await canConnectTcp('127.0.0.1', port2)).toBe(false)
    expect(snapshotTree(folder)).toBe(firstSnapshot)

    // The first instance is still healthy and answering.
    const { vaultStatus, vaultInfo } = await openPageAndQueryVault(first.url)
    expect(vaultStatus).toBe(200)
    expect(vaultInfo.folder).toBe(path.basename(folder))
  }, 60_000)
})

describe('npm run vault: folder initialization (rule 2, rule 6, rule 6a)', () => {
  it('rule 2: creates a non-existent folder, turns an empty folder into a vault, and opens a folder holding only boards/ and assets/ without --init', async () => {
    // 1. Non-existent folder is created.
    const parent = makeTempDir('yuriful-cmd-new-')
    const missing = path.join(parent, 'brand-new-vault')
    expect(fs.existsSync(missing)).toBe(false)
    const port1 = await getFreePort()
    const proc1 = await startVaultCommand(missing, port1)
    expect(fs.existsSync(path.join(missing, 'boards'))).toBe(true)
    expect(fs.existsSync(path.join(missing, 'assets'))).toBe(true)
    expect(fs.existsSync(path.join(missing, '.yuriful', 'local', '.gitignore'))).toBe(true)
    expect((await openPageAndQueryVault(proc1.url)).vaultInfo.folder).toBe('brand-new-vault')
    await proc1.kill()

    // 2. Empty existing folder becomes a vault.
    const empty = makeTempDir('yuriful-cmd-empty-')
    const port2 = await getFreePort()
    const proc2 = await startVaultCommand(empty, port2)
    expect(fs.existsSync(path.join(empty, 'boards'))).toBe(true)
    expect(fs.existsSync(path.join(empty, 'assets'))).toBe(true)
    expect(fs.existsSync(path.join(empty, '.yuriful', 'local', '.gitignore'))).toBe(true)
    await proc2.kill()

    // 3. Folder holding only boards/ and assets/ (synced vault without .yuriful/) starts without --init.
    const synced = makeTempDir('yuriful-cmd-synced-')
    fs.mkdirSync(path.join(synced, 'boards'))
    fs.mkdirSync(path.join(synced, 'assets'))
    const sentinelAsset = path.join(synced, 'assets', 'existing-12345678.png')
    fs.writeFileSync(sentinelAsset, Buffer.from([137, 80, 78, 71]))
    const port3 = await getFreePort()
    const proc3 = await startVaultCommand(synced, port3)
    expect(fs.existsSync(path.join(synced, '.yuriful', 'local', '.gitignore'))).toBe(true)
    expect(fs.existsSync(sentinelAsset)).toBe(true)
    expect((await openPageAndQueryVault(proc3.url)).vaultInfo.folder).toBe(path.basename(synced))
  }, 90_000)
})

describe('npm run vault: running mark on normal stop vs kill (rule 5, point 4)', () => {
  it('rule 5, point 4: ending the process normally removes the running mark; killing it leaves the mark and the next start on the same folder and port succeeds', async () => {
    const folder = makeTempDir('yuriful-cmd-mark-')
    const port = await getFreePort()

    const first = await startVaultCommand(folder, port)
    const { vaultInfo } = await openPageAndQueryVault(first.url)
    const markPath = path.join(folder, '.yuriful', 'local', vaultInfo.device, 'running.json')
    expect(fs.existsSync(markPath)).toBe(true)

    // Normal stop removes the running mark.
    const stopped = await first.stop()
    expect(stopped.exitedCleanly, 'expected vault command to exit cleanly on normal stop').toBe(true)
    expect(fs.existsSync(markPath), 'normal stop must remove running.json').toBe(false)
    expect(await canConnectTcp('127.0.0.1', port)).toBe(false)

    // Start again on the same folder and port, then hard-kill it.
    const second = await startVaultCommand(folder, port)
    expect(fs.existsSync(markPath)).toBe(true)
    await second.kill()
    expect(fs.existsSync(markPath), 'hard kill should leave running.json behind').toBe(true)
    expect(await canConnectTcp('127.0.0.1', port)).toBe(false)

    // A stale mark left by a killed Yuriful must not block the next start on the same folder and port.
    const third = await startVaultCommand(folder, port)
    const afterRestart = await openPageAndQueryVault(third.url)
    expect(afterRestart.vaultStatus).toBe(200)
    expect(afterRestart.vaultInfo.folder).toBe(path.basename(folder))
  }, 90_000)

  it('rule 5, point 4: ending standard input without byte 3 does not stop Yuriful', async () => {
    const folder = makeTempDir('yuriful-cmd-stdin-eof-')
    const port = await getFreePort()

    const proc = await startVaultCommand(folder, port)
    // Per "Settled while 2c's tests were written": EOF on stdin must not stop Yuriful.
    proc.endStdin()
    // Fixed wait is the point here: confirm Yuriful stays up after stdin ends.
    await delay(1_000)

    const { vaultStatus, vaultInfo } = await openPageAndQueryVault(proc.url)
    expect(vaultStatus).toBe(200)
    expect(vaultInfo.folder).toBe(path.basename(folder))
    await proc.kill()
  }, 60_000)
})

describe('npm run vault: device name and persistence (rules 22, 22b; point 5)', () => {
  it('rule 22, rule 22b, point 5: default device name is lower case without .local and stores local state and history under .yuriful/local/<name>/', async () => {
    const folder = makeTempDir('yuriful-cmd-device-default-')
    const port = await getFreePort()

    const proc = await startVaultCommand(folder, port)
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
  }, 60_000)

  it('rule 22, rule 22b, point 5: --device yoru stores local state and history under .yuriful/local/yoru/, remembers it in a file under .yuriful/local/ outside yoru/, and a later start without --device still uses yoru', async () => {
    const folder = makeTempDir('yuriful-cmd-device-yoru-')
    const port = await getFreePort()

    const first = await startVaultCommand(folder, port, ['--device', 'yoru'])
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
    const port2 = await getFreePort()
    const second = await startVaultCommand(folder, port2)
    const secondCheck = await openPageAndQueryVault(second.url)
    expect(secondCheck.vaultInfo.device).toBe('yoru')
    expect(localSubdirs(folder)).toEqual(['yoru'])
  }, 90_000)
})

describe('npm run vault: loopback only (rule 4)', () => {
  it('rule 4: listens on 127.0.0.1 and refuses connections on non-loopback interfaces of this machine', async () => {
    const folder = makeTempDir('yuriful-cmd-loopback-')
    const port = await getFreePort()

    const proc = await startVaultCommand(folder, port)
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
  }, 60_000)
})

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

describe('npm run vault: app page routes and rule 28 (Slice 3c-1, B1, point 8)', () => {
  it('B1, point 8: serves the app page with Path=/ token cookies for /, /boards, /new, and every /b/… including spaces, dots, and encoded characters', async () => {
    const parent = makeTempDir('yuriful-cmd-pages-')
    const folder = path.join(parent, 'Page Routes Vault')
    const port = await getFreePort()

    const proc = await startVaultCommand(folder, port)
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
  }, 60_000)

  it('point 8, rule 28: never sets token cookies for another Host or non-page requests, never serves vault files outside /api/, and still refuses cross-origin or unauthenticated API calls', async () => {
    const parent = makeTempDir('yuriful-cmd-pages-r28-')
    const folder = path.join(parent, 'Guarded Vault')
    const port = await getFreePort()

    const proc = await startVaultCommand(folder, port)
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
  }, 60_000)
})
