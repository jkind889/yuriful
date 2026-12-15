import { expect, test } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { quickBoardSaves, SELECT_ALL, editedText, openApp, openBlank, redoButton, seedRaw, settleEditFocus, pollStored, storedDoc, undoButton, waitSaved } from './helpers.ts'

test.beforeEach(quickBoardSaves)

/**
 * Links from words in a text to a frame of the board (rules L1 to L17), with real keys and the real
 * panel, on synthetic album-review content.
 */

const REVIEW = 'LOONA [X X] 리뷰\nThe track-by-track notes are below.\nButterfly (나비) soars.'
const NOTES = { start: 19, end: 39 } // "track-by-track notes"
const BUTTERFLY = { start: 51, end: 64 } // "Butterfly (나비)"
const CONTENTS = 'Contents\nLOONA [X X]\nUNFORGIVEN\nFearless'

const board = {
  version: 2,
  title: 'Reviews',
  frames: [
    { id: 'L', name: 'LOONA [X X]', left: 60, top: 60, width: 440, height: 560 },
    { id: 'U', name: 'UNFORGIVEN', left: 560, top: 60, width: 400, height: 260 },
    { id: 'Fe', name: 'Fearless', left: 560, top: 360, width: 400, height: 220 },
  ],
  objects: [
    { id: 'r', type: 'text', text: REVIEW, left: 80, top: 90, angle: 0, width: 400, fontSize: 18, headings: [1], frameId: 'L' },
    { id: 'c', type: 'text', text: CONTENTS, left: 80, top: 360, angle: 0, width: 300, fontSize: 18, frameId: 'L' },
    { id: 'u', type: 'text', text: 'Plain card', left: 580, top: 90, angle: 0, width: 300, fontSize: 18, frameId: 'U' },
  ],
  viewport: { zoom: 1, panX: 0, panY: 0 },
}

type Rec = { id: string; text?: string; spans?: Array<Record<string, unknown>>; locked?: true }
const rec = async (page: Page, id: string) => (await storedDoc(page)).objects.find((o) => o.id === id) as Rec | undefined
const row = (page: Page, id: string) => page.locator(`[data-layer-id="${id}"]`)
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const search = (page: Page) => page.getByRole('combobox', { name: 'Search frames' })

async function at(page: Page, x: number, y: number) {
  const box = (await page.locator('.canvas-host').boundingBox())!
  return { x: box.x + x, y: box.y + y }
}
async function edit(page: Page, x: number, y: number) {
  const p = await at(page, x, y)
  await page.mouse.dblclick(p.x, p.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await settleEditFocus(page)
}
/** Highlights [start, end) of the edited text with the keys. */
async function highlight(page: Page, range: { start: number; end: number }) {
  await page.keyboard.press('Control+Home')
  for (let i = 0; i < range.start; i++) await page.keyboard.press('ArrowRight')
  for (let i = range.start; i < range.end; i++) await page.keyboard.press('Shift+ArrowRight')
  expect(await editedText(page)).toMatchObject({ start: range.start, end: range.end })
}
/** Where a card's words are, as the page lays them out: the card's box and the box of every character. */
function layout(page: Page, id: string) {
  return page.evaluate((id) => {
    const card = document.querySelector(`.scene-layer [data-id="${id}"]`) as HTMLElement
    const r = (b: DOMRect) => [b.left, b.top, b.width, b.height].map((v) => Math.round(v * 100) / 100)
    const chars: number[][] = []
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      for (let i = 0; i < (n.textContent ?? '').length; i++) {
        const range = document.createRange()
        range.setStart(n, i)
        range.setEnd(n, i + 1)
        chars.push(r(range.getBoundingClientRect()))
      }
    }
    return { card: r(card.getBoundingClientRect()), chars }
  }, id)
}

/** The same card box exactly, and every character in the same place to 0.05 px (a link's span splits the text into runs, which the browser places to a hundredth of a pixel). */
function expectSameLayout(now: Awaited<ReturnType<typeof layout>>, was: Awaited<ReturnType<typeof layout>>) {
  expect(now.card).toEqual(was.card)
  expect(now.chars.length).toBe(was.chars.length)
  now.chars.forEach((c, i) => c.forEach((v, k) => expect(Math.abs(v - was.chars[i]![k]!), `character ${i}`).toBeLessThanOrEqual(0.05)))
}

test.beforeEach(async ({ page }) => {
  await openBlank(page)
  await seedRaw(page, 2, board)
  await openApp(page)
})

