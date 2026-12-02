import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { editedText, openApp, openBlank, seedRaw, storedDoc, undoButton, waitSaved } from './helpers.ts'
import type { StoredBoard } from './helpers.ts'

/**
 * The Font size field (rules F1 to F12): typing is a draft; Enter, Tab and the field losing the
 * keyboard commit it once; Esc discards it; arrows and the spinner step at once; while a text is
 * edited, the keyboard goes back to it with its range. Synthetic album-review content only.
 */

const REVIEW = 'LOONA [X X] 리뷰\nButterfly (나비) soars'
const board = {
  version: 1,
  title: 'Font sizes',
  objects: [
    { id: 'a', type: 'text', text: REVIEW, left: 100, top: 100, angle: 0, width: 360, fontSize: 18 },
    { id: 'b', type: 'text', text: 'UNFORGIVEN', left: 100, top: 400, angle: 0, width: 300, fontSize: 24 },
    { id: 'l', type: 'text', text: 'Locked note', left: 600, top: 100, angle: 0, width: 240, fontSize: 20, locked: true },
    { id: 'c', type: 'text', text: 'Scaled 나비', left: 600, top: 400, angle: 0, width: 240, fontSize: 17.6 },
  ],
  viewport: { zoom: 1, panX: 0, panY: 0 },
}

const field = (page: Page) => page.getByLabel('Font size')
const row = (page: Page, id: string) => page.locator(`[data-layer-id="${id}"]`)
const sizeOf = (doc: StoredBoard, id: string) => (doc.objects.find((o) => o.id === id) as { fontSize?: number } | undefined)?.fontSize
const stored = async (page: Page, id: string) => sizeOf(await storedDoc(page), id)
const fieldHasKeyboard = (page: Page) => page.evaluate(() => document.activeElement?.id !== undefined && document.activeElement === document.querySelector('input[type="number"]'))
/** The page point of a scene point (zoom 1, no pan). */
async function at(page: Page, x: number, y: number) {
  const box = (await page.locator('.canvas-host').boundingBox())!
  return { x: box.x + x, y: box.y + y }
}

test.beforeEach(async ({ page }) => {
  await openBlank(page)
  await seedRaw(page, 1, board)
  await openApp(page)
})

test('F1, F2: typing 120 over 18 changes only the field; Enter applies it once, and one Undo gives back 18', async ({ page }) => {
  await row(page, 'a').click()
  await expect(field(page)).toHaveValue('18')
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('1')
  await expect(field(page)).toHaveValue('1')
  await page.keyboard.type('2')
  await expect(field(page)).toHaveValue('12')
  await page.keyboard.type('0')
  await expect(field(page)).toHaveValue('120')
  // Nothing on the board changed, recorded or saved while typing.
  await expect(undoButton(page)).toBeDisabled()
  expect(await stored(page, 'a')).toBe(18)
  await page.keyboard.press('Enter')
  await expect.poll(() => stored(page, 'a')).toBe(120)
  await expect(field(page)).toHaveValue('120')
  expect(await fieldHasKeyboard(page)).toBe(false) // no text is edited: the field lets go of the keyboard
  await undoButton(page).click()
  await expect.poll(() => stored(page, 'a')).toBe(18)
  await expect(undoButton(page)).toBeDisabled()
  await expect(field(page)).toHaveValue('18') // F10: the field follows Undo
  await page.keyboard.press('v') // the keys are the canvas's again
  await expect(page.locator('.toolbar [aria-pressed="true"]')).toHaveAccessibleName(/Select/)
})

test('F1, F3: the field can be emptied; Esc discards the draft and nothing changes', async ({ page }) => {
  await row(page, 'a').click()
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await expect(field(page)).toHaveValue('')
  await page.keyboard.type('77')
  await page.keyboard.press('Escape')
  await expect(field(page)).toHaveValue('18')
  expect(await fieldHasKeyboard(page)).toBe(false)
  await expect(undoButton(page)).toBeDisabled()
  expect(await stored(page, 'a')).toBe(18)
})

