/**
 * Helpers for Slice 3d ("the menu in the header", docs/agent-canvas-slice-3-plan.md:
 * rules B16 to B18 and "Settled before the tests of 3d were written", points 1 to 7).
 *
 * Locates the button, the menu, and every item strictly by role and accessible name, without
 * touching `e2e/boardPages.ts` or `e2e/vaultProcess.ts`.
 */
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { readBoardFile } from '../src/model/boardFile.ts'
import type { ReadBoardFile } from '../src/model/boardFile.ts'

/** Cross-platform modifier for opening a link in a new tab: Control on Windows/Linux, Meta on macOS. */
export const OPEN_IN_NEW_TAB_MODIFIER = 'ControlOrMeta' as const

// ---- Role & name locators (points 1, 3, and 5) --------------------------------------------------

export const boardsButton = (page: Page): Locator => page.getByRole('button', { name: 'Boards', exact: true })
export const boardsMenu = (page: Page): Locator => page.getByRole('menu', { name: 'Boards', exact: true })
export const boardsMenuItems = (page: Page): Locator => boardsMenu(page).getByRole('menuitem')
export const boardsMenuItem = (page: Page, name: string): Locator => boardsMenu(page).getByRole('menuitem', { name, exact: true })
export const newBoardMenuItem = (page: Page): Locator => boardsMenuItem(page, 'New board')
export const allBoardsMenuItem = (page: Page): Locator => boardsMenuItem(page, 'All boards')

// ---- Opening, closing, and reading menu state ---------------------------------------------------

/** Opens the header's Boards menu by clicking its button and waits for the menu to appear. */
export async function openBoardsMenuByClick(page: Page): Promise<Locator> {
  const button = boardsButton(page)
  await button.click()
  const menu = boardsMenu(page)
  await expect(menu).toBeVisible()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  return menu
}

/** Focuses the Boards button, opens the menu with Enter or Space, and waits for it to appear. */
export async function openBoardsMenuByKey(page: Page, key: 'Enter' | 'Space'): Promise<Locator> {
  const button = boardsButton(page)
  await button.focus()
  await expect(button).toBeFocused()
  await page.keyboard.press(key)
  const menu = boardsMenu(page)
  await expect(menu).toBeVisible()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  return menu
}

/** Asserts that the Boards menu is closed and the button's `aria-expanded` reflects it. */
export async function expectMenuClosed(page: Page): Promise<void> {
  await expect(boardsMenu(page)).toHaveCount(0)
  await expect(boardsButton(page)).toHaveAttribute('aria-expanded', 'false')
}

// ---- Vault helpers for multi-board folders & recording shapes -----------------------------------

/** Whether the current test runs in the recording's second shape (two other boards in the folder). */
export function isOtherBoardsShape(): boolean {
  const info = test.info()
  const place =
    info.annotations.find((a) => a.type === 'otherBoards')?.description ??
    (info.project.metadata as { otherBoards?: unknown } | undefined)?.otherBoards
  return place === 'after' || place === 'before'
}

/**
 * In the recording's second shape, `ownBoardsOnly` installs a `context.route` on `/api/boards`
 * whose `route.fetch()` has no try/catch and throws when the vault server is stopped. While a test
 * stops Yuriful, wrapping `/api/boards` on `page.route` lets the fetch genuinely hit the stopped
 * port and turns the connection refusal into `route.abort('connectionrefused')`, without modifying
 * `e2e/vaultProcess.ts`. In the first shape no route is installed at all.
 */
export async function routeOwnBoardsWhileStopped(page: Page): Promise<() => Promise<void>> {
  if (!isOtherBoardsShape()) return async () => {}
  const matcher = (url: URL) => url.pathname === '/api/boards'
  const handler = async (route: Route) => {
    try {
      const response = await route.fetch()
      await route.fulfill({ response })
    } catch {
      await route.abort('connectionrefused')
    }
  }
  await page.route(matcher, handler)
  return async () => {
    await page.unroute(matcher, handler)
  }
}

/** Reads and parses a named board file in `boards/`, or returns null when it does not exist. */
export function readBoardOnDisk(folder: string, fileName: string): Extract<ReadBoardFile, { ok: true }> | null {
  const filePath = path.join(folder, 'boards', fileName)
  if (!fs.existsSync(filePath)) return null
  const parsed = readBoardFile(fs.readFileSync(filePath, 'utf8'))
  if (!parsed.ok) throw new Error(`Expected valid board file at ${filePath}, got ${parsed.reason}: ${parsed.detail}`)
  return parsed
}