test('a highlighted range is linked with the panel and with Ctrl+K; the keyboard comes back with the range; nothing moves', async ({ page }) => {
  const idle = await layout(page, 'r')
  await edit(page, 100, 100)
  const editing = await layout(page, 'r')
  await highlight(page, NOTES)
  await button(page, 'Link to frame…').click()
  await expect(search(page)).toBeFocused()
  await page.keyboard.type('UNFOR')
  await page.keyboard.press('Enter')
  await expect(search(page)).toHaveCount(0)
  expect(await editedText(page)).toMatchObject({ start: NOTES.start, end: NOTES.end, focused: true })
  await expect.poll(async () => (await rec(page, 'r'))?.spans).toEqual([{ start: NOTES.start, end: NOTES.end, link: 'U' }])
  await expect(button(page, '→ UNFORGIVEN')).toBeVisible()
  expectSameLayout(await layout(page, 'r'), editing) // linking moved nothing in the edited card
  // Leaving and entering the edit of the linked text moves nothing either.
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await editedText(page)) === null).toBe(true)
  expectSameLayout(await layout(page, 'r'), idle)
  const deco = await page.evaluate(() => {
    const s = getComputedStyle(document.querySelector('.scene-layer [data-id="r"] [data-link="U"]') as HTMLElement)
    return { line: s.textDecorationLine, color: s.textDecorationColor }
  })
  expect(deco).toEqual({ line: 'underline', color: 'rgb(108, 123, 242)' })
  await edit(page, 100, 100)
  expectSameLayout(await layout(page, 'r'), editing)

  // Ctrl+K: the keyboard comes back with the range, and Bold then acts on exactly those characters.
  await highlight(page, BUTTERFLY)
  await page.keyboard.press('Control+k')
  await expect(search(page)).toBeFocused()
  await page.keyboard.type('Fear')
  await page.keyboard.press('Enter')
  expect(await editedText(page)).toMatchObject({ start: BUTTERFLY.start, end: BUTTERFLY.end, focused: true })
  await expect.poll(async () => (await rec(page, 'r'))?.spans?.at(-1)).toEqual({ start: BUTTERFLY.start, end: BUTTERFLY.end, link: 'Fe' })
  expectSameLayout(await layout(page, 'r'), editing)
  await page.keyboard.press('Control+b')
  await expect.poll(async () => (await rec(page, 'r'))?.spans?.at(-1)).toEqual({ start: BUTTERFLY.start, end: BUTTERFLY.end, bold: true, link: 'Fe' })
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await editedText(page)) === null).toBe(true)
  const bolded = await layout(page, 'r')
  await waitSaved(page)
  await page.reload()
  await expect.poll(async () => (await rec(page, 'r'))?.spans?.length).toBe(2)
  await expect(page.locator('.scene-layer [data-id="r"]')).toBeVisible()
  expectSameLayout(await layout(page, 'r'), bolded)
})

test('a contents card links three lines to three frames; each is followed from the panel, editing or not; Return to start gives back the view', async ({ page }) => {
  await edit(page, 100, 370)
  const lines = [{ start: 9, end: 20, name: 'LOONA' }, { start: 21, end: 31, name: 'UNFOR' }, { start: 32, end: 40, name: 'Fear' }]
  for (const l of lines) {
    await highlight(page, l)
    await page.keyboard.press('Control+k')
    await page.keyboard.type(l.name)
    await page.keyboard.press('Enter')
  }
  await expect.poll(async () => (await rec(page, 'c'))?.spans).toEqual([{ start: 9, end: 20, link: 'L' }, { start: 21, end: 31, link: 'U' }, { start: 32, end: 40, link: 'Fe' }])
  // While editing, the caret's link alone.
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowLeft')
  await expect(button(page, '→ Fearless')).toBeVisible()
  await expect(button(page, '→ UNFORGIVEN')).toHaveCount(0)
  await waitSaved(page)
  const start = (await storedDoc(page)).viewport
  await button(page, '→ Fearless').click()
  await expect.poll(async () => (await editedText(page)) === null).toBe(true)
  await pollStored(page, doc => doc.viewport).not.toEqual(start)
  await button(page, 'Return to start').click()
  await pollStored(page, doc => doc.viewport).toEqual(start)
  // The card only selected: every frame it links to, in reading order.
  await row(page, 'c').click()
  await expect(page.locator('.link-follow')).toHaveText(['→ LOONA [X X]', '→ UNFORGIVEN', '→ Fearless'])
  await button(page, '→ UNFORGIVEN').click()
  await pollStored(page, doc => doc.viewport).not.toEqual(start)
  await button(page, 'Return to start').click()
  await pollStored(page, doc => doc.viewport).toEqual(start)
})

