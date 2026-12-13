import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { quickBoardSaves, editedText, openApp, openBlank, seedRaw, storedDoc, undoButton, waitSaved } from './helpers.ts'
import type { View } from './helpers.ts'

/**
 * Following a link by Ctrl/Cmd+click (rules K1 to K6) and links through copy and paste of words (P1 to
 * P5), with real keys, the real clipboard and the browser's own hit test. Keep these in one worker. Each has its own board and can run even if another fails.
 */
test.describe.configure({ mode: 'default' })
test.beforeEach(quickBoardSaves)

const REVIEW = 'LOONA [X X] 리뷰\nSee the track-by-track notes.\nButterfly (나비) soars.'
const LINE_TAIL = 'Linked last line'
const TALL = `one\ntwo\nthree\nfour\nfive\nsix\nseven\n${LINE_TAIL}`

function board(viewport: View = { zoom: 1, panX: 0, panY: 0 }) {
  return {
    version: 3,
    title: 'Reviews',
    frames: [
      { id: 'L', name: 'LOONA [X X]', left: 60, top: 60, width: 460, height: 600 },
      { id: 'U', name: 'UNFORGIVEN', left: 3000, top: 2000, width: 400, height: 260 },
    ],
    objects: [
      { id: 'r', type: 'text', text: REVIEW, left: 80, top: 90, angle: 0, width: 400, fontSize: 20, frameId: 'L', spans: [{ start: 23, end: 43, link: 'U' }, { start: 45, end: 54, link: 'L' }] },
      { id: 't', type: 'text', text: 'Butterfly (나비)', left: 120, top: 330, angle: 15, width: 300, fontSize: 22, frameId: 'L', spans: [{ start: 0, end: 14, link: 'U' }] },
      { id: 'p', type: 'text', text: 'Satellite', left: 100, top: 470, angle: 0, width: 300, fontSize: 22, surface: 'card', frameId: 'L', spans: [{ start: 0, end: 9, link: 'U' }] },
      { id: 'f', type: 'text', text: TALL, left: 530, top: 400, angle: 0, width: 260, fontSize: 18, height: 70, spans: [{ start: TALL.length - LINE_TAIL.length, end: TALL.length, link: 'U' }] },
      { id: 'o', type: 'text', text: 'Covered link', left: 600, top: 100, angle: 0, width: 260, fontSize: 22, spans: [{ start: 0, end: 12, link: 'U' }] },
      { id: 'cover', type: 'image', assetId: 'art', left: 590, top: 90, angle: 0, scaleX: 1, scaleY: 1 },
      { id: 'k', type: 'text', text: 'Locked link', left: 600, top: 260, angle: 0, width: 260, fontSize: 22, locked: true, spans: [{ start: 0, end: 11, link: 'U' }] },
      { id: 'n', type: 'text', text: 'Notes: ', left: 100, top: 580, angle: 0, width: 300, fontSize: 20, frameId: 'L' },
      { id: 'u', type: 'text', text: 'Fearless 정리', left: 3020, top: 2020, angle: 0, width: 300, fontSize: 22, frameId: 'U' },
    ],
    viewport,
  }
}

type Rec = { id: string; text?: string; spans?: Array<Record<string, unknown>>; blocks?: unknown }
const rec = async (page: Page, id: string) => (await storedDoc(page)).objects.find((o) => o.id === id) as Rec | undefined
const row = (page: Page, id: string) => page.locator(`[data-layer-id="${id}"]`)
const view = async (page: Page) => (await storedDoc(page)).viewport

/** The middle of a card's `nth` linked span, or of its words `[start, end)`, on the page (to aim at, not to decide anything). */
function linkPoint(page: Page, id: string, nth = 0) {
  return page.evaluate(([id, nth]) => {
    const el = document.querySelectorAll(`.scene-layer [data-id="${id}"] [data-link]`)[nth as number] as HTMLElement
    const rects = Array.from(el.getClientRects())
    const r = rects[0]!
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, right: Math.max(...rects.map((q) => q.right)), left: Math.min(...rects.map((q) => q.left)) }
  }, [id, nth] as const)
}
async function ctrlClick(page: Page, p: { x: number; y: number }, clicks = 1) {
  await page.keyboard.down('Control')
  await page.mouse.click(p.x, p.y, { clickCount: clicks })
  await page.keyboard.up('Control')
}
/** A click that should follow nothing: the view stays as it was saved. */
async function followsNothing(page: Page, start: View) {
  await page.waitForTimeout(250)
  await waitSaved(page)
  expect(await view(page)).toEqual(start)
}
async function returnsToStart(page: Page, start: View) {
  await expect.poll(() => view(page)).not.toEqual(start)
  await page.getByRole('button', { name: 'Return to start', exact: true }).click()
  await expect.poll(() => view(page)).toEqual(start)
}

