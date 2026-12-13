/**
 * Real-browser rule tests for Step 8c-3: side handles and two-column cards
 * (docs/agent-canvas-slice-8-plan.md, rules H1 to H7, Y15, Y29, Y32, Y39, M4, M5, G1, G2, L5).
 * Written before the implementation; mirrors e2e/frameLayout.spec.ts and e2e/frameLayoutGrid.spec.ts.
 */
import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import {
  LAYOUT_GAP,
  LAYOUT_PAD,
  arrange,
  columnWidth,
  shownColumns,
} from '../src/model/frameLayout.ts'
import type { Fit, FrameLayout, LayoutFrame, LayoutPiece, Placed } from '../src/model/frameLayout.ts'
import {
  APP_READY_MS,
  waitAutosaveQuiet,
  openApp,
  openBlank,
  quickBoardSaves,
  redoButton,
  sceneToPage,
  seedRaw,
  snapshotIdb,
  undoButton,
  waitSaved,
} from './helpers.ts'
import type { SeedAsset, StoredBoard, StoredFrame, StoredObject, View } from './helpers.ts'

test.beforeEach(quickBoardSaves)

// ---- Local types & probe (copied from e2e/frameLayoutGrid.spec.ts, no edits there) ----------

type LayoutStoredFrame = StoredFrame & { layout?: FrameLayout; columns?: number }
type LayoutStoredObject = StoredObject & { span?: 2; column?: number }
type LayoutStoredBoard = Omit<StoredBoard, 'frames' | 'objects'> & {
  frames?: LayoutStoredFrame[]
  objects: LayoutStoredObject[]
}

interface SceneRect {
  left: number
  top: number
  width: number
  height: number
  right: number
  bottom: number
}

interface HandlesLayoutProbe {
  doc: () => LayoutStoredBoard
  state: () => {
    viewport: View
    canUndo: boolean
    canRedo: boolean
    undoDepth: number
    dirty: boolean
    selected: string[]
  }
  controls: () => {
    hasControls: boolean
    visible: Record<string, boolean>
    coords: Record<string, { x: number; y: number }>
  } | null
  sceneRect: (id: string) => SceneRect | null
  boardToPage: (x: number, y: number) => { x: number; y: number } | null
}

declare global {
  interface Window {
    __handlesLayoutProbe: HandlesLayoutProbe
  }
}

async function installProbe(page: Page) {
  await page.addInitScript(() => {
    type FabricObj = {
      hasControls?: boolean
      controls?: Record<string, unknown>
      oCoords?: Record<string, { x: number; y: number }>
      setCoords: () => void
      isControlVisible?: (k: string) => boolean
    }
    type ProbeEditor = {
      getDoc: () => LayoutStoredBoard
      getViewport: () => View
      history: { canUndo: boolean; canRedo: boolean; index: number }
      autosaver: { hasUnsavedChanges: boolean }
      canvas: {
        getActiveObjects: () => FabricObj[]
        getActiveObject: () => FabricObj | null | undefined
        upperCanvasEl: HTMLCanvasElement
      }
    }
    type Tools = { idOf: (o: unknown) => string | undefined }
    ;(window as unknown as { __yurifulOnEditorInit?: (ed: ProbeEditor, tools: Tools) => void }).__yurifulOnEditorInit = (
      ed,
      { idOf },
    ) => {
      window.__handlesLayoutProbe = {
        doc: () => ed.getDoc(),
        state: () => ({
          viewport: ed.getViewport(),
          canUndo: ed.history.canUndo,
          canRedo: ed.history.canRedo,
          undoDepth: ed.history.index,
          dirty: ed.autosaver.hasUnsavedChanges,
          selected: ed.canvas
            .getActiveObjects()
            .map((o) => idOf(o))
            .filter((id): id is string => Boolean(id)),
        }),
        controls: () => {
          const a = ed.canvas.getActiveObject()
          if (!a) return null
          a.setCoords()
          const r = ed.canvas.upperCanvasEl.getBoundingClientRect()
          const visible: Record<string, boolean> = {}
          const coords: Record<string, { x: number; y: number }> = {}
          for (const k of Object.keys(a.controls ?? {})) {
            visible[k] = typeof a.isControlVisible === 'function' ? a.isControlVisible(k) : true
          }
          for (const [k, c] of Object.entries(a.oCoords ?? {})) {
            coords[k] = { x: r.left + c.x, y: r.top + c.y }
          }
          return { hasControls: !!a.hasControls, visible, coords }
        },
        sceneRect: (id) => {
          const el = document.querySelector('.scene-objects [data-id="' + id + '"]')
          const host = document.querySelector('.canvas-host')
          if (!el || !host) return null
          const r = el.getBoundingClientRect()
          const h = host.getBoundingClientRect()
          const vp = ed.getViewport()
          const left = (r.left - h.left - vp.panX) / vp.zoom
          const top = (r.top - h.top - vp.panY) / vp.zoom
          const width = r.width / vp.zoom
          const height = r.height / vp.zoom
          return { left, top, width, height, right: left + width, bottom: top + height }
        },
        boardToPage: (x, y) => {
          const host = document.querySelector('.canvas-host')
          if (!host) return null
          const h = host.getBoundingClientRect()
          const vp = ed.getViewport()
          return { x: h.left + x * vp.zoom + vp.panX, y: h.top + y * vp.zoom + vp.panY }
        },
      }
    }
  })
}

// ---- Fixtures & helpers (adapted from e2e/frameLayoutGrid.spec.ts) --------------------------

const UNIT: View = { zoom: 1, panX: 0, panY: 0 }
// PIC_SHORT (200x60, aspect 3.333) fits a 2-col Grid slot (312x150) at full 312 width (height 93.6 <= 150).
const PIC_SHORT: SeedAsset = { id: 'a-short', name: 'short.png', width: 200, height: 60, seed: 1 }
const PIC_WIDE: SeedAsset = { id: 'a-wide', name: 'wide.png', width: 200, height: 100, seed: 2 }
const PIC_SQ: SeedAsset = { id: 'a-sq', name: 'sq.png', width: 120, height: 120, seed: 3 }
const ALL_ASSETS: SeedAsset[] = [PIC_SHORT, PIC_WIDE, PIC_SQ]

