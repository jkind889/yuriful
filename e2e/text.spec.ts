/**
 * Real-browser tests (real IndexedDB, the app's own renderer) for formatted text: a stored
 * text's marks, headings, font, alignment and colour are drawn, survive saving, moving, scaling,
 * undo, redo and reload, and stay what the canvas shows while the text is typed into.
 *
 * There are no formatting controls yet, so formatted text is seeded into storage.
 */
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import {
  SELECT_ALL,
  AUTOSAVE_QUIET_MS,
  drag,
  editedText,
  openApp,
  openBlank,
  pagePixels,
  redoButton,
  sceneToPage,
  screenPixels,
  expectSameLettering,
  letteringIn,
  seedMilestone1,
  seedRaw,
  snapshotIdb,
  status,
  storedDoc,
  storedWhen,
  undoButton,
  waitSaved,
  withoutSizes,
} from './helpers.ts'
import type { StoredBoard, StoredObject, View } from './helpers.ts'

const UNIT: View = { zoom: 1, panX: 0, panY: 0 }
const RED = '#c0392b'
/** The default text colour (`DEFAULT_TEXT_COLOR` in `src/model/richText.ts`). */
const INK = [0x1d, 0x22, 0x30] as const

/**
 * The colour of the solid middle of the strokes the page shows in a rectangle of the board: the
 * average of the darkest sixth of the pixels darker than the background (at least 20 of them),
 * which leaves out the anti-aliased edges and the browser's coloured subpixel fringes.
 */
async function strokeColour(page: Page, left: number, top: number, width: number, height: number): Promise<number[]> {
  const { data: d } = await screenPixels(page, left, top, width, height)
  const dark: Array<[number, number, number, number]> = []
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!
    if (lum < 200) dark.push([lum, d[i]!, d[i + 1]!, d[i + 2]!])
  }
  dark.sort((a, b) => a[0] - b[0])
  const core = dark.slice(0, Math.max(20, Math.floor(dark.length / 6)))
  expect(core.length).toBeGreaterThanOrEqual(20)
  return [1, 2, 3].map((k) => Math.round(core.reduce((s, p) => s + p[k]!, 0) / core.length))
}

/**
 * How many pixels of a rectangle of the board (canvas CSS pixels) change when every card's
 * lettering is forced to the ink colour: none where all the text there is painted in ink, and
 * one for each off-colour pixel wherever any part of it, a single word or letter, is painted in
 * another colour. Both screenshots are drawn alike, subpixel fringes included, so only the
 * colour can make them differ.
 */
async function offInkPixels(page: Page, left: number, top: number, width: number, height: number): Promise<number> {
  const box = await page.locator('.canvas-host').boundingBox()
  if (!box) throw new Error('canvas host not found')
  const ink = `rgb(${INK.join(',')})`
  const shown = await pagePixels(page, box.x + left, box.y + top, width, height)
  const forced = await pagePixels(page, box.x + left, box.y + top, width, height, {
    style: `.scene-layer .scene-text-body, .scene-layer .scene-text-body * { color: ${ink} !important; -webkit-text-fill-color: ${ink} !important; text-decoration-color: ${ink} !important; }`,
  })
  let off = 0
  for (let i = 0; i < shown.data.length; i += 4) {
    const diff = Math.max(...[0, 1, 2].map((k) => Math.abs(shown.data[i + k]! - forced.data[i + k]!)))
    if (diff > 24) off++
  }
  return off
}

type Seed = StoredObject & { type: 'text'; text: string; fontSize: number; width: number }
const textRec = (id: string, left: number, top: number, text: string, extra: Partial<Seed> = {}): Seed => ({
  type: 'text',
  id,
  left,
  top,
  angle: 0,
  text,
  fontSize: 24,
  width: 360,
  ...extra,
})

/**
 * Everything at once: a level 1 heading, an EMPTY level 2 heading line, a bold and an italic
 * word, and a span after an emoji (UTF-16 offsets: the emoji is two code units).
 *   0 "Heading" 7 \n 8 "" 8 \n 9 "Some bold, some italic" 31 \n 32 "😀 marked tail" 46
 */
const RICH_TEXT = 'Heading\n\nSome bold, some italic\n😀 marked tail'
const RICH: Seed = textRec('rich', 100, 100, RICH_TEXT, {
  width: 500,
  font: 'serif',
  align: 'center',
  color: RED,
  spans: [
    { start: 14, end: 18, bold: true },
    { start: 25, end: 31, italic: true },
    { start: 35, end: 41, bold: true, underline: true, strike: true },
  ],
  headings: [1, 2],
})

const board = (objects: unknown[], view: View = UNIT) => ({ version: 1, title: 'Text', objects, viewport: view })

async function open(page: Page, objects: unknown[], view: View = UNIT) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openBlank(page)
  await seedMilestone1(page, board(objects, view))
  await openApp(page)
  return { errors, at: await sceneToPage(page, view) }
}

const byId = (doc: StoredBoard, id: string) => {
  const found = doc.objects.find((o) => o.id === id)
  if (!found) throw new Error(`no object ${id}`)
  return withoutSizes(found)
}

interface Ink {
  count: number
  red: number
  top: number
  bottom: number
  left: number
  right: number
}
/**
 * What the page shows in a rectangle of the board (canvas CSS pixels): how many pixels are dark
 * ink, how many are clearly red, and the extent of all of them within the rectangle.
 */
