/**
 * Shared helpers for Slice 3c-1 real-browser tests (`e2e/boardAddresses.spec.ts` and
 * `e2e/boardList.spec.ts`, docs/agent-canvas-slice-3-plan.md: rules B1 to B15 and points 2 to 7).
 *
 * Reuses `e2e/vaultProcess.ts` without modifying it, and applies `ownBoardsOnly` on every vault
 * browser context so every test works in all three recording shapes.
 */
import { expect } from '@playwright/test'
import type { Browser, BrowserContext, Locator, Page, TestInfo } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BOARD_FILE_FORMAT, readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import type { ReadBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import type { ActionAnswer, VaultAnswer } from '../src/persistence/vaultApi.ts'
import { APP_READY_MS, quickBoardSaves, sceneToPage, undoButton } from './helpers.ts'
import { acquireWarmedContext, withWarmedContext } from './fixtures.ts'
import { ownBoardsOnly, startVaultProcess } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const UNIT = { zoom: 1, panX: 0, panY: 0 }

export type SeedBoardSpec =
  | {
      kind?: 'ok'
      fileName: string
      id: string
      title: string
      note?: string
      mtimeMs?: number
      savedBy?: string
    }
  | {
      kind: 'unreadable'
      fileName: string
      mtimeMs?: number
    }
  | {
      kind: 'newer'
      fileName: string
      id?: string
      title?: string
      mtimeMs?: number
    }

/** Writes one board file into `boards/` and optionally sets its modification time. */
export function writeSeedBoard(folder: string, spec: SeedBoardSpec): string {
  const boardsDir = path.join(folder, 'boards')
  fs.mkdirSync(boardsDir, { recursive: true })
  const filePath = path.join(boardsDir, spec.fileName)

  let text: string
  if (spec.kind === 'unreadable') {
    text = 'not a valid yuriful board file {{{{\n'
  } else if (spec.kind === 'newer') {
    const board: BoardState = {
      title: spec.title ?? 'Future board',
      frames: [],
      objects: [
        {
          type: 'text',
          id: 'txt-newer',
          left: 100,
          top: 100,
          angle: 0,
          text: 'Saved by a newer Yuriful',
          fontSize: 20,
          width: 240,
        },
      ],
    }
    const base = writeBoardFile(board, { id: spec.id ?? 'board-newer', savedBy: 'future-device' })
    if (base === null) throw new Error(`Failed to serialize newer board ${spec.fileName}`)
    const newline = base.indexOf('\n')
    const head = JSON.parse(base.slice(0, newline)) as Record<string, unknown>
    head.format = BOARD_FILE_FORMAT + 1
    text = `${JSON.stringify(head)}${base.slice(newline)}`
  } else {
    const board: BoardState = {
      title: spec.title,
      frames: [],
      objects: spec.note
        ? [
            {
              type: 'text',
              id: `txt-${spec.id}`,
              left: 140,
              top: 160,
              angle: 0,
              text: spec.note,
              fontSize: 20,
              width: 240,
            },
          ]
        : [],
    }
    const serialized = writeBoardFile(board, { id: spec.id, savedBy: spec.savedBy ?? 'test-seed' })
    if (serialized === null) throw new Error(`Failed to serialize board ${spec.fileName}`)
    text = serialized
  }

  fs.writeFileSync(filePath, text, 'utf8')
  if (spec.mtimeMs !== undefined) {
    const sec = spec.mtimeMs / 1000
    fs.utimesSync(filePath, sec, sec)
  }
  return filePath
}

export interface BoardsVaultOptions {
  folderName?: string
  boards?: readonly SeedBoardSpec[]
  quickSaves?: TestInfo
}

/** Starts a vault process on a temporary folder and populates `boards/` before any browser tab opens it. */
export async function startBoardsVault(opts: BoardsVaultOptions = {}): Promise<VaultProcess> {
  const vault = await startVaultProcess({ folderName: opts.folderName ?? 'Yuriful' })
  try {
    for (const spec of opts.boards ?? []) writeSeedBoard(vault.folder, spec)
    return vault
  } catch (err) {
    await vault.cleanup()
    throw err
  }
}

/** Creates an isolated browser context configured with `ownBoardsOnly` for the recording's three shapes. */
export async function newVaultContext(browser: Browser, initScript?: () => void): Promise<BrowserContext> {
  if (initScript) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    await context.addInitScript(initScript)
    await ownBoardsOnly(context)
    return context
  }
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  try {
    await ownBoardsOnly(context)
    return context
  } catch (err) {
    await context.close().catch(() => {})
    throw err
  }
}

