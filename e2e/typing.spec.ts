/**
 * Real-browser tests (real Fabric, real IndexedDB) for the typing shortcuts: `# `, `## `,
 * `### ` at the start of a line, `**bold**` and `*italic*` typed character by character, and
 * Backspace straight afterwards to get the literal characters back. What is stored, that the
 * text shown in the edit and its caret are still right afterwards (typing, Backspace, the arrow
 * keys, selection and paste behave normally), what stays literal, history and saving.
 */
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { quickBoardSaves, SELECT_ALL, AUTOSAVE_QUIET_MS, editedText, expectSameLettering, letteringIn, openApp, openBlank, redoButton, sceneToPage, seedMilestone1, status, storedDoc, storedWhen, undoButton, waitSaved, withoutSizes } from './helpers.ts'
import type { StoredBoard, StoredObject, View } from './helpers.ts'

test.beforeEach(quickBoardSaves)

const UNIT: View = { zoom: 1, panX: 0, panY: 0 }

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
const board = (objects: unknown[], frames?: unknown[]) => ({ version: frames ? 2 : 1, title: 'Typing', objects, viewport: UNIT, ...(frames && { frames }) })

async function open(page: Page, objects: unknown[], opts: { clipboard?: boolean } = {}) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  if (opts.clipboard) await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await openBlank(page)
  await seedMilestone1(page, board(objects))
  await openApp(page)
  return { errors, at: await sceneToPage(page, UNIT) }
}

const byId = (doc: StoredBoard, id: string) => {
  const found = doc.objects.find((o) => o.id === id)
  if (!found) throw new Error(`no object ${id}`)
  return withoutSizes(found)
}

/** Enters editing of the text under `p` and puts the caret at its very end (Fabric's Ctrl+End only goes to the end of the line). */
async function editAtEnd(page: Page, p: { x: number; y: number }) {
  await page.mouse.dblclick(p.x, p.y)
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.press('ArrowRight')
}
/** Types character by character, as a person does (a keydown, the input, a keyup per character). */
const typeKeys = (page: Page, s: string) => page.keyboard.type(s)

/** The text being edited as the page shows it: its text and selection (UTF-16), and whether it has the keyboard. */
const edited = (page: Page) => editedText(page)

const button = (page: Page, name: string): Locator => page.getByRole('button', { name, exact: true })