async function inkIn(page: Page, left: number, top: number, width: number, height: number): Promise<Ink> {
  const { width: w, data: d } = await screenPixels(page, left, top, width, height)
  const ink: Ink = { count: 0, red: 0, top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity }
  for (let i = 0; i < d.length; i += 4) {
    const [r, g, b] = [d[i]!, d[i + 1]!, d[i + 2]!]
    const dark = r < 160 && g < 160 && b < 160
    // Clearly red, not the orange-brown fringe the browser's subpixel text smoothing gives dark text.
    const red = r > 140 && g < 110 && b < 110 && r - Math.max(g, b) > 90
    if (!dark && !red) continue
    if (dark) ink.count++
    if (red) ink.red++
    const y = Math.floor(i / 4 / w)
    const x = (i / 4) % w
    ink.top = Math.min(ink.top, y)
    ink.bottom = Math.max(ink.bottom, y)
    ink.left = Math.min(ink.left, x)
    ink.right = Math.max(ink.right, x)
  }
  return ink
}

/** Enters editing of the text under `p` and puts the caret after `n` characters (graphemes). */
async function caretAt(page: Page, p: { x: number; y: number }, n: number) {
  await page.mouse.dblclick(p.x, p.y)
  await expect.poll(() => editedText(page)).toMatchObject({ focused: true })
  // Go straight to the start. Select-all followed by Left races the
  // double-click's selection change when the browser is busy.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home')
  await expect.poll(() => editedText(page)).toMatchObject({ start: 0, end: 0 })
  for (let i = 0; i < n; i++) await page.keyboard.press('ArrowRight')
  await expect.poll(() => editedText(page)).toMatchObject({ focused: true, start: n, end: n })
}

test.describe('a stored formatted text', () => {
  test('opens editable (v1), writes nothing on load, and keeps formatting through move, undo, redo and reload', async ({ page }) => {
    const { errors, at } = await open(page, [RICH])
    const beforeIdb = await snapshotIdb(page)
    const before = await storedDoc(page)
    await expect(page.getByTestId('readonly-banner')).toHaveCount(0)
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(await snapshotIdb(page)).toEqual(beforeIdb) // opening alone writes nothing
    await expect(undoButton(page)).toBeDisabled()

    await drag(page, at(150, 120), at(250, 170))
    const moved = await storedWhen(page, (d) => byId(d, 'rich').left !== 100)
    expect(moved.version).toBe(1)
    expect(byId(moved, 'rich')).toEqual({ ...RICH, left: 200, top: 150 })
    await page.keyboard.press('Escape')

    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'rich').left === 100)
    expect(withoutSizes((await storedDoc(page)).objects)).toEqual(withoutSizes(before.objects))
    await redoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'rich').left === 200)
    expect((await storedDoc(page)).objects).toEqual(moved.objects)

    await waitSaved(page)
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible()
    await expect(status(page)).toContainText('Saved on this device')
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect((await storedDoc(page)).objects).toEqual(moved.objects) // no drift from loading
    await expect(undoButton(page)).toBeDisabled()
    expect(errors).toEqual([])
  })

  test('is drawn with its formatting: headings (including empty), bold, colour, and marks on wrapped lines', async ({ page }) => {
    const plain = textRec('plain', 40, 40, 'Title\n\nbody')
    const h1 = textRec('h1', 440, 40, 'Title\n\nbody', { headings: [1] })
    const h12 = textRec('h12', 840, 40, 'Title\n\nbody', { headings: [1, 2] })
    const word = textRec('word', 40, 400, 'Sample words')
    const strong = textRec('strong', 440, 400, 'Sample words', { spans: [{ start: 0, end: 12, bold: true }], color: RED })
    // Narrow boxes: "aaaa bbbb" on the first drawn line, "cccc dddd" wrapped onto the second.
    const plainWrap = textRec('plainWrap', 40, 520, 'aaaa bbbb cccc dddd', { width: 130 })
    const markedWrap = textRec('markedWrap', 440, 520, 'aaaa bbbb cccc dddd', { width: 130, spans: [{ start: 15, end: 19, bold: true }] })
    const { errors } = await open(page, [plain, h1, h12, word, strong, plainWrap, markedWrap])

    const col = (left: number) => inkIn(page, left - 5, 30, 380, 330)
    await expect.poll(async () => (await col(40)).count).toBeGreaterThan(0)
    const [p, a, b] = [await col(40), await col(440), await col(840)]
    expect(a.bottom - a.top).toBeGreaterThan(p.bottom - p.top + 20) // the heading line is drawn at twice the size
    expect(b.bottom - b.top).toBeGreaterThan(a.bottom - a.top + 15) // and so is the empty heading line below it
    expect(a.count).toBeGreaterThan(p.count * 1.5)

    const w = await inkIn(page, 35, 390, 380, 60)
    const s = await inkIn(page, 435, 390, 380, 60)
    expect(w.red).toBe(0)
    expect(w.count).toBeGreaterThan(0)
    // Plain words are painted in the ink colour itself, with no off-colour letters.
    const stroke = await strokeColour(page, 35, 390, 380, 60)
    stroke.forEach((c, i) => expect(Math.abs(c - INK[i]!), `plain text colour ${stroke.join(',')}`).toBeLessThanOrEqual(24))
    expect(await offInkPixels(page, 35, 390, 380, 60), 'pixels of the plain words not in the ink colour').toBe(0)
    expect(s.red).toBeGreaterThan(w.count) // red, and bold: more ink than the plain words

    const first = [await inkIn(page, 35, 510, 140, 30), await inkIn(page, 435, 510, 140, 30)]
    const second = [await inkIn(page, 35, 542, 140, 30), await inkIn(page, 435, 542, 140, 30)]
    expect(second[0]!.count).toBeGreaterThan(0)
    expect(first[1]!.count).toBe(first[0]!.count) // nothing bold on the first drawn line
    expect(second[1]!.count).toBeGreaterThan(second[0]!.count * 1.1) // "dddd" is bold
    expect(errors).toEqual([])
  })

  test('a corner scale scales the size and width as today, keeps the formatting, and draws the heading at its ratio', async ({ page }) => {
    const rec = textRec('t', 100, 200, 'Title\nbody text', { headings: [1], spans: [{ start: 6, end: 10, italic: true }], width: 300 })
    const { errors, at } = await open(page, [rec])
    const ink0 = await inkIn(page, 90, 150, 700, 600)
    await page.mouse.click(at(150, 230).x, at(150, 230).y)
    await expect(page.locator('.inspector-title')).toHaveText('Text')
    // The top-right handle; the anchor is the bottom-left corner.
    const handle = at(100 + 300 + 2, 200 - 2)
    await drag(page, handle, { x: handle.x + 150, y: handle.y - 80 }, { steps: 10 })
    const scaled = await storedWhen(page, (d) => byId(d, 't').width !== 300)
    const t = byId(scaled, 't')
    const k = t.width! / 300
    expect(k).toBeGreaterThan(1.3)
    expect(t.fontSize).toBeCloseTo(24 * k, 1) // folded into the size, as for a plain text
    expect(t.left).toBe(100)
    expect({ ...t, fontSize: 0, width: 0, top: 0 }).toEqual({ ...rec, fontSize: 0, width: 0, top: 0 }) // formatting unchanged
    await page.keyboard.press('Escape')
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(await storedDoc(page)).toEqual(scaled) // deselecting changes nothing

    // Every line, the heading included, is drawn k times larger: the ink is k times taller.
    const ink1 = await inkIn(page, 90, 50, 900, 700)
    expect((ink1.bottom - ink1.top) / (ink0.bottom - ink0.top)).toBeCloseTo(k, 1)

    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 't').width === 300)
    expect(byId(await storedDoc(page), 't')).toEqual(rec)
    await redoButton(page).click()
    await storedWhen(page, (d) => byId(d, 't').width !== 300)
    expect(await storedDoc(page)).toEqual(scaled)
    expect(errors).toEqual([])
  })
})

