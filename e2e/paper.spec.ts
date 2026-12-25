/**
 * Real-browser tests (real Fabric, real IndexedDB, real layout) for Slice 5: paper. A text box made
 * with the Text tool sits on a padded sheet; the panel's Paper button turns it off or on for any text,
 * and the words stay exactly where they were; older boxes and captions made with Add caption stay
 * bare. There is no earlier canvas to compare these with: every expectation is stated here.
 *
 * Every other browser test starts with a storage state in which new text boxes are bare (see
 * `playwright.config.ts`); this file starts from an empty one, so a new box gets paper, as it does for
 * a person.
 */
import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { quickBoardSaves, AUTOSAVE_QUIET_MS, waitAutosaveQuiet, dbVersion, decodePng, drag, editedText, openApp, openBlank, seedMilestone1, seedRaw, snapshotIdb, storedDoc, storedWhen, waitSaved, withoutSizes } from './helpers.ts'
import type { SeedAsset, StoredBoard, StoredObject, View } from './helpers.ts'

test.beforeEach(quickBoardSaves)

test.use({ storageState: { cookies: [], origins: [] } })

const UNIT: View = { zoom: 1, panX: 0, panY: 0 }
/** `PAPER_PAD_X_EM` and `PAPER_PAD_Y_EM` in `src/model/paper.ts`. */
const PAD_X_EM = 1
const PAD_Y_EM = 0.75

const lines = (n: number) => Array.from({ length: n }, (_, i) => (i === 1 ? `Line ${i + 1}: a longer line of the review that has to wrap onto a second line` : `Line ${i + 1} of the review`)).join('\n')
const textRec = (id: string, left: number, top: number, extra: Record<string, unknown> = {}) => ({ type: 'text', id, left, top, angle: 0, text: lines(6), fontSize: 18, width: 320, ...extra })
type Block = Record<string, unknown>
const p = (text?: string): Block => (text ? { type: 'paragraph', content: [{ text }] } : { type: 'paragraph' })
const EVERY_BLOCK: Block[] = [
  { type: 'heading', level: 2, content: [{ text: 'Blue Lines' }] },
  { type: 'paragraph', content: [{ text: 'A review with ' }, { text: 'inline code', code: true }, { text: ' and more.' }] },
  { type: 'bulletList', items: [{ blocks: [p('Warm bassline')] }, { blocks: [p('Second bullet that wraps onto a second line')] }] },
  { type: 'orderedList', start: 9, items: [{ blocks: [p('nine')] }, { blocks: [p('ten')] }] },
  { type: 'taskList', items: [{ checked: true, blocks: [p('Check the remaster')] }, { checked: false, blocks: [p('Listen to side B')] }] },
  { type: 'blockquote', blocks: [p('A record that sounds like a city at night.')] },
  { type: 'divider' },
  { type: 'codeBlock', text: 'const side = "B"\nplay(side)' },
  p('The end.'),
]

interface PaperProbe {
  state: () => { viewport: View; canUndo: boolean; canRedo: boolean; dirty: boolean; selected: string[]; editing: boolean }
  select: (id: string) => void
  controls: () => Record<string, { x: number; y: number }> | null
  proxy: (id: string) => { width: number; height: number; angle: number; left: number; top: number } | null
  preview: (frameId: string) => Promise<string>
  history: () => number
  selectAll: () => void
  /** What saving would store for an object right now (during a gesture too). */
  record: (id: string) => Record<string, unknown> & { id: string }
}
declare global {
  interface Window {
    __paper: PaperProbe
  }
}

interface PaperObjLike {
  width: number
  height: number
  angle: number
  left: number
  top: number
  oCoords: Record<string, { x: number; y: number }>
}

interface PaperEditorLike {
  getViewport: () => View
  history: { canUndo: boolean; canRedo: boolean; index: number }
  autosaver: { hasUnsavedChanges: boolean }
  canvas: {
    getActiveObjects: () => PaperObjLike[]
    getActiveObject: () => PaperObjLike | null | undefined
    getObjects: () => PaperObjLike[]
    upperCanvasEl: HTMLElement
  }
  getState: () => { editingText: boolean }
  selectLayer: (id: string) => void
  selectAll: () => void
  startFrameTour: () => { renderFrame: (frameId: string, signal: AbortSignal) => Promise<string> } | null
}

interface PaperProbeTools {
  idOf: (o: PaperObjLike) => string
  toRecord: (o: PaperObjLike | undefined) => Record<string, unknown> & { id: string }
}

/** A probe on the app's editor (this test hook only). */
async function installProbe(page: Page) {
  await page.addInitScript(() => {
    Object.assign(window, {
      __yurifulOnEditorInit: (ed: PaperEditorLike, { idOf, toRecord }: PaperProbeTools) => {
        window.__paper = {
          state: () => ({
            viewport: ed.getViewport(),
            canUndo: ed.history.canUndo,
            canRedo: ed.history.canRedo,
            dirty: ed.autosaver.hasUnsavedChanges,
            selected: ed.canvas.getActiveObjects().map((o) => idOf(o)),
            editing: ed.getState().editingText,
          }),
          select: (id) => ed.selectLayer(id),
          controls: () => {
            const a = ed.canvas.getActiveObject()
            if (!a) return null
            const r = ed.canvas.upperCanvasEl.getBoundingClientRect()
            const out: Record<string, { x: number; y: number }> = {}
            for (const [k, c] of Object.entries(a.oCoords)) out[k] = { x: r.left + c.x, y: r.top + c.y }
            return out
          },
          proxy: (id) => {
            const o = ed.canvas.getObjects().find((x) => idOf(x) === id)
            return o ? { width: o.width, height: o.height, angle: o.angle, left: o.left, top: o.top } : null
          },
          preview: async (frameId) => {
            ed.selectLayer(frameId)
            const tour = ed.startFrameTour()
            if (!tour) throw new Error('no tour')
            return tour.renderFrame(frameId, new AbortController().signal)
          },
          history: () => ed.history.index,
          selectAll: () => ed.selectAll(),
          record: (id) => toRecord(ed.canvas.getObjects().find((x) => idOf(x) === id)),
        }
      },
    })
  })
}

async function open(page: Page, objects: unknown[], opts: { frames?: unknown[]; view?: View; assets?: SeedAsset[]; version?: 1 | 2 | 3 } = {}) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openBlank(page)
  const frames = opts.frames ?? []
  const viewport = opts.view ?? UNIT
  const rich = objects.some((o) => ['blocks', 'height', 'surface'].some((k) => (o as Record<string, unknown>)[k] !== undefined))
  const version = opts.version ?? (rich ? 3 : frames.length > 0 || opts.assets ? 2 : 1)
  if (version === 1) await seedMilestone1(page, { version: 1, title: 'Paper', objects, viewport }, opts.assets)
  else await seedRaw(page, version, { version, title: 'Paper', frames, objects, viewport }, opts.assets)
  await installProbe(page)
  await openApp(page)
  return { errors }
}

const probe = (page: Page) => page.evaluate(() => window.__paper.state())