test('renaming the target shows on the button; deleting it makes the words plain, and one Undo brings back frame and link', async ({ page }) => {
  await row(page, 'c').click()
  await button(page, 'Link to frame…').click()
  await search(page).fill('UNFOR')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await rec(page, 'c'))?.spans).toEqual([{ start: 0, end: CONTENTS.length, link: 'U' }])
  await row(page, 'U').click()
  const name = page.getByLabel('Name', { exact: true })
  await name.fill('UNFORGIVEN (2023)')
  await name.press('Enter')
  await row(page, 'c').click()
  await expect(button(page, '→ UNFORGIVEN (2023)')).toBeVisible()
  expect((await rec(page, 'c'))?.spans).toEqual([{ start: 0, end: CONTENTS.length, link: 'U' }])

  await row(page, 'U').click()
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await rec(page, 'c'))?.spans).toBeUndefined()
  await pollStored(page, doc => doc.frames?.map((f) => f.id)).toEqual(['L', 'Fe'])
  await undoButton(page).click()
  await expect.poll(async () => (await rec(page, 'c'))?.spans).toEqual([{ start: 0, end: CONTENTS.length, link: 'U' }])
  expect((await storedDoc(page)).frames?.map((f) => f.id)).toEqual(['L', 'U', 'Fe'])
  await redoButton(page).click()
  await expect.poll(async () => (await rec(page, 'c'))?.spans).toBeUndefined()
  await waitSaved(page)
  await page.reload()
  await expect(row(page, 'c')).toBeVisible()
  expect((await rec(page, 'c'))?.spans).toBeUndefined()
})

test('a whole card linked and unlinked; a locked linked card is followed from the panel', async ({ page }) => {
  await row(page, 'u').click()
  await expect(button(page, 'Remove link')).toBeDisabled()
  await page.keyboard.press('Control+k')
  await page.keyboard.type('LOONA')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await rec(page, 'u'))?.spans).toEqual([{ start: 0, end: 10, link: 'L' }])
  await page.keyboard.press('Control+Shift+L')
  await expect(page.locator('.inspector-title')).toHaveText('Text · Locked')
  await expect(button(page, 'Link to frame…')).toBeDisabled()
  await expect(button(page, 'Remove link')).toBeDisabled()
  await page.keyboard.press('Control+k') // claimed, nothing opens
  await expect(search(page)).toHaveCount(0)
  await waitSaved(page)
  const start = (await storedDoc(page)).viewport
  await button(page, '→ LOONA [X X]').click()
  await pollStored(page, doc => doc.viewport).not.toEqual(start)
  await button(page, 'Return to start').click()
  await page.keyboard.press('Control+Shift+L')
  await expect(page.locator('.inspector-title')).toHaveText('Text')
  await button(page, 'Remove link').click()
  await expect.poll(async () => (await rec(page, 'u'))?.spans).toBeUndefined()
})

test('typing inside a link is linked, at its end it is not; Enter inside leaves two links; in-edit Undo and Redo; board Undo after leaving', async ({ page }) => {
  await edit(page, 100, 100)
  await highlight(page, NOTES)
  await page.keyboard.press('Control+k')
  await page.keyboard.type('UNFOR')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await rec(page, 'r'))?.spans).toEqual([{ start: 19, end: 39, link: 'U' }])
  await page.keyboard.press('ArrowRight') // to the link's end
  await page.keyboard.type('!')
  await highlight(page, { start: 24, end: 24 }) // inside "track-by"
  await page.keyboard.type('Z')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await rec(page, 'r'))?.text).toBe('LOONA [X X] 리뷰\nThe trackZ\n-by-track notes! are below.\nButterfly (나비) soars.')
  await expect.poll(async () => (await rec(page, 'r'))?.spans).toEqual([{ start: 19, end: 41, link: 'U' }])
  // In-edit Undo steps back through the typing and then the link (the edit stays open).
  for (let i = 0; i < 6 && (await undoButton(page).isEnabled()); i++) await undoButton(page).click()
  await expect.poll(async () => (await rec(page, 'r'))?.spans).toBeUndefined()
  expect((await rec(page, 'r'))?.text).toBe(REVIEW)
  expect(await editedText(page)).not.toBeNull()
  await redoButton(page).click()
  await expect.poll(async () => (await rec(page, 'r'))?.spans).toEqual([{ start: 19, end: 39, link: 'U' }])
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await editedText(page)) === null).toBe(true)
  await undoButton(page).click()
  await expect.poll(async () => (await rec(page, 'r'))?.spans).toBeUndefined()
})