test.describe('typing into a formatted text', () => {
  test('typing in the middle of a bold run extends it; the typing save mid-edit is already right; Esc then one undo restores it', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'plain bold rest', { spans: [{ start: 6, end: 10, bold: true }] })
    const { errors, at } = await open(page, [rec])
    await caretAt(page, at(130, 112), 8) // between "bo" and "ld"
    await page.keyboard.type('XY')
    // Saved while still editing (the autosave debounce fires mid-edit).
    const typed = await storedWhen(page, (d) => byId(d, 't').text === 'plain boXYld rest')
    expect(byId(typed, 't')).toEqual({ ...rec, text: 'plain boXYld rest', spans: [{ start: 6, end: 12, bold: true }] })
    const live = await letteringIn(page, 95, 90, 400, 50) // the typed letters are painted while they are typed
    await page.keyboard.press('Escape')
    await waitSaved(page)
    expect(await storedDoc(page)).toEqual(typed)
    await page.keyboard.press('Escape') // deselect: no handles over the first letter
    expectSameLettering(live, await letteringIn(page, 95, 90, 400, 50))

    await undoButton(page).click() // the whole edit is one step
    await storedWhen(page, (d) => byId(d, 't').text === 'plain bold rest')
    expect(byId(await storedDoc(page), 't')).toEqual(rec)
    await expect(undoButton(page)).toBeDisabled()
    await redoButton(page).click()
    await storedWhen(page, (d) => byId(d, 't').text !== 'plain bold rest')
    expect(await storedDoc(page)).toEqual(typed)
    expect(errors).toEqual([])
  })

  test('typing in a body line, on an empty heading line, and an emoji before a span (left by clicking canvas or another object)', async ({ page }) => {
    const bodyCard = textRec('b', 100, 80, 'Title\nbody', { headings: [1] })
    const emptyH = textRec('e', 100, 260, 'Title\n\nbody', { headings: [1, 2] })
    const emojiCard = textRec('m', 100, 480, 'ab bold', { spans: [{ start: 3, end: 7, bold: true }] })
    const { errors, at } = await open(page, [bodyCard, emptyH, emojiCard])
    // 1. Body line under heading, left by clicking empty canvas.
    await caretAt(page, at(130, 92), 10)
    await page.keyboard.type(' more')
    await page.mouse.click(at(900, 600).x, at(900, 600).y)
    // 2. Empty heading line keeps its heading level.
    await caretAt(page, at(130, 272), 6)
    await page.keyboard.type('Sub')
    await page.keyboard.press('Escape')
    // 3. Emoji before a span shifts it by two UTF-16 code units, left by clicking another object.
    await caretAt(page, at(130, 492), 0)
    await page.keyboard.type('😀')
    await page.mouse.click(at(120, 92).x, at(120, 92).y)
    await expect(page.locator('.inspector-title')).toHaveText('Text')
    const done = await storedWhen(page, (d) => byId(d, 'm').text === '😀ab bold')
    expect(byId(done, 'b')).toEqual({ ...bodyCard, text: 'Title\nbody more' })
    expect(byId(done, 'e')).toEqual({ ...emptyH, text: 'Title\nSub\nbody' })
    expect(byId(done, 'm')).toEqual({ ...emojiCard, text: '😀ab bold', spans: [{ start: 5, end: 9, bold: true }] })
    expect(errors).toEqual([])
  })

  test('Backspace that merges a body line into a heading leaves one heading drawn at one size', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'Title\nbody', { headings: [1] })
    const reference = textRec('ref', 600, 100, 'Titlebody', { headings: [1] })
    const { errors, at } = await open(page, [rec, reference])
    await caretAt(page, at(130, 112), 6) // the start of "body"
    await page.keyboard.press('Backspace')
    const merged = await storedWhen(page, (d) => byId(d, 't').text === 'Titlebody')
    expect(byId(merged, 't')).toEqual({ ...rec, text: 'Titlebody' })
    await page.keyboard.press('Escape') // leaves the edit
    await page.keyboard.press('Escape') // and deselects, so no selection chrome is drawn over it
    await expect(page.locator('.inspector-title')).toHaveCount(0)
    await waitSaved(page)
    // Drawn like a text stored that way: the same extent, up to rasterisation. (Were "body"
    // still at the body size, the line would be about 50 pixels shorter.)
    const a = await inkIn(page, 95, 90, 400, 120)
    const b = await inkIn(page, 595, 90, 400, 120)
    expect(Math.abs(a.bottom - a.top - (b.bottom - b.top))).toBeLessThanOrEqual(2)
    expect(Math.abs(a.right - a.left - (b.right - b.left))).toBeLessThanOrEqual(2)
    expect(Math.abs(a.count - b.count)).toBeLessThan(b.count * 0.1)
    expect(errors).toEqual([])
  })
})