async function pt(page: Page, x: number, y: number) {
  const view = (await probe(page)).viewport
  const box = (await page.locator('.canvas-host').boundingBox())!
  return { x: box.x + x * view.zoom + view.panX, y: box.y + y * view.zoom + view.panY }
}

const byId = (doc: StoredBoard, id: string): StoredObject & Record<string, unknown> => {
  const found = doc.objects.find((o) => o.id === id)
  if (!found) throw new Error(`no object ${id}`)
  return withoutSizes(found as StoredObject & Record<string, unknown>)
}
const texts = (doc: StoredBoard) => doc.objects.filter((o) => o.type === 'text') as Array<StoredObject & Record<string, unknown>>

async function selectById(page: Page, id: string) {
  await page.evaluate((id) => window.__paper.select(id), id)
  await expect.poll(async () => (await probe(page)).selected).toEqual([id])
}

async function handle(page: Page, key: string) {
  const c = await page.evaluate(() => window.__paper.controls())
  if (!c?.[key]) throw new Error(`no ${key} handle`)
  return c[key]!
}

const paperButton = (page: Page) => page.getByRole('button', { name: 'Paper', exact: true })

/** The middle of every character of a card on the page (its box's middle, however it is turned), and the card's look. */
function glyphs(page: Page, id: string) {
  return page.evaluate((id) => {
    const card = document.querySelector<HTMLElement>(`.scene-text[data-id="${id}"]`)!
    const body = card.firstElementChild as HTMLElement
    const out: number[][] = []
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      for (let i = 0; i < (n as Text).data.length; i++) {
        range.setStart(n, i)
        range.setEnd(n, i + 1)
        const r = range.getBoundingClientRect()
        out.push([r.left + r.width / 2, r.top + r.height / 2])
      }
    }
    return out
  }, id)
}

function expectSameGlyphs(a: number[][], b: number[][], tolerance = 0.5) {
  expect(a.length).toBe(b.length)
  let worst = 0
  a.forEach((g, i) => (worst = Math.max(worst, Math.abs(g[0]! - b[i]![0]!), Math.abs(g[1]! - b[i]![1]!))))
  expect(worst).toBeLessThanOrEqual(tolerance)
}

const look = (page: Page, id: string) =>
  page.evaluate((id) => {
    const card = document.querySelector<HTMLElement>(`.scene-text[data-id="${id}"]`)!
    const cs = getComputedStyle(card)
    return { paper: card.classList.contains('has-paper'), background: cs.backgroundColor, shadow: cs.boxShadow, padding: cs.padding }
  }, id)

// ---- the plan's acceptance tests ------------------------------------------------------------------