async function open(page: Page, viewport?: View) {
  await openBlank(page)
  await seedRaw(page, 3, board(viewport), [{ id: 'art', name: 'Cover.png', width: 220, height: 100 }])
  await openApp(page)
}

test('Ctrl+click on linked words jumps; the card is selected, nothing is recorded; Return to start gives back the view', async ({ page }) => {
  await open(page)
  const start = await view(page)
  await ctrlClick(page, await linkPoint(page, 'r'))
  await returnsToStart(page, start)
  await expect(row(page, 'r')).toHaveAttribute('aria-selected', 'true')
  await expect(undoButton(page)).toBeDisabled()
  // A second Ctrl+click on the card, now selected, follows again and starts no edit.
  await ctrlClick(page, await linkPoint(page, 'r'))
  await returnsToStart(page, start)
  expect(await editedText(page)).toBeNull()
})

test('at another zoom with a pan, on a turned card, on a paper card and in a fixed-height card scrolled down', async ({ page }) => {
  await open(page, { zoom: 1.6, panX: -60, panY: -120 })
  const start = await view(page)
  for (const id of ['r', 't', 'p']) {
    await ctrlClick(page, await linkPoint(page, id))
    await returnsToStart(page, start)
  }
  // The fixed-height card: its last line is only in view once it is scrolled down.
  const box = (await page.locator('.scene-layer [data-id="f"]').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, 400)
  await page.waitForTimeout(300)
  const tail = await linkPoint(page, 'f')
  expect(tail.y).toBeGreaterThan(box.y)
  expect(tail.y).toBeLessThan(box.y + box.height)
  await ctrlClick(page, tail)
  await returnsToStart(page, start)
})

