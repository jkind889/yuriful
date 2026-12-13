/**
 * Real-browser rule tests for Step 8c-3: making room while you drag
 * (docs/agent-canvas-slice-8-plan.md, rules D1 to D10, Y32, Y34 to Y38, F4).
 * Written before the implementation.
 *
 * Reads the cards' live drawn boxes from the canvas objects (`boxOf` via the test probe) and
 * confirms the DOM scene layer renders at the same places (`cardRect`), never relying on new
 * app seams.
 */
import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import type { FeedbackSnapshot } from '../src/editor/feedbackLayer.ts'
import {
  LAYOUT_GAP,
  LAYOUT_PAD,
  columnWidth,
  fitTilted,
} from '../src/model/frameLayout.ts'
import type { FrameLayout } from '../src/model/frameLayout.ts'
import type { CanvasPrefs } from '../src/model/prefs.ts'
import { canvasBox, fileDrag } from './feel-helpers.ts'
import {
  waitAutosaveQuiet,
  drag,
  openApp,
  openBlank,
  quickBoardSaves,
  redoButton,
  sceneToPage,
  seedRaw,
  snapshotIdb,
  undoButton,
  withoutSizes,
} from './helpers.ts'
import type { SeedAsset, StoredBoard, StoredFrame, StoredObject, View } from './helpers.ts'

test.beforeEach(quickBoardSaves)

// ---- Local types & probe (copied from e2e/frameLayout.spec.ts, no edits there) --------------

type LayoutStoredFrame = StoredFrame & { layout?: FrameLayout; columns?: number }
type LayoutStoredObject = StoredObject & { span?: 2; column?: number }
type LayoutStoredBoard = Omit<StoredBoard, 'frames' | 'objects'> & {
  frames?: LayoutStoredFrame[]
  objects: LayoutStoredObject[]
}

interface SceneBox {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

interface ProxyGeometry {
  left: number
  top: number
  width: number
  height: number
  scaleX: number
  scaleY: number
  angle: number
}

interface DragLayoutProbe {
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
  proxy: (id: string) => ProxyGeometry | null
  box: (id: string) => Promise<SceneBox | null>
  cardRect: (id: string) => SceneBox | null
  wrappedLines: (id: string) => number | null
  feedback: () => FeedbackSnapshot
  livePicture: (frameId: string) => Promise<string>
}

declare global {
  interface Window {
    __dragLayoutProbe: DragLayoutProbe
  }
}

async function installProbe(page: Page) {
  await page.addInitScript(() => {
    type FabricObj = ProxyGeometry & {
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
        getObjects: () => FabricObj[]
        upperCanvasEl: HTMLCanvasElement
      }
      getState: () => { editingText: boolean; cropping: boolean; readOnly: string | null }
      getFeedbackSnapshot: () => FeedbackSnapshot
      renderLivePicture: (frameId: string, withPending: boolean, width: number) => Promise<{ blob: Blob }>
    }
    type Tools = { idOf: (o: unknown) => string | undefined }
    ;(window as unknown as { __yurifulOnEditorInit?: (ed: ProbeEditor, tools: Tools) => void }).__yurifulOnEditorInit = (
      ed,
      { idOf },
    ) => {
      const frameArrangePath = '/src/editor/frameArrange.ts'
      const boxOfReady = (
        import(/* @vite-ignore */ frameArrangePath) as Promise<{
          boxOf: (o: unknown) => { left: number; top: number; right: number; bottom: number }
        }>
      ).then((m) => m.boxOf)
      window.__dragLayoutProbe = {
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
          const o = ed.canvas.getObjects().find((x) => idOf(x) === id)
          return o ? { left: o.left, top: o.top, width: o.width, height: o.height, scaleX: o.scaleX, scaleY: o.scaleY, angle: o.angle } : null
        },
        box: async (id) => {
          const o = ed.canvas.getObjects().find((x) => idOf(x) === id)
          if (!o) return null
          const b = (await boxOfReady)(o)
          return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.right - b.left, height: b.bottom - b.top }
        },
        cardRect: (id) => {
          const el = document.querySelector('.scene-objects [data-id="' + id + '"]')
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        },
        wrappedLines: (id) => {
          const el = document.querySelector('.scene-objects [data-id="' + id + '"]')
          if (!el) return null
          const tops = new Set<number>()
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          const range = document.createRange()
          let node: Node | null
          while ((node = walker.nextNode())) {
            if (!node.textContent || !node.textContent.trim()) continue
            range.selectNodeContents(node)
            for (const rect of range.getClientRects()) {
              if (rect.width > 0 && rect.height > 0) tops.add(Math.round(rect.top / 2) * 2)
            }
          }
          return tops.size
        },
        feedback: () => ed.getFeedbackSnapshot(),
        livePicture: async (frameId) => {
          const frame = ed.getDoc().frames!.find((x) => x.id === frameId)!
          const picture = await ed.renderLivePicture(frameId, false, frame.width)
          return await new Promise<string>((resolve) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result))
            reader.readAsDataURL(picture.blob)
          })
        },
      }
    }
  })
}

// ---- Fixtures & helpers (adapted from e2e/frameLayout.spec.ts) ------------------------------

const UNIT: View = { zoom: 1, panX: 0, panY: 0 }
const PIC_WIDE: SeedAsset = { id: 'a-wide', name: 'wide.png', width: 200, height: 100, seed: 1, pattern: 'quadrants' }
const PIC_TALL: SeedAsset = { id: 'a-tall', name: 'tall.png', width: 200, height: 300, seed: 2, pattern: 'quadrants' }
const PIC_SHORT: SeedAsset = { id: 'a-short', name: 'short.png', width: 200, height: 60, seed: 3, pattern: 'quadrants' }
const PIC_SQ: SeedAsset = { id: 'a-sq', name: 'sq.png', width: 120, height: 120, seed: 4, pattern: 'quadrants' }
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
  fontSize: 18,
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
  opts: { view?: View; assets?: SeedAsset[]; prefs?: Partial<CanvasPrefs>; viewportSize?: { width: number; height: number } } = {},
): Promise<Opened> {
  if (opts.viewportSize) await page.setViewportSize(opts.viewportSize)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const view = opts.view ?? UNIT
  const version = objects.some((o) => (o as { height?: unknown; blocks?: unknown; surface?: unknown }).height !== undefined) ? 3 : 2
  await openBlank(page)
  await seedRaw(page, version, { version, title: 'Drag preview', frames, objects, viewport: view }, opts.assets ?? DEFAULT_ASSETS)
  if (opts.prefs) {
    await page.evaluate((value) => localStorage.setItem('yuriful.prefs.v1', JSON.stringify(value)), opts.prefs)
  } else {
    await page.evaluate(() => localStorage.removeItem('yuriful.prefs.v1'))
  }
  await installProbe(page)
  await openApp(page)
  return { errors, at: await sceneToPage(page, view) }
}

const probeDoc = (page: Page) => page.evaluate(() => window.__dragLayoutProbe.doc())
const probeState = (page: Page) => page.evaluate(() => window.__dragLayoutProbe.state())
const probeControls = (page: Page) => page.evaluate(() => window.__dragLayoutProbe.controls())
const probeProxy = (page: Page, id: string) => page.evaluate((id) => window.__dragLayoutProbe.proxy(id), id)
const probeBox = async (page: Page, id: string): Promise<SceneBox> => {
  const b = await page.evaluate((id) => window.__dragLayoutProbe.box(id), id)
  if (!b) throw new Error(`no box for ${id}`)
  return b
}
const probeCardRect = (page: Page, id: string) => page.evaluate((id) => window.__dragLayoutProbe.cardRect(id), id)
const probeWrappedLines = (page: Page, id: string) => page.evaluate((id) => window.__dragLayoutProbe.wrappedLines(id), id)
const probeFeedback = (page: Page) => page.evaluate(() => window.__dragLayoutProbe.feedback())
const probeLivePicture = (page: Page, frameId: string) => page.evaluate((id) => window.__dragLayoutProbe.livePicture(id), frameId)

const layersList = (page: Page) => page.getByRole('listbox', { name: 'Layers', exact: true })
const row = (page: Page, id: string) => layersList(page).locator(`[data-layer-id="${id}"]`)

const labelOf = (o: Opened, f: { left: number; top: number }) => {
  const c = o.at(f.left, f.top)
  return { x: c.x + 12, y: c.y - 14 }
}

const objOf = (doc: LayoutStoredBoard, id: string): LayoutStoredObject => {
  const found = doc.objects.find((o) => o.id === id)
  if (!found) throw new Error(`no object ${id}`)
  return found
}

const membersOf = (doc: LayoutStoredBoard, frameId: string): LayoutStoredObject[] =>
  doc.objects.filter((o) => o.frameId === frameId && !o.captionOf)

/** Waits two animation frames so Fabric's `requestRenderAll` and DomScene's `before:render` have run. */
async function afterFrame(page: Page) {
  await page.evaluate(async () => {
    await new Promise<number>((resolve) => requestAnimationFrame(resolve))
    await new Promise<number>((resolve) => requestAnimationFrame(resolve))
  })
}

async function readBoxes(page: Page, ids: readonly string[]): Promise<Record<string, SceneBox>> {
  await afterFrame(page)
  const out: Record<string, SceneBox> = {}
  for (const id of ids) out[id] = await probeBox(page, id)
  return out
}

