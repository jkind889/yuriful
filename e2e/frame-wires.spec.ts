import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { dbVersion, openApp, openBlank, quickBoardSaves, redoButton, seedRaw, storedDoc, undoButton, waitSaved } from './helpers.ts'

test.beforeEach(quickBoardSaves)

/**
 * Visual frame wires: real-browser regression tests using isolated browser contexts and
 * synthetic data. Covers edge-port fan-out, Wire tool, arrowhead/flip/delete, independent
 * frame movement, stretching on drag & resize, non-blocking editing/marquee, frame deletion
 * cleanup, independence from inline text links, undo/redo and persistence.
 */

const fanOutBoard = {
  version: 2,
  title: 'Wire Fan-Out',
  frames: [
    { id: 'hub', name: 'Overview', left: 320, top: 60, width: 320, height: 110 },
    { id: 'c1', name: 'Act I', left: 120, top: 280, width: 180, height: 220 },
    { id: 'c2', name: 'Act II', left: 390, top: 280, width: 180, height: 220 },
    { id: 'c3', name: 'Act III', left: 660, top: 280, width: 180, height: 220 },
  ],
  objects: [
    { id: 'note', type: 'text', text: 'See Act II', left: 340, top: 90, angle: 0, width: 180, fontSize: 18, frameId: 'hub', spans: [{ start: 0, end: 10, link: 'c2' }] },
  ],
  viewport: { zoom: 1, panX: 0, panY: 0 },
}

const row = (page: Page, id: string) => page.locator(`[data-layer-id="${id}"]`)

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
  await seedRaw(page, 2, fanOutBoard)
  await openApp(page)
})

test('one-to-many fan-out from selected frame edge port, independent movement, and reload persistence', async ({ page }) => {
  const origin = await canvasOrigin(page)
  // Select the top hub frame from the layer list
  await row(page, 'hub').click()
  await expect(page.locator('.inspector-title')).toHaveText('Frame')

  // Bottom port of hub (left=320, top=60, width=320, height=110 -> bottom-center = (480, 170), port at y=188)
  const hubBottomPort = { x: origin.x + 480, y: origin.y + 188 }

  // Drag 3 wires from hub's bottom port to the top edges of c1, c2, c3 (hub stays selected throughout!)
  await dragMouse(page, hubBottomPort, { x: origin.x + 210, y: origin.y + 290 })
  await expect(page.getByTestId('frame-wire-count')).toHaveText('1')

  await dragMouse(page, hubBottomPort, { x: origin.x + 480, y: origin.y + 290 })
  await expect(page.getByTestId('frame-wire-count')).toHaveText('2')

  await dragMouse(page, hubBottomPort, { x: origin.x + 750, y: origin.y + 290 })
  await expect(page.getByTestId('frame-wire-count')).toHaveText('3')

  await waitSaved(page)
  const saved = await storedDoc(page)
  expect(saved.wires).toHaveLength(3)
  expect(saved.wires?.map((w) => [w.fromFrameId, w.fromEdge, w.toFrameId, w.toEdge])).toEqual([
    ['hub', 'bottom', 'c1', 'top'],
    ['hub', 'bottom', 'c2', 'top'],
    ['hub', 'bottom', 'c3', 'top'],
  ])

  // Drag hub by its top outline: hub moves (+60, +20), its owned text follows, wired children stay put!
  const hubOutline = { x: origin.x + 560, y: origin.y + 60 }
  await dragMouse(page, hubOutline, { x: hubOutline.x + 60, y: hubOutline.y + 20 })
  await waitSaved(page)
  const afterDrag = await storedDoc(page)
  expect(afterDrag.frames?.find((f) => f.id === 'hub')).toMatchObject({ left: 380, top: 80 })
  expect(afterDrag.frames?.find((f) => f.id === 'c1')).toMatchObject({ left: 120, top: 280 })
  expect(afterDrag.frames?.find((f) => f.id === 'c2')).toMatchObject({ left: 390, top: 280 })
  expect(afterDrag.frames?.find((f) => f.id === 'c3')).toMatchObject({ left: 660, top: 280 })
  expect(afterDrag.wires).toHaveLength(3)

  // Reload and confirm all 3 wires persist intact
  await page.reload()
  await expect(row(page, 'hub')).toBeVisible()
  expect((await storedDoc(page)).wires).toEqual(afterDrag.wires)
})