const frameRec = (id: string, left: number, top: number, width: number, height: number, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  left,
  top,
  width,
  height,
  ...extra,
})

const imageRec = (id: string, left: number, top: number, extra: Record<string, unknown> = {}) => ({
  type: 'image',
  id,
  assetId: 'a-short',
  left,
  top,
  angle: 0,
  scaleX: 1,
  scaleY: 1,
  ...extra,
})

const textRec = (id: string, left: number, top: number, text: string, extra: Record<string, unknown> = {}) => ({
  type: 'text',
  id,
  left,
  top,
  angle: 0,
  text,
  fontSize: 20,
  width: 150,
  ...extra,
})

interface Opened {
  errors: string[]
  at: (x: number, y: number) => { x: number; y: number }
}

async function openBoard(
  page: Page,
  frames: unknown[],
  objects: Array<{ assetId?: string; height?: unknown; blocks?: unknown; surface?: unknown } & Record<string, unknown>>,
  opts: { view?: View; assets?: SeedAsset[] } = {},
): Promise<Opened> {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const view = opts.view ?? UNIT
  const version = objects.some((o) => o.height !== undefined || o.blocks !== undefined || o.surface !== undefined) ? 3 : 2
  // Seed only assets referenced by the board so opening never prunes unused assets from IndexedDB.
  const usedIds = new Set(objects.map((o) => o.assetId).filter((id): id is string => typeof id === 'string'))
  const assets = opts.assets ?? ALL_ASSETS.filter((a) => usedIds.has(a.id))
  await openBlank(page)
  await seedRaw(page, version, { version, title: 'Side handles', frames, objects, viewport: view }, assets)
  await installProbe(page)
  await openApp(page)
  return { errors, at: await sceneToPage(page, view) }
}

const probeDoc = (page: Page) => page.evaluate(() => window.__handlesLayoutProbe.doc())
const probeState = (page: Page) => page.evaluate(() => window.__handlesLayoutProbe.state())
const probeControls = (page: Page) => page.evaluate(() => window.__handlesLayoutProbe.controls())
const probeSceneRect = (page: Page, id: string) => page.evaluate((id) => window.__handlesLayoutProbe.sceneRect(id), id)
const boardToPage = async (page: Page, x: number, y: number) => {
  const pt = await page.evaluate(([bx, by]) => window.__handlesLayoutProbe.boardToPage(bx, by), [x, y] as const)
  if (!pt) throw new Error('canvas-host not found')
  return pt
}
const nextFrame = (page: Page) =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

const inspector = (page: Page) => page.locator('.inspector')
const columnsGroup = (page: Page) => inspector(page).getByRole('group', { name: 'Columns', exact: true })
const fewerColumnsBtn = (page: Page) => columnsGroup(page).getByRole('button', { name: 'Fewer columns', exact: true })
const moreColumnsBtn = (page: Page) => columnsGroup(page).getByRole('button', { name: 'More columns', exact: true })
const layersList = (page: Page) => page.getByRole('listbox', { name: 'Layers', exact: true })
const row = (page: Page, id: string) => layersList(page).locator(`[data-layer-id="${id}"]`)

const objOf = (doc: LayoutStoredBoard, id: string): LayoutStoredObject => {
  const found = doc.objects.find((o) => o.id === id)
  if (!found) throw new Error(`no object ${id}`)
  return found
}

const overlapArea = (a: SceneRect, b: SceneRect) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

const CORNER_AND_VERT = ['tl', 'tr', 'bl', 'br', 'mt', 'mb'] as const
const ALL_SIZE = ['tl', 'tr', 'bl', 'br', 'ml', 'mr', 'mt', 'mb'] as const

/**
 * Selects `id`, confirms its `corner` (`ml` or `mr`) handle is visible, presses down on it, and
 * returns helpers to drag to a given `draggedWidth` (measured from the opposite edge of the card's
 * starting place, rule H2), release, or cancel with Esc.
 */
async function grabSideHandle(page: Page, id: string, corner: 'ml' | 'mr') {
  await row(page, id).click()
  const ctrl = (await probeControls(page))!
  expect(ctrl, `${id} has active controls`).not.toBeNull()
  expect(ctrl.hasControls, `${id} hasControls`).toBe(true)
  expect(ctrl.visible[corner], `${id} handle ${corner} must be visible`).toBe(true)
  const handlePt = ctrl.coords[corner]
  expect(handlePt, `${id} handle ${corner} coords`).toBeDefined()

  const startRect = (await probeSceneRect(page, id))!
  expect(startRect, `${id} sceneRect`).not.toBeNull()
  const oppositeX = corner === 'mr' ? startRect.left : startRect.right
  const midY = startRect.top + startRect.height / 2

  await page.mouse.move(handlePt!.x, handlePt!.y)
  await page.mouse.down()

  const moveToWidth = async (draggedWidth: number, steps = 6) => {
    const boardX = corner === 'mr' ? oppositeX + draggedWidth : oppositeX - draggedWidth
    const pt = await boardToPage(page, boardX, midY)
    await page.mouse.move(pt.x, pt.y, { steps })
    await nextFrame(page)
  }

  const release = async () => {
    await page.mouse.up()
    await nextFrame(page)
  }

  return { startRect, moveToWidth, release }
}

/** Pulls `id`'s `ml` or `mr` handle to `draggedWidth` and releases. */
async function pullHandleToWidth(page: Page, id: string, corner: 'ml' | 'mr', draggedWidth: number) {
  const held = await grabSideHandle(page, id, corner)
  await held.moveToWidth(draggedWidth)
  await held.release()
}

/** Waits for the board to save, reloads, and confirms the board opens identically with no write. */
async function reloadAndVerifyNoWrite(page: Page, expectedDoc: LayoutStoredBoard) {
  await waitSaved(page)
  const idbBefore = await snapshotIdb(page)
  await page.reload()
  await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
  await expect.poll(async () => (await probeDoc(page)).frames?.length).toBe(expectedDoc.frames?.length ?? 0)
  expect(await probeDoc(page)).toEqual(expectedDoc)
  expect((await probeState(page)).undoDepth).toBe(0)
  expect((await probeState(page)).dirty).toBe(false)
  await waitAutosaveQuiet(page, test.info())
  expect(await snapshotIdb(page)).toEqual(idbBefore)
}

