/**
 * Step 8c-3, cases the tests written first leave out (docs/agent-canvas-slice-8-plan.md). Rule D6 as
 * settled: while a layout frame is drawn as letting go would leave it, an agent's live picture shows the
 * board as it is drawn (Slice 6, L11), for a drag and for a side handle alike; each picture taken while the
 * gesture is held is compared with the one taken after letting go, which draws the frame the same way (D5,
 * H3). Rules D2, D4, D5 for a turned note, whose place is measured without re-wrapping it.
 */
import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { openApp, openBlank, quickBoardSaves, sceneToPage, seedRaw } from './helpers.ts'
import type { SeedAsset, View } from './helpers.ts'

test.beforeEach(quickBoardSaves)

interface PictureProbe {
  undoDepth: () => number
  box: (id: string) => { left: number; top: number; right: number; bottom: number } | null
  handle: (id: string, corner: string) => { x: number; y: number } | null
  select: (id: string) => void
  livePicture: (frameId: string) => Promise<string>
}

declare global {
  interface Window {
    __pictureProbe: PictureProbe
  }
}

async function installProbe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __pictureProbe?: PictureProbe
      __yurifulOnEditorInit?: (
        ed: {
          history: { index: number }
          canvas: {
            getObjects: () => Array<{
              setCoords: () => void
              oCoords: Record<string, { x: number; y: number } | undefined>
            }>
            setActiveObject: (o: unknown) => void
            requestRenderAll: () => void
            upperCanvasEl: HTMLElement
          }
          getDoc: () => { frames: Array<{ id: string; width: number }> }
          renderLivePicture: (frameId: string, showLabels: boolean, width: number) => Promise<{ blob: Blob }>
        },
        tools: {
          idOf: (x: unknown) => string | undefined
          boxOf: (x: unknown) => { left: number; top: number; right: number; bottom: number }
        },
      ) => void
    }
    w.__yurifulOnEditorInit = (ed, { idOf: pictureTestIdOf, boxOf: pictureTestBoxOf }) => {
      const find = (id: string) => ed.canvas.getObjects().find((x) => pictureTestIdOf(x) === id)
      w.__pictureProbe = {
        undoDepth: () => ed.history.index,
        box: (id) => {
          const o = find(id)
          return o ? pictureTestBoxOf(o) : null
        },
        select: (id) => {
          ed.canvas.setActiveObject(find(id))
          ed.canvas.requestRenderAll()
        },
        handle: (id, corner) => {
          const o = find(id)
          if (!o) return null
          o.setCoords()
          const r = ed.canvas.upperCanvasEl.getBoundingClientRect()
          const c = o.oCoords[corner]
          return c ? { x: r.left + c.x, y: r.top + c.y } : null
        },
        livePicture: async (frameId) => {
          const frame = ed.getDoc().frames.find((x) => x.id === frameId)!
          const picture = await ed.renderLivePicture(frameId, false, frame.width)
          return await new Promise<string>((resolve) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result as string)
            reader.readAsDataURL(picture.blob)
          })
        },
      }
    }
  })
}

const UNIT: View = { zoom: 1, panX: 0, panY: 0 }
const ASSETS: SeedAsset[] = [
  { id: 'a-wide', name: 'wide.png', width: 200, height: 100, seed: 1, pattern: 'quadrants' },
  { id: 'a-sq', name: 'sq.png', width: 120, height: 120, seed: 4, pattern: 'quadrants' },
]

const note = (id: string, left: number, top: number, text: string, extra: Record<string, unknown> = {}) => ({
  type: 'text',
  id,
  left,
  top,
  angle: 0,
  text,
  fontSize: 18,
  width: 180,
  ...extra,
})

const image = (id: string, frameId: string, assetId: string, extra: Record<string, unknown> = {}) => ({
  type: 'image',
  id,
  assetId,
  left: 0,
  top: 0,
  angle: 0,
  scaleX: 1,
  scaleY: 1,
  frameId,
  ...extra,
})

async function openBoard(page: Page, frames: unknown[], objects: unknown[]) {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openBlank(page)
  await seedRaw(page, 2, { version: 2, title: 'Preview picture', frames, objects, viewport: UNIT }, ASSETS)
  await page.evaluate(() => localStorage.removeItem('yuriful.prefs.v1'))
  await installProbe(page)
  await openApp(page)
  return { errors, at: await sceneToPage(page, UNIT) }
}

const afterFrame = (page: Page) =>
  page.evaluate(async () => {
    await new Promise<number>((resolve) => requestAnimationFrame(resolve))
    await new Promise<number>((resolve) => requestAnimationFrame(resolve))
  })

const box = async (page: Page, id: string) => {
  const b = await page.evaluate((id) => window.__pictureProbe.box(id), id)
  if (!b) throw new Error(`no box for ${id}`)
  return b
}
const picture = (page: Page, frameId: string) => page.evaluate((id) => window.__pictureProbe.livePicture(id), frameId)
const undoDepth = (page: Page) => page.evaluate(() => window.__pictureProbe.undoDepth())