test('new-box-has-paper-old-box-and-new-caption-stay-bare', async ({ page }) => {
  const image = { type: 'image', id: 'img', assetId: 'a1', left: 700, top: 120, angle: 0, scaleX: 1, scaleY: 1 }
  const old = textRec('old', 100, 400, { text: 'Written before paper' })
  const { errors } = await open(page, [old, image], { assets: [{ id: 'a1', name: 'a.png', width: 200, height: 120 }] })
  // A board from before paper: its text is bare, and opening it wrote nothing.
  const before = await snapshotIdb(page)
  expect(await look(page, 'old')).toMatchObject({ paper: false, background: 'rgba(0, 0, 0, 0)', shadow: 'none' })
  expect(await dbVersion(page)).toBe(2)
  // A new box left blank: the Paper button shows it has paper and toggles every time; left blank, discarded with nothing written.
  await page.keyboard.press('t')
  const blankAt = await pt(page, 150, 120)
  await page.mouse.click(blankAt.x, blankAt.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  const showing = async () => ({ pressed: await paperButton(page).getAttribute('aria-pressed'), paper: await page.locator('.scene-text.is-editing').evaluate((el) => el.classList.contains('has-paper')) })
  expect(await showing()).toEqual({ pressed: 'true', paper: true })
  for (const on of [false, true, false]) {
    await paperButton(page).click()
    await expect.poll(showing).toEqual({ pressed: String(on), paper: on })
  }
  await page.keyboard.press('Escape')
  await page.waitForTimeout(AUTOSAVE_QUIET_MS + 300)
  expect(await snapshotIdb(page)).toEqual(before)
  expect(await dbVersion(page)).toBe(2)
  // A click-created box: paper, stored, and its first save upgrades the database in the same step.
  await page.keyboard.press('t')
  const clickAt = await pt(page, 150, 120)
  await page.mouse.click(clickAt.x, clickAt.y)
  await page.keyboard.type('clicked')
  const typed = await storedWhen(page, (d) => texts(d).some((t) => t.text === 'clicked'))
  const clicked = texts(typed).find((t) => t.text === 'clicked')!
  expect(clicked.surface).toBe('card')
  expect(typed.version).toBe(3)
  expect(await dbVersion(page)).toBe(3)
  await page.keyboard.press('Escape')
  expect(await look(page, clicked.id)).toMatchObject({ paper: true })
  // Turning Paper off before typing stores the new box bare, with the words at the press point.
  await page.keyboard.press('t')
  const bareAt = await pt(page, 450, 120)
  await page.mouse.click(bareAt.x, bareAt.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await paperButton(page).click()
  await expect.poll(showing).toEqual({ pressed: 'false', paper: false })
  await page.keyboard.type('bare by choice')
  const bareDoc = await storedWhen(page, (d) => texts(d).some((t) => t.text === 'bare by choice'))
  const bareMade = texts(bareDoc).find((t) => t.text === 'bare by choice')!
  expect(bareMade).not.toHaveProperty('surface')
  expect(bareMade).toMatchObject({ left: 450, top: 120, width: 10 * (bareMade.fontSize as number) })
  await page.keyboard.press('Escape')
  // A drawn box: paper too.
  await page.keyboard.press('t')
  await drag(page, await pt(page, 150, 250), await pt(page, 450, 340))
  await page.keyboard.type('drawn')
  const drawnDoc = await storedWhen(page, (d) => texts(d).some((t) => t.text === 'drawn'))
  const drawn = texts(drawnDoc).find((t) => t.text === 'drawn')!
  expect(drawn).toMatchObject({ surface: 'card', width: 300, minHeight: 90 })
  await page.keyboard.press('Escape')
  // Add caption: bare.
  await selectById(page, 'img')
  await page.getByRole('button', { name: 'Add caption', exact: true }).click()
  await page.keyboard.type('a caption')
  const captioned = await storedWhen(page, (d) => texts(d).some((t) => t.text === 'a caption'))
  const caption = texts(captioned).find((t) => t.text === 'a caption')!
  expect(caption.captionOf).toBe('img')
  expect(caption).not.toHaveProperty('surface')
  // The old text was never touched.
  expect(byId(captioned, 'old')).toEqual(old)
  expect(errors).toEqual([])
})

test('paper-toggle-keeps-words-in-place-and-is-one-undo-step (upright and rotated, aligned, fractional font size)', async ({ page }) => {
  const frame = { id: 'f1', name: 'Spread', left: 40, top: 40, width: 960, height: 700 }
  const cases = [
    { id: 't0', angle: 30, align: 'center' as const, fontSize: 27.35, left: 180, top: 120 },
    { id: 't1', angle: 0, align: undefined, fontSize: 18, left: 180, top: 440 },
  ]
  const recs = cases.map((c) => textRec(c.id, c.left, c.top, { angle: c.angle, fontSize: c.fontSize, frameId: 'f1', ...(c.align && { align: c.align }) }))
  const { errors } = await open(page, recs, { frames: [frame] })
  for (const [i, c] of cases.entries()) {
    const rec = recs[i]!
    await selectById(page, c.id)
    const g0 = await glyphs(page, c.id)
    const h0 = await page.evaluate(() => window.__paper.history())
    await paperButton(page).click()
    const on = await storedWhen(page, (d) => byId(d, c.id).surface === 'card')
    const t1 = byId(on, c.id)
    // The words did not move or re-wrap (every glyph within half a pixel), the box grew by the padding.
    expectSameGlyphs(await glyphs(page, c.id), g0)
    expect(Math.abs((t1.width as number) - (320 + 2 * PAD_X_EM * c.fontSize))).toBeLessThanOrEqual(0.011)
    expect(t1.frameId).toBe('f1')
    await expect(paperButton(page)).toHaveAttribute('aria-pressed', 'true')
    expect(await look(page, c.id)).toMatchObject({ paper: true })
    expect(await page.evaluate(() => window.__paper.history())).toBe(h0 + 1) // one undo step
    // And off again: back to where it was, the same words in the same places.
    await paperButton(page).click()
    await expect(paperButton(page)).toHaveAttribute('aria-pressed', 'false')
    expect(withoutSizes(await page.evaluate((id) => window.__paper.record(id), c.id))).toEqual(rec)
    expectSameGlyphs(await glyphs(page, c.id), g0)
    // Undo gives back the paper box exactly, and undo again the bare one.
    await page.keyboard.press('Control+z')
    await expect(paperButton(page)).toHaveAttribute('aria-pressed', 'true')
    expect(withoutSizes(await page.evaluate((id) => window.__paper.record(id), c.id))).toEqual(t1)
    await page.keyboard.press('Control+z')
    await storedWhen(page, (d) => byId(d, c.id).surface === undefined)
    expect(byId(await storedDoc(page), c.id)).toEqual(rec)
  }
  expect(errors).toEqual([])
})

test('paper-box-geometry-floors-and-click-origin', async ({ page }) => {
  const { errors } = await open(page, [textRec('bare', 100, 420, { text: 'Antidisestablishment words', width: 400 })])
  // A click puts the words, not the sheet, at the press point.
  await page.keyboard.press('t')
  const at = await pt(page, 180, 140)
  await page.mouse.click(at.x, at.y)
  await page.keyboard.type('Ink here')
  const doc = await storedWhen(page, (d) => texts(d).some((t) => t.text === 'Ink here'))
  const made = texts(doc).find((t) => t.text === 'Ink here')!
  const fs = made.fontSize as number
  expect(made).toMatchObject({ surface: 'card', left: 180 - PAD_X_EM * fs, top: 140 - PAD_Y_EM * fs, width: 10 * fs + 2 * PAD_X_EM * fs })
  await page.keyboard.press('Escape')
  const first = (await glyphs(page, made.id))[0]!
  const letter = await page.evaluate((id) => {
    const body = document.querySelector(`.scene-text[data-id="${id}"] > .scene-text-body`)!
    const range = document.createRange()
    const t = document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode()!
    range.setStart(t, 0)
    range.setEnd(t, 1)
    return range.getBoundingClientRect().left
  }, made.id)
  expect(Math.abs(letter - at.x)).toBeLessThanOrEqual(1)
  expect(first[1]).toBeGreaterThan(at.y) // the first line hangs from the press point
  // The side handle cannot narrow a paper box below its widest word plus the padding: the floor of the
  // same words without paper (measured on a bare twin) and 2 × padX.
  await selectById(page, 'bare')
  let mr = await handle(page, 'mr')
  await drag(page, mr, { x: mr.x - 600, y: mr.y })
  const bareFloor = byId(await storedWhen(page, (d) => (byId(d, 'bare').width as number) < 400), 'bare').width as number
  await paperButton(page).click()
  await storedWhen(page, (d) => byId(d, 'bare').surface === 'card')
  expect(byId(await storedDoc(page), 'bare').width).toBeCloseTo(bareFloor + 2 * PAD_X_EM * 18, 1)
  mr = await handle(page, 'mr')
  await drag(page, mr, { x: mr.x - 600, y: mr.y })
  await page.waitForTimeout(400)
  expect(byId(await storedDoc(page), 'bare').width).toBeCloseTo(bareFloor + 2 * PAD_X_EM * 18, 1)
  // A corner scale by k scales the padding with the font size and stores no extra field.
  const before = byId(await storedDoc(page), 'bare')
  const tl = await handle(page, 'tl')
  const br = await handle(page, 'br')
  await drag(page, br, { x: tl.x + (br.x - tl.x) * 1.5, y: tl.y + (br.y - tl.y) * 1.5 }, { steps: 10 })
  const scaled = byId(await storedWhen(page, (d) => byId(d, 'bare').fontSize !== 18), 'bare')
  const k = (scaled.fontSize as number) / 18
  expect(Object.keys(scaled).sort()).toEqual(Object.keys(before).sort())
  // Both stored at two decimals: the width and the font size scaled by the same factor.
  expect(Math.abs((scaled.width as number) / (before.width as number) - k)).toBeLessThan(0.001)
  // The margins are rounded as records are (two decimals), so turning paper off and on is exact.
  const r2 = (n: number) => Math.round(n * 100) / 100
  expect(await look(page, 'bare')).toMatchObject({ padding: `${r2(PAD_Y_EM * (scaled.fontSize as number))}px ${r2(PAD_X_EM * (scaled.fontSize as number))}px` })
  expect(errors).toEqual([])
})

test('frame fills redraw, undo, reload and keep transparency in the frame picture', async ({ page }) => {
  const frame = { id: 'f1', name: 'Spread', left: 100, top: 80, width: 600, height: 360 }
  const { errors } = await open(page, [], { frames: [frame] })
  const sheet = page.locator('.scene-frame[data-id="f1"]')
  const fill = page.getByRole('combobox', { name: 'Frame fill' })
  const saved = (value: string | undefined) => storedWhen(page, (d) => d.frames?.[0]?.fill === value)
  const previewPixel = async () => {
    const url = await page.evaluate(() => window.__paper.preview('f1'))
    const png = decodePng(Buffer.from(url.split(',')[1]!, 'base64'))
    return [...png.data.slice(0, 4)]
  }
  await selectById(page, 'f1')
  await expect(fill).toHaveValue('default')
  await fill.selectOption('color')
  await page.getByLabel('Frame fill color').fill('#164358')
  await page.getByLabel('Frame fill color').blur()
  await expect(sheet).toHaveCSS('background-color', 'rgb(22, 67, 88)')
  await saved('#164358')
  expect(await previewPixel()).toEqual([22, 67, 88, 255])
  await selectById(page, 'f1')
  await fill.selectOption('transparent')
  await expect(sheet).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(sheet).toHaveCSS('background-color', 'rgb(22, 67, 88)')
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await saved('transparent')
  await openApp(page)
  await expect(sheet).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  expect(await previewPixel()).toEqual([0, 0, 0, 0])
  await selectById(page, 'f1')
  await fill.selectOption('default')
  await expect(sheet).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await saved(undefined)
  expect(errors).toEqual([])
})

test('a text background keeps the edited range and works with or without paper', async ({ page }) => {
  const { errors } = await open(page, [textRec('t', 120, 120, { text: 'Words', surface: 'card' })])
  const at = await pt(page, 150, 145)
  await page.mouse.dblclick(at.x, at.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Shift+ArrowLeft')
  const before = await glyphs(page, 't')
  const background = page.getByRole('checkbox', { name: 'Text background' })
  await background.check()
  await page.getByLabel('Text background color').fill('#fad371')
  expect(await editedText(page)).toMatchObject({ start: 4, end: 5, focused: true })
  expect(await look(page, 't')).toMatchObject({ paper: true, background: 'rgb(250, 211, 113)' })
  await paperButton(page).click()
  expectSameGlyphs(before, await glyphs(page, 't'))
  await page.keyboard.type('!')
  await page.keyboard.press('Escape')
  const changed = await storedWhen(page, (d) => byId(d, 't').text === 'Word!')
  expect(byId(changed, 't')).toHaveProperty('captionBackground', '#fad371')
  expect(byId(changed, 't')).not.toHaveProperty('surface')
  await page.keyboard.press('Control+z')
  const original = await storedWhen(page, (d) => byId(d, 't').text === 'Words')
  expect(byId(original, 't')).toHaveProperty('surface', 'card')
  expect(byId(original, 't')).not.toHaveProperty('captionBackground')
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await storedWhen(page, (d) => byId(d, 't').text === 'Word!')
  await openApp(page)
  const body = page.locator('.scene-text[data-id="t"] > .scene-text-body')
  await expect(body).toHaveCSS('background-color', 'rgb(250, 211, 113)')
  await selectById(page, 't')
  await background.uncheck()
  await expect(body).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await storedWhen(page, (d) => byId(d, 't').captionBackground === undefined)
  expect(errors).toEqual([])
})

test('paper-renders-in-frame-preview-and-with-caption-background', async ({ page }) => {
  const frame = { id: 'f1', name: 'Spread', left: 0, top: 0, width: 800, height: 520 }
  const image = { type: 'image', id: 'img', assetId: 'a1', left: 480, top: 80, angle: 0, scaleX: 1, scaleY: 1, frameId: 'f1' }
  const paperText = textRec('p', 60, 60, { surface: 'card', text: 'Paper in a preview', width: 320, frameId: 'f1' })
  const caption = textRec('cap', 500, 207, { text: 'A paper caption', width: 160, captionOf: 'img', captionPosition: 0.5, minHeight: 0, frameId: 'f1' })
  const { errors } = await open(page, [paperText, image, caption], { frames: [frame], assets: [{ id: 'a1', name: 'a.png', width: 200, height: 120 }] })
  // The preview draws the sheet at its place: the paper's colour in its padding, and its shadow below it.
  const url = await page.evaluate(() => window.__paper.preview('f1'))
  const png = decodePng(Buffer.from(url.split(',')[1]!, 'base64'))
  const scale = png.width / frame.width
  const px = (x: number, y: number) => {
    const i = (Math.round(y * scale) * png.width + Math.round(x * scale)) * 4
    return [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!]
  }
  const box = (await page.evaluate(() => window.__paper.proxy('p')))!
  const inPadding = px(60 + 4, 60 + box.height / 2)
  expect(inPadding).toEqual([253, 253, 252]) // --paper-fill, not the frame's white
  // The edge (--paper-edge): a hairline ring just outside the sheet. On its left side halfway down it
  // reads about 225; the shadow alone takes it only to about 245 there.
  const ring = px(60 - 0.5, 60 + box.height / 2)
  expect(ring[0]).toBeLessThan(235)
  const belowEdge = px(60 + 160, 60 + box.height + 2)
  expect(belowEdge[0]).toBeLessThan(255) // the shadow, drawn past the sheet, not clipped
  const farBelow = px(60 + 160, 60 + box.height + 40)
  expect(farBelow).toEqual([255, 255, 255])
  // An attached caption's sheet stays against its image when paper is toggled, so its words move down by the margin.
  const edges = () =>
    page.evaluate(() => {
      const img = document.querySelector('.scene-image[data-id="img"]')!.getBoundingClientRect()
      const cap = document.querySelector('.scene-text[data-id="cap"]')!.getBoundingClientRect()
      return { gap: cap.top - img.bottom, centre: (cap.left + cap.right) / 2 - (img.left + img.right) / 2 }
    })
  const e0 = await edges()
  const g0 = await glyphs(page, 'cap')
  await selectById(page, 'cap')
  await paperButton(page).click()
  await storedWhen(page, (d) => byId(d, 'cap').surface === 'card')
  const e1 = await edges()
  expect(Math.abs(e1.gap - e0.gap)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(e1.centre - e0.centre)).toBeLessThanOrEqual(0.5)
  const g1 = await glyphs(page, 'cap')
  expect(Math.abs(g1[0]![1]! - g0[0]![1]! - PAD_Y_EM * 18)).toBeLessThanOrEqual(0.5)
  expect(byId(await storedDoc(page), 'cap')).toMatchObject({ captionOf: 'img', captionPosition: 0.5 })
  // A paper caption keeps its paper when attached; a caption background fills the sheet instead.
  expect(await look(page, 'cap')).toMatchObject({ paper: true, background: 'rgb(253, 253, 252)' })
  await selectById(page, 'img')
  await page.getByRole('checkbox', { name: 'Caption background' }).check()
  await storedWhen(page, (d) => byId(d, 'cap').captionBackground !== undefined)
  const withBackground = byId(await storedDoc(page), 'cap')
  expect(withBackground).toMatchObject({ surface: 'card', captionOf: 'img', captionBackground: '#ffffff' })
  expect(await look(page, 'cap')).toMatchObject({ paper: true, background: 'rgb(255, 255, 255)' })
  expect(errors).toEqual([])
})

// ---- more of paper ----------------------------------------------------------------------------------

test('the toggle on a text holding every writing block, and on a fixed-height text scrolled to its middle', async ({ page }) => {
  const blocks = textRec('b', 80, 60, { text: 'x', blocks: EVERY_BLOCK, width: 380 })
  const fixed = textRec('f', 560, 60, { text: lines(30), height: 200 })
  const { errors } = await open(page, [blocks, fixed])
  for (const id of ['b', 'f']) {
    if (id === 'f') {
      const at = await pt(page, 700, 150)
      await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaY: 150 })), at)
    }
    await page.waitForTimeout(250)
    await selectById(page, id)
    const scrolled = await page.evaluate((id) => document.querySelector<HTMLElement>(`.scene-text[data-id="${id}"] > .scene-text-body`)!.scrollTop, id)
    const g0 = await glyphs(page, id)
    await paperButton(page).click()
    await storedWhen(page, (d) => byId(d, id).surface === 'card')
    expectSameGlyphs(await glyphs(page, id), g0)
    // A fixed-height text stays where it was scrolled: the same lines show.
    expect(await page.evaluate((id) => document.querySelector<HTMLElement>(`.scene-text[data-id="${id}"] > .scene-text-body`)!.scrollTop, id)).toBe(scrolled)
  }
  expect(byId(await storedDoc(page), 'f').height).toBe(200 + 2 * PAD_Y_EM * 18)
  // The fades are on the words, never on the sheet: the card has no mask, its body does.
  const masks = await page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('.scene-text[data-id="f"]')!
    return { card: getComputedStyle(card).maskImage, body: getComputedStyle(card.firstElementChild as HTMLElement).maskImage, fades: card.classList.contains('fade-top') && card.classList.contains('fade-bottom') }
  })
  expect(masks).toMatchObject({ card: 'none', fades: true })
  expect(masks.body).toContain('gradient')
  expect(byId(await storedDoc(page), 'b').blocks).toEqual(EVERY_BLOCK)
  expect(errors).toEqual([])
})

