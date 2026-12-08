/**
 * Shared helpers for Slice 3c-1 real-browser tests (`e2e/boardAddresses.spec.ts` and
 * `e2e/boardList.spec.ts`, docs/agent-canvas-slice-3-plan.md: rules B1 to B15 and points 2 to 7).
 *
 * Reuses `e2e/vaultProcess.ts` without modifying it, and applies `ownBoardsOnly` on every vault
 * browser context so every test works in all three recording shapes.
 */
import { expect } from '@playwright/test'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { BOARD_FILE_FORMAT, writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { ActionAnswer, VaultAnswer } from '../src/persistence/vaultApi.ts'
import { APP_READY_MS, sceneToPage, undoButton } from './helpers.ts'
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
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  if (initScript) await context.addInitScript(initScript)
  await ownBoardsOnly(context)
  return context
}

/** Runs `run` with a fresh vault server, an isolated context (`ownBoardsOnly`), one page, and pageerror capture. */
export async function withBoardsVault(
  browser: Browser,
  opts: BoardsVaultOptions,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page; errors: string[] }) => Promise<void>,
): Promise<void> {
  const vault = await startBoardsVault(opts)
  const context = await newVaultContext(browser)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await run({ vault, context, page, errors })
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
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

/** Renames a board through `POST /api/boards/<file>/rename` `{ title }` outside any open browser tab. */
export async function renameBoardViaApi(vault: VaultProcess, file: string, title: string): Promise<string> {
  const token = readVaultToken(vault.folder)
  const res = await fetch(`${vault.url}/api/boards/${encodeURIComponent(file)}/rename`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  })
  const answer = (await res.json()) as ActionAnswer
  if (!res.ok || !answer.ok) {
    throw new Error(`POST /api/boards/${file}/rename failed (${res.status}): ${JSON.stringify(answer)}`)
  }
  return answer.file
}

/** Moves a board into this computer's bin through `POST /api/boards/<file>/delete` outside any open tab. */
export async function deleteBoardViaApi(vault: VaultProcess, file: string): Promise<string> {
  const token = readVaultToken(vault.folder)
  const res = await fetch(`${vault.url}/api/boards/${encodeURIComponent(file)}/delete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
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