/** Runs `run` with a fresh vault server, an isolated context (`ownBoardsOnly`), one page, and pageerror capture. */
export async function withBoardsVault(
  browser: Browser,
  opts: BoardsVaultOptions,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page; errors: string[] }) => Promise<void>,
): Promise<void> {
  const vault = await startBoardsVault(opts)
  try {
    await withWarmedContext(browser, async (context) => {
      await ownBoardsOnly(context)
      const page = await context.newPage()
      if (opts.quickSaves) await quickBoardSaves({ page }, opts.quickSaves)
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await run({ vault, context, page, errors })
    })
  } finally {
    await vault.cleanup()
  }
}

// ---- Vault API helpers (token, vault key, external rename/delete) ------------------------------

export function readVaultToken(folder: string): string {
  const local = path.join(folder, '.yuriful', 'local')
  const device = fs.readdirSync(local).find((n) => fs.existsSync(path.join(local, n, 'token')))
  if (device === undefined) throw new Error(`No vault token found under ${local}.`)
  return fs.readFileSync(path.join(local, device, 'token'), 'utf8').trim()
}

export async function fetchVaultKey(vault: VaultProcess): Promise<string> {
  const token = readVaultToken(vault.folder)
  const res = await fetch(`${vault.url}/api/vault`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`GET /api/vault answered ${res.status}.`)
  const info = (await res.json()) as VaultAnswer
  if (typeof info.vault !== 'string' || info.vault === '') throw new Error('GET /api/vault omitted vault key.')
  return info.vault
}

/**
 * The id the board list's row for `file` would carry if the list were read now: the board's id when
 * the file reads as a board of this format, null otherwise. The helpers below that act on a board
 * send it unless they are given one.
 */
export function listedBoardId(folder: string, file: string): string | null {
  try {
    const read = readBoardFile(fs.readFileSync(path.join(folder, 'boards', file), 'utf8'))
    return read.ok ? read.meta.id : null
  } catch {
    return null
  }
}

/** Renames a board through `POST /api/boards/<file>/rename` `{ id, title }` outside any open browser tab. */
export async function renameBoardViaApi(vault: VaultProcess, file: string, title: string, id: string | null = listedBoardId(vault.folder, file)): Promise<string> {
  const token = readVaultToken(vault.folder)
  const res = await fetch(`${vault.url}/api/boards/${encodeURIComponent(file)}/rename`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, title }),
  })
  const answer = (await res.json()) as ActionAnswer
  if (!res.ok || !answer.ok) {
    throw new Error(`POST /api/boards/${file}/rename failed (${res.status}): ${JSON.stringify(answer)}`)
  }
  return answer.file
}