/**
 * A heading is a property of a line: each line's level is carried across an edit from the
 * levels the lines had before it and how the text changed (see `textAfterEdit`), and the
 * bold of a heading never becomes a mark of its own.
 */
test.describe('editing around headings', () => {
  test('emptying a heading keeps it (one undo), Enter at end/middle/above and Backspace under empty line preserve heading rules', async ({ page }) => {
    const emptyH = textRec('emptyH', 80, 60, 'Title\nbody', { headings: [1], width: 260 })
    const endH = textRec('endH', 420, 60, 'Title\nbody', { headings: [1], width: 260 })
    const midH = textRec('midH', 80, 260, 'Title\nbody', { headings: [1], width: 260 })
    const aboveH = textRec('aboveH', 420, 260, 'body\nTitle', { headings: [0, 1], width: 260 })
    const underEmpty = textRec('underEmpty', 80, 460, '\nTitle', { headings: [0, 1], width: 260 })
    const { errors, at } = await open(page, [emptyH, endH, midH, aboveH, underEmpty])
    // 1. Heading emptied by Backspace stays heading; one undo restores it.
    await caretAt(page, at(110, 72), 5)
    for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace')
    expect(byId(await storedWhen(page, (d) => byId(d, 'emptyH').text === '\nbody'), 'emptyH')).toEqual({ ...emptyH, text: '\nbody' })
    await page.keyboard.type('New')
    expect(byId(await storedWhen(page, (d) => byId(d, 'emptyH').text === 'New\nbody'), 'emptyH')).toEqual({ ...emptyH, text: 'New\nbody' })
    await page.keyboard.press('Escape')
    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'emptyH').text === 'Title\nbody')
    expect(byId(await storedDoc(page), 'emptyH')).toEqual(emptyH)
    await expect(undoButton(page)).toBeDisabled()
    // 2. Enter at end of heading starts a normal plain line.
    await caretAt(page, at(450, 72), 5)
    await page.keyboard.press('Enter')
    await page.keyboard.type('Next')
    await page.keyboard.press('Escape')
    // 3. Enter in middle of heading leaves both halves headings.
    await caretAt(page, at(110, 272), 2)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    // 4. Enter at end of normal line above a heading starts a normal line; heading stays on its line.
    await caretAt(page, at(450, 272), 4)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    // 5. Backspace at start of heading under an EMPTY line keeps the heading.
    await caretAt(page, at(110, 510), 1)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Escape')
    const done = await storedWhen(page, (d) => byId(d, 'underEmpty').text === 'Title')
    expect(byId(done, 'endH')).toEqual({ ...endH, text: 'Title\nNext\nbody' })
    expect(byId(done, 'midH')).toEqual({ ...midH, text: 'Ti\ntle\nbody', headings: [1, 1] })
    expect(byId(done, 'aboveH')).toEqual({ ...aboveH, text: 'body\n\nTitle', headings: [0, 0, 1] })
    expect(byId(done, 'underEmpty')).toEqual({ ...underEmpty, text: 'Title', headings: [1] })
    expect(errors).toEqual([])
  })

  test('Backspace at the start of a heading under a line with text joins it into that normal line, drawn plain', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'body\nTitle', { headings: [0, 1] })
    const reference = textRec('ref', 600, 100, 'bodyTitle')
    const boldRef = textRec('bref', 600, 300, 'bodyTitle', { spans: [{ start: 4, end: 9, bold: true }] })
    const { errors, at } = await open(page, [rec, reference, boldRef])
    await caretAt(page, at(130, 112), 5) // the start of "Title"
    await page.keyboard.press('Backspace')
    const done = await storedWhen(page, (d) => byId(d, 't').text === 'bodyTitle')
    const rest = { ...rec, headings: undefined }
    expect(byId(done, 't')).toEqual({ ...rest, text: 'bodyTitle' }) // no heading, and no bold left behind by it
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await waitSaved(page)
    const a = await inkIn(page, 95, 90, 400, 80)
    const b = await inkIn(page, 595, 90, 400, 80)
    expect(Math.abs(a.bottom - a.top - (b.bottom - b.top))).toBeLessThanOrEqual(2) // drawn at the normal size
    expect(Math.abs(a.right - a.left - (b.right - b.left))).toBeLessThanOrEqual(1) // and not bold
    const bold = await inkIn(page, 595, 290, 400, 80)
    expect(bold.right - bold.left).toBeGreaterThan(b.right - b.left + 3) // what a bold "Title" would look like
    expect(errors).toEqual([])
  })
})

