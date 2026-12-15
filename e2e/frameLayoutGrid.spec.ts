/**
 * Real-browser rule tests for Step 8c-2: Grid in the editor (docs/agent-canvas-slice-8-plan.md,
 * rules E1 to E7, G1 to G9, Y16 to Y32, Y41, Y44 to Y49, M1 to M4, M13, L1, L3, L5).
 * Written before the implementation.
 *
 * Control selectors (Inspector FramePanel, extending e2e/frameLayout.spec.ts):
 * - Layout choice: role="group" name="Layout" -> buttons "Freeform", "Column", "Grid", "Masonry"
 *   in that exact order (aria-pressed)
 * - Columns stepper (Grid and Masonry): role="group" name="Columns" ->
 *     buttons "Fewer columns" (-) and "More columns" (+), readout role="status" name="Columns"
 */
import { expect, test } from './fixtures.ts'
import type { Locator, Page } from '@playwright/test'
import { findRunningVault } from '../server/local.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { captionGap } from '../src/model/captions.ts'
import {
  LAYOUT_GAP,
  LAYOUT_PAD,
  columnWidth,
  reachOf,
  shownColumns,
} from '../src/model/frameLayout.ts'
import type { FrameLayout, Placed } from '../src/model/frameLayout.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { TextRecord } from '../src/model/types.ts'
import type {
  LiveContextAnswer,
  ProposalDraftAnswer,
  ProposalDraftRequest,
} from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import {
  APP_READY_MS,
  AUTOSAVE_QUIET_MS,
  waitAutosaveQuiet,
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
import {
  openBoardAddress,
  ownBoardsOnly,
  readVaultBoard,
  startVaultProcess,
  waitVaultSaved,
} from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

test.beforeEach(quickBoardSaves)

// ---- Local types & probe (copied from e2e/frameLayout.spec.ts, no edits there) --------------

type LayoutStoredFrame = StoredFrame & { layout?: FrameLayout; columns?: number }
type LayoutStoredObject = StoredObject & { span?: 2; column?: number }
type LayoutStoredBoard = Omit<StoredBoard, 'frames' | 'objects'> & {
  frames?: LayoutStoredFrame[]
  objects: LayoutStoredObject[]
}

interface GridLayoutProbe {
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
  commit: () => void
}

declare global {
  interface Window {
    __gridLayoutProbe: GridLayoutProbe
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
      commit: () => void
    }
    type Tools = { idOf: (o: unknown) => string | undefined }
    ;(window as unknown as { __yurifulOnEditorInit?: (ed: ProbeEditor, tools: Tools) => void }).__yurifulOnEditorInit = (
      ed,
      { idOf },
    ) => {
      window.__gridLayoutProbe = {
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
        cardRect: (id) => {
          const el = document.querySelector('.scene-objects [data-id="' + id + '"]')
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
        },
        commit: () => ed.commit(),
      }
    }
  })
}

// ---- Fixtures & helpers (adapted from e2e/frameLayout.spec.ts and e2e/proposals.spec.ts) ----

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
  await seedRaw(page, version, { version, title: 'Grid layout', frames, objects, viewport: view }, opts.assets ?? DEFAULT_ASSETS)
  await installProbe(page)
  await openApp(page)
  return { errors, at: await sceneToPage(page, view) }
}

const probeDoc = (page: Page) => page.evaluate(() => window.__gridLayoutProbe.doc())
const probeState = (page: Page) => page.evaluate(() => window.__gridLayoutProbe.state())
const probeControls = (page: Page) => page.evaluate(() => window.__gridLayoutProbe.controls())
const probeProxy = (page: Page, id: string) => page.evaluate((id) => window.__gridLayoutProbe.proxy(id), id)
const probeCardRect = (page: Page, id: string) => page.evaluate((id) => window.__gridLayoutProbe.cardRect(id), id)
const commitStep = (page: Page) => page.evaluate(() => window.__gridLayoutProbe.commit())

const inspector = (page: Page) => page.locator('.inspector')
const layoutGroup = (page: Page) => inspector(page).getByRole('group', { name: 'Layout', exact: true })
const layoutButton = (page: Page, kind: 'Freeform' | 'Column' | 'Grid' | 'Masonry') =>
  layoutGroup(page).getByRole('button', { name: kind, exact: true })
const columnsGroup = (page: Page) => inspector(page).getByRole('group', { name: 'Columns', exact: true })
const fewerColumnsBtn = (page: Page) => columnsGroup(page).getByRole('button', { name: 'Fewer columns', exact: true })
const moreColumnsBtn = (page: Page) => columnsGroup(page).getByRole('button', { name: 'More columns', exact: true })
const columnsValue = (page: Page) => columnsGroup(page).getByRole('status', { name: 'Columns', exact: true })

const layersList = (page: Page) => page.getByRole('listbox', { name: 'Layers', exact: true })
const row = (page: Page, id: string) => layersList(page).locator(`[data-layer-id="${id}"]`)

async function chooseLayout(page: Page, kind: 'Freeform' | 'Column' | 'Grid' | 'Masonry') {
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

const assetSize = (assetId: string | undefined) => DEFAULT_ASSETS.find((a) => a.id === assetId) ?? PIC_SQ
const imageWidth = (o: LayoutStoredObject) => assetSize(o.assetId).width * (o.scaleX ?? 1)
const imageHeight = (o: LayoutStoredObject) => assetSize(o.assetId).height * (o.scaleY ?? 1)

/** Axis-aligned bounding box overlap area (> 0 means overlapping). */
const overlapArea = (
  a: { left: number; right: number; top: number; bottom: number },
  b: { left: number; right: number; top: number; bottom: number },
) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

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
  const p = await probeProxy(page, id)
  if (!p) throw new Error(`no proxy ${id}`)
  const cx = p.left + (p.width * p.scaleX) / 2
  const cy = p.top + (p.height * p.scaleY) / 2
  await dragScene(page, o, { x: cx, y: cy }, to, { hold: opts.hold })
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

/** Vault helpers for E6 proposal test (copied from e2e/proposals.spec.ts). */
async function waitLiveConnected(vault: VaultProcess): Promise<void> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`http://127.0.0.1:${running.port}/api/live/context`, {
      headers: { Authorization: `Bearer ${running.token}` },
    })
    const ans = (await res.json()) as LiveContextAnswer
    if (ans.ok) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Timed out waiting for the tab live link to connect')
}

