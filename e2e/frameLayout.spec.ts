/**
 * Real-browser rule tests for Step 8b: frames with layout (docs/agent-canvas-slice-8-plan.md,
 * rules Y16 to Y32, Z3, M3 to M10, L1 to L4, decisions 1 to 5; spec section 9 rules 56-61 and
 * section 9.1 rules F1, F3, F8, F11-F14). Written before the implementation.
 *
 * Control selectors chosen (Inspector FramePanel, following clean-copy and existing group patterns):
 * - Layout choice: role="group" name="Layout" -> buttons "Freeform", "Column", "Masonry" (aria-pressed)
 * - Columns stepper (Masonry only): role="group" name="Columns" ->
 *     buttons "Fewer columns" (-) and "More columns" (+), readout role="status" name="Columns"
 */
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import {
  LAYOUT_GAP,
  LAYOUT_PAD,
  columnWidth,
  fitTilted,
  shownColumns,
} from '../src/model/frameLayout.ts'
import type { FrameLayout } from '../src/model/frameLayout.ts'
import { captionGap } from '../src/model/captions.ts'
import {
  AUTOSAVE_QUIET_MS,
  drag,
  dropImage,
  editedText,
  fetchRetrying,
  openApp,
  openBlank,
  pngBuffer,
  redoButton,
  releaseHydration,
  sceneToPage,
  seedRaw,
  snapshotIdb,
  stallHydration,
  status,
  storedDoc,
  tamperIdb,
  undoButton,
  waitSaved,
  withoutSizes,
} from './helpers.ts'
import type { SeedAsset, StoredBoard, StoredFrame, StoredObject, View } from './helpers.ts'

// ---- local types extending StoredBoard for Step 8b fields (no non-test file edits) ----------

type LayoutStoredFrame = StoredFrame & { layout?: FrameLayout; columns?: number }
type LayoutStoredObject = StoredObject & { span?: 2; column?: number }
type LayoutStoredBoard = Omit<StoredBoard, 'frames' | 'objects'> & {
  frames?: LayoutStoredFrame[]
  objects: LayoutStoredObject[]
}

interface LayoutProbe {
  doc: () => LayoutStoredBoard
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
  layoutSelection: (op: 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom' | 'space-x' | 'space-y') => void
  /** What the canvas highlights during a gesture or a file drag (review fixes). */
  feedback: () => { gaining: string[]; losing: string[]; drop: { frameId?: string } | null }
  /** Records a step as any edit does: arranges every layout frame first (review fixes, Y14). */
  commit: () => void
  /** A frame drawn as its preview is (`renderFrameToCanvas` with the editor's measurer), at one pixel per unit, as a PNG data URL (rule L5). */
  preview: (frameId: string) => Promise<string>
  /** The picture an agent asks for of a frame (`renderLivePicture`), one pixel per unit, as a data URL (rule L5). */
  livePicture: (frameId: string) => Promise<string>
}

declare global {
  interface Window {
    __layoutProbe: LayoutProbe
  }
}

// ---- read-only test probe (same route-injection pattern as e2e/card-height.spec.ts) ---------

async function installProbe(page: Page) {
  await page.route(/\/src\/main\.tsx(?:\?|$)/, async (route) => {
    const response = await fetchRetrying(route)
    const source = await response.text()
    await route.fulfill({
      response,
      body: `
      import { Editor as LayoutTestEditor } from '/src/editor/Editor.ts'
      import { idOf as layoutTestIdOf } from '/src/editor/objects.ts'
      const layoutOrigInit = LayoutTestEditor.prototype.init
      LayoutTestEditor.prototype.init = function () {
        const ed = this
        window.__layoutProbe = {
          doc: () => ed.getDoc(),
          state: () => ({
            viewport: ed.getViewport(),
            canUndo: ed.history.canUndo,
            canRedo: ed.history.canRedo,
            undoDepth: ed.history.index,
            dirty: ed.autosaver.hasUnsavedChanges,
            selected: ed.canvas.getActiveObjects().map((o) => layoutTestIdOf(o)).filter(Boolean),
            editing: ed.getState().editingText,
            cropping: ed.getState().cropping,
            readOnly: ed.getState().readOnly,
          }),
          controls: () => {
            const a = ed.canvas.getActiveObject()
            if (!a) return null
            a.setCoords()
            const r = ed.canvas.upperCanvasEl.getBoundingClientRect()
            const visible = {}
            const coords = {}
            for (const k of Object.keys(a.controls ?? {})) {
              visible[k] = typeof a.isControlVisible === 'function' ? a.isControlVisible(k) : true
            }
            for (const [k, c] of Object.entries(a.oCoords ?? {})) {
              coords[k] = { x: r.left + c.x, y: r.top + c.y }
            }
            return { hasControls: !!a.hasControls, visible, coords }
          },
          proxy: (id) => {
            const o = ed.canvas.getObjects().find((x) => layoutTestIdOf(x) === id)
            return o ? { left: o.left, top: o.top, width: o.width, height: o.height, scaleX: o.scaleX, scaleY: o.scaleY, angle: o.angle } : null
          },
          cardRect: (id) => {
            const el = document.querySelector('.scene-objects [data-id="' + id + '"]')
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
          },
          layoutSelection: (op) => ed.layoutSelection(op),
          feedback: () => ed.getFeedbackSnapshot(),
          commit: () => ed.commit(),
          preview: async (frameId) => {
            const { renderFrameToCanvas } = await import('/src/editor/renderFrameBitmap.ts')
            const scene = ed.snapshot()
            const frame = scene.frames.find((x) => x.id === frameId)
            const canvas = await renderFrameToCanvas(scene, frameId, {
              getImage: (id) => ed.assets.get(id),
              size: { width: frame.width, height: frame.height },
              measurer: ed.scene.layer.measurer,
              cardSize: (rec) => ed.scene.builtCardBound(rec),
            })
            return canvas.toDataURL('image/png')
          },
          livePicture: async (frameId) => {
            const frame = ed.snapshot().frames.find((x) => x.id === frameId)
            const picture = await ed.renderLivePicture(frameId, false, frame.width)
            return await new Promise((resolve) => {
              const reader = new FileReader()
              reader.onload = () => resolve(reader.result)
              reader.readAsDataURL(picture.blob)
            })
          },
        }
        return layoutOrigInit.call(this)
      }
      ${source}
      `,
    })
  })
}

// ---- fixtures and helpers -------------------------------------------------------------------

const UNIT: View = { zoom: 1, panX: 0, panY: 0 }
const PIC_WIDE: SeedAsset = { id: 'a-wide', name: 'wide.png', width: 200, height: 100, seed: 1 }
const PIC_TALL: SeedAsset = { id: 'a-tall', name: 'tall.png', width: 200, height: 300, seed: 2 }
const PIC_SHORT: SeedAsset = { id: 'a-short', name: 'short.png', width: 200, height: 60, seed: 3 }
const PIC_SQ: SeedAsset = { id: 'a-sq', name: 'sq.png', width: 120, height: 120, seed: 4 }
const DEFAULT_ASSETS: SeedAsset[] = [PIC_WIDE, PIC_TALL, PIC_SHORT, PIC_SQ]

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
  assetId: 'a-wide',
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
  width: 180,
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
  const version = opts.version ?? (objects.some((o) => (o as { height?: unknown; blocks?: unknown; surface?: unknown }).height !== undefined) ? 3 : 2)
  await openBlank(page)
  await seedRaw(page, version, { version, title: 'Frame layout', frames, objects, viewport: view }, opts.assets ?? DEFAULT_ASSETS)
  await installProbe(page)
  await openApp(page)
  return { errors, at: await sceneToPage(page, view) }
}

const probeDoc = (page: Page) => page.evaluate(() => window.__layoutProbe.doc())
const probeState = (page: Page) => page.evaluate(() => window.__layoutProbe.state())
const probeControls = (page: Page) => page.evaluate(() => window.__layoutProbe.controls())
const probeCardRect = (page: Page, id: string) => page.evaluate((id) => window.__layoutProbe.cardRect(id), id)

const inspector = (page: Page) => page.locator('.inspector')
const layoutGroup = (page: Page) => inspector(page).getByRole('group', { name: 'Layout', exact: true })
const layoutButton = (page: Page, kind: 'Freeform' | 'Column' | 'Masonry') =>
  layoutGroup(page).getByRole('button', { name: kind, exact: true })
const columnsGroup = (page: Page) => inspector(page).getByRole('group', { name: 'Columns', exact: true })
const fewerColumnsBtn = (page: Page) => columnsGroup(page).getByRole('button', { name: 'Fewer columns', exact: true })
const moreColumnsBtn = (page: Page) => columnsGroup(page).getByRole('button', { name: 'More columns', exact: true })
const columnsValue = (page: Page) => columnsGroup(page).getByRole('status', { name: 'Columns', exact: true })

const layersList = (page: Page) => page.getByRole('listbox', { name: 'Layers', exact: true })
const row = (page: Page, id: string) => layersList(page).locator(`[data-layer-id="${id}"]`)

/** Clicks a layout choice in the Frame inspector (asserts visibility first so missing controls fail fast). */
async function chooseLayout(page: Page, kind: 'Freeform' | 'Column' | 'Masonry') {
  const btn = layoutButton(page, kind)
  await expect(btn).toBeVisible()
  await btn.click()
}

async function clickColumns(page: Page, dir: 'more' | 'fewer') {
  const btn = dir === 'more' ? moreColumnsBtn(page) : fewerColumnsBtn(page)
  await expect(btn).toBeVisible()
  await btn.click()
}

const labelOf = (o: Opened, f: { left: number; top: number }) => {
  const c = o.at(f.left, f.top)
  return { x: c.x + 12, y: c.y - 14 }
}

const objOf = (doc: LayoutStoredBoard, id: string): LayoutStoredObject => {
  const found = doc.objects.find((o) => o.id === id)
  if (!found) throw new Error(`no object ${id}`)
  return found
}

const frameOf = (doc: LayoutStoredBoard, id: string): LayoutStoredFrame => {
  const found = (doc.frames ?? []).find((f) => f.id === id)
  if (!found) throw new Error(`no frame ${id}`)
  return found
}

const membersOf = (doc: LayoutStoredBoard, frameId: string): LayoutStoredObject[] =>
  doc.objects.filter((o) => o.frameId === frameId && !o.captionOf)

const assetSize = (assetId: string | undefined) => DEFAULT_ASSETS.find((a) => a.id === assetId) ?? PIC_WIDE

const imageWidth = (o: LayoutStoredObject) => assetSize(o.assetId).width * (o.scaleX ?? 1)
const imageHeight = (o: LayoutStoredObject) => assetSize(o.assetId).height * (o.scaleY ?? 1)

/** Drag from scene point to scene point (via page coordinates). */
async function dragScene(page: Page, o: Opened, from: { x: number; y: number }, to: { x: number; y: number }, opts: { hold?: boolean; steps?: number } = {}) {
  await drag(page, o.at(from.x, from.y), o.at(to.x, to.y), { steps: opts.steps ?? 10, hold: opts.hold })
}

/** Drag a card by its centre in live scene coordinates to a target scene point. */
async function dragCard(page: Page, o: Opened, id: string, to: { x: number; y: number }, opts: { hold?: boolean; offsetX?: number; offsetY?: number } = {}) {
  const p = await page.evaluate((id) => window.__layoutProbe.proxy(id), id)
  if (!p) throw new Error(`no proxy ${id}`)
  const cx = p.left + (p.width * p.scaleX) / 2 + (opts.offsetX ?? 0)
  const cy = p.top + (p.height * p.scaleY) / 2 + (opts.offsetY ?? 0)
  await dragScene(page, o, { x: cx, y: cy }, to, { hold: opts.hold })
}

// =================================================================================================
// 1. Turning layout on, off, and switching (Y16, Y17, Y18, M3, M7, Z1)
// =================================================================================================