test('F4, F5: out-of-range drafts are held to 6..400, an empty one is discarded, Tab commits, an unchanged draft records nothing', async ({ page }) => {
  await row(page, 'a').click()
  const commit = async (typed: string, key = 'Enter') => {
    await field(page).click()
    await page.keyboard.press('Control+a')
    if (typed) await page.keyboard.type(typed)
    else await page.keyboard.press('Backspace')
    await page.keyboard.press(key)
  }
  await commit('3')
  await expect.poll(() => stored(page, 'a')).toBe(6)
  await expect(field(page)).toHaveValue('6')
  await commit('999')
  await expect.poll(() => stored(page, 'a')).toBe(400)
  await expect(field(page)).toHaveValue('400')
  await commit('')
  await expect(field(page)).toHaveValue('400')
  await commit('20.6', 'Tab')
  await expect.poll(() => stored(page, 'a')).toBe(21)
  // A text scaled to 17.6 shows 18: focusing the field and pressing Enter, or typing the 18 it shows, changes nothing.
  await row(page, 'c').click()
  await expect(field(page)).toHaveValue('18')
  await waitSaved(page)
  const before = await storedDoc(page)
  await field(page).click()
  await page.keyboard.press('Enter')
  await commit('18')
  await commit('18', 'Tab')
  await expect(field(page)).toHaveValue('18')
  await page.waitForTimeout(400)
  expect(await storedDoc(page)).toEqual(before)
  expect(await stored(page, 'c')).toBe(17.6)
})

test('F6: ArrowUp and ArrowDown and the spinner step by one at once, keeping the keyboard; from the text’s size when the field is empty', async ({ page }) => {
  await row(page, 'a').click()
  await field(page).click()
  await page.keyboard.press('ArrowUp')
  await expect.poll(() => stored(page, 'a')).toBe(19)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => stored(page, 'a')).toBe(17)
  await expect(field(page)).toHaveValue('17')
  expect(await fieldHasKeyboard(page)).toBe(true)
  // a typed draft steps from what the field shows
  await page.keyboard.press('Control+a')
  await page.keyboard.type('30')
  await page.keyboard.press('ArrowUp')
  await expect.poll(() => stored(page, 'a')).toBe(31)
  // empty: from the text's size
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => stored(page, 'a')).toBe(30)
  // the spinner's up button, also on an empty field
  const box = (await field(page).boundingBox())!
  await page.mouse.click(box.x + box.width - 16, box.y + 8)
  await expect.poll(() => stored(page, 'a')).toBe(31)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await page.mouse.click(box.x + box.width - 16, box.y + 8)
  await expect.poll(() => stored(page, 'a')).toBe(32)
  await expect(field(page)).toHaveValue('32')
})

test('F7, F8: while a text is edited with a range highlighted, a typed size applies to the whole card and the keyboard goes back to that range', async ({ page }) => {
  const card = await at(page, 160, 112)
  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+Home')
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight')
  expect(await editedText(page)).toMatchObject({ start: 0, end: 5, focused: true })
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('30')
  expect(await editedText(page)).toMatchObject({ value: REVIEW })
  await page.keyboard.press('Enter')
  await expect.poll(() => stored(page, 'a')).toBe(30)
  expect(await editedText(page)).toMatchObject({ value: REVIEW, start: 0, end: 5, focused: true })
  // Bold acts on exactly those characters, and typing replaces them: the edit is still open.
  await page.keyboard.press('Control+b')
  await expect(page.locator('.scene-layer .ProseMirror strong')).toHaveText('LOONA')
  await page.keyboard.type('X')
  expect(await editedText(page)).toMatchObject({ value: REVIEW.replace('LOONA', 'X'), focused: true })
  // Esc in the field also gives the keyboard back, with the caret where it was.
  await field(page).click()
  await page.keyboard.type('5')
  await page.keyboard.press('Escape')
  expect(await editedText(page)).toMatchObject({ start: 1, end: 1, focused: true })
  expect(await stored(page, 'a')).toBe(30)
  // A held Enter repeats in the field, never in the text: no line break reaches the words.
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('28')
  await page.keyboard.down('Enter')
  expect(await fieldHasKeyboard(page)).toBe(false) // the keyboard is back in the text on the press itself
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect.poll(() => stored(page, 'a')).toBe(28)
  expect(await editedText(page)).toMatchObject({ value: REVIEW.replace('LOONA', 'X'), start: 1, end: 1, focused: true })
  // A key pressed before Enter is let go already goes to the text, not to the field.
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('26')
  await page.keyboard.down('Enter')
  await page.keyboard.press('2')
  await page.keyboard.up('Enter')
  await page.keyboard.type('019')
  expect(await editedText(page)).toMatchObject({ value: REVIEW.replace('LOONA', 'X2019'), focused: true })
  await expect.poll(() => stored(page, 'a')).toBe(26)
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')
  // Enter held and let go, then Enter again: the second one is an ordinary line break in the text.
  await page.keyboard.press('Enter')
  expect(await editedText(page)).toMatchObject({ value: REVIEW.replace('LOONA', 'X\n') })
  await page.keyboard.press('Backspace')
  expect(await editedText(page)).toMatchObject({ value: REVIEW.replace('LOONA', 'X'), start: 1, end: 1, focused: true })
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('30')
  await page.keyboard.press('Enter')
  await expect.poll(() => stored(page, 'a')).toBe(30)
  // Esc with nothing typed does nothing: the field keeps the keyboard and the edit stays open, as before.
  await field(page).click()
  await page.keyboard.press('Escape')
  expect(await fieldHasKeyboard(page)).toBe(true)
  expect(await editedText(page)).toMatchObject({ value: REVIEW.replace('LOONA', 'X'), focused: false })
  expect(await stored(page, 'a')).toBe(30)
})