test.describe('the text shown in the edit and its caret agree with the record after a conversion', () => {
  test('bold: typing, Backspace, arrow keys, selection and paste straight afterwards behave normally', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'go')
    const { errors, at } = await open(page, [rec], { clipboard: true })
    await editAtEnd(page, at(110, 112))
    await typeKeys(page, ' **bold**')
    expect(await edited(page)).toEqual({ value: 'go bold', start: 7, end: 7, focused: true })
    const converted = await storedWhen(page, (d) => byId(d, 't').text === 'go bold') // the typing save has the converted state
    expect(byId(converted, 't')).toEqual({ ...rec, text: 'go bold', spans: [{ start: 3, end: 7, bold: true }] })
    // typing on: plain, right after the bold word
    await typeKeys(page, ' x')
    expect(await edited(page)).toEqual({ value: 'go bold x', start: 9, end: 9, focused: true })
    // Backspace deletes normally now (the next text change ended "straight after")
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    expect(await edited(page)).toEqual({ value: 'go bold', start: 7, end: 7, focused: true })
    // arrow keys and a selection: select "ol" and replace it
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Shift+ArrowLeft')
    await page.keyboard.press('Shift+ArrowLeft')
    expect(await edited(page)).toEqual({ value: 'go bold', start: 4, end: 6, focused: true })
    await typeKeys(page, 'O')
    expect(await edited(page)).toEqual({ value: 'go bOd', start: 5, end: 5, focused: true })
    // copy and paste through Fabric's own clipboard path
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('ArrowRight') // collapses the selection
    await page.keyboard.press('End')
    await page.keyboard.press('Control+v')
    expect(await edited(page)).toEqual({ value: 'go bOdgo', start: 8, end: 8, focused: true })
    await page.keyboard.press('Escape')
    const done = await storedWhen(page, (d) => byId(d, 't').text === 'go bOdgo')
    expect(byId(done, 't')).toEqual({ ...rec, text: 'go bOdgo', spans: [{ start: 3, end: 6, bold: true }] })
    expect(errors).toEqual([])
  })

  test('a revert: each kind comes back literally, then typing, arrows and Backspace behave normally', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'go', { width: 500 })
    const rec2 = textRec('t2', 100, 300, 'x', { width: 500 })
    const { errors, at } = await open(page, [rec, rec2])
    await editAtEnd(page, at(110, 112))
    await typeKeys(page, ' *it*')
    expect(await edited(page)).toEqual({ value: 'go it', start: 5, end: 5, focused: true })
    await page.keyboard.press('Backspace') // puts the markers back, deletes nothing
    expect(await edited(page)).toEqual({ value: 'go *it*', start: 7, end: 7, focused: true })
    await typeKeys(page, '!') // stays literal
    expect(await edited(page)).toEqual({ value: 'go *it*!', start: 8, end: 8, focused: true })
    await page.keyboard.press('Backspace') // deletes normally
    await page.keyboard.press('Backspace')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await typeKeys(page, 'X')
    expect(await edited(page)).toEqual({ value: 'go *Xit', start: 5, end: 5, focused: true })
    await page.keyboard.press('Escape')
    // Every kind reverted in turn stays literal and is stored.
    await editAtEnd(page, at(110, 312))
    await typeKeys(page, ' **b**')
    await page.keyboard.press('Backspace')
    await typeKeys(page, ' *i*')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Enter')
    await typeKeys(page, '## ')
    await page.keyboard.press('Backspace')
    await typeKeys(page, 'H')
    await page.keyboard.press('Escape')
    const done = await storedWhen(page, (d) => byId(d, 't2').text === 'x **b** *i*\n## H')
    expect(byId(done, 't')).toEqual({ ...rec, text: 'go *Xit' })
    expect(byId(done, 't2')).toEqual({ ...rec2, text: 'x **b** *i*\n## H' })
    expect(errors).toEqual([])
  })

  test('headings: on an empty line, at the start of a line with text, changing a level, and Backspace joining onto a plain line', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'one\nTitle')
    const rec2 = textRec('t2', 100, 300, 'Old\nbody', { headings: [3] })
    const { errors, at } = await open(page, [rec, rec2])
    await editAtEnd(page, at(110, 112))
    await page.keyboard.press('Home') // start of "Title"
    await typeKeys(page, '## ')
    expect(await edited(page)).toEqual({ value: 'one\nTitle', start: 4, end: 4, focused: true })
    await expect(button(page, 'H2 (Heading 2)')).toHaveAttribute('aria-pressed', 'true')
    await typeKeys(page, 'A ')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace') // joins the heading onto "one": the line it joins keeps its level
    expect(await edited(page)).toEqual({ value: 'oneTitle', start: 3, end: 3, focused: true })
    await page.keyboard.press('Escape')
    // Second card: empty lines and changing level 3 -> 2.
    await editAtEnd(page, at(105, 312))
    await page.keyboard.press('Enter')
    await typeKeys(page, '# Big')
    await page.keyboard.press('Enter')
    await typeKeys(page, '### small')
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.press('ArrowLeft')
    await typeKeys(page, '## ')
    expect(await edited(page)).toMatchObject({ value: 'Old\nbody\nBig\nsmall', start: 0, end: 0 })
    await typeKeys(page, 'An ')
    await page.keyboard.press('Escape')
    const done = await storedWhen(page, (d) => byId(d, 't2').text === 'An Old\nbody\nBig\nsmall')
    expect(byId(done, 't')).toEqual({ ...rec, text: 'oneTitle' })
    expect(byId(done, 't2')).toEqual({ ...rec2, text: 'An Old\nbody\nBig\nsmall', headings: [2, 0, 1, 3] })
    expect(errors).toEqual([])
  })
})