test.describe('Y16–Y18, M3, M7: turning layout on, off and switching', () => {
  test('Y16: turning Column on puts contents in reading order, one undo step, nothing outside moves', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 320, 440, { name: 'Mood' })
    const other = frameRec('f2', 520, 80, 260, 260, { name: 'Other' })
    // Stored order is [bot, right, left], while positional reading order is [left, right, bot].
    const bot = imageRec('bot', 130, 340, { frameId: 'f1', scaleX: 0.5, scaleY: 0.5 })
    const right = imageRec('right', 290, 110, { frameId: 'f1', scaleX: 0.5, scaleY: 0.5 })
    const left = imageRec('left', 120, 110, { frameId: 'f1', scaleX: 0.5, scaleY: 0.5 })
    const loose = imageRec('loose', 540, 420, { scaleX: 0.5, scaleY: 0.5 })
    const inOther = imageRec('in-other', 550, 120, { frameId: 'f2', scaleX: 0.5, scaleY: 0.5 })

    const o = await openBoard(page, [f, other], [bot, right, left, loose, inOther])
    const before = await probeDoc(page)

    await row(page, 'f1').click()
    await chooseLayout(page, 'Column')

    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('column')
    const after = await probeDoc(page)
    const state = await probeState(page)

    // One undo step.
    expect(state.undoDepth).toBe(1)

    // Frame contents are in reading order [left, right, bot] and arranged in one column.
    expect(membersOf(after, 'f1').map((m) => m.id)).toEqual(['left', 'right', 'bot'])
    const expectedW = f.width - 2 * LAYOUT_PAD // 288
    const expectedH = expectedW / 2 // 200x100 aspect = 2 -> height 144
    const [m0, m1, m2] = membersOf(after, 'f1')
    expect(m0!.left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(m0!.top).toBeCloseTo(f.top + LAYOUT_PAD, 1)
    expect(imageWidth(m0!)).toBeCloseTo(expectedW, 1)
    expect(m1!.left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(m1!.top).toBeCloseTo(f.top + LAYOUT_PAD + expectedH + LAYOUT_GAP, 1)
    expect(m2!.top).toBeCloseTo(f.top + LAYOUT_PAD + 2 * (expectedH + LAYOUT_GAP), 1)

    // Nothing outside the frame moved.
    expect(withoutSizes(objOf(after, 'loose'))).toEqual(withoutSizes(objOf(before, 'loose')))
    expect(withoutSizes(objOf(after, 'in-other'))).toEqual(withoutSizes(objOf(before, 'in-other')))

    // One undo restores original freeform positions, original stacking order, and removes layout.
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBeUndefined()
    const undone = await probeDoc(page)
    expect(membersOf(undone, 'f1').map((m) => m.id)).toEqual(['bot', 'right', 'left'])
    expect(objOf(undone, 'left').left).toBeCloseTo(120, 1)
    expect(objOf(undone, 'bot').top).toBeCloseTo(340, 1)
    expect((await probeState(page)).undoDepth).toBe(0)

    // Redo brings Column back identically.
    await redoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('column')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['left', 'right', 'bot'])
    expect(o.errors).toEqual([])
  })

  test('Y17, M3, Z1: turning layout off removes layout and remembered columns, moves nothing, keeps frame.columns, one undo step', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 480, 440, { layout: 'masonry', columns: 3 })
    const a = imageRec('a', 116, 96, { frameId: 'f1', column: 0, span: 2 })
    const b = imageRec('b', 400, 96, { frameId: 'f1', column: 2, angle: 15 })
    const o = await openBoard(page, [f], [a, b])

    await row(page, 'f1').click()
    const arranged = await probeDoc(page)
    const beforeA = objOf(arranged, 'a')
    const beforeB = objOf(arranged, 'b')

    await chooseLayout(page, 'Freeform')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBeUndefined()

    const after = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)

    // Nothing moved; sizes, tilts and spans stay; remembered columns removed (M3); frame.columns kept (Z1).
    const afterA = objOf(after, 'a')
    const afterB = objOf(after, 'b')
    expect(afterA.left).toBeCloseTo(beforeA.left, 1)
    expect(afterA.top).toBeCloseTo(beforeA.top, 1)
    expect(afterA.scaleX).toBeCloseTo(beforeA.scaleX!, 4)
    expect(afterA.span).toBe(2)
    expect(afterA.column).toBeUndefined()

    expect(afterB.left).toBeCloseTo(beforeB.left, 1)
    expect(afterB.top).toBeCloseTo(beforeB.top, 1)
    expect(afterB.angle).toBeCloseTo(15, 1)
    expect(afterB.column).toBeUndefined()

    expect(frameOf(after, 'f1').columns).toBe(3)

    // Undo restores Masonry and remembered columns in one step.
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('masonry')
    const undone = await probeDoc(page)
    expect(objOf(undone, 'a').column).toBe(0)
    expect(objOf(undone, 'b').column).toBe(2)
    expect(o.errors).toEqual([])
  })

  test('Y18, M7: Freeform -> Masonry deals in reading order; Masonry -> Column -> Masonry keeps order and remembered columns', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 480, 460)
    // Stored order [c3, c1, c2]; visual reading order [c1, c2, c3].
    const c3 = imageRec('c3', 120, 320, { frameId: 'f1', scaleX: 0.5, scaleY: 0.5 })
    const c1 = imageRec('c1', 120, 100, { frameId: 'f1', scaleX: 0.5, scaleY: 0.5 })
    const c2 = imageRec('c2', 320, 100, { frameId: 'f1', scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [f], [c3, c1, c2])

    await row(page, 'f1').click()
    // Freeform -> Masonry: deals in reading order [c1, c2, c3] across default 3 columns.
    await chooseLayout(page, 'Masonry')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('masonry')
    const afterMasonry = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(membersOf(afterMasonry, 'f1').map((m) => m.id)).toEqual(['c1', 'c2', 'c3'])
    expect(membersOf(afterMasonry, 'f1').map((m) => m.column)).toEqual([0, 1, 2])

    // Seed a distinct remembered column assignment to verify Column -> Masonry keeps it (M3, M7).
    const f2 = frameRec('f2', 100, 80, 480, 460, { layout: 'masonry', columns: 3 })
    await openBoard(
      page,
      [f2],
      [
        imageRec('m1', 116, 96, { frameId: 'f2', column: 2 }),
        imageRec('m2', 116, 96, { frameId: 'f2', column: 0 }),
        imageRec('m3', 116, 96, { frameId: 'f2', column: 2 }),
      ],
    )
    await row(page, 'f2').click()
    await chooseLayout(page, 'Column')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f2').layout).toBe('column')
    const inColumn = await probeDoc(page)
    expect(membersOf(inColumn, 'f2').map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
    expect(membersOf(inColumn, 'f2').map((m) => m.column)).toEqual([2, 0, 2]) // M3: kept when switching layouts

    await chooseLayout(page, 'Masonry')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f2').layout).toBe('masonry')
    const backMasonry = await probeDoc(page)
    expect(membersOf(backMasonry, 'f2').map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
    expect(membersOf(backMasonry, 'f2').map((m) => m.column)).toEqual([2, 0, 2]) // M7: remembered columns restored
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// 2. Layout control, Columns stepper & guards (Y19, Z3, L3)
// =================================================================================================

test.describe('Y19, Z3, L3: panel controls, stepper bounds and guards', () => {
  test('Y19, Z3, L3: layout options, Columns stepper only for Masonry, - off at 1, + off at 8 and when another column would not fit', async ({ page }) => {
    // Wide frame fits 8 columns: 8*120 + 7*12 + 32 = 1076 <= 1120.
    // Zoomed out so the whole frame stays in view.
    const f = frameRec('f1', 100, 80, 1120, 420)
    await openBoard(page, [f], [imageRec('i1', 140, 120, { frameId: 'f1' })], { view: { zoom: 0.5, panX: 80, panY: 80 } })

    await row(page, 'f1').click()
    await expect(layoutGroup(page)).toBeVisible()
    await expect(layoutButton(page, 'Freeform')).toHaveAttribute('aria-pressed', 'true')
    await expect(layoutButton(page, 'Column')).toHaveAttribute('aria-pressed', 'false')
    await expect(layoutButton(page, 'Masonry')).toHaveAttribute('aria-pressed', 'false')
    await expect(columnsGroup(page)).toHaveCount(0)

    await chooseLayout(page, 'Column')
    await expect(layoutButton(page, 'Column')).toHaveAttribute('aria-pressed', 'true')
    await expect(columnsGroup(page)).toHaveCount(0)

    await chooseLayout(page, 'Masonry')
    await expect(layoutButton(page, 'Masonry')).toHaveAttribute('aria-pressed', 'true')
    await expect(columnsGroup(page)).toBeVisible()
    await expect(columnsValue(page)).toHaveText('3')
    await expect(fewerColumnsBtn(page)).toBeEnabled()
    await expect(moreColumnsBtn(page)).toBeEnabled()

    // Step down to 1: - disabled at 1.
    await clickColumns(page, 'fewer') // 2
    await expect(columnsValue(page)).toHaveText('2')
    await clickColumns(page, 'fewer') // 1
    await expect(columnsValue(page)).toHaveText('1')
    await expect(fewerColumnsBtn(page)).toBeDisabled()
    await expect(moreColumnsBtn(page)).toBeEnabled()

    // Step up to 8: + disabled at 8.
    for (let n = 2; n <= 8; n++) {
      await clickColumns(page, 'more')
      await expect(columnsValue(page)).toHaveText(String(n))
    }
    await expect(moreColumnsBtn(page)).toBeDisabled()
    await expect(fewerColumnsBtn(page)).toBeEnabled()

    // L3: frame of width 450 fits 3 columns (3*120 + 2*12 + 32 = 416 <= 450) but not 4 (548 > 450).
    // + must be disabled at 3, and enable once widened past 548.
    const narrow = frameRec('f-fit', 100, 80, 450, 360, { layout: 'masonry', columns: 3 })
    expect(shownColumns(450, 3)).toBe(3)
    expect(shownColumns(450, 4)).toBe(3)
    const o = await openBoard(page, [narrow], [imageRec('a', 120, 100, { frameId: 'f-fit' })])
    await row(page, 'f-fit').click()
    await expect(columnsValue(page)).toHaveText('3')
    await expect(moreColumnsBtn(page)).toBeDisabled()
    await expect(fewerColumnsBtn(page)).toBeEnabled()

    // Widen the frame by dragging its right handle (mr) by +160 -> width 610 (fits 4 columns).
    const mr = (await probeControls(page))!.coords.mr!
    await drag(page, mr, { x: mr.x + 160, y: mr.y })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f-fit').width).toBeGreaterThan(560)
    await expect(moreColumnsBtn(page)).toBeEnabled()
    expect(o.errors).toEqual([])
  })

  test('Y19 guard: locked frame disables layout and Columns controls and ignores clicks', async ({ page }) => {
    const f = frameRec('f-lock', 100, 80, 500, 360, { layout: 'masonry', columns: 3, locked: true })
    await openBoard(page, [f], [imageRec('a', 120, 100, { frameId: 'f-lock' })])

    await row(page, 'f-lock').click()
    await expect(layoutGroup(page)).toBeVisible()
    await expect(layoutButton(page, 'Freeform')).toBeDisabled()
    await expect(layoutButton(page, 'Column')).toBeDisabled()
    await expect(layoutButton(page, 'Masonry')).toBeDisabled()
    await expect(fewerColumnsBtn(page)).toBeDisabled()
    await expect(moreColumnsBtn(page)).toBeDisabled()
    expect((await probeState(page)).undoDepth).toBe(0)
  })

  test('Y19 guard: before load (stalled hydration) and on a read-only board layout cannot change and nothing is written', async ({ context, page }) => {
    // 1. Stalled hydration: read IndexedDB from a separate page that does not stall IDB.
    const f = frameRec('f1', 100, 80, 420, 360)
    const reader = await context.newPage()
    await openBlank(reader)
    await seedRaw(reader, 2, { version: 2, title: 'Stalled', frames: [f], objects: [imageRec('i1', 140, 120, { frameId: 'f1' })], viewport: UNIT }, DEFAULT_ASSETS)
    const before = await snapshotIdb(reader)

    await stallHydration(page)
    await page.goto('/')
    await expect(status(page)).toContainText('Loading')
    await expect(layoutGroup(page)).toHaveCount(0)
    await page.waitForTimeout(300)
    expect(await snapshotIdb(reader)).toEqual(before)

    await releaseHydration(page)
    await expect(page.locator('.toolbar')).toBeVisible()
    await row(page, 'f1').click()
    await expect(layoutGroup(page)).toBeVisible()
    await reader.close()

    // 2. Read-only board (corrupted asset), on a page without the stalled IndexedDB.
    const roPage = await context.newPage()
    await openBlank(roPage)
    await seedRaw(
      roPage,
      2,
      {
        version: 2,
        title: 'Corrupt',
        frames: [frameRec('f1', 100, 80, 420, 360, { layout: 'column' })],
        objects: [
          imageRec('i1', 140, 120, { frameId: 'f1', assetId: 'a-wide' }),
          imageRec('i2', 200, 140, { frameId: 'f1', assetId: 'a-tall' }),
        ],
        viewport: UNIT,
      },
      [PIC_WIDE, PIC_TALL],
    )
    await tamperIdb(roPage, 'corrupt-second-asset')
    const roBefore = await snapshotIdb(roPage)
    await roPage.goto('/')
    await expect(roPage.getByTestId('readonly-banner')).toBeVisible()
    await expect(layoutGroup(roPage)).toHaveCount(0)
    await roPage.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(await snapshotIdb(roPage)).toEqual(roBefore)
  })

  test('Y19 guard: text edit finishes first before layout change; crop mode hides frame controls; mid-gesture stays intact', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 360, 400)
    const t = textRec('t1', 130, 130, 'Initial', { frameId: 'f1' })
    const img = imageRec('i1', 260, 260, { frameId: 'f1', scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [f], [t, img])

    // 1. Edit text, then select frame and turn Column on: typed text is committed first, then arranged.
    await page.mouse.dblclick(o.at(160, 142).x, o.at(160, 142).y)
    await expect.poll(async () => (await probeState(page)).editing).toBe(true)
    await page.keyboard.type(' words')
    await row(page, 'f1').click()
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    await chooseLayout(page, 'Column')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('column')
    expect(objOf(await probeDoc(page), 't1').text).toContain('words')
    // Undo undoes layout while keeping the committed text edit!
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBeUndefined()
    expect(objOf(await probeDoc(page), 't1').text).toContain('words')

    // 2. Mid-crop: CropPanel replaces frame panel so layout control is absent.
    await row(page, 'i1').click()
    await page.getByRole('button', { name: 'Crop image', exact: true }).click()
    await expect.poll(async () => (await probeState(page)).cropping).toBe(true)
    await expect(layoutGroup(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).cropping).toBe(false)

    // 3. Mid-gesture: dragging the frame with mouse held keeps layout unchanged until released/cancelled.
    await row(page, 'f1').click()
    const lbl = labelOf(o, f)
    await drag(page, lbl, { x: lbl.x + 40, y: lbl.y + 20 }, { hold: true })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(frameOf(await probeDoc(page), 'f1').layout).toBeUndefined()
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// 3. Masonry remembered columns, changing count, narrow frames (M4, M5, M6)
// =================================================================================================

test.describe('M4–M6: masonry remembered columns, raising/lowering count, narrow frames', () => {
  test('M4: card stays in its remembered column across unrelated edits and a full reload', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 500, 420, { layout: 'masonry', columns: 3 })
    const a = imageRec('a', 116, 96, { frameId: 'f1', column: 2 })
    const b = imageRec('b', 116, 96, { frameId: 'f1', column: 0 })
    const loose = imageRec('loose', 660, 120, { scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [f], [a, b, loose])

    const colW = columnWidth(500, 3)
    const col2Left = f.left + LAYOUT_PAD + 2 * (colW + LAYOUT_GAP)
    expect(objOf(await probeDoc(page), 'a').left).toBeCloseTo(col2Left, 1)
    expect(objOf(await probeDoc(page), 'a').column).toBe(2)

    // Unrelated edit: move the loose image.
    await dragCard(page, o, 'loose', { x: 740, y: 200 })
    await waitSaved(page)
    expect(objOf(await probeDoc(page), 'a').column).toBe(2)
    expect(objOf(await probeDoc(page), 'a').left).toBeCloseTo(col2Left, 1)

    // Full reload: card 'a' is still in column 2!
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible()
    await expect.poll(async () => objOf(await probeDoc(page), 'a').column).toBe(2)
    expect(objOf(await probeDoc(page), 'a').left).toBeCloseTo(col2Left, 1)
    expect(o.errors).toEqual([])
  })

  test('M6: raising Columns adds an empty column and moves nothing; lowering deals again and forgets columns (one undo step each)', async ({ page }) => {
    // 640 wide fits 4 columns (4*120 + 3*12 + 32 = 548 <= 640).
    const f = frameRec('f1', 80, 80, 640, 420, { layout: 'masonry', columns: 3 })
    // Deliberately pin cards in non-dealt columns: [2, 0, 2].
    const c1 = imageRec('c1', 96, 96, { frameId: 'f1', column: 2 })
    const c2 = imageRec('c2', 96, 96, { frameId: 'f1', column: 0 })
    const c3 = imageRec('c3', 96, 96, { frameId: 'f1', column: 2 })
    const o = await openBoard(page, [f], [c1, c2, c3])

    await row(page, 'f1').click()

    // Raise 3 -> 4: every card keeps its exact column [2, 0, 2]; column 3 is empty; width narrows to 4-col width.
    await clickColumns(page, 'more')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').columns).toBe(4)
    const raised = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(membersOf(raised, 'f1').map((m) => m.column)).toEqual([2, 0, 2])
    expect(imageWidth(objOf(raised, 'c1'))).toBeCloseTo(columnWidth(640, 4), 1)

    // Undo raise: back to 3 columns in one step.
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').columns).toBe(3)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.column)).toEqual([2, 0, 2])

    // Lower 3 -> 2: old columns forgotten, dealt in order [c1 -> 0, c2 -> 1, c3 -> 0], one undo step.
    await clickColumns(page, 'fewer')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').columns).toBe(2)
    const lowered = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(membersOf(lowered, 'f1').map((m) => m.column)).toEqual([0, 1, 0])

    // Undo lower: restores 3 columns and original pinned columns [2, 0, 2]!
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').columns).toBe(3)
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.column)).toEqual([2, 0, 2])

    // M6 edge: lowering while frame is too narrow forgets (removes) stored columns too.
    // Width 300 fits 2 columns (284 <= 300), not 3 (416 > 300) and not 4 (548 > 300).
    await openBoard(
      page,
      [frameRec('fn', 80, 80, 300, 420, { layout: 'masonry', columns: 4 })],
      [
        imageRec('n1', 96, 96, { frameId: 'fn', column: 3 }),
        imageRec('n2', 96, 96, { frameId: 'fn', column: 1 }),
      ],
    )
    await row(page, 'fn').click()
    await clickColumns(page, 'fewer') // 4 -> 3 (still too narrow to show 3)
    await expect.poll(async () => frameOf(await probeDoc(page), 'fn').columns).toBe(3)
    const narrowLowered = await probeDoc(page)
    expect(objOf(narrowLowered, 'n1').column).toBeUndefined()
    expect(objOf(narrowLowered, 'n2').column).toBeUndefined()
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'fn').columns).toBe(4)
    expect(objOf(await probeDoc(page), 'n1').column).toBe(3)
    expect(objOf(await probeDoc(page), 'n2').column).toBe(1)
    expect(o.errors).toEqual([])
  })

  test('M5: narrowing a masonry frame deals temporarily without overwriting stored columns; widening puts each card back', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 500, 460, { layout: 'masonry', columns: 3 })
    const a = imageRec('a', 116, 96, { frameId: 'f1', column: 2 })
    const b = imageRec('b', 116, 96, { frameId: 'f1', column: 0 })
    const c = imageRec('c', 116, 96, { frameId: 'f1', column: 2 })
    const o = await openBoard(page, [f], [a, b, c])

    await row(page, 'f1').click()
    const colW3 = columnWidth(500, 3)
    const col2LeftBefore = f.left + LAYOUT_PAD + 2 * (colW3 + LAYOUT_GAP)
    expect(objOf(await probeDoc(page), 'a').left).toBeCloseTo(col2LeftBefore, 1)

    // Narrow frame from 500 to ~240 (fits 1 column: 2*120 + 12 + 32 = 284 > 240).
    const mr1 = (await probeControls(page))!.coords.mr!
    await drag(page, mr1, { x: mr1.x - 260, y: mr1.y })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').width).toBeLessThan(270)

    const narrowDoc = await probeDoc(page)
    // Visually dealt into 1 column (all at left = frame.left + 16), in order [a, b, c].
    expect(objOf(narrowDoc, 'a').left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(objOf(narrowDoc, 'b').left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(objOf(narrowDoc, 'c').left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(objOf(narrowDoc, 'a').top).toBeLessThan(objOf(narrowDoc, 'b').top)
    expect(objOf(narrowDoc, 'b').top).toBeLessThan(objOf(narrowDoc, 'c').top)

    // Stored remembered columns untouched (M5)!
    expect(membersOf(narrowDoc, 'f1').map((m) => m.column)).toEqual([2, 0, 2])
    // L3: + is disabled while narrow.
    await expect(moreColumnsBtn(page)).toBeDisabled()

    // Widen frame back past 420 -> all 3 columns show again and every card returns to its remembered column.
    const mr2 = (await probeControls(page))!.coords.mr!
    await drag(page, mr2, { x: mr2.x + 260, y: mr2.y })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').width).toBeGreaterThan(460)

    const wideDoc = await probeDoc(page)
    const wf = frameOf(wideDoc, 'f1')
    const colW = columnWidth(wf.width, 3)
    const col0X = wf.left + LAYOUT_PAD
    const col2X = wf.left + LAYOUT_PAD + 2 * (colW + LAYOUT_GAP)
    expect(objOf(wideDoc, 'a').left).toBeCloseTo(col2X, 1)
    expect(objOf(wideDoc, 'b').left).toBeCloseTo(col0X, 1)
    expect(objOf(wideDoc, 'c').left).toBeCloseTo(col2X, 1)
    expect(objOf(wideDoc, 'c').top).toBeGreaterThan(objOf(wideDoc, 'a').top)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// 4. Staying arranged, typing, resize, height overflow, delete, load, undo/redo (Y20–Y22, Y27, Y28, Y31)
// =================================================================================================

test.describe('Y20–Y22, Y27, Y28, Y31: staying arranged across edits, resize, delete and reload', () => {
  test('Y22: typing in a card that grows moves cards after it live and ends as one undo step', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 320, 480, { layout: 'column' })
    const t1 = textRec('t1', 116, 96, 'One line', { frameId: 'f1' })
    const t2 = textRec('t2', 116, 160, 'After', { frameId: 'f1' })
    const o = await openBoard(page, [f], [t1, t2])

    const initialDoc = await probeDoc(page)
    const initialT2Top = objOf(initialDoc, 't2').top
    const initialT2ScreenTop = (await probeCardRect(page, 't2'))!.top

    // Double-click t1 to enter text editing.
    const t1Rect = (await probeCardRect(page, 't1'))!
    await page.mouse.dblclick(t1Rect.left + 20, t1Rect.top + 12)
    await expect.poll(async () => (await probeState(page)).editing).toBe(true)

    // Add 4 lines so t1 grows substantially taller.
    await page.keyboard.press('End')
    await page.keyboard.type('\nLine two\nLine three\nLine four\nLine five')

    // While STILL editing: t2 on screen has already shifted down, and no board undo step yet!
    await expect.poll(async () => (await probeCardRect(page, 't2'))!.top).toBeGreaterThan(initialT2ScreenTop + 60)
    expect((await probeState(page)).editing).toBe(true)
    expect((await probeState(page)).undoDepth).toBe(0)

    // Finish edit: one board undo step holding both t1's new text and t2's shifted position.
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    expect((await probeState(page)).undoDepth).toBe(1)
    const afterDoc = await probeDoc(page)
    expect(objOf(afterDoc, 't1').text).toContain('Line five')
    expect(objOf(afterDoc, 't2').top).toBeGreaterThan(initialT2Top + 60)

    // Undo once restores both t1's text and t2's original top!
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 't1').text).toBe('One line')
    expect(objOf(await probeDoc(page), 't2').top).toBeCloseTo(initialT2Top, 1)
    expect(o.errors).toEqual([])
  })

  test('Y21: fixed-height text keeps its height; image with caption takes one place at column width', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 320, 560, { layout: 'column' })
    const fixedText = textRec('t-fix', 116, 96, 'Fixed line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7', {
      frameId: 'f1',
      height: 80,
    })
    const img = imageRec('i1', 116, 200, { frameId: 'f1', assetId: 'a-wide' })
    const cap = textRec('cap1', 116, 320, 'Cover caption', { frameId: 'f1', captionOf: 'i1' })
    const tail = imageRec('tail', 116, 400, { frameId: 'f1', assetId: 'a-short' })
    const o = await openBoard(page, [f], [fixedText, img, cap, tail], { version: 3 })

    const doc = await probeDoc(page)
    const colW = f.width - 2 * LAYOUT_PAD // 288
    const outFix = objOf(doc, 't-fix')
    const outImg = objOf(doc, 'i1')
    const outCap = objOf(doc, 'cap1')
    const outTail = objOf(doc, 'tail')

    // Fixed-height text wrapped to column width, keeps height: 80; next item sits at top + 80 + LAYOUT_GAP.
    expect(outFix.width).toBeCloseTo(colW, 1)
    expect(outFix.height).toBeCloseTo(80, 1)
    expect(outImg.top).toBeCloseTo(f.top + LAYOUT_PAD + 80 + LAYOUT_GAP, 1)

    // Image + caption together scaled to column width, and tail sits below the caption.
    expect(imageWidth(outImg)).toBeCloseTo(colW, 1)
    expect(outCap.top).toBeGreaterThanOrEqual(outImg.top + imageHeight(outImg) - 1)
    expect(outTail.top).toBeGreaterThan(outCap.top + 10)
    expect(o.errors).toEqual([])
  })

  test('Y27, decision 2: resizing frame width arranges in same step; shortening height lets contents overflow without releasing members', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 300, 420, { layout: 'column' })
    const a = imageRec('a', 116, 96, { frameId: 'f1' })
    const b = imageRec('b', 116, 250, { frameId: 'f1' })
    const o = await openBoard(page, [f], [a, b])

    await row(page, 'f1').click()
    const before = await probeDoc(page)
    const beforeW = imageWidth(objOf(before, 'a'))
    expect(beforeW).toBeCloseTo(300 - 2 * LAYOUT_PAD, 1)

    // Widen frame by +120 px via mr handle: contents widen and restack in the SAME undo step.
    const mr = (await probeControls(page))!.coords.mr!
    await drag(page, mr, { x: mr.x + 120, y: mr.y })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').width).toBeGreaterThan(400)

    const widened = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    const wf = frameOf(widened, 'f1')
    expect(imageWidth(objOf(widened, 'a'))).toBeCloseTo(wf.width - 2 * LAYOUT_PAD, 1)
    expect(objOf(widened, 'b').top).toBeCloseTo(wf.top + LAYOUT_PAD + imageHeight(objOf(widened, 'a')) + LAYOUT_GAP, 1)
    expect(objOf(widened, 'a').frameId).toBe('f1')
    expect(objOf(widened, 'b').frameId).toBe('f1')

    // Shorten frame height via mb handle to ~120 (well above b's centre): frame keeps short height, b still belongs!
    const mb = (await probeControls(page))!.coords.mb!
    await drag(page, mb, { x: mb.x, y: mb.y - 300 })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').height).toBeLessThan(180)

    const shortened = await probeDoc(page)
    const sf = frameOf(shortened, 'f1')
    expect(sf.height).toBeLessThan(180)
    expect(objOf(shortened, 'b').top).toBeGreaterThan(sf.top + sf.height) // runs past bottom edge
    expect(objOf(shortened, 'b').frameId).toBe('f1') // still belongs!
    expect(objOf(shortened, 'a').frameId).toBe('f1')
    expect(o.errors).toEqual([])
  })

  test('Y28, M10: deleting a member closes up its column; deleting the frame leaves contents loose where they are', async ({ page }) => {
    const f = frameRec('f1', 80, 80, 480, 440, { layout: 'masonry', columns: 3 })
    const a0 = imageRec('a0', 96, 96, { frameId: 'f1', column: 0 })
    const b0 = imageRec('b0', 96, 200, { frameId: 'f1', column: 0 })
    const a1 = imageRec('a1', 250, 96, { frameId: 'f1', column: 1 })
    const o = await openBoard(page, [f], [a0, b0, a1])

    const before = await probeDoc(page)
    const a1Before = objOf(before, 'a1')
    const a0Top = objOf(before, 'a0').top
    expect(objOf(before, 'b0').top).toBeGreaterThan(a0Top + 40)

    // Delete a0: b0 closes up to top of column 0; a1 in column 1 does not move.
    await row(page, 'a0').click()
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await probeDoc(page)).objects.some((x) => x.id === 'a0')).toBe(false)

    const afterDelMember = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(objOf(afterDelMember, 'b0').top).toBeCloseTo(a0Top, 1)
    expect(objOf(afterDelMember, 'b0').column).toBe(0)
    expect(objOf(afterDelMember, 'a1').left).toBeCloseTo(a1Before.left, 1)
    expect(objOf(afterDelMember, 'a1').top).toBeCloseTo(a1Before.top, 1)

    // Delete the frame itself: b0 and a1 stay right where they are, loose.
    const b0BeforeFrameDel = objOf(afterDelMember, 'b0')
    const a1BeforeFrameDel = objOf(afterDelMember, 'a1')
    await row(page, 'f1').click()
    await page.keyboard.press('Delete')
    await expect.poll(async () => ((await probeDoc(page)).frames ?? []).length).toBe(0)

    const afterDelFrame = await probeDoc(page)
    expect(objOf(afterDelFrame, 'b0').frameId).toBeUndefined()
    expect(objOf(afterDelFrame, 'a1').frameId).toBeUndefined()
    expect(objOf(afterDelFrame, 'b0').left).toBeCloseTo(b0BeforeFrameDel.left, 1)
    expect(objOf(afterDelFrame, 'b0').top).toBeCloseTo(b0BeforeFrameDel.top, 1)
    expect(objOf(afterDelFrame, 'a1').left).toBeCloseTo(a1BeforeFrameDel.left, 1)
    expect(objOf(afterDelFrame, 'a1').top).toBeCloseTo(a1BeforeFrameDel.top, 1)
    expect(o.errors).toEqual([])
  })

  test('Y31, decision 3: opening a board arranges without history or dirty save; reload + undo/redo stay exact', async ({ page }) => {
    // Seed unarranged coordinates (like an agent-made board: both cards at (0, 0) at wrong scale).
    const f = frameRec('f1', 100, 80, 320, 440, { layout: 'column' })
    const a = imageRec('a', 0, 0, { frameId: 'f1', scaleX: 0.2, scaleY: 0.2 })
    const b = imageRec('b', 0, 0, { frameId: 'f1', scaleX: 0.2, scaleY: 0.2 })
    const loose = imageRec('loose', 540, 120, { scaleX: 0.5, scaleY: 0.5 })

    await openBlank(page)
    await seedRaw(page, 2, { version: 2, title: 'Agent board', frames: [f], objects: [a, b, loose], viewport: UNIT }, [PIC_WIDE])
    const idbBefore = await snapshotIdb(page)
    await installProbe(page)
    await openApp(page)
    const at = await sceneToPage(page, UNIT)

    // Immediately arranged on screen and in live doc, with NO history step and NO dirty save!
    const live = await probeDoc(page)
    const colW = f.width - 2 * LAYOUT_PAD // 288
    expect(objOf(live, 'a').left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(objOf(live, 'a').top).toBeCloseTo(f.top + LAYOUT_PAD, 1)
    expect(imageWidth(objOf(live, 'a'))).toBeCloseTo(colW, 1)
    expect(objOf(live, 'b').top).toBeCloseTo(f.top + LAYOUT_PAD + colW / 2 + LAYOUT_GAP, 1)

    const st = await probeState(page)
    expect(st.canUndo).toBe(false)
    expect(st.undoDepth).toBe(0)
    expect(st.dirty).toBe(false)
    await expect(undoButton(page)).toBeDisabled()

    // Wait past autosave debounce: IndexedDB was NOT rewritten!
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(await snapshotIdb(page)).toEqual(idbBefore)

    // Make a real edit (move loose card): arranged positions are saved alongside it.
    await drag(page, at(590, 145), at(640, 195))
    await waitSaved(page)
    const saved = (await storedDoc(page)) as LayoutStoredBoard
    expect(objOf(saved, 'a').left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(imageWidth(objOf(saved, 'a'))).toBeCloseTo(colW, 1)

    // Reload: arranged positions stay exact, no dirty write, and a new edit -> undo -> redo is exact.
    const idbSaved = await snapshotIdb(page)
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible()
    await expect(undoButton(page)).toBeDisabled()
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(await snapshotIdb(page)).toEqual(idbSaved)

    const beforeEdit = withoutSizes(await probeDoc(page))
    await row(page, 'a').click()
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await probeDoc(page)).objects.length).toBe(2)
    const afterEdit = withoutSizes(await probeDoc(page))
    await undoButton(page).click()
    await expect.poll(async () => withoutSizes(await probeDoc(page))).toEqual(beforeEdit)
    await redoButton(page).click()
    await expect.poll(async () => withoutSizes(await probeDoc(page))).toEqual(afterEdit)
  })
})