/** Engine `Fit` matching the editor for upright uncaptioned images of known natural dimensions. */
function imageFit(byId: ReadonlyMap<string, SeedAsset>): Fit {
  return (id, width, height) => {
    const a = byId.get(id)!
    let scale = width / a.width
    if (height !== undefined && a.height * scale > height) scale = height / a.height
    return { width: a.width * scale, height: a.height * scale }
  }
}

async function readAllRects(page: Page, ids: readonly string[]): Promise<Record<string, SceneRect>> {
  const entries = await Promise.all(ids.map(async (id) => [id, (await probeSceneRect(page, id))!] as const))
  return Object.fromEntries(entries)
}

function expectRectsMatchPlaced(rects: Readonly<Record<string, SceneRect>>, placed: readonly Placed[], label: string, tolerance = 1.5) {
  for (const p of placed) {
    const r = rects[p.id]!
    expect(Math.abs(r.left - p.left), `${label} ${p.id} left (${r.left} vs ${p.left})`).toBeLessThanOrEqual(tolerance)
    expect(Math.abs(r.top - p.top), `${label} ${p.id} top (${r.top} vs ${p.top})`).toBeLessThanOrEqual(tolerance)
    expect(Math.abs(r.width - p.width), `${label} ${p.id} width (${r.width} vs ${p.width})`).toBeLessThanOrEqual(tolerance)
    expect(Math.abs(r.height - p.height), `${label} ${p.id} height (${r.height} vs ${p.height})`).toBeLessThanOrEqual(tolerance)
  }
}

// =================================================================================================
// H1: Which cards show side handles
// =================================================================================================

