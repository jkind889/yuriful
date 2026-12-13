/**
 * Real-browser rule tests for Step 8d: Rows layout and scaled text cards
 * (docs/agent-canvas-slice-8-plan.md, rules R1 to R9, M12, Y9, Y11, Y14, Y16 to Y20,
 * Y23, Y25, Y26, Y29, Y47, Y48, Y49, Z1 to Z3; spec section 9.1 rules F5, F6, F9).
 * Written before the implementation.
 *
 * Control selectors (Inspector FramePanel, extending e2e/frameLayoutGrid.spec.ts):
 * - Layout choice: role="group" name="Layout" -> buttons "Freeform", "Column", "Grid", "Masonry", "Rows"
 *   in that exact order (aria-pressed)
 * - Row size choice (Rows only): buttons "Small", "Medium", "Large" inside a role="group" in .inspector
 *   in that exact order (aria-pressed)
 * - Columns stepper (Masonry and Grid only; hidden for Rows): role="group" name="Columns"
 */
import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { captionGap } from '../src/model/captions.ts'
import { roundPositive } from '../src/model/doc.ts'
import {
  LAYOUT_PAD,
  arrange,
  fitTilted,
} from '../src/model/frameLayout.ts'
import type { FrameLayout, LayoutPiece, Placed } from '../src/model/frameLayout.ts'
import type { BoardState } from '../src/model/ops.ts'
import { heldFixedHeight } from '../src/model/paper.ts'
import type { TextRecord } from '../src/model/types.ts'
import { newVaultContext } from './boardPages.ts'
import {
  APP_READY_MS,
  AUTOSAVE_QUIET_MS,
  waitAutosaveQuiet,
  SELECT_ALL,
  drag,
  editedText,
  openApp,
  openBlank,
  quickBoardSaves,
  redoButton,
  sceneToPage,
  seedRaw,
  snapshotIdb,
  undoButton,
  waitSaved,
  withoutSizes,
} from './helpers.ts'
import type { SeedAsset, StoredBoard, StoredFrame, StoredObject, View } from './helpers.ts'
import { openBoardAddress, readVaultBoard, startVaultProcess } from './vaultProcess.ts'

test.beforeEach(quickBoardSaves)

// ---- Local types & probe (copied from e2e/frameLayoutGrid.spec.ts, no edits there) ----------

type RowSize = 'small' | 'large'
type RowsStoredFrame = StoredFrame & { layout?: FrameLayout; columns?: number; rowSize?: RowSize }
type RowsStoredObject = StoredObject & { span?: 2; column?: number; scale?: number }
type RowsStoredBoard = Omit<StoredBoard, 'frames' | 'objects'> & {
  frames?: RowsStoredFrame[]
  objects: RowsStoredObject[]
}

interface RowsLayoutProbe {
  doc: () => RowsStoredBoard
  state: () => {
    viewport: View
    canUndo: boolean
    canRedo: boolean
    undoDepth: number
    dirty: boolean
    selected: string[]
    editing: boolean
    cropping: boolean
    readOnly: string | null
  }
  controls: () => {
    hasControls: boolean
    visible: Record<string, boolean>
    coords: Record<string, { x: number; y: number }>
  } | null
  proxy: (id: string) => { left: number; top: number; width: number; height: number; scaleX: number; scaleY: number; angle: number } | null
  cardRect: (id: string) => { left: number; top: number; width: number; height: number; right: number; bottom: number } | null
  corners: (id: string) => Array<{ x: number; y: number }> | null
  commit: () => void
}

declare global {
  interface Window {
    __rowsLayoutProbe: RowsLayoutProbe
  }
}

async function installProbe(page: Page) {
  await page.addInitScript(() => {
    type FabricObj = {
      left: number
      top: number
      width: number
      height: number
      scaleX: number
      scaleY: number
      angle: number
      hasControls?: boolean
      controls?: Record<string, unknown>
      oCoords?: Record<string, { x: number; y: number }>
      setCoords: () => void
      isControlVisible?: (k: string) => boolean
      calcTransformMatrix: () => number[]
    }
    type ProbeEditor = {
      getDoc: () => RowsStoredBoard
      getViewport: () => View
      history: { canUndo: boolean; canRedo: boolean; index: number }
      autosaver: { hasUnsavedChanges: boolean }
      canvas: {
        getActiveObjects: () => FabricObj[]
        getActiveObject: () => FabricObj | null | undefined
        getObjects: () => FabricObj[]
        upperCanvasEl: HTMLCanvasElement
        viewportTransform: number[]
      }
      getState: () => { editingText: boolean; cropping: boolean; readOnly: string | null }
      commit: () => void
    }
    type Tools = { idOf: (o: unknown) => string | undefined }
    ;(window as unknown as { __yurifulOnEditorInit?: (ed: ProbeEditor, tools: Tools) => void }).__yurifulOnEditorInit = (
      ed,
      { idOf },
    ) => {
      const find = (id: string) => ed.canvas.getObjects().find((x) => idOf(x) === id)
      const toPage = (sx: number, sy: number) => {
        const r = ed.canvas.upperCanvasEl.getBoundingClientRect()
        const v = ed.canvas.viewportTransform
        return { x: r.left + v[0]! * sx + v[2]! * sy + v[4]!, y: r.top + v[1]! * sx + v[3]! * sy + v[5]! }
      }
      window.__rowsLayoutProbe = {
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
          editing: ed.getState().editingText,
          cropping: ed.getState().cropping,
          readOnly: ed.getState().readOnly,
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
        proxy: (id) => {
          const o = find(id)
          return o ? { left: o.left, top: o.top, width: o.width, height: o.height, scaleX: o.scaleX, scaleY: o.scaleY, angle: o.angle } : null
        },
        cardRect: (id) => {
          const el = document.querySelector('.scene-objects [data-id="' + id + '"]')
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
        },
        corners: (id) => {
          const o = find(id)
          if (!o) return null
          const m = o.calcTransformMatrix()
          const w = o.width / 2
          const h = o.height / 2
          return (
            [
              [-w, -h],
              [w, -h],
              [w, h],
              [-w, h],
            ] as const
          ).map(([x, y]) => toPage(m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!))
        },
        commit: () => ed.commit(),
      }
    }
  })
}

// ---- Fixtures & helpers (adapted from e2e/frameLayoutGrid.spec.ts & e2e/scene-layer.spec.ts) -

const UNIT: View = { zoom: 1, panX: 0, panY: 0 }
const PIC_WIDE: SeedAsset = { id: 'a-wide', name: 'wide.png', width: 200, height: 100, seed: 1 }
const PIC_TALL: SeedAsset = { id: 'a-tall', name: 'tall.png', width: 120, height: 240, seed: 2 }
const PIC_SLIM: SeedAsset = { id: 'a-slim', name: 'slim.png', width: 100, height: 300, seed: 3 }
const PIC_SHORT: SeedAsset = { id: 'a-short', name: 'short.png', width: 200, height: 60, seed: 4 }
const PIC_SQ: SeedAsset = { id: 'a-sq', name: 'sq.png', width: 120, height: 120, seed: 5 }
const DEFAULT_ASSETS: SeedAsset[] = [PIC_WIDE, PIC_TALL, PIC_SLIM, PIC_SHORT, PIC_SQ]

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
  assetId: 'a-sq',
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
  fontSize: 16,
  width: 200,
  ...extra,
})

interface Opened {
  errors: string[]
  at: (x: number, y: number) => { x: number; y: number }
}

async function openBoard(
  page: Page,
  frames: unknown[],
  objects: unknown[],
  opts: { view?: View; assets?: SeedAsset[]; version?: number } = {},
): Promise<Opened> {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const view = opts.view ?? UNIT
  const version = opts.version ?? (objects.some((o) => {
    const r = o as { height?: unknown; blocks?: unknown; surface?: unknown }
    return r.height !== undefined || r.blocks !== undefined || r.surface !== undefined
  }) ? 3 : 2)
  await openBlank(page)
  await seedRaw(page, version, { version, title: 'Rows layout', frames, objects, viewport: view }, opts.assets ?? DEFAULT_ASSETS)
  await installProbe(page)
  await openApp(page)
  return { errors, at: await sceneToPage(page, view) }
}

const probeDoc = (page: Page) => page.evaluate(() => window.__rowsLayoutProbe.doc())
const probeState = (page: Page) => page.evaluate(() => window.__rowsLayoutProbe.state())
const probeControls = (page: Page) => page.evaluate(() => window.__rowsLayoutProbe.controls())
const probeProxy = (page: Page, id: string) => page.evaluate((id) => window.__rowsLayoutProbe.proxy(id), id)
const probeCardRect = (page: Page, id: string) => page.evaluate((id) => window.__rowsLayoutProbe.cardRect(id), id)
const probeCorners = (page: Page, id: string) => page.evaluate((id) => window.__rowsLayoutProbe.corners(id), id)
const commitStep = (page: Page) => page.evaluate(() => window.__rowsLayoutProbe.commit())

const inspector = (page: Page) => page.locator('.inspector')
const layoutGroup = (page: Page) => inspector(page).getByRole('group', { name: 'Layout', exact: true })
const layoutButton = (page: Page, kind: 'Freeform' | 'Column' | 'Grid' | 'Masonry' | 'Rows') =>
  layoutGroup(page).getByRole('button', { name: kind, exact: true })
const rowSizeButton = (page: Page, size: 'Small' | 'Medium' | 'Large') =>
  inspector(page).getByRole('button', { name: size, exact: true })
// The inner locator of `has` is looked for inside each group, so it is not rooted at the panel.
const rowSizeGroup = (page: Page) =>
  inspector(page).getByRole('group').filter({ has: page.getByRole('button', { name: 'Small', exact: true }) })
const columnsGroup = (page: Page) => inspector(page).getByRole('group', { name: 'Columns', exact: true })
const fontSizeField = (page: Page) => page.getByLabel('Font size')

const layersList = (page: Page) => page.getByRole('listbox', { name: 'Layers', exact: true })
const row = (page: Page, id: string) => layersList(page).locator(`[data-layer-id="${id}"]`)