test('F11: a size typed during an edit makes the edit so far a board step of its own, the edit staying open', async ({ page }) => {
  const card = await at(page, 160, 112)
  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' more')
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('30')
  await page.keyboard.press('Enter')
  await expect.poll(() => stored(page, 'a')).toBe(30)
  expect(await editedText(page)).toMatchObject({ focused: true })
  await page.keyboard.type(' again')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await storedDoc(page)).objects.find((o) => o.id === 'a')).toMatchObject({ text: `${REVIEW} more again`, fontSize: 30 })
  await undoButton(page).click()
  await expect.poll(async () => (await storedDoc(page)).objects.find((o) => o.id === 'a')).toMatchObject({ text: `${REVIEW} more`, fontSize: 30 })
  await undoButton(page).click()
  await expect.poll(async () => (await storedDoc(page)).objects.find((o) => o.id === 'a')).toMatchObject({ text: REVIEW, fontSize: 18 })
})

test('F2, F9, F10: a draft is applied to its own text by a press on another card, which then shows its own size; reload keeps it', async ({ page }) => {
  await row(page, 'a').click()
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('40')
  const other = await at(page, 150, 412)
  await page.mouse.click(other.x, other.y)
  await expect(page.locator('[data-layer-id="b"]')).toHaveAttribute('aria-selected', 'true')
  await expect(field(page)).toHaveValue('24')
  await expect.poll(() => stored(page, 'a')).toBe(40)
  expect(await stored(page, 'b')).toBe(24)
  // Losing the keyboard any other way commits too.
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('55')
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await expect.poll(() => stored(page, 'b')).toBe(55)
  await waitSaved(page)
  await page.reload()
  await row(page, 'a').click()
  await expect(field(page)).toHaveValue('40')
  await row(page, 'b').click()
  await expect(field(page)).toHaveValue('55')
})

test('F12: a locked text’s field is disabled', async ({ page }) => {
  await row(page, 'l').click()
  await expect(field(page)).toBeDisabled()
})

test('a press on another card while a text is edited takes the keyboard out of the field: Delete then deletes that card; a panel button leaves it in the field', async ({ page }) => {
  const card = await at(page, 160, 112)
  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  // A panel button, pressed with a draft in the field: the size is applied and the field keeps the keyboard, as it always did.
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('22')
  await page.getByRole('button', { name: 'Align centre', exact: true }).click()
  await expect.poll(() => stored(page, 'a')).toBe(22)
  expect(await fieldHasKeyboard(page)).toBe(true)
  expect(await editedText(page)).toMatchObject({ value: REVIEW })
  // The other card, pressed with a draft in the field: the edit ends, that card is selected, and the keys are the board's.
  await field(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('30')
  const other = await at(page, 140, 412)
  await page.mouse.click(other.x, other.y)
  await expect.poll(() => stored(page, 'a')).toBe(30)
  await expect(row(page, 'b')).toHaveAttribute('aria-selected', 'true')
  expect(await fieldHasKeyboard(page)).toBe(false)
  await page.keyboard.press('Backspace')
  await expect.poll(async () => (await storedDoc(page)).objects.map((o) => o.id)).toEqual(['a', 'l', 'c'])
  expect(await stored(page, 'a')).toBe(30)
  // With nothing typed in the field, the same.
  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await field(page).click()
  const scaled = await at(page, 640, 412)
  await page.mouse.click(scaled.x, scaled.y)
  await expect(row(page, 'c')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await storedDoc(page)).objects.map((o) => o.id)).toEqual(['a', 'l'])
})