test.describe('each shortcut, typed for real and stored after leaving the edit', () => {
  test('bold and italic: what is typed straight afterwards is plain (real Fabric copies the neighbouring style)', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'a')
    const { errors, at } = await open(page, [rec])
    await editAtEnd(page, at(105, 112))
    await typeKeys(page, ' **bold**x *it*y')
    const live = await letteringIn(page, 95, 90, 380, 50) // the converted text is painted while it is typed
    await page.keyboard.press('Escape')
    const done = await storedWhen(page, (d) => byId(d, 't').text === 'a boldx ity')
    await page.keyboard.press('Escape') // deselect: no handles over the first letter
    expectSameLettering(live, await letteringIn(page, 95, 90, 380, 50))
    expect(byId(done, 't')).toEqual({ ...rec, text: 'a boldx ity', spans: [{ start: 2, end: 6, bold: true }, { start: 8, end: 10, italic: true }] })
    expect(errors).toEqual([])
  })

  test('literal cases, pasted markers, and IME compositions that produce `*` or space stay literal', async ({ page }) => {
    const lit = textRec('lit', 80, 60, 'x', { width: 420 })
    const src = textRec('src', 560, 60, '**x** *', { width: 220 })
    const pasted = textRec('pasted', 560, 200, 'go', { width: 220 })
    const ime = textRec('ime', 560, 340, '*i', { width: 220 })
    const { errors, at } = await open(page, [lit, src, pasted, ime], { clipboard: true })
    // 1. Typed literal edge cases.
    const lines = ['2 * 3 * 4', 'a ** b', '* item', '**', 'snake*case*', '***x***', '#tag', '####  four', 'a # b', '** x**', '*x *', '#x']
    await editAtEnd(page, at(85, 72))
    for (const line of lines) {
      await page.keyboard.press('Enter')
      await typeKeys(page, line)
    }
    await page.keyboard.press('Escape')
    // 2. Pasted `**x**` and closing `*` stay literal.
    await editAtEnd(page, at(565, 72))
    await page.keyboard.press('Home')
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await editAtEnd(page, at(565, 212))
    await typeKeys(page, ' ')
    await page.keyboard.press('Control+v')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await editAtEnd(page, at(565, 72))
    await page.keyboard.press('Shift+ArrowLeft')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await editAtEnd(page, at(565, 212))
    await typeKeys(page, ' *i')
    await page.keyboard.press('Control+v')
    await page.keyboard.press('Escape')
    // 3. IME composition producing `*` or space fires nothing.
    const cdp = await page.context().newCDPSession(page)
    await editAtEnd(page, at(565, 352))
    await cdp.send('Input.imeSetComposition', { text: '*', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.insertText', { text: '*' })
    await page.keyboard.press('Enter')
    await typeKeys(page, '#')
    await cdp.send('Input.imeSetComposition', { text: ' ', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.insertText', { text: ' ' })
    await typeKeys(page, 'T')
    await page.keyboard.press('Escape')
    const wantLit = ['x', ...lines].join('\n')
    const done = await storedWhen(page, (d) => byId(d, 'ime').text === '*i*\n# T')
    expect(byId(done, 'lit')).toEqual({ ...lit, text: wantLit })
    expect(byId(done, 'pasted')).toEqual({ ...pasted, text: 'go **x** *i*' })
    expect(byId(done, 'ime')).toEqual({ ...ime, text: '*i*\n# T' })
    expect(errors).toEqual([])
  })
})

test.describe('Backspace, in-edit undo, and history', () => {
  test('after moving the caret Backspace deletes normally; in-edit Ctrl+Z steps through conversions and reverts', async ({ page }) => {
    const rec1 = textRec('t1', 100, 100, 'go')
    const rec2 = textRec('t2', 100, 300, 'go')
    const { errors, at } = await open(page, [rec1, rec2])
    // 1. Caret move ends "straight after" so Backspace deletes normally.
    await editAtEnd(page, at(105, 112))
    await typeKeys(page, ' *ab*')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Backspace') // deletes "a"
    expect(await edited(page)).toMatchObject({ value: 'go b' })
    await page.keyboard.press('End')
    await typeKeys(page, ' **c**')
    await page.mouse.click(at(105, 112).x, at(105, 112).y) // click moves caret
    await page.keyboard.press('End')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Escape')
    // 2. Ctrl+Z in-edit after conversion or revert.
    await editAtEnd(page, at(105, 312))
    await typeKeys(page, ' **b**')
    expect(await edited(page)).toMatchObject({ value: 'go b', start: 4, end: 4 })
    await page.keyboard.press('Control+z')
    expect(await edited(page)).toMatchObject({ value: 'go **b**', start: 8, end: 8 })
    await typeKeys(page, 'q')
    await page.keyboard.press('Control+z')
    expect(await edited(page)).toMatchObject({ value: 'go **b**', start: 8, end: 8 })
    await typeKeys(page, ' *i*')
    expect(await edited(page)).toMatchObject({ value: 'go **b** i', start: 10, end: 10 })
    await page.keyboard.press('Backspace')
    expect(await edited(page)).toMatchObject({ value: 'go **b** *i*', start: 12, end: 12 })
    await page.keyboard.press('Control+z')
    expect(await edited(page)).toMatchObject({ value: 'go **b**', start: 8, end: 8, focused: true })
    await page.keyboard.press('Escape')
    const done = await storedWhen(page, (d) => byId(d, 't2').text === 'go **b**')
    expect(byId(done, 't1')).toEqual({ ...rec1, text: 'go b ', spans: [{ start: 3, end: 5, italic: true }] })
    expect(byId(done, 't2')).toEqual({ ...rec2, text: 'go **b**' })
    expect(errors).toEqual([])
  })

  test('a conversion left by Esc, empty canvas, another object or a tool button is one undo step; undo, redo and reload restore it exactly', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'go')
    const other = textRec('o', 100, 300, 'other')
    const { errors, at } = await open(page, [rec, other])
    const want = { ...rec, text: 'go b and\nH', spans: [{ start: 3, end: 4, bold: true }], headings: [0, 1] }
    const ways: Array<[string, () => Promise<void>]> = [
      ['a click on empty canvas', () => page.mouse.click(at(700, 600).x, at(700, 600).y)],
      ['a click on another object', () => page.mouse.click(at(105, 312).x, at(105, 312).y)],
      ['a toolbar tool button', () => page.getByRole('button', { name: 'Hand (pan)', exact: true }).click()],
      ['Esc', () => page.keyboard.press('Escape')],
    ]
    for (const [how, leave] of ways) {
      await page.keyboard.press('v')
      await editAtEnd(page, at(105, 112))
      await typeKeys(page, ' **b** and')
      await page.keyboard.press('Enter')
      await typeKeys(page, '# H')
      await leave()
      await expect.poll(() => edited(page)).toBeNull()
      if (how === 'Esc') {
        await storedWhen(page, (d) => byId(d, 't').text === want.text)
        expect(byId(await storedDoc(page), 't')).toEqual(want)
      } else {
        await expect(page.locator('.scene-text[data-id="t"]')).toContainText('go b and')
        await expect(page.locator('.scene-text[data-id="t"] h1')).toHaveText('H')
      }
      await undoButton(page).click()
      await expect(page.locator('.scene-text[data-id="t"]')).toHaveText('go')
      await expect(undoButton(page), how).toBeDisabled()
      if (how === 'Esc') {
        await storedWhen(page, (d) => byId(d, 't').text === 'go')
        expect(byId(await storedDoc(page), 't')).toEqual(rec)
        await redoButton(page).click()
        await storedWhen(page, (d) => byId(d, 't').text === want.text)
        expect(byId(await storedDoc(page), 't')).toEqual(want)
        await waitSaved(page)
        await page.reload()
        await expect(status(page)).toContainText('Saved on this device')
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(byId(await storedDoc(page), 't')).toEqual(want)
      }
    }
    expect(errors).toEqual([])
  })

  test('a new text started with `# Title` from the Text tool; one started with `# ` and left blank is discarded', async ({ page }) => {
    const { errors, at } = await open(page, [])
    await page.keyboard.press('t')
    await page.mouse.click(at(300, 300).x, at(300, 300).y)
    await typeKeys(page, '# ')
    await page.keyboard.press('Escape') // blank: discarded, no step
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect((await storedDoc(page)).objects).toEqual([])
    await expect(undoButton(page)).toBeDisabled()
    await page.keyboard.press('t')
    await page.mouse.click(at(300, 300).x, at(300, 300).y)
    await typeKeys(page, '# Title')
    await page.keyboard.press('Escape')
    const done = await storedWhen(page, (d) => d.objects.length === 1)
    expect(done.objects[0]).toMatchObject({ text: 'Title', headings: [1] })
    await undoButton(page).click()
    await storedWhen(page, (d) => d.objects.length === 0)
    expect(errors).toEqual([])
  })
})