async function chooseLayout(page: Page, kind: 'Freeform' | 'Column' | 'Grid' | 'Masonry' | 'Rows') {
  const btn = layoutButton(page, kind)
  await expect(btn).toBeVisible()
  await btn.click()
}

async function chooseRowSize(page: Page, size: 'Small' | 'Medium' | 'Large') {
  const btn = rowSizeButton(page, size)
  await expect(btn).toBeVisible()
  await btn.click()
}

const objOf = (doc: RowsStoredBoard, id: string): RowsStoredObject => {
  const found = doc.objects.find((o) => o.id === id)
  if (!found) throw new Error(`no object ${id}`)
  return found
}

const frameOf = (doc: RowsStoredBoard, id: string): RowsStoredFrame => {
  const found = (doc.frames ?? []).find((f) => f.id === id)
  if (!found) throw new Error(`no frame ${id}`)
  return found
}

const membersOf = (doc: RowsStoredBoard, frameId: string): RowsStoredObject[] =>
  doc.objects.filter((o) => o.frameId === frameId && !o.captionOf)

const assetSize = (assetId: string | undefined) => DEFAULT_ASSETS.find((a) => a.id === assetId) ?? PIC_SQ
const cropOrNatural = (o: RowsStoredObject) => {
  const crop = (o as { crop?: { width: number; height: number } }).crop
  return crop ? { width: crop.width, height: crop.height } : assetSize(o.assetId)
}
const labelOf = (o: Opened, f: { left: number; top: number }) => {
  const c = o.at(f.left, f.top)
  return { x: c.x + 12, y: c.y - 14 }
}

const noFit = () => ({ width: 0, height: 0 })

async function sceneBoxOf(page: Page, o: Opened, id: string) {
  const origin = o.at(0, 0)
  const r = await probeCardRect(page, id)
  expect(r, `cardRect for ${id}`).not.toBeNull()
  return {
    left: r!.left - origin.x,
    top: r!.top - origin.y,
    right: r!.right - origin.x,
    bottom: r!.bottom - origin.y,
    width: r!.width,
    height: r!.height,
  }
}

async function dragScene(
  page: Page,
  o: Opened,
  from: { x: number; y: number },
  to: { x: number; y: number },
  opts: { hold?: boolean; steps?: number } = {},
) {
  await drag(page, o.at(from.x, from.y), o.at(to.x, to.y), { steps: opts.steps ?? 10, hold: opts.hold })
}

async function dragCard(page: Page, o: Opened, id: string, to: { x: number; y: number }, opts: { hold?: boolean } = {}) {
  const r = (await probeCardRect(page, id))!
  expect(r, `cardRect for ${id}`).not.toBeNull()
  await drag(page, { x: r.left + r.width / 2, y: r.top + r.height / 2 }, o.at(to.x, to.y), { steps: 10, hold: opts.hold })
}

async function startTextAt(page: Page, o: Opened, x: number, y: number) {
  await page.keyboard.press('Escape')
  await page.keyboard.press('t')
  const p = o.at(x, y)
  await page.mouse.click(p.x, p.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
}

const selectedId = async (page: Page) => {
  const sel = (await probeState(page)).selected
  expect(sel).toHaveLength(1)
  return sel[0]!
}

/**
 * Reads the wrapped lines of a text card from the DOM (copied from e2e/scene-layer.spec.ts).
 * Characters are grouped into visual lines by vertical overlap of their client rects.
 */
function wrappedLinesOf(page: Page, id: string): Promise<string[]> {
  return page.evaluate((id) => {
    const body = document.querySelector(`.scene-text[data-id="${id}"] > .scene-text-body`)
    if (!body) throw new Error(`no text body for ${id}`)
    const rows = new Map<number, string>()
    const spans: Array<{ top: number; bottom: number; key: number }> = []
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text
      for (let i = 0; i < t.data.length; i++) {
        range.setStart(t, i)
        range.setEnd(t, i + 1)
        const r = range.getClientRects()[0]
        if (!r || r.height === 0) continue
        let row = spans.find((x) => Math.min(x.bottom, r.bottom) - Math.max(x.top, r.top) > Math.min(x.bottom - x.top, r.height) / 2)
        if (!row) {
          row = { top: r.top, bottom: r.bottom, key: Math.round((r.top + r.bottom) * 5) }
          spans.push(row)
          rows.set(row.key, '')
        }
        rows.set(row.key, rows.get(row.key)! + t.data[i])
      }
    }
    return [...rows.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, s]) => s.replace(/\t/g, ' ').replace(/ +$/, ''))
      .filter((l) => l !== '')
  }, id)
}

/** Rendered height of the first non-whitespace character of a text card in page pixels. */
function glyphHeightOf(page: Page, id: string): Promise<number> {
  return page.evaluate((id) => {
    const body = document.querySelector(`.scene-text[data-id="${id}"] > .scene-text-body`)
    if (!body) throw new Error(`no text body for ${id}`)
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text
      for (let i = 0; i < t.data.length; i++) {
        if (/\s/.test(t.data[i]!)) continue
        range.setStart(t, i)
        range.setEnd(t, i + 1)
        const r = range.getBoundingClientRect()
        if (r.height > 0) return r.height
      }
    }
    throw new Error(`no visible glyph in ${id}`)
  }, id)
}

/** Page centre of the first occurrence of `needle` inside a text card's DOM text nodes. */
function wordCenterInCard(page: Page, id: string, needle: string): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ id, needle }) => {
      const body = document.querySelector(`.scene-text[data-id="${id}"] > .scene-text-body`)
      if (!body) throw new Error(`no text body for ${id}`)
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n as Text
        const idx = t.data.indexOf(needle)
        if (idx === -1) continue
        range.setStart(t, idx)
        range.setEnd(t, idx + needle.length)
        const r = range.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      }
      throw new Error(`word "${needle}" not found in ${id}`)
    },
    { id, needle },
  )
}

/** Fixed-height scroll state (adapted from e2e/card-height.spec.ts). */
function scrollOf(page: Page, id: string) {
  return page.evaluate((id) => {
    const b = document.querySelector<HTMLElement>(`.scene-text[data-id="${id}"] > .scene-text-body`)!
    return { top: b.scrollTop, max: b.scrollHeight - b.clientHeight }
  }, id)
}

function expectScale(s: number | undefined, label: string): number {
  expect(typeof s, `${label}: expected numeric scale`).toBe('number')
  expect(Number.isFinite(s) && s! > 0, `${label}: expected positive finite scale`).toBe(true)
  return s!
}

/** Asserts every placed rectangle from `arrange` matches the corresponding card's screen box. */
async function expectBoxesMatchPlaced(page: Page, o: Opened, placed: readonly Placed[], label: string, tol = 1.5) {
  // The model updates before the scene draws its new boxes.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  for (const p of placed) {
    const b = await sceneBoxOf(page, o, p.id)
    expect(Math.abs(b.left - p.left), `${label} ${p.id} left`).toBeLessThanOrEqual(tol)
    expect(Math.abs(b.top - p.top), `${label} ${p.id} top`).toBeLessThanOrEqual(tol)
    expect(Math.abs(b.width - p.width), `${label} ${p.id} width`).toBeLessThanOrEqual(tol)
    expect(Math.abs(b.height - p.height), `${label} ${p.id} height`).toBeLessThanOrEqual(tol)
  }
}

// =================================================================================================
// R1: Layout control order, choosing Rows, Undo, handles, no Columns stepper
// =================================================================================================

test.describe('R1: Layout control, turning Rows on, handles and Columns stepper hidden', () => {
  test('R1: Layout control offers Freeform, Column, Grid, Masonry, Rows in order; Rows arranges as one undo step; Undo restores; member shows turn handle only; no Columns stepper', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 600, 480, { name: 'Wall' })
    const other = frameRec('f2', 720, 60, 220, 220, { name: 'Other' })
    // Stored order [bot, right, left]; reading order [left, right, bot] (bot well below row 0, not paired under left).
    const bot = textRec('bot', 220, 420, 'Bottom note\nline two', { frameId: 'f1', fontSize: 16, width: 180, span: 2, column: 1 })
    const right = imageRec('right', 380, 90, { frameId: 'f1', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5, column: 2 })
    const left = imageRec('left', 90, 90, { frameId: 'f1', assetId: 'a-wide', scaleX: 0.5, scaleY: 0.5, span: 2 })
    const loose = imageRec('loose', 740, 340, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 })

    const o = await openBoard(page, [f, other], [bot, right, left, loose])
    const before = await probeDoc(page)

    await row(page, 'f1').click()
    await expect(layoutGroup(page)).toBeVisible()
    const labels = await layoutGroup(page).getByRole('button').allTextContents()
    expect(labels).toEqual(['Freeform', 'Column', 'Grid', 'Masonry', 'Rows'])
    await expect(layoutButton(page, 'Freeform')).toHaveAttribute('aria-pressed', 'true')

    await chooseLayout(page, 'Rows')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('rows')
    await expect(layoutButton(page, 'Rows')).toHaveAttribute('aria-pressed', 'true')
    await expect(columnsGroup(page)).toHaveCount(0)

    const arranged = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(membersOf(arranged, 'f1').map((m) => m.id)).toEqual(['left', 'right', 'bot'])
    // span is left as stored (R1). A remembered column is removed when any layout is turned on from
    // Freeform, as for the other layouts (M3, M7: a Freeform frame's cards remember none).
    expect(objOf(arranged, 'left').span).toBe(2)
    expect(objOf(arranged, 'right').column).toBeUndefined()
    expect(objOf(arranged, 'bot').span).toBe(2)
    expect(objOf(arranged, 'bot').column).toBeUndefined()
    // Nothing outside moved.
    expect(withoutSizes(objOf(arranged, 'loose'))).toEqual(withoutSizes(objOf(before, 'loose')))

    // A member selected alone (picture and text) has its turn handle and no size handle (Y29).
    for (const id of ['left', 'bot'] as const) {
      await row(page, id).click()
      const c = (await probeControls(page))!
      expect(c, `controls for ${id}`).not.toBeNull()
      expect(c.hasControls, `hasControls ${id}`).toBe(true)
      expect(c.visible.mtr, `mtr visible ${id}`).toBe(true)
      for (const h of ['tl', 'tr', 'bl', 'br', 'ml', 'mr', 'mt', 'mb']) {
        expect(c.visible[h], `${id} handle ${h} hidden`).toBe(false)
      }
    }

    // Undo puts every card back exactly as one step; Redo restores Rows.
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBeUndefined()
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(before))
    expect((await probeState(page)).undoDepth).toBe(0)

    await redoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('rows')
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(arranged))
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R2: Small, Medium, Large row sizes
// =================================================================================================