test.describe('H1: which cards show side handles', () => {
  test('H1: a picture and a note in a three-column Masonry or Grid frame show left, right and turn handles only', async ({ page }) => {
    const fMas = frameRec('f-mas', 40, 60, 506, 420, { layout: 'masonry', columns: 3 })
    const fGrid = frameRec('f-grid', 590, 60, 506, 420, { layout: 'grid', columns: 3 })
    const o = await openBoard(
      page,
      [fMas, fGrid],
      [
        imageRec('mas-pic', 56, 76, { frameId: 'f-mas', assetId: 'a-short', column: 0 }),
        textRec('mas-note', 218, 76, 'Masonry note', { frameId: 'f-mas', column: 1 }),
        imageRec('grid-pic', 606, 76, { frameId: 'f-grid', assetId: 'a-short' }),
        textRec('grid-note', 768, 76, 'Grid note', { frameId: 'f-grid' }),
      ],
    )

    for (const id of ['mas-pic', 'mas-note', 'grid-pic', 'grid-note']) {
      await row(page, id).click()
      const c = (await probeControls(page))!
      expect(c.hasControls, id).toBe(true)
      expect(c.visible.ml, `${id} ml`).toBe(true)
      expect(c.visible.mr, `${id} mr`).toBe(true)
      expect(c.visible.mtr, `${id} mtr`).toBe(true)
      for (const h of CORNER_AND_VERT) {
        if (h in c.visible) expect(c.visible[h], `${id} handle ${h}`).toBe(false)
      }
      expect(c.coords.ml, `${id} ml coords`).toBeDefined()
      expect(c.coords.mr, `${id} mr coords`).toBeDefined()
    }
    expect(o.errors).toEqual([])
  })

  test('H1: a caption, a Column card, a narrow one-column Masonry or Grid card, a locked card, and a two-card selection show no side handles', async ({ page }) => {
    const fMas = frameRec('f-mas', 40, 40, 506, 320, { layout: 'masonry', columns: 3 })
    const fGrid = frameRec('f-grid', 590, 40, 506, 320, { layout: 'grid', columns: 3 })
    const fCol = frameRec('f-col', 40, 400, 240, 320, { layout: 'column' })
    const fNarrowMas = frameRec('f-nmas', 310, 400, 220, 320, { layout: 'masonry', columns: 3 }) // shows 1 col
    const fNarrowGrid = frameRec('f-ngrid', 560, 400, 220, 320, { layout: 'grid', columns: 3 }) // shows 1 col
    const fOneMas = frameRec('f-one', 810, 400, 300, 320, { layout: 'masonry', columns: 1 }) // 1 col set

    expect(shownColumns(220, 3)).toBe(1)

    const o = await openBoard(
      page,
      [fMas, fGrid, fCol, fNarrowMas, fNarrowGrid, fOneMas],
      [
        imageRec('m-pic', 56, 56, { frameId: 'f-mas', assetId: 'a-sq', column: 0 }),
        textRec('m-cap', 56, 210, 'Masonry cap', { frameId: 'f-mas', captionOf: 'm-pic', fontSize: 14 }),
        imageRec('m-pic2', 218, 56, { frameId: 'f-mas', assetId: 'a-sq', column: 1 }),
        imageRec('m-locked', 380, 56, { frameId: 'f-mas', assetId: 'a-sq', column: 2, locked: true }),
        imageRec('g-pic', 606, 56, { frameId: 'f-grid', assetId: 'a-sq' }),
        textRec('g-cap', 606, 210, 'Grid cap', { frameId: 'f-grid', captionOf: 'g-pic', fontSize: 14 }),
        imageRec('g-pic2', 768, 56, { frameId: 'f-grid', assetId: 'a-sq' }),
        textRec('g-locked', 930, 56, 'Locked grid note', { frameId: 'f-grid', locked: true }),
        imageRec('c-pic', 56, 416, { frameId: 'f-col', assetId: 'a-short' }),
        textRec('c-note', 56, 500, 'Col note', { frameId: 'f-col' }),
        imageRec('nm-pic', 326, 416, { frameId: 'f-nmas', assetId: 'a-short' }),
        textRec('ng-note', 576, 416, 'Narrow grid note', { frameId: 'f-ngrid' }),
        imageRec('one-pic', 826, 416, { frameId: 'f-one', assetId: 'a-short' }),
      ],
    )

    // Captions selected alone have no side handle (and no size handle).
    for (const id of ['m-cap', 'g-cap']) {
      await row(page, id).click()
      const c = (await probeControls(page))!
      expect(c.visible.ml, `${id} ml`).toBe(false)
      expect(c.visible.mr, `${id} mr`).toBe(false)
      for (const h of CORNER_AND_VERT) {
        if (h in c.visible) expect(c.visible[h], `${id} handle ${h}`).toBe(false)
      }
    }

    // Column frame, narrow 1-shown Masonry/Grid, and 1-column Masonry: turn handle only.
    for (const id of ['c-pic', 'c-note', 'nm-pic', 'ng-note', 'one-pic']) {
      await row(page, id).click()
      const c = (await probeControls(page))!
      expect(c.hasControls, id).toBe(true)
      expect(c.visible.mtr, `${id} mtr`).toBe(true)
      for (const h of ALL_SIZE) {
        if (h in c.visible) expect(c.visible[h], `${id} handle ${h}`).toBe(false)
      }
    }

    // Locked cards have no handles at all.
    for (const id of ['m-locked', 'g-locked']) {
      await row(page, id).click()
      const c = (await probeControls(page))!
      expect(c.hasControls, `${id} locked hasControls`).toBe(false)
    }

    // Two cards selected together have no side handles.
    for (const [first, second] of [
      ['m-pic', 'm-pic2'],
      ['g-pic', 'g-pic2'],
    ] as const) {
      await row(page, first).click()
      await row(page, second).click({ modifiers: ['Shift'] })
      const c = (await probeControls(page))!
      expect(c.visible.ml, `${first}+${second} ml`).toBe(false)
      expect(c.visible.mr, `${first}+${second} mr`).toBe(false)
    }
    expect(o.errors).toEqual([])
  })

  test('H1: lowering columns to 1 hides side handles on Masonry and Grid cards, and raising back to 2 shows them again', async ({ page }) => {
    const fMas = frameRec('f-mas', 40, 60, 506, 360, { layout: 'masonry', columns: 2 })
    const fGrid = frameRec('f-grid', 590, 60, 506, 360, { layout: 'grid', columns: 2 })
    const o = await openBoard(
      page,
      [fMas, fGrid],
      [
        imageRec('m-pic', 56, 76, { frameId: 'f-mas', assetId: 'a-short', column: 0 }),
        imageRec('g-pic', 606, 76, { frameId: 'f-grid', assetId: 'a-short' }),
      ],
    )

    for (const [frameId, cardId] of [
      ['f-mas', 'm-pic'],
      ['f-grid', 'g-pic'],
    ] as const) {
      await row(page, cardId).click()
      expect((await probeControls(page))!.visible.mr, `${cardId} initial mr`).toBe(true)

      await row(page, frameId).click()
      await fewerColumnsBtn(page).click()
      await row(page, cardId).click()
      const oneCol = (await probeControls(page))!
      expect(oneCol.visible.ml, `${cardId} 1-col ml`).toBe(false)
      expect(oneCol.visible.mr, `${cardId} 1-col mr`).toBe(false)
      expect(oneCol.visible.mtr, `${cardId} 1-col mtr`).toBe(true)

      await row(page, frameId).click()
      await moreColumnsBtn(page).click()
      await row(page, cardId).click()
      const twoCol = (await probeControls(page))!
      expect(twoCol.visible.ml, `${cardId} 2-col ml`).toBe(true)
      expect(twoCol.visible.mr, `${cardId} 2-col mr`).toBe(true)
    }
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// H2 & H3: Dragged-width threshold and live preview while pulling (Masonry and Grid)
// =================================================================================================

test.describe('H2, H3: live snapping at 1.5 columns while pulling', () => {
  for (const layout of ['masonry', 'grid'] as const) {
    test(`H2, H3 (${layout}): pulling a card's right handle snaps live at 1.5 columns, flows all cards to engine places, keeps picture proportions, and never shows an intermediate width`, async ({ page }) => {
      const f: LayoutFrame = { left: 60, top: 60, width: 506, height: 540 }
      const colW = columnWidth(f.width, 3) // 150
      const twoColW = 2 * colW + LAYOUT_GAP // 312
      const ratio = PIC_SHORT.width / PIC_SHORT.height // 200 / 60

      const assetMap = new Map<string, SeedAsset>([
        ['a', PIC_SHORT],
        ['b', PIC_SQ],
        ['c', PIC_WIDE],
        ['d', PIC_SQ],
        ['e', PIC_WIDE],
      ])
      const ids = ['a', 'b', 'c', 'd', 'e'] as const
      const pieces = (aSpan?: 2): LayoutPiece[] => [
        { id: 'a', aspect: PIC_SHORT.width / PIC_SHORT.height, ...(layout === 'masonry' && { column: 0 }), ...(aSpan && { span: aSpan }) },
        { id: 'b', aspect: PIC_SQ.width / PIC_SQ.height, ...(layout === 'masonry' && { column: 1 }) },
        { id: 'c', aspect: PIC_WIDE.width / PIC_WIDE.height, ...(layout === 'masonry' && { column: 2 }) },
        { id: 'd', aspect: PIC_SQ.width / PIC_SQ.height, ...(layout === 'masonry' && { column: 0 }) },
        { id: 'e', aspect: PIC_WIDE.width / PIC_WIDE.height, ...(layout === 'masonry' && { column: 1 }) },
      ]
      const expectedOne = arrange(f, { layout, columns: 3, rowHeight: 180 }, pieces(), imageFit(assetMap))
      const expectedTwo = arrange(f, { layout, columns: 3, rowHeight: 180 }, pieces(2), imageFit(assetMap))

      const o = await openBoard(
        page,
        [frameRec('f1', f.left, f.top, f.width, f.height, { layout, columns: 3 })],
        [
          imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-short', ...(layout === 'masonry' && { column: 0 }) }),
          imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-sq', ...(layout === 'masonry' && { column: 1 }) }),
          imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-wide', ...(layout === 'masonry' && { column: 2 }) }),
          imageRec('d', 0, 0, { frameId: 'f1', assetId: 'a-sq', ...(layout === 'masonry' && { column: 0 }) }),
          imageRec('e', 0, 0, { frameId: 'f1', assetId: 'a-wide', ...(layout === 'masonry' && { column: 1 }) }),
        ],
      )

      const initialRects = await readAllRects(page, ids)
      expectRectsMatchPlaced(initialRects, expectedOne, `${layout} initial`)

      const held = await grabSideHandle(page, 'a', 'mr')

      const assertNeverIntermediate = (r: SceneRect, sample: string) => {
        const nearOne = Math.abs(r.width - colW) <= 1.5
        const nearTwo = Math.abs(r.width - twoColW) <= 1.5
        expect(nearOne || nearTwo, `${sample}: width ${r.width} must be ${colW} or ${twoColW}, never in between`).toBe(true)
        expect(Math.abs(r.width / r.height - ratio), `${sample}: aspect ratio kept`).toBeLessThanOrEqual(0.05)
      }

      // 1. Pull slowly right, staying under 1.5 * 150 = 225: frame stays as it began.
      for (const w of [165, 220]) {
        await held.moveToWidth(w, 4)
        const rects = await readAllRects(page, ids)
        assertNeverIntermediate(rects.a!, `${layout} under w=${w}`)
        expect(Math.abs(rects.a!.width - colW), `${layout} under w=${w} stays 1 col`).toBeLessThanOrEqual(1.5)
        expectRectsMatchPlaced(rects, expectedOne, `${layout} under w=${w}`)
      }

      // 2. Pull past 1.5 * 150 = 225, still holding: snaps to 2 cols + gap and flows every card.
      for (const w of [232, 345]) {
        await held.moveToWidth(w, 4)
        const rects = await readAllRects(page, ids)
        assertNeverIntermediate(rects.a!, `${layout} over w=${w}`)
        expect(Math.abs(rects.a!.width - twoColW), `${layout} over w=${w} snaps to 2 cols`).toBeLessThanOrEqual(1.5)
        expectRectsMatchPlaced(rects, expectedTwo, `${layout} over w=${w}`)
      }

      // 3. Pull back under 225 while still holding: frame returns to its starting 1-col layout.
      for (const w of [218, 165]) {
        await held.moveToWidth(w, 4)
        const rects = await readAllRects(page, ids)
        assertNeverIntermediate(rects.a!, `${layout} back w=${w}`)
        expect(Math.abs(rects.a!.width - colW), `${layout} back w=${w} back to 1 col`).toBeLessThanOrEqual(1.5)
        expectRectsMatchPlaced(rects, expectedOne, `${layout} back w=${w}`)
      }

      await held.release()
      expect(o.errors).toEqual([])
    })
  }
})

// =================================================================================================
// H6: Letting go, undo/redo, no-op pull, mid-pull isolation, Esc, reload with no write
// =================================================================================================

test.describe('H6: release, undo/redo, no-op pull, mid-pull isolation and Esc', () => {
  test('H6: letting go at two columns stores span: 2 in one undo step, matches held preview, keeps getDoc and storage unchanged while held, undoes/redoes cleanly, and reloads with no write', { tag: '@save-timing' }, async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 540, { layout: 'masonry', columns: 3 })
    const colW = columnWidth(f.width, 3) // 150
    const twoColW = 2 * colW + LAYOUT_GAP // 312
    const ids = ['a', 'b', 'c', 'd'] as const

    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-short', column: 0 }),
        imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 1 }),
        imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-wide', column: 2 }),
        imageRec('d', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 0 }),
      ],
    )
    const beforeDoc = await probeDoc(page)
    const beforeIdb = await snapshotIdb(page)

    const held = await grabSideHandle(page, 'a', 'mr')
    await held.moveToWidth(260)

    // Still holding: preview shows 2 columns, but getDoc, undoDepth, dirty and IndexedDB are unchanged.
    const previewRects = await readAllRects(page, ids)
    expect(Math.abs(previewRects.a!.width - twoColW)).toBeLessThanOrEqual(1.5)
    expect(await probeDoc(page)).toEqual(beforeDoc)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    await page.waitForTimeout(700) // past the 500ms autosave debounce
    expect(await snapshotIdb(page)).toEqual(beforeIdb)

    // Let go: span: 2 stored, arranged exactly as drawn while held, 1 undo step.
    await held.release()
    await expect.poll(async () => objOf(await probeDoc(page), 'a').span).toBe(2)
    const afterDoc = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)

    const releasedRects = await readAllRects(page, ids)
    for (const id of ids) {
      expect(Math.abs(releasedRects[id]!.left - previewRects[id]!.left), `${id} left matches preview`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(releasedRects[id]!.top - previewRects[id]!.top), `${id} top matches preview`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(releasedRects[id]!.width - previewRects[id]!.width), `${id} width matches preview`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(releasedRects[id]!.height - previewRects[id]!.height), `${id} height matches preview`).toBeLessThanOrEqual(1.5)
    }

    // Undo restores the starting board exactly; Redo restores the two-column board exactly.
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'a').span).toBeUndefined()
    expect(await probeDoc(page)).toEqual(beforeDoc)
    expect((await probeState(page)).undoDepth).toBe(0)

    await redoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'a').span).toBe(2)
    expect(await probeDoc(page)).toEqual(afterDoc)
    expect((await probeState(page)).undoDepth).toBe(1)

    // Reload opens the two-column board identically with no write.
    await reloadAndVerifyNoWrite(page, afterDoc)
    expect(o.errors).toEqual([])
  })

  test('H6: pulling without crossing 1.5 columns — or crossing and returning under before release — makes no undo step and does not mark the board changed', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 500, { layout: 'masonry', columns: 3 })
    const twoColW = 2 * columnWidth(f.width, 3) + LAYOUT_GAP

    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-short', column: 0 }),
        imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 1 }),
      ],
    )
    const beforeDoc = await probeDoc(page)
    const beforeIdb = await snapshotIdb(page)

    // 1. Pull staying under 225 and release.
    await pullHandleToWidth(page, 'a', 'mr', 200)
    expect(await probeDoc(page)).toEqual(beforeDoc)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)

    // 2. Pull past 225 (preview widens), then return under 225 before releasing.
    const held = await grabSideHandle(page, 'a', 'mr')
    await held.moveToWidth(270)
    expect(Math.abs((await probeSceneRect(page, 'a'))!.width - twoColW)).toBeLessThanOrEqual(1.5)
    await held.moveToWidth(180)
    await held.release()

    expect(await probeDoc(page)).toEqual(beforeDoc)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(beforeIdb)
    expect(o.errors).toEqual([])
  })

  test('H6, Y32: pressing Esc while holding a side handle past 1.5 columns puts the frame back exactly with no undo step and no write', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 540, { layout: 'masonry', columns: 3 })
    const twoColW = 2 * columnWidth(f.width, 3) + LAYOUT_GAP
    const ids = ['a', 'b', 'c'] as const

    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-short', column: 0 }),
        imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 1 }),
        imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 0 }),
      ],
    )
    const beforeDoc = await probeDoc(page)
    const beforeIdb = await snapshotIdb(page)
    const beforeRects = await readAllRects(page, ids)

    const held = await grabSideHandle(page, 'a', 'mr')
    await held.moveToWidth(270)

    // Preview is active while held.
    expect(Math.abs((await probeSceneRect(page, 'a'))!.width - twoColW)).toBeLessThanOrEqual(1.5)
    expect((await probeSceneRect(page, 'b'))!.top).toBeGreaterThan(beforeRects.b!.top + 10)

    // Press Esc while still holding, then release pointer.
    await page.keyboard.press('Escape')
    await nextFrame(page)
    await held.release()

    const afterRects = await readAllRects(page, ids)
    for (const id of ids) {
      expect(Math.abs(afterRects[id]!.left - beforeRects[id]!.left), `${id} left restored`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(afterRects[id]!.top - beforeRects[id]!.top), `${id} top restored`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(afterRects[id]!.width - beforeRects[id]!.width), `${id} width restored`).toBeLessThanOrEqual(1.5)
    }
    expect(await probeDoc(page)).toEqual(beforeDoc)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(beforeIdb)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// H4: Which two columns in 3-column Masonry showing all three (all six cases)