/** The editor's own copy and paste, inside the page. */
test.describe('pasting into a formatted text', () => {
  async function openWithClipboard(page: Page, objects: unknown[]) {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    return open(page, objects)
  }
  /** Copies the whole of the text under `p` with the editor's copy, and leaves it. */
  async function copyAllOf(page: Page, p: { x: number; y: number }) {
    await page.mouse.dblclick(p.x, p.y)
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  }

  test('P1: plain text copied from a 48 px text and pasted at the start of a line adds no heading and no size; Esc, undo, redo', async ({ page }) => {
    const big = textRec('big', 100, 400, 'BIG', { fontSize: 48 })
    const rec = textRec('b', 100, 100, 'Title\nbody')
    const reference = textRec('ref', 600, 100, 'Title\nBIGbody')
    const { errors, at } = await openWithClipboard(page, [big, rec, reference])
    await copyAllOf(page, at(130, 425))
    await caretAt(page, at(130, 112), 6)
    await page.keyboard.press('Control+v')
    const pasted = await storedWhen(page, (d) => byId(d, 'b').text !== 'Title\nbody') // the typing save, mid-edit
    expect(byId(pasted, 'b')).toEqual({ ...rec, text: 'Title\nBIGbody' })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await waitSaved(page)
    expect(byId(await storedDoc(page), 'b')).toEqual(byId(pasted, 'b'))
    const a = await inkIn(page, 95, 90, 400, 90)
    const b = await inkIn(page, 595, 90, 400, 90)
    expect(Math.abs(a.bottom - a.top - (b.bottom - b.top))).toBeLessThanOrEqual(2) // "BIG" is drawn at this text's size
    expect(Math.abs(a.count - b.count)).toBeLessThan(b.count * 0.05)

    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'b').text === 'Title\nbody')
    expect(byId(await storedDoc(page), 'b')).toEqual(rec)
    await redoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'b').text !== 'Title\nbody')
    expect(byId(await storedDoc(page), 'b')).toEqual(byId(pasted, 'b'))
    expect(errors).toEqual([])
  })

  test('P1b & Q2: 30 px text pasted at start stays plain; normal line pasted at start of heading keeps heading with undo/redo', async ({ page }) => {
    const rec = textRec('b', 100, 100, 'Title\nbody', { headings: [1] })
    const mid = textRec('mid', 100, 320, 'MID', { fontSize: 30 })
    const plain = textRec('p', 100, 480, 'body')
    const { errors, at } = await openWithClipboard(page, [rec, mid, plain])
    // Q2: normal line pasted at start of heading, left by clicking another object, undo & redo.
    await caretAt(page, at(130, 112), 6)
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('ArrowLeft')
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Control+v')
    const pasted = await storedWhen(page, (d) => byId(d, 'b').text === 'bodyTitle\nbody')
    expect(byId(pasted, 'b')).toEqual({ ...rec, text: 'bodyTitle\nbody' })
    await page.mouse.click(at(120, 492).x, at(120, 492).y) // the other text
    await expect(page.locator('.inspector-title')).toHaveText('Text')
    await waitSaved(page)
    expect(byId(await storedDoc(page), 'b')).toEqual(byId(pasted, 'b'))
    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'b').text === 'Title\nbody')
    expect(byId(await storedDoc(page), 'b')).toEqual(rec)
    await redoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'b').text === 'bodyTitle\nbody')
    expect(byId(await storedDoc(page), 'b')).toEqual(byId(pasted, 'b'))
    // P1b: 30 px text pasted at start stays plain (left by clicking empty canvas).
    await copyAllOf(page, at(130, 340))
    await caretAt(page, at(130, 492), 0)
    await page.keyboard.press('Control+v')
    await page.mouse.click(at(900, 650).x, at(900, 650).y)
    const done = await storedWhen(page, (d) => byId(d, 'p').text === 'MIDbody')
    expect(byId(done, 'p')).toEqual({ ...plain, text: 'MIDbody' })
    expect(errors).toEqual([])
  })

  // Fabric's paste replaces the styles of what it is pasted over even when the text it leaves
  // is the same. Something is typed first, so that the edit has an undo step of its own.
  test('pasting over the same word (48 px into plain, plain into heading) keeps line styles through undo and redo', async ({ page }) => {
    const big = textRec('big', 100, 360, 'BIG', { fontSize: 48 })
    const rec1 = textRec('b1', 100, 80, 'BIG\nbody')
    const plain = textRec('plain', 560, 360, 'Title')
    const rec2 = textRec('b2', 560, 80, 'Title\nbody', { headings: [1] })
    const { errors, at } = await openWithClipboard(page, [big, rec1, plain, rec2])
    // 1. 48 px "BIG" pasted over "BIG" adds no heading; undo & redo.
    await copyAllOf(page, at(130, 385))
    await caretAt(page, at(130, 92), 8)
    await page.keyboard.type('!')
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('ArrowLeft')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Control+v')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await waitSaved(page)
    const done1 = await storedDoc(page)
    expect(byId(done1, 'b1')).toEqual({ ...rec1, text: 'BIG\nbody!' })
    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'b1').text === 'BIG\nbody')
    expect(byId(await storedDoc(page), 'b1')).toEqual(rec1)
    await expect(undoButton(page)).toBeDisabled()
    await redoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'b1').text === 'BIG\nbody!')
    expect(byId(await storedDoc(page), 'b1')).toEqual(byId(done1, 'b1'))
    // 2. Plain "Title" pasted over heading "Title" keeps the heading (left by clicking empty canvas); undo & redo.
    await copyAllOf(page, at(590, 372))
    await caretAt(page, at(590, 92), 10)
    await page.keyboard.type('!')
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('ArrowLeft')
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Control+v')
    await page.mouse.click(at(950, 650).x, at(950, 650).y)
    await waitSaved(page)
    const done2 = await storedDoc(page)
    expect(byId(done2, 'b2')).toEqual({ ...rec2, text: 'Title\nbody!' })
    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'b2').text === 'Title\nbody')
    expect(byId(await storedDoc(page), 'b2')).toEqual(rec2)
    await redoButton(page).click()
    await storedWhen(page, (d) => byId(d, 'b2').text === 'Title\nbody!')
    expect(byId(await storedDoc(page), 'b2')).toEqual(byId(done2, 'b2'))
    expect(errors).toEqual([])
  })

  test('pasted bold/heading stays bold at normal size; multi-line paste splits a heading; external lines at heading end stay plain', async ({ page }) => {
    const marked = textRec('marked', 80, 320, 'bold here', { spans: [{ start: 0, end: 4, bold: true }], width: 220 })
    const heading = textRec('heading', 80, 460, 'Big\nx', { headings: [1], width: 220 })
    const src = textRec('src', 380, 460, 'A\nB', { width: 220 })
    const dest1 = textRec('b1', 80, 80, 'ab', { width: 260 })
    const dest2 = textRec('b2', 380, 80, 'Title\nbody', { headings: [1], width: 260 })
    const dest3 = textRec('b3', 680, 80, 'Title\nbody', { headings: [1], width: 260 })
    const { errors, at } = await openWithClipboard(page, [marked, heading, src, dest1, dest2, dest3])
    // 1. Bold word and heading word pasted into plain text arrive bold at normal size.
    await caretAt(page, at(90, 332), 0)
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await caretAt(page, at(90, 92), 1)
    await page.keyboard.press('Control+v')
    await storedWhen(page, (d) => byId(d, 'b1').text === 'aboldb')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await caretAt(page, at(95, 480), 0)
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await caretAt(page, at(90, 92), 6)
    await page.keyboard.press('Control+v')
    const d1 = await storedWhen(page, (d) => byId(d, 'b1').text === 'aboldbBig')
    expect(byId(d1, 'b1')).toEqual({ ...dest1, text: 'aboldbBig', spans: [{ start: 1, end: 5, bold: true }, { start: 6, end: 9, bold: true }] })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    // 2. Multi-line paste into the middle of a heading splits it into two headings.
    await copyAllOf(page, at(390, 472))
    await caretAt(page, at(410, 92), 2)
    await page.keyboard.press('Control+v')
    const d2 = await storedWhen(page, (d) => byId(d, 'b2').text === 'TiA\nBtle\nbody')
    expect(byId(d2, 'b2')).toEqual({ ...dest2, text: 'TiA\nBtle\nbody', headings: [1, 1] })
    await page.keyboard.press('Escape')
    // 3. External two-line plain text pasted at end of heading: second line is normal and not bold.
    await page.evaluate(() => navigator.clipboard.writeText('A\nB'))
    await caretAt(page, at(710, 92), 5)
    await page.keyboard.press('Control+v')
    const d3 = await storedWhen(page, (d) => byId(d, 'b3').text === 'TitleA\nB\nbody')
    expect(byId(d3, 'b3')).toEqual({ ...dest3, text: 'TitleA\nB\nbody' })
    await page.keyboard.press('Escape')
    expect(errors).toEqual([])
  })
})