// =================================================================================================
// 5. Joining, new items, paste, dropped image, duplicate (Y23, Y24, M8, M9)
// =================================================================================================

test.describe('Y23, Y24, M8, M9: joining, creating, pasting, dropping and duplicating', () => {
  test('Y23: dragging a loose card into a Column frame lands by halves at column width; several keep order; moving frame adopts nothing', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 300, 440, { layout: 'column' })
    const a = imageRec('a', 116, 96, { frameId: 'f1' })
    const b = imageRec('b', 116, 250, { frameId: 'f1' })
    const l1 = imageRec('l1', 500, 100, { scaleX: 0.5, scaleY: 0.5 })
    const l2 = imageRec('l2', 500, 180, { scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [f], [a, b, l1, l2])

    const colW = f.width - 2 * LAYOUT_PAD // 268
    const aDoc = objOf(await probeDoc(page), 'a')
    const aH = imageHeight(aDoc) // 134

    // Drag l1 into UPPER half of a -> index 0 ([l1, a, b]).
    await dragCard(page, o, 'l1', { x: f.left + f.width / 2, y: aDoc.top + aH * 0.25 })
    await expect.poll(async () => objOf(await probeDoc(page), 'l1').frameId).toBe('f1')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['l1', 'a', 'b'])
    expect(imageWidth(objOf(await probeDoc(page), 'l1'))).toBeCloseTo(colW, 1)

    // Undo, then drag l1 into LOWER half of a -> index 1 ([a, l1, b]).
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'l1').frameId).toBeUndefined()
    await dragCard(page, o, 'l1', { x: f.left + f.width / 2, y: aDoc.top + aH * 0.75 })
    await expect.poll(async () => objOf(await probeDoc(page), 'l1').frameId).toBe('f1')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['a', 'l1', 'b'])

    // Undo, then drag BOTH l1 and l2 together into lower half of a -> keep their order [a, l1, l2, b]!
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'l1').frameId).toBeUndefined()
    await row(page, 'l1').click()
    await row(page, 'l2').click({ modifiers: ['Shift'] })
    // Grab multi-selection around its centre (x=550, y=165) and drag to lower half of a.
    await dragScene(page, o, { x: 550, y: 165 }, { x: f.left + f.width / 2, y: aDoc.top + aH * 0.75 })
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').length).toBe(4)
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['a', 'l1', 'l2', 'b'])
    expect(imageWidth(objOf(await probeDoc(page), 'l1'))).toBeCloseTo(colW, 1)
    expect(imageWidth(objOf(await probeDoc(page), 'l2'))).toBeCloseTo(colW, 1)

    // Undo, then move the Column frame over loose card l1 -> l1 stays loose!
    await undoButton(page).click()
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').length).toBe(2)
    await drag(page, labelOf(o, f), o.at(f.left + 320, f.top - 14))
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').left).toBeGreaterThan(350)
    const afterMove = await probeDoc(page)
    expect(objOf(afterMove, 'l1').frameId).toBeUndefined()
    expect(objOf(afterMove, 'l2').frameId).toBeUndefined()
    expect(membersOf(afterMove, 'f1').map((m) => m.id)).toEqual(['a', 'b'])
    expect(o.errors).toEqual([])
  })

  test('Y23, M8: dragging a loose card into a Masonry frame lands in the pointed column at the pointed height', async ({ page }) => {
    // 452 wide: inside 420, 3 cols of 132 with 12 gap.
    // Col 0: 76..208 (mid 142), Col 1: 220..352 (mid 286), Col 2: 364..496 (mid 430).
    const f = frameRec('f1', 60, 60, 452, 420, { layout: 'masonry', columns: 3 })
    const a0 = imageRec('a0', 76, 76, { frameId: 'f1', column: 0 })
    const a1 = imageRec('a1', 220, 76, { frameId: 'f1', column: 1 })
    const b1 = imageRec('b1', 220, 180, { frameId: 'f1', column: 1 })
    const a2 = imageRec('a2', 364, 76, { frameId: 'f1', column: 2 })
    const loose = imageRec('loose', 560, 120, { scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [f], [a0, a1, b1, a2, loose])

    const before = await probeDoc(page)
    const a1Doc = objOf(before, 'a1')
    const b1Doc = objOf(before, 'b1')
    const a0Before = objOf(before, 'a0')
    const a2Before = objOf(before, 'a2')

    // Drop loose into column 1, between a1's middle and b1's middle.
    const a1Mid = a1Doc.top + imageHeight(a1Doc) / 2
    const b1Mid = b1Doc.top + imageHeight(b1Doc) / 2
    const dropY = (a1Mid + b1Mid) / 2
    await dragCard(page, o, 'loose', { x: 286, y: dropY })

    await expect.poll(async () => objOf(await probeDoc(page), 'loose').frameId).toBe('f1')
    const after = await probeDoc(page)
    const outLoose = objOf(after, 'loose')
    expect(outLoose.column).toBe(1)
    expect(imageWidth(outLoose)).toBeCloseTo(columnWidth(452, 3), 1)
    expect(outLoose.top).toBeGreaterThan(objOf(after, 'a1').top)
    expect(outLoose.top).toBeLessThan(objOf(after, 'b1').top)
    // Columns 0 and 2 did not move.
    expect(objOf(after, 'a0').top).toBeCloseTo(a0Before.top, 1)
    expect(objOf(after, 'a2').top).toBeCloseTo(a2Before.top, 1)
    expect(o.errors).toEqual([])
  })

  test('Y24, M9: new text by click, dropped image and duplicate join in place (duplicate straight after source, same column)', async ({ page }) => {
    // 660 wide (left 60..720): inside 628, 3 cols of 201.33 with 12 gap.
    // Col 0: 76..277.33, Col 1: 289.33..490.67 (mid 390), Col 2: 502.67..704 (click at x=515 keeps default 240-wide text centre 635 inside frame).
    const f = frameRec('f1', 60, 60, 660, 460, { layout: 'masonry', columns: 3 })
    const a0 = imageRec('a0', 76, 76, { frameId: 'f1', column: 0 })
    const b0 = imageRec('b0', 76, 200, { frameId: 'f1', column: 0 })
    const a1 = imageRec('a1', 290, 76, { frameId: 'f1', column: 1 })
    const o = await openBoard(page, [f], [a0, b0, a1])
    const colW = columnWidth(660, 3)

    // 1. Click with Text tool in column 2 (x = 515, y = 120) -> joins col 2 wrapped to colW!
    await page.keyboard.press('t')
    const pClick = o.at(515, 120)
    await page.mouse.click(pClick.x, pClick.y)
    await page.keyboard.type('Column two note')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeDoc(page)).objects.length).toBe(4)
    const afterText = await probeDoc(page)
    const newTxt = afterText.objects.find((x) => x.type === 'text')!
    expect(newTxt.frameId).toBe('f1')
    expect(newTxt.column).toBe(2)
    expect(newTxt.width).toBeCloseTo(colW, 1)

    // 2. Duplicate a0 (in col 0, above b0): copy goes straight after a0 and keeps column: 0 (above b0)!
    await row(page, 'a0').click()
    await page.keyboard.press('Control+d')
    await expect.poll(async () => (await probeDoc(page)).objects.length).toBe(5)
    const afterDup = await probeDoc(page)
    const ids = membersOf(afterDup, 'f1').map((m) => m.id)
    const a0Idx = ids.indexOf('a0')
    const copyId = ids[a0Idx + 1]!
    expect(copyId).not.toBe('b0')
    expect(objOf(afterDup, copyId).column).toBe(0)
    expect(objOf(afterDup, copyId).top).toBeGreaterThan(objOf(afterDup, 'a0').top)
    expect(objOf(afterDup, copyId).top).toBeLessThan(objOf(afterDup, 'b0').top)

    // 3. Drop an image file onto column 1 of the frame -> joins the frame at colW!
    const dropPt = o.at(390, 260)
    await dropImage(page, 'dropped.png', pngBuffer(160, 120, 7).toString('base64'), dropPt)
    await expect.poll(async () => (await probeDoc(page)).objects.length).toBe(6)
    const afterDrop = await probeDoc(page)
    // M8: it goes in after a1 in the stored order, so it is not the last object: find it as the new one.
    const dropped = afterDrop.objects.find((x) => !afterDup.objects.some((y) => y.id === x.id))!
    expect(dropped.frameId).toBe('f1')
    expect(dropped.column).toBe(1)
    expect(o.errors).toEqual([])
  })

  test.describe('Y24: paste into layout frame (serial for clipboard)', () => {
    test.describe.configure({ mode: 'serial' })

    test('Y24: pasting a copied card over a layout frame joins it at the pointer place and column width', async ({ page }) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      const f = frameRec('f1', 100, 80, 300, 420, { layout: 'column' })
      const a = imageRec('a', 116, 96, { frameId: 'f1' })
      const b = imageRec('b', 116, 260, { frameId: 'f1' })
      const loose = imageRec('loose', 520, 140, { scaleX: 0.5, scaleY: 0.5 })
      const o = await openBoard(page, [f], [a, b, loose])

      const aDoc = objOf(await probeDoc(page), 'a')
      const aH = imageHeight(aDoc)

      await row(page, 'loose').click()
      await page.keyboard.press('Control+c')
      const target = o.at(f.left + f.width / 2, aDoc.top + aH * 0.75)
      await page.mouse.move(target.x, target.y)
      await page.keyboard.press('Control+v')

      await expect.poll(async () => (await probeDoc(page)).objects.length).toBe(4)
      const after = await probeDoc(page)
      const pasted = after.objects.find((x) => !['a', 'b', 'loose'].includes(x.id))!
      expect(pasted.frameId).toBe('f1')
      expect(imageWidth(pasted)).toBeCloseTo(f.width - 2 * LAYOUT_PAD, 1)
      expect(membersOf(after, 'f1').map((m) => m.id)).toEqual(['a', pasted.id, 'b'])
      expect(o.errors).toEqual([])
    })
  })
})

// =================================================================================================
// 6. Leaving a layout frame & reach (Y25, M10, Y13, decision 2)
// =================================================================================================