function expectSameBox(actual: SceneBox, expected: SceneBox, label: string, tol = 0.6) {
  expect(Math.abs(actual.left - expected.left), `${label}.left (${actual.left} vs ${expected.left})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.top - expected.top), `${label}.top (${actual.top} vs ${expected.top})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.width - expected.width), `${label}.width (${actual.width} vs ${expected.width})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.height - expected.height), `${label}.height (${actual.height} vs ${expected.height})`).toBeLessThanOrEqual(tol)
}

function expectSameBoxes(actual: Record<string, SceneBox>, expected: Record<string, SceneBox>, label: string, tol = 0.6) {
  for (const id of Object.keys(expected)) {
    expectSameBox(actual[id]!, expected[id]!, `${label}[${id}]`, tol)
  }
}

/** Confirms the DOM card on screen sits at the live canvas box projected through the live viewport. */
async function expectDomMatchesBox(page: Page, id: string, tol = 1.5) {
  await afterFrame(page)
  const box = await probeBox(page, id)
  const card = await probeCardRect(page, id)
  expect(card, `DOM card for ${id}`).not.toBeNull()
  const vp = (await probeState(page)).viewport
  const host = await canvasBox(page)
  const screenLeft = host.x + box.left * vp.zoom + vp.panX
  const screenTop = host.y + box.top * vp.zoom + vp.panY
  expect(Math.abs(card!.left - screenLeft), `${id} DOM left`).toBeLessThanOrEqual(tol)
  expect(Math.abs(card!.top - screenTop), `${id} DOM top`).toBeLessThanOrEqual(tol)
}

/** Picks up a card by its live centre and drags it to scene `(to.x, to.y)` in steps, optionally holding. */
async function dragCard(
  page: Page,
  o: Opened,
  id: string,
  to: { x: number; y: number },
  opts: { hold?: boolean; steps?: number } = {},
) {
  const b = await probeBox(page, id)
  const from = o.at((b.left + b.right) / 2, (b.top + b.bottom) / 2)
  await drag(page, from, o.at(to.x, to.y), { steps: opts.steps ?? 10, hold: opts.hold })
  await afterFrame(page)
}

/** Converts a scene point to page coordinates using the LIVE viewport (after zoom or pan). */
async function liveAt(page: Page, x: number, y: number) {
  const vp = (await probeState(page)).viewport
  const host = await canvasBox(page)
  return { x: host.x + x * vp.zoom + vp.panX, y: host.y + y * vp.zoom + vp.panY }
}

// =================================================================================================
// D2 & D5: Column, Grid, Masonry — picture and note, later, earlier, and to another column
// =================================================================================================

test.describe('D2, D5: making room in Column, Grid and Masonry; no other card moves at release', () => {
  test('D2, D5: Column — dragging a picture and a note later and earlier opens the exact place while held and no other card moves at release', { tag: '@smoke' }, async ({ page }) => {
    // 1. Pictures in a Column frame: move earlier -> later and later -> earlier.
    const fPics = frameRec('f1', 100, 60, 300, 620, { layout: 'column' })
    const o1 = await openBoard(
      page,
      [fPics],
      [
        imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('p2', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('p3', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('p4', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )

    const initPics = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    const midX = fPics.left + fPics.width / 2

    // Move p1 LATER (between p3 and p4: pointer in lower half of p3).
    await dragCard(page, o1, 'p1', { x: midX, y: initPics.p3!.top + initPics.p3!.height * 0.78 }, { hold: true })
    const heldLater = await readBoxes(page, ['p2', 'p3', 'p4'])
    expect(heldLater.p2!.top).toBeCloseTo(fPics.top + LAYOUT_PAD, 0)
    expect(Math.abs(heldLater.p2!.top - initPics.p2!.top)).toBeGreaterThan(20)
    await expectDomMatchesBox(page, 'p2')
    await expectDomMatchesBox(page, 'p3')

    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const afterLater = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    expectSameBoxes(afterLater, heldLater, 'Column pic later D5')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['p2', 'p3', 'p1', 'p4'])
    expect(afterLater.p1!.top - afterLater.p3!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    expect(afterLater.p4!.top - afterLater.p1!.bottom).toBeCloseTo(LAYOUT_GAP, 0)

    // Move p4 EARLIER (between p2 and p3: pointer in upper half of p3).
    await dragCard(page, o1, 'p4', { x: midX, y: afterLater.p3!.top + 15 }, { hold: true })
    const heldEarlier = await readBoxes(page, ['p2', 'p3', 'p1'])
    expect(heldEarlier.p3!.top).toBeGreaterThan(afterLater.p3!.top + 20)
    await expectDomMatchesBox(page, 'p3')

    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(2)
    const afterEarlier = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    expectSameBoxes(afterEarlier, heldEarlier, 'Column pic earlier D5')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['p2', 'p4', 'p3', 'p1'])
    expect(o1.errors).toEqual([])

    // 2. Notes in a Column frame: move later and earlier.
    const fNotes = frameRec('fn', 100, 60, 300, 620, { layout: 'column' })
    const o2 = await openBoard(
      page,
      [fNotes],
      [
        textRec('n1', 0, 0, 'First note with two lines\nof studio thoughts', { frameId: 'fn' }),
        textRec('n2', 0, 0, 'Second short note', { frameId: 'fn' }),
        textRec('n3', 0, 0, 'Third note\nwith more words\nto stand taller', { frameId: 'fn' }),
        textRec('n4', 0, 0, 'Fourth note', { frameId: 'fn' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )

    const initNotes = await readBoxes(page, ['n1', 'n2', 'n3', 'n4'])
    // Move n1 later (between n2 and n3).
    await dragCard(page, o2, 'n1', { x: midX, y: initNotes.n2!.top + initNotes.n2!.height * 0.8 }, { hold: true })
    expect((await probeFeedback(page)).snap).toBeNull()
    const heldNoteLater = await readBoxes(page, ['n2', 'n3', 'n4'])
    expect(heldNoteLater.n2!.top).toBeCloseTo(fNotes.top + LAYOUT_PAD, 0)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const afterNoteLater = await readBoxes(page, ['n1', 'n2', 'n3', 'n4'])
    expectSameBoxes(afterNoteLater, heldNoteLater, 'Column note later D5')
    expect(membersOf(await probeDoc(page), 'fn').map((m) => m.id)).toEqual(['n2', 'n1', 'n3', 'n4'])

    // Move n4 earlier (between n2 and n1: upper half of n1).
    await dragCard(page, o2, 'n4', { x: midX, y: afterNoteLater.n1!.top + 10 }, { hold: true })
    const heldNoteEarlier = await readBoxes(page, ['n2', 'n1', 'n3'])
    expect(heldNoteEarlier.n1!.top).toBeGreaterThan(afterNoteLater.n1!.top + 10)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(2)
    const afterNoteEarlier = await readBoxes(page, ['n1', 'n2', 'n3', 'n4'])
    expectSameBoxes(afterNoteEarlier, heldNoteEarlier, 'Column note earlier D5')
    expect(membersOf(await probeDoc(page), 'fn').map((m) => m.id)).toEqual(['n2', 'n4', 'n1', 'n3'])
    expect(o2.errors).toEqual([])
  })

  test('D2, D5: Grid — dragging a picture and a note later and earlier opens the exact place while held and no other card moves at release', async ({ page }) => {
    // 506 wide -> 3 square cols of 150.
    const f = frameRec('fg', 80, 60, 506, 520, { layout: 'grid', columns: 3 })

    // 1. Pictures in Grid.
    const o1 = await openBoard(
      page,
      [f],
      [
        imageRec('g1', 0, 0, { frameId: 'fg', assetId: 'a-sq' }),
        imageRec('g2', 0, 0, { frameId: 'fg', assetId: 'a-wide' }),
        imageRec('g3', 0, 0, { frameId: 'fg', assetId: 'a-tall' }),
        imageRec('g4', 0, 0, { frameId: 'fg', assetId: 'a-short' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['g1', 'g2', 'g3', 'g4'])

    // Move g1 later (between g2 and g3: right half of g2 -> order [g2, g1, g3, g4]).
    await dragCard(page, o1, 'g1', { x: init.g2!.left + init.g2!.width * 0.8, y: init.g2!.top + init.g2!.height / 2 }, { hold: true })
    const heldLater = await readBoxes(page, ['g2', 'g3', 'g4'])
    expect(heldLater.g2!.left).toBeCloseTo(f.left + LAYOUT_PAD, 0) // g2 moved into col 0
    await expectDomMatchesBox(page, 'g2')
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const afterLater = await readBoxes(page, ['g1', 'g2', 'g3', 'g4'])
    expectSameBoxes(afterLater, heldLater, 'Grid pic later D5')
    expect(membersOf(await probeDoc(page), 'fg').map((m) => m.id)).toEqual(['g2', 'g1', 'g3', 'g4'])

    // Move g4 earlier (before g2: left half of g2 -> order [g4, g2, g1, g3]).
    await dragCard(page, o1, 'g4', { x: afterLater.g2!.left + 20, y: afterLater.g2!.top + afterLater.g2!.height / 2 }, { hold: true })
    const heldEarlier = await readBoxes(page, ['g2', 'g1', 'g3'])
    expect(heldEarlier.g2!.left).toBeGreaterThan(afterLater.g2!.left + 100)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(2)
    const afterEarlier = await readBoxes(page, ['g1', 'g2', 'g3', 'g4'])
    expectSameBoxes(afterEarlier, heldEarlier, 'Grid pic earlier D5')
    expect(membersOf(await probeDoc(page), 'fg').map((m) => m.id)).toEqual(['g4', 'g2', 'g1', 'g3'])
    expect(o1.errors).toEqual([])

    // 2. Notes in Grid (including a tall note that stretches its row!).
    const o2 = await openBoard(
      page,
      [f],
      [
        textRec('n1', 0, 0, 'Short note one', { frameId: 'fg' }),
        textRec('n2', 0, 0, 'A much taller note that wraps across many lines in its square grid column to stretch the row height cleanly', { frameId: 'fg' }),
        textRec('n3', 0, 0, 'Short note three', { frameId: 'fg' }),
        textRec('n4', 0, 0, 'Row two note four', { frameId: 'fg' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const nInit = await readBoxes(page, ['n1', 'n2', 'n3', 'n4'])
    // Move n1 later (right half of n3 -> [n2, n3, n1, n4]).
    await dragCard(page, o2, 'n1', { x: nInit.n3!.left + nInit.n3!.width * 0.8, y: nInit.n3!.top + nInit.n3!.height / 2 }, { hold: true })
    const nHeldLater = await readBoxes(page, ['n2', 'n3', 'n4'])
    expect(nHeldLater.n2!.left).toBeCloseTo(f.left + LAYOUT_PAD, 0)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const nAfterLater = await readBoxes(page, ['n1', 'n2', 'n3', 'n4'])
    expectSameBoxes(nAfterLater, nHeldLater, 'Grid note later D5')
    expect(membersOf(await probeDoc(page), 'fg').map((m) => m.id)).toEqual(['n2', 'n3', 'n1', 'n4'])

    // Move n4 earlier (left half of n3 -> [n2, n4, n3, n1]).
    await dragCard(page, o2, 'n4', { x: nAfterLater.n3!.left + 20, y: nAfterLater.n3!.top + nAfterLater.n3!.height / 2 }, { hold: true })
    const nHeldEarlier = await readBoxes(page, ['n2', 'n3', 'n1'])
    expect(nHeldEarlier.n3!.left).toBeGreaterThan(nAfterLater.n3!.left + 100)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(2)
    const nAfterEarlier = await readBoxes(page, ['n1', 'n2', 'n3', 'n4'])
    expectSameBoxes(nAfterEarlier, nHeldEarlier, 'Grid note earlier D5')
    expect(membersOf(await probeDoc(page), 'fg').map((m) => m.id)).toEqual(['n2', 'n4', 'n3', 'n1'])
    expect(o2.errors).toEqual([])
  })

  test('D2, D5: Masonry — dragging a picture and a note later, earlier, and to another column opens the exact place while held and no other card moves at release', async ({ page }) => {
    // 452 wide -> 3 cols of 132.
    const f = frameRec('fm', 80, 60, 452, 620, { layout: 'masonry', columns: 3 })
    const colW = columnWidth(f.width, 3)
    const colCenterX = (c: number) => f.left + LAYOUT_PAD + c * (colW + LAYOUT_GAP) + colW / 2

    // 1. Pictures in Masonry.
    const o1 = await openBoard(
      page,
      [f],
      [
        imageRec('m0a', 0, 0, { frameId: 'fm', assetId: 'a-sq', column: 0 }),
        imageRec('m0b', 0, 0, { frameId: 'fm', assetId: 'a-wide', column: 0 }),
        imageRec('m0c', 0, 0, { frameId: 'fm', assetId: 'a-short', column: 0 }),
        imageRec('m1a', 0, 0, { frameId: 'fm', assetId: 'a-wide', column: 1 }),
        imageRec('m1b', 0, 0, { frameId: 'fm', assetId: 'a-sq', column: 1 }),
        imageRec('m2a', 0, 0, { frameId: 'fm', assetId: 'a-wide', column: 2 }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['m0a', 'm0b', 'm0c', 'm1a', 'm1b', 'm2a'])

    // (a) Move later in same column: m0a between m0b and m0c.
    await dragCard(page, o1, 'm0a', { x: colCenterX(0), y: init.m0b!.top + init.m0b!.height * 0.8 }, { hold: true })
    const heldLater = await readBoxes(page, ['m0b', 'm0c', 'm1a', 'm1b', 'm2a'])
    expect(heldLater.m0b!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expectSameBox(heldLater.m1a!, init.m1a!, 'col 1 untouched')
    expectSameBox(heldLater.m2a!, init.m2a!, 'col 2 untouched')
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const afterLater = await readBoxes(page, ['m0a', 'm0b', 'm0c', 'm1a', 'm1b', 'm2a'])
    expectSameBoxes(afterLater, heldLater, 'Masonry pic later D5')

    // (b) Move earlier in same column: m0c above m0b.
    await dragCard(page, o1, 'm0c', { x: colCenterX(0), y: afterLater.m0b!.top + 10 }, { hold: true })
    const heldEarlier = await readBoxes(page, ['m0b', 'm0a', 'm1a', 'm1b', 'm2a'])
    expect(heldEarlier.m0b!.top).toBeGreaterThan(afterLater.m0b!.top + 20)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(2)
    const afterEarlier = await readBoxes(page, ['m0a', 'm0b', 'm0c', 'm1a', 'm1b', 'm2a'])
    expectSameBoxes(afterEarlier, heldEarlier, 'Masonry pic earlier D5')

    // (c) Move to another column: m0a into column 1, between m1a and m1b.
    await dragCard(page, o1, 'm0a', { x: colCenterX(1), y: afterEarlier.m1a!.top + afterEarlier.m1a!.height * 0.8 }, { hold: true })
    const heldCross = await readBoxes(page, ['m0c', 'm0b', 'm1a', 'm1b', 'm2a'])
    expect(heldCross.m1b!.top).toBeGreaterThan(afterEarlier.m1b!.top + 80) // col 1 opened for m0a
    await expectDomMatchesBox(page, 'm1b')
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(3)
    const afterCross = await readBoxes(page, ['m0a', 'm0b', 'm0c', 'm1a', 'm1b', 'm2a'])
    expectSameBoxes(afterCross, heldCross, 'Masonry pic cross-col D5')
    expect(objOf(await probeDoc(page), 'm0a').column).toBe(1)
    expect(afterCross.m0a!.top - afterCross.m1a!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    expect(afterCross.m1b!.top - afterCross.m0a!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    expect(o1.errors).toEqual([])

    // 2. Notes in Masonry: move later in col 0 and across to col 1.
    const o2 = await openBoard(
      page,
      [f],
      [
        textRec('n0a', 0, 0, 'Column zero top note', { frameId: 'fm', column: 0 }),
        textRec('n0b', 0, 0, 'Column zero lower note with extra words', { frameId: 'fm', column: 0 }),
        textRec('n1a', 0, 0, 'Column one first', { frameId: 'fm', column: 1 }),
        textRec('n1b', 0, 0, 'Column one second', { frameId: 'fm', column: 1 }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const nInit = await readBoxes(page, ['n0a', 'n0b', 'n1a', 'n1b'])
    await dragCard(page, o2, 'n0a', { x: colCenterX(1), y: nInit.n1a!.top + nInit.n1a!.height * 0.8 }, { hold: true })
    const nHeldCross = await readBoxes(page, ['n0b', 'n1a', 'n1b'])
    expect(nHeldCross.n0b!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0) // col 0 closed up
    expect(nHeldCross.n1b!.top).toBeGreaterThan(nInit.n1b!.top + 15) // col 1 opened
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const nAfterCross = await readBoxes(page, ['n0a', 'n0b', 'n1a', 'n1b'])
    expectSameBoxes(nAfterCross, nHeldCross, 'Masonry note cross-col D5')
    expect(objOf(await probeDoc(page), 'n0a').column).toBe(1)
    expect(o2.errors).toEqual([])
  })
})

// =================================================================================================
// D2 across frames, loose card in, member out
// =================================================================================================

test.describe('D2, D5: across frames, loose card in, member dragged out', () => {
  test('D2, D5: dragging from one layout frame to another closes up the first, opens the second, and leaves a third untouched', async ({ page }) => {
    const f1 = frameRec('f1', 60, 80, 260, 480, { layout: 'column' })
    const f2 = frameRec('f2', 360, 80, 260, 480, { layout: 'column' })
    const f3 = frameRec('f3', 660, 80, 320, 480, { layout: 'grid', columns: 2 })
    const o = await openBoard(
      page,
      [f1, f2, f3],
      [
        imageRec('a1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('a2', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('a3', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('b1', 0, 0, { frameId: 'f2', assetId: 'a-wide' }),
        imageRec('b2', 0, 0, { frameId: 'f2', assetId: 'a-wide' }),
        imageRec('c1', 0, 0, { frameId: 'f3', assetId: 'a-sq' }),
        imageRec('c2', 0, 0, { frameId: 'f3', assetId: 'a-sq' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['a1', 'a2', 'a3', 'b1', 'b2', 'c1', 'c2'])

    // Drag a1 from f1 into f2 between b1 and b2 (lower half of b1).
    await dragCard(page, o, 'a1', { x: f2.left + f2.width / 2, y: init.b1!.top + init.b1!.height * 0.8 }, { hold: true })
    const held = await readBoxes(page, ['a2', 'a3', 'b1', 'b2', 'c1', 'c2'])

    // f1 closed up; f2 opened; f3 completely untouched!
    expect(held.a2!.top).toBeCloseTo(f1.top + LAYOUT_PAD, 0)
    expect(held.a3!.top - held.a2!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    expect(held.b2!.top).toBeGreaterThan(init.b2!.top + 80)
    expectSameBox(held.c1!, init.c1!, 'f3 c1 untouched while held')
    expectSameBox(held.c2!, init.c2!, 'f3 c2 untouched while held')

    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const after = await readBoxes(page, ['a1', 'a2', 'a3', 'b1', 'b2', 'c1', 'c2'])
    expectSameBoxes(after, held, 'cross-frame D5')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['a2', 'a3'])
    expect(membersOf(await probeDoc(page), 'f2').map((m) => m.id)).toEqual(['b1', 'a1', 'b2'])
    expect(o.errors).toEqual([])
  })

  test('D2, D5: loose card dragged into a layout frame opens the exact place; member dragged out to open canvas closes up its frame while held', async ({ page }) => {
    const f = frameRec('f1', 80, 80, 300, 520, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('a2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('loose', 540, 140, { assetId: 'a-wide', scaleX: 0.5, scaleY: 0.5 }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['a1', 'a2', 'loose'])

    // 1. Loose card dragged into f1 between a1 and a2.
    await dragCard(page, o, 'loose', { x: f.left + f.width / 2, y: init.a1!.top + init.a1!.height * 0.8 }, { hold: true })
    const heldIn = await readBoxes(page, ['a1', 'a2'])
    expectSameBox(heldIn.a1!, init.a1!, 'a1 stays above open slot')
    expect(heldIn.a2!.top).toBeGreaterThan(init.a2!.top + 100)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const afterIn = await readBoxes(page, ['a1', 'a2', 'loose'])
    expectSameBoxes(afterIn, heldIn, 'loose-in D5')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['a1', 'loose', 'a2'])

    // 2. Member a1 dragged out to open canvas: f1 closes up while held.
    await dragCard(page, o, 'a1', { x: 640, y: 240 }, { hold: true })
    const heldOut = await readBoxes(page, ['loose', 'a2'])
    expect(heldOut.loose!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expect(heldOut.a2!.top - heldOut.loose!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(2)
    const afterOut = await readBoxes(page, ['loose', 'a2'])
    expectSameBoxes(afterOut, heldOut, 'member-out D5')
    expect(objOf(await probeDoc(page), 'a1').frameId).toBeUndefined()
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// D2 + D4 + D5: wide note dragged into a narrower column
// =================================================================================================

test.describe('D2, D4, D5: note dragged into a narrower column', () => {
  test('D2, D4, D5: a wide note dragged into a narrower column opens a place matching its wrapped height after release while keeping its own width and lines in hand', async ({ page }) => {
    const f = frameRec('f1', 80, 60, 200, 600, { layout: 'column' }) // inside width = 168
    const longCopy = 'Warm grain across the whole sleeve with crisp ink along the spine and margin notes below.'
    const o = await openBoard(
      page,
      [f],
      [
        textRec('n1', 0, 0, 'Top card', { frameId: 'f1' }),
        textRec('n2', 0, 0, 'Bottom card', { frameId: 'f1' }),
        textRec('wideNote', 380, 140, longCopy, { width: 380, fontSize: 18 }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['n1', 'n2', 'wideNote'])
    const pickupLines = await probeWrappedLines(page, 'wideNote')
    expect(pickupLines).not.toBeNull()

    // Drag wideNote into f1 between n1 and n2 (lower half of n1).
    await dragCard(page, o, 'wideNote', { x: f.left + f.width / 2, y: init.n1!.top + init.n1!.height * 0.8 }, { hold: true })
    const held = await readBoxes(page, ['n1', 'n2', 'wideNote'])
    const heldLines = await probeWrappedLines(page, 'wideNote')

    // D4: while held, wideNote keeps its own width, height and wrapped lines!
    expect(held.wideNote!.width).toBeCloseTo(init.wideNote!.width, 0)
    expect(held.wideNote!.height).toBeCloseTo(init.wideNote!.height, 0)
    expect(heldLines).toBe(pickupLines)

    // D2: the open gap between n1 and n2 is taller than wideNote's wide in-hand height!
    const openGap = held.n2!.top - held.n1!.bottom - 2 * LAYOUT_GAP
    expect(openGap).toBeGreaterThan(init.wideNote!.height + 25)

    // Release: D5 — n1 and n2 do NOT move at all; wideNote wraps to 168px and fills the exact gap.
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const after = await readBoxes(page, ['n1', 'n2', 'wideNote'])
    const afterLines = await probeWrappedLines(page, 'wideNote')
    expectSameBox(after.n1!, held.n1!, 'n1 after release')
    expectSameBox(after.n2!, held.n2!, 'n2 after release')
    expect(after.wideNote!.width).toBeCloseTo(f.width - 2 * LAYOUT_PAD, 0)
    expect(after.wideNote!.height).toBeCloseTo(openGap, 0)
    expect(afterLines!).toBeGreaterThan(pickupLines!)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// D3: judged against arrangement as it stood when the drag began (L1, Y36)
// =================================================================================================

test.describe('D3: judged against the arrangement as it stood when the drag began', () => {
  test('D3: Column — holds still over own place and above next card middle; flips past middle and back; leaving reach closes up and returning restores', async ({ page }) => {
    // Tall (268x402, top 76..478) over Short (268x80.4, top 490..570.4, mid 530.2) over Tail (top 582.4..662.8).
    const f = frameRec('f1', 100, 60, 300, 680, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('tall', 0, 0, { frameId: 'f1', assetId: 'a-tall' }),
        imageRec('short', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('tail', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['tall', 'short', 'tail'])
    const midX = f.left + f.width / 2
    const shortMid = (init.short!.top + init.short!.bottom) / 2
    const startPt = o.at(midX, 200)

    await page.mouse.move(startPt.x, startPt.y)
    await page.mouse.down()

    // 1. Over own place at the start: every other card's box is as it stood.
    const ownPt = o.at(midX, 220)
    await page.mouse.move(ownPt.x, ownPt.y, { steps: 6 })
    expectSameBoxes(await readBoxes(page, ['short', 'tail']), { short: init.short!, tail: init.tail! }, 'over own place')

    // 2. Over upper half of 'short' (above shortMid, even though well past where 'short' would jump): still untouched!
    const aboveMid = o.at(midX, init.short!.top + 15)
    await page.mouse.move(aboveMid.x, aboveMid.y, { steps: 10 })
    expectSameBoxes(await readBoxes(page, ['short', 'tail']), { short: init.short!, tail: init.tail! }, 'above short middle')

    // 3. Past 'short' middle: 'short' jumps up to the top of the frame!
    const belowMid = o.at(midX, shortMid + 20)
    await page.mouse.move(belowMid.x, belowMid.y, { steps: 6 })
    const flipped = await readBoxes(page, ['short', 'tail'])
    expect(flipped.short!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expectSameBox(flipped.tail!, init.tail!, 'tail stays in slot 2')

    // 4. Back above 'short' pre-drag middle: back to initial boxes!
    await page.mouse.move(aboveMid.x, aboveMid.y, { steps: 6 })
    expectSameBoxes(await readBoxes(page, ['short', 'tail']), { short: init.short!, tail: init.tail! }, 'back above middle')

    // 5. Carry out past frame's reach: frame closes up!
    const outside = o.at(680, 260)
    await page.mouse.move(outside.x, outside.y, { steps: 10 })
    const closed = await readBoxes(page, ['short', 'tail'])
    expect(closed.short!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expect(closed.tail!.top - closed.short!.bottom).toBeCloseTo(LAYOUT_GAP, 0)

    // 6. Carry back over own place without letting go: drawn as it stood again!
    await page.mouse.move(ownPt.x, ownPt.y, { steps: 10 })
    expectSameBoxes(await readBoxes(page, ['short', 'tail']), { short: init.short!, tail: init.tail! }, 'returned from outside to own place')

    await page.mouse.up()
    await page.waitForTimeout(150)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// D4: dragged cards keep their own size, angle and words' wrapping until release (guard)
// =================================================================================================

test.describe('D4: dragged cards keep their own size, angle and wrapping until release', () => {
  test('D4: wide picture, wide note, and turned picture keep their own size, angle and wrapped lines while held over a narrow masonry column, then fit on release', async ({ page }) => {
    const f = frameRec('f1', 80, 60, 452, 540, { layout: 'masonry', columns: 3 }) // colW = 132
    const colW = columnWidth(f.width, 3)
    const col0X = f.left + LAYOUT_PAD + colW / 2
    const longText = 'A wide loose note with plenty of words so it wraps onto far more lines inside a narrow column.'
    const o = await openBoard(
      page,
      [f],
      [
        textRec('m0', 0, 0, 'Anchor note', { frameId: 'f1', column: 0 }),
        imageRec('widePic', 600, 80, { assetId: 'a-wide', scaleX: 1.5, scaleY: 1.5 }), // 300x150
        textRec('wideNote', 600, 280, longText, { width: 320, fontSize: 18 }),
        imageRec('turnedPic', 620, 440, { assetId: 'a-wide', scaleX: 1.2, scaleY: 1.2, angle: 25 }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )

    // 1. Wide picture over narrow masonry col 0.
    const wideProxy0 = (await probeProxy(page, 'widePic'))!
    const wideBox0 = await probeBox(page, 'widePic')
    await dragCard(page, o, 'widePic', { x: col0X, y: f.top + 40 }, { hold: true })
    const wideProxyHeld = (await probeProxy(page, 'widePic'))!
    const wideBoxHeld = await probeBox(page, 'widePic')
    expect(wideProxyHeld.scaleX).toBeCloseTo(wideProxy0.scaleX, 4)
    expect(wideProxyHeld.scaleY).toBeCloseTo(wideProxy0.scaleY, 4)
    expect(wideBoxHeld.width).toBeCloseTo(wideBox0.width, 0)
    expect(wideBoxHeld.height).toBeCloseTo(wideBox0.height, 0)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect((await probeBox(page, 'widePic')).width).toBeCloseTo(colW, 0)
    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)

    // 2. Wide note over narrow masonry col 0 (anchor is a note so no caption snap).
    const noteBox0 = await probeBox(page, 'wideNote')
    const noteLines0 = (await probeWrappedLines(page, 'wideNote'))!
    await dragCard(page, o, 'wideNote', { x: col0X, y: f.top + 40 }, { hold: true })
    const noteBoxHeld = await probeBox(page, 'wideNote')
    const noteLinesHeld = (await probeWrappedLines(page, 'wideNote'))!
    expect(noteBoxHeld.width).toBeCloseTo(noteBox0.width, 0)
    expect(noteBoxHeld.height).toBeCloseTo(noteBox0.height, 0)
    expect(noteLinesHeld).toBe(noteLines0)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect((await probeBox(page, 'wideNote')).width).toBeCloseTo(colW, 0)
    expect((await probeWrappedLines(page, 'wideNote'))!).toBeGreaterThan(noteLines0)
    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)

    // 3. Turned picture over narrow masonry col 0.
    const turnedProxy0 = (await probeProxy(page, 'turnedPic'))!
    const turnedBox0 = await probeBox(page, 'turnedPic')
    await dragCard(page, o, 'turnedPic', { x: col0X, y: f.top + 40 }, { hold: true })
    const turnedProxyHeld = (await probeProxy(page, 'turnedPic'))!
    const turnedBoxHeld = await probeBox(page, 'turnedPic')
    expect(turnedProxyHeld.angle).toBeCloseTo(25, 2)
    expect(turnedProxyHeld.scaleX).toBeCloseTo(turnedProxy0.scaleX, 4)
    expect(turnedBoxHeld.width).toBeCloseTo(turnedBox0.width, 0)
    expect(turnedBoxHeld.height).toBeCloseTo(turnedBox0.height, 0)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const fitted = fitTilted({ width: PIC_WIDE.width, height: PIC_WIDE.height }, 25, colW)
    expect((await probeProxy(page, 'turnedPic'))!.angle).toBeCloseTo(25, 1)
    expect((await probeBox(page, 'turnedPic')).width).toBeCloseTo(fitted.box.width, 0)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// D6: Only a preview (getDoc, IDB, undo depth, Esc, drop back, Undo/Redo, livePicture)
// =================================================================================================

test.describe('D6: only a preview (records, storage, undo, Esc, drop back and agent pictures)', () => {
  test('D6: while held with preview showing, getDoc, IndexedDB and undo depth are unchanged; Esc restores; drop back makes no step; release elsewhere is one Undo/Redo step', { tag: '@save-timing' }, async ({ page }) => {
    const f = frameRec('f1', 100, 60, 300, 560, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const beforeDoc = await probeDoc(page)
    const beforeBoxes = await readBoxes(page, ['a', 'b', 'c'])
    const idbBefore = await snapshotIdb(page)
    const midX = f.left + f.width / 2

    // 1. Drag 'a' past 'b' so preview opens, hold past autosave debounce, check getDoc / IDB / undoDepth.
    await dragCard(page, o, 'a', { x: midX, y: beforeBoxes.b!.top + beforeBoxes.b!.height * 0.8 }, { hold: true })
    expect((await probeBox(page, 'b')).top).toBeCloseTo(f.top + LAYOUT_PAD, 0) // preview is active
    await waitAutosaveQuiet(page, test.info())
    expect(await probeDoc(page)).toEqual(beforeDoc)
    expect(await snapshotIdb(page)).toEqual(idbBefore)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)

    // 2. Esc while held: every card's box is back exactly, no undo step, no write.
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(200)
    expectSameBoxes(await readBoxes(page, ['a', 'b', 'c']), beforeBoxes, 'after Esc')
    expect(await probeDoc(page)).toEqual(beforeDoc)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(await snapshotIdb(page)).toEqual(idbBefore)

    // 3. Drag 'a' past 'b' so preview shows, then return to 'a's own place and let go: no undo step, not dirty.
    await dragCard(page, o, 'a', { x: midX, y: beforeBoxes.b!.top + beforeBoxes.b!.height * 0.8 }, { hold: true })
    expect((await probeBox(page, 'b')).top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    const ownPt = o.at(midX, (beforeBoxes.a!.top + beforeBoxes.a!.bottom) / 2)
    await page.mouse.move(ownPt.x, ownPt.y, { steps: 8 })
    await afterFrame(page)
    expectSameBox(await probeBox(page, 'b'), beforeBoxes.b!, 'b back while held over own place')
    await page.mouse.up()
    await page.waitForTimeout(200)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    expect(await probeDoc(page)).toEqual(beforeDoc)

    // 4. Release elsewhere: exactly one undo step; Undo restores board exactly; Redo restores dropped board.
    await dragCard(page, o, 'a', { x: midX, y: beforeBoxes.b!.top + beforeBoxes.b!.height * 0.8 })
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const droppedDoc = await probeDoc(page)
    expect(membersOf(droppedDoc, 'f1').map((m) => m.id)).toEqual(['b', 'a', 'c'])

    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(beforeDoc))

    await redoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(droppedDoc))
    expect(o.errors).toEqual([])
  })

  // Corrected to D6 as settled (plan commit 779b4990): a live picture shows the board as it is drawn, as for any drag (Slice 6, L11).
  test('D6: while held with preview showing, renderLivePicture of the frame shows the board as drawn; after Esc it is as before', async ({ page }) => {
    const f = frameRec('f1', 100, 60, 300, 520, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const bInit = await probeBox(page, 'b')
    const pictureBefore = await probeLivePicture(page, 'f1')

    await dragCard(page, o, 'a', { x: f.left + f.width / 2, y: bInit.top + bInit.height * 0.8 }, { hold: true })
    expect((await probeBox(page, 'b')).top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    const pictureDuring = await probeLivePicture(page, 'f1')

    await page.keyboard.press('Escape')
    await page.mouse.up()
    await afterFrame(page)
    expect(pictureDuring).not.toBe(pictureBefore)
    expect(await probeLivePicture(page, 'f1')).toBe(pictureBefore)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// D7: Highlight of gaining frame matches the frame whose preview opens
// =================================================================================================

test.describe('D7: gaining frame highlight matches the frame showing an open place', () => {
  test('D7: across two frames, open canvas, and overlapping frames, the highlighted gaining frame is the one showing an open place', async ({ page }) => {
    const f1 = frameRec('f1', 60, 80, 240, 420, { layout: 'column' })
    const f2 = frameRec('f2', 420, 80, 240, 420, { layout: 'column' })
    // fBack and fFront overlap on x = 840..920; fFront is later in frames[] so it is front-most.
    const fBack = frameRec('fBack', 720, 80, 220, 420, { layout: 'column' })
    const fFront = frameRec('fFront', 840, 120, 220, 420, { layout: 'column' })

    const o = await openBoard(
      page,
      [f1, f2, fBack, fFront],
      [
        imageRec('a1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('a2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('b1', 0, 0, { frameId: 'f2', assetId: 'a-wide' }),
        imageRec('b2', 0, 0, { frameId: 'f2', assetId: 'a-wide' }),
        imageRec('k1', 0, 0, { frameId: 'fBack', assetId: 'a-wide' }),
        imageRec('k2', 0, 0, { frameId: 'fBack', assetId: 'a-wide' }),
        imageRec('r1', 0, 0, { frameId: 'fFront', assetId: 'a-wide' }),
        imageRec('r2', 0, 0, { frameId: 'fFront', assetId: 'a-wide' }),
        imageRec('loose', 315, 540, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['a1', 'a2', 'b1', 'b2', 'k1', 'k2', 'r1', 'r2', 'loose'])
    const start = o.at((init.loose!.left + init.loose!.right) / 2, (init.loose!.top + init.loose!.bottom) / 2)

    await page.mouse.move(start.x, start.y)
    await page.mouse.down()

    const moveTo = async (x: number, y: number) => {
      const p = o.at(x, y)
      await page.mouse.move(p.x, p.y, { steps: 10 })
      await afterFrame(page)
    }

    // 1. Over f1 (between a1 and a2): gaining=['f1'], f1 opens, f2 untouched.
    await moveTo(f1.left + f1.width / 2, init.a1!.top + init.a1!.height * 0.8)
    expect((await probeFeedback(page)).gaining).toEqual(['f1'])
    expect((await probeBox(page, 'a2')).top).toBeGreaterThan(init.a2!.top + 50)
    expectSameBox(await probeBox(page, 'b2'), init.b2!, 'f2 untouched while over f1')

    // 2. Over open canvas between f1 and f2: gaining=[], neither opens.
    await moveTo(360, 260)
    expect((await probeFeedback(page)).gaining).toEqual([])
    expectSameBox(await probeBox(page, 'a2'), init.a2!, 'f1 closed over open canvas')
    expectSameBox(await probeBox(page, 'b2'), init.b2!, 'f2 closed over open canvas')

    // 3. Over f2 (between b1 and b2): gaining=['f2'], f2 opens, f1 untouched.
    await moveTo(f2.left + f2.width / 2, init.b1!.top + init.b1!.height * 0.8)
    expect((await probeFeedback(page)).gaining).toEqual(['f2'])
    expect((await probeBox(page, 'b2')).top).toBeGreaterThan(init.b2!.top + 50)
    expectSameBox(await probeBox(page, 'a2'), init.a2!, 'f1 untouched while over f2')

    // 4. Over the overlap of fBack and fFront: front-most fFront is highlighted AND opens; fBack does not.
    await moveTo(885, init.r1!.top + init.r1!.height * 0.8)
    expect((await probeFeedback(page)).gaining).toEqual(['fFront'])
    expect((await probeBox(page, 'r2')).top).toBeGreaterThan(init.r2!.top + 50)
    expectSameBox(await probeBox(page, 'k2'), init.k2!, 'fBack untouched in overlap')

    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// D8: Scrolling at the board's edge, wheel panning, and wheel zooming while dragging
// =================================================================================================

test.describe('D8: zooming, wheel panning, and edge panning while dragging', () => {
  test('D8: Ctrl+wheel zoom, wheel pan, and edge pan while dragging keep the open place at the pointer board position', async ({ page }) => {
    // 1. Wheel pan and Ctrl+wheel zoom while holding a card over a Column frame.
    const f = frameRec('f1', 120, 60, 280, 760, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('a2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('a3', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('a4', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      ],
      { viewportSize: { width: 1280, height: 800 } },
    )
    const init = await readBoxes(page, ['a1', 'a2', 'a3', 'a4'])
    const midX = f.left + f.width / 2
    const step = init.a2!.top - init.a1!.top // card height + LAYOUT_GAP (~136)

    // Pick up a1 and nudge slightly inside its own place (still over a1 -> nothing moved yet).
    const startPt = o.at(midX, (init.a1!.top + init.a1!.bottom) / 2)
    await page.mouse.move(startPt.x, startPt.y)
    await page.mouse.down()
    await page.mouse.move(startPt.x, startPt.y + 8, { steps: 4 })
    await afterFrame(page)
    expectSameBox(await probeBox(page, 'a2'), init.a2!, 'a2 untouched before wheel pan')

    // Wheel pan down by 2 * step: viewport pans up so the held pointer's board y crosses past a2 AND a3!
    const panBefore = (await probeState(page)).viewport.panY
    await page.mouse.wheel(0, Math.round(step * 2.2))
    await expect.poll(async () => (await probeState(page)).viewport.panY).toBeLessThan(panBefore - step * 2)
    await afterFrame(page)

    // Preview must have updated from the wheel pan alone (no further mouse move): a2 and a3 moved up!
    const afterWheelPan = await readBoxes(page, ['a2', 'a3', 'a4'])
    expect(afterWheelPan.a2!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expect(afterWheelPan.a3!.top - afterWheelPan.a2!.bottom).toBeCloseTo(LAYOUT_GAP, 0)

    // Now Ctrl+wheel zoom in while still holding, then move pointer slightly above a3's pre-drag middle in zoomed coords.
    const zoomBefore = (await probeState(page)).viewport.zoom
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -140)
    await page.keyboard.up('Control')
    await expect.poll(async () => (await probeState(page)).viewport.zoom).toBeGreaterThan(zoomBefore + 0.1)
    await afterFrame(page)

    // Move pointer in the zoomed view to the upper half of a3's pre-drag place (between a2 and a3).
    const betweenA2A3 = await liveAt(page, midX, init.a3!.top + 20)
    await page.mouse.move(betweenA2A3.x, betweenA2A3.y, { steps: 6 })
    await afterFrame(page)
    const heldAfterZoom = await readBoxes(page, ['a2', 'a3', 'a4'])
    expect(heldAfterZoom.a2!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expect(heldAfterZoom.a3!.top).toBeGreaterThan(init.a3!.top - 10) // open slot is between a2 and a3

    // Release: D5 — a2, a3, a4 stay at their exact held boxes, and a1 lands between a2 and a3!
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expectSameBoxes(await readBoxes(page, ['a2', 'a3', 'a4']), heldAfterZoom, 'after wheel pan + zoom release')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['a2', 'a1', 'a3', 'a4'])
    expect(o.errors).toEqual([])

    // 2. Edge pan while holding a loose card toward a layout frame just past the right edge of the viewport.
    const fRight = frameRec('fRight', 1320, 120, 260, 440, { layout: 'column' })
    const o2 = await openBoard(
      page,
      [fRight],
      [
        imageRec('r1', 0, 0, { frameId: 'fRight', assetId: 'a-wide' }),
        imageRec('r2', 0, 0, { frameId: 'fRight', assetId: 'a-wide' }),
        imageRec('loose', 900, 220, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
      ],
      { viewportSize: { width: 1200, height: 720 } },
    )
    const rInit = await readBoxes(page, ['r1', 'r2', 'loose'])
    const host = await canvasBox(page)
    const looseStart = o2.at((rInit.loose!.left + rInit.loose!.right) / 2, (rInit.loose!.top + rInit.loose!.bottom) / 2)
    // Hold near the right edge of canvas-host at the y of r1's lower half so edge-pan scrolls fRight under the pointer.
    const edgePt = { x: host.x + host.width - 4, y: o2.at(0, rInit.r1!.top + rInit.r1!.height * 0.8).y }
    await drag(page, looseStart, edgePt, { steps: 6, hold: true })

    // Wait until edge-pan brings the pointer's board x well inside fRight (past 1360).
    await expect.poll(async () => {
      const vp = (await probeState(page)).viewport
      return (edgePt.x - host.x - vp.panX) / vp.zoom
    }, { timeout: 6000 }).toBeGreaterThan(fRight.left + 60)

    // Move slightly inward to stop edge-pan while staying over fRight's r1 lower half, confirm preview opened r2, then release!
    await page.mouse.move(edgePt.x - 60, edgePt.y, { steps: 3 })
    await afterFrame(page)
    // Corrected: edge pan can run on past fRight while the poll above waits, so the pointer is then brought over
    // r1's lower half at the board place the live view now shows (D8), rather than assumed to be there.
    const overR1 = await liveAt(page, fRight.left + fRight.width / 2, rInit.r1!.top + rInit.r1!.height * 0.8)
    await page.mouse.move(overR1.x, overR1.y, { steps: 3 })
    await afterFrame(page)
    const rHeld = await readBoxes(page, ['r1', 'r2'])
    expect(rHeld.r2!.top).toBeGreaterThan(rInit.r2!.top + 50)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expectSameBoxes(await readBoxes(page, ['r1', 'r2']), rHeld, 'after edge-pan release')
    expect(objOf(await probeDoc(page), 'loose').frameId).toBe('fRight')
    expect(o2.errors).toEqual([])
  })
})

// =================================================================================================
// D1 & D9: frame drag, frame + loose drag, scaling multi-selection, turning a card
// =================================================================================================

test.describe('D1, D9: gestures that must NOT make room', () => {
  test('D1, D9: dragging a frame alone, and a frame selected with a loose card, over a layout frame makes no room while held; release still arranges', async ({ page }) => {
    const fTarget = frameRec('fTarget', 60, 80, 280, 480, { layout: 'column' })
    const fFree = frameRec('fFree', 520, 80, 220, 180, { name: 'Free' })
    const o = await openBoard(
      page,
      [fTarget, fFree],
      [
        imageRec('a1', 0, 0, { frameId: 'fTarget', assetId: 'a-wide' }),
        imageRec('a2', 0, 0, { frameId: 'fTarget', assetId: 'a-wide' }),
        imageRec('loose', 560, 320, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }), // centre (590, 350)
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['a1', 'a2', 'loose'])

    // 1. Drag fFree alone over fTarget: a1 and a2 must not move while held or after release.
    await row(page, 'fFree').click()
    const lbl = labelOf(o, fFree)
    await drag(page, lbl, { x: lbl.x - 380, y: lbl.y + 80 }, { hold: true, steps: 10 })
    expectSameBoxes(await readBoxes(page, ['a1', 'a2']), { a1: init.a1!, a2: init.a2! }, 'frame alone held')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await afterFrame(page)

    // 2. Select fFree + loose together and drag left so loose's centre lands inside fTarget over a1/a2!
    await row(page, 'fFree').click()
    await row(page, 'loose').click({ modifiers: ['Shift'] })
    const looseStart = o.at((init.loose!.left + init.loose!.right) / 2, (init.loose!.top + init.loose!.bottom) / 2)
    const looseEnd = o.at(fTarget.left + fTarget.width / 2, init.a1!.top + init.a1!.height * 0.8)
    await drag(page, looseStart, looseEnd, { hold: true, steps: 10 })

    // D9: while held, NO card of fTarget moves!
    expectSameBoxes(await readBoxes(page, ['a1', 'a2']), { a1: init.a1!, a2: init.a2! }, 'D9 [frame, loose] held')

    // Release: loose joins fTarget and fTarget arranges cleanly (Y20)!
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'loose').frameId).toBe('fTarget')
    const afterIds = membersOf(await probeDoc(page), 'fTarget').map((m) => m.id)
    expect(afterIds).toHaveLength(3)
    const afterBoxes = await readBoxes(page, afterIds)
    expect(afterBoxes[afterIds[0]!]!.top).toBeCloseTo(fTarget.top + LAYOUT_PAD, 0)
    expect(afterBoxes[afterIds[1]!]!.top - afterBoxes[afterIds[0]!]!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    expect(afterBoxes[afterIds[2]!]!.top - afterBoxes[afterIds[1]!]!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    expect(o.errors).toEqual([])
  })

  test('D1: scaling a loose multi-selection across a layout frame and turning a card make no room while held', async ({ page }) => {
    const f = frameRec('f1', 80, 80, 280, 480, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('a2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('l1', 420, 120, { assetId: 'a-sq', scaleX: 0.6, scaleY: 0.6 }),
        imageRec('l2', 520, 220, { assetId: 'a-sq', scaleX: 0.6, scaleY: 0.6 }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['a1', 'a2'])

    // 1. Scale loose multi-selection [l1, l2] by its bl corner handle leftward across f1!
    await row(page, 'l1').click()
    await row(page, 'l2').click({ modifiers: ['Shift'] })
    const bl = (await probeControls(page))!.coords.bl!
    await drag(page, bl, { x: bl.x - 260, y: bl.y + 180 }, { hold: true, steps: 10 })
    expectSameBoxes(await readBoxes(page, ['a1', 'a2']), init, 'during loose multi-select scale')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await afterFrame(page)

    // 2. Turn card a1 using its mtr handle: a2 must not move while turning is held!
    await row(page, 'a1').click()
    const mtr = (await probeControls(page))!.coords.mtr!
    await drag(page, mtr, { x: mtr.x + 90, y: mtr.y + 60 }, { hold: true, steps: 10 })
    expect(Math.abs((await probeProxy(page, 'a1'))!.angle)).toBeGreaterThan(5)
    expectSameBox(await probeBox(page, 'a2'), init.a2!, 'a2 while a1 is being turned')
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// D1: caption travels with picture; two cards selected together
// =================================================================================================

test.describe('D1, D2, D5: captioned picture and two cards selected together', () => {
  test('D1, D2, D5: dragging a picture with a caption carries the caption and opens room for the pair', async ({ page }) => {
    const f = frameRec('f1', 100, 60, 300, 680, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        textRec('cap1', 0, 0, 'A two-line caption that makes the pair\nnoticeably taller than its picture alone', {
          frameId: 'f1',
          captionOf: 'p1',
          fontSize: 16,
        }),
        imageRec('p2', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('p3', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['p1', 'cap1', 'p2', 'p3'])
    const pairHeight = init.cap1!.bottom - init.p1!.top
    expect(pairHeight).toBeGreaterThan(init.p1!.height + 30)

    // Drag p1 down past p2's middle (between p2 and p3).
    await dragCard(page, o, 'p1', { x: f.left + f.width / 2, y: init.p2!.top + init.p2!.height * 0.8 }, { hold: true })
    const held = await readBoxes(page, ['p1', 'cap1', 'p2', 'p3'])

    // Caption moved with p1 by the same delta.
    expect(held.cap1!.top - init.cap1!.top).toBeCloseTo(held.p1!.top - init.p1!.top, 0)
    // p2 moved up to slot 0; p3 leaves room for the whole pair!
    expect(held.p2!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expect(held.p3!.top - held.p2!.bottom).toBeCloseTo(pairHeight + 2 * LAYOUT_GAP, 0)

    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const after = await readBoxes(page, ['p1', 'cap1', 'p2', 'p3'])
    expectSameBox(after.p2!, held.p2!, 'p2 after release')
    expectSameBox(after.p3!, held.p3!, 'p3 after release')
    expect(after.p1!.top - after.p2!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    expect(after.p3!.top - after.cap1!.bottom).toBeCloseTo(LAYOUT_GAP, 0)
    expect(o.errors).toEqual([])
  })

  test('D1, D2, D5: dragging two cards selected together opens room for both in their order', async ({ page }) => {
    const f = frameRec('f1', 100, 60, 300, 720, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('c1', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('c2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('c3', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
        imageRec('c4', 0, 0, { frameId: 'f1', assetId: 'a-short' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['c1', 'c2', 'c3', 'c4'])

    await row(page, 'c1').click()
    await row(page, 'c2').click({ modifiers: ['Shift'] })
    const grabPt = o.at((init.c1!.left + init.c1!.right) / 2, (init.c1!.top + init.c1!.bottom) / 2)
    const dropPt = o.at(f.left + f.width / 2, init.c3!.top + init.c3!.height * 0.8)
    await drag(page, grabPt, dropPt, { hold: true, steps: 10 })

    const held = await readBoxes(page, ['c3', 'c4'])
    expect(held.c3!.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expect(held.c4!.top - held.c3!.bottom).toBeCloseTo(init.c1!.height + init.c2!.height + 3 * LAYOUT_GAP, 0)

    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    const after = await readBoxes(page, ['c1', 'c2', 'c3', 'c4'])
    expectSameBoxes(after, held, 'multi-drag D5')
    expect(membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['c3', 'c1', 'c2', 'c4'])
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// D10: At a picture's edge the cards hold still (Column and Grid)
// =================================================================================================

test.describe('D10: at a picture edge cards hold still while the dashed caption outline shows', () => {
  test('D10: Column — cards hold still while outline shows, resume when it clears, attach on release; Ctrl and caption-snap off bypass it', async ({ page }) => {
    // Column f1: left 100..400, inside 116..384. p1 right edge = 384.
    const f = frameRec('f1', 100, 80, 300, 500, { layout: 'column' })
    const makeObjects = () => [
      imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('p2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      textRec('note', 460, 140, 'Hi', { width: 36, fontSize: 14, minHeight: 0 }),
    ]

    // --- Part A: default (captionSnap on, no Ctrl) ---
    const o1 = await openBoard(page, [f], makeObjects(), { viewportSize: { width: 1280, height: 900 } })
    const init1 = await readBoxes(page, ['p1', 'p2', 'note'])
    const halfW = init1.note!.width / 2
    const cy = (init1.note!.top + init1.note!.bottom) / 2
    const p1Right = init1.p1!.right // ~384

    const startPt = o1.at(init1.note!.left + halfW, cy)
    await page.mouse.move(startPt.x, startPt.y)
    await page.mouse.down()

    const moveNoteLeftTo = async (targetLeft: number) => {
      const p = o1.at(targetLeft + halfW, cy)
      await page.mouse.move(p.x, p.y, { steps: 4 })
      await afterFrame(page)
    }

    // Approach p1's right edge in small steps until the dashed outline shows.
    let beforeOutline = await readBoxes(page, ['p1', 'p2'])
    let snapAtLeft = 0
    for (let left = Math.round(p1Right + 24); left >= Math.round(p1Right - 10); left -= 4) {
      await moveNoteLeftTo(left)
      const snap = (await probeFeedback(page)).snap
      if (snap) {
        snapAtLeft = left
        expect(snap.imageId).toBe('p1')
        expect(snap.side).toBe('right')
        expectSameBoxes(await readBoxes(page, ['p1', 'p2']), beforeOutline, `frozen on outline appearance at left=${left}`)
        break
      }
      beforeOutline = await readBoxes(page, ['p1', 'p2'])
    }
    expect(snapAtLeft, 'dashed outline appeared approaching p1 right edge').toBeGreaterThan(0)

    // Further small movements with the outline still showing (crossing note's centre inside f1!): cards MUST hold still!
    for (const delta of [4, 8, 12, 16]) {
      const nextLeft = snapAtLeft - delta
      await moveNoteLeftTo(nextLeft)
      const snap = (await probeFeedback(page)).snap
      if (!snap) break
      expectSameBoxes(await readBoxes(page, ['p1', 'p2']), beforeOutline, `frozen at left=${nextLeft}`)
    }
    // Verify note's centre actually entered f1 while still holding still (if snap stayed on past p1Right - 12).
    await moveNoteLeftTo(Math.round(p1Right - 10)) // note.left = 374, cx = 399 < 400 (inside f1!), |374 - 384| = 10 <= 14 -> snap ON!
    expect((await probeFeedback(page)).snap).toMatchObject({ imageId: 'p1', side: 'right' })
    expectSameBoxes(await readBoxes(page, ['p1', 'p2']), beforeOutline, 'frozen while centre is inside f1 with outline showing')

    // Change the modifier without moving the pointer. The gap must open before release.
    await page.keyboard.down('Control')
    await afterFrame(page)
    expect((await probeFeedback(page)).snap).toBeNull()
    const unlatched = await readBoxes(page, ['p1', 'p2'])
    expect(unlatched.p1!.top).toBeGreaterThan(init1.p1!.top + 10)
    await page.keyboard.up('Control')
    await afterFrame(page)
    expect((await probeFeedback(page)).snap).toMatchObject({ imageId: 'p1', side: 'right' })

    // Move away until the outline goes: preview follows the pointer again (D2)!
    await moveNoteLeftTo(Math.round(p1Right - 120)) // deep inside f1, upper half of p1
    expect((await probeFeedback(page)).snap).toBeNull()
    const opened = await readBoxes(page, ['p1', 'p2'])
    expect(opened.p1!.top).toBeGreaterThan(init1.p1!.top + 10)
    expect(opened.p2!.top).toBeGreaterThan(init1.p2!.top + 10)

    // Move back into p1's right edge until outline shows again: cards freeze at the shifted preview state even past f1's edge!
    await moveNoteLeftTo(Math.round(p1Right - 8))
    expect((await probeFeedback(page)).snap).toMatchObject({ imageId: 'p1', side: 'right' })
    const frozenShifted = await readBoxes(page, ['p1', 'p2'])
    await moveNoteLeftTo(Math.round(p1Right + 8)) // cx outside f1, outline still showing
    expect((await probeFeedback(page)).snap).toMatchObject({ imageId: 'p1', side: 'right' })
    expectSameBoxes(await readBoxes(page, ['p1', 'p2']), frozenShifted, 'held shifted while outline shows leaving f1')

    // Let go with outline showing: becomes p1's right caption and frame arranges!
    await page.mouse.up()
    await expect.poll(async () => objOf(await probeDoc(page), 'note').captionOf).toBe('p1')
    expect(objOf(await probeDoc(page), 'note').captionSide).toBe('right')
    expect(objOf(await probeDoc(page), 'p1').top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expect(o1.errors).toEqual([])

    // --- Part B: same approach with Ctrl held -> no outline at any sample, preview opens as soon as centre enters f1 ---
    const o2 = await openBoard(page, [f], makeObjects(), { viewportSize: { width: 1280, height: 900 } })
    const init2 = await readBoxes(page, ['p1', 'p2', 'note'])
    const start2 = o2.at(init2.note!.left + halfW, cy)
    await page.mouse.move(start2.x, start2.y)
    await page.mouse.down()
    await page.keyboard.down('Control')
    for (const left of [Math.round(p1Right + 10), Math.round(p1Right + 2), Math.round(p1Right - 10)]) {
      const p = o2.at(left + halfW, cy)
      await page.mouse.move(p.x, p.y, { steps: 4 })
      await afterFrame(page)
      expect((await probeFeedback(page)).snap, `Ctrl held at left=${left}`).toBeNull()
    }
    const ctrlHeld = await readBoxes(page, ['p1', 'p2'])
    expect(ctrlHeld.p1!.top).toBeGreaterThan(init2.p1!.top + 10) // opened room right at the edge!
    await page.keyboard.up('Control')
    await afterFrame(page)
    expect((await probeFeedback(page)).snap).toMatchObject({ imageId: 'p1' })
    await page.keyboard.down('Control')
    await afterFrame(page)
    expect((await probeFeedback(page)).snap).toBeNull()
    await page.mouse.up()
    await page.keyboard.up('Control')
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'note').captionOf).toBeUndefined()
    expectSameBoxes(await readBoxes(page, ['p1', 'p2']), ctrlHeld, 'Column Ctrl release D5')
    expect(o2.errors).toEqual([])

    // --- Part C: same approach with caption-snap preference off -> no outline, preview throughout ---
    const o3 = await openBoard(page, [f], makeObjects(), {
      prefs: { feedback: true, captionSnap: false },
      viewportSize: { width: 1280, height: 900 },
    })
    const init3 = await readBoxes(page, ['p1', 'p2', 'note'])
    const start3 = o3.at(init3.note!.left + halfW, cy)
    await page.mouse.move(start3.x, start3.y)
    await page.mouse.down()
    for (const left of [Math.round(p1Right + 10), Math.round(p1Right + 2), Math.round(p1Right - 10)]) {
      const p = o3.at(left + halfW, cy)
      await page.mouse.move(p.x, p.y, { steps: 4 })
      await afterFrame(page)
      expect((await probeFeedback(page)).snap, `pref off at left=${left}`).toBeNull()
    }
    const prefOffHeld = await readBoxes(page, ['p1', 'p2'])
    expect(prefOffHeld.p1!.top).toBeGreaterThan(init3.p1!.top + 10)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'note').captionOf).toBeUndefined()
    expectSameBoxes(await readBoxes(page, ['p1', 'p2']), prefOffHeld, 'Column pref-off release D5')
    expect(o3.errors).toEqual([])
  })

  test('D10: Grid — cards hold still while outline shows, resume when it clears, attach on release; Ctrl and caption-snap off bypass it', async ({ page }) => {
    // Grid f1: left 80..586 (506 wide -> 3 cols of 150), p3 in col 2 right edge = 570.
    const f = frameRec('f1', 80, 80, 506, 460, { layout: 'grid', columns: 3 })
    const makeObjects = () => [
      imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('p2', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('p3', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('p4', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      textRec('note', 640, 140, 'Hi', { width: 36, fontSize: 14, minHeight: 0 }),
    ]

    // --- Part A: default (captionSnap on, no Ctrl) ---
    const o1 = await openBoard(page, [f], makeObjects(), { viewportSize: { width: 1280, height: 900 } })
    const init1 = await readBoxes(page, ['p1', 'p2', 'p3', 'p4', 'note'])
    const halfW = init1.note!.width / 2
    const cy = (init1.note!.top + init1.note!.bottom) / 2
    const p3Right = init1.p3!.right // ~570

    const start1 = o1.at(init1.note!.left + halfW, cy)
    await page.mouse.move(start1.x, start1.y)
    await page.mouse.down()

    const moveNoteLeftTo = async (targetLeft: number) => {
      const p = o1.at(targetLeft + halfW, cy)
      await page.mouse.move(p.x, p.y, { steps: 4 })
      await afterFrame(page)
    }

    let beforeOutline = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    let snapAtLeft = 0
    for (let left = Math.round(p3Right + 24); left >= Math.round(p3Right - 10); left -= 4) {
      await moveNoteLeftTo(left)
      const snap = (await probeFeedback(page)).snap
      if (snap) {
        snapAtLeft = left
        expect(snap.imageId).toBe('p3')
        expect(snap.side).toBe('right')
        expectSameBoxes(await readBoxes(page, ['p1', 'p2', 'p3', 'p4']), beforeOutline, `Grid frozen on outline appearance`)
        break
      }
      beforeOutline = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    }
    expect(snapAtLeft, 'Grid dashed outline appeared').toBeGreaterThan(0)

    // Further small movements crossing centre inside f1 while outline stays on: every card holds still!
    for (const nextLeft of [snapAtLeft - 4, snapAtLeft - 8, Math.round(p3Right - 10)]) {
      await moveNoteLeftTo(nextLeft)
      expect((await probeFeedback(page)).snap, `Grid outline at left=${nextLeft}`).toMatchObject({ imageId: 'p3', side: 'right' })
      expectSameBoxes(await readBoxes(page, ['p1', 'p2', 'p3', 'p4']), beforeOutline, `Grid frozen at left=${nextLeft}`)
    }

    // Move away into left half of p3 until outline goes: preview resumes (p3 shifts to row 1 col 0, p4 to row 1 col 1)!
    await moveNoteLeftTo(Math.round(init1.p3!.left + 15))
    expect((await probeFeedback(page)).snap).toBeNull()
    const opened = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    expect(opened.p3!.top).toBeGreaterThan(init1.p3!.top + 100)
    expect(opened.p4!.left).toBeGreaterThan(init1.p4!.left + 100)

    // Move to p2's right edge (p2 is still drawn in row 0 col 1) until outline shows on p2, confirm cards freeze, then release!
    await moveNoteLeftTo(Math.round(init1.p2!.right + 6))
    expect((await probeFeedback(page)).snap).toMatchObject({ imageId: 'p2', side: 'right' })
    const frozenOnP2 = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    await moveNoteLeftTo(Math.round(init1.p2!.right - 4))
    expect((await probeFeedback(page)).snap).toMatchObject({ imageId: 'p2', side: 'right' })
    expectSameBoxes(await readBoxes(page, ['p1', 'p2', 'p3', 'p4']), frozenOnP2, 'Grid frozen on p2 right edge')
    await page.mouse.up()
    await expect.poll(async () => objOf(await probeDoc(page), 'note').captionOf).toBe('p2')
    expect(objOf(await probeDoc(page), 'note').captionSide).toBe('right')
    expect(o1.errors).toEqual([])

    // --- Part B: same approach with Ctrl held -> no outline, p4 shifts into row 1 col 1 as soon as centre enters f1 ---
    const o2 = await openBoard(page, [f], makeObjects(), { viewportSize: { width: 1280, height: 900 } })
    const init2 = await readBoxes(page, ['p1', 'p2', 'p3', 'p4', 'note'])
    const start2 = o2.at(init2.note!.left + halfW, cy)
    await page.mouse.move(start2.x, start2.y)
    await page.mouse.down()
    await page.keyboard.down('Control')
    for (const left of [Math.round(p3Right + 10), Math.round(p3Right + 2), Math.round(p3Right - 10)]) {
      const p = o2.at(left + halfW, cy)
      await page.mouse.move(p.x, p.y, { steps: 4 })
      await afterFrame(page)
      expect((await probeFeedback(page)).snap, `Grid Ctrl at left=${left}`).toBeNull()
    }
    // At left = p3Right - 10, cx = 585 < 586 (inside f1, right half of p3 -> note goes after p3, pushing p4 to row 1 col 1!).
    const ctrlHeld = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    expect(ctrlHeld.p4!.left).toBeGreaterThan(init2.p4!.left + 100)
    await page.mouse.up()
    await page.keyboard.up('Control')
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'note').captionOf).toBeUndefined()
    expectSameBoxes(await readBoxes(page, ['p1', 'p2', 'p3', 'p4']), ctrlHeld, 'Grid Ctrl release D5')
    expect(o2.errors).toEqual([])

    // --- Part C: same approach with caption-snap preference off ---
    const o3 = await openBoard(page, [f], makeObjects(), {
      prefs: { feedback: true, captionSnap: false },
      viewportSize: { width: 1280, height: 900 },
    })
    const init3 = await readBoxes(page, ['p1', 'p2', 'p3', 'p4', 'note'])
    const start3 = o3.at(init3.note!.left + halfW, cy)
    await page.mouse.move(start3.x, start3.y)
    await page.mouse.down()
    for (const left of [Math.round(p3Right + 10), Math.round(p3Right + 2), Math.round(p3Right - 10)]) {
      const p = o3.at(left + halfW, cy)
      await page.mouse.move(p.x, p.y, { steps: 4 })
      await afterFrame(page)
      expect((await probeFeedback(page)).snap, `Grid pref-off at left=${left}`).toBeNull()
    }
    const prefOffHeld = await readBoxes(page, ['p1', 'p2', 'p3', 'p4'])
    expect(prefOffHeld.p4!.left).toBeGreaterThan(init3.p4!.left + 100)
    await page.mouse.up()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'note').captionOf).toBeUndefined()
    expectSameBoxes(await readBoxes(page, ['p1', 'p2', 'p3', 'p4']), prefOffHeld, 'Grid pref-off release D5')
    expect(o3.errors).toEqual([])
  })
})

// =================================================================================================
// D1 (known limit): file held over a layout frame from outside the browser (guard)
// =================================================================================================

test.describe('D1 (known limit): file held over a layout frame from outside', () => {
  test('D1 (known limit): a file dragged over a layout frame highlights the frame and makes no room (guard)', async ({ page }) => {
    const f = frameRec('f1', 100, 80, 300, 460, { layout: 'column' })
    const o = await openBoard(
      page,
      [f],
      [
        imageRec('a1', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
        imageRec('a2', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      ],
      { viewportSize: { width: 1280, height: 900 } },
    )
    const init = await readBoxes(page, ['a1', 'a2'])
    const overPt = o.at(f.left + f.width / 2, init.a1!.top + init.a1!.height * 0.8)

    await fileDrag(page, 'dragenter', overPt)
    await fileDrag(page, 'dragover', overPt)
    await afterFrame(page)

    expect((await probeFeedback(page)).drop?.frameId).toBe('f1')
    expectSameBoxes(await readBoxes(page, ['a1', 'a2']), init, 'no card moved during file dragover')

    await fileDrag(page, 'dragleave', overPt)
    await afterFrame(page)
    expect((await probeFeedback(page)).drop).toBeNull()
    expect(o.errors).toEqual([])
  })
})
