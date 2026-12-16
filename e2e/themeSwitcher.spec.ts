import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { editHasFocus, quickBoardSaves, snapshotIdb, undoButton, waitSaved } from './helpers.ts'
import { withBoardsVault, waitForListReady } from './boardPages.ts'

test.beforeEach(quickBoardSaves)

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const workspace = (page: Page) => page.locator('.workspace')
const themeAttr = (page: Page) => page.evaluate(() => document.documentElement.dataset.studioTheme ?? null)

test('switch through all studio themes live without dirtying the board, persist across reload, and support keyboard nav', async ({ page }) => {
  await page.goto('/')
  await expect.poll(() => themeAttr(page)).toBeNull()
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(241, 243, 248)')
  await expect(workspace(page)).toHaveAttribute('data-board-pattern', 'dots')

  const trigger = button(page, 'Theme')
  await trigger.click()
  const panel = page.getByRole('region', { name: 'Theme' })
  await expect(panel).toBeVisible()
  await expect(button(page, 'Current')).toHaveAttribute('aria-pressed', 'true')

  const expected = [
    { name: 'Light Table', id: 'light-table', bg: 'rgb(234, 236, 239)', pattern: 'dots' },
    { name: 'Darkroom', id: 'darkroom', bg: 'rgb(23, 26, 30)', pattern: 'dots' },
    { name: 'Drafting', id: 'drafting', bg: 'rgb(231, 236, 232)', pattern: 'grid' },
    { name: 'Folio', id: 'folio', bg: 'rgb(236, 234, 229)', pattern: 'dots' },
  ] as const

  for (const item of expected) {
    await button(page, item.name).click()
    await expect(panel).toBeVisible()
    await expect(button(page, item.name)).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => themeAttr(page)).toBe(item.id)
    await expect(workspace(page)).toHaveCSS('background-color', item.bg)
    await expect(workspace(page)).toHaveAttribute('data-board-pattern', item.pattern)
    // Paper shadow invariant: never 'none'.
    const paperShadow = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper-shadow').trim())
    expect(paperShadow).not.toBe('')
    expect(paperShadow).not.toBe('none')
  }

  // Switching studio themes never writes or dirties the board or adds an undo step.
  await expect(undoButton(page)).toBeDisabled()
  expect(await snapshotIdb(page)).toEqual({ doc: 'null', updatedAt: null, assets: {} })

  // Step buttons cycle cleanly (Folio -> Current -> Light Table).
  await button(page, 'Next theme').click()
  await expect.poll(() => themeAttr(page)).toBeNull()
  await button(page, 'Previous theme').click()
  await expect.poll(() => themeAttr(page)).toBe('folio')
  await button(page, 'Previous theme').click()
  await expect.poll(() => themeAttr(page)).toBe('drafting')

  // Arrow keys move focus across options; Escape closes and returns focus to trigger.
  await button(page, 'Drafting').focus()
  await page.keyboard.press('ArrowDown')
  await expect(button(page, 'Folio')).toBeFocused()
  await page.keyboard.press('Home')
  await expect(button(page, 'Current')).toBeFocused()
  await page.keyboard.press('End')
  await expect(button(page, 'Folio')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeFocused()

  // Persists across reload, and Escape closes the popover even after mouse-only clicks.
  await page.reload()
  await expect.poll(() => themeAttr(page)).toBe('drafting')
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(231, 236, 232)')
  await expect(workspace(page)).toHaveAttribute('data-board-pattern', 'grid')
  await trigger.click()
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('studio theme preserves a saved board appearance and does not interrupt an active text edit', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Appearance').click()
  await button(page, 'Warm paper').click()
  await page.keyboard.press('Escape')
  await waitSaved(page)

  // Start editing text, then switch studio theme: caret stays active and board appearance stays Warm paper.
  await page.keyboard.press('t')
  await page.mouse.click(260, 220)
  await expect.poll(() => editHasFocus(page)).toBe(true)
  await page.keyboard.type('Still typing')

  await button(page, 'Theme').click()
  await button(page, 'Darkroom').click()
  await expect.poll(() => themeAttr(page)).toBe('darkroom')
  await expect.poll(() => editHasFocus(page)).toBe(true)
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(243, 233, 214)')
  await expect(workspace(page)).toHaveAttribute('data-board-pattern', 'none')
  await expect(page.locator('.header')).toHaveCSS('background-color', 'rgb(32, 36, 42)')
})

test('Theme switcher is available on the Boards list and updates /boards live', async ({ browser }, testInfo) => {
  await withBoardsVault(
    browser,
    { boards: [{ fileName: 'studio.yuriful', id: 'board-studio', title: 'Album Moods' }], quickSaves: testInfo },
    async ({ vault, page, errors }) => {
      await page.goto(`${vault.url}/boards`)
      await waitForListReady(page)
      const trigger = button(page, 'Theme')
      await expect(trigger).toBeVisible()
      await trigger.click()
      await button(page, 'Folio').click()
      await expect.poll(() => themeAttr(page)).toBe('folio')
      await expect(page.locator('.header')).toHaveCSS('background-color', 'rgb(250, 249, 247)')
      await button(page, 'Darkroom').click()
      await expect.poll(() => themeAttr(page)).toBe('darkroom')
      await expect(page.locator('.header')).toHaveCSS('background-color', 'rgb(32, 36, 42)')
      expect(errors).toEqual([])
    },
  )
})