test('just off the words follows nothing: past the end of the line, the paper margin, an unlinked word; a Ctrl+drag moves the card', async ({ page }) => {
  await open(page)
  const start = await view(page)
  const notes = await linkPoint(page, 'r')
  await ctrlClick(page, { x: notes.right + 40, y: notes.y }) // the same line, past "notes."
  await followsNothing(page, start)
  const paper = await linkPoint(page, 'p')
  await ctrlClick(page, { x: paper.left - 8, y: paper.y }) // the sheet's margin beside the words
  await followsNothing(page, start)
  const first = await page.evaluate(() => {
    const r = (document.querySelector('.scene-layer [data-id="r"] p, .scene-layer [data-id="r"] h1') as HTMLElement).getClientRects()[0]!
    return { x: r.left + 10, y: r.top + r.height / 2 }
  })
  await ctrlClick(page, first) // "LOONA", not linked
  await followsNothing(page, start)
  // A Ctrl+press on a link that moves is a drag.
  const before = (await rec(page, 't')) as unknown as { left: number }
  const t = await linkPoint(page, 't')
  await page.keyboard.down('Control')
  await page.mouse.move(t.x, t.y)
  await page.mouse.down()
  await page.mouse.move(t.x + 30, t.y + 20, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect.poll(async () => ((await rec(page, 't')) as unknown as { left: number }).left).not.toBe(before.left)
  await followsNothing(page, start)
})

test('a Ctrl+double-click that follows a link starts no edit; in the text being edited, Ctrl+click keeps what was typed and jumps', async ({ page }) => {
  await open(page)
  // The view fitted to LOONA [X X], which the review's "Butterfly" links to: the jump changes nothing, so the
  // double-click's second press lands on the review again, selected by its first.
  await page.keyboard.press('j')
  await page.keyboard.type('LOONA')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  await ctrlClick(page, await linkPoint(page, 'r', 1), 2)
  await page.waitForTimeout(300)
  expect(await editedText(page)).toBeNull()

  await page.getByRole('button', { name: 'Return to start', exact: true }).click()
  await waitSaved(page)
  const start = await view(page)
  const p = await linkPoint(page, 'r')
  await page.mouse.dblclick(p.x - 60, p.y - 30) // edit the review
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' more')
  // A plain click places the caret, as before.
  await page.mouse.click(p.x, p.y)
  expect(await editedText(page)).toMatchObject({ focused: true })
  // A Ctrl+drag that starts on the link is a drag in the text: it follows nothing, even when it comes back to
  // where it began, and it does not leave an earlier selection standing for the next key to replace.
  await page.keyboard.press('Control+Home')
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight')
  expect(await editedText(page)).toMatchObject({ start: 0, end: 5 })
  const words = (await editedText(page))!.value
  const lp = await linkPoint(page, 'r')
  await page.keyboard.down('Control')
  await page.mouse.move(lp.x, lp.y)
  await page.mouse.down()
  await page.mouse.move(lp.x + 40, lp.y, { steps: 4 })
  await page.mouse.move(lp.x, lp.y, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await page.waitForTimeout(200)
  const dragged = (await editedText(page))!
  expect(dragged).toMatchObject({ value: words, focused: true }) // still editing, nothing followed
  expect(dragged.start === 0 && dragged.end === 5).toBe(false) // the press took the selection, as any press does
  // A short Ctrl+drag, which the text engine takes for a click, leaves a caret there: the next key is typed
  // at the pointer and never over the whole paragraph.
  await page.keyboard.down('Control')
  await page.mouse.move(lp.x, lp.y)
  await page.mouse.down()
  await page.mouse.move(lp.x + 5, lp.y, { steps: 2 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await page.waitForTimeout(200)
  await page.keyboard.type('Q')
  expect((await editedText(page))!.value.length).toBe(words.length + 1)
  await page.keyboard.press('Backspace')
  expect(await editedText(page)).toMatchObject({ value: words, focused: true })
  // A Ctrl+click on words that are not linked places the caret too (it used to select the paragraph).
  await page.keyboard.down('Control')
  await page.mouse.click(p.x - 60, p.y - 30)
  await page.keyboard.up('Control')
  await page.waitForTimeout(200)
  const caret = (await editedText(page))!
  expect(caret.start).toBe(caret.end)
  await page.keyboard.type('Q')
  expect((await editedText(page))!.value.length).toBe(words.length + 1)
  await page.keyboard.press('Backspace')
  expect(await editedText(page)).toMatchObject({ value: words, focused: true })
  // A Ctrl+press on the link released with Shift added follows nothing either.
  await page.keyboard.down('Control')
  await page.mouse.move(lp.x, lp.y)
  await page.mouse.down()
  await page.keyboard.down('Shift')
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await page.keyboard.up('Control')
  await page.waitForTimeout(200)
  expect(await editedText(page)).toMatchObject({ value: words, focused: true })
  // ... and leaves a caret, not the paragraph selected: one key is one character.
  await page.keyboard.type('Q')
  expect((await editedText(page))!.value.length).toBe(words.length + 1)
  await page.keyboard.press('Backspace')
  // The same when Ctrl is let go before the button.
  await page.keyboard.down('Control')
  await page.mouse.move(lp.x, lp.y)
  await page.mouse.down()
  await page.keyboard.up('Control')
  await page.mouse.up()
  await page.waitForTimeout(200)
  expect(await editedText(page)).toMatchObject({ value: words, focused: true })
  await page.keyboard.type('Q')
  expect((await editedText(page))!.value.length).toBe(words.length + 1)
  await page.keyboard.press('Backspace')
  expect(await editedText(page)).toMatchObject({ value: words, focused: true })
  await ctrlClick(page, await linkPoint(page, 'r'))
  await expect.poll(async () => (await editedText(page)) === null).toBe(true)
  await expect.poll(async () => (await rec(page, 'r'))?.text).toBe(`${REVIEW} more`)
  await returnsToStart(page, start)
})

test('not followed under an image, through a locked card, with the Hand tool or inside a multi-selection', async ({ page }) => {
  await open(page)
  const start = await view(page)
  await ctrlClick(page, await linkPoint(page, 'o'))
  await followsNothing(page, start)
  await ctrlClick(page, await linkPoint(page, 'k'))
  await followsNothing(page, start)
  await page.keyboard.press('h')
  await ctrlClick(page, await linkPoint(page, 'r'))
  await followsNothing(page, start)
  await page.keyboard.press('v')
  await row(page, 'r').click()
  await row(page, 't').click({ modifiers: ['Shift'] })
  await ctrlClick(page, await linkPoint(page, 'r'))
  await followsNothing(page, start)
  // A locked picture over the words lets a click through to the card beneath, but its link is hidden: not followed,
  // from the idle card or from its text being edited.
  await page.keyboard.press('Escape')
  await row(page, 'cover').click()
  await page.keyboard.press('Control+Shift+L')
  await expect(page.locator('.inspector-title')).toHaveText('Image · Locked')
  await waitSaved(page)
  const covered = await linkPoint(page, 'o')
  await ctrlClick(page, covered)
  await followsNothing(page, start)
  await expect(row(page, 'o')).toHaveAttribute('aria-selected', 'true') // the click went through to the card
  await page.mouse.dblclick(covered.x, covered.y)
  await expect.poll(async () => (await editedText(page)) !== null).toBe(true)
  await ctrlClick(page, await linkPoint(page, 'o'))
  await followsNothing(page, start)
  // The click placed a caret in the text beneath: the next key is typed there, not over the paragraph.
  const beneath = (await editedText(page))!
  expect(beneath.start).toBe(beneath.end)
  await page.keyboard.type('Q')
  expect((await editedText(page))!.value.length).toBe(beneath.value.length + 1)
  await page.keyboard.press('Backspace')
  expect((await editedText(page))!.value).toBe(beneath.value)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  // A locked card's link is still followed from its panel.
  await row(page, 'k').click()
  await page.getByRole('button', { name: '→ UNFORGIVEN', exact: true }).click()
  await returnsToStart(page, start)
})

test.describe('links through copy and paste of words', () => {
  test.beforeEach(async ({ context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  })

  /** Edits the card `id` at the middle of its linked words `nth`, then highlights [start, end) with the keys. */
  async function editRange(page: Page, id: string, start: number, end: number) {
    const p = await page.evaluate((id) => {
      const r = (document.querySelector(`.scene-layer [data-id="${id}"]`) as HTMLElement).getBoundingClientRect()
      return { x: r.left + 12, y: r.top + 12 }
    }, id)
    await page.mouse.dblclick(p.x, p.y)
    await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
    // Let the double-click's word selection settle before moving the caret.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    await page.keyboard.press('Control+Home')
    for (let i = 0; i < start; i++) await page.keyboard.press('ArrowRight')
    for (let i = start; i < end; i++) await page.keyboard.press('Shift+ArrowRight')
    // Check the range the browser actually shows before the clipboard shortcut.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    await expect.poll(() => editedText(page)).toMatchObject({ focused: true, start, end })
  }

  test('linked words copied into another card stay linked; a cut from the middle of a link pasted back makes it whole', async ({ page }) => {
    await open(page)
    await editRange(page, 'r', 23, 43) // "track-by-track notes"
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Escape')
    await editRange(page, 'p', 9, 9)
    await page.keyboard.press('Control+v')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await rec(page, 'p'))?.spans).toEqual([{ start: 0, end: 29, link: 'U' }])
    await row(page, 'p').click()
    await expect(page.getByRole('button', { name: '→ UNFORGIVEN', exact: true })).toBeVisible()

    // The reviewer's case: cut "(나비)" from the middle of a link, paste it straight back.
    const before = await rec(page, 't')
    await editRange(page, 't', 10, 14)
    await page.keyboard.press('Control+x')
    await expect.poll(async () => (await rec(page, 't'))?.text).toBe('Butterfly ')
    await page.keyboard.press('Control+v')
    await page.keyboard.press('Escape')
    await expect.poll(async () => await rec(page, 't')).toEqual(before)
  })

  test('a linked card copied on the board pastes into another card linked; after its frame is deleted, plain; Ctrl+Shift+V plain; Undo takes each paste back', async ({ page }) => {
    await open(page)
    await row(page, 't').click()
    await page.keyboard.press('Control+c')
    await editRange(page, 'n', 7, 7)
    await page.keyboard.press('Control+v')
    await expect.poll(async () => (await rec(page, 'n'))?.spans).toEqual([{ start: 7, end: 21, link: 'U' }])
    await undoButton(page).click() // in-edit undo: the paste goes
    await expect.poll(async () => (await rec(page, 'n'))?.text).toBe('Notes: ')
    await page.keyboard.press('Control+Shift+v')
    await expect.poll(async () => (await rec(page, 'n'))?.text).toBe('Notes: Butterfly (나비)')
    expect((await rec(page, 'n'))?.spans).toBeUndefined()
    await undoButton(page).click()
    await expect.poll(async () => (await rec(page, 'n'))?.text).toBe('Notes: ')
    // Another editor's HTML naming a frame of this board, without Yuriful's own marker: words only.
    await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<p data-pm-slice="1 1 []"><span data-link="U">foreign</span></p>'], { type: 'text/html' }), 'text/plain': new Blob(['foreign'], { type: 'text/plain' }) })]))
    await page.keyboard.press('Control+v')
    await expect.poll(async () => (await rec(page, 'n'))?.text).toBe('Notes: foreign')
    expect((await rec(page, 'n'))?.spans).toBeUndefined()
    await undoButton(page).click()
    await expect.poll(async () => (await rec(page, 'n'))?.text).toBe('Notes: ')
    await page.keyboard.press('Escape')

    // The target frame deleted: the same copy pastes as plain words.
    await row(page, 't').click()
    await page.keyboard.press('Control+c')
    await row(page, 'U').click()
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await storedDoc(page)).frames?.map((f) => f.id)).toEqual(['L'])
    await editRange(page, 'n', 7, 7)
    await page.keyboard.press('Control+v')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await rec(page, 'n'))?.text).toBe('Notes: Butterfly (나비)')
    expect((await rec(page, 'n'))?.spans).toBeUndefined()
  })

  test('pasting external plain text inside an existing link inherits the link target continuously; outside stays unlinked', async ({ page }) => {
    await open(page)
    // Helper: dispatch an in-memory paste into the active ProseMirror editor without touching the OS clipboard.
    const pasteInEditor = (plain: string, html?: string) =>
      page.evaluate(
        ({ plain, html }) => {
          const dt = new DataTransfer()
          dt.setData('text/plain', plain)
          if (html !== undefined) dt.setData('text/html', html)
          document.querySelector('.scene-layer .ProseMirror')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
        },
        { plain, html },
      )

    // 1. Caret strictly inside linked text "Butterfly (나비)" on card t (offset 9, between "Butterfly" and " (나비)").
    await editRange(page, 't', 0, 0)
    await expect.poll(async () => (await editedText(page))?.start).toBe(0)
    for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight')
    await expect.poll(async () => (await editedText(page))?.start).toBe(9)
    await pasteInEditor(' Wings', '<span> Wings</span>')
    await expect.poll(async () => (await rec(page, 't'))?.text).toBe('Butterfly Wings (나비)')
    // Must stay ONE continuous link span (not split) and keep the caret right after " Wings" (offset 15).
    expect((await rec(page, 't'))?.spans).toEqual([{ start: 0, end: 20, link: 'U' }])
    expect(await page.locator('.scene-layer .ProseMirror span[data-link="U"]').count()).toBe(1)
    expect(await editedText(page)).toMatchObject({ focused: true, start: 15, end: 15 })
    // One-step in-edit Undo restores the original link cleanly.
    await undoButton(page).click()
    await expect.poll(async () => (await rec(page, 't'))?.text).toBe('Butterfly (나비)')
    expect((await rec(page, 't'))?.spans).toEqual([{ start: 0, end: 14, link: 'U' }])

    // Negative: genuine formatted external HTML pasted inside the link keeps its formatting and does not inherit the link.
    await pasteInEditor('Bold', '<strong>Bold</strong>')
    await expect.poll(async () => (await rec(page, 't'))?.text).toBe('ButterflyBold (나비)')
    expect((await rec(page, 't'))?.spans).toEqual([
      { start: 0, end: 9, link: 'U' },
      { start: 9, end: 13, bold: true },
      { start: 13, end: 18, link: 'U' },
    ])
    await undoButton(page).click()
    await expect.poll(async () => (await rec(page, 't'))?.text).toBe('Butterfly (나비)')

    // Pure text/plain (no HTML) strictly inside the link also inherits the link.
    await pasteInEditor(' Gold')
    await expect.poll(async () => (await rec(page, 't'))?.text).toBe('Butterfly Gold (나비)')
    expect((await rec(page, 't'))?.spans).toEqual([{ start: 0, end: 19, link: 'U' }])
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await rec(page, 't'))?.spans).toEqual([{ start: 0, end: 19, link: 'U' }])

    // 2. Caret outside the link on card r (offset 0): pasted text stays unlinked, existing links shift intact.
    await editRange(page, 'r', 0, 0)
    await expect.poll(async () => (await editedText(page))?.start).toBe(0)
    await pasteInEditor('Intro ', '<span>Intro </span>')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await rec(page, 'r'))?.text?.startsWith('Intro ')).toBe(true)
    const r = await rec(page, 'r')
    expect(r?.spans).toEqual([{ start: 29, end: 49, link: 'U' }, { start: 51, end: 60, link: 'L' }])
  })
})
