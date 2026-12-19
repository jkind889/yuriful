import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { openApp, openBlank, quickBoardSaves, redoButton, seedRaw, storedDoc, undoButton, waitSaved } from './helpers.ts'
import { openBoardAddress, startVaultProcess, waitVaultSaved } from './vaultProcess.ts'

// Playwright ships a TTF in its viewer. No fixture from the owner's library or a network service.
const dir = path.resolve('node_modules/playwright-core/lib/vite/traceViewer')
const bytes = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(name => name.endsWith('.ttf'))!))
const id = 'font-' + createHash('sha256').update(bytes).digest('hex')
const face = { name: 'Studio.ttf', mimeType: 'font/ttf', buffer: bytes }
const chosen = (page: Page) => page.locator(`.scene-layer .yuriful-prose[data-font="${id}"]`).first()
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function upload(page: Page, buffer = bytes) {
  const dialog = page.waitForEvent('filechooser')
  await button(page, 'Import fonts').click()
  await (await dialog).setFiles({ ...face, buffer })
}
async function checkLoaded(page: Page) {
  await expect(chosen(page)).toHaveCSS('font-family', new RegExp(id))
  await expect.poll(() => page.evaluate(key => Array.from(document.fonts).some(f => f.family === key && f.status === 'loaded'), id)).toBe(true)
}

test.beforeEach(quickBoardSaves)
test('import is separate from applying a face, which supports undo, redo and reload', async ({ page }) => {
  await openBlank(page)
  await seedRaw(page, 1, { version: 1, title: 'Studio', objects: [
    { id: 'intro', type: 'text', text: 'Overture', left: 80, top: 100, angle: 0, width: 340, fontSize: 24 },
  ], viewport: { zoom: 1, panX: 0, panY: 0 } })
  await openApp(page)
  await page.locator('[data-layer-id="intro"]').click()
  await upload(page, Buffer.from('invalid'))
  await expect(page.getByRole('alert').filter({ hasText: 'Could not import' })).toBeVisible()
  await upload(page)
  await expect(button(page, 'Studio')).toBeEnabled()
  await expect(chosen(page)).toHaveCount(0)
  await button(page, 'Studio').click()
  await checkLoaded(page)
  await undoButton(page).click()
  await expect(chosen(page)).toHaveCount(0)
  await redoButton(page).click()
  await checkLoaded(page)
  await waitSaved(page)
  await expect.poll(async () => (await storedDoc(page)).objects[0]).toMatchObject({ font: id })
  await page.reload()
  await checkLoaded(page)
  await page.locator('[data-layer-id="intro"]').click()
  await button(page, 'Sans').click()
  const box = (await page.locator('.scene-layer [data-id="intro"]').boundingBox())!
  await page.mouse.dblclick(box.x + 32, box.y + 12)
  await expect(page.locator('.scene-layer .ProseMirror[contenteditable=true]')).toBeFocused()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowRight')
  await button(page, 'My fonts').click()
  await button(page, 'Studio').click()
  await expect(page.locator('.scene-layer .ProseMirror[contenteditable=true]')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await storedDoc(page)).objects[0]).toMatchObject({ spans: [{ start: 0, end: 1, font: id }] })
  await page.reload()
  await expect(page.locator(`.scene-layer span[data-font="${id}"]`).first()).toHaveCSS('font-family', new RegExp(id))
})

test('vault font is shared between boards and restored after reopening', { tag: '@vault-process' }, async ({ page }) => {
  const vault = await startVaultProcess()
  try {
    await openBoardAddress(page, vault)
    await page.keyboard.press('t')
    await page.mouse.click(415, 313)
    await page.keyboard.type('First')
    await page.keyboard.press('Escape')
    await upload(page)
    await button(page, 'Studio').click()
    await checkLoaded(page)
    await waitVaultSaved(page, vault.folderName)
    await page.goto(vault.url + '/new')
    const name = page.getByRole('textbox', { name: 'Board title', exact: true })
    await expect(name).toBeFocused()
    await page.keyboard.press('Escape')
    await page.keyboard.press('t')
    await page.mouse.click(415, 313)
    await page.keyboard.type('Second')
    await page.keyboard.press('Escape')
    await button(page, 'My fonts').click()
    await button(page, 'Studio').click()
    await waitVaultSaved(page, vault.folderName)
    await page.reload()
    await checkLoaded(page)
  } finally {
    await vault.cleanup()
  }
})
