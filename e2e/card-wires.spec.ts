import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { openApp, openBlank, quickBoardSaves, seedRaw, storedDoc, undoButton, waitSaved } from './helpers.ts'

test.beforeEach(quickBoardSaves)

/**
 * Wires between two cards (agent canvas spec X3) in real Chromium: the Wire tool and a selected card's edge
 * port join two cards, inside a frame or loose; the wire follows a moved card, is selected by a click on its
 * curve, deleted with Delete and brought back with Undo, goes with a deleted card, and survives a reload.
 */

const board = {
  version: 3,
  title: 'Card wires',
  frames: [{ id: 'press', name: 'Pressing', left: 40, top: 40, width: 300, height: 200 }],
  objects: [
    { id: 'notes', type: 'text', text: 'Pressing notes', left: 80, top: 100, angle: 0, width: 180, height: 80, fontSize: 18, frameId: 'press' },
    { id: 'proof', type: 'text', text: 'Proof schedule', left: 500, top: 100, angle: 0, width: 180, height: 80, fontSize: 18 },
    { id: 'inks', type: 'text', text: 'Ink swatches', left: 500, top: 360, angle: 0, width: 180, height: 80, fontSize: 18 },
  ],
  viewport: { zoom: 1, panX: 0, panY: 0 },
}

async function canvasOrigin(page: Page) {
  const box = (await page.locator('.canvas-host').boundingBox())!
  return { x: box.x, y: box.y }
}

async function dragMouse(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps = 8) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps })
  await page.mouse.up()
}

test.beforeEach(async ({ page }) => {
  await openBlank(page)
  await seedRaw(page, 3, board)
  await openApp(page)
})

test('the Wire tool joins a card in a frame to a loose card; select, delete, undo and reload', async ({ page }) => {
  const o = await canvasOrigin(page)
  await page.keyboard.press('w')
  // From near the right edge of "Pressing notes" (80..260 × 100..180) to near the left edge of "Proof schedule".
  await dragMouse(page, { x: o.x + 250, y: o.y + 140 }, { x: o.x + 510, y: o.y + 140 })
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toEqual([{ id: expect.any(String), fromFrameId: 'notes', fromEdge: 'right', toFrameId: 'proof', toEdge: 'left' }])

  // Select it by a click on the curve, with the Select tool.
  await page.keyboard.press('Escape')
  await page.mouse.click(o.x + 380, o.y + 140)
  await expect(page.locator('.inspector-title')).toHaveText('Wire')
  await expect(page.locator('.wire-endpoint').first()).toHaveText('Pressing notes')
  await expect(page.locator('.wire-endpoint').nth(1)).toHaveText('Proof schedule')

  await page.keyboard.press('Delete')
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toBeUndefined()
  await undoButton(page).click()
  await waitSaved(page)
  const saved = await storedDoc(page)
  expect(saved.wires).toHaveLength(1)
  expect(saved.objects.map((x) => (x as { text: string }).text)).toEqual(['Pressing notes', 'Proof schedule', 'Ink swatches'])

  await page.reload()
  await expect(page.locator('.toolbar')).toBeVisible()
  await expect(page.locator('.status, [role="status"]').first()).toBeVisible()
  expect((await storedDoc(page)).wires).toEqual(saved.wires)
  // Still drawn and hit where it was.
  await page.mouse.click(o.x + 380, o.y + 140)
  await expect(page.locator('.inspector-title')).toHaveText('Wire')
})

test('a selected card’s port wires it to another card; the wire follows a move and goes with the card', async ({ page }) => {
  const o = await canvasOrigin(page)
  // Select "Proof schedule" (500..680 × 100..180) and drag from its bottom port to "Ink swatches".
  await page.mouse.click(o.x + 590, o.y + 140)
  await expect(page.locator('.inspector-title')).toHaveText('Text')
  await dragMouse(page, { x: o.x + 590, y: o.y + 198 }, { x: o.x + 590, y: o.y + 370 })
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toEqual([{ id: expect.any(String), fromFrameId: 'proof', fromEdge: 'bottom', toFrameId: 'inks', toEdge: 'top' }])

  // Move "Ink swatches" to the right: the wire stretches and is hit on its new path.
  await page.mouse.click(o.x + 1000, o.y + 600)
  await dragMouse(page, { x: o.x + 590, y: o.y + 420 }, { x: o.x + 890, y: o.y + 420 })
  await waitSaved(page)
  const moved = await storedDoc(page)
  expect(moved.objects.find((x) => x.id === 'inks')).toMatchObject({ left: 800, top: 360 })
  expect(moved.wires).toHaveLength(1)

  // Delete "Ink swatches" (still selected by the move): its wire goes in the same step, and Undo brings both back.
  await expect(page.locator('.inspector-title')).toHaveText('Text')
  await page.keyboard.press('Delete')
  await waitSaved(page)
  const deleted = await storedDoc(page)
  expect(deleted.objects.map((x) => x.id)).toEqual(['notes', 'proof'])
  expect(deleted.wires).toBeUndefined()
  await undoButton(page).click()
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toEqual(moved.wires)
})