test.describe('slice 2 follow-ups', () => {
  test('a held Ctrl+B or Ctrl+U toggles once; its repeats are claimed (the browser does nothing with them) and toggle nothing', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'abc')
    const { errors, at } = await open(page, [rec])
    await page.evaluate(() => {
      const seen: Array<[string, boolean, boolean]> = []
      ;(window as unknown as { __seen: typeof seen }).__seen = seen
      window.addEventListener('keydown', (e) => {
        if (e.key === 'b' || e.key === 'u') seen.push([e.key, e.repeat, e.defaultPrevented])
      })
    })
    const seen = () => page.evaluate(() => (window as unknown as { __seen: Array<[string, boolean, boolean]> }).__seen)
    await page.mouse.dblclick(at(105, 112).x, at(105, 112).y)
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.down('Control')
    for (let i = 0; i < 4; i++) await page.keyboard.down('b') // the first press, then three repeats
    await page.keyboard.up('b')
    await page.keyboard.up('Control')
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape') // leave the edit; the box stays selected
    await page.keyboard.down('Control')
    for (let i = 0; i < 3; i++) await page.keyboard.down('u')
    await page.keyboard.up('u')
    await page.keyboard.up('Control')
    const done = await storedWhen(page, (d) => byId(d, 't').spans?.[0]?.underline === true)
    expect(byId(done, 't')).toEqual({ ...rec, spans: [{ start: 0, end: 3, bold: true, underline: true }] })
    expect(await seen()).toEqual([
      ['b', false, true],
      ['b', true, true],
      ['b', true, true],
      ['b', true, true],
      ['u', false, true],
      ['u', true, true],
      ['u', true, true],
    ])
    expect(errors).toEqual([])
  })

  test('heading buttons, disabled Bold tip, and empty last lines on whole-box heading/Body changes', async ({ page }) => {
    const rec1 = textRec('t1', 100, 100, 'Title\n', { headings: [1] })
    const rec2 = textRec('t2', 100, 320, 'Title\n', { headings: [1, 1] }) // "Title\nSub", both headings, with "Sub" deleted
    const { errors, at } = await open(page, [rec1, rec2])
    await page.mouse.click(at(120, 120).x, at(120, 120).y)
    await expect(page.locator('.inspector-title')).toHaveText('Text')
    for (const n of [1, 2, 3]) await expect(button(page, `H${n} (Heading ${n})`)).toHaveText(`H${n}`)
    await expect(button(page, 'Body')).toHaveText('Body')
    const bold = button(page, 'Bold')
    await expect(bold).toBeDisabled()
    await expect(bold).not.toHaveAttribute('title')
    await expect(bold).toHaveAttribute('data-tip', 'Bold: headings are always bold')
    await bold.hover({ force: true })
    await expect.poll(() => bold.evaluate((el) => getComputedStyle(el, '::after').display)).not.toBe('none')
    await expect(button(page, 'H1 (Heading 1)')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'H2 (Heading 2)').click()
    const done1 = await storedWhen(page, (d) => byId(d, 't1').headings?.[0] === 2)
    expect(byId(done1, 't1')).toEqual({ ...rec1, headings: [2] })
    await expect(button(page, 'H2 (Heading 2)')).toHaveAttribute('aria-pressed', 'true')
    // Second card: heading level leaves empty last heading line alone; Body clears both.
    await page.mouse.click(at(120, 340).x, at(120, 340).y)
    await expect(button(page, 'H1 (Heading 1)')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'H2 (Heading 2)').click()
    await storedWhen(page, (d) => byId(d, 't2').headings?.[0] === 2)
    expect(byId(await storedDoc(page), 't2')).toEqual({ ...rec2, headings: [2, 1] })
    await button(page, 'Body').click()
    const done2 = await storedWhen(page, (d) => byId(d, 't2').headings === undefined)
    const { headings: _gone, ...plain2 } = rec2
    void _gone
    expect(byId(done2, 't2')).toEqual(plain2)
    await expect(button(page, 'Body')).toHaveAttribute('aria-pressed', 'true')
    expect(errors).toEqual([])
  })
})