test('inside an edit the toggle is one undo step; locked refuses it; paper box enforces least height, sheet-centre ownership and duplicate', async ({ page }) => {
  const frame = { id: 'f1', name: 'Spread', left: 40, top: 280, width: 600, height: 300 }
  const paper = textRec('p', 80, 440, { surface: 'card', text: lines(3), frameId: 'f1' })
  const { errors } = await open(page, [textRec('t', 100, 80, { text: 'one' }), textRec('l', 500, 80, { text: 'locked', locked: true }), paper], { frames: [frame] })
  // Inside an edit: toggle + typing collapse into one undo step.
  const at = await pt(page, 120, 90)
  await page.mouse.dblclick(at.x, at.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' two')
  await paperButton(page).click()
  await expect(paperButton(page)).toHaveAttribute('aria-pressed', 'true')
  expect(await editedText(page)).toMatchObject({ focused: true })
  await page.keyboard.type(' three')
  await page.keyboard.press('Escape')
  await storedWhen(page, (d) => byId(d, 't').text === 'one two three' && byId(d, 't').surface === 'card')
  await page.keyboard.press('Control+z')
  const undone = await storedWhen(page, (d) => byId(d, 't').text === 'one')
  expect(byId(undone, 't')).not.toHaveProperty('surface')
  // Locked: button is disabled.
  await selectById(page, 'l')
  await expect(paperButton(page)).toBeDisabled()
  // Paper box: least fixed height, ownership by sheet centre, duplicate keeps paper.
  await selectById(page, 'p')
  const mb = await handle(page, 'mb')
  await drag(page, mb, { x: mb.x, y: mb.y - 400 })
  const short = byId(await storedWhen(page, (d) => byId(d, 'p').height !== undefined), 'p')
  expect(short.height).toBe(Math.round(18 * (1.5 + 2 * PAD_Y_EM)))
  const mb2 = await handle(page, 'mb')
  await drag(page, mb2, { x: mb2.x, y: (await pt(page, 0, 440 + 320)).y })
  const tall = byId(await storedWhen(page, (d) => (byId(d, 'p').height as number) > 300), 'p')
  expect(tall.frameId).toBeUndefined()
  await page.keyboard.press('Control+d')
  const dup = await storedWhen(page, (d) => texts(d).length === 4)
  expect(texts(dup).filter((t) => t.surface === 'card')).toHaveLength(2)
  expect(errors).toEqual([])
})

