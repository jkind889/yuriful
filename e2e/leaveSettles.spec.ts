/**
 * Rules L1 to L3 (2c review round) in a real browser: leaving the page does to a focused field what
 * leaving the field does. A board title, a frame's name or a font size typed and neither confirmed
 * with Enter nor left brings the leave warning like any other unsaved change, reaches the vault's
 * board file when the tab is closed, and, when the person stays, is in the field and the board once.
 */
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { SELECT_ALL, APP_READY_MS, AUTOSAVE_QUIET_MS, drag, sceneToPage, storedDoc, undoButton, waitSaved } from './helpers.ts'
import { openBoardAddress, ownBoardsOnly, readVaultBoard, startVaultProcess, waitVaultSaved } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

test.describe.configure({ mode: 'default' })

const titleField = (page: Page) => page.getByLabel('Board title')
const frameName = (page: Page) => page.getByLabel('Name', { exact: true })
const fontSize = (page: Page) => page.getByLabel('Font size')

/** A new, empty board in this browser’s own storage. */
async function openFresh(page: Page) {
  await page.goto('/')
  await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
}

async function addText(page: Page, text: string) {
  const at = await sceneToPage(page, { zoom: 1, panX: 0, panY: 0 })
  const p = at(200, 220)
  await page.keyboard.press('t')
  await page.mouse.click(p.x, p.y)
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
}

async function drawFrame(page: Page) {
  const at = await sceneToPage(page, { zoom: 1, panX: 0, panY: 0 })
  await page.keyboard.press('f')
  await drag(page, at(500, 120), at(800, 360))
  await expect(frameName(page)).toBeVisible()
}

/** Types into a field and leaves it focused: no Enter, no click elsewhere. */
async function typeAndStay(field: ReturnType<typeof titleField>, text: string) {
  await field.click()
  await field.press(SELECT_ALL)
  await field.pressSequentially(text)
  await expect(field).toBeFocused()
}

/** Closes the page through its leave warning; `stay` answers it by staying. Returns the dialogs the browser raised. */
async function closeWithWarning(page: Page, stay = false): Promise<string[]> {
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(d.type())
    void (stay ? d.dismiss() : d.accept())
  })
  await page.close({ runBeforeUnload: true })
  await expect.poll(() => dialogs.length, { timeout: 5_000 }).toBeGreaterThan(0)
  return dialogs
}

/** Lines in this computer's history of the vault's boards. */
function historyLines(folder: string): number {
  let n = 0
  const visit = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) visit(full)
      else if (e.name.endsWith('.jsonl')) n += fs.readFileSync(full, 'utf8').split('\n').filter((l) => l.trim() !== '').length
    }
  }
  visit(path.join(folder, '.yuriful', 'local'))
  return n
}

test.describe('with the browser’s own storage', () => {
  test('a typed title brings the leave warning', { tag: '@base-only' }, async ({ page }) => {
    await openFresh(page)
    await addText(page, 'Note')
    await waitSaved(page)
    await typeAndStay(titleField(page), 'Typed, never confirmed')
    expect(await closeWithWarning(page)).toEqual(['beforeunload'])
  })

  test('a typed frame name brings the leave warning', { tag: '@base-only' }, async ({ page }) => {
    await openFresh(page)
    await drawFrame(page)
    await waitSaved(page)
    await typeAndStay(frameName(page), 'Moodboard')
    expect(await closeWithWarning(page)).toEqual(['beforeunload'])
  })

  test('a typed font size brings the leave warning', { tag: '@base-only' }, async ({ page }) => {
    await openFresh(page)
    await addText(page, 'Sized')
    await waitSaved(page)
    await expect(fontSize(page)).toBeVisible()
    await typeAndStay(fontSize(page), '44')
    expect(await closeWithWarning(page)).toEqual(['beforeunload'])
  })

  test('staying after the warning: the title is in the field and the board, once, and Undo is as before', { tag: '@base-only' }, async ({ page }) => {
    await openFresh(page)
    await addText(page, 'Note')
    await waitSaved(page)
    await expect(undoButton(page)).toBeEnabled()
    await typeAndStay(titleField(page), 'Kept after staying')
    expect(await closeWithWarning(page, true)).toEqual(['beforeunload'])
    expect(page.isClosed()).toBe(false)
    await expect(titleField(page)).toHaveValue('Kept after staying')
    await waitSaved(page)
    expect((await storedDoc(page)).title).toBe('Kept after staying')
    await expect(page.locator('.save-status')).toContainText('Saved on this device')
    // A title is not an undo step, so Undo takes back the text, as it would have before the title was typed.
    await expect(undoButton(page)).toBeEnabled()
    await undoButton(page).click()
    await waitSaved(page)
    const after = await storedDoc(page)
    expect(after.objects).toEqual([])
    expect(after.title).toBe('Kept after staying')
    await expect(undoButton(page)).toBeDisabled()
  })
})

test.describe('with a vault', () => {
  let vault: VaultProcess
  test.beforeEach(async () => {
    vault = await startVaultProcess({ folderName: 'Leaving Vault' })
  })
  test.afterEach(async () => {
    await vault.cleanup()
  })

  async function openVault(page: Page) {
    await ownBoardsOnly(page.context())
    await openBoardAddress(page, vault)
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
  }

  test('a typed title brings the leave warning, and the closing save carries it into the board file', async ({ page }) => {
    await openVault(page)
    await addText(page, 'Note')
    await waitVaultSaved(page, vault.folderName)
    await typeAndStay(titleField(page), 'Typed, never confirmed')
    expect(await closeWithWarning(page)).toEqual(['beforeunload'])
    await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.title, { timeout: 2_000 }).toBe('Typed, never confirmed')
  })

  test('a typed title reaches the board file within two seconds of a plain close', async ({ page }) => {
    await openVault(page)
    await addText(page, 'Note')
    await waitVaultSaved(page, vault.folderName)
    await typeAndStay(titleField(page), 'Closed without a word')
    await page.close()
    await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.title, { timeout: 2_000 }).toBe('Closed without a word')
  })

  test('a typed frame name reaches the board file within two seconds of a plain close', async ({ page }) => {
    await openVault(page)
    await drawFrame(page)
    await waitVaultSaved(page, vault.folderName)
    await typeAndStay(frameName(page), 'Spread one')
    await page.close()
    await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.frames.map((f) => f.name), { timeout: 2_000 }).toEqual(['Spread one'])
  })

  test('a typed font size reaches the board file within two seconds of a plain close', async ({ page }) => {
    await openVault(page)
    await addText(page, 'Sized')
    await waitVaultSaved(page, vault.folderName)
    await typeAndStay(fontSize(page), '44')
    await page.close()
    await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.map((o) => (o as { fontSize?: number }).fontSize), { timeout: 2_000 }).toEqual([44])
  })

  test('coming back to the tab: the title is in the field and in the board file, saved once', async ({ page }) => {
    await openVault(page)
    await addText(page, 'Note')
    await waitVaultSaved(page, vault.folderName)
    const lines = historyLines(vault.folder)
    await typeAndStay(titleField(page), 'Back again')
    // The tab is hidden (another tab in front), then shown again.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      delete (document as unknown as { visibilityState?: unknown }).visibilityState
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(titleField(page)).toHaveValue('Back again')
    await waitVaultSaved(page, vault.folderName)
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(readVaultBoard(vault.folder)!.parsed.board.title).toBe('Back again')
    expect(historyLines(vault.folder)).toBe(lines + 1)
  })
})