test.describe('R2: Small, Medium and Large row sizes', () => {
  test('R2: Small, Medium, Large show only for Rows, regroup rows at 120 / 180 / 240 as one undo step, survive switching layouts, and reload without writing', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1100 })
    // 600-wide frame (inside 568) with 6 pictures: [wide(2), sq(1), tall(0.5), sq(1), wide(2), sq(1)].
    // Row breaks differ for 120 ([4, 2]), 180 ([3, 3]), and 240 ([2, 3, 1]).
    const f = frameRec('f1', 60, 60, 600, 700, { layout: 'rows' })
    const pics = [
      imageRec('p0', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('p2', 0, 0, { frameId: 'f1', assetId: 'a-tall' }),
      imageRec('p3', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('p4', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('p5', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
    ]
    const pieces: LayoutPiece[] = [
      { id: 'p0', aspect: 2 },
      { id: 'p1', aspect: 1 },
      { id: 'p2', aspect: 0.5 },
      { id: 'p3', aspect: 1 },
      { id: 'p4', aspect: 2 },
      { id: 'p5', aspect: 1 },
    ]
    const exp = (rowHeight: number) => arrange(f, { layout: 'rows', columns: 3, rowHeight }, pieces, noFit)

    const o = await openBoard(page, [f], pics)
    await row(page, 'f1').click()

    // Small, Medium, Large shown in order; Medium pressed; stored rowSize absent.
    await expect(rowSizeGroup(page)).toBeVisible()
    expect(await rowSizeGroup(page).getByRole('button').allTextContents()).toEqual(['Small', 'Medium', 'Large'])
    await expect(rowSizeButton(page, 'Medium')).toHaveAttribute('aria-pressed', 'true')
    expect(Object.prototype.hasOwnProperty.call(frameOf(await probeDoc(page), 'f1'), 'rowSize')).toBe(false)
    await expectBoxesMatchPlaced(page, o, exp(180), 'Medium (180)')

    // Choose Small (120): one undo step, rowSize: 'small', rows regrouped to [4, 2] filling inside width.
    await chooseRowSize(page, 'Small')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').rowSize).toBe('small')
    await expect(rowSizeButton(page, 'Small')).toHaveAttribute('aria-pressed', 'true')
    expect((await probeState(page)).undoDepth).toBe(1)
    await expectBoxesMatchPlaced(page, o, exp(120), 'Small (120)')

    // Undo restores Medium in one step.
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').rowSize).toBeUndefined()
    expect((await probeState(page)).undoDepth).toBe(0)
    await expectBoxesMatchPlaced(page, o, exp(180), 'Undo back to Medium')

    // Choose Large (240): one undo step, rowSize: 'large', rows regrouped to [2, 3, 1], last row fills inside width.
    await chooseRowSize(page, 'Large')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').rowSize).toBe('large')
    await expect(rowSizeButton(page, 'Large')).toHaveAttribute('aria-pressed', 'true')
    expect((await probeState(page)).undoDepth).toBe(1)
    await expectBoxesMatchPlaced(page, o, exp(240), 'Large (240)')
    const p5Box = await sceneBoxOf(page, o, 'p5')
    expect(p5Box.width).toBeCloseTo(f.width - 2 * LAYOUT_PAD, 0)

    // Switch to Column: row size control hidden, stored rowSize kept!
    await chooseLayout(page, 'Column')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('column')
    await expect(rowSizeButton(page, 'Small')).toHaveCount(0)
    await expect(rowSizeButton(page, 'Medium')).toHaveCount(0)
    await expect(rowSizeButton(page, 'Large')).toHaveCount(0)
    expect(frameOf(await probeDoc(page), 'f1').rowSize).toBe('large')

    // Switch back to Rows: Large still pressed and rows still at 240.
    await chooseLayout(page, 'Rows')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('rows')
    await expect(rowSizeButton(page, 'Large')).toHaveAttribute('aria-pressed', 'true')
    await expectBoxesMatchPlaced(page, o, exp(240), 'Back to Rows Large')

    // Save and reload: opens identically with no write.
    await waitSaved(page)
    const beforeReload = await probeDoc(page)
    const idbBefore = await snapshotIdb(page)
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect.poll(async () => (await probeDoc(page)).frames?.length).toBe(1)
    expect(await probeDoc(page)).toEqual(beforeReload)
    expect((await probeState(page)).dirty).toBe(false)
    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(idbBefore)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R4 with pictures only (including a cropped picture)
// =================================================================================================

test.describe('R4: pictures only in a Rows frame', () => {
  test('R4, R3: mixed shapes and a cropped picture match arrange() exactly and keep their shape', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const f = frameRec('f1', 60, 60, 620, 680, { layout: 'rows' })
    const objects = [
      imageRec('wide', 0, 0, { frameId: 'f1', assetId: 'a-wide', scaleX: 0.3, scaleY: 0.3 }),
      imageRec('tall', 0, 0, { frameId: 'f1', assetId: 'a-tall', scaleX: 0.4, scaleY: 0.4 }),
      // Cropped 200x100 -> 80x80 square crop (aspect 1, not 2!)
      imageRec('cropped', 0, 0, { frameId: 'f1', assetId: 'a-wide', crop: { x: 40, y: 10, width: 80, height: 80 }, scaleX: 0.5, scaleY: 0.5 }),
      imageRec('short', 0, 0, { frameId: 'f1', assetId: 'a-short', scaleX: 0.5, scaleY: 0.5 }),
      imageRec('slim', 0, 0, { frameId: 'f1', assetId: 'a-slim', scaleX: 0.5, scaleY: 0.5 }),
      imageRec('sq', 0, 0, { frameId: 'f1', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
    ]

    const o = await openBoard(page, [f], objects)
    const doc = await probeDoc(page)
    const pieces: LayoutPiece[] = objects.map((obj) => {
      const sz = cropOrNatural(obj as RowsStoredObject)
      return { id: obj.id, aspect: sz.width / sz.height }
    })
    const expected = arrange(f, { layout: 'rows', columns: 3, rowHeight: 180 }, pieces, noFit)
    await expectBoxesMatchPlaced(page, o, expected, 'pictures only')

    // No picture is stretched out of shape (scaleX === scaleY).
    for (const obj of objects) {
      const rec = objOf(doc, obj.id)
      expect(rec.scaleX, `${obj.id} scaleX === scaleY`).toBeCloseTo(rec.scaleY!, 4)
    }
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R4 and R5 with notes (inline in a row, solo last row, turned, fixed height scrolling)
// =================================================================================================

test.describe('R4, R5: notes as scaled tiles in a Rows frame', () => {
  test('R4, R5: note between pictures matches row height, keeps stored width/fontSize/words/line wraps, draws glyphs at scale; solo last-row note fills inside width', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1100 })
    const f = frameRec('f1', 60, 60, 600, 720) // Freeform first so we measure baseline lines and glyph height!
    const noteWords = 'Warm grain on the inner sleeve with soft amber light across the edge of the table'
    const soloWords = 'Solo note in the last row\nSecond line'
    // The solo note sits well below p0: the reading order that turning a layout on uses (Y16) takes a
    // picture with no stored original size as 400 by 300 (Z11), and at 320 read the solo note as p0's
    // note, putting it second instead of last.
    const objects = [
      imageRec('p0', 80, 80, { frameId: 'f1', assetId: 'a-sq', scaleX: 0.6, scaleY: 0.6 }),
      textRec('midNote', 200, 80, noteWords, { frameId: 'f1', fontSize: 16, width: 180, surface: 'card' }),
      imageRec('p1', 420, 80, { frameId: 'f1', assetId: 'a-sq', scaleX: 0.6, scaleY: 0.6 }),
      textRec('soloNote', 80, 480, soloWords, { frameId: 'f1', fontSize: 16, width: 200 }),
    ]

    const o = await openBoard(page, [f], objects)

    // Measure baseline lines, box height and glyph height BEFORE joining Rows (at scale 1).
    const baseLines = await wrappedLinesOf(page, 'midNote')
    expect(baseLines.length).toBeGreaterThanOrEqual(3)
    const baseGlyph = await glyphHeightOf(page, 'midNote')
    const baseBox = await sceneBoxOf(page, o, 'midNote')

    // Turn Rows on.
    await row(page, 'f1').click()
    await chooseLayout(page, 'Rows')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('rows')

    const doc = await probeDoc(page)
    const midRec = objOf(doc, 'midNote')
    const soloRec = objOf(doc, 'soloNote')

    // Stored width, fontSize and words are untouched; scale is stored.
    expect(midRec.width).toBe(180)
    expect(midRec.fontSize).toBe(16)
    expect(midRec.text).toBe(noteWords)
    expect(typeof midRec.scale === 'number' && midRec.scale > 0).toBe(true)

    // Row 0: midNote is as tall as the pictures p0 and p1 in its row; drawn width / stored width === scale (and same in height).
    const p0Box = await sceneBoxOf(page, o, 'p0')
    const midBox = await sceneBoxOf(page, o, 'midNote')
    const p1Box = await sceneBoxOf(page, o, 'p1')
    expect(midBox.height).toBeCloseTo(p0Box.height, 0)
    expect(midBox.height).toBeCloseTo(p1Box.height, 0)
    expect(midBox.width / midRec.width!).toBeCloseTo(midRec.scale!, 2)
    expect(midBox.height / baseBox.height).toBeCloseTo(midRec.scale!, 2)

    // Lines break at the exact same words as before it joined!
    expect(await wrappedLinesOf(page, 'midNote')).toEqual(baseLines)

    // Letters are drawn scale times their unscaled size!
    const scaledGlyph = await glyphHeightOf(page, 'midNote')
    expect(scaledGlyph / baseGlyph).toBeCloseTo(midRec.scale!, 1)

    // Solo note in the last row fills the frame's inside width (600 - 32 = 568).
    const soloBox = await sceneBoxOf(page, o, 'soloNote')
    const insideW = f.width - 2 * LAYOUT_PAD
    expect(soloBox.width).toBeCloseTo(insideW, 0)
    expect(soloRec.width).toBe(200)
    expect(soloRec.fontSize).toBe(16)
    expect(soloRec.scale).toBeCloseTo(insideW / 200, 2)
    expect(o.errors).toEqual([])
  })

  test('R4, R5, Y11: turned note and turned picture keep their angle and their upright boxes fill their arrange() rectangles', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const f = frameRec('f1', 60, 60, 600, 640)
    const objects = [
      imageRec('turnedPic', 80, 80, { frameId: 'f1', assetId: 'a-wide', angle: -18, scaleX: 0.6, scaleY: 0.6 }),
      textRec('turnedNote', 300, 80, 'A turned tile note\nwith two lines', { frameId: 'f1', fontSize: 18, width: 180, angle: 22 }),
      imageRec('upright', 80, 280, { frameId: 'f1', assetId: 'a-sq', scaleX: 0.6, scaleY: 0.6 }),
    ]

    const o = await openBoard(page, [f], objects)

    // Measure the note's unrotated own height by reading its proxy height while Freeform (unscaled).
    const noteProxyBefore = (await probeProxy(page, 'turnedNote'))!
    const noteTurnedBox = fitTilted({ width: 180, height: noteProxyBefore.height }, 22, 100).box
    const picTurnedBox = fitTilted({ width: PIC_WIDE.width, height: PIC_WIDE.height }, -18, 100).box

    await row(page, 'f1').click()
    await chooseLayout(page, 'Rows')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('rows')

    const doc = await probeDoc(page)
    expect(objOf(doc, 'turnedPic').angle).toBeCloseTo(-18, 4)
    expect(objOf(doc, 'turnedNote').angle).toBeCloseTo(22, 4)

    const pieces: LayoutPiece[] = [
      { id: 'turnedPic', aspect: picTurnedBox.width / picTurnedBox.height },
      { id: 'turnedNote', aspect: noteTurnedBox.width / noteTurnedBox.height },
      { id: 'upright', aspect: 1 },
    ]
    const expected = arrange(f, { layout: 'rows', columns: 3, rowHeight: 180 }, pieces, noFit)
    await expectBoxesMatchPlaced(page, o, expected, 'turned cards', 2.0)
    expect(o.errors).toEqual([])
  })

  test('R4, R5: a note with a fixed height keeps its fixed height stored, is drawn scaled, and still scrolls', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const longText = Array.from({ length: 18 }, (_, i) => `Scrollable line ${i + 1} of the fixed note`).join('\n')
    const f = frameRec('f1', 60, 60, 392, 500, { layout: 'rows' }) // inside width 360 -> width 240 gets scale 1.5!
    const o = await openBoard(page, [f], [
      textRec('fixed', 0, 0, longText, { frameId: 'f1', fontSize: 16, width: 240, height: 100 }),
    ])

    const doc = await probeDoc(page)
    const rec = objOf(doc, 'fixed')
    expect(rec.height).toBe(100)
    expect(rec.width).toBe(240)
    expect(rec.fontSize).toBe(16)
    expect(expectScale(rec.scale, 'fixed note scale')).toBeCloseTo(360 / 240, 2) // 1.5

    const box = await sceneBoxOf(page, o, 'fixed')
    expect(box.width).toBeCloseTo(360, 0)
    expect(box.height).toBeCloseTo(150, 0)

    // Still scrolls with the wheel over the scaled card!
    const beforeScroll = await scrollOf(page, 'fixed')
    expect(beforeScroll.max).toBeGreaterThan(20)
    expect(beforeScroll.top).toBe(0)

    const rect = (await probeCardRect(page, 'fixed'))!
    await page.mouse.move(rect.left + rect.width / 2, rect.top + rect.height / 2)
    await page.mouse.wheel(0, 140)
    await expect.poll(async () => (await scrollOf(page, 'fixed')).top).toBeGreaterThan(10)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R5: Hit testing, selection box and caret placement at scale well above 1 and well below 1
// =================================================================================================

test.describe('R5: hit testing, selection box and clicking into words at scale > 1 and scale < 1', () => {
  test('R5: at scale well above 1 and well below 1, clicking inside selects, clicking outside does not, selection box matches drawn box, and double-clicking a word puts caret in that word', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    // 600-wide Small Rows frame (inside 568, rowHeight 120):
    // Row 0: [smallNote (tall 10-line note, width 240, fontSize 24 -> h~340, scale ~0.34!), wide1 (2), wide2 (2)]
    // Row 1: [bigNote (2-line note, width 180, fontSize 16 -> alone in row 1 -> scale = 568/180 ~ 3.16!)]
    const f = frameRec('f1', 60, 60, 600, 560, { layout: 'rows', rowSize: 'small' })
    const smallLines = [
      'Alpha bravo',
      'Charlie delta',
      'Echo foxtrot',
      'Golf hotel',
      'India juliet',
      'Kilo lima',
      'Mike november',
      'Oscar papa',
      'Quebec romeo',
      'Sierra tango',
    ].join('\n')
    const bigLines = 'First alpha target bravo\nSecond charlie delta'

    const o = await openBoard(page, [f], [
      textRec('small', 0, 0, smallLines, { frameId: 'f1', fontSize: 24, width: 240 }),
      imageRec('w1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('w2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      textRec('big', 0, 0, bigLines, { frameId: 'f1', fontSize: 16, width: 180 }),
    ])

    const doc = await probeDoc(page)
    const smallScale = expectScale(objOf(doc, 'small').scale, 'small scale')
    const bigScale = expectScale(objOf(doc, 'big').scale, 'big scale')
    expect(smallScale).toBeLessThan(0.6)
    expect(bigScale).toBeGreaterThan(2.0)

    const smallRect = (await probeCardRect(page, 'small'))!
    const bigRect = (await probeCardRect(page, 'big'))!

    // 1. Scale > 1 (big):
    // Click outside big's drawn box (below its bottom) -> does not select big.
    await page.mouse.click(bigRect.left + 80, bigRect.bottom + 14)
    expect((await probeState(page)).selected).not.toContain('big')

    // Click inside big's drawn box PAST its unscaled width (stored width 180, drawn width 568) -> selects big!
    await page.mouse.click(bigRect.left + 380, bigRect.top + bigRect.height / 2)
    expect((await probeState(page)).selected).toEqual(['big'])

    // Selection box (Fabric proxy corners) matches drawn box.
    const bigCorners = (await probeCorners(page, 'big'))!
    expect(Math.abs(bigCorners[0]!.x - bigRect.left)).toBeLessThanOrEqual(2)
    expect(Math.abs(bigCorners[0]!.y - bigRect.top)).toBeLessThanOrEqual(2)
    expect(Math.abs(bigCorners[2]!.x - bigRect.right)).toBeLessThanOrEqual(2)
    expect(Math.abs(bigCorners[2]!.y - bigRect.bottom)).toBeLessThanOrEqual(2)

    // Double-click the word "target" inside big -> caret/selection lands in "target"!
    const targetPt = await wordCenterInCard(page, 'big', 'target')
    await page.mouse.dblclick(targetPt.x, targetPt.y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    const bigEdit = (await editedText(page))!
    const targetStart = bigLines.indexOf('target')
    const targetEnd = targetStart + 'target'.length
    expect(bigEdit.start).toBeGreaterThanOrEqual(targetStart)
    expect(bigEdit.end).toBeLessThanOrEqual(targetEnd)
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)

    // 2. Scale < 1 (small):
    // Click just outside small's drawn box (just above its top edge) -> does not select small.
    await page.mouse.click(smallRect.left + smallRect.width / 2, smallRect.top - 10)
    expect((await probeState(page)).selected).not.toContain('small')

    // Click inside small's drawn box -> selects small!
    await page.mouse.click(smallRect.left + smallRect.width / 2, smallRect.top + smallRect.height / 2)
    expect((await probeState(page)).selected).toEqual(['small'])

    // Selection box matches drawn box.
    const smallCorners = (await probeCorners(page, 'small'))!
    expect(Math.abs(smallCorners[0]!.x - smallRect.left)).toBeLessThanOrEqual(2)
    expect(Math.abs(smallCorners[0]!.y - smallRect.top)).toBeLessThanOrEqual(2)
    expect(Math.abs(smallCorners[2]!.x - smallRect.right)).toBeLessThanOrEqual(2)
    expect(Math.abs(smallCorners[2]!.y - smallRect.bottom)).toBeLessThanOrEqual(2)

    // Double-click the word "Echo" inside small -> caret/selection lands in "Echo"!
    const echoPt = await wordCenterInCard(page, 'small', 'Echo')
    await page.mouse.dblclick(echoPt.x, echoPt.y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    const smallEdit = (await editedText(page))!
    const echoStart = smallLines.indexOf('Echo')
    const echoEnd = echoStart + 'Echo'.length
    expect(smallEdit.start).toBeGreaterThanOrEqual(echoStart)
    expect(smallEdit.end).toBeLessThanOrEqual(echoEnd)
    await page.keyboard.press('Escape')
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R3 with captions (under, over, beside)
// =================================================================================================

test.describe('R3, R4, Y49: captioned pictures in a Rows frame', () => {
  test('R3, R4, Y49: pictures with captions under, over and beside are each one tile scaled by one factor, square to the picture, matching R3 aspect math', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1100 })
    const rowHeight = 180
    const gap = captionGap(14)
    const f = frameRec('f1', 60, 60, 620, 680, { layout: 'rows' })

    // Reference widths at one row height (180):
    // - pUnder (a-wide 200x100): refPicW = 360, refPicH = 180
    // - pOver  (a-sq 120x120):   refPicW = 180, refPicH = 180
    // - pSide  (a-sq 120x120):   refPicW = 180, refPicH = 180; caption keeps its own width (110)
    const underText = 'Caption under the wide photo'
    const overText = 'Caption above the square'
    const sideText = 'Caption beside the square photo'

    const o = await openBoard(page, [f], [
      // Reference loose cards at the exact R3 reference widths to measure each caption's own height independently!
      textRec('ref-under', 740, 60, underText, { fontSize: 14, width: 360 }),
      textRec('ref-over', 740, 140, overText, { fontSize: 14, width: 180 }),
      textRec('ref-side', 740, 240, sideText, { fontSize: 14, width: 110 }),

      // Tile 0: wide picture with caption below (snapped off-centre to verify Y49 squares it!)
      imageRec('pUnder', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      textRec('cUnder', 0, 0, underText, { frameId: 'f1', captionOf: 'pUnder', captionPosition: 0.85, fontSize: 14, width: 150 }),

      // Tile 1: square picture with caption above
      imageRec('pOver', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      textRec('cOver', 0, 0, overText, { frameId: 'f1', captionOf: 'pOver', captionSide: 'top', fontSize: 14, width: 150 }),

      // Tile 2: square picture with caption on the right
      imageRec('pSide', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      textRec('cSide', 0, 0, sideText, { frameId: 'f1', captionOf: 'pSide', captionSide: 'right', fontSize: 14, width: 110 }),
    ])

    // Independent caption heights measured from the loose scale-1 reference cards.
    const hUnder = (await sceneBoxOf(page, o, 'ref-under')).height
    const hOver = (await sceneBoxOf(page, o, 'ref-over')).height
    const hSide = (await sceneBoxOf(page, o, 'ref-side')).height

    // R3 tile shapes at rowHeight = 180:
    const refUnder = { picW: 360, picH: rowHeight, pairW: 360, pairH: rowHeight + gap + hUnder }
    const refOver = { picW: 180, picH: rowHeight, pairW: 180, pairH: rowHeight + gap + hOver }
    const refSide = { picW: 180, picH: rowHeight, pairW: 180 + gap + 110, pairH: Math.max(rowHeight, hSide) }

    const pieces: LayoutPiece[] = [
      { id: 'pUnder', aspect: refUnder.pairW / refUnder.pairH },
      { id: 'pOver', aspect: refOver.pairW / refOver.pairH },
      { id: 'pSide', aspect: refSide.pairW / refSide.pairH },
    ]
    const expected = arrange(f, { layout: 'rows', columns: 3, rowHeight }, pieces, noFit)
    const expMap = new Map(expected.map((p) => [p.id, p]))
    const doc = await probeDoc(page)

    // Helper to assert each pair's union box, shared scale factor, and square alignment.
    const checkPair = async (
      picId: string,
      capId: string,
      side: 'bottom' | 'top' | 'right',
      ref: { picW: number; picH: number; pairW: number; pairH: number },
    ) => {
      const place = expMap.get(picId)!
      const pBox = await sceneBoxOf(page, o, picId)
      const cBox = await sceneBoxOf(page, o, capId)
      const union = {
        left: Math.min(pBox.left, cBox.left),
        top: Math.min(pBox.top, cBox.top),
        right: Math.max(pBox.right, cBox.right),
        bottom: Math.max(pBox.bottom, cBox.bottom),
      }
      expect(Math.abs(union.left - place.left), `${picId} union left`).toBeLessThanOrEqual(2)
      expect(Math.abs(union.top - place.top), `${picId} union top`).toBeLessThanOrEqual(2)
      expect(Math.abs(union.right - union.left - place.width), `${picId} union width`).toBeLessThanOrEqual(2)
      expect(Math.abs(union.bottom - union.top - place.height), `${picId} union height`).toBeLessThanOrEqual(2)

      // Shared scale factor: caption.scale === picture's drawn width / reference picture width at rowHeight.
      const factor = place.width / ref.pairW
      const capRec = objOf(doc, capId)
      expect(pBox.width / ref.picW, `${picId} pic factor`).toBeCloseTo(factor, 2)
      expect(capRec.scale, `${capId} scale === pic factor`).toBeCloseTo(pBox.width / ref.picW, 2)

      // Side & squareness (Y49).
      if (side === 'bottom') {
        expect(Math.abs(cBox.left - pBox.left), `${capId} aligned left`).toBeLessThanOrEqual(1.5)
        expect(Math.abs(cBox.width - pBox.width), `${capId} same width`).toBeLessThanOrEqual(2)
        expect(cBox.top).toBeGreaterThan(pBox.bottom)
      } else if (side === 'top') {
        expect(Math.abs(cBox.left - pBox.left), `${capId} aligned left`).toBeLessThanOrEqual(1.5)
        expect(Math.abs(cBox.width - pBox.width), `${capId} same width`).toBeLessThanOrEqual(2)
        expect(pBox.top).toBeGreaterThan(cBox.bottom)
      } else {
        expect(Math.abs(cBox.top - pBox.top), `${capId} aligned top`).toBeLessThanOrEqual(1.5)
        expect(cBox.left).toBeGreaterThan(pBox.right)
      }
    }

    await checkPair('pUnder', 'cUnder', 'bottom', refUnder)
    await checkPair('pOver', 'cOver', 'top', refOver)
    await checkPair('pSide', 'cSide', 'right', refSide)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// M12 and Y14: Reload writes nothing, boxes identical; arrange again changes nothing
// =================================================================================================

test.describe('M12, Y14: reload writes nothing and arranging again changes nothing', () => {
  test('M12, Y14: reloading a saved Rows board writes nothing and keeps every box identical; arranging again or nudging the frame keeps scales identical', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const f = frameRec('f1', 60, 60, 600, 620, { layout: 'rows' })
    const objects = [
      imageRec('p0', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      textRec('n0', 0, 0, 'A scaled note\nwith two lines', { frameId: 'f1', fontSize: 16, width: 180, surface: 'card' }),
      imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-tall', angle: 15 }),
      textRec('n1', 0, 0, 'Tilted note', { frameId: 'f1', fontSize: 18, width: 160, angle: -12 }),
      imageRec('loose', 740, 120, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
    ]

    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await openBlank(page)
    const usedAssets = DEFAULT_ASSETS.filter((a) => ['a-wide', 'a-tall', 'a-sq'].includes(a.id))
    await seedRaw(page, 3, { version: 3, title: 'Rows reload', frames: [f], objects, viewport: UNIT }, usedAssets)
    const idbBefore = await snapshotIdb(page)
    await installProbe(page)
    await openApp(page)
    const at = await sceneToPage(page, UNIT)

    // Opening arranged the board with NO undo step and NO write (Y31).
    const opened = await probeDoc(page)
    expectScale(objOf(opened, 'n0').scale, 'n0 opened scale')
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(idbBefore)

    // Arrange again via commitStep: identical, still 0 undo steps (Y14).
    await commitStep(page)
    expect(await probeDoc(page)).toEqual(opened)
    expect((await probeState(page)).undoDepth).toBe(0)

    // Save once via an unrelated edit (move loose card).
    await drag(page, at(770, 150), at(810, 180))
    await waitSaved(page)
    const beforeReload = await probeDoc(page)
    const idbSaved = await snapshotIdb(page)
    const boxesBefore = await Promise.all(['p0', 'n0', 'p1', 'n1'].map((id) => probeCardRect(page, id)))

    // Reload: opens with identical doc and boxes, and writes nothing!
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect.poll(async () => (await probeDoc(page)).frames?.length).toBe(1)
    expect(await probeDoc(page)).toEqual(beforeReload)
    const boxesAfter = await Promise.all(['p0', 'n0', 'p1', 'n1'].map((id) => probeCardRect(page, id)))
    expect(boxesAfter).toEqual(boxesBefore)
    expect((await probeState(page)).dirty).toBe(false)
    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(idbSaved)

    // Nudge the frame by its label: every scale stays identical (M1, M12, Y14).
    await row(page, 'f1').click()
    const lbl = labelOf({ errors, at }, f)
    await drag(page, lbl, { x: lbl.x + 30, y: lbl.y + 20 })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').left).toBeGreaterThan(f.left + 15)
    const nudged = await probeDoc(page)
    expect(objOf(nudged, 'n0').scale).toBeCloseTo(objOf(beforeReload, 'n0').scale!, 4)
    expect(objOf(nudged, 'n1').scale).toBeCloseTo(objOf(beforeReload, 'n1').scale!, 4)
    expect(errors).toEqual([])
  })
})

// =================================================================================================
// R6: Leaving a Rows frame — each way as its own test
// =================================================================================================

test.describe('R6: leaving a Rows frame folds scale into stored sizes', () => {
  test('R6: drag a scaled note out to open canvas (owner example: Size 16 at 1.5x -> Size 24, typing 16 makes it 16; Undo puts back exact scale)', async ({ page }) => {
    // 332-wide Rows frame -> inside width 300. Three-line note of width 200 at Size 16 alone -> scale === 1.5!
    const f = frameRec('f1', 60, 60, 332, 300, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      textRec('n', 0, 0, 'First line of note\nSecond line of note\nThird line of note', { frameId: 'f1', fontSize: 16, width: 200 }),
    ])

    const beforeDoc = await probeDoc(page)
    const beforeRec = objOf(beforeDoc, 'n')
    const oldScale = expectScale(beforeRec.scale, 'R6 drag out initial scale')
    expect(oldScale).toBeCloseTo(1.5, 3)
    const boxBefore = await sceneBoxOf(page, o, 'n')

    // Inside the frame, Size shows 16 (its own fontSize).
    await row(page, 'n').click()
    await expect(fontSizeField(page)).toHaveValue('16')

    // Drag the note out to the open canvas.
    await dragCard(page, o, 'n', { x: 640, y: 200 })
    await expect.poll(async () => objOf(await probeDoc(page), 'n').frameId).toBeUndefined()

    const afterRec = objOf(await probeDoc(page), 'n')
    const boxAfter = await sceneBoxOf(page, o, 'n')
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(Object.prototype.hasOwnProperty.call(afterRec, 'scale')).toBe(false)
    expect(afterRec.fontSize).toBe(roundPositive(16 * oldScale, 2)) // 24
    expect(afterRec.width).toBe(roundPositive(200 * oldScale)) // 300
    // Drawn size matches what it had in the frame (to corner-drag rounding of ~1-2 units).
    expect(Math.abs(boxAfter.width - boxBefore.width)).toBeLessThanOrEqual(2)
    expect(Math.abs(boxAfter.height - boxBefore.height)).toBeLessThanOrEqual(2)

    // Size field says 24; typing 16 into Size makes its fontSize 16!
    await expect(fontSizeField(page)).toHaveValue('24')
    await fontSizeField(page).click()
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.type('16')
    await page.keyboard.press('Enter')
    await expect.poll(async () => objOf(await probeDoc(page), 'n').fontSize).toBe(16)

    // Undo size change, then Undo drag (one undo step for the drag) -> back in frame with exact scale, fontSize and width.
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'n').fontSize).toBe(24)
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'n').frameId).toBe('f1')
    expect((await probeState(page)).undoDepth).toBe(0)
    const restored = objOf(await probeDoc(page), 'n')
    expect(restored.scale).toBe(beforeRec.scale)
    expect(restored.fontSize).toBe(16)
    expect(restored.width).toBe(200)
    expect(o.errors).toEqual([])
  })

  test('R6: turn Rows frame to Freeform: every card stays where it stood, no scale remains, fontSize and width are folded', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 600, 500, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      imageRec('p0', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      textRec('n0', 0, 0, 'Row zero note\nSecond line', { frameId: 'f1', fontSize: 16, width: 180 }),
      textRec('n1', 0, 0, 'Solo last row note', { frameId: 'f1', fontSize: 14, width: 200, height: 60 }),
    ])

    const beforeDoc = await probeDoc(page)
    const s0 = expectScale(objOf(beforeDoc, 'n0').scale, 'n0 scale')
    const s1 = expectScale(objOf(beforeDoc, 'n1').scale, 'n1 scale')
    const boxesBefore = {
      p0: await sceneBoxOf(page, o, 'p0'),
      n0: await sceneBoxOf(page, o, 'n0'),
      n1: await sceneBoxOf(page, o, 'n1'),
    }

    await row(page, 'f1').click()
    await chooseLayout(page, 'Freeform')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBeUndefined()
    expect((await probeState(page)).undoDepth).toBe(1)

    const afterDoc = await probeDoc(page)
    for (const id of ['p0', 'n0', 'n1'] as const) {
      expect(Object.prototype.hasOwnProperty.call(objOf(afterDoc, id), 'scale'), `${id} no scale`).toBe(false)
      const b = await sceneBoxOf(page, o, id)
      expect(Math.abs(b.left - boxesBefore[id].left), `${id} left`).toBeLessThanOrEqual(2)
      expect(Math.abs(b.top - boxesBefore[id].top), `${id} top`).toBeLessThanOrEqual(2)
      expect(Math.abs(b.width - boxesBefore[id].width), `${id} width`).toBeLessThanOrEqual(2)
      expect(Math.abs(b.height - boxesBefore[id].height), `${id} height`).toBeLessThanOrEqual(2)
    }
    const n0 = objOf(afterDoc, 'n0')
    const n1 = objOf(afterDoc, 'n1')
    expect(n0.fontSize).toBe(roundPositive(16 * s0, 2))
    expect(n0.width).toBe(roundPositive(180 * s0))
    const n1Font = roundPositive(14 * s1, 2)
    expect(n1.fontSize).toBe(n1Font)
    expect(n1.width).toBe(roundPositive(200 * s1))
    expect(n1.height).toBe(heldFixedHeight(roundPositive(60 * s1), n1Font, undefined))

    // Undo restores Rows and exact scales.
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('rows')
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))
    expect(o.errors).toEqual([])
  })

  test('R6: turn Rows to Column: no scale left, each note is folded then fitted to the frame’s inside width', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 432, 500, { layout: 'rows' }) // inside width 400
    const o = await openBoard(page, [f], [
      textRec('n0', 0, 0, 'Note in rows\nLine two', { frameId: 'f1', fontSize: 16, width: 200 }),
      imageRec('p0', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
    ])

    const beforeDoc = await probeDoc(page)
    const oldScale = expectScale(objOf(beforeDoc, 'n0').scale, 'n0 scale')

    await row(page, 'f1').click()
    await chooseLayout(page, 'Column')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('column')
    expect((await probeState(page)).undoDepth).toBe(1)

    const afterDoc = await probeDoc(page)
    const n0 = objOf(afterDoc, 'n0')
    expect(Object.prototype.hasOwnProperty.call(n0, 'scale')).toBe(false)
    expect(n0.fontSize).toBe(roundPositive(16 * oldScale, 2))
    expect(n0.width).toBeCloseTo(f.width - 2 * LAYOUT_PAD, 0)
    expect((await sceneBoxOf(page, o, 'n0')).width).toBeCloseTo(f.width - 2 * LAYOUT_PAD, 0)

    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('rows')
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))
    expect(o.errors).toEqual([])
  })

  test('R6: delete the Rows frame (contents stay): no scale left and sizes folded', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 332, 300, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      textRec('n', 0, 0, 'Stays loose\nLine two', { frameId: 'f1', fontSize: 16, width: 200 }),
    ])

    const beforeDoc = await probeDoc(page)
    const oldScale = expectScale(objOf(beforeDoc, 'n').scale, 'R6 delete frame initial scale')
    expect(oldScale).toBeCloseTo(1.5, 3)

    await row(page, 'f1').click()
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await probeDoc(page)).frames?.length ?? 0).toBe(0)

    const after = objOf(await probeDoc(page), 'n')
    expect(after.frameId).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(after, 'scale')).toBe(false)
    expect(after.fontSize).toBe(roundPositive(16 * oldScale, 2))
    expect(after.width).toBe(roundPositive(200 * oldScale))

    await undoButton(page).click()
    await expect.poll(async () => (await probeDoc(page)).frames?.length ?? 0).toBe(1)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))
    expect(o.errors).toEqual([])
  })

  test.describe('R6: copy/paste onto open canvas (serial for clipboard)', () => {
    test.describe.configure({ mode: 'serial' })

    test('R6: copy a scaled note inside a Rows frame and paste onto open canvas: paste has no scale and is drawn as large as original', async ({ page }) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      const f = frameRec('f1', 60, 60, 332, 300, { layout: 'rows' })
      const o = await openBoard(page, [f], [
        textRec('n', 0, 0, 'Copied note\nSecond line', { frameId: 'f1', fontSize: 16, width: 200 }),
      ])

      const origScale = expectScale(objOf(await probeDoc(page), 'n').scale, 'R6 copy/paste initial scale')
      expect(origScale).toBeCloseTo(1.5, 3)
      const origBox = await sceneBoxOf(page, o, 'n')

      await row(page, 'n').click()
      await page.keyboard.press('Control+c')
      const openPt = o.at(680, 220)
      await page.mouse.move(openPt.x, openPt.y)
      await page.keyboard.press('Control+v')

      await expect.poll(async () => (await probeDoc(page)).objects.length).toBe(2)
      const afterDoc = await probeDoc(page)
      const pasted = afterDoc.objects.find((x) => x.id !== 'n')!
      expect(pasted.frameId).toBeUndefined()
      expect(Object.prototype.hasOwnProperty.call(pasted, 'scale')).toBe(false)
      expect(pasted.fontSize).toBe(roundPositive(16 * origScale, 2))
      expect(pasted.width).toBe(roundPositive(200 * origScale))

      const pastedBox = await sceneBoxOf(page, o, pasted.id)
      expect(Math.abs(pastedBox.width - origBox.width)).toBeLessThanOrEqual(2)
      expect(Math.abs(pastedBox.height - origBox.height)).toBeLessThanOrEqual(2)

      // Original stays scaled in the frame.
      expect(objOf(afterDoc, 'n').scale).toBeCloseTo(origScale, 3)
      expect(objOf(afterDoc, 'n').fontSize).toBe(16)
      expect(o.errors).toEqual([])
    })
  })

  test('R6: duplicate a scaled note inside a Rows frame: copy is a tile in the frame without double-scaling', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 332, 320, { layout: 'rows' }) // inside width 300
    const o = await openBoard(page, [f], [
      textRec('n', 0, 0, 'Duplicate me\nLine two', { frameId: 'f1', fontSize: 16, width: 200 }),
    ])
    expect(expectScale(objOf(await probeDoc(page), 'n').scale, 'R6 duplicate initial scale')).toBeCloseTo(1.5, 3)

    await row(page, 'n').click()
    await page.keyboard.press('Control+d')
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').length).toBe(2)

    // A two-line 200-wide note is about four times as wide as tall: at row height 180 it is wider
    // than the 300 inside width, so it closes a row of its own (Y9) and the copy does the same.
    // Each fills the inside width at 1.5, as the original did alone, and the copy sits below it.
    const members = membersOf(await probeDoc(page), 'f1')
    for (const m of members) {
      expect(m.frameId).toBe('f1')
      expect(m.fontSize).toBe(16)
      expect(m.width).toBe(200)
      expect(m.scale).toBeCloseTo(1.5, 3)
    }
    const [first, second] = [...members].sort((a, b) => a.top - b.top)
    expect(second!.top).toBeGreaterThan(first!.top + 30)
    expect(o.errors).toEqual([])
  })

  test('R6: a captioned picture dragged out of a Rows frame: caption loses scale and the pair looks as it did', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 480, 420, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      imageRec('pic', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      textRec('cap', 0, 0, 'Picture caption text', { frameId: 'f1', captionOf: 'pic', fontSize: 14, width: 180 }),
    ])

    const beforeDoc = await probeDoc(page)
    const capScale = expectScale(objOf(beforeDoc, 'cap').scale, 'cap scale')
    expect(capScale).toBeGreaterThan(1.2)
    const picBoxBefore = await sceneBoxOf(page, o, 'pic')
    const capBoxBefore = await sceneBoxOf(page, o, 'cap')

    await dragCard(page, o, 'pic', { x: 760, y: 220 })
    await expect.poll(async () => objOf(await probeDoc(page), 'pic').frameId).toBeUndefined()

    const afterDoc = await probeDoc(page)
    const capAfter = objOf(afterDoc, 'cap')
    expect(capAfter.captionOf).toBe('pic')
    expect(Object.prototype.hasOwnProperty.call(capAfter, 'scale')).toBe(false)
    expect(capAfter.fontSize).toBe(roundPositive(14 * capScale, 2))
    expect(capAfter.width).toBe(roundPositive(objOf(beforeDoc, 'cap').width! * capScale))

    const picBoxAfter = await sceneBoxOf(page, o, 'pic')
    const capBoxAfter = await sceneBoxOf(page, o, 'cap')
    expect(Math.abs(picBoxAfter.width - picBoxBefore.width)).toBeLessThanOrEqual(2)
    expect(Math.abs(picBoxAfter.height - picBoxBefore.height)).toBeLessThanOrEqual(2)
    expect(Math.abs(capBoxAfter.width - capBoxBefore.width)).toBeLessThanOrEqual(2)
    expect(Math.abs(capBoxAfter.height - capBoxBefore.height)).toBeLessThanOrEqual(2)

    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'pic').frameId).toBe('f1')
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R7: Controls inside a Rows frame (Size field shows/sets own fontSize, re-wraps, arranges in 1 step)
// =================================================================================================