test('a board from before paper: loading writes nothing, and an edit stores it in its old form', async ({ page }) => {
  const old = textRec('old', 100, 100, { text: 'plain' })
  const { errors } = await open(page, [old])
  const before = await snapshotIdb(page)
  await waitAutosaveQuiet(page, test.info())
  expect(await snapshotIdb(page)).toEqual(before)
  await selectById(page, 'old')
  const from = await pt(page, 130, 110)
  await drag(page, from, { x: from.x + 30, y: from.y + 10 })
  const moved = await storedWhen(page, (d) => byId(d, 'old').left !== 100)
  expect(moved.version).toBe(1)
  expect(byId(moved, 'old')).not.toHaveProperty('surface')
  expect(await dbVersion(page)).toBe(1)
  // Paper turned on upgrades it, once; turned off again it is stored in its old form, the database left at 3.
  await paperButton(page).click()
  expect((await storedWhen(page, (d) => byId(d, 'old').surface === 'card')).version).toBe(3)
  expect(await dbVersion(page)).toBe(3)
  await paperButton(page).click()
  expect((await storedWhen(page, (d) => byId(d, 'old').surface === undefined)).version).toBe(1)
  expect(await dbVersion(page)).toBe(3)
  expect(errors).toEqual([])
})

// ---- the first review's faults --------------------------------------------------------------------