test.describe('slice 3 review follow-ups', () => {
  test('holding Backspace straight after `# ` reverts once then deletes normally; italic pending combines with `**b**x`', async ({ page }) => {
    const rec = textRec('t', 100, 100, 'abc')
    const rec2 = textRec('t2', 100, 300, 'go ')
    const { errors, at } = await open(page, [rec, rec2])
    await editAtEnd(page, at(105, 112))
    await page.keyboard.press('Home')
    await typeKeys(page, '# ')
    await storedWhen(page, (d) => byId(d, 't').headings !== undefined)
    await page.keyboard.down('Backspace') // reverts: "# abc"
    expect(await edited(page)).toMatchObject({ value: '# abc', start: 2, end: 2 })
    await page.keyboard.down('Backspace') // a repeat: deletes the space
    expect(await edited(page)).toMatchObject({ value: '#abc', start: 1, end: 1 })
    await page.keyboard.down('Backspace') // and the "#"
    await page.keyboard.up('Backspace')
    expect(await edited(page)).toMatchObject({ value: 'abc', start: 0, end: 0 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(byId(await storedDoc(page), 't')).toEqual(rec) // no heading stored
    await expect(undoButton(page)).toBeDisabled() // the edit changed nothing in the end
    // With italic pending from the panel, typing `**b**x` gives "b" bold+italic and "x" italic only.
    await editAtEnd(page, at(105, 312))
    await button(page, 'Italic').click()
    await typeKeys(page, '**b**x')
    await page.keyboard.press('Escape')
    const done = await storedWhen(page, (d) => byId(d, 't2').text === 'go bx')
    expect(byId(done, 't2')).toEqual({ ...rec2, text: 'go bx', spans: [{ start: 3, end: 4, bold: true, italic: true }, { start: 4, end: 5, italic: true }] })
    expect(errors).toEqual([])
  })
})

test.describe('a pending bold never survives onto a heading line (QA final pass)', () => {
  test('panel H1, `# `, and H1 with immediate Enter never leak bold onto the following body line', async ({ page }) => {
    const { errors, at } = await open(page, [])
    const makeBox = async (x: number, y: number) => {
      await page.keyboard.press('t')
      await page.mouse.click(at(x, y).x, at(x, y).y)
    }
    // 1. Bold pending -> panel H1 -> "Title", Enter, "Body".
    await makeBox(120, 80)
    await page.keyboard.press('Control+b')
    await button(page, 'H1 (Heading 1)').click()
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Bold')).toBeDisabled()
    await typeKeys(page, 'Title')
    await page.keyboard.press('Enter')
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'false')
    await typeKeys(page, 'Body1')
    await page.keyboard.press('Escape')
    // 2. Bold pending -> `# ` shortcut -> "Title", Enter, "Body2".
    await makeBox(120, 260)
    await page.keyboard.press('Control+b')
    await typeKeys(page, '# ')
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Bold')).toBeDisabled()
    await typeKeys(page, 'Title')
    await page.keyboard.press('Enter')
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'false')
    await typeKeys(page, 'Body2')
    await page.keyboard.press('Escape')
    // 3. Bold pending -> panel H1 -> immediate Enter (empty heading line) -> "Body3".
    await makeBox(120, 440)
    await page.keyboard.press('Control+b')
    await button(page, 'H1 (Heading 1)').click()
    await page.keyboard.press('Enter')
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'false')
    await typeKeys(page, 'Body3')
    await page.keyboard.press('Escape')
    const doc = await storedWhen(page, (d) => d.objects.length === 3)
    const byText = (t: string) => doc.objects.find((o) => o.text === t)!
    expect(byText('Title\nBody1')).toMatchObject({ headings: [1] })
    expect(byText('Title\nBody1').spans).toBeUndefined()
    expect(byText('Title\nBody2')).toMatchObject({ headings: [1] })
    expect(byText('Title\nBody2').spans).toBeUndefined()
    expect(byText('\nBody3')).toMatchObject({ headings: [1] })
    expect(byText('\nBody3').spans).toBeUndefined()
    expect(errors).toEqual([])
  })

  test('italic+bold pending into H1, Backspace revert after `# ` restoring pending bold, and joining a bold-pending line into a heading', async ({ page }) => {
    const { errors, at } = await open(page, [])
    const makeBox = async (x: number, y: number) => {
      await page.keyboard.press('t')
      await page.mouse.click(at(x, y).x, at(x, y).y)
    }
    // 1. Italic + bold pending -> H1: italic survives, bold does not.
    await makeBox(120, 80)
    await page.keyboard.press('Control+i')
    await page.keyboard.press('Control+b')
    await button(page, 'H1 (Heading 1)').click()
    await typeKeys(page, 'Title')
    await page.keyboard.press('Enter')
    await expect(button(page, 'Italic')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'false')
    await typeKeys(page, 'Body')
    await page.keyboard.press('Escape')
    // 2. Backspace straight after `# ` brings back literal characters and pending bold.
    await makeBox(120, 260)
    await page.keyboard.press('Control+b')
    await typeKeys(page, '# ')
    await page.keyboard.press('Backspace')
    expect(await edited(page)).toMatchObject({ value: '# ', start: 2, end: 2 })
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Bold')).toBeEnabled()
    await typeKeys(page, 'x')
    await page.keyboard.press('Escape')
    // 3. Normal line with bold pending joined into heading above it: following line is plain.
    await makeBox(120, 440)
    await button(page, 'H1 (Heading 1)').click()
    await typeKeys(page, 'Title')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+b')
    await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Backspace')
    await typeKeys(page, 'A')
    await page.keyboard.press('Enter')
    await typeKeys(page, 'Body')
    await page.keyboard.press('Escape')
    const doc = await storedWhen(page, (d) => d.objects.length === 3)
    const byText = (t: string) => doc.objects.find((o) => o.text === t)!
    expect(byText('Title\nBody')).toMatchObject({ headings: [1], spans: [{ start: 0, end: 10, italic: true }] })
    expect(byText('# x')).toMatchObject({ spans: [{ start: 0, end: 3, bold: true }] })
    expect(byText('# x').headings).toBeUndefined()
    expect(byText('TitleA\nBody')).toMatchObject({ headings: [1] })
    expect(byText('TitleA\nBody').spans).toBeUndefined()
    expect(errors).toEqual([])
  })
})