test.describe('R7: text controls inside a Rows frame', () => {
  test('R7: Size shows own fontSize whatever its scale; setting Size larger keeps width, re-wraps to more lines, changes shape and arranges in one step', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 600, 520, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      textRec('n', 0, 0, 'Warm grain on the sleeve cover with light', { frameId: 'f1', fontSize: 14, width: 200 }),
      imageRec('p', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
    ])

    const beforeDoc = await probeDoc(page)
    const beforeScale = expectScale(objOf(beforeDoc, 'n').scale, 'R7 initial scale')
    expect(Math.abs(beforeScale - 1)).toBeGreaterThan(0.1)
    const linesBefore = await wrappedLinesOf(page, 'n')
    const pBoxBefore = await sceneBoxOf(page, o, 'p')

    await row(page, 'n').click()
    // Size shows own fontSize (14), NOT 14 * scale.
    await expect(fontSizeField(page)).toHaveValue('14')

    // Set Size to 28 -> keeps width 200, wraps into more lines, changes shape, arranges frame in one undo step!
    await fontSizeField(page).click()
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.type('28')
    await page.keyboard.press('Enter')

    await expect.poll(async () => objOf(await probeDoc(page), 'n').fontSize).toBe(28)
    const afterDoc = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(objOf(afterDoc, 'n').width).toBe(200)
    const linesAfter = await wrappedLinesOf(page, 'n')
    expect(linesAfter.length).toBeGreaterThan(linesBefore.length)

    // Taller note has a smaller aspect -> its row height / scale and picture p's size updated!
    expect(objOf(afterDoc, 'n').scale).not.toBeCloseTo(beforeScale, 2)
    const pBoxAfter = await sceneBoxOf(page, o, 'p')
    expect(Math.abs(pBoxAfter.width - pBoxBefore.width)).toBeGreaterThan(10)

    // Undo restores everything in one step.
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'n').fontSize).toBe(14)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R8: Typing in a note, in a caption, and starting a new text in a Rows frame
// =================================================================================================

