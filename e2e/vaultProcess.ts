import { expect, test } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { addressOf } from '../src/model/boardAddress.ts'
import { readBoardFile } from '../src/model/boardFile.ts'
import type { ReadBoardFile } from '../src/model/boardFile.ts'
import { isOtherBoardFile, otherBoardsProblems, ownBoardFiles, seedFromTheStart, watchFolder } from '../src/persistence/testing/otherBoards.ts'
import type { BoardList } from '../src/persistence/vaultApi.ts'
import { WITHOUT_PHOTO_SPEC_TESTS } from '../src/persistence/testing/otherBoardsShape.ts'
import type { OtherBoardsPlace } from '../src/persistence/testing/otherBoardsShape.ts'
import { waitForSaveLabel } from './helpers.ts'
import { startFastVaultServer } from './fastVaultServer.ts'
import { claimWorkerCache } from './vaultCaches.ts'
import type { VaultCache } from './vaultCaches.ts'

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const READY_TIMEOUT_MS = 45_000
const STOP_TIMEOUT_MS = 10_000

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function getFreePort(): Promise<number> {
  const srv = net.createServer()
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (srv.address() as AddressInfo).port
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

function canConnectTcp(host: string, port: number, timeoutMs = 300): Promise<boolean> {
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
    if (!(await canConnectTcp('127.0.0.1', port, 200))) return
    await delay(100)
  }
}

function npmSpawnSpec(vaultArgs: readonly string[]): { command: string; args: string[]; shell: boolean } {
  const npmArgs = ['run', 'vault', '--', ...vaultArgs]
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
    /* already exited */
  }
}