/** "Line 1" … "Line n", one to a line, and where line `k` (from 0) starts and ends in it. */
const shortLines = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1}`).join('\n')
const lineStart = (k: number) => Array.from({ length: k }, (_, i) => `Line ${i + 1}`.length + 1).reduce((a, b) => a + b, 0)
const lineEnd = (k: number) => lineStart(k) + `Line ${k + 1}`.length

/** A point given in a box's own coordinates (its top-left corner at 0, 0, turned with it) on the page. */
function local(page: Page, box: { left: number; top: number; angle: number }, x: number, y: number) {
  const a = (box.angle * Math.PI) / 180
  return pt(page, box.left + x * Math.cos(a) - y * Math.sin(a), box.top + x * Math.sin(a) + y * Math.cos(a))
}

/** The height of one line of a card whose body holds `n` single lines (its own layout, untransformed). */
const lineHeight = (page: Page, id: string, n: number) =>
  page.evaluate(({ id, n }) => parseFloat(getComputedStyle(document.querySelector(`.scene-text[data-id="${id}"] > .scene-text-body`)!).height) / n, { id, n })

const NOT_A_DOUBLE_CLICK_MS = 650

/** Selects "Line" at the start of line 5 with the keyboard. */
async function selectLine5Word(page: Page) {
  await page.keyboard.press('Control+Home')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
  await expect.poll(() => editedText(page)).toMatchObject({ start: lineStart(4), end: lineStart(4) + 4 })
}

for (const [zoom, angle, N] of [[1, 0, 12], [0.5, 25, 10]] as const) {
  test(`a press in any margin of an edited paper text puts a bare caret at the nearest place on the line beside it; Shift extends (zoom ${zoom}, ${angle}°)`, async ({ page }) => {
    const W = 256 // the words 220 wide inside 18 px margins
    const approxH = N * 22.5 + 27
    const a = (angle * Math.PI) / 180
    const cx = 200 + (W / 2) * Math.cos(a) - (approxH / 2) * Math.sin(a)
    const cy = 150 + (W / 2) * Math.sin(a) + (approxH / 2) * Math.cos(a)
    const rec = textRec('t', 200, 150, { surface: 'card', text: shortLines(N), width: W, angle })
    const { errors } = await open(page, [rec], { view: { zoom, panX: Math.round(640 - zoom * cx), panY: Math.round(400 - zoom * cy) } })
    const lh = await lineHeight(page, 't', N)
    const H = 27 + N * lh
    const press = async (x: number, y: number, expected: { start: number; end: number }, what: string, shift = false) => {
      const at = await local(page, rec, x, y)
      if (shift) await page.keyboard.down('Shift')
      await page.mouse.click(at.x, at.y)
      if (shift) await page.keyboard.up('Shift')
      await expect.poll(() => editedText(page), { message: what }).toMatchObject({ ...expected, focused: true })
      expect((await probe(page)).editing, what).toBe(true)
    }
    const into = await local(page, rec, 18 + 12, 13.5 + lh * 2.5)
    await page.mouse.dblclick(into.x, into.y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    await page.waitForTimeout(NOT_A_DOUBLE_CLICK_MS)
    // With a selection (the reviewer's line-5 case): left margin beside line 1 (its start), right margin beside line 2 (its end).
    await selectLine5Word(page)
    await press(9, 13.5 + lh * 0.5, { start: 0, end: 0 }, 'left margin, a selection')
    await selectLine5Word(page)
    await press(W - 9, 13.5 + lh * 1.5, { start: lineEnd(1), end: lineEnd(1) }, 'right margin, a selection')
    // With a caret: the top margin, over the right of the first line (its end); the bottom margin, under the start of the last.
    await press(W - 18 - 3, 6.75, { start: lineEnd(0), end: lineEnd(0) }, 'top margin, a caret')
    await press(18 + 2, H - 6.75, { start: lineStart(N - 1), end: lineStart(N - 1) }, 'bottom margin, a caret')
    // Shift: from there to the start of line 3, beside it in the left margin.
    await press(9, 13.5 + lh * 2.5, { start: lineStart(2), end: lineStart(N - 1) }, 'left margin with Shift', true)
    await page.keyboard.type('X')
    await storedWhen(page, (d) => byId(d, 't').text === `${shortLines(N).slice(0, lineStart(2))}X${shortLines(N).slice(lineStart(N - 1))}`)
    expect(errors).toEqual([])
  })
}

/** A card's drawn height (its body and any paper padding), its body's, the proxy's and the selection box's (scene units). */
async function heights(page: Page, id: string) {
  const drawn = await page.evaluate((id) => {
    const card = document.querySelector<HTMLElement>(`.scene-text[data-id="${id}"]`)!
    const body = parseFloat(getComputedStyle(card.firstElementChild as HTMLElement).height)
    const cs = getComputedStyle(card)
    return { card: body + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom), body }
  }, id)
  const proxy = (await page.evaluate((id) => window.__paper.proxy(id), id))!
  const zoom = (await probe(page)).viewport.zoom
  const c = await page.evaluate(() => window.__paper.controls())
  const selection = c ? Math.hypot(c.mb!.x - c.mt!.x, c.mb!.y - c.mt!.y) / zoom : null
  return { ...drawn, proxy: proxy.height, selection }
}

test('a larger font size raises a fixed height below the least one for it, in the same step, and everything agrees (paper and bare)', async ({ page }) => {
  const cardRec = textRec('card', 100, 100, { text: shortLines(6), fontSize: 24, height: 72, surface: 'card' })
  const bareRec = textRec('bare', 500, 100, { text: shortLines(6), fontSize: 24, height: 72 })
  const { errors } = await open(page, [cardRec, bareRec])
  for (const [id, rec, surface, left] of [['card', cardRec, 'card', 100], ['bare', bareRec, undefined, 500]] as const) {
    const least = surface ? 192 : 96 // 1.5 × 64, and on paper the 48 px margins above and below
    // The selection box is the proxy plus Fabric's own padding round it.
    await selectById(page, id)
    const start = await heights(page, id)
    const around = start.selection! - start.proxy
    const agree = async (what: string) => {
      const h = await heights(page, id)
      expect(byId(await storedDoc(page), id).height, what).toBe(least)
      expect(h.proxy, what).toBeCloseTo(least, 2)
      expect(h.card, what).toBeCloseTo(least, 2)
      expect(h.body, what).toBeCloseTo(96, 2) // a line and a half of words, never a sliver
      expect(Math.abs(h.selection! - around - least), what).toBeLessThanOrEqual(0.5)
    }
    // Outside an edit.
    await page.getByLabel('Font size').fill('64')
    await storedWhen(page, (d) => byId(d, id).fontSize === 64)
    await agree(`${id} font size 64`)
    if (surface) {
      // Off and on again: exactly as it was.
      await paperButton(page).click()
      expect(await page.evaluate((id) => window.__paper.record(id).height, id)).toBe(96)
      await paperButton(page).click()
      await waitSaved(page) // the save of "off" may land first
      await agree(`${id} off and on`)
      await page.getByRole('button', { name: 'Undo', exact: true }).click() // not Ctrl+Z: the Font size field has the keyboard
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
    }
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await storedWhen(page, (d) => byId(d, id).fontSize === 24)
    await waitSaved(page) // an earlier save can hold the same size
    expect(byId(await storedDoc(page), id)).toEqual(rec) // the size and the height come back together
    // While the text is edited.
    const into = await pt(page, left + (surface ? 24 : 0) + 20, 100 + (surface ? 18 : 0) + 12)
    await page.mouse.dblclick(into.x, into.y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    await page.getByLabel('Font size').fill('64')
    await expect.poll(() => page.evaluate((id) => window.__paper.record(id).fontSize, id)).toBe(64)
    expect(await page.evaluate((id) => window.__paper.record(id).height, id)).toBe(least)
    expect((await heights(page, id)).body).toBeCloseTo(96, 2)
    const away = await pt(page, 900, 600)
    await page.mouse.click(away.x, away.y)
    await expect.poll(async () => (await probe(page)).editing).toBe(false)
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await storedWhen(page, (d) => byId(d, id).fontSize === 24)
    await waitSaved(page) // an earlier save can hold the same size
    expect(byId(await storedDoc(page), id)).toEqual(rec)
  }
  expect(errors).toEqual([])
})

test('the reviewer’s case: paper off and on for a corner-scaled, scrolled, fixed-height text keeps it where it was scrolled, and ten offs and ons give back the record exactly', async ({ page }) => {
  const rec = textRec('t', 140, 90, { fontSize: 24, width: 320, height: 138.33, minHeight: 60.17, text: lines(29), surface: 'card' })
  const { errors } = await open(page, [rec])
  await selectById(page, 't')
  const br = await handle(page, 'br')
  await drag(page, br, { x: br.x + 57, y: br.y + 23 }, { steps: 10 })
  const scaled = byId(await storedWhen(page, (d) => byId(d, 't').fontSize !== 24), 't')
  expect(Number.isInteger((scaled.fontSize as number) * 4)).toBe(false) // a fractional size: the case that drifted
  const inside = await pt(page, (scaled.left as number) + 100, (scaled.top as number) + 85)
  await page.mouse.move(inside.x, inside.y)
  await page.mouse.wheel(0, 235)
  await page.waitForTimeout(300)
  const shownTop = () => page.evaluate(() => document.querySelector<HTMLElement>('.scene-text[data-id="t"] > .scene-text-body')!.scrollTop)
  const scrolled = await shownTop()
  expect(scrolled).toBeGreaterThan(100)
  const g0 = await glyphs(page, 't')
  for (const surface of [undefined, 'card']) {
    await paperButton(page).click()
    await expect.poll(() => page.evaluate(() => window.__paper.record('t').surface)).toBe(surface)
    expect(await shownTop()).toBe(scrolled)
    expectSameGlyphs(await glyphs(page, 't'), g0)
  }
  expect(withoutSizes(await page.evaluate(() => window.__paper.record('t')))).toEqual(scaled)
  for (let i = 0; i < 9; i++) {
    await paperButton(page).click()
    await paperButton(page).click()
  }
  await expect(paperButton(page)).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await probe(page)).dirty).toBe(false)
  expect(JSON.stringify(byId(await storedDoc(page), 't'))).toBe(JSON.stringify(scaled))
  expect(await shownTop()).toBe(scrolled)
  expect(errors).toEqual([])
})

// ---- the second review's faults ---------------------------------------------------------------------

/** One line of every kind, nested lists three deep among them; in the order they are shown. */
const ALL_LINES: Block[] = [
  { type: 'heading', level: 2, content: [{ text: 'Heading line' }] },
  { type: 'bulletList', items: [{ blocks: [p('Parent'), { type: 'bulletList', items: [{ blocks: [p('Nested item'), { type: 'bulletList', items: [{ blocks: [p('Third deep')] }] }] }] }] }] },
  { type: 'taskList', items: [{ checked: true, blocks: [p('Ticked')] }, { checked: false, blocks: [p('Open')] }] },
  { type: 'blockquote', blocks: [p('Quoted')] },
  { type: 'blockquote', blocks: [{ type: 'bulletList', items: [{ blocks: [p('Quote list')] }] }] },
  { type: 'codeBlock', text: 'code one\ncode two' },
  p(),
  { type: 'divider' },
  p('After divider'),
]
/** The plain text's lines (a code block's lines are lines of it; a divider is none). */
const ALL_LINE_TEXTS = ['Heading line', 'Parent', 'Nested item', 'Third deep', 'Ticked', 'Open', 'Quoted', 'Quote list', 'code one', 'code two', '', 'After divider']
const startOfLine = (k: number) => ALL_LINE_TEXTS.slice(0, k).reduce((a, l) => a + l.length + 1, 0)

/** A page point in a box's own coordinates (the inverse of `local`). */
async function toLocal(page: Page, box: { left: number; top: number; angle: number }, clientX: number, clientY: number) {
  const view = (await probe(page)).viewport
  const host = (await page.locator('.canvas-host').boundingBox())!
  const sx = (clientX - host.x - view.panX) / view.zoom - box.left
  const sy = (clientY - host.y - view.panY) / view.zoom - box.top
  const a = (box.angle * Math.PI) / 180
  return { x: sx * Math.cos(a) + sy * Math.sin(a), y: -sx * Math.sin(a) + sy * Math.cos(a) }
}

/** The centre on the page of every line of the text `t` (and of its divider), in order, edited or not. */
const shownLines = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('.scene-text[data-id="t"] > .scene-text-body')!
    const out: Array<{ text: string; x: number; y: number; divider?: true }> = []
    const centre = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
    for (const el of Array.from(root.querySelectorAll('p, h1, h2, h3, pre, hr'))) {
      if (el.tagName === 'HR') out.push({ text: '', ...centre(el.getBoundingClientRect()), divider: true })
      else if (el.tagName !== 'PRE') out.push({ text: el.textContent ?? '', ...centre(el.getBoundingClientRect()) })
      else {
        const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text
        let from = 0
        for (const line of node.data.split('\n')) {
          const range = document.createRange()
          range.setStart(node, from)
          range.setEnd(node, from + line.length)
          out.push({ text: line, ...centre(range.getBoundingClientRect()) })
          from += line.length + 1
        }
      }
    }
    return out
  })

const PLACEMENTS = [
  { name: 'upright', angle: 0, fixed: false },
  { name: 'turned 25°', angle: 25, fixed: false },
  { name: 'scrolled', angle: 0, fixed: true },
  { name: 'scrolled and turned 115°', angle: 115, fixed: true },
] as const

// Two covering cases across every block kind (upright/auto + scrolled/rotated/zoomed); paper-margins covers center/zoom 2/25°.
const MARGIN_CASES = [
  { align: undefined, zoom: 1, placement: PLACEMENTS[0] },
  { align: 'right' as const, zoom: 0.5, placement: PLACEMENTS[3] },
] as const

for (const { align, zoom, placement } of MARGIN_CASES) {
  test(`a margin press lands on the line level with it, at its start (left) or end (right), for every kind of line (${align ?? 'left'}, zoom ${zoom}, ${placement.name})`, async ({ page }) => {
    const W = 300
    const H = placement.fixed ? 260 : 420 // about the whole text when it grows
    const a = (placement.angle * Math.PI) / 180
    const cx = 200 + (W / 2) * Math.cos(a) - (H / 2) * Math.sin(a)
    const cy = 150 + (W / 2) * Math.sin(a) + (H / 2) * Math.cos(a)
    const rec = textRec('t', 200, 150, { surface: 'card', text: 'x', blocks: ALL_LINES, width: W, angle: placement.angle, ...(align && { align }), ...(placement.fixed && { height: H }) })
    const { errors } = await open(page, [rec], { view: { zoom, panX: Math.round(640 - zoom * cx), panY: Math.round(400 - zoom * cy) } })
    const into = (await shownLines(page)).find((l) => l.text === 'Heading line')!
    if (placement.fixed) {
      const mid = await local(page, rec, W / 2, H / 2)
      await page.mouse.move(mid.x, mid.y)
      await page.mouse.wheel(0, 90 * zoom)
      await expect(page.locator('.scene-text[data-id="t"] .scene-text-thumb.is-shown')).toHaveCount(0)
    }
    // Into the words: the line nearest the middle of what is shown.
    let target = into
    if (placement.fixed) {
      let best = Infinity
      for (const l of await shownLines(page)) {
        if (l.divider || l.text === '') continue
        const d = Math.abs((await toLocal(page, rec, l.x, l.y)).y - H / 2)
        if (d < best) [best, target] = [d, l]
      }
    }
    await page.mouse.dblclick(target.x, target.y)
    await expect.poll(async () => (await editedText(page))?.value.split('\n')).toEqual(ALL_LINE_TEXTS)
    await page.waitForTimeout(NOT_A_DOUBLE_CLICK_MS)
    const host = (await page.locator('.canvas-host').boundingBox())!
    let pressed = 0
    // Each line in turn, left margin then right: far apart, so no two presses make a double-click.
    for (let k = 0; k <= ALL_LINE_TEXTS.length; k++) {
      for (const side of ['left', 'right'] as const) {
        const lines = await shownLines(page)
        const words = lines.filter((l) => !l.divider)
        const line = k < ALL_LINE_TEXTS.length ? words[k]! : lines.find((l) => l.divider)!
        const at = await toLocal(page, rec, line.x, line.y)
        // Only lines well inside what is shown (the caret's reveal would scroll for one near a fade).
        if (placement.fixed && (at.y < 13.5 + 32 || at.y > H - 13.5 - 32)) continue
        const point = await local(page, rec, side === 'left' ? 9 : W - 9, at.y)
        if (point.x < host.x + 10 || point.x > host.x + host.width - 10 || point.y < host.y + 10 || point.y > host.y + host.height - 10) continue
        const onBoard = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.canvas-host'), point)
        if (!onBoard) continue
        await page.mouse.click(point.x, point.y)
        const what = `${side} margin beside ${line.divider ? 'the divider' : JSON.stringify(line.text)}`
        if (line.divider) {
          // The nearest line with words: the empty line above it, or the line below.
          const above = startOfLine(10)
          const below = startOfLine(11)
          const ends = side === 'left' ? [above, below] : [above, below + ALL_LINE_TEXTS[11]!.length]
          await expect.poll(async () => { const e = await editedText(page); return e?.start === e?.end && ends.includes(e!.start!) }, { message: what }).toBe(true)
        } else {
          const at0 = startOfLine(k) + (side === 'left' ? 0 : ALL_LINE_TEXTS[k]!.length)
          await expect.poll(() => editedText(page), { message: what }).toMatchObject({ start: at0, end: at0, focused: true })
        }
        pressed++
      }
    }
    expect(pressed).toBeGreaterThanOrEqual(placement.fixed ? 6 : 10)
    expect((await probe(page)).editing).toBe(true)
    if (!placement.fixed && placement.angle === 0) {
      // The reviewer's case: the left margin beside a nested item, typed into, puts the typing at its start.
      const nested = (await shownLines(page)).find((l) => l.text === 'Nested item')!
      const at = await toLocal(page, rec, nested.x, nested.y)
      const margin = await local(page, rec, 9, at.y)
      await page.mouse.click(margin.x, margin.y)
      await page.keyboard.type('X')
      await page.keyboard.press('Escape')
      const doc = await storedWhen(page, (d) => JSON.stringify(byId(d, 't').blocks).includes('XNested item'))
      expect(JSON.stringify(byId(doc, 't').blocks)).toContain('"Parent"')
    }
    expect(errors).toEqual([])
  })
}

test('a stored fixed height below the least one (upright and turned) opens unchanged, drawn at the least one, and stays untouched when another text changes', async ({ page }) => {
  const upright = textRec('upright', 100, 100, { text: shortLines(6), fontSize: 64, height: 72 })
  const recs = [
    upright,
    ...[3, 70].flatMap((angle, i) => [
      textRec(`bare${angle}`, 520 + i * 320, 100, { text: 'I', fontSize: 64, width: 260, height: 72, angle }),
      textRec(`paper${angle}`, 520 + i * 320, 400, { text: 'I', fontSize: 64, width: 260, height: 72, angle, surface: 'card' }),
    ]),
  ]
  const other = textRec('other', 100, 700, { text: 'another text' })
  const { errors } = await open(page, [...recs, other])
  const before = await snapshotIdb(page)
  await waitAutosaveQuiet(page, test.info())
  expect(await snapshotIdb(page)).toEqual(before)
  // Drawn at the least one (96 bare, 192 on paper)…
  const hUpright = await heights(page, 'upright')
  expect(hUpright.body).toBeCloseTo(96, 2)
  expect(hUpright.proxy).toBeCloseTo(96, 2)
  expect((await page.evaluate(() => window.__paper.proxy('bare3')))!.height).toBeCloseTo(96, 2)
  expect((await page.evaluate(() => window.__paper.proxy('paper70')))!.height).toBeCloseTo(192, 2)
  // …and stored as they were, after another text is changed and the board saved.
  await selectById(page, 'other')
  await paperButton(page).click()
  const doc = await storedWhen(page, (d) => byId(d, 'other').surface === 'card')
  for (const rec of recs) expect(byId(doc, rec.id), rec.id).toEqual(rec)
  expect(errors).toEqual([])
})

// ---- the third review: what is drawn during a scale is what would be stored ----------------------

for (const [size, fontSize, zoom, factor] of [['1.9%', 24, 1, 1.019], ['10×', 8.32, 0.5, 10]] as const) {
  test(`a fixed-height text scaled in a selection is drawn at the height its record would have, during the drag and after it (${size})`, async ({ page }) => {
    const padY = Math.round(fontSize * 0.75 * 100) / 100
    const body = Math.round(fontSize * 1.5) // the least fixed height: what Slice 4's handle allows
    const bare = textRec('bare', 100, 100, { text: 'A', fontSize, width: fontSize * 8, height: body })
    const paper = textRec('paper', 100 + fontSize * 12, 100, { text: 'B', fontSize, width: fontSize * 8, height: Math.round((body + 2 * padY) * 100) / 100, surface: 'card' })
    const { errors } = await open(page, [bare, paper], { view: { zoom, panX: 80, panY: 80 } })
    await page.evaluate(() => window.__paper.selectAll())
    await expect.poll(async () => (await probe(page)).selected.sort()).toEqual(['bare', 'paper'])
    const br = await handle(page, 'br')
    const tl = await handle(page, 'tl')
    // Drawn (the card on the page) against stored (what saving would store now), in screen pixels.
    const compare = async (when: string) => {
      const rows = await page.evaluate(() =>
        ['bare', 'paper'].map((id) => ({ id, rec: window.__paper.record(id), drawn: document.querySelector(`.scene-text[data-id="${id}"]`)!.getBoundingClientRect().height })),
      )
      for (const { id, rec, drawn } of rows) {
        const least = Math.round((rec.fontSize as number) * 1.5) + (id === 'paper' ? 2 * (Math.round((rec.fontSize as number) * 0.75 * 100) / 100) : 0)
        expect(rec.height as number, `${id} ${when}: stored`).toBeGreaterThanOrEqual(least - 0.005)
        // Within a quarter of a screen pixel: the browser lays a card out in 1/64 px of its own, which a 10× scale makes about a tenth of a unit.
        expect(Math.abs(drawn - (rec.height as number) * zoom), `${id} ${when}: drawn ${drawn / zoom}, stored ${String(rec.height)}`).toBeLessThan(0.25)
      }
      return rows
    }
    await page.mouse.move(br.x, br.y)
    await page.mouse.down()
    await page.mouse.move(tl.x + (br.x - tl.x) * factor, tl.y + (br.y - tl.y) * factor, { steps: 10 })
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const during = await compare('during the drag')
    expect(during[0]!.rec.fontSize, 'scaled').not.toBe(fontSize)
    await page.mouse.up()
    await storedWhen(page, (d) => byId(d, 'bare').fontSize !== fontSize)
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const after = await compare('after the drag')
    // Nothing jumps on release (to within a pixel).
    for (let k = 0; k < 2; k++) expect(Math.abs(after[k]!.drawn - during[k]!.drawn), `${after[k]!.id} on release`).toBeLessThan(0.5)
    expect(errors).toEqual([])
  })
}