test('D6: a card held outside its frame: the live picture shows the frame closed up, as letting go leaves it', async ({ page }) => {
  const o = await openBoard(
    page,
    [{ id: 'f1', name: 'f1', left: 100, top: 60, width: 300, height: 520, layout: 'column' }],
    [image('a', 'f1', 'a-wide'), image('b', 'f1', 'a-wide'), image('c', 'f1', 'a-wide')],
  )
  const before = await picture(page, 'f1')
  const bTop = (await box(page, 'b')).top
  const a = await box(page, 'a')
  const from = o.at((a.left + a.right) / 2, (a.top + a.bottom) / 2)
  const to = o.at(900, 300)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 10 })
  await afterFrame(page)
  expect((await box(page, 'b')).top).toBeLessThan(bTop - 50) // the frame is drawn closed up
  const during = await picture(page, 'f1')

  await page.mouse.up()
  await expect.poll(() => undoDepth(page)).toBe(1)
  await afterFrame(page)
  const after = await picture(page, 'f1')

  expect(during).not.toBe(before)
  expect(during).toBe(after)
  expect(o.errors).toEqual([])
})

test('D6, H3: a side handle held: the live picture shows the card two columns wide, as letting go leaves it', async ({ page }) => {
  await openBoard(
    page,
    [{ id: 'm', name: 'm', left: 100, top: 60, width: 506, height: 560, layout: 'masonry', columns: 3 }],
    [image('p1', 'm', 'a-wide', { column: 0 }), image('p2', 'm', 'a-sq', { column: 1 }), image('p3', 'm', 'a-sq', { column: 0 })],
  )
  const before = await picture(page, 'm')
  await page.evaluate(() => window.__pictureProbe.select('p1'))
  await afterFrame(page)
  const handle = await page.evaluate(() => window.__pictureProbe.handle('p1', 'mr'))
  expect(handle).not.toBeNull()
  const p1 = await box(page, 'p1')
  await page.mouse.move(handle!.x, handle!.y)
  await page.mouse.down()
  await page.mouse.move(handle!.x + (p1.right - p1.left) * 0.9, handle!.y, { steps: 8 })
  await afterFrame(page)
  const held = await box(page, 'p1')
  expect(held.right - held.left).toBeGreaterThan((p1.right - p1.left) * 1.8) // drawn two columns wide
  const during = await picture(page, 'm')

  await page.mouse.up()
  await expect.poll(() => undoDepth(page)).toBe(1)
  await afterFrame(page)
  const after = await picture(page, 'm')

  expect(during).not.toBe(before)
  expect(during).toBe(after)
})

test('D2, D4, D5: a turned note dragged into a column opens the place the column gives it, and no other card moves at release', async ({ page }) => {
  const o = await openBoard(
    page,
    [{ id: 'f1', name: 'f1', left: 100, top: 60, width: 300, height: 760, layout: 'column' }],
    [image('a', 'f1', 'a-wide'), image('b', 'f1', 'a-wide'), note('n', 640, 200, 'A turned note with a few words on two lines', { angle: 20, width: 200 })],
  )
  const a = await box(page, 'a')
  const nBefore = await box(page, 'n')
  const n = nBefore
  const from = o.at((n.left + n.right) / 2, (n.top + n.bottom) / 2)
  const to = o.at(250, a.top + (a.bottom - a.top) * 0.8)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 10 })
  await afterFrame(page)
  const heldA = await box(page, 'a')
  const heldB = await box(page, 'b')
  const heldN = await box(page, 'n')
  expect(heldB.top).toBeGreaterThan(a.bottom + 24 + 20) // room opened under a
  expect(heldN.right - heldN.left).toBeCloseTo(nBefore.right - nBefore.left, 0) // the note keeps its own size (D4)

  await page.mouse.up()
  await expect.poll(() => undoDepth(page)).toBe(1)
  await afterFrame(page)
  const afterA = await box(page, 'a')
  const afterB = await box(page, 'b')
  const afterN = await box(page, 'n')
  for (const [label, held, after] of [['a', heldA, afterA], ['b', heldB, afterB]] as const) {
    expect(Math.abs(after.top - held.top), `${label}.top`).toBeLessThanOrEqual(0.6)
    expect(Math.abs(after.left - held.left), `${label}.left`).toBeLessThanOrEqual(0.6)
  }
  // The note fills the place it was given: its box ends a gap above b.
  expect(Math.abs(afterB.top - 12 - afterN.bottom)).toBeLessThanOrEqual(0.6)
  expect(afterN.right - afterN.left).toBeGreaterThan(nBefore.right - nBefore.left + 20) // fitted to the column on release
  expect(o.errors).toEqual([])
})
