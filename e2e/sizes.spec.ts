import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { quickBoardSaves, drag, openApp, openBlank, seedRaw, status, storedDoc, waitSaved } from './helpers.ts'
import type { StoredBoard } from './helpers.ts'

test.beforeEach(quickBoardSaves)

/**
 * Step 4a-0 (the board says how big its cards are) with the browser's own storage, where a pan or a
 * zoom is saved (rule V7): the folder tests (`vaultSizes.spec.ts`) never save a view, and all run at
 * 100% zoom. Here: a view-only save adds no size (Z4), the next change of the person's sizes every
 * card (Z3), and a height measured at another zoom is in board units (Z1).
 */

const asset = { id: 'art', name: 'Tide.png', width: 160, height: 90 }
const objects = [
  { id: 'bare', type: 'text', left: 500, top: 300, angle: 0, text: 'A bare note that wraps onto a second line', fontSize: 20, width: 200 },
  { id: 'sheet', type: 'text', left: 120, top: 120, angle: 15, text: 'On paper', fontSize: 20, width: 200, surface: 'card' },
  { id: 'held', type: 'text', left: 120, top: 360, angle: 0, text: 'Held', fontSize: 20, width: 200, height: 140 },
  { id: 'pic', type: 'image', assetId: asset.id, left: 420, top: 360, angle: 0, scaleX: 0.5, scaleY: 0.5, crop: { x: 20, y: 10, width: 100, height: 60 } },
]
const editor = (page: Page) => page.locator('.scene-layer [contenteditable="true"].ProseMirror')
const zoomIn = (page: Page) => page.getByRole('button', { name: 'Zoom in', exact: true })
const byId = (doc: StoredBoard, id: string) => doc.objects.find((o) => o.id === id) as Record<string, unknown> | undefined

async function open(page: Page) {
  await openBlank(page)
  await seedRaw(page, 2, { version: 2, title: 'Sizes', frames: [], objects, viewport: { zoom: 1, panX: 0, panY: 0 } }, [asset])
  await openApp(page)
}

test('Z4, Z3: panning and zooming a board without sizes saves the view and no size; the next change sizes every card', async ({ page }) => {
  await open(page)
  const before = await storedDoc(page)
  expect(before.objects).toEqual(objects)

  await page.keyboard.down('Space')
  await drag(page, { x: 640, y: 420 }, { x: 700, y: 470 })
  await page.keyboard.up('Space')
  await zoomIn(page).click()
  await expect.poll(async () => (await storedDoc(page)).viewport.zoom).not.toBe(1) // the view was saved…
  await waitSaved(page)
  expect((await storedDoc(page)).objects).toEqual(objects) // …and not one size with it

  await page.getByRole('textbox', { name: 'Board title', exact: true }).fill('Sizes, renamed')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await storedDoc(page)).title).toBe('Sizes, renamed')
  await waitSaved(page)
  const after = await storedDoc(page)
  expect(byId(after, 'bare')?.drawnHeight).toBeGreaterThan(0)
  expect(byId(after, 'sheet')?.drawnHeight).toBeGreaterThan(0)
  expect(byId(after, 'held')).not.toHaveProperty('drawnHeight') // a fixed height is its own size
  expect(byId(after, 'pic')).toMatchObject({ sourceWidth: 160, sourceHeight: 90 }) // the original's, whatever the crop and scale
  await expect(status(page)).toContainText('Saved on this device')
})

test('Z1: a text edited with the view magnified is stored at its height in board units, not on screen', async ({ page }) => {
  await open(page)
  await zoomIn(page).click()
  await zoomIn(page).click()
  const zoom = Number((await page.locator('.zoom-readout').textContent())!.replace('%', '')) / 100
  expect(zoom).toBeGreaterThan(1.4)

  const card = (await page.locator('.scene-layer [data-id="bare"]').boundingBox())!
  await page.mouse.dblclick(card.x + card.width / 2, card.y + card.height / 2)
  await expect(editor(page)).toBeVisible()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('and a third')
  await page.keyboard.press('Escape')
  await expect(editor(page)).toHaveCount(0)
  await expect.poll(async () => String(byId(await storedDoc(page), 'bare')?.text)).toContain('and a third')
  await waitSaved(page)

  const stored = byId(await storedDoc(page), 'bare')!.drawnHeight as number
  const onScreen = (await page.locator('.scene-layer [data-id="bare"]').boundingBox())!.height
  expect(Math.abs(stored - onScreen / zoom)).toBeLessThanOrEqual(1)
  expect(stored).toBeLessThan(onScreen - 20) // magnified on screen, not in the board
})