test('Wire tool (W), click wire to select, arrowhead toggle, flip direction, delete, undo/redo', async ({ page }) => {
  const origin = await canvasOrigin(page)
  // Activate Wire tool via keyboard shortcut W
  await page.keyboard.press('w')
  await expect(page.getByRole('button', { name: 'Wire frames or cards', exact: true })).toHaveAttribute('aria-pressed', 'true')

  // Drag from hub bottom area to c2 top area
  await dragMouse(page, { x: origin.x + 480, y: origin.y + 165 }, { x: origin.x + 480, y: origin.y + 290 })
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(1)

  // Esc returns to Select tool
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true')

  // Click directly on the vertical wire between hub (480, 170) and c2 (480, 280) at (480, 225)
  await page.mouse.click(origin.x + 480, origin.y + 225)
  await expect(page.locator('.inspector-title')).toHaveText('Wire')

  // Toggle arrowhead on
  const arrowBtn = page.getByRole('button', { name: 'Arrowhead', exact: true })
  await expect(arrowBtn).toHaveAttribute('aria-pressed', 'false')
  await arrowBtn.click()
  await expect(arrowBtn).toHaveAttribute('aria-pressed', 'true')
  await waitSaved(page)
  expect((await storedDoc(page)).wires?.[0]?.arrow).toBe(true)

  // Flip direction
  await page.getByRole('button', { name: 'Flip direction', exact: true }).click()
  await waitSaved(page)
  expect((await storedDoc(page)).wires?.[0]).toMatchObject({ fromFrameId: 'c2', fromEdge: 'top', toFrameId: 'hub', toEdge: 'bottom', arrow: true })

  // Delete wire via Delete key
  await page.keyboard.press('Delete')
  await expect(page.locator('.inspector')).toHaveCount(0)
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toBeUndefined()

  // Undo brings the wire back; Redo removes it again
  await undoButton(page).click()
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(1)
  await redoButton(page).click()
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toBeUndefined()
})

test('deleting a wired frame removes attached wires in one undo step, and leaves inline text links independent', async ({ page }) => {
  const origin = await canvasOrigin(page)
  // Create a wire from hub to c2 with Wire tool
  await page.keyboard.press('w')
  await dragMouse(page, { x: origin.x + 480, y: origin.y + 165 }, { x: origin.x + 480, y: origin.y + 290 })
  await page.keyboard.press('Escape')
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(1)

  // Removing the wire from hub's Inspector list does NOT affect the inline text link on `note`
  await row(page, 'hub').click()
  await page.getByRole('button', { name: 'Remove wire to Act II', exact: true }).click()
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toBeUndefined()
  expect((await storedDoc(page)).objects[0]?.spans).toEqual([{ start: 0, end: 10, link: 'c2' }])

  // Undo restores the wire; then deleting frame c2 removes the wire in the same undo step
  await undoButton(page).click()
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(1)

  await row(page, 'c2').click()
  await page.getByRole('button', { name: 'Delete frame', exact: true }).click()
  await waitSaved(page)
  expect((await storedDoc(page)).frames?.map((f) => f.id)).toEqual(['hub', 'c1', 'c3'])
  expect((await storedDoc(page)).wires).toBeUndefined()

  // Single Undo restores BOTH frame c2 AND its wire!
  await undoButton(page).click()
  await waitSaved(page)
  expect((await storedDoc(page)).frames?.map((f) => f.id)).toEqual(['hub', 'c1', 'c2', 'c3'])
  expect((await storedDoc(page)).wires).toHaveLength(1)
})

