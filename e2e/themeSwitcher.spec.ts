import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { editHasFocus, quickBoardSaves, snapshotIdb, undoButton, waitSaved } from './helpers.ts'

test.beforeEach(quickBoardSaves)

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const themeAttr = (page: Page) => page.evaluate(() => document.documentElement.dataset.studioTheme ?? null)

test('Studio follows system light/dark, supports the manual toggle, and never dirties the board', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await expect.poll(() => themeAttr(page)).toBe('studio-dock')

  // Live OS preference switch in Auto mode.
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => themeAttr(page)).toBe('nocturne')

  // One-click header toggle locks Light and survives reload.
  await button(page, 'Switch to light mode').click()
  await expect.poll(() => themeAttr(page)).toBe('studio-dock')
  await page.reload()
  await expect.poll(() => themeAttr(page)).toBe('studio-dock')

  // Switching themes never writes the board or adds an undo step.
  await expect(undoButton(page)).toBeDisabled()
  expect(await snapshotIdb(page)).toEqual({ doc: 'null', updatedAt: null, assets: {} })

  // Other iterations remain accessible in Theme and Current restores the baseline attribute.
  await button(page, 'Theme').click()
  await button(page, 'Current').click()
  await expect.poll(() => themeAttr(page)).toBeNull()
})

test('Light/Dark toggle preserves a saved board appearance and does not interrupt typing', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Appearance').click()
  await button(page, 'Warm paper').click()
  await page.keyboard.press('Escape')
  await waitSaved(page)

  await page.keyboard.press('t')
  await page.mouse.click(260, 220)
  await expect.poll(() => editHasFocus(page)).toBe(true)
  await page.keyboard.type('Still typing')

  await button(page, 'Switch to dark mode').click()
  await expect.poll(() => themeAttr(page)).toBe('nocturne')
  await expect.poll(() => editHasFocus(page)).toBe(true)
  await expect(page.locator('.workspace')).toHaveCSS('background-color', 'rgb(243, 233, 214)')
})