test.describe('R8, Y47: typing in a Rows frame', () => {
  test('R8: typing three lines in a middle-row note moves nothing while editing, grows downward in front of row below (elementFromPoint), and clicking away arranges in one undo step', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1100 })
    // 600-wide Rows frame (inside 568):
    // Row 0: r0a (wide), r0b (wide)
    // Row 1 (middle): midNote (width 200, 3 lines), r1Pic (wide)
    // Row 2 (directly below midNote): r2a (wide), r2b (wide)
    const f = frameRec('f1', 60, 60, 600, 760, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      imageRec('r0a', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('r0b', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      textRec('midNote', 0, 0, 'Middle row note\nSecond line\nThird line', { frameId: 'f1', fontSize: 18, width: 200, surface: 'card' }),
      imageRec('r1Pic', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('r2a', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('r2b', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
    ])

    const beforeDoc = await probeDoc(page)
    const otherIds = ['r0a', 'r0b', 'r1Pic', 'r2a', 'r2b'] as const
    const othersBefore = Object.fromEntries(await Promise.all(otherIds.map(async (id) => [id, (await probeCardRect(page, id))!])))
    const noteBefore = (await probeCardRect(page, 'midNote'))!
    const noteRecBefore = objOf(beforeDoc, 'midNote')
    expectScale(noteRecBefore.scale, 'R8 midNote initial scale')
    const r2aRect = othersBefore.r2a!

    // Double-click midNote to start editing.
    await page.mouse.dblclick(noteBefore.left + 20, noteBefore.top + 20)
    await expect.poll(async () => (await probeState(page)).editing).toBe(true)
    await page.keyboard.press('Control+End')

    // Type three lines one by one: at EACH line, no other card moves, note keeps left/top/width/scale and grows downward.
    let prevHeight = noteBefore.height
    for (const added of ['Added line one', 'Added line two', 'Added line three']) {
      await page.keyboard.type(`\n${added}`)
      const nowRect = (await probeCardRect(page, 'midNote'))!
      const nowRec = objOf(await probeDoc(page), 'midNote')
      expect(nowRect.height, `grew after "${added}"`).toBeGreaterThan(prevHeight + 5)
      prevHeight = nowRect.height
      expect(Math.abs(nowRect.left - noteBefore.left), `left unchanged after "${added}"`).toBeLessThanOrEqual(1)
      expect(Math.abs(nowRect.top - noteBefore.top), `top unchanged after "${added}"`).toBeLessThanOrEqual(1)
      expect(Math.abs(nowRect.width - noteBefore.width), `width unchanged after "${added}"`).toBeLessThanOrEqual(1)
      expect(nowRec.scale, `scale unchanged after "${added}"`).toBe(noteRecBefore.scale)
      for (const id of otherIds) {
        expect(await probeCardRect(page, id), `${id} unchanged after "${added}"`).toEqual(othersBefore[id])
      }
      expect((await probeState(page)).undoDepth).toBe(0)
    }

    // Last typed line overlaps row 2's picture r2a AND is visible in front of it (elementFromPoint hits midNote)!
    const lastLinePt = await wordCenterInCard(page, 'midNote', 'Added line three')
    expect(lastLinePt.x).toBeGreaterThanOrEqual(r2aRect.left)
    expect(lastLinePt.x).toBeLessThanOrEqual(r2aRect.right)
    expect(lastLinePt.y).toBeGreaterThanOrEqual(r2aRect.top)
    expect(lastLinePt.y).toBeLessThanOrEqual(r2aRect.bottom)

    const hitId = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y)
      return el?.closest('[data-id]')?.getAttribute('data-id') ?? null
    }, lastLinePt)
    expect(hitId).toBe('midNote')

    // Click away on open canvas -> edit ends, frame arranges for new taller shape, exactly one undo step!
    const empty = o.at(760, 120)
    await page.mouse.click(empty.x, empty.y)
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    expect((await probeState(page)).undoDepth).toBe(1)

    const afterDoc = await probeDoc(page)
    expect(objOf(afterDoc, 'midNote').scale).not.toBeCloseTo(noteRecBefore.scale!, 2)
    expect(Math.abs(objOf(afterDoc, 'r2a').top - objOf(beforeDoc, 'r2a').top)).toBeGreaterThan(10)

    // Undo puts back original words, scale and boxes.
    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))
    expect(o.errors).toEqual([])
  })

  test('R8: Esc ends the edit of a Rows note the same way (arranges once, one undo step)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const f = frameRec('f1', 60, 60, 600, 620, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      textRec('n', 0, 0, 'First line\nSecond line', { frameId: 'f1', fontSize: 18, width: 200 }),
      imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('p2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
    ])

    const beforeDoc = await probeDoc(page)
    expectScale(objOf(beforeDoc, 'n').scale, 'R8 Esc initial scale')
    const p2Before = (await probeCardRect(page, 'p2'))!
    const nRect = (await probeCardRect(page, 'n'))!

    await page.mouse.dblclick(nRect.left + 20, nRect.top + 15)
    await expect.poll(async () => (await probeState(page)).editing).toBe(true)
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\nLine 3\nLine 4\nLine 5')
    expect(await probeCardRect(page, 'p2')).toEqual(p2Before)

    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'n').scale).not.toBeCloseTo(objOf(beforeDoc, 'n').scale!, 2)

    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))
    expect(o.errors).toEqual([])
  })

  for (const side of ['top', 'bottom'] as const) test(`R8: editing a ${side} caption in Rows keeps its top still until the edit ends`, { tag: '@smoke' }, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const f = frameRec('f1', 60, 60, 600, 680, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      imageRec('p0', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      textRec('cap0', 0, 0, 'Initial caption', { frameId: 'f1', captionOf: 'p0', ...(side === 'top' && { captionSide: side }), fontSize: 14, width: 200 }),
      imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('r1a', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('r1b', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
    ])

    const beforeDoc = await probeDoc(page)
    const r1aBefore = (await probeCardRect(page, 'r1a'))!
    const p1Before = (await probeCardRect(page, 'p1'))!
    const capRect = (await probeCardRect(page, 'cap0'))!
    const capScaleBefore = expectScale(objOf(beforeDoc, 'cap0').scale, 'R8 caption initial scale')

    await page.mouse.dblclick(capRect.left + 20, capRect.top + capRect.height / 2)
    await expect.poll(async () => (await probeState(page)).editing).toBe(true)
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\nCaption line 2\nCaption line 3\nCaption line 4')

    // Nothing else moved, caption kept its scale while growing downward.
    expect(await probeCardRect(page, 'p1')).toEqual(p1Before)
    expect(await probeCardRect(page, 'r1a')).toEqual(r1aBefore)
    expect(objOf(await probeDoc(page), 'cap0').scale).toBe(capScaleBefore)
    const typing = (await probeCardRect(page, 'cap0'))!
    expect(typing.height).toBeGreaterThan(capRect.height + 10)
    expect(typing.top).toBeCloseTo(capRect.top, 0)
    expect((await probeState(page)).undoDepth).toBe(0)

    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'cap0').scale).not.toBeCloseTo(capScaleBefore, 2)

    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))
    expect(o.errors).toEqual([])
  })

  test('R8, Y47: a new text started with the Text tool in a Rows frame joins as a scaled tile when ended with words, and changes nothing when empty', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 600, 480, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
    ])

    const before = await probeDoc(page)
    const bBox = await sceneBoxOf(page, o, 'b')
    expect(bBox.left, 'b arranged to right of a').toBeGreaterThan(f.left + LAYOUT_PAD + 100)
    const bCardBefore = (await probeCardRect(page, 'b'))!

    // Click in the gap just left of b (before b) -> floats while typing, nothing moves.
    await startTextAt(page, o, bBox.left - 4, bBox.top + 30)
    const id = await selectedId(page)
    await page.keyboard.type('New tile\nLine two')
    expect(objOf(await probeDoc(page), id).frameId).toBeUndefined()
    expect(await probeCardRect(page, 'b')).toEqual(bCardBefore)
    expect((await probeState(page)).undoDepth).toBe(0)

    // Leave edit: joins between a and b as a scaled tile in one undo step.
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    const after = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(membersOf(after, 'f1').map((m) => m.id)).toEqual(['a', id, 'b'])
    expect(typeof objOf(after, id).scale === 'number' && objOf(after, id).scale! > 0).toBe(true)

    // Undo removes it and restores board; wait for save before checking empty edit is clean.
    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(before))
    await expect.poll(async () => (await probeState(page)).dirty, { timeout: AUTOSAVE_QUIET_MS + 5000 }).toBe(false)

    // Empty new text: nothing changes, no undo step, not dirty.
    await startTextAt(page, o, bBox.left - 4, bBox.top + 30)
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(before))
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R9 (release only): Y23, Y25, Y26 — joining by left/right half, reordering across rows, drop back
// =================================================================================================