/** Moves a board into this computer's bin through `POST /api/boards/<file>/delete` `{ id }` outside any open tab. */
export async function deleteBoardViaApi(vault: VaultProcess, file: string, id: string | null = listedBoardId(vault.folder, file)): Promise<string> {
  const token = readVaultToken(vault.folder)
  const res = await fetch(`${vault.url}/api/boards/${encodeURIComponent(file)}/delete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  })
  const answer = (await res.json()) as ActionAnswer
  if (!res.ok || !answer.ok) {
    throw new Error(`POST /api/boards/${file}/delete failed (${res.status}): ${JSON.stringify(answer)}`)
  }
  return answer.file
}

export const lastBoardStorageKey = (vaultKey: string): string => `yuriful.last.v1.${vaultKey}`
export const tabBoardStorageKey = (vaultKey: string): string => `yuriful.tab.v1.${vaultKey}`

// ---- Role & name locators (independent of list page layout or CSS classes) ---------------------

export const boardsHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Boards', exact: true })
export const boardsList = (page: Page) => page.getByRole('list', { name: 'Boards', exact: true })
export const newBoardLink = (page: Page) => page.getByRole('link', { name: 'New board', exact: true })
export const titleInput = (page: Page) => page.getByRole('textbox', { name: 'Board title', exact: true })
export const readonlyBanner = (page: Page) => page.getByTestId('readonly-banner')

// ---- Driving board & list pages ----------------------------------------------------------------

export async function waitForBoardReady(page: Page, expectedTitle?: string): Promise<void> {
  await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
  if (expectedTitle !== undefined) {
    await expect(titleInput(page)).toHaveValue(expectedTitle, { timeout: APP_READY_MS })
  }
}

export async function waitForListReady(page: Page): Promise<void> {
  await expect(boardsHeading(page)).toBeVisible({ timeout: APP_READY_MS })
}

export async function retitleBoardInPage(page: Page, title: string): Promise<void> {
  const input = titleInput(page)
  await input.fill(title)
  await input.press('Enter')
}

export async function addNoteOnCanvas(page: Page, text: string, sceneX = 200, sceneY = 220): Promise<void> {
  const at = await sceneToPage(page, UNIT)
  const pt = at(sceneX, sceneY)
  await page.keyboard.press('t')
  await page.mouse.click(pt.x, pt.y)
  const editor = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
  await expect(editor).toBeVisible()
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
}

/**
 * Navigates to an app-origin sentinel page before visiting `/` or an unknown address, so a test can
 * call `page.goBack()` afterwards and prove the intermediate address was replaced (not pushed).
 */
export async function openBeforeSentinel(page: Page, origin: string): Promise<string> {
  const url = `${origin.replace(/\/+$/, '')}/__before`
  await page.route('**/__before', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>before</title><p>before</p>' }),
  )
  await page.goto(url)
  await expect(page).toHaveURL(url)
  return url
}

export async function setPageMarker(page: Page, value: string): Promise<void> {
  await page.evaluate((marker) => {
    ;(window as unknown as { __yurifulPageMarker?: string }).__yurifulPageMarker = marker
  }, value)
}

export function getPageMarker(page: Page): Promise<string | undefined> {
  return page.evaluate(() => (window as unknown as { __yurifulPageMarker?: string }).__yurifulPageMarker)
}

/** Simulates hiding the tab and showing it again (same visibilitychange sequence as `e2e/leaveSettles.spec.ts`). */
export async function dispatchTabReturn(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    delete (document as unknown as { visibilityState?: unknown }).visibilityState
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

// ---- Slice 3c-2 helpers: list actions, Deleted boards, foot notice/alert, bin & disk checks ----

type QueryRoot = Page | Locator

/** Every row item in the "Boards" list. */
export const boardRows = (page: Page) => boardsList(page).getByRole('listitem')

/** Point 2: the row's actions button, named "Actions for <name>". */
export const rowActionsButton = (root: QueryRoot, name: string) =>
  root.getByRole('button', { name: `Actions for ${name}`, exact: true })

/** Point 2: the open actions menu (`role="menu"`). */
export const actionsMenu = (page: Page) => page.getByRole('menu')

/** Point 2: an item inside the open actions menu (`role="menuitem"`). */
export const actionMenuItem = (page: Page, name: 'Rename' | 'Duplicate' | 'Delete') =>
  actionsMenu(page).getByRole('menuitem', { name, exact: true })

/** Point 4: the in-place rename field, named "Board title". */
export const renameInput = (root: QueryRoot) => root.getByRole('textbox', { name: 'Board title', exact: true })

/** Point 6: the foot delete notice (`role="status"`). */
export const listNotice = (page: Page) => page.getByRole('status')

/** Point 6: the "Restore" button inside the foot delete notice. */
export const listNoticeRestoreButton = (page: Page) =>
  listNotice(page).getByRole('button', { name: 'Restore', exact: true })

/** Point 9: the foot refusal alert (`role="alert"`). */
export const listAlert = (page: Page) => page.getByRole('alert')

/** Point 7: the toggle button for the "Deleted boards" section. */
export const deletedBoardsButton = (page: Page) =>
  page.getByRole('button', { name: 'Deleted boards', exact: true })

/** Point 7: the open "Deleted boards" list (`role="list"`, named "Deleted boards"). */
export const deletedBoardsList = (page: Page) =>
  page.getByRole('list', { name: 'Deleted boards', exact: true })

/** Point 7: a deleted board's restore button, named "Restore <title>". */
export const deletedBoardRestoreButton = (root: QueryRoot, title: string) =>
  root.getByRole('button', { name: `Restore ${title}`, exact: true })

/** Point 10: the "board list" link inside the read-only deleted-board banner. */
export const readonlyBoardListLink = (page: Page) =>
  readonlyBanner(page).getByRole('link', { name: 'board list', exact: true })

const DAY_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** Independent local-time formatting for Deleted boards day words (`dayOf`: "today", "19 Nov", "19 Nov 2025"). */
export function expectedDayWords(atMs: number, now: Date): string {
  const d = new Date(atMs)
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return 'today'
  }
  const dayMonth = `${d.getDate()} ${DAY_MONTHS[d.getMonth()]!}`
  return d.getFullYear() === now.getFullYear() ? dayMonth : `${dayMonth} ${d.getFullYear()}`
}

/** Finds this computer's device directory under `.yuriful/local/`. */
export function readVaultDevice(folder: string): string {
  const local = path.join(folder, '.yuriful', 'local')
  const device = fs.readdirSync(local).find((n) => fs.existsSync(path.join(local, n, 'token')))
  if (device === undefined) throw new Error(`No vault device found under ${local}.`)
  return device
}

/** Path to this computer's bin directory (`.yuriful/local/<device>/bin`). */
export function vaultBinDir(folder: string): string {
  return path.join(folder, '.yuriful', 'local', readVaultDevice(folder), 'bin')
}

/** Board `.board.jsonl` entries currently in this computer's bin, sorted in code-unit order. */
export function listVaultBinBoardFiles(folder: string): string[] {
  const dir = vaultBinDir(folder)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.board.jsonl'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export interface BoardFileOnDisk {
  fileName: string
  filePath: string
  text: string
  bytes: Buffer
  parsed: Extract<ReadBoardFile, { ok: true }>
}

/** Reads and parses a named board file from `boards/`. */
export function readBoardOnDisk(folder: string, fileName: string): BoardFileOnDisk {
  const filePath = path.join(folder, 'boards', fileName)
  const bytes = fs.readFileSync(filePath)
  const text = bytes.toString('utf8')
  const parsed = readBoardFile(text)
  if (!parsed.ok) {
    throw new Error(`Expected valid board file at ${filePath}, got ${parsed.reason}: ${parsed.detail}`)
  }
  return { fileName, filePath, text, bytes, parsed }
}

/** Reads and parses a named board file from this computer's bin. */
export function readBinBoardOnDisk(folder: string, binFileName: string): BoardFileOnDisk {
  const filePath = path.join(vaultBinDir(folder), binFileName)
  const bytes = fs.readFileSync(filePath)
  const text = bytes.toString('utf8')
  const parsed = readBoardFile(text)
  if (!parsed.ok) {
    throw new Error(`Expected valid bin board file at ${filePath}, got ${parsed.reason}: ${parsed.detail}`)
  }
  return { fileName: binFileName, filePath, text, bytes, parsed }
}

/** Formats a timestamp as a bin filename prefix (`YYYY-MM-DDTHH-MM-SSZ`, UTC). */
export function formatBinTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}-${pad(d.getUTCMinutes())}-${pad(d.getUTCSeconds())}Z`
}

/** Writes a valid board entry directly into this computer's bin at a chosen UTC timestamp. */
export function seedBinEntry(
  folder: string,
  spec: { binTimeMs: number; fileName: string; id: string; title: string; note?: string },
): string {
  const binDir = vaultBinDir(folder)
  fs.mkdirSync(binDir, { recursive: true })
  const binName = `${formatBinTime(spec.binTimeMs)} ${spec.fileName}`
  const board: BoardState = {
    title: spec.title,
    frames: [],
    objects: spec.note
      ? [
          {
            type: 'text',
            id: `txt-${spec.id}`,
            left: 140,
            top: 160,
            angle: 0,
            text: spec.note,
            fontSize: 20,
            width: 240,
          },
        ]
      : [],
  }
  const text = writeBoardFile(board, { id: spec.id, savedBy: 'test-seed' })
  if (text === null) throw new Error(`Failed to serialize bin board ${spec.fileName}`)
  fs.writeFileSync(path.join(binDir, binName), text, 'utf8')
  return binName
}

/** Writes an image into `assets/` and a board referencing that image (and optional note) into `boards/`. */
export function writeSeedBoardWithImage(
  folder: string,
  spec: {
    fileName: string
    id: string
    title: string
    note?: string
    image: { id: string; name: string; bytes: Buffer; type?: string }
    mtimeMs?: number
  },
): { boardPath: string; assetFileName: string; assetPath: string; imageObjectId: string; noteObjectId: string | null } {
  const boardsDir = path.join(folder, 'boards')
  const assetsDir = path.join(folder, 'assets')
  fs.mkdirSync(boardsDir, { recursive: true })
  fs.mkdirSync(assetsDir, { recursive: true })

  const assetType = spec.image.type ?? 'image/png'
  const assetFileName = imageFileName({ id: spec.image.id, name: spec.image.name, type: assetType })
  const assetPath = path.join(assetsDir, assetFileName)
  fs.writeFileSync(assetPath, spec.image.bytes)

  const imageObjectId = `img-${spec.id}`
  const noteObjectId = spec.note ? `txt-${spec.id}` : null
  const board: BoardState = {
    title: spec.title,
    frames: [],
    objects: [
      {
        type: 'image',
        id: imageObjectId,
        left: 100,
        top: 120,
        angle: 0,
        assetId: spec.image.id,
        scaleX: 1,
        scaleY: 1,
      },
      ...(spec.note && noteObjectId
        ? [
            {
              type: 'text' as const,
              id: noteObjectId,
              left: 340,
              top: 160,
              angle: 0,
              text: spec.note,
              fontSize: 20,
              width: 240,
            },
          ]
        : []),
    ],
  }
  const text = writeBoardFile(board, { id: spec.id, savedBy: 'test-seed' })
  if (text === null) throw new Error(`Failed to serialize board with image ${spec.fileName}`)
  const boardPath = path.join(boardsDir, spec.fileName)
  fs.writeFileSync(boardPath, text, 'utf8')
  if (spec.mtimeMs !== undefined) {
    const sec = spec.mtimeMs / 1000
    fs.utimesSync(boardPath, sec, sec)
  }
  return { boardPath, assetFileName, assetPath, imageObjectId, noteObjectId }
}

/** Restores a bin entry through `POST /api/bin/<bin>/restore` outside any open browser tab. */
export async function restoreBoardViaApi(vault: VaultProcess, binEntry: string): Promise<string> {
  const token = readVaultToken(vault.folder)
  const res = await fetch(`${vault.url}/api/bin/${encodeURIComponent(binEntry)}/restore`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
  const answer = (await res.json()) as ActionAnswer
  if (!res.ok || !answer.ok) {
    throw new Error(`POST /api/bin/${binEntry}/restore failed (${res.status}): ${JSON.stringify(answer)}`)
  }
  return answer.file
}

/**
 * Makes a real directory unwritable while keeping reads working (same mechanism as
 * `e2e/vaultCannotWrite.spec.ts`): `icacls /deny` on Windows, `chmod 0o555` on POSIX.
 * Returns an idempotent restore function; always call it in `finally`.
 */
export function makeDirUnwritable(dir: string): () => void {
  let restored = false
  if (process.platform === 'win32') {
    const user = process.env.USERNAME || os.userInfo().username
    const deny = spawnSync('icacls', [dir, '/deny', `${user}:(WD,AD,WEA,WA)`], { encoding: 'utf8', windowsHide: true })
    if (deny.status !== 0) {
      throw new Error(`icacls /deny failed on ${dir} (${String(deny.status)}): ${deny.stdout}\n${deny.stderr}`)
    }
    return () => {
      if (restored) return
      restored = true
      if (!fs.existsSync(dir)) return
      const allow = spawnSync('icacls', [dir, '/remove:d', user], { encoding: 'utf8', windowsHide: true })
      if (allow.status !== 0) {
        throw new Error(`icacls /remove:d failed on ${dir} (${String(allow.status)}): ${allow.stdout}\n${allow.stderr}`)
      }
    }
  }
  const prevMode = fs.statSync(dir).mode & 0o777
  fs.chmodSync(dir, 0o555)
  return () => {
    if (restored) return
    restored = true
    if (fs.existsSync(dir)) fs.chmodSync(dir, prevMode)
  }
}

/**
 * Windows only: holds a file the way another program does (Word, a sync tool), opened for reading with
 * only reading shared, so that it can be neither written, replaced, moved nor deleted until released.
 * `holdFile` of the test kit opens through Node, which shares deleting, so a held board could still be
 * moved into the bin. Resolves once the file is held; the returned function lets go and waits for it.
 */
export async function holdFileLikeAnotherProgram(filePath: string): Promise<() => Promise<void>> {
  const script = "$f = [System.IO.File]::Open($env:YURIFUL_HOLD, 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); [void][Console]::In.ReadLine(); $f.Close()"
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, YURIFUL_HOLD: filePath },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  await new Promise<void>((resolve, reject) => {
    let out = ''
    let err = ''
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString()
      if (out.includes('held')) resolve()
    })
    child.stderr.on('data', (d: Buffer) => (err += d.toString()))
    child.once('exit', (code: number | null) => reject(new Error(`Could not hold ${filePath} (${String(code)}): ${err}`)))
  })
  let released = false
  return async () => {
    if (released) return
    released = true
    child.stdin.end('\n')
    await exited
  }
}