test.describe('Y25, M10, Y13: leaving a layout frame and the reach', () => {
  test('Y25, M10: dragging a card out releases it at its frame-given size, strips span and column, and closes up its column', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 452, 420, { layout: 'masonry', columns: 3 })
    const wide = imageRec('wide', 76, 76, { frameId: 'f1', span: 2, column: 0 })
    const under0 = imageRec('under0', 76, 240, { frameId: 'f1', column: 0 })
    const col2 = imageRec('col2', 364, 76, { frameId: 'f1', column: 2 })
    const o = await openBoard(page, [f], [wide, under0, col2])

    const before = await probeDoc(page)
    const wideBeforeW = imageWidth(objOf(before, 'wide'))
    const col2BeforeTop = objOf(before, 'col2').top

    // Drag 'wide' far to the right, well outside the frame's reach.
    await dragCard(page, o, 'wide', { x: 680, y: 200 })
    await expect.poll(async () => objOf(await probeDoc(page), 'wide').frameId).toBeUndefined()

    const after = await probeDoc(page)
    const outWide = objOf(after, 'wide')
    expect(outWide.frameId).toBeUndefined()
    expect(outWide.span).toBeUndefined()
    expect(outWide.column).toBeUndefined()
    expect(imageWidth(outWide)).toBeCloseTo(wideBeforeW, 1) // keeps the size the frame gave it (F2)

    // Column 0 closes up; column 2 stays put.
    expect(objOf(after, 'under0').top).toBeCloseTo(f.top + LAYOUT_PAD, 1)
    expect(objOf(after, 'col2').top).toBeCloseTo(col2BeforeTop, 1)

    // Undo puts wide back with its span and column.
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 'wide').frameId).toBe('f1')
    expect(objOf(await probeDoc(page), 'wide').span).toBe(2)
    expect(objOf(await probeDoc(page), 'wide').column).toBe(0)
    expect(o.errors).toEqual([])
  })

  test('Y25, Y13, decision 2: a card overflowing past the frame bottom stays owned inside reach and leaves outside reach', async ({ page }) => {
    // Short frame height 140; two 268x134 images overflow down to y = 80 + 16 + 134 + 12 + 134 = 376.
    const f = frameRec('f1', 100, 80, 300, 140, { layout: 'column' })
    const a = imageRec('a', 116, 96, { frameId: 'f1' })
    const b = imageRec('b', 116, 250, { frameId: 'f1' })
    const o = await openBoard(page, [f], [a, b])

    const bBefore = objOf(await probeDoc(page), 'b')
    expect(bBefore.top).toBeGreaterThan(f.top + f.height) // genuinely below stored bottom

    // Small sideways drag while still inside the reach -> stays in frame!
    await dragCard(page, o, 'b', { x: f.left + f.width / 2 + 10, y: bBefore.top + imageHeight(bBefore) / 2 })
    await page.waitForTimeout(150)
    expect(objOf(await probeDoc(page), 'b').frameId).toBe('f1')

    // Drag far right outside the reach -> leaves frame!
    await dragCard(page, o, 'b', { x: 640, y: 300 })
    await expect.poll(async () => objOf(await probeDoc(page), 'b').frameId).toBeUndefined()
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// 7. Reordering within a frame & L1 (Y26, L1)
// =================================================================================================

test.describe('Y26, L1: nudges make no undo step; reordering judged against pre-drag middles', () => {
  test('Y26, L1: tall card over short card — nudge makes no undo step; moves only past neighbour pre-drag middle (down and up)', async ({ page }) => {
    // Frame inside width = 268.
    // Tall (200x300) at width 268 -> height 402 (top 76..478, mid 277).
    // Short (200x60) at width 268 -> height 80.4 (top 490..570.4, mid 530.2).
    const f = frameRec('f1', 100, 60, 300, 600, { layout: 'column' })
    const tall = imageRec('tall', 116, 76, { frameId: 'f1', assetId: 'a-tall' })
    const short = imageRec('short', 116, 490, { frameId: 'f1', assetId: 'a-short' })
    const o = await openBoard(page, [f], [tall, short])

    const init = await probeDoc(page)
    const tDoc = objOf(init, 'tall')
    const sDoc = objOf(init, 'short')
    const sMid = sDoc.top + imageHeight(sDoc) / 2

    // 1. Nudge 'tall' 6 px down inside its own place -> stays, NO undo step!
    await dragCard(page, o, 'tall', { x: f.left + f.width / 2, y: tDoc.top + imageHeight(tDoc) / 2 + 6 })
    await page.waitForTimeout(150)
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['tall', 'short'])
    expect((await probeState(page)).undoDepth).toBe(0)

    // 2. Drag 'tall' so pointer lands in the UPPER half of 'short' (above sMid, even though well past where 'short' would jump without 'tall'):
    //    under L1 it MUST stay [tall, short] with NO undo step!
    await dragCard(page, o, 'tall', { x: f.left + f.width / 2, y: sDoc.top + imageHeight(sDoc) * 0.25 })
    await page.waitForTimeout(150)
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['tall', 'short'])
    expect((await probeState(page)).undoDepth).toBe(0)

    // 3. Drag 'tall' so pointer crosses PAST sMid (lower half of 'short'): swaps to [short, tall], 1 undo step!
    await dragCard(page, o, 'tall', { x: f.left + f.width / 2, y: sMid + 20 })
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['short', 'tall'])
    expect((await probeState(page)).undoDepth).toBe(1)

    // 4. Upward case: now short is at top (76..156.4, mid 116.2), tall is below (168.4..570.4).
    const afterDown = await probeDoc(page)
    const sTop = objOf(afterDown, 'short')
    const sTopMid = sTop.top + imageHeight(sTop) / 2

    // Drag 'tall' pointer into LOWER half of 'short' (below sTopMid): stays [short, tall], still undoDepth 1.
    await dragCard(page, o, 'tall', { x: f.left + f.width / 2, y: sTopMid + 18 })
    await page.waitForTimeout(150)
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['short', 'tall'])
    expect((await probeState(page)).undoDepth).toBe(1)

    // Drag 'tall' pointer PAST sTopMid into UPPER half of 'short': swaps back to [tall, short], undoDepth 2!
    await dragCard(page, o, 'tall', { x: f.left + f.width / 2, y: sTop.top + 12 })
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['tall', 'short'])
    expect((await probeState(page)).undoDepth).toBe(2)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// 8. Wide (span: 2) card in Masonry (L2, L4, Y26)
// =================================================================================================

test.describe('L2, L4, Y26: wide (span: 2) card in Masonry', () => {
  test('L4, Y26: nudged wide card stays whether held by left half or right half (no undo); dragged one column over by left half moves to next pair', async ({ page }) => {
    // 452 wide -> 3 cols of 132, gap 12. Step = 144.
    // Pair (0, 1): x = 76..352 (mid 214). Pair (1, 2): x = 220..496 (mid 358).
    const f = frameRec('f1', 60, 60, 452, 460, { layout: 'masonry', columns: 3 })
    const wide = imageRec('wide', 76, 76, { frameId: 'f1', span: 2, column: 0 })
    const c2 = imageRec('c2', 364, 76, { frameId: 'f1', column: 2 })
    const o = await openBoard(page, [f], [wide, c2])

    const w0 = objOf(await probeDoc(page), 'wide')
    const wMidY = w0.top + imageHeight(w0) / 2

    // 1. Hold right half (x = 300, over col 1), nudge 6 px right -> stays in col 0, NO undo step!
    await dragScene(page, o, { x: 300, y: wMidY }, { x: 306, y: wMidY })
    await page.waitForTimeout(150)
    expect(objOf(await probeDoc(page), 'wide').column).toBe(0)
    expect((await probeState(page)).undoDepth).toBe(0)

    // 2. Hold left half (x = 120, over col 0), nudge 6 px left -> stays in col 0, NO undo step!
    await dragScene(page, o, { x: 120, y: wMidY }, { x: 114, y: wMidY })
    await page.waitForTimeout(150)
    expect(objOf(await probeDoc(page), 'wide').column).toBe(0)
    expect((await probeState(page)).undoDepth).toBe(0)

    // 3. L4 critical case: hold by LEFT half (x = 120) and drag right by one column step (+144 -> pointer at x = 264,
    //    STILL inside wide's old place 76..352, while wide's middle moves from 214 to 358, pair (1, 2)!).
    await dragScene(page, o, { x: 120, y: wMidY }, { x: 264, y: wMidY })
    await expect.poll(async () => objOf(await probeDoc(page), 'wide').column).toBe(1)
    expect(objOf(await probeDoc(page), 'wide').left).toBeCloseTo(220, 1)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(o.errors).toEqual([])
  })

  test('L2: wide card dropped beside a taller stack lands under cards above pointer and over cards below pointer in both columns', async ({ page }) => {
    // 452 wide -> 3 cols of 132.
    // Col 0: a0 (a-short: 132x39.6, top 76..115.6, mid 95.8), b0 (a-short: top 127.6..167.2, mid 147.4).
    // Col 1: a1 (a-sq: 132x132, top 76..208, mid 142? Let's make a1 clearly above pointer and b0 clearly below!).
    // With a0 = a-short (height 39.6 -> 76..115.6, mid 95.8), b0 = a-sq (height 132 -> 127.6..259.6, mid 193.6),
    // and a1 = a-sq (height 132 -> 76..208, mid 142), b1 = a-short (height 39.6 -> 220..259.6, mid 239.8):
    // Pointer at y = 165:
    //   Above (mid <= 165): a0 (95.8), a1 (142).
    //   Below (mid > 165):  b0 (193.6), b1 (239.8).
    // Notice b0 (below!) is stored BEFORE a1 (above!), requiring L2's order rewrite!
    const f = frameRec('f1', 60, 60, 452, 520, { layout: 'masonry', columns: 3 })
    const a0 = imageRec('a0', 76, 76, { frameId: 'f1', assetId: 'a-short', column: 0 })
    const b0 = imageRec('b0', 76, 130, { frameId: 'f1', assetId: 'a-sq', column: 0 })
    const a1 = imageRec('a1', 220, 76, { frameId: 'f1', assetId: 'a-sq', column: 1 })
    const b1 = imageRec('b1', 220, 220, { frameId: 'f1', assetId: 'a-short', column: 1 })
    const wide = imageRec('wide', 76, 320, { frameId: 'f1', assetId: 'a-short', span: 2, column: 0 })
    const o = await openBoard(page, [f], [a0, b0, a1, b1, wide])

    // Drag wide upward to y = 165 over pair (0, 1) (x = 214).
    await dragCard(page, o, 'wide', { x: 214, y: 165 })

    await expect.poll(async () => {
      const d = await probeDoc(page)
      return objOf(d, 'wide').top < objOf(d, 'b0').top
    }).toBe(true)

    const after = await probeDoc(page)
    const outA0 = objOf(after, 'a0')
    const outA1 = objOf(after, 'a1')
    const outW = objOf(after, 'wide')
    const outB0 = objOf(after, 'b0')
    const outB1 = objOf(after, 'b1')

    expect(outW.column).toBe(0)
    // Under both above cards (a0 and a1):
    expect(outW.top).toBeGreaterThanOrEqual(outA0.top + imageHeight(outA0) + LAYOUT_GAP - 1)
    expect(outW.top).toBeGreaterThanOrEqual(outA1.top + imageHeight(outA1) + LAYOUT_GAP - 1)
    // Over both below cards (b0 and b1):
    expect(outB0.top).toBeGreaterThanOrEqual(outW.top + imageHeight(outW) + LAYOUT_GAP - 1)
    expect(outB1.top).toBeGreaterThanOrEqual(outW.top + imageHeight(outW) + LAYOUT_GAP - 1)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// 9. Handles, rotation, multi-selection, locked member, align/distribute (Y29, Y30, F1, D4, D5)
// =================================================================================================

test.describe('Y29, Y30, F1, decisions 4 & 5: handles, rotation, multi-selection, locked member, align/distribute', () => {
  const SIZE_HANDLES = ['tl', 'tr', 'bl', 'br', 'ml', 'mr', 'mt', 'mb'] as const

  test('Y29, F1: Column and Masonry members hide all size handles in Step 8b, keep turn handle, and turning arranges again', async ({ page }) => {
    const fCol = frameRec('f-col', 80, 80, 300, 420, { layout: 'column' })
    const fMas = frameRec('f-mas', 420, 80, 440, 360, { layout: 'masonry', columns: 3 })
    const imgCol = imageRec('img-col', 96, 96, { frameId: 'f-col' })
    const txtCol = textRec('txt-col', 96, 260, 'Note in col', { frameId: 'f-col' })
    const imgMas = imageRec('img-mas', 436, 96, { frameId: 'f-mas', column: 0 })
    const txtMas = textRec('txt-mas', 580, 96, 'Note in mas', { frameId: 'f-mas', column: 1 })
    const loose = imageRec('loose', 420, 480, { scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [fCol, fMas], [imgCol, txtCol, imgMas, txtMas, loose])

    // Every member of Column and Masonry hides all size handles and keeps mtr; since Step 8c-3 (rule H1) a
    // member of a Masonry frame showing two columns or more shows its left and right side handles.
    for (const id of ['img-col', 'txt-col', 'img-mas', 'txt-mas']) {
      await row(page, id).click()
      const c = (await probeControls(page))!
      expect(c.hasControls, id).toBe(true)
      expect(c.visible.mtr, `${id} mtr`).toBe(true)
      const sides = id.endsWith('-mas')
      for (const h of SIZE_HANDLES) {
        if (h in c.visible) expect(c.visible[h], `${id} handle ${h}`).toBe(sides && (h === 'ml' || h === 'mr'))
      }
    }

    // Contrast: loose image still shows its corner size handles.
    await row(page, 'loose').click()
    const looseCtrl = (await probeControls(page))!
    expect(looseCtrl.visible.br).toBe(true)

    // Turn img-col using its mtr handle: keeps tilt, shrinks to fit column width by fitTilted, txt-col shifts down!
    await row(page, 'img-col').click()
    const before = await probeDoc(page)
    const txtBeforeTop = objOf(before, 'txt-col').top
    const mtr = (await probeControls(page))!.coords.mtr!
    await drag(page, mtr, { x: mtr.x + 80, y: mtr.y + 50 })

    await expect.poll(async () => Math.abs(objOf(await probeDoc(page), 'img-col').angle)).toBeGreaterThan(5)
    const after = await probeDoc(page)
    const turned = objOf(after, 'img-col')
    const slotW = fCol.width - 2 * LAYOUT_PAD // 268
    const expected = fitTilted({ width: PIC_WIDE.width, height: PIC_WIDE.height }, turned.angle, slotW)

    expect(turned.scaleX).toBeCloseTo(expected.scale, 2)
    expect(turned.scaleY).toBeCloseTo(expected.scale, 2)
    expect(objOf(after, 'txt-col').top).toBeCloseTo(fCol.top + LAYOUT_PAD + expected.box.height + LAYOUT_GAP, 1)
    expect(objOf(after, 'txt-col').top).toBeGreaterThan(txtBeforeTop + 10)
    expect(o.errors).toEqual([])
  })

  test('Y30: multi-selection holding a layout member can be moved; scaling leaves the layout member at the frame size', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 300, 400, { layout: 'column' })
    const member = imageRec('member', 116, 96, { frameId: 'f1' })
    const loose = imageRec('loose', 460, 140, { scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [f], [member, loose])

    const colW = f.width - 2 * LAYOUT_PAD // 268
    const looseBeforeW = imageWidth(objOf(await probeDoc(page), 'loose'))

    // Select member + loose together and scale up from br handle.
    await row(page, 'member').click()
    await row(page, 'loose').click({ modifiers: ['Shift'] })
    const br = (await probeControls(page))!.coords.br!
    await drag(page, br, { x: br.x + 80, y: br.y + 50 })

    await expect.poll(async () => imageWidth(objOf(await probeDoc(page), 'loose'))).toBeGreaterThan(looseBeforeW + 15)
    const afterScale = await probeDoc(page)
    // Layout member stays at the frame's column width!
    expect(objOf(afterScale, 'member').frameId).toBe('f1')
    expect(imageWidth(objOf(afterScale, 'member'))).toBeCloseTo(colW, 1)

    // Move [f1, member, loose] together: loose moves cleanly by drag delta.
    await row(page, 'f1').click()
    await row(page, 'member').click({ modifiers: ['Shift'] })
    await row(page, 'loose').click({ modifiers: ['Shift'] })
    const looseBeforeMove = objOf(await probeDoc(page), 'loose')
    await dragScene(page, o, { x: looseBeforeMove.left + 20, y: looseBeforeMove.top + 20 }, { x: looseBeforeMove.left + 60, y: looseBeforeMove.top + 50 })
    await expect.poll(async () => objOf(await probeDoc(page), 'loose').left).toBeGreaterThan(looseBeforeMove.left + 25)
    expect(o.errors).toEqual([])
  })

  test('decision 4 & decision 5: locked member is arranged and cannot be dragged; align and distribute are off when selection holds a layout member', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 300, 440, { layout: 'column' })
    const a = imageRec('a', 116, 96, { frameId: 'f1' })
    const locked = imageRec('locked', 200, 300, { frameId: 'f1', locked: true })
    const b = imageRec('b', 116, 320, { frameId: 'f1' })
    const l1 = imageRec('l1', 500, 100, { scaleX: 0.5, scaleY: 0.5 })
    const l2 = imageRec('l2', 560, 220, { scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [f], [a, locked, b, l1, l2])

    // Decision 4: locked member is arranged like the others on load.
    const colW = f.width - 2 * LAYOUT_PAD
    const doc = await probeDoc(page)
    expect(objOf(doc, 'locked').left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(imageWidth(objOf(doc, 'locked'))).toBeCloseTo(colW, 1)
    expect(objOf(doc, 'locked').top).toBeCloseTo(f.top + LAYOUT_PAD + colW / 2 + LAYOUT_GAP, 1)

    // Locked member cannot be dragged.
    await dragCard(page, o, 'locked', { x: 600, y: 300 })
    await page.waitForTimeout(150)
    expect(objOf(await probeDoc(page), 'locked').frameId).toBe('f1')
    expect((await probeState(page)).undoDepth).toBe(0)

    // Resizing frame wider arranges the locked member too!
    await row(page, 'f1').click()
    const mr = (await probeControls(page))!.coords.mr!
    await drag(page, mr, { x: mr.x + 80, y: mr.y })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').width).toBeGreaterThan(360)
    const wf = frameOf(await probeDoc(page), 'f1')
    expect(imageWidth(objOf(await probeDoc(page), 'locked'))).toBeCloseTo(wf.width - 2 * LAYOUT_PAD, 1)

    // Decision 5: Align and Distribute are off for [a, b] and for [a, l1].
    const expectAlignOff = async () => {
      for (const name of ['Align left edges', 'Align top edges', 'Distribute horizontally', 'Distribute vertically']) {
        const btn = page.getByRole('button', { name, exact: true })
        const count = await btn.count()
        if (count > 0) await expect(btn).toBeDisabled()
      }
    }

    await row(page, 'a').click()
    await row(page, 'b').click({ modifiers: ['Shift'] })
    await expectAlignOff()

    await row(page, 'a').click()
    await row(page, 'l1').click({ modifiers: ['Shift'] })
    await expectAlignOff()
    // Calling layoutSelection directly must also be a no-op when a layout member is selected.
    const l1LeftBefore = objOf(await probeDoc(page), 'l1').left
    await page.evaluate(() => window.__layoutProbe.layoutSelection('left'))
    expect(objOf(await probeDoc(page), 'l1').left).toBeCloseTo(l1LeftBefore, 1)

    // Control: two loose cards on the same board CAN align!
    await row(page, 'l1').click()
    await row(page, 'l2').click({ modifiers: ['Shift'] })
    await expect(page.getByRole('button', { name: 'Align left edges', exact: true })).toBeEnabled()
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// 10. Esc cancels drag in, out, within and frame resize (Y32)
// =================================================================================================

test.describe('Y32: Esc cancels drag in, out, within and frame resize with no undo step', () => {
  test('Y32: Esc during drag in, drag out, drag within and frame resize puts everything back with no undo step', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 300, 440, { layout: 'column' })
    const a = imageRec('a', 116, 96, { frameId: 'f1' })
    const b = imageRec('b', 116, 250, { frameId: 'f1' })
    const loose = imageRec('loose', 520, 140, { scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [f], [a, b, loose])

    const baseline = withoutSizes(await probeDoc(page))
    expect(frameOf(baseline, 'f1').layout).toBe('column')
    const bDoc = objOf(baseline, 'b')

    // 1. Esc during drag IN
    await dragCard(page, o, 'loose', { x: f.left + f.width / 2, y: f.top + 60 }, { hold: true })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(150)
    expect(withoutSizes(await probeDoc(page))).toEqual(baseline)
    expect((await probeState(page)).undoDepth).toBe(0)

    // 2. Esc during drag OUT
    await dragCard(page, o, 'a', { x: 640, y: 200 }, { hold: true })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(150)
    expect(withoutSizes(await probeDoc(page))).toEqual(baseline)
    expect((await probeState(page)).undoDepth).toBe(0)

    // 3. Esc during drag WITHIN (past b's middle)
    await dragCard(page, o, 'a', { x: f.left + f.width / 2, y: bDoc.top + imageHeight(bDoc) * 0.8 }, { hold: true })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(150)
    expect(withoutSizes(await probeDoc(page))).toEqual(baseline)
    expect((await probeState(page)).undoDepth).toBe(0)

    // 4. Esc during frame resize
    await row(page, 'f1').click()
    const mr = (await probeControls(page))!.coords.mr!
    await drag(page, mr, { x: mr.x + 120, y: mr.y }, { hold: true })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(150)
    expect(withoutSizes(await probeDoc(page))).toEqual(baseline)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// 11. Freeform frame regression on a mixed board (MUST PASS NOW AND AFTER STEP 8b)
// =================================================================================================

test.describe('Freeform frame unchanged on a board that also has a layout frame', () => {
  test('freeform frame keeps free positioning, size handles, lone-resize release and no-adopt move beside a layout frame', async ({ page }) => {
    const fFree = frameRec('f-free', 80, 80, 380, 340, { name: 'Freeform' })
    const fCol = frameRec('f-col', 520, 80, 300, 340, { name: 'Column', layout: 'column' })
    const fa = imageRec('fa', 110, 120, { frameId: 'f-free', scaleX: 0.5, scaleY: 0.5 }) // 100x50, centre (160, 145)
    const fb = imageRec('fb', 340, 120, { frameId: 'f-free', scaleX: 0.5, scaleY: 0.5 }) // 100x50, centre (390, 145)
    const fl = imageRec('fl', 220, 480, { scaleX: 0.5, scaleY: 0.5 }) // loose below f-free
    const colItem = imageRec('col-item', 540, 120, { frameId: 'f-col', scaleX: 0.5, scaleY: 0.5 })
    const o = await openBoard(page, [fFree, fCol], [fa, fb, fl, colItem])

    // 1. Freeform member keeps its size handles and moves freely to exact dragged coordinates (not snapped to column).
    await row(page, 'fa').click()
    const ctrl = (await probeControls(page))!
    expect(ctrl.visible.br).toBe(true)
    expect(ctrl.visible.tl).toBe(true)

    await dragScene(page, o, { x: 160, y: 145 }, { x: 205, y: 215 })
    await expect.poll(async () => objOf(await probeDoc(page), 'fa').left).toBeCloseTo(155, 0)
    expect(objOf(await probeDoc(page), 'fa').top).toBeCloseTo(190, 0)
    expect(objOf(await probeDoc(page), 'fa').frameId).toBe('f-free')

    // 2. Resizing the freeform frame narrower leaves fa unstretched and releases fb once fb's centre is outside.
    await row(page, 'f-free').click()
    const mr = (await probeControls(page))!.coords.mr!
    await drag(page, mr, { x: mr.x - 160, y: mr.y })
    await expect.poll(async () => objOf(await probeDoc(page), 'fb').frameId).toBeUndefined()
    const afterResize = await probeDoc(page)
    expect(objOf(afterResize, 'fa').scaleX).toBeCloseTo(0.5, 4)
    expect(objOf(afterResize, 'fa').left).toBeCloseTo(155, 0)
    expect(objOf(afterResize, 'fa').frameId).toBe('f-free')

    // 3. Moving the freeform frame down over loose card fl carries fa by the same delta and never adopts fl.
    const fBeforeMove = frameOf(afterResize, 'f-free')
    const faBeforeMove = objOf(afterResize, 'fa')
    const lbl = labelOf(o, fBeforeMove)
    await drag(page, lbl, { x: lbl.x + 60, y: lbl.y + 180 })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f-free').top).toBeGreaterThan(220)
    const afterMove = await probeDoc(page)
    const dx = frameOf(afterMove, 'f-free').left - fBeforeMove.left
    const dy = frameOf(afterMove, 'f-free').top - fBeforeMove.top
    expect(objOf(afterMove, 'fa').left).toBeCloseTo(faBeforeMove.left + dx, 1)
    expect(objOf(afterMove, 'fa').top).toBeCloseTo(faBeforeMove.top + dy, 1)
    expect(objOf(afterMove, 'fl').frameId).toBeUndefined()
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// Review fixes of Step 8b: a text made at a point (Y24, Y42, Y43), ownership by reach (Y13, Y25,
// decision 2), arranging twice (Y14, Y11), a side caption (Y21), scaling a selection (Y30)
// =================================================================================================

const probeProxy = (page: Page, id: string) => page.evaluate((id) => window.__layoutProbe.proxy(id), id)
const commitStep = (page: Page) => page.evaluate(() => window.__layoutProbe.commit())

/** A text made with the Text tool by a click at a scene point, typed into (or not) and left with Esc. */
async function textAt(page: Page, o: Opened, x: number, y: number, words: string | null, during?: () => Promise<void>) {
  await page.keyboard.press('Escape') // nothing selected: no handle under the press
  await page.keyboard.press('t')
  const p = o.at(x, y)
  await page.mouse.click(p.x, p.y)
  await expect.poll(async () => (await probeState(page)).editing).toBe(true)
  await expect(page.locator('.scene-layer [contenteditable="true"].ProseMirror')).toBeVisible()
  if (during) await during()
  if (words !== null) await page.keyboard.type(words)
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await probeState(page)).editing).toBe(false)
}

test.describe('Review fix 1 (Y24, Y42, Y43, Y47): a text made at a point lands at that point', () => {
  for (const layout of ['column', 'masonry'] as const) {
    test(`${layout}: between two cards, above the first and below the last; Esc on an empty text leaves no trace`, async ({ page }) => {
      const f = frameRec('f1', 100, 80, layout === 'column' ? 320 : 452, 700, { layout, ...(layout === 'masonry' && { columns: 3 }) })
      const o = await openBoard(page, [f], [imageRec('a', 0, 0, { frameId: 'f1', ...(layout === 'masonry' && { column: 0 }) }), imageRec('b', 0, 0, { frameId: 'f1', ...(layout === 'masonry' && { column: 0 }) })])
      const before = await probeDoc(page)
      const a = objOf(before, 'a')
      const b = objOf(before, 'b')
      const aBottom = a.top + imageHeight(a)
      const bBottom = b.top + imageHeight(b)
      const x = f.left + LAYOUT_PAD + 40
      expect(b.top).toBeCloseTo(aBottom + LAYOUT_GAP, 1)

      const cases: Array<{ y: number; order: (t: string) => string[] }> = [
        { y: aBottom + 4, order: (t) => ['a', t, 'b'] }, // in the gap, nearer a: after a
        { y: f.top + 10, order: (t) => [t, 'a', 'b'] }, // above the first
        { y: bBottom + 40, order: (t) => ['a', 'b', t] }, // below the last
      ]
      for (const c of cases) {
        let bWhileBlank = 0
        await textAt(page, o, x, c.y, 'A note between', async () => {
          // Rule Y47: while it is typed into, the new text is in no frame and nothing moves for it.
          bWhileBlank = (await probeProxy(page, 'b'))!.top
        })
        const after = await probeDoc(page)
        const made = after.objects.find((m) => m.type === 'text')!
        expect(made.frameId).toBe('f1')
        if (layout === 'masonry') expect(made.column).toBe(0)
        expect(membersOf(after, 'f1').map((m) => m.id)).toEqual(c.order(made.id))
        const order = c.order(made.id)
        const at = order.indexOf(made.id)
        expect(bWhileBlank).toBeCloseTo(b.top, 1)
        if (at === 0) expect(made.top).toBeCloseTo(f.top + LAYOUT_PAD, 1)
        if (at === 1) {
          expect(made.top).toBeCloseTo(aBottom + LAYOUT_GAP, 1)
          expect(objOf(after, 'b').top).toBeGreaterThan(made.top)
        }
        if (at === 2) expect(made.top).toBeCloseTo(bBottom + LAYOUT_GAP, 1)
        expect((await probeState(page)).undoDepth).toBe(1)
        await undoButton(page).click()
        await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
        expect(await probeDoc(page)).toEqual(before)
      }

      // Esc on a text still empty: nothing stays, no undo step, and the cards are where they were.
      await textAt(page, o, x, aBottom + 4, null)
      await expect.poll(async () => (await probeDoc(page)).objects.length).toBe(2)
      expect(await probeDoc(page)).toEqual(before)
      expect((await probeState(page)).undoDepth).toBe(0)
      expect((await probeProxy(page, 'b'))!.top).toBeCloseTo(b.top, 1)
      expect(o.errors).toEqual([])
    })
  }
})

test.describe('Review fix 2 (Y13, Y25, decision 2): ownership judges a layout frame by its reach', () => {
  // 238 wide, 60 high: a (206 × 103) runs past the bottom; b, cropped square, sits wholly below it.
  const F = frameRec('f', 60, 60, 238, 60, { layout: 'column' })
  const cards = [imageRec('a', 100, 100, { frameId: 'f' }), imageRec('b', 100, 100, { frameId: 'f', crop: { x: 0, y: 0, width: 100, height: 100 } })]

  test('Fit image and a changed crop on a card below the frame keep it in the frame, and it goes with the frame', async ({ page }) => {
    const o = await openBoard(page, [F], cards)
    const b0 = objOf(await probeDoc(page), 'b')
    expect(b0.top).toBeGreaterThan(F.top + F.height)

    await row(page, 'b').click()
    await page.getByRole('button', { name: 'Fit image', exact: true }).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'b').frameId).toBe('f')
    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)

    await row(page, 'b').click()
    await page.getByRole('button', { name: 'Crop image', exact: true }).click()
    await expect.poll(async () => (await probeState(page)).cropping).toBe(true)
    const b = objOf(await probeDoc(page), 'b')
    const side = 100 * b.scaleY!
    await dragScene(page, o, { x: b.left + 1, y: b.top + side / 2 }, { x: b.left + 30, y: b.top + side / 2 })
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await probeState(page)).cropping).toBe(false)
    const cropped = objOf(await probeDoc(page), 'b')
    expect(cropped.crop).not.toEqual(b0.crop)
    expect(cropped.frameId).toBe('f')

    // The frame moved by its label takes b with it.
    const label = labelOf(o, F)
    await drag(page, label, { x: label.x + 300, y: label.y + 20 })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f').left).toBeCloseTo(F.left + 300, 0)
    const moved = await probeDoc(page)
    expect(objOf(moved, 'b').frameId).toBe('f')
    expect(objOf(moved, 'b').left).toBeCloseTo(F.left + 300 + LAYOUT_PAD, 1)
    expect(o.errors).toEqual([])
  })

  test('the highlights during a drag and a file drag judge the frame by its reach', async ({ page }) => {
    const o = await openBoard(page, [F], cards)
    const b = objOf(await probeDoc(page), 'b')
    const side = 100 * b.scaleY!
    // A small drag of b, below the frame's rectangle but inside its reach: the frame is not shown losing it.
    await dragScene(page, o, { x: b.left + side / 2, y: b.top + side / 2 }, { x: b.left + side / 2 + 6, y: b.top + side / 2 + 4 }, { hold: true })
    const during = await page.evaluate(() => window.__layoutProbe.feedback())
    await page.mouse.up()
    expect(during.losing).toEqual([])
    // A file dragged over the part of the reach below the frame: the frame is the one shown taking it.
    const point = o.at(b.left + side / 2, b.top + side / 2)
    const png = pngBuffer(80, 40).toString('base64')
    await page.evaluate(({ point, png }) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], 'drop.png', { type: 'image/png' }))
      const target = document.querySelector('.workspace')!
      for (const kind of ['dragenter', 'dragover']) target.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer, clientX: point.x, clientY: point.y }))
    }, { point, png })
    const hover = await page.evaluate(() => window.__layoutProbe.feedback())
    expect(hover.drop?.frameId).toBe('f')
    expect(o.errors).toEqual([])
  })
})

test.describe('Review fix 3 (Y14, Y11, M12): arranging twice changes nothing', () => {
  test('a sweep of 240 tilted notes and photos: three more arrangements give the same records to the last bit', async ({ page }) => {
    test.setTimeout(90_000)
    let seed = 7
    const next = (n: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed % n
    }
    const words = 'A creative idea with varying word lengths, a few long lines and a short one. '
    const frames: unknown[] = []
    const cards: unknown[] = []
    const slots = [181, 237, 284, 380, 452, 520]
    for (let i = 0; i < 240; i++) {
      const id = `f${i}`
      const masonry = i % 4 === 3
      frames.push(frameRec(id, 700 * (i % 10), 1400 * Math.floor(i / 10), slots[i % slots.length]! + (masonry ? 300 : 0), 300, { layout: masonry ? 'masonry' : 'column', ...(masonry && { columns: 2 }) }))
      const angle = 1 + ((i * 17 + next(9)) % 358) // through the whole circle, never upright
      if (i % 3 === 2) {
        cards.push(imageRec(`c${i}`, 0, 0, { frameId: id, angle, assetId: ['a-wide', 'a-tall', 'a-sq'][next(3)] }))
      } else {
        cards.push(textRec(`c${i}`, 0, 0, words.repeat(1 + next(3)), {
          frameId: id,
          angle,
          width: 96 + next(300),
          fontSize: [12, 16, 20, 29, 40][next(5)],
          ...(i % 2 === 0 && { surface: 'card' }),
          ...(i % 5 === 1 && { height: 60 + next(120) }),
        }))
      }
    }
    await openBoard(page, frames, cards, { version: 3 })
    const records = async () => (await probeDoc(page)).objects
    const first = await records()
    for (let k = 0; k < 3; k++) {
      await commitStep(page)
      expect(await records()).toEqual(first)
    }
    expect((await probeState(page)).undoDepth).toBe(0)
  })

  test('a tilted note in a column is unchanged by an unrelated edit and by a reload', async ({ page }) => {
    const f = frameRec('f', 60, 60, 235, 600, { layout: 'column' })
    const note = textRec('note', 0, 0, 'A creative idea with varying word lengths and a few long lines. '.repeat(3), { frameId: 'f', width: 144, fontSize: 29, angle: 56, surface: 'card' })
    const o = await openBoard(page, [f], [note, imageRec('loose', 700, 500), imageRec('tail', 0, 0, { frameId: 'f' })], { version: 3 })
    const first = await probeDoc(page)
    await dragScene(page, o, { x: 800, y: 550 }, { x: 830, y: 570 })
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    await waitSaved(page)
    const edited = await probeDoc(page)
    expect(objOf(edited, 'note')).toEqual(objOf(first, 'note'))
    expect(objOf(edited, 'tail')).toEqual(objOf(first, 'tail'))
    const stored = (await storedDoc(page)) as LayoutStoredBoard
    expect(withoutSizes(objOf(stored, 'note'))).toEqual(withoutSizes(objOf(first, 'note')))
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible()
    const reopened = await probeDoc(page)
    expect(objOf(reopened, 'note')).toEqual(objOf(first, 'note'))
    expect(objOf(reopened, 'tail')).toEqual(objOf(first, 'tail'))
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(o.errors).toEqual([])
  })
})

test.describe('Review fix 4 (Y21): a picture and the caption beside it take the slot together', () => {
  for (const side of ['right', 'left'] as const) {
    test(`a ${side} caption: the pair fills its column exactly and lies over nothing in the next`, async ({ page }) => {
      for (const width of [420, 452, 600, 800]) {
        const f = frameRec('f', 100, 80, width, 700, { layout: 'masonry', columns: 3 })
        const o = await openBoard(page, [f], [
          imageRec('a', 0, 0, { frameId: 'f', column: 0 }),
          textRec('cap', 0, 0, 'Side caption of a few words', { frameId: 'f', captionOf: 'a', captionSide: side, width: 180, fontSize: 14 }),
          imageRec('b', 0, 0, { frameId: 'f', column: 1 }),
        ])
        const d = await probeDoc(page)
        const a = objOf(d, 'a')
        const cap = objOf(d, 'cap')
        const colW = columnWidth(width, 3)
        const slotLeft = f.left + LAYOUT_PAD
        const slotRight = slotLeft + colW
        const pictureRight = a.left + imageWidth(a)
        const capRight = cap.left + cap.width!
        const pairLeft = Math.min(a.left, cap.left)
        const pairRight = Math.max(pictureRight, capRight)
        if (side === 'right') {
          expect(a.left).toBeCloseTo(slotLeft, 1)
          expect(capRight).toBeCloseTo(slotRight, 1)
        } else {
          expect(cap.left).toBeCloseTo(slotLeft, 1)
          expect(pictureRight).toBeCloseTo(slotRight, 1)
        }
        expect(pairLeft).toBeGreaterThanOrEqual(slotLeft - 0.02)
        expect(pairRight).toBeLessThanOrEqual(slotRight + 0.02)
        // As drawn, too: the caption's card ends before the next column begins.
        const capCard = (await probeCardRect(page, 'cap'))!
        const next = (await probeCardRect(page, 'b'))!
        expect(capCard.right).toBeLessThanOrEqual(next.left - LAYOUT_GAP + 1)
        expect(cap.fontSize).toBe(14)
        // Arranging again keeps the pair.
        await commitStep(page)
        expect(objOf(await probeDoc(page), 'cap')).toEqual(cap)
        expect(objOf(await probeDoc(page), 'a')).toEqual(a)
        expect(o.errors).toEqual([])
      }
    })
  }
})

test.describe('Review fix 6 (Y30, Y21): scaling a selection leaves a layout card as it was', () => {
  test('text with and without a fixed height, a photo, a photo with a caption and a tilted card, each scaled up and down with a loose photo; Undo and Redo', async ({ page }) => {
    test.setTimeout(90_000)
    const f = frameRec('f', 100, 60, 220, 900, { layout: 'column' })
    const o = await openBoard(page, [f], [
      textRec('fixed', 0, 0, 'Text with a fixed height', { frameId: 'f', height: 90 }),
      textRec('grows', 0, 0, 'Text that grows with its words', { frameId: 'f' }),
      imageRec('photo', 0, 0, { frameId: 'f', assetId: 'a-short' }),
      imageRec('tilted', 0, 0, { frameId: 'f', assetId: 'a-short', angle: 20 }),
      imageRec('framed', 0, 0, { frameId: 'f', assetId: 'a-sq' }),
      textRec('framedCap', 0, 0, 'Its caption', { frameId: 'f', captionOf: 'framed', captionSide: 'bottom' }),
      imageRec('loose', 420, 120, { assetId: 'a-short' }),
    ], { version: 3 })
    const before = await probeDoc(page)
    const size = (rec: LayoutStoredObject) => {
      const { left: _l, top: _t, ...rest } = rec as LayoutStoredObject & Record<string, unknown>
      void _l
      void _t
      return rest
    }
    for (const id of ['fixed', 'grows', 'photo', 'framed', 'tilted']) {
      for (const [dx, dy] of [[100, 45], [-40, -18]] as const) {
        await row(page, id).click()
        await row(page, 'loose').click({ modifiers: ['Shift'] })
        await expect.poll(async () => (await probeState(page)).selected.length).toBeGreaterThanOrEqual(2)
        const corner = (await probeControls(page))!.coords.br!
        await drag(page, corner, { x: corner.x + dx, y: corner.y + dy })
        await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
        const after = await probeDoc(page)
        expect(objOf(after, 'loose').scaleX).not.toBeCloseTo(objOf(before, 'loose').scaleX!, 3) // the loose photo scaled
        for (const member of membersOf(before, 'f')) expect(size(objOf(after, member.id))).toEqual(size(member))
        expect(size(objOf(after, 'framedCap'))).toEqual(size(objOf(before, 'framedCap')))
        expect(after.objects.filter((m) => m.frameId === 'f').map((m) => [m.id, m.left, m.top])).toEqual(
          before.objects.filter((m) => m.frameId === 'f').map((m) => [m.id, m.left, m.top]),
        )
        await undoButton(page).click()
        await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
        expect(await probeDoc(page)).toEqual(before)
        await redoButton(page).click()
        await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
        expect(await probeDoc(page)).toEqual(after)
        await undoButton(page).click()
        await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
        await page.keyboard.press('Escape')
      }
    }
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// Rule L5: in a layout frame a text card is exactly as wide as its place, and a word too long for a
// line is cut at the edge. Nothing is stored for it: out of the frame the card follows its own rule.
// =================================================================================================

const L5_WORDS = 'Photomontage inspiration'
/** 419 wide with three columns, and 153 wide in one: a place 121 wide either way. */
const L5_PLACE = 121

/** A click-made paper card at 24 point (no drawn minimum height), as the rule's example has it. */
const l5Card = (id: string, text: string, extra: Record<string, unknown> = {}) => textRec(id, 0, 0, text, { fontSize: 24, surface: 'card', width: L5_PLACE, ...extra })

/** The card's words fit its body: nothing is drawn past its right edge. */
const overflowOf = (page: Page, id: string) =>
  page.evaluate((id) => {
    const body = document.querySelector<HTMLElement>(`.scene-objects [data-id="${id}"] .scene-text-body`)
    return body ? body.scrollWidth - body.clientWidth : null
  }, id)

/** The bounding box of the dark ink (the words) in `area` of a picture, in its pixels. */
async function inkBox(page: Page, url: string, area: { left: number; top: number; right: number; bottom: number }) {
  return page.evaluate(
    async ({ url, area }) => {
      const img = new Image()
      img.src = url
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const { data, width } = ctx.getImageData(0, 0, c.width, c.height)
      let box: { left: number; top: number; right: number; bottom: number } | null = null
      for (let y = Math.max(0, area.top); y < Math.min(c.height, area.bottom); y++) {
        for (let x = Math.max(0, area.left); x < Math.min(c.width, area.right); x++) {
          const i = (y * width + x) * 4
          if (data[i]! < 110 && data[i + 1]! < 110 && data[i + 2]! < 110) {
            if (!box) box = { left: x, top: y, right: x + 1, bottom: y + 1 }
            else {
              box.left = Math.min(box.left, x)
              box.top = Math.min(box.top, y)
              box.right = Math.max(box.right, x + 1)
              box.bottom = Math.max(box.bottom, y + 1)
            }
          }
        }
      }
      return box
    },
    { url, area },
  )
}

/**
 * The card `id` lies in its place `slotLeft`..`slotLeft + L5_PLACE` exactly: stored, as the proxy and as
 * drawn, its words cut inside it, and the card after it (if any) one gap under it as drawn.
 */
async function expectInPlace(page: Page, o: Opened, id: string, slotLeft: number, next?: string) {
  const d = await probeDoc(page)
  const card = objOf(d, id)
  expect(card.width).toBeCloseTo(L5_PLACE, 1)
  expect(card.left).toBeCloseTo(slotLeft, 1)
  const proxy = (await probeProxy(page, id))!
  expect(proxy.width).toBeCloseTo(L5_PLACE, 1)
  const drawn = (await probeCardRect(page, id))!
  const left = o.at(slotLeft, 0).x
  expect(drawn.width).toBeCloseTo(L5_PLACE, 0)
  expect(drawn.left).toBeCloseTo(left, 0)
  // It covers nothing of the next column, which starts one gap to the right.
  expect(drawn.right).toBeLessThanOrEqual(left + L5_PLACE + 0.5)
  expect(await overflowOf(page, id)).toBeLessThanOrEqual(1)
  expect(proxy.height).toBeCloseTo(drawn.height, 0)
  if (next !== undefined) expect(objOf(d, next).top).toBeCloseTo(card.top + drawn.height + LAYOUT_GAP, 0)
  return { card, drawn }
}

test.describe('Rule L5: a text card in a layout frame is exactly as wide as its place', () => {
  const MASONRY = frameRec('f', 100, 80, 419, 420, { layout: 'masonry', columns: 3 })
  const COLUMN = frameRec('f', 100, 80, 153, 520, { layout: 'column' })
  const masonryCards = () => [l5Card('t', L5_WORDS, { frameId: 'f', column: 0 }), textRec('below', 0, 0, 'Next card', { frameId: 'f', column: 0, width: L5_PLACE }), textRec('n', 0, 0, 'Other column', { frameId: 'f', column: 1, width: L5_PLACE, fontSize: 14 })]

  test('masonry: a click-made paper card at 24 point is one column wide, covers nothing in the next, and the card below starts one gap under it', async ({ page }) => {
    expect(columnWidth(MASONRY.width, 3)).toBeCloseTo(L5_PLACE, 6)
    const o = await openBoard(page, [MASONRY], masonryCards(), { version: 3 })
    await expectInPlace(page, o, 't', MASONRY.left + LAYOUT_PAD, 'below')
    const n = (await probeCardRect(page, 'n'))!
    expect((await probeCardRect(page, 't'))!.right).toBeLessThanOrEqual(n.left - LAYOUT_GAP + 0.5)
    // Arranging again changes nothing.
    const arranged = await probeDoc(page)
    await commitStep(page)
    await commitStep(page)
    expect(await probeDoc(page)).toEqual(arranged)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(o.errors).toEqual([])
  })

  test('column: the same card is exactly as wide as the column', async ({ page }) => {
    expect(COLUMN.width - 2 * LAYOUT_PAD).toBe(L5_PLACE)
    const o = await openBoard(page, [COLUMN], [l5Card('t', L5_WORDS, { frameId: 'f' }), textRec('below', 0, 0, 'Next card', { frameId: 'f', width: L5_PLACE })], { version: 3 })
    await expectInPlace(page, o, 't', COLUMN.left + LAYOUT_PAD, 'below')
    expect(o.errors).toEqual([])
  })

  test('a word longer than the column: a new card is cut at the edge once it joins (Y47), and a member is cut while it is typed into and after', async ({ page }) => {
    const o = await openBoard(page, [COLUMN], [textRec('below', 0, 0, 'Next card', { frameId: 'f', width: L5_PLACE })])
    const word = 'Supercalifragilisticexpialidocious'
    await page.keyboard.press('Escape')
    await page.keyboard.press('t')
    const p = o.at(COLUMN.left + LAYOUT_PAD + 30, COLUMN.top + 10)
    await page.mouse.click(p.x, p.y)
    await expect.poll(async () => (await probeState(page)).editing).toBe(true)
    const live = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
    await expect(live).toBeVisible()
    await page.keyboard.type(word)
    const typedId = (await live.evaluate((el) => el.closest<HTMLElement>('[data-id]')?.dataset.id)) ?? ''
    expect(typedId).not.toBe('')
    // Rule Y47: while its first edit is open the new card is in no frame, drawn as on the open canvas: not cut.
    expect(objOf(await probeDoc(page), typedId).frameId).toBeUndefined()
    await expect(live.locator('.yp-cut-first')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    // Joined: exactly as wide as its place, the word cut where the line is full.
    await expect(page.locator(`.scene-objects [data-id="${typedId}"] .yp-cut`)).toHaveCount(1)
    const joined = await expectInPlace(page, o, typedId, COLUMN.left + LAYOUT_PAD, 'below')
    expect(joined.card.text).toBe(word)

    // Typed into again, now a member: the live card keeps its place's width and the words stay inside it.
    const at = (await probeCardRect(page, typedId))!
    await page.mouse.dblclick(at.left + 10, at.top + 8)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' and onomatopoeiaonomatopoeia')
    await expect.poll(async () => (await probeCardRect(page, typedId))!.width).toBeCloseTo(L5_PLACE, 0)
    expect(await live.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    const left = o.at(COLUMN.left + LAYOUT_PAD, 0).x
    expect((await probeCardRect(page, typedId))!.right).toBeLessThanOrEqual(left + L5_PLACE + 0.5)
    // The live card is cut into the same pieces as the card drawn once typing ends.
    await expect(live.locator('.yp-cut-first')).toHaveCount(2)
    const whileTyping = (await probeCardRect(page, typedId))!.height
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    await expect(page.locator(`.scene-objects [data-id="${typedId}"] .yp-cut`)).toHaveCount(2)
    expect((await probeCardRect(page, typedId))!.height).toBeCloseTo(whileTyping, 0)
    const { card } = await expectInPlace(page, o, typedId, COLUMN.left + LAYOUT_PAD, 'below')
    expect(card.text).toBe(`${word} and onomatopoeiaonomatopoeia`)
    expect(o.errors).toEqual([])
  })

  test('a web address in a member is cut at the edge', async ({ page }) => {
    const address = 'https://example.com/inspiration/photomontage-collage-references'
    const o = await openBoard(page, [COLUMN], [textRec('url', 0, 0, address, { frameId: 'f', width: L5_PLACE }), textRec('below', 0, 0, 'Next card', { frameId: 'f', width: L5_PLACE })])
    await expectInPlace(page, o, 'url', COLUMN.left + LAYOUT_PAD, 'below')
    expect(o.errors).toEqual([])
  })

  test('the caption of a picture in a masonry column is cut at the edge, and the next card starts one gap under it', async ({ page }) => {
    const o = await openBoard(page, [MASONRY], [
      imageRec('a', 0, 0, { frameId: 'f', column: 0 }),
      textRec('cap', 0, 0, 'Photomontage', { frameId: 'f', captionOf: 'a', fontSize: 24, width: L5_PLACE }),
      textRec('below', 0, 0, 'Next card', { frameId: 'f', column: 0, width: L5_PLACE }),
    ])
    const { card, drawn } = await expectInPlace(page, o, 'cap', MASONRY.left + LAYOUT_PAD)
    expect(objOf(await probeDoc(page), 'below').top).toBeCloseTo(card.top + drawn.height + LAYOUT_GAP, 0)
    expect(o.errors).toEqual([])
  })

  test('after a reload the card is the same, and arranging twice changes nothing', async ({ page }) => {
    const o = await openBoard(page, [MASONRY], masonryCards(), { version: 3 })
    const first = await probeDoc(page)
    const drawn = (await probeCardRect(page, 't'))!
    // An unrelated edit saves the board as it stands.
    await row(page, 'n').click()
    await dragCard(page, o, 'n', { x: 700, y: 300 })
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    await waitSaved(page)
    const saved = await probeDoc(page)
    expect(objOf(saved, 't')).toEqual(objOf(first, 't'))
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible()
    await expect.poll(async () => objOf(await probeDoc(page), 't')).toEqual(objOf(first, 't'))
    expect(objOf(await probeDoc(page), 'below')).toEqual(objOf(first, 'below'))
    expect((await probeCardRect(page, 't'))!).toEqual(drawn)
    await expectInPlace(page, o, 't', MASONRY.left + LAYOUT_PAD, 'below')
    const reopened = await probeDoc(page)
    await commitStep(page)
    await commitStep(page)
    expect(await probeDoc(page)).toEqual(reopened)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(o.errors).toEqual([])
  })

  test('the frame preview and the picture an agent asks for draw the card as the canvas does', async ({ page }) => {
    const o = await openBoard(page, [MASONRY], [l5Card('t', L5_WORDS, { frameId: 'f', column: 0 }), textRec('below', 0, 0, 'Next card', { frameId: 'f', column: 0, width: L5_PLACE })], { version: 3 })
    const { card, drawn } = await expectInPlace(page, o, 't', MASONRY.left + LAYOUT_PAD, 'below')
    // Only the card's words: from the frame's top to just above the card below.
    const area = { left: 0, top: 0, right: MASONRY.width, bottom: Math.round(card.top - MASONRY.top + drawn.height + 4) }
    await page.keyboard.press('Escape')
    await page.mouse.move(5, 790)
    const corner = o.at(MASONRY.left, MASONRY.top)
    const shot = await page.screenshot({ clip: { x: corner.x, y: corner.y, width: MASONRY.width, height: MASONRY.height }, scale: 'css' })
    const onCanvas = (await inkBox(page, `data:image/png;base64,${shot.toString('base64')}`, area))!
    expect(onCanvas).not.toBeNull()
    // The words lie inside the card's place, which ends before the next column.
    expect(onCanvas.right).toBeLessThanOrEqual(LAYOUT_PAD + L5_PLACE)
    for (const url of [await page.evaluate(() => window.__layoutProbe.preview('f')), await page.evaluate(() => window.__layoutProbe.livePicture('f'))]) {
      const pictured = (await inkBox(page, url, area))!
      expect(pictured).not.toBeNull()
      for (const side of ['left', 'top', 'right', 'bottom'] as const) expect(Math.abs(pictured[side] - onCanvas[side])).toBeLessThanOrEqual(2)
    }
    expect(o.errors).toEqual([])
  })

  test('leaving the frame, or turning layout off: the record does not change and the card is drawn as wide as its longest word again', async ({ page }) => {
    const o = await openBoard(page, [MASONRY], masonryCards(), { version: 3 })
    const first = objOf(await probeDoc(page), 't')
    const inside = (await probeCardRect(page, 't'))!

    // Layout off (Y17): the card keeps its record (its column aside, M3) and widens to its longest word as drawn.
    await row(page, 'f').click()
    await chooseLayout(page, 'Freeform')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f').layout).toBeUndefined()
    const off = objOf(await probeDoc(page), 't')
    const kept = Object.fromEntries(Object.entries(first).filter(([k]) => k !== 'column'))
    expect(withoutSizes(off)).toEqual(withoutSizes(kept))
    expect(off.width).toBe(L5_PLACE)
    const wide = (await probeCardRect(page, 't'))!
    expect(wide.width).toBeGreaterThan(L5_PLACE + 20)
    expect(wide.left).toBeCloseTo(inside.left, 0)
    expect((await probeProxy(page, 't'))!.width).toBeCloseTo(wide.width, 0)
    expect((await probeProxy(page, 't'))!.height).toBeCloseTo(wide.height, 0)
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f').layout).toBe('masonry')
    expect(objOf(await probeDoc(page), 't')).toEqual(first)
    await expectInPlace(page, o, 't', MASONRY.left + LAYOUT_PAD, 'below')

    // Dragged out: loose, it keeps its width and words and is drawn at its longest word again.
    await row(page, 't').click()
    await dragCard(page, o, 't', { x: 800, y: 300 })
    await expect.poll(async () => objOf(await probeDoc(page), 't').frameId).toBeUndefined()
    const out = objOf(await probeDoc(page), 't')
    expect(out.width).toBe(L5_PLACE)
    expect(out.text).toBe(first.text)
    expect(out.fontSize).toBe(first.fontSize)
    const loose = (await probeCardRect(page, 't'))!
    expect(loose.width).toBeCloseTo(wide.width, 0)
    expect((await probeProxy(page, 't'))!.width).toBeCloseTo(loose.width, 0)
    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 't').frameId).toBe('f')
    expect(objOf(await probeDoc(page), 't')).toEqual(first)
    await expectInPlace(page, o, 't', MASONRY.left + LAYOUT_PAD, 'below')
    expect(o.errors).toEqual([])
  })

  test('a drawn box and a code block in the same frame are drawn as the same cards are outside it', async ({ page }) => {
    const code = { text: 'const photomontage = collage(refs)', blocks: [{ type: 'codeBlock', text: 'const photomontage = collage(refs)' }] }
    const drawnBox = { text: 'Photomontage inspiration', minHeight: 30 }
    const o = await openBoard(page, [COLUMN], [
      textRec('drawn', 0, 0, drawnBox.text, { frameId: 'f', width: L5_PLACE, minHeight: drawnBox.minHeight }),
      textRec('code', 0, 0, code.text, { frameId: 'f', width: L5_PLACE, blocks: code.blocks }),
      textRec('drawn-out', 700, 100, drawnBox.text, { width: L5_PLACE, minHeight: drawnBox.minHeight }),
      textRec('code-out', 900, 100, code.text, { width: L5_PLACE, blocks: code.blocks }),
    ], { version: 3 })
    for (const [inFrame, outside] of [['drawn', 'drawn-out'], ['code', 'code-out']] as const) {
      const a = (await probeCardRect(page, inFrame))!
      const b = (await probeCardRect(page, outside))!
      expect(a.width).toBeCloseTo(b.width, 1)
      expect(a.height).toBeCloseTo(b.height, 1)
      const html = (id: string) => page.evaluate((id) => document.querySelector(`.scene-objects [data-id="${id}"] .scene-text-body`)!.innerHTML, id)
      expect(await html(inFrame)).toBe(await html(outside))
    }
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// The owner's answer, the simpler way (docs/agent-canvas-slice-8-plan.md, rules Y47, Y48 and Y49)
// =================================================================================================

/** The id of the one selected thing (a new text is selected while it is typed into). */
const selectedId = async (page: Page) => {
  const sel = (await probeState(page)).selected
  expect(sel).toHaveLength(1)
  return sel[0]!
}

/** A press of the Text tool at a scene point; resolves once the new text has the keyboard. */
async function startTextAt(page: Page, o: Opened, x: number, y: number) {
  await page.keyboard.press('Escape') // nothing selected: no handle under the press
  await page.keyboard.press('t')
  const p = o.at(x, y)
  await page.mouse.click(p.x, p.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
}

test.describe('Y47: a text started inside a layout frame joins it when its first edit ends', () => {
  const frameFor = (layout: 'column' | 'masonry') => frameRec('f1', 100, 80, layout === 'column' ? 320 : 452, 700, { layout, ...(layout === 'masonry' && { columns: 3 }) })
  const cardsFor = (layout: 'column' | 'masonry') => [
    imageRec('a', 0, 0, { frameId: 'f1', ...(layout === 'masonry' && { column: 0 }) }),
    imageRec('b', 0, 0, { frameId: 'f1', ...(layout === 'masonry' && { column: 0 }) }),
    textRec('later', 700, 600, 'Made later'), // after the frame's cards in the stacking order
  ]
  const slotFor = (layout: 'column' | 'masonry') => (layout === 'column' ? 320 - 2 * LAYOUT_PAD : columnWidth(452, 3))

  for (const layout of ['column', 'masonry'] as const) {
    test(`${layout}: between two cards and below the last, it floats as on the open canvas while typed into and joins on leaving, as one undo step`, async ({ page }) => {
      const o = await openBoard(page, [frameFor(layout)], cardsFor(layout))
      // The open canvas: the same press far from every frame, left empty.
      await startTextAt(page, o, 700, 400)
      const refId = await selectedId(page)
      const ref = (await probeProxy(page, refId))!
      await page.keyboard.press('Escape')
      await expect.poll(async () => (await probeState(page)).editing).toBe(false)
      const before = await probeDoc(page)
      const a = objOf(before, 'a')
      const b = objOf(before, 'b')
      const aBottom = a.top + imageHeight(a)
      const bBottom = b.top + imageHeight(b)
      const x = 100 + LAYOUT_PAD + 40

      for (const c of [{ y: aBottom + 4, order: (t: string) => ['a', t, 'b'] }, { y: bBottom + 40, order: (t: string) => ['a', 'b', t] }]) {
        const bCard = (await probeCardRect(page, 'b'))!
        await startTextAt(page, o, x, c.y)
        const id = await selectedId(page)
        // Point 1: the same box, at the same place, as on the open canvas.
        const made = (await probeProxy(page, id))!
        expect(made.left - x).toBeCloseTo(ref.left - 700, 1)
        expect(made.top - c.y).toBeCloseTo(ref.top - 400, 1)
        expect(made.width).toBeCloseTo(ref.width, 1)
        // Point 2: nothing moves for it while it is typed into, and it is in no frame.
        await page.keyboard.type('Night window')
        await page.keyboard.press('Enter')
        await page.keyboard.type('after the rain, a long line that wraps')
        expect(await probeCardRect(page, 'b')).toEqual(bCard)
        expect((await probeProxy(page, id))!.width).toBeCloseTo(ref.width, 1)
        const typing = await probeDoc(page)
        expect(objOf(typing, id).frameId).toBeUndefined()
        // Point 6: a save made while it is typed into stores it loose where it was pressed, the cards unmoved.
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        const stored = (await storedDoc(page)) as LayoutStoredBoard
        expect(objOf(stored, id).frameId).toBeUndefined()
        expect(objOf(stored, id).left).toBeCloseTo(made.left, 1)
        expect(objOf(stored, 'b').top).toBeCloseTo(b.top, 1)
        expect((await editedText(page))?.focused).toBe(true) // the text kept the keyboard throughout

        // Point 3: it joins on leaving: at the place pressed, at the frame's width; the cards make room.
        await page.keyboard.press('Escape')
        await expect.poll(async () => (await probeState(page)).editing).toBe(false)
        const after = await probeDoc(page)
        const t = objOf(after, id)
        expect(t.frameId).toBe('f1')
        if (layout === 'masonry') expect(t.column).toBe(0)
        expect(membersOf(after, 'f1').map((m) => m.id)).toEqual(c.order(id))
        expect(t.width).toBeCloseTo(slotFor(layout), 1)
        expect(t.left).toBeCloseTo(100 + LAYOUT_PAD, 1)
        // On screen: each card one gap under the one before it.
        const ids = c.order(id)
        for (let i = 1; i < ids.length; i++) {
          const prev = (await probeCardRect(page, ids[i - 1]!))!
          const next = (await probeCardRect(page, ids[i]!))!
          expect(next.top - prev.bottom).toBeCloseTo(LAYOUT_GAP, 0)
        }
        expect((await probeState(page)).undoDepth).toBe(1)
        await undoButton(page).click()
        await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
        expect(await probeDoc(page)).toEqual(before)
        await redoButton(page).click()
        await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
        expect(await probeDoc(page)).toEqual(after)
        await undoButton(page).click()
        await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
      }
      expect(o.errors).toEqual([])
    })

    test(`${layout}: left empty by a click elsewhere, Esc, another tool or Undo back to nothing: nothing has changed`, async ({ page }) => {
      const o = await openBoard(page, [frameFor(layout)], cardsFor(layout))
      const before = await probeDoc(page)
      const a = objOf(before, 'a')
      const x = 100 + LAYOUT_PAD + 40
      const y = a.top + imageHeight(a) + 4
      const idb = await snapshotIdb(page)
      const endings: Array<[string, () => Promise<void>]> = [
        ['a click elsewhere', async () => {
          const p = o.at(900, 300)
          await page.mouse.click(p.x, p.y)
        }],
        ['Esc', () => page.keyboard.press('Escape')],
        ['another tool', () => page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Frame', exact: true }).click()],
      ]
      for (const [how, end] of endings) {
        await startTextAt(page, o, x, y)
        const bCard = (await probeCardRect(page, 'b'))!
        await end()
        await expect.poll(async () => (await probeState(page)).editing, how).toBe(false)
        await page.keyboard.press('Escape') // leaves the Frame tool
        await page.keyboard.press('v')
        expect(await probeDoc(page), how).toEqual(before)
        expect((await probeState(page)).undoDepth, how).toBe(0)
        expect((await probeState(page)).dirty, how).toBe(false)
        expect(await probeCardRect(page, 'b'), how).toEqual(bCard)
      }
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(await snapshotIdb(page)).toEqual(idb) // nothing was written

      // Typed, saved, then undone inside the edit back to nothing, and left.
      await startTextAt(page, o, x, y)
      await page.keyboard.type('Gone soon')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      for (let i = 0; i < 12 && (await editedText(page))?.value !== ''; i++) await page.keyboard.press('Control+z')
      expect((await editedText(page))?.value).toBe('')
      await page.keyboard.press('Escape')
      await expect.poll(async () => (await probeState(page)).editing).toBe(false)
      expect(await probeDoc(page)).toEqual(before)
      expect((await probeState(page)).undoDepth).toBe(0)
      await waitSaved(page)
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      const stored = (await storedDoc(page)) as LayoutStoredBoard
      expect(stored.objects.map((m) => m.id)).toEqual(before.objects.map((m) => m.id))
      for (const m of before.objects) {
        expect(objOf(stored, m.id).left).toBeCloseTo(m.left, 1)
        expect(objOf(stored, m.id).top).toBeCloseTo(m.top, 1)
      }
      expect(o.errors).toEqual([])
    })
  }
})

test.describe('Y47.8, Y47.9: the press that ends a new text, and what is done while it is typed', () => {
  type Box = { left: number; top: number; right: number; bottom: number }
  const holds = (r: Box, p: { x: number; y: number }) => p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom
  const frameFor = (layout: 'column' | 'masonry') => frameRec('f1', 100, 80, layout === 'column' ? 320 : 452, 600, { layout, ...(layout === 'masonry' && { columns: 3 }) })
  const cardsFor = (layout: 'column' | 'masonry') => [
    textRec('c1', 0, 0, 'Liner notes', { frameId: 'f1', surface: 'card', ...(layout === 'masonry' && { column: 0 }) }),
    textRec('c2', 0, 0, 'Second pressing', { frameId: 'f1', surface: 'card', ...(layout === 'masonry' && { column: 0 }) }),
    textRec('loose', 700, 120, 'Loose card', { surface: 'card' }),
  ]
  /** Back to the board as it opened: no edit, nothing selected, no undo step. */
  const reset = async (page: Page) => {
    await page.mouse.up()
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    for (let i = 0; i < 4 && (await probeState(page)).undoDepth > 0; i++) await page.keyboard.press('Control+z')
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    await page.keyboard.press('Escape')
  }
  const newId = async (page: Page) => {
    const ids = (await probeDoc(page)).objects.map((m) => m.id)
    return ids.find((id) => !['c1', 'c2', 'loose'].includes(id))
  }

  for (const layout of ['column', 'masonry'] as const) {
    test(`${layout}: Y47.8, the press goes to what was under the pointer when it was made`, async ({ page }) => {
      const o = await openBoard(page, [frameFor(layout)], cardsFor(layout))
      const origin = o.at(0, 0)
      const scene = (p: { x: number; y: number }) => ({ x: p.x - origin.x, y: p.y - origin.y })
      const c1 = (await probeCardRect(page, 'c1'))!
      const c2 = (await probeCardRect(page, 'c2'))!
      const opened = await probeDoc(page)
      // Started in the gap under c1, well right of the column's left edge: the draft lies right of c2's words.
      const between = scene({ x: c1.left + 100, y: c1.bottom + 4 })
      const below = scene({ x: c1.left + 100, y: c2.bottom + 40 })
      const onC2 = { x: c2.left + 12, y: c2.top + 10 } // near its top: the new card takes that place
      const onC1 = { x: c1.left + 12, y: (c1.top + c1.bottom) / 2 }

      /** Starts a text at a scene point, types in it, and checks the press point is clear of it. */
      const typeAt = async (at: { x: number; y: number }, press: { x: number; y: number }) => {
        await startTextAt(page, o, at.x, at.y)
        await page.keyboard.type('Night prints')
        const id = (await selectedId(page))!
        expect(holds((await probeCardRect(page, id))!, press), 'the draft does not cover the press').toBe(false)
        return id
      }
      const joinedAt = async (id: string) => {
        await expect.poll(async () => (await probeState(page)).editing).toBe(false)
        expect(objOf(await probeDoc(page), id).frameId).toBe('f1')
      }
      /** The joined card is drawn under the pointer (the page draws it a moment after the step). */
      const coversPress = (id: string, press: { x: number; y: number }, what: string) =>
        expect.poll(async () => holds((await probeCardRect(page, id))!, press), what).toBe(true)

      // The card below: joining pushed it down and put the new card under the pointer. The card pressed is selected.
      let id = await typeAt(between, onC2)
      await page.mouse.click(onC2.x, onC2.y)
      await joinedAt(id)
      await coversPress(id, onC2, 'the new card now lies under the pointer')
      expect((await probeState(page)).selected).toEqual(['c2'])
      await page.waitForTimeout(400) // no edit opens later either (a click on a selected card)
      expect((await probeState(page)).editing).toBe(false)
      const joined = await probeDoc(page)
      expect(membersOf(joined, 'f1').map((m) => m.id)).toEqual(['c1', id, 'c2'])
      await reset(page)

      // Pressed and dragged on the card below: nothing is dragged, the new card included; it is the one step.
      id = await typeAt(between, onC2)
      await page.mouse.move(onC2.x, onC2.y)
      await page.mouse.down()
      await page.mouse.move(onC2.x + 30, onC2.y + 60, { steps: 6 })
      await page.mouse.move(onC2.x + 60, onC2.y + 160, { steps: 6 })
      expect((await probeState(page)).selected).toEqual(['c2'])
      await page.mouse.up()
      await expect.poll(async () => (await probeState(page)).editing).toBe(false)
      const dragged = await probeDoc(page)
      expect(membersOf(dragged, 'f1').map((m) => m.id)).toEqual(['c1', id, 'c2'])
      for (const m of ['c1', 'c2', 'loose']) {
        expect(objOf(dragged, m).left, m).toBeCloseTo(objOf(joined, m).left, 1)
        expect(objOf(dragged, m).top, m).toBeCloseTo(objOf(joined, m).top, 1)
      }
      const fromJoined = joined.objects.find((m) => !['c1', 'c2', 'loose'].includes(m.id))!
      expect(objOf(dragged, id).left).toBeCloseTo(fromJoined.left, 1)
      expect(objOf(dragged, id).top).toBeCloseTo(fromJoined.top, 1)
      expect((await probeState(page)).undoDepth).toBe(1)
      expect((await probeState(page)).selected).toEqual(['c2'])
      await reset(page)

      // The card above did not move: it is selected, as today.
      id = await typeAt(between, onC1)
      await page.mouse.click(onC1.x, onC1.y)
      await joinedAt(id)
      expect((await probeState(page)).selected).toEqual(['c1'])
      await reset(page)

      // Empty frame background where the joined card lands: nothing is selected.
      const c2Now = (await probeCardRect(page, 'c2'))!
      const onLanding = { x: c2Now.left + 12, y: c2Now.bottom + 22 }
      id = await typeAt(below, onLanding)
      await page.mouse.click(onLanding.x, onLanding.y)
      await joinedAt(id)
      await coversPress(id, onLanding, 'the joined card now lies under the pointer')
      expect((await probeState(page)).selected).toEqual([])
      expect((await probeState(page)).editing).toBe(false)
      await reset(page)

      // A loose card, the open canvas, a frame's label: as today.
      const looseRect = (await probeCardRect(page, 'loose'))!
      const presses: Array<[string, { x: number; y: number }, string[]]> = [
        ['a loose card', { x: looseRect.left + 12, y: (looseRect.top + looseRect.bottom) / 2 }, ['loose']],
        ['the open canvas', o.at(900, 500), []],
        ["the frame's label", labelOf(o, frameFor(layout)), ['f1']],
      ]
      for (const [what, p, selected] of presses) {
        id = await typeAt(between, p)
        await page.mouse.click(p.x, p.y)
        await joinedAt(id)
        expect((await probeState(page)).selected, what).toEqual(selected)
        expect((await probeState(page)).editing, what).toBe(false)
        await reset(page)
      }
      expect(await newId(page)).toBeUndefined()
      expect(await probeDoc(page)).toEqual(opened)
      expect(o.errors).toEqual([])
    })

    test(`${layout}: Y47.9, the font size changed in the panel while a new text is typed is part of its one undo step`, async ({ page }) => {
      const o = await openBoard(page, [frameFor(layout)], cardsFor(layout))
      const before = await probeDoc(page)
      const c1 = (await probeCardRect(page, 'c1'))!
      await startTextAt(page, o, c1.left - o.at(0, 0).x + 100, c1.bottom - o.at(0, 0).y + 4)
      const id = await selectedId(page)
      await page.keyboard.type('Night ')
      const size = page.getByLabel('Font size')
      await size.fill('36')
      await size.press('Enter')
      await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
      await page.keyboard.type('prints')
      expect((await probeState(page)).undoDepth).toBe(0)
      await page.keyboard.press('Escape')
      await expect.poll(async () => (await probeState(page)).editing).toBe(false)
      const after = await probeDoc(page)
      expect(objOf(after, id)).toMatchObject({ frameId: 'f1', fontSize: 36, text: 'Night prints' })
      expect(membersOf(after, 'f1').map((m) => m.id)).toEqual(['c1', id, 'c2'])
      expect((await probeState(page)).undoDepth).toBe(1)
      await undoButton(page).click()
      await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
      expect(await probeDoc(page)).toEqual(before)
      await redoButton(page).click()
      await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
      expect(await probeDoc(page)).toEqual(after)
      expect(o.errors).toEqual([])
    })

    test(`${layout}: Y47.8, a card joining put under the pointer can be selected and opened straight afterwards`, async ({ page }) => {
      const o = await openBoard(page, [frameFor(layout)], cardsFor(layout))
      const origin = o.at(0, 0)
      const c1 = (await probeCardRect(page, 'c1'))!
      const c2 = (await probeCardRect(page, 'c2'))!
      const below = { x: c1.left - origin.x + 100, y: c2.bottom - origin.y + 40 }
      const onLanding = { x: c2.left + 12, y: c2.bottom + 22 }

      await startTextAt(page, o, below.x, below.y)
      await page.keyboard.type('Night prints')
      const id = await selectedId(page)
      expect(holds((await probeCardRect(page, id))!, onLanding), 'the draft does not cover the press').toBe(false)

      // Click empty frame background where the joined card lands: it joins there, and nothing is selected.
      await page.mouse.click(onLanding.x, onLanding.y)
      await expect.poll(async () => (await probeState(page)).editing).toBe(false)
      expect(objOf(await probeDoc(page), id).frameId).toBe('f1')
      await expect.poll(async () => holds((await probeCardRect(page, id))!, onLanding), 'the joined card now lies under the pointer').toBe(true)
      expect((await probeState(page)).selected).toEqual([])
      expect((await probeState(page)).editing).toBe(false)

      // Straight afterwards, without Undo or a reload: click the new card where it lies to select it.
      await page.mouse.click(onLanding.x, onLanding.y)
      expect((await probeState(page)).selected).toEqual([id])
      expect((await probeState(page)).editing).toBe(false)

      // Click it again: it opens for typing with the keyboard focused on its text.
      await page.mouse.click(onLanding.x, onLanding.y)
      await expect.poll(async () => (await probeState(page)).editing).toBe(true)
      await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
      expect((await editedText(page))?.value).toBe('Night prints')
      expect(o.errors).toEqual([])
    })

    test(`${layout}: Y47.9, a font size changed while a new text is typed is saved before the edit ends`, async ({ page }) => {
      const o = await openBoard(page, [frameFor(layout)], cardsFor(layout))
      const c1 = (await probeCardRect(page, 'c1'))!
      await startTextAt(page, o, c1.left - o.at(0, 0).x + 100, c1.bottom - o.at(0, 0).y + 4)
      const id = await selectedId(page)
      await page.keyboard.type('Night prints')

      // Wait until the board is saved with those words before changing only Font size.
      await expect.poll(async () => (await storedDoc(page)).objects.find((m) => m.id === id)?.text, { timeout: 5000 }).toBe('Night prints')
      await waitSaved(page)
      expect((await probeState(page)).dirty).toBe(false)
      expect(objOf((await storedDoc(page)) as LayoutStoredBoard, id)).toMatchObject({ text: 'Night prints', fontSize: 24 })

      // Change only Font size in the panel, type nothing more, and wait for the stored board while the edit is still open.
      const size = page.getByLabel('Font size')
      await size.fill('36')
      await size.press('Enter')
      await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
      expect((await probeState(page)).editing).toBe(true)
      expect((await probeState(page)).undoDepth).toBe(0)

      await expect.poll(async () => (await storedDoc(page)).objects.find((m) => m.id === id)?.fontSize, { timeout: 5000 }).toBe(36)
      await waitSaved(page)
      const midStored = (await storedDoc(page)) as LayoutStoredBoard
      expect(objOf(midStored, id)).toMatchObject({ text: 'Night prints', fontSize: 36 })
      expect(objOf(midStored, id).frameId).toBeUndefined()
      expect((await probeState(page)).editing).toBe(true)
      expect((await probeState(page)).undoDepth).toBe(0)

      // Ending the edit joins the frame in one undo step.
      await page.keyboard.press('Escape')
      await expect.poll(async () => (await probeState(page)).editing).toBe(false)
      expect((await probeState(page)).undoDepth).toBe(1)
      const after = await probeDoc(page)
      expect(objOf(after, id)).toMatchObject({ frameId: 'f1', fontSize: 36, text: 'Night prints' })
      expect(membersOf(after, 'f1').map((m) => m.id)).toEqual(['c1', id, 'c2'])
      expect(o.errors).toEqual([])
    })
  }
})

test.describe('Y48: after Undo and Redo, layout frames are arranged again, and nothing moves that the history holds', () => {
  test('Undo and Redo of a reorder, a join, a leave, a frame resize and a layout change put back exactly what was there', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 452, 640, { layout: 'masonry', columns: 3 })
    const o = await openBoard(page, [f], [
      imageRec('a0', 0, 0, { frameId: 'f1', column: 0 }),
      imageRec('b0', 0, 0, { frameId: 'f1', column: 0, assetId: 'a-tall' }),
      imageRec('a1', 0, 0, { frameId: 'f1', column: 1, assetId: 'a-sq' }),
      imageRec('cap-photo', 0, 0, { frameId: 'f1', column: 2 }),
      textRec('cap', 0, 0, 'A caption under its photo', { frameId: 'f1', captionOf: 'cap-photo', fontSize: 14 }),
      textRec('t2', 0, 0, 'A note in the third column that wraps over a few lines', { frameId: 'f1', column: 2, angle: 8 }),
      imageRec('loose', 680, 120, { scaleX: 0.5, scaleY: 0.5 }),
    ])
    const docs = [await probeDoc(page)]
    const step = async (what: () => Promise<void>) => {
      const depth = (await probeState(page)).undoDepth
      await what()
      await expect.poll(async () => (await probeState(page)).undoDepth).toBe(depth + 1)
      docs.push(await probeDoc(page))
    }
    // A reorder: b0 dragged above a0.
    const a0 = objOf(docs[0]!, 'a0')
    await step(() => dragCard(page, o, 'b0', { x: a0.left + 40, y: a0.top + 5 }))
    // A join: the loose photo into column 1.
    await step(() => dragCard(page, o, 'loose', { x: 100 + LAYOUT_PAD + columnWidth(452, 3) * 1.5 + LAYOUT_GAP, y: 100 }))
    // A leave: a1 dragged out.
    await step(() => dragCard(page, o, 'a1', { x: 800, y: 500 }))
    // A frame resize: wider by 120.
    await row(page, 'f1').click()
    const mr = (await probeControls(page))!.coords.mr!
    await step(() => drag(page, mr, { x: mr.x + 120, y: mr.y }))
    // A layout change: Column.
    await step(() => chooseLayout(page, 'Column'))

    for (let i = docs.length - 2; i >= 0; i--) {
      await undoButton(page).click()
      await expect.poll(async () => (await probeState(page)).undoDepth).toBe(i)
      expect(await probeDoc(page), `undo to step ${i}`).toEqual(docs[i])
    }
    for (let i = 1; i < docs.length; i++) {
      await redoButton(page).click()
      await expect.poll(async () => (await probeState(page)).undoDepth).toBe(i)
      expect(await probeDoc(page), `redo to step ${i}`).toEqual(docs[i])
    }
    expect(o.errors).toEqual([])
  })
})

test.describe('Y49: in a layout frame a caption sits square to its picture', () => {
  type Side = 'bottom' | 'top' | 'right' | 'left'
  const overlap = (p: { left: number; right: number; top: number; bottom: number }, q: typeof p) =>
    Math.max(0, Math.min(p.right, q.right) - Math.max(p.left, q.left)) * Math.max(0, Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top))

  /** Picture and caption as stored, and the slot the frame gives them. */
  const pair = (doc: LayoutStoredBoard, photo = 'photo', cap = 'cap') => {
    const p = objOf(doc, photo)
    const c = objOf(doc, cap)
    return { p, c, pw: imageWidth(p), ph: imageHeight(p) }
  }

  for (const layout of ['masonry', 'column'] as const) {
    for (const side of ['bottom', 'top', 'right', 'left'] as Side[]) {
      test(`${layout}, a ${side} caption snapped near each end of the edge: square to its picture, inside its place, over nothing; arranging twice changes nothing`, async ({ page }) => {
        for (const position of [0.08, 0.92]) {
          const width = layout === 'masonry' ? 452 : 320
          const f = frameRec('f', 100, 80, width, 900, { layout, ...(layout === 'masonry' && { columns: 3 }) })
          const col = (n: number) => (layout === 'masonry' ? { column: n } : {})
          const o = await openBoard(page, [f], [
            imageRec('first', 0, 0, { frameId: 'f', assetId: 'a-short', ...col(0) }),
            imageRec('photo', 0, 0, { frameId: 'f', assetId: 'a-sq', ...col(0) }),
            textRec('cap', 0, 0, 'Frame from the video', { frameId: 'f', captionOf: 'photo', captionSide: side, captionPosition: position, width: 220, fontSize: 14 }),
            imageRec('next', 0, 0, { frameId: 'f', assetId: 'a-short', ...col(0) }),
            ...(layout === 'masonry' ? [imageRec('adjacent', 0, 0, { frameId: 'f', assetId: 'a-tall', column: 1 })] : []),
          ])
          const d = await probeDoc(page)
          const { p, c, pw } = pair(d)
          const slot = layout === 'masonry' ? columnWidth(width, 3) : width - 2 * LAYOUT_PAD
          const slotLeft = 100 + LAYOUT_PAD
          const gap = captionGap(14)
          const capCard = (await probeCardRect(page, 'cap'))!
          const photoCard = (await probeCardRect(page, 'photo'))!
          // Point 1: square to the picture.
          if (side === 'bottom' || side === 'top') {
            expect(c.left).toBeCloseTo(p.left, 1)
            expect(c.width!).toBeCloseTo(pw, 0)
            if (side === 'bottom') expect(capCard.top - photoCard.bottom).toBeCloseTo(gap, 0)
            else expect(photoCard.top - capCard.bottom).toBeCloseTo(gap, 0)
          } else {
            expect(c.top).toBeCloseTo(p.top, 1)
            if (side === 'right') expect(capCard.left - photoCard.right).toBeCloseTo(gap, 0)
            else expect(photoCard.left - capCard.right).toBeCloseTo(gap, 0)
          }
          // Point 2: the snapped place stays stored.
          expect(c.captionPosition).toBe(position)
          // Point 3: one place, never wider than it, and over nothing.
          const pairLeft = Math.min(photoCard.left, capCard.left)
          const pairRight = Math.max(photoCard.right, capCard.right)
          const slotPage = o.at(slotLeft, 0).x
          expect(pairLeft).toBeGreaterThanOrEqual(slotPage - 0.5)
          expect(pairRight).toBeLessThanOrEqual(slotPage + slot + 0.5)
          for (const other of ['first', 'next', ...(layout === 'masonry' ? ['adjacent'] : [])]) {
            const r = (await probeCardRect(page, other))!
            expect(overlap(capCard, r), `${position} ${other}`).toBe(0)
            expect(overlap(photoCard, r), `${position} ${other}`).toBe(0)
          }
          const next = (await probeCardRect(page, 'next'))!
          expect(next.top - Math.max(photoCard.bottom, capCard.bottom)).toBeCloseTo(LAYOUT_GAP, 0)
          // Point 6: arranging twice changes nothing.
          await commitStep(page)
          expect(await probeDoc(page)).toEqual(d)
          expect((await probeState(page)).undoDepth).toBe(0)
          expect(o.errors).toEqual([])
        }
      })
    }

    test(`${layout}: a caption beside a picture and taller than it makes the place as tall as the caption`, async ({ page }) => {
      for (const side of ['right', 'left'] as const) {
        const width = layout === 'masonry' ? 452 : 320
        const f = frameRec('f', 100, 80, width, 900, { layout, ...(layout === 'masonry' && { columns: 3 }) })
        const col = (n: number) => (layout === 'masonry' ? { column: n } : {})
        const o = await openBoard(page, [f], [
          imageRec('first', 0, 0, { frameId: 'f', assetId: 'a-short', ...col(0) }),
          imageRec('photo', 0, 0, { frameId: 'f', assetId: 'a-short', ...col(0) }),
          textRec('cap', 0, 0, 'A caption of many words that runs down well past the bottom of its short picture', { frameId: 'f', captionOf: 'photo', captionSide: side, captionPosition: 0.5, width: 120, fontSize: 14 }),
          imageRec('next', 0, 0, { frameId: 'f', assetId: 'a-short', ...col(0) }),
        ])
        const d = await probeDoc(page)
        const { p, c } = pair(d)
        expect(c.top).toBeCloseTo(p.top, 1)
        const capCard = (await probeCardRect(page, 'cap'))!
        const photoCard = (await probeCardRect(page, 'photo'))!
        const first = (await probeCardRect(page, 'first'))!
        const next = (await probeCardRect(page, 'next'))!
        expect(capCard.height).toBeGreaterThan(photoCard.height + 10)
        expect(capCard.top).toBeGreaterThanOrEqual(first.bottom + LAYOUT_GAP - 0.5) // nothing of the pair lies over the card above
        expect(next.top - capCard.bottom).toBeCloseTo(LAYOUT_GAP, 0) // the next card starts under the taller of the two
        await commitStep(page)
        expect(await probeDoc(page)).toEqual(d)
        expect(o.errors).toEqual([])
      }
    })
  }

  /** Where a caption snapped at `position` along `side` puts its middle, by the picture as stored. */
  const snappedMiddle = (doc: LayoutStoredBoard, side: Side, position: number) => {
    const { p, pw, ph } = pair(doc)
    return side === 'bottom' || side === 'top' ? p.left + position * pw : p.top + position * ph
  }
  const middleOf = async (page: Page, o: Opened, side: Side) => {
    const r = (await probeCardRect(page, 'cap'))!
    const origin = o.at(0, 0)
    return side === 'bottom' || side === 'top' ? (r.left + r.right) / 2 - origin.x : (r.top + r.bottom) / 2 - origin.y
  }

  for (const layout of ['masonry', 'column'] as const) {
    test(`${layout}: when the picture leaves (dragged out, frame deleted, layout off) the caption goes back to its snapped place in the same step, and comes back square`, async ({ page }) => {
      for (const side of ['bottom', 'right'] as const) {
        const width = layout === 'masonry' ? 452 : 320
        const f = frameRec('f', 100, 80, width, 700, { layout, ...(layout === 'masonry' && { columns: 3 }) })
        const col = (n: number) => (layout === 'masonry' ? { column: n } : {})
        const o = await openBoard(page, [f], [
          imageRec('photo', 0, 0, { frameId: 'f', assetId: 'a-sq', ...col(0) }),
          textRec('cap', 0, 0, 'Off to one end', { frameId: 'f', captionOf: 'photo', captionSide: side, captionPosition: 0.85, width: 90, fontSize: 14 }),
          imageRec('next', 0, 0, { frameId: 'f', assetId: 'a-short', ...col(0) }),
        ])
        const square = await probeDoc(page)
        const ways: Array<[string, () => Promise<void>]> = [
          ['dragged out', () => dragCard(page, o, 'photo', { x: 800, y: 300 })],
          ['frame deleted', async () => {
            await row(page, 'f').click()
            await page.keyboard.press('Delete')
          }],
          ['layout off', async () => {
            await row(page, 'f').click()
            await chooseLayout(page, 'Freeform')
          }],
        ]
        for (const [how, leave] of ways) {
          await leave()
          await expect.poll(async () => (await probeState(page)).undoDepth, how).toBe(1)
          const after = await probeDoc(page)
          expect(objOf(after, 'cap').captionPosition, how).toBe(0.85)
          expect(await middleOf(page, o, side), `${side} ${how}`).toBeCloseTo(snappedMiddle(after, side, 0.85), 0)
          // Arranging again changes nothing out here either.
          await commitStep(page)
          expect(await probeDoc(page), how).toEqual(after)
          // Undo: back in the frame, square again, exactly as before.
          await undoButton(page).click()
          await expect.poll(async () => (await probeState(page)).undoDepth, how).toBe(0)
          expect(await probeDoc(page), how).toEqual(square)
        }
        expect(o.errors).toEqual([])
      }
    })
  }
})

test.describe('Y49.7: while a caption is dragged to a picture in a layout frame, the outline is drawn square to it', () => {
  type Snap = { side: 'under' | 'top' | 'left' | 'right'; imageId: string; position?: number; bounds: { left: number; top: number; right: number; bottom: number }; box: { left: number; top: number; right: number; bottom: number }; size: { fontSize: number } }
  const heldSnap = (page: Page) => page.evaluate(() => (window.__layoutProbe.feedback() as unknown as { snap: Snap | null }).snap)
  /** Where the dragged text's middle goes for each side: near one end of that edge, as a person drops a caption. */
  const target = (side: Snap['side'], p: { left: number; top: number; right: number; bottom: number }, t: { width: number; height: number }) => {
    const w = p.right - p.left
    const h = p.bottom - p.top
    switch (side) {
      case 'right': return { x: p.right + 6 + t.width / 2, y: p.top + 0.8 * h }
      case 'left': return { x: p.left - 6 - t.width / 2, y: p.top + 0.8 * h }
      case 'under': return { x: p.left + 0.2 * w, y: p.bottom + 6 + t.height / 2 }
      case 'top': return { x: p.left + 0.8 * w, y: p.top - 6 - t.height / 2 }
    }
  }

  for (const layout of ['masonry', 'column', 'freeform'] as const) {
    test(`${layout}: a loose text and an attached caption held at each side of a picture`, async ({ page }) => {
      const sides = ['right', 'left', 'under', 'top'] as const
      for (const [dragged, side] of [...sides.map((s) => ['loose', s] as const), ['cap', 'right'] as const]) {
        const width = layout === 'masonry' ? 452 : layout === 'column' ? 320 : 600
        const f = frameRec('f', 300, 220, width, 700, layout === 'freeform' ? {} : { layout, ...(layout === 'masonry' && { columns: 3 }) })
        const o = await openBoard(page, [f], [
          imageRec('photo', 316, 236, { frameId: 'f', assetId: 'a-sq', ...(layout === 'masonry' && { column: 0 }) }),
          ...(dragged === 'cap' ? [textRec('cap', 0, 0, 'Frame from the video', { frameId: 'f', captionOf: 'photo', width: 120, fontSize: 14 })] : []),
          textRec('loose', 40, 120, 'Night prints', { width: 120, fontSize: 14 }),
        ])
        const origin = o.at(0, 0)
        const photo = (await probeCardRect(page, 'photo'))!
        const text = (await probeCardRect(page, dragged))!
        const to = target(side, photo, text)
        const from = { x: (text.left + text.right) / 2, y: (text.top + text.bottom) / 2 }
        await drag(page, from, to, { hold: true, steps: 12 })
        await expect.poll(async () => (await heldSnap(page))?.side, `${dragged} ${side}`).toBe(side)
        const snap = (await heldSnap(page))!
        expect(snap.imageId).toBe('photo')
        const b = snap.bounds
        // The picture as drawn, in scene units.
        expect(b.left).toBeCloseTo(photo.left - origin.x, 0)
        expect(b.top).toBeCloseTo(photo.top - origin.y, 0)
        const gap = captionGap(snap.size.fontSize)
        const box = snap.box
        const position = snap.position!
        expect(Math.abs(position - 0.5), `${dragged} ${side}: near one end`).toBeGreaterThan(0.2)
        if (layout === 'freeform') {
          // As before: at the place along the edge.
          if (side === 'right' || side === 'left') expect((box.top + box.bottom) / 2).toBeCloseTo(b.top + position * (b.bottom - b.top), 0)
          else expect((box.left + box.right) / 2).toBeCloseTo(b.left + position * (b.right - b.left), 0)
        } else if (side === 'right' || side === 'left') {
          // Square: level with the picture's top, against the side it takes.
          expect(box.top, `${dragged} ${side}`).toBeCloseTo(b.top, 1)
          if (side === 'right') expect(box.left).toBeCloseTo(b.right + gap, 1)
          else expect(box.right).toBeCloseTo(b.left - gap, 1)
        } else {
          // Square: the picture's width, lined up with it.
          expect(box.left, `${dragged} ${side}`).toBeCloseTo(b.left, 1)
          expect(box.right, `${dragged} ${side}`).toBeCloseTo(b.right, 1)
          if (side === 'under') expect(box.top).toBeCloseTo(b.bottom + gap, 1)
          else expect(box.bottom).toBeCloseTo(b.top - gap, 1)
        }
        // On release the place along the edge is stored (Y49 point 5).
        await page.mouse.up()
        await expect.poll(async () => objOf(await probeDoc(page), dragged).captionOf).toBe('photo')
        const stored = objOf(await probeDoc(page), dragged)
        expect(stored.captionPosition).toBeCloseTo(position, 3)
        expect(stored.captionSide ?? 'under').toBe(side === 'under' ? 'under' : side)
        expect(o.errors).toEqual([])
      }
    })
  }
})