test.describe('R9 (release): joining by halves, reordering across rows, and dropping back in place', () => {
  for (const side of ['bottom', 'right'] as const) test(`R9: the gap from Rows to Column fits a photo with a ${side} caption`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const rows = frameRec('src', 40, 60, 540, 640, { layout: 'rows' })
    const column = frameRec('dest', 650, 60, 340, 700, { layout: 'column' })
    const o = await openBoard(page, [rows, column], [
      imageRec('photo', 0, 0, { frameId: 'src', assetId: 'a-wide' }),
      textRec('cap', 0, 0, 'Two tones of blue and a stripe of gold across the centre', {
        frameId: 'src', captionOf: 'photo', ...(side === 'right' && { captionSide: side }), fontSize: 18, width: 130,
      }),
      imageRec('next', 0, 0, { frameId: 'dest', assetId: 'a-wide' }),
    ])
    const next = await sceneBoxOf(page, o, 'next')
    await dragCard(page, o, 'photo', { x: next.left + next.width / 2, y: next.top + 25 }, { hold: true })
    const preview = (await probeCardRect(page, 'next'))!
    await page.mouse.up()
    await expect.poll(async () => membersOf(await probeDoc(page), 'dest').map(m => m.id)).toEqual(['photo', 'next'])
    const landed = (await probeCardRect(page, 'next'))!
    expect(landed.top).toBeCloseTo(preview.top, 0)
    expect(o.errors).toEqual([])
  })

  test('R9, Y23, Y25, Y26: loose picture dropped on left/right half of a tile joins before/after; dragging tile to another row reorders; dropping back in place changes nothing', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const f = frameRec('f1', 60, 60, 600, 560, { layout: 'rows' })
    const o = await openBoard(page, [f], [
      imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('d', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('looseL', 740, 100, { assetId: 'a-sq', scaleX: 0.6, scaleY: 0.6 }),
      imageRec('looseR', 740, 260, { assetId: 'a-tall', scaleX: 0.4, scaleY: 0.4 }),
    ])

    // 1. Drop back in place (Y26): small nudge inside own box changes nothing and makes no undo step.
    const initialDoc = await probeDoc(page)
    const idbBefore = await snapshotIdb(page)
    const aBox = await sceneBoxOf(page, o, 'a')
    await dragScene(
      page,
      o,
      { x: aBox.left + aBox.width / 2, y: aBox.top + aBox.height / 2 },
      { x: aBox.left + aBox.width / 2 + 5, y: aBox.top + aBox.height / 2 + 4 },
    )
    await page.waitForTimeout(120)
    expect(await probeDoc(page)).toEqual(initialDoc)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(idbBefore)

    // 2. Drop looseL on LEFT half of b -> joins before b: [a, looseL, b, c, d].
    const bBox = await sceneBoxOf(page, o, 'b')
    await dragCard(page, o, 'looseL', { x: bBox.left + bBox.width * 0.2, y: bBox.top + bBox.height / 2 })
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['a', 'looseL', 'b', 'c', 'd'])
    expect((await probeState(page)).undoDepth).toBe(1)

    // 3. Drop looseR on RIGHT half of a -> joins after a: [a, looseR, looseL, b, c, d].
    const aBox2 = await sceneBoxOf(page, o, 'a')
    await dragCard(page, o, 'looseR', { x: aBox2.left + aBox2.width * 0.8, y: aBox2.top + aBox2.height / 2 })
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['a', 'looseR', 'looseL', 'b', 'c', 'd'])
    expect((await probeState(page)).undoDepth).toBe(2)

    // 4. Drag tile 'd' (from bottom row) onto LEFT half of 'a' (top row) -> reorders to first!
    const aBox3 = await sceneBoxOf(page, o, 'a')
    await dragCard(page, o, 'd', { x: aBox3.left + aBox3.width * 0.2, y: aBox3.top + aBox3.height / 2 })
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['d', 'a', 'looseR', 'looseL', 'b', 'c'])
    expect((await probeState(page)).undoDepth).toBe(3)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// R9, Y48: Note whose words arrive from its file arranges a Rows frame without an undo step