test.describe('the box after a style rewrite', () => {
  // "WWW" fits a 160 wide box as a heading; "abcWWW" laid out with the heading's size on
  // "WWW" does not, so Fabric widens the box before the styles are tidied. Once tidied,
  // "abcXYWWW" at the normal size fits the original width again.
  const seed = (id: string, left: number, top: number, align: 'center' | 'right' | undefined, angle = 0) =>
    textRec(id, left, top, 'abc\nWWW', { headings: [0, 1], width: 160, angle, ...(align && { align }) })

  test('joining a heading onto a normal line and typing keeps width and position (left, center, right and rotated 30°)', async ({ page }) => {
    const cases = [
      { id: 'l', left: 80, top: 80, align: undefined, angle: 0 },
      { id: 'c', left: 340, top: 80, align: 'center' as const, angle: 0 },
      { id: 'r', left: 600, top: 80, align: 'right' as const, angle: 0 },
      { id: 'rot', left: 300, top: 340, align: 'center' as const, angle: 30 },
    ]
    const recs = cases.map((x) => seed(x.id, x.left, x.top, x.align, x.angle))
    const { errors, at } = await open(page, recs)
    for (const x of cases) {
      const rad = (x.angle * Math.PI) / 180
      const pt = x.angle
        ? at(x.left + 40 * Math.cos(rad) - 15 * Math.sin(rad), x.top + 40 * Math.sin(rad) + 15 * Math.cos(rad))
        : at(x.left + 80, x.top + 12)
      await caretAt(page, pt, 4) // the start of "WWW"
      await page.keyboard.press('Backspace')
      await page.keyboard.type('XY')
      await page.keyboard.press('Escape')
    }
    const done = await storedWhen(page, (d) => byId(d, 'rot').text === 'abcXYWWW')
    for (const [i, x] of cases.entries()) {
      const rec = recs[i]!
      const t = byId(done, x.id)
      if (x.angle) {
        expect(t.width).toBe(160)
        expect(t.left).toBeCloseTo(x.left, 0)
        expect(t.top).toBeCloseTo(x.top, 0)
        expect(t.headings).toBeUndefined()
      } else {
        const rest = { ...rec, headings: undefined }
        expect(t).toEqual({ ...rest, text: 'abcXYWWW' })
      }
    }
    expect(errors).toEqual([])
  })

  test('a width set with a side handle is kept after a style rewrite; a truly long word widens about the centre', async ({ page }) => {
    const rec = seed('t', 120, 120, undefined)
    const wide = seed('w', 520, 120, 'center')
    const reference = textRec('ref', 520, 420, 'abcXYZXYZXYZXYZWWW', { width: 160, align: 'center' })
    const { errors, at } = await open(page, [rec, wide, reference])
    // 1. Widen via side handle, then join heading onto normal line -> widened width kept.
    await page.mouse.click(at(140, 132).x, at(140, 132).y)
    await expect(page.locator('.inspector-title')).toHaveText('Text')
    const upper = page.locator('.canvas-container canvas.upper-canvas')
    const x = at(120 + 160 + 2, 0).x
    let handle: { x: number; y: number } | undefined
    for (let y = 130; y < 240 && !handle; y += 2) {
      const p = at(0, y)
      await page.mouse.move(x, p.y)
      if ((await upper.evaluate((el) => (el as HTMLElement).style.cursor)) === 'e-resize') handle = { x, y: p.y + 4 }
    }
    if (!handle) throw new Error('side handle not found')
    await drag(page, handle, { x: handle.x + 60, y: handle.y }, { steps: 6 })
    const widened = await storedWhen(page, (d) => byId(d, 't').width !== 160)
    const width = byId(widened, 't').width!
    expect(width).toBeGreaterThan(200)
    await caretAt(page, at(140, 132), 4)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('XY')
    const done1 = await storedWhen(page, (d) => byId(d, 't').text === 'abcXYWWW')
    expect(byId(done1, 't').width).toBe(width)
    expect(byId(done1, 't').left).toBe(120)
    await page.keyboard.press('Escape')
    // 2. Truly too-long word widens about centre to match reference.
    await caretAt(page, at(600, 132), 4)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('XYZXYZXYZXYZ')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await drag(page, at(600, 432), at(600, 472))
    const done2 = await storedWhen(page, (d) => byId(d, 'w').text === 'abcXYZXYZXYZXYZWWW' && byId(d, 'ref').top !== 420)
    const w = byId(done2, 'w')
    const ref = byId(done2, 'ref')
    expect(ref.width).toBeGreaterThan(160)
    expect(w.width).toBe(ref.width)
    expect(w.left + w.width! / 2).toBeCloseTo(520 + 160 / 2, 0)
    expect(errors).toEqual([])
  })
})