test.describe('clipboard', () => {
  test.describe.configure({ mode: 'serial' })

  test('the frame tour shows a frame with linked words; Duplicate and board copy and paste keep the links', async ({ page, context }) => {
    await row(page, 'c').click()
    await page.keyboard.press('Control+k')
    await page.keyboard.type('Fear')
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await rec(page, 'c'))?.spans).toEqual([{ start: 0, end: CONTENTS.length, link: 'Fe' }])
    await waitSaved(page)
    await button(page, 'Frame tour').click()
    const tour = page.getByRole('dialog', { name: 'Frame tour' })
    await expect(tour).toBeVisible()
    for (let i = 0; i < 3 && !(await tour.getByRole('img', { name: 'LOONA [X X]' }).count()); i++) await tour.getByRole('button', { name: 'Next frame' }).click()
    await expect(tour.getByRole('img', { name: 'LOONA [X X]' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(tour).toHaveCount(0)

    await row(page, 'c').click()
    await page.keyboard.press('Control+d')
    await pollStored(page, doc => doc.objects.length).toBe(4)
    expect((await storedDoc(page)).objects[3]).toMatchObject({ text: CONTENTS, spans: [{ start: 0, end: CONTENTS.length, link: 'Fe' }] })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await row(page, 'c').click()
    await page.keyboard.press('Control+c')
    const empty = await at(page, 700, 650)
    await page.mouse.move(empty.x, empty.y)
    await page.keyboard.press('Control+v')
    await pollStored(page, doc => doc.objects.length).toBe(5)
    expect((await storedDoc(page)).objects[4]).toMatchObject({ text: CONTENTS, spans: [{ start: 0, end: CONTENTS.length, link: 'Fe' }] })
  })

  test('the picker keeps its keys: J, Enter, Esc and Ctrl+C/V act in its field, never on the board; the Jump panel and the Font size field are untouched', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await edit(page, 100, 100)
    await highlight(page, NOTES)
    await page.keyboard.press('Control+k')
    await page.keyboard.type('j')
    await expect(search(page)).toHaveValue('j')
    await expect(page.locator('.frame-nav-panel')).toHaveCount(1) // the picker's own list only: the Jump panel did not open
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Control+c')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('j')
    await page.evaluate(() => navigator.clipboard.writeText('Fear'))
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('Control+v')
    await expect(search(page)).toHaveValue('Fear')
    expect((await storedDoc(page)).objects).toHaveLength(3)
    await page.keyboard.press('Escape') // closes the picker only: the edit stays open, with its range
    await expect(search(page)).toHaveCount(0)
    expect(await editedText(page)).toMatchObject({ start: NOTES.start, end: NOTES.end, focused: true })
    expect((await rec(page, 'r'))?.spans).toBeUndefined()
    // A press outside the picker closes it and changes nothing.
    await page.keyboard.press('Control+k')
    await page.getByLabel('Font size').click()
    await expect(search(page)).toHaveCount(0)
    await expect(page.getByLabel('Font size')).toHaveValue('18')
    expect(await editedText(page)).not.toBeNull() // the edit stays open (the page shows its range again when it has the keyboard)
    await page.keyboard.press('Enter') // nothing typed: the field gives the keyboard back to the text
    expect(await editedText(page)).toMatchObject({ start: NOTES.start, end: NOTES.end, focused: true })
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await editedText(page)) === null).toBe(true)
    await page.keyboard.press('j')
    await expect(page.getByRole('combobox', { name: 'Search frames' })).toBeFocused() // the Jump panel, now that the board has the keys
    await page.keyboard.press('Escape')
    expect((await rec(page, 'r'))?.spans).toBeUndefined()
  })
})