// =================================================================================================

test.describe('R9, Y48: note file changed outside arranges a Rows frame without an undo step (vault)', () => {
  test('R9, Y48: when a note card’s file grows outside Yuriful, its Rows frame arranges without an undo step and Undo of an earlier step keeps it arranged', async ({ browser }) => {
    const GROWN = 'An outside paragraph that wraps over many lines and changes the tile shape. '.repeat(8).trim()
    const noteText = (id: string, words: string, extra: Partial<TextRecord> = {}): TextRecord => ({
      type: 'text',
      id,
      left: 0,
      top: 0,
      angle: 0,
      fontSize: 16,
      width: 200,
      text: words,
      ...extra,
    })
    const board: BoardState = {
      title: 'Rows Notes',
      frames: [{ id: 'f', name: 'Wall', left: 80, top: 80, width: 600, height: 480, layout: 'rows' }],
      objects: [
        noteText('note', 'Short note', { frameId: 'f', noteFile: 'Grow.md' }),
        noteText('peer', 'Peer tile\nLine two', { frameId: 'f' }),
        noteText('loose', 'Loose card', { left: 740, top: 100 }),
      ],
    }
    const seeded = writeBoardFile(board, { id: 'board-rows-notes', savedBy: 'test-seed' })
    if (!seeded) throw new Error('writeBoardFile failed')
    const vault = await startVaultProcess({ folderName: 'RowsStudio', seedBoardFile: { fileName: 'Rows Notes.board.jsonl', text: seeded } })
    const notesDir = path.join(vault.folder, 'notes')
    fs.mkdirSync(notesDir, { recursive: true })
    fs.writeFileSync(path.join(notesDir, 'Grow.md'), 'Short note\n', 'utf8')
    const context = await newVaultContext(browser)
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const cardEl = (id: string) => page.locator(`.scene-layer [data-id="${id}"]`)
    try {
      await openBoardAddress(page, vault)
      await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
      await expect(cardEl('note')).toContainText('Short note')

      // Confirm Rows arranged the pair. Each short note is far wider than tall: at row height 180 it is
      // wider than the inside width, so it closes a row of its own (Y9) and both fill that width.
      const noteBefore = (await cardEl('note').boundingBox())!
      const peerBefore = (await cardEl('peer').boundingBox())!
      expect(Math.abs(noteBefore.width - peerBefore.width)).toBeLessThanOrEqual(2)
      expect(peerBefore.y).toBeGreaterThan(noteBefore.y + noteBefore.height)
      expect(noteBefore.width).toBeGreaterThan(200)

      // One unrelated edit first so Undo is enabled.
      const looseBox = (await cardEl('loose').boundingBox())!
      await page.mouse.click(looseBox.x + 20, looseBox.y + 10)
      await page.keyboard.press('Delete')
      await expect(cardEl('loose')).toHaveCount(0)

      // Grow the note's file outside Yuriful.
      fs.writeFileSync(path.join(notesDir, 'Grow.md'), `${GROWN}\n`, 'utf8')
      await expect(cardEl('note')).toContainText('An outside paragraph', { timeout: 15_000 })

      // Rows frame re-arranged: note is taller -> smaller aspect -> narrower in its row (or peer wider), and both share height!
      await expect.poll(async () => {
        const n = (await cardEl('note').boundingBox())!
        const p = (await cardEl('peer').boundingBox())!
        return Math.abs(n.width - noteBefore.width) > 15 && Math.abs(n.height - p.height) <= 2
      }, { timeout: 10_000 }).toBe(true)

      // Saved board holds the new words and updated scale without an extra undo step.
      await expect.poll(() => {
        const objs = readVaultBoard(vault.folder)?.parsed.board.objects ?? []
        const n = objs.find((x) => x.id === 'note') as (TextRecord & { scale?: number }) | undefined
        return n?.text.startsWith('An outside') && typeof n.scale === 'number' && n.scale > 0
      }, { timeout: 15_000 }).toBe(true)

      // Undo takes back the loose delete (only 1 step!) and keeps the Rows frame arranged for the grown note!
      await undoButton(page).click()
      await expect(cardEl('loose')).toHaveCount(1)
      await expect(undoButton(page)).toBeDisabled()
      const noteAfterUndo = (await cardEl('note').boundingBox())!
      const peerAfterUndo = (await cardEl('peer').boundingBox())!
      expect(Math.abs(noteAfterUndo.height - peerAfterUndo.height)).toBeLessThanOrEqual(2)
      expect(errors).toEqual([])
    } finally {
      try {
        await context.close()
      } finally {
        await vault.cleanup()
      }
    }
  })
})