test.describe('changing the size of a formatted text', () => {
  test('v2 framed text keeps formatting and owner through a move, and "Select with contents" corner-scales it once', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const frame = { id: 'F', name: 'Spread', left: 50, top: 50, width: 700, height: 500 }
    const rec = { ...textRec('t', 100, 100, 'Title\nbody text', { headings: [1], spans: [{ start: 6, end: 10, italic: true }], width: 300 }), frameId: 'F' }
    await openBlank(page)
    await seedRaw(page, 2, { version: 2, title: 'Framed', frames: [frame], objects: [rec], viewport: UNIT })
    await openApp(page)
    const at = await sceneToPage(page, UNIT)
    // Move inside frame: keeps owner and formatting, then undo back to start.
    await drag(page, at(150, 120), at(170, 140))
    const moved = await storedWhen(page, (d) => byId(d, 't').left !== 100)
    expect(withoutSizes(moved.frames)).toEqual([frame])
    expect(byId(moved, 't')).toEqual({ ...rec, left: 120, top: 120 })
    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 't').left === 100)
    // Select with contents and corner-scale.
    await page.mouse.click(at(60, 36).x, at(60, 36).y) // the frame's label
    await page.getByRole('button', { name: 'Select with contents' }).click()
    await expect(page.locator('.inspector-title')).toHaveText('2 objects')
    await drag(page, at(750, 550), at(575, 425), { steps: 10 }) // the bottom-right corner, inwards
    const scaled = await storedWhen(page, (d) => d.frames![0]!.width !== 700)
    const k = scaled.frames![0]!.width / 700
    expect(k).toBeGreaterThan(0.7)
    expect(k).toBeLessThan(0.8)
    const t = byId(scaled, 't')
    expect(t.fontSize).toBeCloseTo(24 * k, 1) // once, not k squared
    expect(t.width).toBeCloseTo(300 * k, 1)
    expect({ ...t, fontSize: 0, width: 0, left: 0, top: 0 }).toEqual({ ...rec, fontSize: 0, width: 0, left: 0, top: 0 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(await storedDoc(page)).toEqual(scaled)
    await undoButton(page).click()
    await storedWhen(page, (d) => d.frames![0]!.width === 700)
    expect(byId(await storedDoc(page), 't')).toEqual(rec)
    expect(errors).toEqual([])
  })

  test('the font size field redraws headings at their ratio; one undo restores it', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'Title\nbody', { headings: [1], spans: [{ start: 6, end: 10, italic: true }], width: 500 })
    const { errors, at } = await open(page, [rec])
    const ink0 = await inkIn(page, 90, 90, 800, 500)
    await page.mouse.click(at(130, 120).x, at(130, 120).y)
    await page.getByLabel('Font size').fill('40')
    const sized = await storedWhen(page, (d) => byId(d, 't').fontSize === 40)
    expect(byId(sized, 't')).toEqual({ ...rec, fontSize: 40 })
    await page.keyboard.press('Escape')
    await page.mouse.click(at(900, 650).x, at(900, 650).y)
    await expect(page.locator('.inspector-title')).toHaveCount(0)
    await waitSaved(page)
    const ink1 = await inkIn(page, 90, 90, 800, 500)
    expect((ink1.bottom - ink1.top) / (ink0.bottom - ink0.top)).toBeCloseTo(40 / 24, 1) // the heading line too
    await undoButton(page).click()
    await storedWhen(page, (d) => byId(d, 't').fontSize === 24)
    expect(byId(await storedDoc(page), 't')).toEqual(rec)
    expect(errors).toEqual([])
  })
})

