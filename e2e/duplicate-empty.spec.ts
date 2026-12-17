import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { openApp, openBlank, quickBoardSaves, redoButton, seedRaw, storedDoc, undoButton, waitSaved, withoutSizes } from './helpers.ts'
import type { StoredBoard } from './helpers.ts'

test.beforeEach(quickBoardSaves)

/** Duplicate empty (rules D1 to D7): a frame of the same size beside its source, owning nothing. Synthetic content only. */

const board = {
  version: 2,
  title: 'Spreads',
  frames: [
    { id: 'U', name: 'UNFORGIVEN', left: 80, top: 80, width: 360, height: 300 },
    { id: 'N', name: 'Near the edge', left: 820, top: 420, width: 300, height: 200 },
  ],
  objects: [
    { id: 'c1', type: 'text', text: 'Fearless', left: 100, top: 100, angle: 0, width: 200, fontSize: 20, frameId: 'U' },
    { id: 'c2', type: 'text', text: 'Antifragile 정리', left: 100, top: 160, angle: 0, width: 220, fontSize: 18, frameId: 'U' },
    { id: 'cover', type: 'image', assetId: 'art', left: 260, top: 220, angle: 0, scaleX: 1, scaleY: 1, frameId: 'U' },
    { id: 'loose', type: 'text', text: 'A loose note', left: 560, top: 140, angle: 0, width: 180, fontSize: 18 },
  ],
  viewport: { zoom: 1, panX: 0, panY: 0 },
}

const row = (page: Page, id: string) => page.locator(`[data-layer-id="${id}"]`)
const duplicateEmpty = (page: Page) => page.getByRole('button', { name: 'Duplicate empty', exact: true })
const overlap = (a: { left: number; top: number; width: number; height: number }, b: typeof a) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height
const frames = async (page: Page) => (await storedDoc(page)).frames ?? []

test.beforeEach(async ({ page }) => {
  await openBlank(page)
  await seedRaw(page, 2, board, [{ id: 'art', name: 'Cover.png', width: 120, height: 80 }])
  await openApp(page)
})

test('a populated frame, twice: two empty copies in a row beside it, nothing moved or adopted; undo, redo, reload', async ({ page }) => {
  const initial = await storedDoc(page)
  await row(page, 'U').click()
  await duplicateEmpty(page).click()
  await expect.poll(async () => (await frames(page)).length).toBe(3)
  const first = (await frames(page))[2]!
  expect(withoutSizes(first)).toEqual({ id: first.id, name: 'UNFORGIVEN copy', left: 480, top: 80, width: 360, height: 300 })
  await expect(row(page, first.id)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('frame-item-count')).toHaveText('Nothing yet')
  expect(withoutSizes((await storedDoc(page)).objects)).toEqual(withoutSizes(initial.objects)) // the loose note under the copy stays loose
  expect((await storedDoc(page)).viewport).toEqual(initial.viewport) // entirely visible: the view stays

  await row(page, 'U').click()
  await expect(page.getByTestId('frame-item-count')).toHaveText('3 items')
  await duplicateEmpty(page).click()
  await expect.poll(async () => (await frames(page)).length).toBe(4)
  const all = await frames(page)
  const second = all[3]!
  expect(second).toMatchObject({ name: 'UNFORGIVEN copy', left: 880, top: 80, width: 360, height: 300 })
  for (const f of all) for (const g of all) if (f !== g) expect(overlap(f, g), `${f.name} and ${g.name}`).toBe(false)
  expect(withoutSizes((await storedDoc(page)).objects)).toEqual(withoutSizes(initial.objects))
  // Where it landed is under the panel on the right: the view pans, zoom unchanged, until the copy is clear of the panels.
  const host = (await page.locator('.canvas-host').boundingBox())!
  const panel = (await page.locator('.inspector').boundingBox())!
  const toolbar = (await page.locator('.toolbar').boundingBox())!
  const clearLeft = toolbar.width > toolbar.height ? host.x : toolbar.x + toolbar.width
  await expect.poll(async () => (await storedDoc(page)).viewport.panX).not.toBe(0)
  const view = (await storedDoc(page)).viewport
  expect(view.zoom).toBe(1)
  expect(host.x + second.left + view.panX).toBeGreaterThanOrEqual(clearLeft)
  expect(host.x + second.left + second.width + view.panX).toBeLessThanOrEqual(panel.x)

  await undoButton(page).click()
  await expect.poll(async () => (await frames(page)).length).toBe(3)
  await redoButton(page).click()
  await expect.poll(async () => (await frames(page)).length).toBe(4)
  await waitSaved(page)
  const saved: StoredBoard = await storedDoc(page)
  await page.reload()
  await expect(row(page, second.id)).toBeVisible()
  expect(await storedDoc(page)).toEqual(saved)
  await row(page, second.id).click()
  await expect(page.getByTestId('frame-item-count')).toHaveText('Nothing yet')
})

test('a copy that lands off the view: the view pans, zoom unchanged, until the copy is entirely visible', async ({ page }) => {
  await row(page, 'N').click()
  await duplicateEmpty(page).click()
  await expect.poll(async () => (await frames(page)).length).toBe(3)
  const copy = (await frames(page))[2]!
  expect(copy).toMatchObject({ left: 1160, top: 420, width: 300, height: 200 })
  await waitSaved(page)
  const vp = (await storedDoc(page)).viewport
  expect(vp.zoom).toBe(1)
  expect(vp.panX).not.toBe(0)
  const host = (await page.locator('.canvas-host').boundingBox())!
  const left = copy.left * vp.zoom + vp.panX
  const top = copy.top * vp.zoom + vp.panY
  expect(left).toBeGreaterThanOrEqual(0)
  expect(top).toBeGreaterThanOrEqual(0)
  expect(left + copy.width * vp.zoom).toBeLessThanOrEqual(host.width)
  expect(top + copy.height * vp.zoom).toBeLessThanOrEqual(host.height)
  // Centred in the part of the canvas the side panels leave clear (horizontal bottom dock does not narrow the sides).
  const toolbar = (await page.locator('.toolbar').boundingBox())!
  const panel = (await page.locator('.inspector').boundingBox())!
  const clearLeft = toolbar.width > toolbar.height ? host.x : toolbar.x + toolbar.width
  expect(left + (copy.width * vp.zoom) / 2).toBeCloseTo((clearLeft + panel.x) / 2 - host.x, 0)
  // Undo takes the frame away and leaves the view where it is.
  await undoButton(page).click()
  await expect.poll(async () => (await frames(page)).length).toBe(2)
  await waitSaved(page)
  expect((await storedDoc(page)).viewport).toEqual(vp)
})

test('a locked frame: its empty copy is unlocked, and the source is unchanged', async ({ page }) => {
  await row(page, 'U').click()
  await page.keyboard.press('Control+Shift+L')
  await expect(page.locator('.inspector-title')).toHaveText('Frame · Locked')
  await waitSaved(page)
  const before = await storedDoc(page)
  await duplicateEmpty(page).click()
  await expect.poll(async () => (await frames(page)).length).toBe(3)
  const after = await storedDoc(page)
  expect(after.frames!.slice(0, 2)).toEqual(before.frames)
  expect(withoutSizes(after.frames![2])).toEqual({ id: after.frames![2]!.id, name: 'UNFORGIVEN copy', left: 480, top: 80, width: 360, height: 300 })
  expect(after.objects).toEqual(before.objects)
})