for (const size of [{ width: 1280, height: 800 }, { width: 1366, height: 650 }, { width: 1536, height: 730 }]) {
  test(`the picker opens in view, beside the panel, with every frame in sight (${size.width}×${size.height}); a layer row pressed while it is open is selected`, async ({ page }) => {
    await page.setViewportSize(size)
    await edit(page, 100, 100)
    await highlight(page, NOTES)
    // The Link row itself is in view without scrolling the panel.
    const link = (await button(page, 'Link to frame…').boundingBox())!
    const panel = (await page.locator('.inspector').boundingBox())!
    expect(link.y).toBeGreaterThanOrEqual(panel.y)
    expect(link.y + link.height).toBeLessThanOrEqual(panel.y + panel.height)
    const rowBefore = (await row(page, 'c').boundingBox())!
    await page.keyboard.press('Control+k')
    await expect(search(page)).toBeFocused()
    // The search field and all three frames are really on screen: the element at each one's centre is itself.
    const options = page.locator('.link-picker').getByRole('option')
    await expect(options).toHaveCount(3)
    for (const target of [search(page), options.nth(0), options.nth(1), options.nth(2)]) {
      const box = (await target.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(size.height)
      expect(box.x + box.width).toBeLessThanOrEqual(panel.x) // beside the panel, not under it
      const hit = await target.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), { x: box.x + box.width / 2, y: box.y + box.height / 2 })
      expect(hit).toBe(true)
    }
    // Opening it moved nothing in the column: the layer row is where it was, and a press on it selects it.
    expect(await row(page, 'c').boundingBox()).toEqual(rowBefore)
    await row(page, 'c').click()
    await expect(search(page)).toHaveCount(0)
    await expect(row(page, 'c')).toHaveAttribute('aria-selected', 'true')
    expect(await editedText(page)).toBeNull()
    expect((await rec(page, 'r'))?.spans).toBeUndefined()
  })
}

test('held keys in the picker: a held Enter links once and adds no line break to the text; a held Esc only closes the picker; Ctrl+K again closes it', async ({ page }) => {
  await edit(page, 100, 100)
  await highlight(page, NOTES)
  await page.keyboard.press('Control+k')
  await page.keyboard.type('UNFOR')
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  expect(await editedText(page)).toMatchObject({ value: REVIEW, start: NOTES.start, end: NOTES.end, focused: true })
  await expect.poll(async () => (await rec(page, 'r'))?.spans).toEqual([{ start: NOTES.start, end: NOTES.end, link: 'U' }])
  // An Enter pressed afresh afterwards is the text's own.
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  expect((await editedText(page))?.value).toBe(REVIEW.slice(0, NOTES.end) + '\n' + REVIEW.slice(NOTES.end))
  await page.keyboard.press('Backspace')
  // Esc held in the picker closes it and leaves the edit open.
  await highlight(page, BUTTERFLY)
  await page.keyboard.press('Control+k')
  await expect(search(page)).toBeFocused()
  await page.keyboard.down('Escape')
  await page.keyboard.down('Escape')
  await page.keyboard.down('Escape')
  await page.keyboard.up('Escape')
  await expect(search(page)).toHaveCount(0)
  expect(await editedText(page)).toMatchObject({ value: REVIEW, start: BUTTERFLY.start, end: BUTTERFLY.end, focused: true })
  // Tab closes it as Esc does: the keyboard is back in the text, never left nowhere.
  await page.keyboard.press('Control+k')
  await expect(search(page)).toBeFocused()
  // Held, its repeats go nowhere: in the text a Tab would leave the edit (or nest a list item).
  await page.keyboard.down('Tab')
  await page.keyboard.down('Tab')
  await page.keyboard.down('Tab')
  await page.keyboard.up('Tab')
  await expect(search(page)).toHaveCount(0)
  expect(await editedText(page)).toMatchObject({ value: REVIEW, start: BUTTERFLY.start, end: BUTTERFLY.end, focused: true })
  // Ctrl+K in the picker's field is claimed and closes it.
  await page.keyboard.press('Control+k')
  await expect(search(page)).toBeFocused()
  const prevented = page.evaluate(() => new Promise<boolean>((resolve) => window.addEventListener('keydown', function seen(e) { if (e.key.toLowerCase() !== 'k') return; window.removeEventListener('keydown', seen, true); setTimeout(() => resolve(e.defaultPrevented), 0) }, true)))
  await page.keyboard.press('Control+k')
  expect(await prevented).toBe(true)
  await expect(search(page)).toHaveCount(0)
  expect(await editedText(page)).toMatchObject({ start: BUTTERFLY.start, end: BUTTERFLY.end, focused: true })
})