test.describe('CRLF, IME composition, and plain text keys', () => {
  test('CRLF keeps breaks on move and normalises on edit; IME works on empty heading and bold; new plain text stores exact keys', async ({ page }) => {
    const crlf = textRec('crlf', 80, 80, 'Title\r\nbody bold', { headings: [1], spans: [{ start: 12, end: 16, bold: true }] })
    const ime = textRec('ime', 80, 300, 'Title\n\nplain bold', { headings: [1, 2], spans: [{ start: 13, end: 17, bold: true }] })
    const { errors, at } = await open(page, [crlf, ime])
    // 1. CRLF: move preserves exact record; typing normalises to \n keeping heading and spans.
    await drag(page, at(110, 100), at(120, 110))
    const moved = await storedWhen(page, (d) => byId(d, 'crlf').left !== 80)
    expect(byId(moved, 'crlf')).toEqual({ ...crlf, left: 90, top: 90 })
    await page.keyboard.press('Escape')
    await page.mouse.dblclick(at(130, 120).x, at(130, 120).y)
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.type('!')
    const typed = await storedWhen(page, (d) => byId(d, 'crlf').text?.endsWith('!') === true)
    expect(byId(typed, 'crlf')).toEqual({ ...crlf, left: 90, top: 90, text: 'Title\nbody bold!', spans: [{ start: 11, end: 16, bold: true }] })
    await page.keyboard.press('Escape')
    // 2. IME composition on empty heading line and inside a bold run.
    const cdp = await page.context().newCDPSession(page)
    await caretAt(page, at(110, 312), 6)
    await cdp.send('Input.imeSetComposition', { text: 'k', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.imeSetComposition', { text: 'ka', selectionStart: 2, selectionEnd: 2 })
    await cdp.send('Input.insertText', { text: 'カ' })
    await page.keyboard.type('Z')
    await storedWhen(page, (d) => byId(d, 'ime').text === 'Title\nカZ\nplain bold')
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await cdp.send('Input.imeSetComposition', { text: 'n', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.insertText', { text: 'ン' })
    await page.keyboard.type('Q')
    const imeDone = await storedWhen(page, (d) => byId(d, 'ime').text?.includes('Q') === true)
    expect(byId(imeDone, 'ime')).toEqual({ ...ime, text: 'Title\nカZ\nplain boンQld', spans: [{ start: 15, end: 21, bold: true }] })
    await page.keyboard.press('Escape')
    // 3. New plain text created with Text tool stores exact keys.
    await page.keyboard.press('t')
    await page.mouse.click(at(560, 200).x, at(560, 200).y)
    await page.keyboard.type('just words')
    await page.keyboard.press('Escape')
    const created = await storedWhen(page, (d) => d.objects.length === 3)
    const plain = created.objects.find((o) => o.text === 'just words')!
    expect(Object.keys(plain)).toEqual(['id', 'left', 'top', 'angle', 'type', 'text', 'fontSize', 'width', 'drawnHeight', 'code'])
    expect(errors).toEqual([])
  })
})

test.describe('Select All with leading and trailing note images', () => {
  const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
    'base64',
  )

  test('Ctrl+A copies, cuts, deletes, types over, and pastes over edge note images without errors', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.route('**/api/notes-assets/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG }))
    const imgBlocks = [
      { type: 'noteImage', raw: '![Top](assets/top.png)', alt: 'Top', src: 'assets/top.png' },
      { type: 'paragraph', content: [{ text: 'Middle' }] },
      { type: 'noteImage', raw: '![Bottom](assets/bottom.png)', alt: 'Bottom', src: 'assets/bottom.png' },
    ]
    const divBlocks = [
      { type: 'divider' },
      { type: 'paragraph', content: [{ text: 'Middle' }] },
      { type: 'noteImage', raw: '![Bottom](assets/bottom.png)', alt: 'Bottom', src: 'assets/bottom.png' },
    ]
    const n1 = textRec('n1', 80, 80, 'Top\nMiddle\nBottom', { blocks: imgBlocks, width: 260 })
    const n2 = textRec('n2', 420, 80, '\nMiddle\nBottom', { blocks: divBlocks, width: 260 })
    const dest = textRec('dest', 80, 320, 'Dest', { width: 260 })
    const { errors, at } = await open(page, [n1, n2, dest])

    // Seed clipboard with distinct stale text first.
    await page.evaluate(() => navigator.clipboard.writeText('STALE CLIPBOARD'))

    // 1. Open [image, Middle, image], Ctrl+A, Ctrl+C -> paste into dest must bring both images and Middle.
    await page.mouse.dblclick(at(120, 110).x, at(120, 110).y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Control+c')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('![Top](assets/top.png)\nMiddle\n![Bottom](assets/bottom.png)')
    await page.keyboard.press('Escape')

    await page.mouse.dblclick(at(120, 332).x, at(120, 332).y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Control+v')
    const pasted = await storedWhen(page, (d) => Array.isArray(byId(d, 'dest').blocks))
    expect((byId(pasted, 'dest').blocks as Array<{ type: string }>).map((b) => b.type)).toEqual(['noteImage', 'paragraph', 'noteImage', 'paragraph'])
    expect(byId(pasted, 'dest').text).toContain('Middle')
    expect(byId(pasted, 'dest').text).not.toContain('STALE')
    await page.keyboard.press('Escape')

    // 2. Open [image, Middle, image], Ctrl+A -> Backspace, Undo, Delete, Undo, type 'Fresh', Undo, Ctrl+X.
    await page.mouse.dblclick(at(120, 110).x, at(120, 110).y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)

    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Backspace')
    expect((await editedText(page))?.value).toBe('')
    await page.keyboard.press('Control+z')

    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Delete')
    expect((await editedText(page))?.value).toBe('')
    await page.keyboard.press('Control+z')

    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.type('Fresh')
    expect((await editedText(page))?.value).toBe('Fresh')
    await page.keyboard.press('Control+z')

    await page.evaluate(() => navigator.clipboard.writeText('Pasted over'))
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Control+v')
    expect((await editedText(page))?.value).toBe('Pasted over')
    await page.keyboard.press('Control+z')

    await page.evaluate(() => navigator.clipboard.writeText('STALE AGAIN'))
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Control+x')
    expect((await editedText(page))?.value).toBe('')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('![Top](assets/top.png)\nMiddle\n![Bottom](assets/bottom.png)')
    await page.keyboard.press('Escape')

    // 3. Open [divider, Middle, image], Ctrl+A, Ctrl+X -> clears cleanly with no error.
    await page.mouse.dblclick(at(460, 110).x, at(460, 110).y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Control+x')
    expect((await editedText(page))?.value).toBe('')
    await page.keyboard.press('Escape')

    expect(errors).toEqual([])
  })
})