test('wires do not block marquee drags or editing objects sitting over them, and Esc cancels an in-progress wire drag', async ({ page }) => {
  const origin = await canvasOrigin(page)
  // Create a wire from hub (bottom 480, 170) to c2 (top 480, 280)
  await page.keyboard.press('w')
  await dragMouse(page, { x: origin.x + 480, y: origin.y + 165 }, { x: origin.x + 480, y: origin.y + 290 })
  await page.keyboard.press('Escape')
  await waitSaved(page)

  // Start a marquee drag right on top of the wire at (480, 225) and drag across nothing -> should NOT select wire
  await dragMouse(page, { x: origin.x + 480, y: origin.y + 225 }, { x: origin.x + 540, y: origin.y + 250 })
  await expect(page.locator('.inspector')).toHaveCount(0)

  // Start a wire drag in Wire tool, then press Esc mid-drag -> cancels cleanly with no new wire
  await page.keyboard.press('w')
  await page.mouse.move(origin.x + 480, origin.y + 165)
  await page.mouse.down()
  await page.mouse.move(origin.x + 210, origin.y + 290, { steps: 5 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(1)
})

test('wires render visibly on canvas, stretch on frame resize, and yield to content over them', async ({ page }) => {
  const origin = await canvasOrigin(page)
  // Wire hub bottom (480, 170) to c2 top (480, 280)
  await page.keyboard.press('w')
  await dragMouse(page, { x: origin.x + 480, y: origin.y + 165 }, { x: origin.x + 480, y: origin.y + 290 })
  await page.keyboard.press('Escape')
  await waitSaved(page)

  // Verify the canvas actually painted non-transparent wire pixels at the midpoint (480, 225)
  const alphaAt = (x: number, y: number) =>
    page.evaluate(({ px, py }) => {
      const c = document.querySelector('.canvas-host canvas.lower-canvas') as HTMLCanvasElement | null
      if (!c) return 0
      const ctx = c.getContext('2d')!
      const dpr = c.width / c.clientWidth
      const data = ctx.getImageData(Math.round(px * dpr) - 2, Math.round(py * dpr) - 2, 5, 5).data
      let maxA = 0
      for (let i = 3; i < data.length; i += 4) maxA = Math.max(maxA, data[i]!)
      return maxA
    }, { px: x, py: y })

  expect(await alphaAt(480, 225)).toBeGreaterThan(80)

  // Resize hub from its right-middle handle (x=640, y=115) rightward by +120px -> bottom-center shifts from 480 to 540
  await row(page, 'hub').click()
  await dragMouse(page, { x: origin.x + 640, y: origin.y + 115 }, { x: origin.x + 760, y: origin.y + 115 })
  await waitSaved(page)
  expect((await storedDoc(page)).frames?.find((f) => f.id === 'hub')?.width).toBe(440)
  expect((await storedDoc(page)).wires).toHaveLength(1)
  // Wire midpoint shifted from x=480 to x=510 (average of 540 and 480), so x=510 has wire ink now!
  expect(await alphaAt(510, 225)).toBeGreaterThan(80)

  // Drag the note text card to sit right over the wire midpoint (510, 225) and click it: text wins over wire!
  await row(page, 'note').click()
  await dragMouse(page, { x: origin.x + 400, y: origin.y + 100 }, { x: origin.x + 510, y: origin.y + 225 })
  await page.keyboard.press('Escape')
  await page.mouse.click(origin.x + 510, origin.y + 225)
  await expect(page.locator('.inspector-title')).toHaveText('Text')
})

test('text beneath a selected frame connector dot wins click and drag; unobstructed port and W mode still wire', async ({ page }) => {
  const boardWithCardUnderPort = {
    ...fanOutBoard,
    objects: [
      ...fanOutBoard.objects,
      // hub bottom-center is (480, 170), so its bottom connector port is at (480, 188)
      { id: 'underPort', type: 'text', text: 'Under connector', left: 410, top: 176, angle: 0, width: 160, fontSize: 18 },
    ],
  }
  await openBlank(page)
  await seedRaw(page, 2, boardWithCardUnderPort)
  await openApp(page)
  const origin = await canvasOrigin(page)
  const hubBottomPort = { x: origin.x + 480, y: origin.y + 188 }

  // Select hub: clicking at hubBottomPort must select the text card beneath it, not start a wire
  await row(page, 'hub').click()
  await expect(page.locator('.inspector-title')).toHaveText('Frame')
  await page.mouse.click(hubBottomPort.x, hubBottomPort.y)
  await expect(page.locator('.inspector-title')).toHaveText('Text')

  // Re-select hub: dragging from hubBottomPort must drag the text card, creating zero wires
  await row(page, 'hub').click()
  await dragMouse(page, hubBottomPort, { x: hubBottomPort.x + 80, y: hubBottomPort.y + 40 })
  await waitSaved(page)
  const afterDrag = await storedDoc(page)
  expect(afterDrag.wires).toBeUndefined()
  const movedCard = afterDrag.objects.find((o) => o.id === 'underPort')
  expect(movedCard?.left).toBeGreaterThan(460)
  expect(movedCard?.top).toBeGreaterThan(200)

  // Now that the bottom port is clear (or using an unobstructed port), ordinary port drag creates a wire
  await row(page, 'hub').click()
  await dragMouse(page, hubBottomPort, { x: origin.x + 480, y: origin.y + 290 })
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(1)

  // W mode remains a deliberate fallback even if content sits near an edge
  await page.keyboard.press('w')
  await dragMouse(page, { x: origin.x + 480, y: origin.y + 165 }, { x: origin.x + 210, y: origin.y + 290 })
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(2)
})

for (const startVersion of [2, 3] as const) {
  test(`saving wires from a v${startVersion} board promotes IndexedDB to v4 fence so v3 builds cannot overwrite them`, async ({ page }) => {
    const seeded = startVersion === 3
      ? {
          ...fanOutBoard,
          version: 3,
          objects: [
            ...fanOutBoard.objects,
            { id: 'rich', type: 'text', text: 'Rich card', left: 130, top: 300, angle: 0, width: 140, fontSize: 16, surface: 'card', frameId: 'c1' },
          ],
        }
      : fanOutBoard

    await openBlank(page)
    await seedRaw(page, startVersion, seeded)
    await openApp(page)
    expect(await dbVersion(page)).toBe(startVersion)

    const origin = await canvasOrigin(page)
    await row(page, 'hub').click()
    const hubBottomPort = { x: origin.x + 480, y: origin.y + 188 }
    await dragMouse(page, hubBottomPort, { x: origin.x + 210, y: origin.y + 290 })
    await dragMouse(page, hubBottomPort, { x: origin.x + 480, y: origin.y + 290 })
    await dragMouse(page, hubBottomPort, { x: origin.x + 750, y: origin.y + 290 })
    await waitSaved(page)

    // Database atomically promoted to version 4 and wire format is version 4 with all 3 wires
    expect(await dbVersion(page)).toBe(4)
    const saved = await storedDoc(page)
    expect(saved.version).toBe(4)
    expect(saved.wires).toHaveLength(3)

    // Reloading in the new build preserves all 3 wires and existing content
    await page.reload()
    await expect(row(page, 'hub')).toBeVisible()
    const reloaded = await storedDoc(page)
    expect(reloaded.version).toBe(4)
    expect(reloaded.wires).toEqual(saved.wires)
    if (startVersion === 3) {
      expect(reloaded.objects.find((o) => o.id === 'rich')).toMatchObject({ surface: 'card' })
    }
  })
}

test('bare clicks and jitter over overlapping frames create no wire; deliberate short drag works across zoom levels', async ({ page }) => {
  // Frame A (80..280, 120..240) overlaps Frame B (240..480, 100..300):
  // A's right connector dot at (298, 180) sits inside B's empty interior.
  const overlapBoard = {
    version: 2,
    title: 'Overlap',
    frames: [
      { id: 'a', name: 'Frame A', left: 80, top: 120, width: 200, height: 120 },
      { id: 'b', name: 'Frame B', left: 240, top: 100, width: 240, height: 200 },
    ],
    objects: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
  }
  await openBlank(page)
  await seedRaw(page, 2, overlapBoard)
  await openApp(page)
  const origin = await canvasOrigin(page)

  // 1. Select Frame A: bare click and 3px jitter on A's right connector dot inside B's interior -> zero wires
  await row(page, 'a').click()
  const rightPort = { x: origin.x + 298, y: origin.y + 180 }
  await page.mouse.click(rightPort.x, rightPort.y)
  await dragMouse(page, rightPort, { x: rightPort.x + 3, y: rightPort.y + 2 }, 3)
  expect((await storedDoc(page)).wires).toBeUndefined()
  await expect(undoButton(page)).toBeDisabled()

  // 2. W mode: bare click and 3px jitter inside the overlapping area (260, 180) -> zero wires
  await page.keyboard.press('w')
  await page.mouse.click(origin.x + 260, origin.y + 180)
  await dragMouse(page, { x: origin.x + 260, y: origin.y + 180 }, { x: origin.x + 263, y: origin.y + 182 }, 3)
  expect((await storedDoc(page)).wires).toBeUndefined()
  await expect(undoButton(page)).toBeDisabled()

  // 3. Deliberate short drag (14 screen px) from A's right port at 1x -> creates wire
  await page.keyboard.press('Escape')
  await row(page, 'a').click()
  await dragMouse(page, rightPort, { x: rightPort.x + 14, y: rightPort.y }, 4)
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(1)

  // 4. Undo, zoom out (-), and verify deliberate short screen-space drag still creates a wire in W mode
  await undoButton(page).click()
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toBeUndefined()
  await page.keyboard.press('-')
  await page.keyboard.press('-')
  await waitSaved(page)
  const vp = (await storedDoc(page)).viewport
  expect(vp.zoom).toBeLessThan(1)
  const ax = origin.x + 180 * vp.zoom + vp.panX
  const ay = origin.y + 180 * vp.zoom + vp.panY
  const bx = origin.x + 360 * vp.zoom + vp.panX
  const by = origin.y + 180 * vp.zoom + vp.panY
  await page.keyboard.press('w')
  // Bare click inside A at zoomed-out scale creates nothing
  await page.mouse.click(ax, ay)
  expect((await storedDoc(page)).wires).toBeUndefined()
  // Real drag from A to B at zoomed-out scale creates the wire
  await dragMouse(page, { x: ax, y: ay }, { x: bx, y: by }, 6)
  await waitSaved(page)
  expect((await storedDoc(page)).wires).toHaveLength(1)
})

for (const legacyVersion of [2, 3] as const) {
  test(`booting with a pre-fence wired v${legacyVersion} board atomically promotes it to v4 before editing`, async ({ page }) => {
    const preFenceWired = {
      ...fanOutBoard,
      version: legacyVersion,
      objects: legacyVersion === 3
        ? [...fanOutBoard.objects, { id: 'rich', type: 'text', text: 'Rich', left: 130, top: 300, angle: 0, width: 140, fontSize: 16, surface: 'card', frameId: 'c1' }]
        : fanOutBoard.objects,
      wires: [
        { id: 'w1', fromFrameId: 'hub', fromEdge: 'bottom', toFrameId: 'c1', toEdge: 'top' },
        { id: 'w2', fromFrameId: 'hub', fromEdge: 'bottom', toFrameId: 'c2', toEdge: 'top', arrow: true },
        { id: 'w3', fromFrameId: 'hub', fromEdge: 'bottom', toFrameId: 'c3', toEdge: 'top' },
      ],
    }
    await openBlank(page)
    await seedRaw(page, legacyVersion, preFenceWired)
    expect(await dbVersion(page)).toBe(legacyVersion)

    // Merely opening the app (no edits!) promotes the wired row to DB v4 and wire v4
    await openApp(page)
    expect(await dbVersion(page)).toBe(4)
    const promoted = await storedDoc(page)
    expect(promoted.version).toBe(4)
    expect(promoted.wires).toHaveLength(3)

    // Reloading preserves all 3 wires intact
    await page.reload()
    await expect(row(page, 'hub')).toBeVisible()
    expect((await storedDoc(page)).wires).toEqual(promoted.wires)
  })
}