function forceKillTree(child: ChildProcessWithoutNullStreams, folder: string): void {
  for (const pid of readRunningPids(folder)) killPidQuietly(pid, 'SIGKILL')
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

/**
 * A Vite cache folder of this worker's own for a Yuriful server a test starts (`e2e/vaultCaches.ts`):
 * start the server with `env`, and `release()` once it has stopped for good.
 */
export function claimVaultCache(): VaultCache {
  return claimWorkerCache(test.info().parallelIndex)
}

interface SpawnedHandle {
  child: ChildProcessWithoutNullStreams
  readyLine: string
  exitPromise: Promise<void>
  isExited: () => boolean
}

async function spawnAndAwaitReady(folder: string, port: number, extraArgs: readonly string[], env: NodeJS.ProcessEnv): Promise<SpawnedHandle> {
  const spec = npmSpawnSpec([folder, '--port', String(port), ...extraArgs])
  const child = spawn(spec.command, spec.args, {
    cwd: REPO_ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: spec.shell,
    detached: process.platform !== 'win32',
    windowsHide: true,
  })

  let stdoutAll = ''
  let stderrAll = ''
  let lineBuf = ''
  let exited = false
  const exitPromise = new Promise<void>((resolve) => {
    child.once('exit', () => {
      exited = true
      resolve()
    })
  })

  const expectedAddress = `http://127.0.0.1:${port}`
  const folderName = path.basename(folder)
  const readyLine = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for vault ready line (${expectedAddress}, ${folderName}).\nstdout:\n${stdoutAll}\nstderr:\n${stderrAll}`,
        ),
      )
    }, READY_TIMEOUT_MS)

    const onLine = (line: string) => {
      if (line.includes(expectedAddress)) {
        clearTimeout(timer)
        resolve(line)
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

    void exitPromise.then(() => {
      if (lineBuf.length > 0) {
        const last = lineBuf
        lineBuf = ''
        onLine(last)
      }
      clearTimeout(timer)
      reject(new Error(`Vault process exited before ready.\nstdout:\n${stdoutAll}\nstderr:\n${stderrAll}`))
    })
  }).catch(async (err) => {
    forceKillTree(child, folder)
    await Promise.race([exitPromise, delay(3_000)])
    await waitForPortClosed(port)
    throw err
  })

  return { child, readyLine, exitPromise, isExited: () => exited }
}

export interface VaultProcessOptions {
  /** Vault folder's own name (basename shown in header as `<folder>`). */
  folderName?: string
  /** Optional `--device <name>` argument. */
  device?: string
  /** Optional `--init` flag. */
  init?: boolean
  /** Optional board file written to `boards/<fileName>` before starting the server. */
  seedBoardFile?: { fileName: string; text: string }
  /** Optional files written to `assets/<fileName>` before starting the server. */
  seedAssets?: Record<string, Buffer>
}

export interface VaultProcess {
  readonly folder: string
  readonly folderName: string
  readonly port: number
  readonly url: string
  readonly readyLine: string
  /** Ends the running vault process normally, falling back to force-kill if it stalls. */
  stop(): Promise<void>
  /** Hard-kills the running vault process and its children, leaving `running.json`. */
  kill(): Promise<void>
  /** Restarts the vault process on the exact same folder and port. */
  restart(): Promise<void>
  /** Kills any running process and removes the temporary folder. Safe to call in `finally`. */
  cleanup(): Promise<void>
}

/**
 * Step 3-0 of the Slice 3 plan: the place of the two other boards when this test runs in the second
 * shape (a project of playwright.config.ts carries it as `metadata.otherBoards`), or null.
 */
function otherBoardsPlaceOfThisTest(): OtherBoardsPlace | null {
  const place = (test.info().project.metadata as { otherBoards?: unknown } | undefined)?.otherBoards
  return place === 'after' || place === 'before' ? place : null
}

/**
 * The second shape: the two other boards of `src/persistence/testing/otherBoards.ts` go into the folder
 * from the start (step 3a): once Yuriful has opened it, before the test opens a page, and `check` says
 * what touched them.
 */
function otherBoardsFor(folder: string): { seed(): void; check(): string[] } {
  const place = otherBoardsPlaceOfThisTest()
  if (place === null) return { seed() {}, check: () => [] }
  // A test that lists every file in assets/ gets board A without its photo (WITHOUT_PHOTO_WHY).
  const photo = !WITHOUT_PHOTO_SPEC_TESTS.some((t) => t.test(test.info().title))
  watchFolder(folder)
  return {
    seed: () => void seedFromTheStart(folder, place, photo),
    check: () => otherBoardsProblems(folder),
  }
}

/**
 * Step 3a: which board a browser test means. Until boards have addresses (step 3c) the tab opens the
 * first board file in name order; in the second shape that would be one of the two other boards when
 * they sort before the test's own, or when the test's folder has no board of its own yet. So in the
 * second shape the list the tab is given (`GET /api/boards`) leaves out the two other boards: the
 * tab opens the test's own board, or a new one, as in the first shape. Every request still reaches
 * the real server, which holds all the boards, and the end of the test checks the two were left alone.
 * Nothing is changed in the first shape. Call it on every context a test opens a vault's page in.
 */
export async function ownBoardsOnly(context: BrowserContext): Promise<void> {
  if (otherBoardsPlaceOfThisTest() === null) return
  await context.route(
    (url) => url.pathname === '/api/boards',
    async (route) => {
      // Playwright makes this request itself, from the test's process, over connections it keeps open
      // between requests. The vault's server closes a connection left idle for about 6 seconds (Node's
      // keep-alive of 5 seconds, plus its 1-second margin). A list request sent just as that happens,
      // or while this process is too busy to have noticed the close, goes out on the closed connection
      // and fails with `read ECONNRESET`: a browser would quietly resend it, `route.fetch()` does not.
      // The reload of the image test in vaultCannotWrite.spec.ts asks for the list about 5.8 seconds
      // after the page's first request when run alone, so under the whole suite's load it met that moment.
      // `Connection: close` has the server close each of these connections after its answer, so none
      // is kept to be reused. Only this request changes; the browser's own requests are left as they are.
      const response = await route.fetch({ headers: { ...route.request().headers(), connection: 'close' } })
      let list: BoardList | null = null
      try {
        list = (await response.json()) as BoardList
      } catch {
        /* not a list: passed on as it came */
      }
      if (!response.ok() || !list || !Array.isArray(list.boards)) return route.fulfill({ response })
      await route.fulfill({ response, json: { ...list, boards: list.boards.filter((r) => !isOtherBoardFile(r.file)) } })
    },
  )
}

/**
 * Loads a board the test put in the folder before Yuriful started, once, as a request of its own. Until
 * step 3a, starting Yuriful recorded the folder's one board in this computer's history; since then a
 * board is recorded when it is first opened, so that boards this computer never opens get nothing. This
 * request leaves the folder as starting it used to, so a test that compares the folder before and after
 * its page loads still sees whatever the page writes, and only that.
 */
async function openSeededBoard(folder: string, port: number, file: string): Promise<void> {
  const local = path.join(folder, '.yuriful', 'local')
  const device = fs.readdirSync(local).find((n) => fs.existsSync(path.join(local, n, 'token')))
  if (device === undefined) throw new Error(`No token under ${local}.`)
  const token = fs.readFileSync(path.join(local, device, 'token'), 'utf8').trim()
  const res = await fetch(`http://127.0.0.1:${port}/api/boards/${encodeURIComponent(file)}`, { headers: { Authorization: `Bearer ${token}` } })
  if (!res.ok) throw new Error(`Loading ${file} once after the start answered ${res.status}.`)
  await res.arrayBuffer()
}

export async function startVaultProcess(opts: VaultProcessOptions = {}): Promise<VaultProcess> {
  const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-e2e-vault-'))
  const folderName = opts.folderName ?? 'Studio Vault'
  const folder = path.join(parentDir, folderName)
  const extraArgs: string[] = []
  if (opts.device) extraArgs.push('--device', opts.device)
  if (opts.init) extraArgs.push('--init')

  if (opts.seedBoardFile || opts.seedAssets) {
    fs.mkdirSync(path.join(folder, 'boards'), { recursive: true })
    fs.mkdirSync(path.join(folder, 'assets'), { recursive: true })
  }
  if (opts.seedBoardFile) {
    fs.writeFileSync(path.join(folder, 'boards', opts.seedBoardFile.fileName), opts.seedBoardFile.text, 'utf8')
  }
  if (opts.seedAssets) {
    for (const [name, bytes] of Object.entries(opts.seedAssets)) {
      fs.writeFileSync(path.join(folder, 'assets', name), bytes)
    }
  }

  const others = otherBoardsFor(folder)
  // Keep actual process behaviour for startup, shutdown, restart and command options.
  if (!opts.init && opts.device === undefined && !test.info().tags.includes('@vault-process') && process.env.YURIFUL_E2E_VAULT_MODE !== 'process') {
    let server: Awaited<ReturnType<typeof startFastVaultServer>> | undefined
    const remove = () => fs.rmSync(parentDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    try {
      server = await startFastVaultServer(folder, test.info().project.use.baseURL!)
      if (opts.seedBoardFile) await openSeededBoard(folder, server.port, opts.seedBoardFile.fileName)
      others.seed()
    } catch (error) {
      await server?.close()
      remove()
      throw error
    }
    const { port, close } = server
    const url = 'http://127.0.0.1:' + port
    const requireProcess = async (): Promise<void> => { throw new Error('Tag this test @vault-process to exercise the command lifecycle') }
    return {
      folder, folderName, port, url,
      get readyLine(): string { throw new Error('Tag this test @vault-process to read the command output') },
      stop: requireProcess, kill: requireProcess, restart: requireProcess,
      async cleanup() {
        try {
          await close()
          expect(others.check(), 'the two other boards in the folder were touched').toEqual([])
        } finally {
          remove()
        }
      },
    }
  }

  const port = await getFreePort()
  const cache = claimVaultCache()
  let current: SpawnedHandle | null = null
  try {
    current = await spawnAndAwaitReady(folder, port, extraArgs, cache.env)
    if (opts.seedBoardFile) await openSeededBoard(folder, port, opts.seedBoardFile.fileName)
    others.seed()
  } catch (err) {
    // A server that started is left running here, as before; its folder stays its own.
    if (!current) cache.release()
    try {
      fs.rmSync(parentDir, { recursive: true, force: true })
    } catch {
      /* best-effort cleanup */
    }
    throw err
  }

  let lastReadyLine = current.readyLine

  const killCurrent = async (): Promise<void> => {
    const h = current
    current = null
    if (h) {
      if (!h.isExited()) {
        forceKillTree(h.child, folder)
        await Promise.race([h.exitPromise, delay(5_000)])
      } else {
        for (const pid of readRunningPids(folder)) killPidQuietly(pid, 'SIGKILL')
      }
    }
    await waitForPortClosed(port)
  }

  const stopCurrent = async (): Promise<void> => {
    const h = current
    if (!h) {
      await waitForPortClosed(port)
      return
    }
    if (!h.isExited()) {
      if (process.platform === 'win32') {
        // Per "Settled while 2c's tests were written" (Stopping Yuriful from a program):
        // byte 3 (\x03) on non-TTY stdin stops Yuriful cleanly (EOF alone does not).
        try {
          h.child.stdin.write('\x03')
        } catch {
          /* ignore */
        }
      } else {
        for (const pid of readRunningPids(folder)) killPidQuietly(pid, 'SIGINT')
        if (h.child.pid !== undefined) killPidQuietly(-h.child.pid, 'SIGINT')
      }
      await Promise.race([h.exitPromise, delay(STOP_TIMEOUT_MS)])
    }
    await killCurrent()
  }

  return {
    folder,
    folderName,
    port,
    url: `http://127.0.0.1:${port}`,
    get readyLine() {
      return lastReadyLine
    },
    stop: stopCurrent,
    kill: killCurrent,
    async restart() {
      if (current && !current.isExited()) {
        throw new Error('Vault process is already running; stop or kill it before restarting.')
      }
      await waitForPortClosed(port)
      current = await spawnAndAwaitReady(folder, port, extraArgs, cache.env)
      lastReadyLine = current.readyLine
    },
    async cleanup() {
      let touched: string[]
      try {
        await killCurrent()
      } finally {
        cache.release()
        touched = others.check()
        try {
          fs.rmSync(parentDir, { recursive: true, force: true })
        } catch {
          /* best-effort temp cleanup */
        }
      }
      expect(touched, 'the two other boards in the folder were touched').toEqual([])
    },
  }
}

// ---- Reading the vault folder on disk -----------------------------------------------------------

/** The test's own board files, in name order: every board file but the two other boards of the second shape (step 3a). */
export function listVaultBoardFiles(folder: string): string[] {
  return ownBoardFiles(folder)
}

export function listVaultAssets(folder: string): string[] {
  const dir = path.join(folder, 'assets')
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((name) => !name.startsWith('.'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export interface VaultBoardOnDisk {
  fileName: string
  filePath: string
  text: string
  bytes: Buffer
  parsed: Extract<ReadBoardFile, { ok: true }>
}

export function readVaultBoard(folder: string): VaultBoardOnDisk | null {
  const first = listVaultBoardFiles(folder)[0]
  if (!first) return null
  const filePath = path.join(folder, 'boards', first)
  const bytes = fs.readFileSync(filePath)
  const text = bytes.toString('utf8')
  const parsed = readBoardFile(text)
  if (!parsed.ok) {
    throw new Error(`Expected valid board file at ${filePath}, got ${parsed.reason}: ${parsed.detail}`)
  }
  return { fileName: first, filePath, text, bytes, parsed }
}

/** Deterministic snapshot of every `.jsonl` history file (excluding `.board.jsonl`) under `.yuriful/local/`. */
export function snapshotVaultHistory(folder: string): string {
  const localRoot = path.join(folder, '.yuriful', 'local')
  if (!fs.existsSync(localRoot)) return '[]'
  const files: Array<[string, string]> = []
  const walk = (dir: string, rel: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(full, childRel)
      else if (entry.isFile() && entry.name.endsWith('.jsonl') && !entry.name.endsWith('.board.jsonl')) {
        files.push([childRel, fs.readFileSync(full).toString('base64')])
      }
    }
  }
  walk(localRoot, '')
  return JSON.stringify(files)
}

// ---- Reading header save status & detail --------------------------------------------------------

export const headerSaveStatus = (page: Page) => page.locator('.save-status')

/**
 * Combines the header's visible save label and its detail (`title` attribute on `.save-status`),
 * per "Settled while 2c's tests were written" (Where the header's words are).
 */
export async function headerSaveFull(page: Page): Promise<string> {
  const loc = headerSaveStatus(page)
  const [text, title] = await Promise.all([loc.textContent(), loc.getAttribute('title')])
  return [text ?? '', title ?? ''].filter((s) => s.length > 0).join('\n')
}

export async function waitVaultSaved(page: Page, folderName: string, timeout = 15_000): Promise<void> {
  await waitForSaveLabel(page, `Saved to ${folderName}`, timeout)
}

// ---- Opening the test's own board (Slice 3, step 3c, point 9) -----------------------------------

/**
 * The address of the test's own board: the first of its board files in name order (the one a tab
 * opened before boards had addresses). Since step 3c, `/` in a folder that has a board shows the list
 * unless this browser opened a board there before (B2). A folder with no board is opened at `/`, which
 * goes to `/new`, where the new board's name is selected and ready to type (B4, S1).
 */
export function boardAddress(vault: VaultProcess): string {
  const own = listVaultBoardFiles(vault.folder)[0]
  return `${vault.url}${own === undefined ? '/' : addressOf(own)}`
}

/**
 * Opens the test's own board at `boardAddress(vault)`. In a folder with no board the page opens a new
 * board with its name selected (S1), so a key pressed next would go into the name: the name is left
 * first, with Escape, as a person would, which changes nothing and writes nothing (S5). Where the page
 * opens something else there (a board the first copy brought, one that cannot be edited), it is left
 * as it opened; a folder that has a board is only opened.
 */
export async function openBoardAddress(page: Page, vault: VaultProcess, options?: Parameters<Page['goto']>[1]): Promise<void> {
  const noBoard = listVaultBoardFiles(vault.folder).length === 0
  await page.goto(boardAddress(vault), options)
  if (noBoard) await leaveNewBoardName(page)
}

/** S5: once the board has opened, leaves the selected name of a new board with Escape; on any other board, does nothing. */
export async function leaveNewBoardName(page: Page): Promise<void> {
  const status = headerSaveStatus(page)
  await expect(status).toBeVisible({ timeout: READY_TIMEOUT_MS })
  await expect(status).not.toContainText('Loading', { timeout: READY_TIMEOUT_MS })
  if (!((await status.textContent()) ?? '').includes('Not saved yet')) return
  const name = page.getByRole('textbox', { name: 'Board title', exact: true })
  await expect(name).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(name).not.toBeFocused()
}