async function sendProposal(vault: VaultProcess, boardFile: string, body: ProposalDraftRequest): Promise<Proposal> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const vaultRes = await fetch(`http://127.0.0.1:${running.port}/api/vault`, {
    headers: { Authorization: `Bearer ${running.token}` },
  })
  const vaultInfo = (await vaultRes.json()) as { vault: string }
  const res = await fetch(`http://127.0.0.1:${running.port}/api/boards/${encodeURIComponent(boardFile)}/proposals`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${running.token}`,
      [VAULT_HEADER]: vaultInfo.vault,
      [AGENT_HEADER]: 'Codex',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const ans = (await res.json()) as ProposalDraftAnswer
  if (res.status !== 201 || !ans.ok) throw new Error(`POST proposals failed (${res.status}): ${JSON.stringify(ans)}`)
  return ans.proposal
}

const proposalsButton = (page: Page, count: number): Locator =>
  page.getByRole('button', { name: `Proposals, ${count} waiting`, exact: true })
const proposalsPanel = (page: Page): Locator => page.getByRole('complementary', { name: 'Proposals' })
const proposalRow = (page: Page, proposalId: string, n: number): Locator =>
  proposalsPanel(page).locator(`[data-proposal="${proposalId}"][data-n="${n}"]`)
const rowAcceptButton = (rowLoc: Locator, n: number): Locator =>
  rowLoc.getByRole('button', { name: `Accept change ${n}`, exact: true })
const pendingMark = (page: Page, proposalId: string, n: number): Locator =>
  page.locator(`.pending-layer [data-proposal="${proposalId}"][data-n="${n}"]`)

// =================================================================================================
// E1: Layout control order, turning Grid on (reading order), Undo, Freeform (nothing moves)
// =================================================================================================

test.describe('E1: Layout control, turning Grid on and off', () => {
  test('E1: Layout control offers Freeform, Column, Grid, Masonry in order; Grid arranges in reading order as one undo step; Undo restores; Freeform turns it off without moving cards', async ({ page }) => {
    const f = frameRec('f1', 80, 80, 506, 440, { name: 'Sheet' }) // 3 cols of 150
    const other = frameRec('f2', 640, 80, 260, 260, { name: 'Other' })
    // Stored order [bot, right, left]; visual reading order [left, right, bot].
    const bot = imageRec('bot', 110, 320, { frameId: 'f1', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 })
    const right = imageRec('right', 380, 110, { frameId: 'f1', assetId: 'a-wide', scaleX: 0.5, scaleY: 0.5 })
    const left = imageRec('left', 110, 110, { frameId: 'f1', assetId: 'a-tall', scaleX: 0.3, scaleY: 0.3 })
    const loose = imageRec('loose', 660, 420, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 })
    const inOther = imageRec('in-other', 670, 120, { frameId: 'f2', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 })

    const o = await openBoard(page, [f, other], [bot, right, left, loose, inOther])
    const before = await probeDoc(page)

    await row(page, 'f1').click()
    await expect(layoutGroup(page)).toBeVisible()
    // Exact order: Freeform, Column, Grid, Masonry, then Rows (Step 8d, R1).
    const labels = await layoutGroup(page).getByRole('button').allTextContents()
    expect(labels).toEqual(['Freeform', 'Column', 'Grid', 'Masonry', 'Rows'])
    await expect(layoutButton(page, 'Freeform')).toHaveAttribute('aria-pressed', 'true')

    await chooseLayout(page, 'Grid')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('grid')
    await expect(layoutButton(page, 'Grid')).toHaveAttribute('aria-pressed', 'true')

    const arranged = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)

    // Reading order [left, right, bot] arranged into 3 square cells of columnWidth(506, 3).
    expect(membersOf(arranged, 'f1').map((m) => m.id)).toEqual(['left', 'right', 'bot'])
    const cell = columnWidth(f.width, 3)
    const m0 = objOf(arranged, 'left') // portrait 120x240 -> cell/2 x cell, centred horizontally
    const m1 = objOf(arranged, 'right') // wide 200x100 -> cell x cell/2, centred vertically
    const m2 = objOf(arranged, 'bot') // square -> cell x cell
    expect(imageHeight(m0)).toBeCloseTo(cell, 1)
    expect(imageWidth(m0)).toBeCloseTo(cell * 0.5, 1)
    expect(m0.left).toBeCloseTo(f.left + LAYOUT_PAD + (cell - cell * 0.5) / 2, 1)
    expect(m0.top).toBeCloseTo(f.top + LAYOUT_PAD, 1)

    expect(imageWidth(m1)).toBeCloseTo(cell, 1)
    expect(imageHeight(m1)).toBeCloseTo(cell * 0.5, 1)
    expect(m1.left).toBeCloseTo(f.left + LAYOUT_PAD + cell + LAYOUT_GAP, 1)
    expect(m1.top).toBeCloseTo(f.top + LAYOUT_PAD + (cell - cell * 0.5) / 2, 1)

    expect(imageWidth(m2)).toBeCloseTo(cell, 1)
    expect(imageHeight(m2)).toBeCloseTo(cell, 1)
    expect(m2.left).toBeCloseTo(f.left + LAYOUT_PAD + 2 * (cell + LAYOUT_GAP), 1)
    expect(m2.top).toBeCloseTo(f.top + LAYOUT_PAD, 1)

    // Nothing outside the frame moved.
    expect(withoutSizes(objOf(arranged, 'loose'))).toEqual(withoutSizes(objOf(before, 'loose')))
    expect(withoutSizes(objOf(arranged, 'in-other'))).toEqual(withoutSizes(objOf(before, 'in-other')))

    // Undo puts every card back exactly (Y16).
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBeUndefined()
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(before))
    expect((await probeState(page)).undoDepth).toBe(0)

    // Redo brings Grid back identically.
    await redoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('grid')
    expect(withoutSizes(await probeDoc(page))).toEqual(withoutSizes(arranged))

    // Freeform turns it off and nothing moves (Y17), as one undo step.
    await chooseLayout(page, 'Freeform')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBeUndefined()
    const off = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(2)
    for (const id of ['left', 'right', 'bot']) {
      expect(objOf(off, id).left).toBeCloseTo(objOf(arranged, id).left, 1)
      expect(objOf(off, id).top).toBeCloseTo(objOf(arranged, id).top, 1)
      expect(objOf(off, id).scaleX).toBeCloseTo(objOf(arranged, id).scaleX!, 4)
      expect(objOf(off, id).scaleY).toBeCloseTo(objOf(arranged, id).scaleY!, 4)
    }

    // Undo restores Grid.
    await undoButton(page).click()
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').layout).toBe('grid')
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// E3: Three-column grid of mixed cards on screen
// =================================================================================================

test.describe('E3: grid measuring and placement on screen', () => {
  test('E3: three-column grid of portrait, landscape, square, short note, tall note, captioned picture and tilted picture', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1150 })
    const f = frameRec('f1', 60, 60, 506, 420, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const colLeft = (c: number) => f.left + LAYOUT_PAD + c * (cell + LAYOUT_GAP)

    const longBody = Array.from({ length: 10 }, (_, i) => `Paragraph ${i + 1} with enough words to wrap cleanly.`).join('\n')
    const o = await openBoard(page, [f], [
      // Row 0: portrait, landscape, square
      imageRec('portrait', 0, 0, { frameId: 'f1', assetId: 'a-tall' }),
      imageRec('landscape', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('square', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      // Row 1: short note, tall note (stretches row), tilted picture (angle 25)
      textRec('shortNote', 0, 0, 'Short note', { frameId: 'f1', fontSize: 18 }),
      textRec('tallNote', 0, 0, longBody, { frameId: 'f1', fontSize: 18 }),
      imageRec('tilted', 0, 0, { frameId: 'f1', assetId: 'a-wide', angle: 25 }),
      // Row 2: square picture with caption below (stretches row), landscape picture, short note
      imageRec('capPic', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      textRec('cap', 0, 0, 'A caption below the square picture that adds height to its row', {
        frameId: 'f1',
        captionOf: 'capPic',
        fontSize: 14,
      }),
      imageRec('r2Land', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      textRec('r2Note', 0, 0, 'Top of row 2', { frameId: 'f1', fontSize: 18 }),
      // Row 3: single card to prove row 2's stretched bottom pushes row 3 down by LAYOUT_GAP
      imageRec('r3Sq', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
    ])

    const origin = o.at(0, 0)
    const boxOf = async (id: string) => {
      const r = (await probeCardRect(page, id))!
      expect(r, `cardRect for ${id}`).not.toBeNull()
      return {
        left: r.left - origin.x,
        top: r.top - origin.y,
        right: r.right - origin.x,
        bottom: r.bottom - origin.y,
        width: r.width,
        height: r.height,
      }
    }

    const portrait = await boxOf('portrait')
    const landscape = await boxOf('landscape')
    const square = await boxOf('square')
    const shortNote = await boxOf('shortNote')
    const tallNote = await boxOf('tallNote')
    const tilted = await boxOf('tilted')
    const capPic = await boxOf('capPic')
    const cap = await boxOf('cap')
    const r2Land = await boxOf('r2Land')
    const r2Note = await boxOf('r2Note')
    const r3Sq = await boxOf('r3Sq')

    // Row 0: height === cell, top === f.top + LAYOUT_PAD.
    const row0Top = f.top + LAYOUT_PAD
    expect(portrait.height).toBeCloseTo(cell, 0)
    expect(portrait.width).toBeCloseTo(cell * (PIC_TALL.width / PIC_TALL.height), 0)
    expect(portrait.left).toBeCloseTo(colLeft(0) + (cell - portrait.width) / 2, 0)
    expect(portrait.top).toBeCloseTo(row0Top, 0)

    expect(landscape.width).toBeCloseTo(cell, 0)
    expect(landscape.height).toBeCloseTo(cell * (PIC_WIDE.height / PIC_WIDE.width), 0)
    expect(landscape.left).toBeCloseTo(colLeft(1), 0)
    expect(landscape.top).toBeCloseTo(row0Top + (cell - landscape.height) / 2, 0)

    expect(square.width).toBeCloseTo(cell, 0)
    expect(square.height).toBeCloseTo(cell, 0)
    expect(square.left).toBeCloseTo(colLeft(2), 0)
    expect(square.top).toBeCloseTo(row0Top, 0)

    // Row 1: starts one gap below row 0, stretched by tallNote (> cell).
    const row1Top = row0Top + cell + LAYOUT_GAP
    expect(tallNote.width).toBeCloseTo(cell, 0)
    expect(tallNote.left).toBeCloseTo(colLeft(1), 0)
    expect(tallNote.top).toBeCloseTo(row1Top, 0)
    expect(tallNote.height).toBeGreaterThan(cell + 40)
    const row1Height = tallNote.height

    // Short note sits at the TOP of row 1 (not vertically centred), at slot width.
    expect(shortNote.width).toBeCloseTo(cell, 0)
    expect(shortNote.height).toBeLessThan(cell)
    expect(shortNote.left).toBeCloseTo(colLeft(0), 0)
    expect(shortNote.top).toBeCloseTo(row1Top, 0)

    // Tilted picture's bounding box fits inside (cell, cell), is NOT enlarged to row1Height,
    // and is centred across col 2 and down row 1.
    const rad = (25 * Math.PI) / 180
    const rawW = PIC_WIDE.width * Math.abs(Math.cos(rad)) + PIC_WIDE.height * Math.abs(Math.sin(rad))
    const rawH = PIC_WIDE.width * Math.abs(Math.sin(rad)) + PIC_WIDE.height * Math.abs(Math.cos(rad))
    const tiltedScale = Math.min(cell / rawW, cell / rawH)
    const expTiltedW = rawW * tiltedScale
    const expTiltedH = rawH * tiltedScale
    expect(tilted.width).toBeLessThanOrEqual(cell + 1.5)
    expect(tilted.height).toBeLessThanOrEqual(cell + 1.5)
    expect(tilted.width).toBeCloseTo(expTiltedW, 0)
    expect(tilted.height).toBeCloseTo(expTiltedH, 0)
    expect(tilted.left).toBeCloseTo(colLeft(2) + (cell - tilted.width) / 2, 0)
    expect(tilted.top).toBeCloseTo(row1Top + (row1Height - tilted.height) / 2, 0)

    // Row 2: starts one gap below row 1; stretched by capPic + captionGap + cap.
    const row2Top = row1Top + row1Height + LAYOUT_GAP
    const gap = captionGap(14)
    expect(capPic.width).toBeCloseTo(cell, 0)
    expect(capPic.height).toBeCloseTo(cell, 0)
    expect(capPic.left).toBeCloseTo(colLeft(0), 0)
    expect(capPic.top).toBeCloseTo(row2Top, 0)
    expect(cap.width).toBeCloseTo(cell, 0)
    expect(cap.left).toBeCloseTo(capPic.left, 0)
    expect(cap.top - capPic.bottom).toBeCloseTo(gap, 0)
    const row2Height = cap.bottom - capPic.top
    expect(row2Height).toBeGreaterThan(cell + gap + 10)

    // Neighbouring picture in row 2 is centred down the stretched row; note sits at row top.
    expect(r2Land.width).toBeCloseTo(cell, 0)
    expect(r2Land.height).toBeCloseTo(cell * 0.5, 0)
    expect(r2Land.left).toBeCloseTo(colLeft(1), 0)
    expect(r2Land.top).toBeCloseTo(row2Top + (row2Height - r2Land.height) / 2, 0)
    expect(r2Note.width).toBeCloseTo(cell, 0)
    expect(r2Note.left).toBeCloseTo(colLeft(2), 0)
    expect(r2Note.top).toBeCloseTo(row2Top, 0)

    // Row 3 starts one gap below row 2.
    expect(r3Sq.left).toBeCloseTo(colLeft(0), 0)
    expect(r3Sq.top).toBeCloseTo(row2Top + row2Height + LAYOUT_GAP, 0)

    // Nothing overlaps, and every card lies inside the frame's reach.
    const allIds = ['portrait', 'landscape', 'square', 'shortNote', 'tallNote', 'tilted', 'capPic', 'cap', 'r2Land', 'r2Note', 'r3Sq'] as const
    const boxes = await Promise.all(allIds.map(async (id) => ({ id, box: await boxOf(id) })))
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlapArea(boxes[i]!.box, boxes[j]!.box), `overlap ${boxes[i]!.id} vs ${boxes[j]!.id}`).toBe(0)
      }
    }
    const placedForReach: Placed[] = boxes.map(({ id, box }) => ({ id, left: box.left, top: box.top, width: box.width, height: box.height }))
    const reach = reachOf(f, placedForReach)
    for (const { id, box } of boxes) {
      expect(box.left, `${id} >= reach left`).toBeGreaterThanOrEqual(reach.left + LAYOUT_PAD - 1.5)
      expect(box.right, `${id} <= reach right`).toBeLessThanOrEqual(reach.left + reach.width - LAYOUT_PAD + 1.5)
      expect(box.top, `${id} >= reach top`).toBeGreaterThanOrEqual(reach.top + LAYOUT_PAD - 1.5)
      expect(box.bottom, `${id} <= reach bottom`).toBeLessThanOrEqual(reach.top + reach.height - LAYOUT_PAD + 1.5)
    }
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// E4: Picture with caption beside it (right and left), Y46 vs cell-height clamp, idempotent
// =================================================================================================

test.describe('E4: picture with caption beside it in a Grid frame', () => {
  test('E4: right and left captions — (a) Y46 alone enough and (b) tall portrait clamped to cell side; arranging again or nudging frame changes no card', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 560, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const gap = captionGap(14)
    const colLeft = (c: number) => f.left + LAYOUT_PAD + c * (cell + LAYOUT_GAP)

    const o = await openBoard(page, [f], [
      // Row 0: (a) Y46 alone enough (landscape 200x100 + side caption 100w), right and left;
      //        and (b) tall portrait (100x300 + side caption 50w) on right.
      imageRec('landR', 0, 0, { frameId: 'f1', assetId: 'a-wide', scaleX: 1, scaleY: 1 }),
      textRec('capLandR', 0, 0, 'Right note', { frameId: 'f1', captionOf: 'landR', captionSide: 'right', fontSize: 14, width: 100 }),
      imageRec('landL', 0, 0, { frameId: 'f1', assetId: 'a-wide', scaleX: 1, scaleY: 1 }),
      textRec('capLandL', 0, 0, 'Left note', { frameId: 'f1', captionOf: 'landL', captionSide: 'left', fontSize: 14, width: 100 }),
      imageRec('tallR', 0, 0, { frameId: 'f1', assetId: 'a-slim', scaleX: 1, scaleY: 1 }),
      textRec('capTallR', 0, 0, 'Tall right caption', { frameId: 'f1', captionOf: 'tallR', captionSide: 'right', fontSize: 14, width: 50 }),
      // Row 1: (b) tall portrait (100x300 + side caption 50w) on left.
      imageRec('tallL', 0, 0, { frameId: 'f1', assetId: 'a-slim', scaleX: 1, scaleY: 1 }),
      textRec('capTallL', 0, 0, 'Tall left caption', { frameId: 'f1', captionOf: 'tallL', captionSide: 'left', fontSize: 14, width: 50 }),
    ])

    const origin = o.at(0, 0)
    const boxOf = async (id: string) => {
      const r = (await probeCardRect(page, id))!
      return { left: r.left - origin.x, top: r.top - origin.y, right: r.right - origin.x, bottom: r.bottom - origin.y, width: r.width, height: r.height }
    }

    const doc = await probeDoc(page)
    const pairs: Array<{ pic: string; cap: string; side: 'right' | 'left'; col: number; clamped: boolean }> = [
      { pic: 'landR', cap: 'capLandR', side: 'right', col: 0, clamped: false },
      { pic: 'landL', cap: 'capLandL', side: 'left', col: 1, clamped: false },
      { pic: 'tallR', cap: 'capTallR', side: 'right', col: 2, clamped: true },
      { pic: 'tallL', cap: 'capTallL', side: 'left', col: 0, clamped: true },
    ]

    for (const pair of pairs) {
      const pRec = objOf(doc, pair.pic)
      const cRec = objOf(doc, pair.cap)
      const pBox = await boxOf(pair.pic)
      const cBox = await boxOf(pair.cap)
      const pw = imageWidth(pRec)
      const ph = imageHeight(pRec)
      const cw = cRec.width!

      // Picture + gap + caption is exactly the slot's width (E4).
      expect(pw + gap + cw, `${pair.pic} total width`).toBeCloseTo(cell, 0)
      expect(Math.min(pBox.left, cBox.left), `${pair.pic} slot left`).toBeCloseTo(colLeft(pair.col), 0)
      expect(Math.max(pBox.right, cBox.right), `${pair.pic} slot right`).toBeCloseTo(colLeft(pair.col) + cell, 0)

      // Picture is no taller than the cell's side; for tall portrait it hits cell height and caption takes the rest.
      expect(ph, `${pair.pic} height <= cell`).toBeLessThanOrEqual(cell + 0.5)
      if (pair.clamped) {
        const expectedPicW = cell * (PIC_SLIM.width / PIC_SLIM.height) // 50
        expect(ph, `${pair.pic} clamped height`).toBeCloseTo(cell, 0)
        expect(pw, `${pair.pic} clamped width`).toBeCloseTo(expectedPicW, 0)
        expect(cw, `${pair.cap} takes rest of slot`).toBeCloseTo(cell - gap - expectedPicW, 0)
      } else {
        expect(ph, `${pair.pic} under cell`).toBeLessThan(cell - 20)
      }

      // Caption starts level with the picture's top (Y49), and sits on its side separated by captionGap.
      expect(cRec.top, `${pair.cap} top === pic top`).toBeCloseTo(pRec.top, 0)
      if (pair.side === 'right') expect(cBox.left - pBox.right, `${pair.cap} right gap`).toBeCloseTo(gap, 0)
      else expect(pBox.left - cBox.right, `${pair.cap} left gap`).toBeCloseTo(gap, 0)
    }

    // Arranging again changes no card (Y14).
    await commitStep(page)
    expect(await probeDoc(page)).toEqual(doc)
    expect((await probeState(page)).undoDepth).toBe(0)

    // Nudging the frame by dragging its label keeps every picture scale and caption width identical (Y14, M1).
    await row(page, 'f1').click()
    const lbl = labelOf(o, f)
    await drag(page, lbl, { x: lbl.x + 40, y: lbl.y + 25 })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f1').left).toBeGreaterThan(f.left + 20)
    const afterNudge = await probeDoc(page)
    const dx = frameOf(afterNudge, 'f1').left - f.left
    const dy = frameOf(afterNudge, 'f1').top - f.top
    for (const pair of pairs) {
      expect(objOf(afterNudge, pair.pic).scaleX, `${pair.pic} scaleX`).toBeCloseTo(objOf(doc, pair.pic).scaleX!, 5)
      expect(objOf(afterNudge, pair.pic).scaleY, `${pair.pic} scaleY`).toBeCloseTo(objOf(doc, pair.pic).scaleY!, 5)
      expect(objOf(afterNudge, pair.cap).width, `${pair.cap} width`).toBeCloseTo(objOf(doc, pair.cap).width!, 1)
      expect(objOf(afterNudge, pair.pic).left - objOf(doc, pair.pic).left, `${pair.pic} dx`).toBeCloseTo(dx, 1)
      expect(objOf(afterNudge, pair.pic).top - objOf(doc, pair.pic).top, `${pair.pic} dy`).toBeCloseTo(dy, 1)
    }
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// G2: span: 2 in a Grid frame (takes 2 cells + gap, wraps leaving empty cell, 1 cell when 1 col)
// =================================================================================================

test.describe('G2: span: 2 in a Grid frame', () => {
  test('G2: span: 2 takes two cells and a gap, wraps with one cell left leaving it empty, and becomes one cell when one column shows', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 520, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const slot2 = 2 * cell + LAYOUT_GAP // 312

    const o = await openBoard(page, [f], [
      imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      // Only 1 cell left in row 0 -> 'wide' must start row 1 (cols 0-1), leaving row 0 col 2 empty!
      imageRec('wide', 0, 0, { frameId: 'f1', assetId: 'a-short', span: 2 }),
      // 'd' follows 'wide' in row 1 col 2 (must NOT move up into row 0 col 2).
      imageRec('d', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
    ])

    const doc = await probeDoc(page)
    const a = objOf(doc, 'a')
    const b = objOf(doc, 'b')
    const wide = objOf(doc, 'wide')
    const d = objOf(doc, 'd')

    const row0Top = f.top + LAYOUT_PAD
    const row1Top = row0Top + cell + LAYOUT_GAP
    const wideH = slot2 * (PIC_SHORT.height / PIC_SHORT.width)

    expect(a.left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(a.top).toBeCloseTo(row0Top, 1)
    expect(b.left).toBeCloseTo(f.left + LAYOUT_PAD + cell + LAYOUT_GAP, 1)
    expect(b.top).toBeCloseTo(row0Top, 1)

    expect(imageWidth(wide)).toBeCloseTo(slot2, 1)
    expect(imageHeight(wide)).toBeCloseTo(wideH, 1)
    expect(wide.left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
    expect(wide.top).toBeCloseTo(row1Top + (cell - wideH) / 2, 1)

    expect(d.left).toBeCloseTo(f.left + LAYOUT_PAD + 2 * (cell + LAYOUT_GAP), 1)
    expect(d.top).toBeCloseTo(row1Top, 1)

    // With one column showing (width 232 -> shownColumns(232, 3) === 1, cell = 200), span: 2 is one cell.
    const narrow = frameRec('f-narrow', 60, 60, 232, 520, { layout: 'grid', columns: 3 })
    expect(shownColumns(narrow.width, 3)).toBe(1)
    const cell1 = columnWidth(narrow.width, 3)
    const o2 = await openBoard(page, [narrow], [
      imageRec('wide1', 0, 0, { frameId: 'f-narrow', assetId: 'a-short', span: 2 }),
      imageRec('next1', 0, 0, { frameId: 'f-narrow', assetId: 'a-sq' }),
    ])
    const narrowDoc = await probeDoc(page)
    expect(imageWidth(objOf(narrowDoc, 'wide1'))).toBeCloseTo(cell1, 1)
    expect(objOf(narrowDoc, 'wide1').left).toBeCloseTo(narrow.left + LAYOUT_PAD, 1)
    expect(objOf(narrowDoc, 'next1').top).toBeCloseTo(narrow.top + LAYOUT_PAD + cell1 + LAYOUT_GAP, 1)

    expect(o.errors).toEqual([])
    expect(o2.errors).toEqual([])
  })
})

// =================================================================================================
// E2: Columns stepper for Grid, bounds, undo, and remembered masonry columns
// =================================================================================================

test.describe('E2: Columns stepper in Grid and remembered masonry columns', () => {
  test('E2: Columns stepper shows for Grid, + disables at what fits, each change is one undo step; remembered masonry columns survive Grid and out-of-range ones are dealt back in Masonry', async ({ page }) => {
    // Frame 450 wide: fits 3 cols (416 <= 450) but not 4 (548 > 450).
    const fFit = frameRec('f-fit', 80, 80, 450, 420, { layout: 'grid', columns: 3 })
    expect(shownColumns(fFit.width, 3)).toBe(3)
    expect(shownColumns(fFit.width, 4)).toBe(3)
    const o1 = await openBoard(page, [fFit], [
      imageRec('a', 0, 0, { frameId: 'f-fit', assetId: 'a-sq' }),
      imageRec('b', 0, 0, { frameId: 'f-fit', assetId: 'a-sq' }),
      imageRec('c', 0, 0, { frameId: 'f-fit', assetId: 'a-sq' }),
    ])

    await row(page, 'f-fit').click()
    await expect(columnsGroup(page)).toBeVisible()
    await expect(columnsValue(page)).toHaveText('3')
    await expect(moreColumnsBtn(page)).toBeDisabled()
    await expect(fewerColumnsBtn(page)).toBeEnabled()

    // Lower 3 -> 2: one undo step, c wraps to row 1 col 0, + enables.
    await clickColumns(page, 'fewer')
    await expect(columnsValue(page)).toHaveText('2')
    await expect(moreColumnsBtn(page)).toBeEnabled()
    expect((await probeState(page)).undoDepth).toBe(1)
    const doc2 = await probeDoc(page)
    const cell2 = columnWidth(fFit.width, 2)
    expect(objOf(doc2, 'c').left).toBeCloseTo(fFit.left + LAYOUT_PAD, 1)
    expect(objOf(doc2, 'c').top).toBeCloseTo(fFit.top + LAYOUT_PAD + cell2 + LAYOUT_GAP, 1)

    // Undo restores 3 columns in one step.
    await undoButton(page).click()
    await expect(columnsValue(page)).toHaveText('3')
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(objOf(await probeDoc(page), 'c').top).toBeCloseTo(fFit.top + LAYOUT_PAD, 1)

    // Widen frame past 560 -> + enables!
    const mr = (await probeControls(page))!.coords.mr!
    await drag(page, mr, { x: mr.x + 160, y: mr.y })
    await expect.poll(async () => frameOf(await probeDoc(page), 'f-fit').width).toBeGreaterThan(560)
    await expect(moreColumnsBtn(page)).toBeEnabled()

    // Part 2: Remembered masonry columns survive switching to Grid and lowering Grid's column count;
    // returning to Masonry deals cards whose remembered column no longer exists (M4).
    const fMem = frameRec('f-mem', 60, 60, 668, 480, { layout: 'masonry', columns: 4 })
    const o2 = await openBoard(page, [fMem], [
      imageRec('m1', 0, 0, { frameId: 'f-mem', assetId: 'a-sq', column: 3 }),
      imageRec('m2', 0, 0, { frameId: 'f-mem', assetId: 'a-sq', column: 1 }),
      imageRec('m3', 0, 0, { frameId: 'f-mem', assetId: 'a-sq', column: 0 }),
    ])
    await row(page, 'f-mem').click()
    await chooseLayout(page, 'Grid')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f-mem').layout).toBe('grid')
    await expect(columnsValue(page)).toHaveText('4')
    expect(membersOf(await probeDoc(page), 'f-mem').map((m) => m.column)).toEqual([3, 1, 0])

    // Lower 4 -> 3 -> 2 in Grid: stored masonry columns untouched!
    await clickColumns(page, 'fewer')
    await expect(columnsValue(page)).toHaveText('3')
    expect(membersOf(await probeDoc(page), 'f-mem').map((m) => m.column)).toEqual([3, 1, 0])
    await clickColumns(page, 'fewer')
    await expect(columnsValue(page)).toHaveText('2')
    expect(membersOf(await probeDoc(page), 'f-mem').map((m) => m.column)).toEqual([3, 1, 0])

    // Back to Masonry (with 2 columns): m1 (remembered 3) is dealt to col 0; m2 stays col 1; m3 stays col 0.
    await chooseLayout(page, 'Masonry')
    await expect.poll(async () => frameOf(await probeDoc(page), 'f-mem').layout).toBe('masonry')
    const back = await probeDoc(page)
    expect(objOf(back, 'm1').column).toBe(0)
    expect(objOf(back, 'm2').column).toBe(1)
    expect(objOf(back, 'm3').column).toBe(0)
    expect(objOf(back, 'm3').top).toBeGreaterThan(objOf(back, 'm1').top)

    expect(o1.errors).toEqual([])
    expect(o2.errors).toEqual([])
  })
})

// =================================================================================================
// E5: Dropping back in place changes nothing; then real reorder
// =================================================================================================

test.describe('E5: dropping back in place and reordering in a Grid frame', () => {
  test('E5: nudging a note, square picture, narrow portrait or captioned picture back onto its place makes no undo step and no write; dragging last onto left half of first reorders in one step', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 560, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const o = await openBoard(page, [f], [
      textRec('note', 0, 0, 'A note', { frameId: 'f1', fontSize: 18 }),
      imageRec('sq', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('tall', 0, 0, { frameId: 'f1', assetId: 'a-tall' }),
      imageRec('capImg', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      textRec('cap', 0, 0, 'Caption below', { frameId: 'f1', captionOf: 'capImg', fontSize: 14 }),
    ])

    // Confirm grid arranged (portrait is narrower than cell).
    const before = await probeDoc(page)
    expect(imageWidth(objOf(before, 'tall'))).toBeCloseTo(cell * 0.5, 1)
    const idbBefore = await snapshotIdb(page)

    for (const id of ['note', 'sq', 'tall', 'capImg'] as const) {
      const p = (await probeProxy(page, id))!
      const cx = p.left + (p.width * p.scaleX) / 2
      const cy = p.top + (p.height * p.scaleY) / 2
      // The note moves away from the picture beside it: cards in a grid are 12 apart, inside the 14 px reach of
      // caption snapping, and a note let go that near a picture becomes its caption (a rule of its own).
      const dx = id === 'note' ? -5 : 5
      await dragScene(page, o, { x: cx, y: cy }, { x: cx + dx, y: cy + 4 })
      await page.waitForTimeout(120)
      expect(await probeDoc(page), `drop back ${id}`).toEqual(before)
      expect((await probeState(page)).undoDepth, `undoDepth ${id}`).toBe(0)
      expect((await probeState(page)).dirty, `dirty ${id}`).toBe(false)
    }

    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(idbBefore)

    // Real reorder: drag last card (capImg) onto left half of first card (note).
    const note = objOf(before, 'note')
    await dragCard(page, o, 'capImg', { x: note.left + 20, y: note.top + 12 })
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['capImg', 'note', 'sq', 'tall'])
    expect((await probeState(page)).undoDepth).toBe(1)

    // Undo puts it back.
    await undoButton(page).click()
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['note', 'sq', 'tall', 'capImg'])
    expect(await probeDoc(page)).toEqual(before)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// Y23–Y25: Joining and leaving a Grid frame
// =================================================================================================

test.describe('Y23–Y25: joining and leaving a Grid frame', () => {
  test('Y23–Y25: dragging a loose picture in lands under the pointer at cell size; dragging a card out keeps its grid size and closes up the rest', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 480, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const o = await openBoard(page, [f], [
      imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('loose', 640, 120, { assetId: 'a-tall', scaleX: 1, scaleY: 1 }),
    ])

    const bBefore = objOf(await probeDoc(page), 'b')
    expect(bBefore.left).toBeCloseTo(f.left + LAYOUT_PAD + cell + LAYOUT_GAP, 1)
    // Drag loose onto left half of b -> order [a, loose, b, c], loose fitted to cell square!
    await dragCard(page, o, 'loose', { x: bBefore.left + 20, y: bBefore.top + cell / 2 })
    await expect.poll(async () => objOf(await probeDoc(page), 'loose').frameId).toBe('f1')
    const afterJoin = await probeDoc(page)
    expect(membersOf(afterJoin, 'f1').map((m) => m.id)).toEqual(['a', 'loose', 'b', 'c'])
    expect(imageHeight(objOf(afterJoin, 'loose'))).toBeCloseTo(cell, 1)
    expect(imageWidth(objOf(afterJoin, 'loose'))).toBeCloseTo(cell * 0.5, 1)
    expect(objOf(afterJoin, 'c').top).toBeCloseTo(f.top + LAYOUT_PAD + cell + LAYOUT_GAP, 1)

    // Drag loose out of the grid -> keeps grid size, remaining cards close up into row 0!
    await dragCard(page, o, 'loose', { x: 700, y: 260 })
    await expect.poll(async () => objOf(await probeDoc(page), 'loose').frameId).toBeUndefined()
    const afterLeave = await probeDoc(page)
    expect(membersOf(afterLeave, 'f1').map((m) => m.id)).toEqual(['a', 'b', 'c'])
    expect(imageHeight(objOf(afterLeave, 'loose'))).toBeCloseTo(cell, 1)
    expect(imageWidth(objOf(afterLeave, 'loose'))).toBeCloseTo(cell * 0.5, 1)
    expect(objOf(afterLeave, 'c').top).toBeCloseTo(f.top + LAYOUT_PAD, 1)
    expect(objOf(afterLeave, 'c').left).toBeCloseTo(f.left + LAYOUT_PAD + 2 * (cell + LAYOUT_GAP), 1)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// Y22, Y47, Y48 in a Grid frame
// =================================================================================================

test.describe('Y22, Y47, Y48: typing, new text and Undo/Redo in a Grid frame', () => {
  test('Y22: typing in a note that is already a grid member grows its row and moves rows below while typing', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const f = frameRec('f1', 60, 60, 506, 560, { layout: 'grid', columns: 3 })
    const o = await openBoard(page, [f], [
      textRec('t1', 0, 0, 'One line', { frameId: 'f1', fontSize: 18 }),
      imageRec('p1', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('p2', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('r1', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
    ])

    const initialR1Doc = objOf(await probeDoc(page), 'r1')
    const initialR1Screen = (await probeCardRect(page, 'r1'))!
    expect(initialR1Doc.top).toBeCloseTo(f.top + LAYOUT_PAD + columnWidth(f.width, 3) + LAYOUT_GAP, 1)

    const t1Rect = (await probeCardRect(page, 't1'))!
    await page.mouse.dblclick(t1Rect.left + 16, t1Rect.top + 10)
    await expect.poll(async () => (await probeState(page)).editing).toBe(true)

    await page.keyboard.press('End')
    await page.keyboard.type('\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8\nLine 9\nLine 10')

    // Row 1 moves down live WHILE editing, with no board undo step yet!
    await expect.poll(async () => (await probeCardRect(page, 'r1'))!.top).toBeGreaterThan(initialR1Screen.top + 40)
    expect((await probeState(page)).editing).toBe(true)
    expect((await probeState(page)).undoDepth).toBe(0)

    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(objOf(await probeDoc(page), 'r1').top).toBeGreaterThan(initialR1Doc.top + 40)

    await undoButton(page).click()
    await expect.poll(async () => objOf(await probeDoc(page), 't1').text).toBe('One line')
    expect(objOf(await probeDoc(page), 'r1').top).toBeCloseTo(initialR1Doc.top, 1)
    expect(o.errors).toEqual([])
  })

  test('Y47: a new text started between grid cards floats while typing and joins on leave as one undo step; left empty changes nothing', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 520, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const o = await openBoard(page, [f], [
      imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
      imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
    ])

    const before = await probeDoc(page)
    const bDoc = objOf(before, 'b')
    expect(bDoc.left).toBeCloseTo(f.left + LAYOUT_PAD + cell + LAYOUT_GAP, 1)
    const bCardBefore = (await probeCardRect(page, 'b'))!

    // Click in the gap just left of b (nearest b, its left half: before b) -> floats while typing; nothing moves,
    // frameId undefined. A press of the Text tool on a card selects the card, so the press is in the gap.
    await startTextAt(page, o, bDoc.left - 4, bDoc.top + 40)
    const id = await selectedId(page)
    await page.keyboard.type('Between a and b')
    expect(objOf(await probeDoc(page), id).frameId).toBeUndefined()
    expect(await probeCardRect(page, 'b')).toEqual(bCardBefore)
    expect((await probeState(page)).undoDepth).toBe(0)

    // Leave edit: joins between a and b at cell width, pushing c to row 1 col 0, as one undo step.
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    const after = await probeDoc(page)
    expect((await probeState(page)).undoDepth).toBe(1)
    expect(membersOf(after, 'f1').map((m) => m.id)).toEqual(['a', id, 'b', 'c'])
    expect(objOf(after, id).width).toBeCloseTo(cell, 1)
    expect(objOf(after, id).top).toBeCloseTo(f.top + LAYOUT_PAD, 1)

    // Undo takes it away and restores board; Redo brings it back.
    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    expect(await probeDoc(page)).toEqual(before)
    await redoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(await probeDoc(page)).toEqual(after)
    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    // The Undo above is itself a change to save: wait for it, so "not dirty" below is about the empty text.
    await expect.poll(async () => (await probeState(page)).dirty, { timeout: AUTOSAVE_QUIET_MS + 5000 }).toBe(false)

    // Left empty: nothing changed (no card, no undo step, not dirty).
    await startTextAt(page, o, bDoc.left - 4, bDoc.top + 40)
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await probeState(page)).editing).toBe(false)
    expect(await probeDoc(page)).toEqual(before)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    expect(o.errors).toEqual([])
  })

  test('Y48: Undo and Redo of a reorder in a Grid frame restore the board exactly', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 520, { layout: 'grid', columns: 3 })
    const o = await openBoard(page, [f], [
      imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-tall' }),
      textRec('b', 0, 0, 'A note in col 1', { frameId: 'f1', fontSize: 18 }),
      imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-wide' }),
      imageRec('d', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
    ])

    const before = await probeDoc(page)
    const a = objOf(before, 'a')
    expect(a.left).toBeGreaterThanOrEqual(f.left + LAYOUT_PAD - 1)
    // Reorder: drag d onto left half of a -> [d, a, b, c].
    await dragCard(page, o, 'd', { x: a.left + 10, y: a.top + 40 })
    await expect.poll(async () => membersOf(await probeDoc(page), 'f1').map((m) => m.id)).toEqual(['d', 'a', 'b', 'c'])
    const after = await probeDoc(page)

    await undoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(0)
    expect(await probeDoc(page)).toEqual(before)

    await redoButton(page).click()
    await expect.poll(async () => (await probeState(page)).undoDepth).toBe(1)
    expect(await probeDoc(page)).toEqual(after)
    expect(o.errors).toEqual([])
  })
})

// =================================================================================================
// E6: Arrivals without a point (paste with pointer off canvas, and proposal with only `in`)
// =================================================================================================

test.describe('E6: arrivals without a point go last in a Grid frame', () => {
  test.describe('paste off canvas (serial for clipboard)', () => {
    test.describe.configure({ mode: 'serial' })

    test('E6: pasting with the pointer off the canvas puts the copy last in the Grid frame', async ({ page }) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.setViewportSize({ width: 1280, height: 800 })
      // Viewport centre is near (640, 400): place f1 at (580, 300) so cell 0 ('a') covers (596..746, 316..466),
      // putting the view centre right over the LEFT HALF of the FIRST card 'a'!
      const f = frameRec('f1', 580, 300, 506, 420, { layout: 'grid', columns: 3 })
      const cell = columnWidth(f.width, 3) // 150
      const o = await openBoard(page, [f], [
        imageRec('a', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
        imageRec('b', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
        imageRec('c', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
        imageRec('loose', 120, 120, { assetId: 'a-wide', scaleX: 0.5, scaleY: 0.5 }),
      ])

      // Confirm arranged before pasting.
      expect(objOf(await probeDoc(page), 'a').left).toBeCloseTo(f.left + LAYOUT_PAD, 1)

      await row(page, 'loose').click()
      await page.keyboard.press('Control+c')
      // Move pointer off the canvas onto the top header so Editor.pointer becomes null.
      const headerBox = (await page.locator('header').boundingBox())!
      await page.mouse.move(headerBox.x + headerBox.width / 2, headerBox.y + headerBox.height / 2)
      await page.keyboard.press('Control+v')

      await expect.poll(async () => (await probeDoc(page)).objects.length).toBe(5)
      const after = await probeDoc(page)
      const members = membersOf(after, 'f1')
      expect(members).toHaveLength(4)
      expect(members.slice(0, 3).map((m) => m.id)).toEqual(['a', 'b', 'c'])
      const pasted = members[3]!
      // Placed last -> row 1, col 0.
      expect(pasted.left).toBeCloseTo(f.left + LAYOUT_PAD, 1)
      expect(pasted.top).toBeCloseTo(f.top + LAYOUT_PAD + cell + LAYOUT_GAP + (cell - cell * 0.5) / 2, 1)
      expect(o.errors).toEqual([])
    })
  })

  test('E6: a card added by a proposal with only "in" goes last in the Grid frame (vault folder)', async ({ browser }) => {
    const boardFile = 'Grid sheet.board.jsonl'
    const frameW = 506 // 3 cols of 150
    const cell = columnWidth(frameW, 3)
    const initial: BoardState = {
      title: 'Grid sheet',
      frames: [{ id: 'f-grid', name: 'Sheet', code: 'F3', left: 60, top: 60, width: frameW, height: 500, layout: 'grid', columns: 3 }],
      objects: [
        { type: 'text', id: 'c1', code: 'K4', frameId: 'f-grid', text: 'First', left: 0, top: 0, angle: 0, width: cell, fontSize: 18 },
        { type: 'text', id: 'c2', code: 'C6', frameId: 'f-grid', text: 'Second', left: 0, top: 0, angle: 0, width: cell, fontSize: 18 },
        { type: 'text', id: 'c3', code: 'GQ', frameId: 'f-grid', text: 'Third', left: 0, top: 0, angle: 0, width: cell, fontSize: 18 },
      ],
    }
    const seeded = writeBoardFile(initial, { id: 'board-grid-e6', savedBy: 'test-seed' })
    if (!seeded) throw new Error('writeBoardFile failed')
    const vault = await startVaultProcess({
      folderName: 'GridStudio',
      seedBoardFile: { fileName: boardFile, text: seeded },
    })
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    await ownBoardsOnly(context)
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    try {
      await openBoardAddress(page, vault)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(page.locator('.scene-layer [data-id="c1"]')).toBeVisible()
      await waitLiveConnected(vault)

      const proposal = await sendProposal(vault, boardFile, {
        reason: 'Add a fourth card to the grid',
        changes: [{ kind: 'add-text', words: 'Proposed arrival', place: { in: 'F3' } }],
      })
      await expect(pendingMark(page, proposal.id, 1)).toBeVisible()

      await proposalsButton(page, 1).click()
      await expect(proposalsPanel(page)).toBeVisible()
      await rowAcceptButton(proposalRow(page, proposal.id, 1), 1).click()

      await expect(page.locator('.scene-layer').getByText('Proposed arrival')).toBeVisible()
      await waitVaultSaved(page, 'GridStudio')

      const saved = readVaultBoard(vault.folder)?.parsed.board
      expect(saved).toBeDefined()
      const members = saved!.objects.filter((o) => o.frameId === 'f-grid')
      expect(members).toHaveLength(4)
      expect(members.slice(0, 3).map((m) => m.id)).toEqual(['c1', 'c2', 'c3'])
      const arrived = members[3] as TextRecord
      expect(arrived.text).toContain('Proposed arrival')
      expect(arrived.width).toBeCloseTo(cell, 1)
      expect(arrived.left).toBeCloseTo(60 + LAYOUT_PAD, 1)
      expect(arrived.top).toBeCloseTo(60 + LAYOUT_PAD + cell + LAYOUT_GAP, 1)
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

// =================================================================================================
// E7 and Y31: Reload with no write, and stored order equals visual row-by-row order
// =================================================================================================

test.describe('E7, Y31: saving, reloading without writing, and stored order matching visual order', () => {
  test('E7, Y31: opening and reloading a Grid board writes nothing and keeps exact positions; stored order is the visual order row by row', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    const f = frameRec('f1', 60, 60, 506, 540, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    // Seed unarranged coordinates (like an agent-made board), including a tall note, a portrait, and a span: 2 wrap.
    const objects = [
      imageRec('r0c0', 0, 0, { frameId: 'f1', assetId: 'a-tall', scaleX: 0.2, scaleY: 0.2 }),
      textRec('r0c1', 0, 0, 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8', { frameId: 'f1', fontSize: 18 }),
      imageRec('r1span', 0, 0, { frameId: 'f1', assetId: 'a-short', span: 2, scaleX: 0.2, scaleY: 0.2 }),
      imageRec('r1c2', 0, 0, { frameId: 'f1', assetId: 'a-sq', scaleX: 0.2, scaleY: 0.2 }),
      imageRec('r2c0', 0, 0, { frameId: 'f1', assetId: 'a-wide', scaleX: 0.2, scaleY: 0.2 }),
      imageRec('loose', 640, 120, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
    ]

    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await openBlank(page)
    await seedRaw(page, 2, { version: 2, title: 'Grid reload', frames: [f], objects, viewport: UNIT }, DEFAULT_ASSETS.filter((a) => a.id !== PIC_SLIM.id)) // only pictures the board shows: opening prunes the rest
    const idbBefore = await snapshotIdb(page)
    await installProbe(page)
    await openApp(page)
    const at = await sceneToPage(page, UNIT)

    // Arranged on open with NO history step and NO dirty write (Y31).
    const opened = await probeDoc(page)
    expect(imageHeight(objOf(opened, 'r0c0'))).toBeCloseTo(cell, 1)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(idbBefore)

    // Save once via an unrelated edit (move loose card).
    await drag(page, at(670, 150), at(720, 190))
    await waitSaved(page)
    const beforeReload = await probeDoc(page)
    const idbSaved = await snapshotIdb(page)

    // Reload: opens identically with NO write!
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible()
    await expect.poll(async () => (await probeDoc(page)).frames?.length).toBe(1)
    const afterReload = await probeDoc(page)
    expect(afterReload).toEqual(beforeReload)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect((await probeState(page)).dirty).toBe(false)
    await waitAutosaveQuiet(page, test.info())
    expect(await snapshotIdb(page)).toEqual(idbSaved)

    // E7: stored order is the visual order shown, row by row, left to right.
    const storedIds = membersOf(afterReload, 'f1').map((m) => m.id)
    expect(storedIds).toEqual(['r0c0', 'r0c1', 'r1span', 'r1c2', 'r2c0'])

    const rects = await Promise.all(
      storedIds.map(async (id) => ({ id, rect: (await probeCardRect(page, id))! })),
    )
    // Group visually into rows (overlapping vertical spans belong to the same row), then sort left to right.
    const rows: Array<Array<{ id: string; rect: { left: number; top: number; bottom: number } }>> = []
    for (const item of [...rects].sort((a, b) => a.rect.top - b.rect.top)) {
      const match = rows.find((r) => {
        const minTop = Math.min(...r.map((x) => x.rect.top))
        const maxBot = Math.max(...r.map((x) => x.rect.bottom))
        return item.rect.top < maxBot && item.rect.bottom > minTop
      })
      if (match) match.push(item)
      else rows.push([item])
    }
    rows.sort((a, b) => Math.min(...a.map((x) => x.rect.top)) - Math.min(...b.map((x) => x.rect.top)))
    const visualOrder = rows.flatMap((r) => r.sort((a, b) => a.rect.left - b.rect.left).map((x) => x.id))
    expect(visualOrder).toEqual(storedIds)
    expect(errors).toEqual([])
  })
})

// =================================================================================================
// Added by the implementer of Step 8c-2, for what E3 and E4 leave to the build (decisions reported):
// a turned note flows like any note, and a turned picture with a caption beside it keeps E4.
// =================================================================================================

test.describe('E3, E4 as built: turned cards in a Grid frame', () => {
  test('E3: a turned note flows: the box around it is its slot’s width (by its letter size), at the top of its cell, and arranging again changes nothing', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 420, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const colLeft = (c: number) => f.left + LAYOUT_PAD + c * (cell + LAYOUT_GAP)
    const o = await openBoard(page, [f], [
      imageRec('pic', 0, 0, { frameId: 'f1', assetId: 'a-tall' }),
      textRec('turned', 0, 0, 'A turned note with a few words on it', { frameId: 'f1', fontSize: 18, angle: 12 }),
      imageRec('after', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
    ])
    const origin = o.at(0, 0)
    const r = (await probeCardRect(page, 'turned'))!
    const box = { left: r.left - origin.x, top: r.top - origin.y, width: r.width }
    // The band a turned note is held to (engineering note of Step 8b: 3% narrower to 0.5% wider).
    expect(box.width).toBeGreaterThanOrEqual(cell * 0.97 - 1)
    expect(box.width).toBeLessThanOrEqual(cell * 1.005 + 1)
    expect(box.left).toBeCloseTo(colLeft(1), 0)
    expect(box.top).toBeCloseTo(f.top + LAYOUT_PAD, 0)
    expect(objOf(await probeDoc(page), 'turned').angle).toBeCloseTo(12, 5)

    const doc = await probeDoc(page)
    await commitStep(page)
    expect(await probeDoc(page)).toEqual(doc)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(o.errors).toEqual([])
  })

  test('E4: a turned tall picture with a caption beside it is no taller than the cell, the pair is its slot’s width, and arranging again changes nothing', async ({ page }) => {
    const f = frameRec('f1', 60, 60, 506, 420, { layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const colLeft = (c: number) => f.left + LAYOUT_PAD + c * (cell + LAYOUT_GAP)
    const o = await openBoard(page, [f], [
      imageRec('tall', 0, 0, { frameId: 'f1', assetId: 'a-slim', angle: 20 }),
      textRec('cap', 0, 0, 'Beside it', { frameId: 'f1', captionOf: 'tall', captionSide: 'right', fontSize: 14, width: 50 }),
      imageRec('next', 0, 0, { frameId: 'f1', assetId: 'a-sq' }),
    ])
    const origin = o.at(0, 0)
    const rect = async (id: string) => {
      const r = (await probeCardRect(page, id))!
      return { left: r.left - origin.x, top: r.top - origin.y, right: r.right - origin.x, bottom: r.bottom - origin.y, height: r.height }
    }
    const pic = await rect('tall')
    const cap = await rect('cap')
    expect(pic.height).toBeLessThanOrEqual(cell + 1)
    expect(pic.height).toBeCloseTo(cell, 0) // brought down to the cell's side: the caption takes the rest
    expect(Math.min(pic.left, cap.left)).toBeCloseTo(colLeft(0), 0)
    expect(Math.max(pic.right, cap.right)).toBeCloseTo(colLeft(0) + cell, 0)
    expect(cap.left - pic.right).toBeCloseTo(captionGap(14), 0)

    const doc = await probeDoc(page)
    await commitStep(page)
    expect(await probeDoc(page)).toEqual(doc)
    expect((await probeState(page)).undoDepth).toBe(0)
    expect(o.errors).toEqual([])
  })
})