// =================================================================================================

test.describe('H4: remembered columns in 3-column Masonry showing all three columns', () => {
  // Frame at left: 160 leaves room to pull ml of column 0 past the left edge inside the 1280 viewport.
  const F_LEFT = 160
  const F_TOP = 60
  const F_WIDTH = 506 // 3 cols of 150, gap 12
  const COL_W = columnWidth(F_WIDTH, 3) // 150
  const TWO_W = 2 * COL_W + LAYOUT_GAP // 312
  const STEP = COL_W + LAYOUT_GAP // 162
  const colLeft = (col: number) => F_LEFT + LAYOUT_PAD + col * STEP

  async function openMasonryScene(page: Page, dPatch: Record<string, unknown>) {
    return openBoard(
      page,
      [frameRec('f1', F_LEFT, F_TOP, F_WIDTH, 580, { layout: 'masonry', columns: 3 })],
      [
        imageRec('top0', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 0 }),
        imageRec('top1', 0, 0, { frameId: 'f1', assetId: 'a-wide', column: 1 }),
        imageRec('top2', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 2 }),
        imageRec('d', 0, 0, { frameId: 'f1', assetId: 'a-short', ...dPatch }),
        imageRec('bot0', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 0 }),
        imageRec('bot1', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 1 }),
        imageRec('bot2', 0, 0, { frameId: 'f1', assetId: 'a-sq', column: 2 }),
      ],
    )
  }

  test('H4 (1): right handle of a card in the first column spans columns 0 and 1, remembers column 0, and reloads with no write', async ({ page }) => {
    const o = await openMasonryScene(page, { column: 0 })
    await pullHandleToWidth(page, 'd', 'mr', 260)

    await expect.poll(async () => objOf(await probeDoc(page), 'd').span).toBe(2)
    const doc = await probeDoc(page)
    expect(objOf(doc, 'd')).toMatchObject({ span: 2, column: 0 })
    expect(objOf(doc, 'd').left).toBeCloseTo(colLeft(0), 1)
    expect(Math.abs((await probeSceneRect(page, 'd'))!.width - TWO_W)).toBeLessThanOrEqual(1.5)

    await reloadAndVerifyNoWrite(page, doc)
    expect(o.errors).toEqual([])
  })

  test('H4 (2): left handle of a card in the second column spans columns 0 and 1, remembers column 0', async ({ page }) => {
    const o = await openMasonryScene(page, { column: 1 })
    await pullHandleToWidth(page, 'd', 'ml', 260)

    await expect.poll(async () => objOf(await probeDoc(page), 'd').span).toBe(2)
    const doc = await probeDoc(page)
    expect(objOf(doc, 'd')).toMatchObject({ span: 2, column: 0 })
    expect(objOf(doc, 'd').left).toBeCloseTo(colLeft(0), 1)
    expect(Math.abs((await probeSceneRect(page, 'd'))!.width - TWO_W)).toBeLessThanOrEqual(1.5)

    expect(o.errors).toEqual([])
  })

  test('H4 (3): right handle of a card in the last column spans columns 1 and 2, remembers column 1', async ({ page }) => {
    const o = await openMasonryScene(page, { column: 2 })
    await pullHandleToWidth(page, 'd', 'mr', 260)

    await expect.poll(async () => objOf(await probeDoc(page), 'd').span).toBe(2)
    const doc = await probeDoc(page)
    expect(objOf(doc, 'd')).toMatchObject({ span: 2, column: 1 })
    expect(objOf(doc, 'd').left).toBeCloseTo(colLeft(1), 1)
    expect(Math.abs((await probeSceneRect(page, 'd'))!.width - TWO_W)).toBeLessThanOrEqual(1.5)

    expect(o.errors).toEqual([])
  })

  test('H4 (4): left handle of a card in the first column spans columns 0 and 1, remembers column 0', async ({ page }) => {
    const o = await openMasonryScene(page, { column: 0 })
    await pullHandleToWidth(page, 'd', 'ml', 260)

    await expect.poll(async () => objOf(await probeDoc(page), 'd').span).toBe(2)
    const doc = await probeDoc(page)
    expect(objOf(doc, 'd')).toMatchObject({ span: 2, column: 0 })
    expect(objOf(doc, 'd').left).toBeCloseTo(colLeft(0), 1)
    expect(Math.abs((await probeSceneRect(page, 'd'))!.width - TWO_W)).toBeLessThanOrEqual(1.5)

    expect(o.errors).toEqual([])
  })

  test('H4 (5): bringing a two-column card back to one column by its right handle keeps the left of its two columns', async ({ page }) => {
    const o = await openMasonryScene(page, { column: 1, span: 2 })
    await pullHandleToWidth(page, 'd', 'mr', 140)

    await expect.poll(async () => objOf(await probeDoc(page), 'd').span).toBeUndefined()
    const doc = await probeDoc(page)
    expect(objOf(doc, 'd').span).toBeUndefined()
    expect(objOf(doc, 'd').column).toBe(1)
    expect(objOf(doc, 'd').left).toBeCloseTo(colLeft(1), 1)
    expect(Math.abs((await probeSceneRect(page, 'd'))!.width - COL_W)).toBeLessThanOrEqual(1.5)

    expect(o.errors).toEqual([])
  })

  test('H4 (6): bringing a two-column card back to one column by its left handle keeps the right of its two columns and reloads with no write', async ({ page }) => {
    const o = await openMasonryScene(page, { column: 0, span: 2 })
    await pullHandleToWidth(page, 'd', 'ml', 140)

    await expect.poll(async () => objOf(await probeDoc(page), 'd').span).toBeUndefined()
    const doc = await probeDoc(page)
    expect(objOf(doc, 'd').span).toBeUndefined()
    expect(objOf(doc, 'd').column).toBe(1)
    expect(objOf(doc, 'd').left).toBeCloseTo(colLeft(1), 1)
    expect(Math.abs((await probeSceneRect(page, 'd'))!.width - COL_W)).toBeLessThanOrEqual(1.5)

    await reloadAndVerifyNoWrite(page, doc)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// H5: Grid stores span only; narrow Masonry keeps remembered columns untouched
// =================================================================================================

test.describe('H5: Grid and narrow Masonry store span without writing or altering columns', () => {
  test('H5: left and right side-handle pulls in a Grid frame store span only and no column on any card, and reload with no write', async ({ page }) => {
    const f = frameRec('f1', 120, 60, 506, 520, { layout: 'grid', columns: 3 })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('d', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      ],
    )

    // Pull b's left handle past 1.5 cols -> span: 2, no column on any card.
    await pullHandleToWidth(page, 'b', 'ml', 260)
    await expect.poll(async () => objOf(await probeDoc(page), 'b').span).toBe(2)
    const afterWide = await probeDoc(page)
    for (const card of afterWide.objects) expect(card.column, `after ml wide: ${card.id}`).toBeUndefined()
    await reloadAndVerifyNoWrite(page, afterWide)

    // Pull b's left handle back to 1 col -> span removed, still no column on any card.
    await pullHandleToWidth(page, 'b', 'ml', 140)
    await expect.poll(async () => objOf(await probeDoc(page), 'b').span).toBeUndefined()
    const afterNarrow = await probeDoc(page)
    for (const card of afterNarrow.objects) expect(card.column, `after ml narrow: ${card.id}`).toBeUndefined()
    await reloadAndVerifyNoWrite(page, afterNarrow)
    expect(o.errors).toEqual([])
  })

  test('H5: in a 3-column Masonry frame narrowed so 2 columns show, pulling a side handle stores span and changes no remembered column, and reloads with no write', async ({ page }) => {
    // width 364 -> shownColumns(364, 3) === 2, columnWidth === 160, threshold === 240, twoColW === 332.
    const f = frameRec('f1', 160, 60, 364, 540, { layout: 'masonry', columns: 3 })
    expect(shownColumns(f.width, 3)).toBe(2)
    const twoColW = 2 * columnWidth(f.width, 3) + LAYOUT_GAP // 332

    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-short', column: 0 }),
        imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-short', column: 2 }),
        imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-short', column: 1 }),
      ],
    )

    // Pull b's left handle past 240 -> span: 2, drawn 332 wide, remembered columns [0, 2, 1] untouched.
    await pullHandleToWidth(page, 'b', 'ml', 280)
    await expect.poll(async () => objOf(await probeDoc(page), 'b').span).toBe(2)
    const afterWide = await probeDoc(page)
    expect(afterWide.objects.map((c) => c.column)).toEqual([0, 2, 1])
    expect(Math.abs((await probeSceneRect(page, 'b'))!.width - twoColW)).toBeLessThanOrEqual(1.5)
    await reloadAndVerifyNoWrite(page, afterWide)

    // Pull b back below 240 -> span removed, remembered columns still [0, 2, 1].
    await pullHandleToWidth(page, 'b', 'ml', 140)
    await expect.poll(async () => objOf(await probeDoc(page), 'b').span).toBeUndefined()
    const afterBack = await probeDoc(page)
    expect(afterBack.objects.map((c) => c.column)).toEqual([0, 2, 1])
    await reloadAndVerifyNoWrite(page, afterBack)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// G2 by hand: 3rd card of a 3-column Grid row made 2 columns wide wraps to the next row
// =================================================================================================

test.describe('G2: making the third card of a 3-column Grid row two columns wide and back by hand', () => {
  test('G2: widening the third card starts the next row leaving its old cell empty, narrowing brings it back, and both reload with no write', async ({ page }) => {
    const f = frameRec('f1', 100, 60, 506, 520, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const step = cell + LAYOUT_GAP // 162
    const twoColW = 2 * cell + LAYOUT_GAP // 312
    const x0 = f.left + LAYOUT_PAD // 116
    const y0 = f.top + LAYOUT_PAD // 76
    const row1Top = y0 + cell + LAYOUT_GAP // 238
    const emptyCellRect: SceneRect = {
      left: x0 + 2 * step,
      top: y0,
      width: cell,
      height: cell,
      right: x0 + 2 * step + cell,
      bottom: y0 + cell,
    }

    const o = await openBoard(
      page,
      [f],
      [
        imageRec('c0', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
        imageRec('c1', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
        imageRec('c2', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('c3', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      ],
    )

    // Initially c2 sits in row 0 col 2.
    expect(Math.abs((await probeSceneRect(page, 'c2'))!.left - (x0 + 2 * step))).toBeLessThanOrEqual(1.5)
    expect((await probeSceneRect(page, 'c2'))!.top).toBeLessThan(row1Top)

    // Widen c2 past 1.5 columns: starts row 1 col 0, row 0 col 2 stays empty, c3 takes row 1 col 2.
    await pullHandleToWidth(page, 'c2', 'mr', 260)
    await expect.poll(async () => objOf(await probeDoc(page), 'c2').span).toBe(2)

    const wideRects = await readAllRects(page, ['c0', 'c1', 'c2', 'c3'])
    expect(Math.abs(wideRects.c2!.left - x0)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(wideRects.c2!.width - twoColW)).toBeLessThanOrEqual(1.5)
    expect(wideRects.c2!.top).toBeGreaterThanOrEqual(row1Top - 1)
    expect(Math.abs(wideRects.c3!.left - (x0 + 2 * step))).toBeLessThanOrEqual(1.5)
    expect(Math.abs(wideRects.c3!.top - row1Top)).toBeLessThanOrEqual(1.5)
    for (const id of ['c0', 'c1', 'c2', 'c3'] as const) {
      expect(overlapArea(wideRects[id]!, emptyCellRect), `${id} must leave row 0 col 2 empty`).toBe(0)
    }

    await reloadAndVerifyNoWrite(page, await probeDoc(page))

    // Narrow c2 back to 1 column: comes right back to row 0 col 2, c3 back to row 1 col 0.
    await pullHandleToWidth(page, 'c2', 'mr', 140)
    await expect.poll(async () => objOf(await probeDoc(page), 'c2').span).toBeUndefined()

    const backRects = await readAllRects(page, ['c0', 'c1', 'c2', 'c3'])
    expect(Math.abs(backRects.c2!.left - (x0 + 2 * step))).toBeLessThanOrEqual(1.5)
    expect(Math.abs(backRects.c2!.width - cell)).toBeLessThanOrEqual(1.5)
    expect(backRects.c2!.top).toBeLessThan(row1Top)
    expect(Math.abs(backRects.c3!.left - x0)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(backRects.c3!.top - row1Top)).toBeLessThanOrEqual(1.5)

    await reloadAndVerifyNoWrite(page, await probeDoc(page))
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// H7: A text card's side handle sets its columns, not its dragged wrap width
// =================================================================================================

test.describe('H7: a text card side handle sets columns and wraps to the slot width', () => {
  const LONG_NOTE = 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen'

  for (const layout of ['masonry', 'grid'] as const) {
    test(`H7 (${layout}): pulling a note's side handle past 1.5 columns wraps words to two columns; under 1.5 keeps one column; stored wrap width is always the slot width`, async ({ page }) => {
      const f = frameRec('f1', 80, 60, 506, 560, { layout, columns: 3 })
      const colW = columnWidth(f.width, 3) // 150
      const twoColW = 2 * colW + LAYOUT_GAP // 312

      const o = await openBoard(
        page,
        [f],
        [
          textRec('note', 0, 0, LONG_NOTE, { frameId: 'f1', ...(layout === 'masonry' && { column: 0 }) }),
          imageRec('next', 0, 0, { frameId: 'f1', assetId: 'a-sq', ...(layout === 'masonry' && { column: 0 }) }),
          imageRec('side', 0, 0, { frameId: 'f1', assetId: 'a-sq', ...(layout === 'masonry' && { column: 1 }) }),
        ],
      )

      const oneColRect = (await probeSceneRect(page, 'note'))!
      expect(Math.abs(oneColRect.width - colW)).toBeLessThanOrEqual(1.5)
      expect(objOf(await probeDoc(page), 'note').width).toBe(colW)

      // 1. Pull to 195 (< 225, != 150): stays 1 col, stored wrap width is exactly 150 (never 195).
      await pullHandleToWidth(page, 'note', 'mr', 195)
      expect(objOf(await probeDoc(page), 'note').span).toBeUndefined()
      expect(objOf(await probeDoc(page), 'note').width).toBe(colW)
      expect(Math.abs((await probeSceneRect(page, 'note'))!.width - colW)).toBeLessThanOrEqual(1.5)
      expect((await probeState(page)).undoDepth).toBe(0)

      // 2. Pull to 260 (> 225, != 312): becomes span: 2, stored wrap width is exactly 312 (never 260),
      //    and words wrap onto fewer lines so the note is strictly shorter than at 1 column.
      await pullHandleToWidth(page, 'note', 'mr', 260)
      await expect.poll(async () => objOf(await probeDoc(page), 'note').span).toBe(2)

      const wideDoc = await probeDoc(page)
      expect(objOf(wideDoc, 'note').width).toBe(twoColW)
      const twoColRect = (await probeSceneRect(page, 'note'))!
      expect(Math.abs(twoColRect.width - twoColW)).toBeLessThanOrEqual(1.5)
      expect(twoColRect.height).toBeLessThan(oneColRect.height - 10)
      await reloadAndVerifyNoWrite(page, wideDoc)

      // 3. Pull back to 190 (< 225, != 150): back to 1 col, stored wrap width is exactly 150 (never 190),
      //    and height returns to the taller 1-column height.
      await pullHandleToWidth(page, 'note', 'mr', 190)
      await expect.poll(async () => objOf(await probeDoc(page), 'note').span).toBeUndefined()

      const backDoc = await probeDoc(page)
      expect(objOf(backDoc, 'note').width).toBe(colW)
      const backRect = (await probeSceneRect(page, 'note'))!
      expect(Math.abs(backRect.width - colW)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(backRect.height - oneColRect.height)).toBeLessThanOrEqual(2)
      await reloadAndVerifyNoWrite(page, backDoc)
      expect(o.errors).toEqual([])
    })
  }
})
