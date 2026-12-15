import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { SELECT_ALL, editedText, openApp, openBlank, redoButton, seedRaw, storedDoc, undoButton, waitSaved, withoutSizes } from './helpers.ts'
import type { StoredBoard } from './helpers.ts'

/**
 * Copy, cut and paste of board objects with the real keys and the real clipboard (rules C1 to C12).
 * Serial: the clipboard is shared within the browser. Synthetic album-review content only.
 */
test.describe.configure({ mode: 'serial' })

const REVIEW = [
  { type: 'heading', level: 1, content: [{ text: 'LOONA [X X] 리뷰' }] },
  { type: 'paragraph', content: [{ text: 'Best track: ' }, { text: 'Butterfly (나비)', bold: true }, { text: ', ' }, { text: 'soaring', italic: true }] },
  { type: 'orderedList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Butterfly' }] }] }, { blocks: [{ type: 'paragraph', content: [{ text: 'Satellite' }] }] }] },
  { type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: '날개를 펴' }] }] },
]
const REVIEW_TEXT = 'LOONA [X X] 리뷰\nBest track: Butterfly (나비), soaring\nButterfly\nSatellite\n날개를 펴'

const board = {
  version: 3,
  title: 'Reviews',
  frames: [
    { id: 'L', name: 'LOONA [X X]', left: 60, top: 60, width: 460, height: 520 },
    { id: 'U', name: 'UNFORGIVEN', left: 600, top: 60, width: 400, height: 320 },
  ],
  objects: [
    { id: 'r', type: 'text', text: REVIEW_TEXT, blocks: REVIEW, left: 90, top: 100, angle: 0, width: 380, fontSize: 18, frameId: 'L' },
    { id: 'cover', type: 'image', assetId: 'art', left: 90, top: 440, angle: 0, scaleX: 1, scaleY: 1, frameId: 'L' },
    { id: 'u', type: 'text', text: 'Fearless 정리', left: 620, top: 100, angle: 0, width: 280, fontSize: 20, frameId: 'U' },
  ],
  viewport: { zoom: 1, panX: 0, panY: 0 },
}

type Rec = StoredBoard['objects'][number] & { text?: string; blocks?: unknown; fontSize?: number; width?: number }
const row = (page: Page, id: string) => page.locator(`[data-layer-id="${id}"]`)
const objects = async (page: Page) => (await storedDoc(page)).objects as Rec[]
const count = (page: Page) => page.evaluate(() => document.querySelectorAll('.scene-layer [data-id]').length)
/** The page point of a scene point (zoom 1, no pan), checked to be over the board itself. */
async function at(page: Page, x: number, y: number) {
  const box = (await page.locator('.canvas-host').boundingBox())!
  const p = { x: box.x + x, y: box.y + y }
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.canvas-host') !== null, p)).toBe(true)
  return p
}
async function pointAt(page: Page, x: number, y: number) {
  const p = await at(page, x, y)
  await page.mouse.move(p.x, p.y)
}
const readClipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText())
const writeClipboard = (page: Page, text: string) => page.evaluate((t) => navigator.clipboard.writeText(t), text)

test.beforeEach(async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await openBlank(page)
  await seedRaw(page, 3, board, [{ id: 'art', name: 'Cover.png', width: 120, height: 80 }])
  await openApp(page)
})

test('copy a card and paste it over another frame: it belongs there, identical, the original untouched; again staggers; undo, redo, reload', async ({ page }) => {
  await row(page, 'r').click()
  await page.keyboard.press('Control+c')
  expect(await readClipboard(page)).toBe(REVIEW_TEXT)
  await pointAt(page, 800, 280) // inside UNFORGIVEN
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const [r, , , copy] = await objects(page)
  expect(withoutSizes(r)).toEqual(board.objects[0])
  expect(copy).toMatchObject({ type: 'text', text: REVIEW_TEXT, blocks: REVIEW, fontSize: 18, width: 380, frameId: 'U' })
  expect(copy!.id).not.toBe('r')
  expect(copy!.left + 380 / 2).toBeCloseTo(800, 0) // centred on the pointer
  await expect(row(page, copy!.id)).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await objects(page)).length).toBe(5)
  const second = (await objects(page))[4]!
  expect(second.left - copy!.left).toBeCloseTo(24, 2)
  expect(second.top - copy!.top).toBeCloseTo(24, 2)

  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  await redoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(5)
  await waitSaved(page)
  await page.reload()
  await expect(row(page, second.id)).toBeVisible()
  expect((await objects(page))[4]).toEqual(second)
})

test('cut then paste moves a card: nothing doubled', async ({ page }) => {
  await row(page, 'u').click()
  await page.keyboard.press('Control+x')
  await expect.poll(async () => (await objects(page)).map((o) => o.id)).toEqual(['r', 'cover'])
  await pointAt(page, 800, 560) // empty board
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await objects(page)).length).toBe(3)
  const moved = (await objects(page))[2]!
  expect(moved).toMatchObject({ text: 'Fearless 정리', fontSize: 20, width: 280 })
  expect(moved.frameId).toBeUndefined()
  expect((await objects(page)).filter((o) => o.text === 'Fearless 정리')).toHaveLength(1)
})

test('copy a frame with its contents: the copy is named, owns copies of its card and picture', async ({ page }) => {
  await row(page, 'L').click()
  await page.keyboard.press('Control+c')
  await pointAt(page, 760, 450)
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await storedDoc(page)).frames?.length).toBe(3)
  const doc = await storedDoc(page)
  const frame = doc.frames![2]!
  expect(frame).toMatchObject({ name: 'LOONA [X X] copy', width: 460, height: 520 })
  const owned = (doc.objects as Rec[]).filter((o) => o.frameId === frame.id)
  expect(owned.map((o) => o.type)).toEqual(['text', 'image'])
  expect(owned[0]).toMatchObject({ blocks: REVIEW })
  expect(owned[1]).toMatchObject({ assetId: 'art' })
  // the arrangement is kept
  expect(owned[0]!.left - frame.left).toBeCloseTo(30, 2)
  expect(owned[1]!.top - frame.top).toBeCloseTo(380, 2)
})

test('a copied card pasted into another card’s text brings its blocks; Ctrl+Shift+V brings the plain words', async ({ page }) => {
  await row(page, 'r').click()
  await page.keyboard.press('Control+c')
  const card = await at(page, 640, 112)
  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+v')
  const edited = page.locator('.scene-layer .ProseMirror')
  await expect(edited.locator('h1')).toHaveText('LOONA [X X] 리뷰')
  await expect(edited.locator('strong')).toHaveText('Butterfly (나비)')
  await expect(edited.locator('em')).toHaveText('soaring')
  await expect(edited.locator('ol > li')).toHaveText(['Butterfly', 'Satellite'])
  await expect(edited.locator('blockquote')).toHaveText('날개를 펴')
  expect(await count(page)).toBe(5) // nothing added to the board
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await objects(page)).find((o) => o.id === 'u')?.text).toBe(`Fearless 정리\n${REVIEW_TEXT}`)
  const u = (await objects(page)).find((o) => o.id === 'u')!
  expect(u.blocks).toEqual([{ type: 'paragraph', content: [{ text: 'Fearless 정리' }] }, ...REVIEW])

  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+Shift+v')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await objects(page)).find((o) => o.id === 'u')?.text).toBe(`Fearless 정리\n${REVIEW_TEXT}\n${REVIEW_TEXT}`)
  // The caret was in the quote, so the plain words arrive there as five plain lines: no heading, list or marks.
  const after = (await objects(page)).find((o) => o.id === 'u')!.blocks as Array<{ type: string; blocks?: Array<{ type: string; content?: unknown[] }> }>
  expect(after.map((b) => b.type)).toEqual(['paragraph', 'heading', 'paragraph', 'orderedList', 'blockquote'])
  expect(after[4]!.blocks!.map((b) => b.type)).toEqual(Array(6).fill('paragraph'))
  expect(JSON.stringify(after[4]!.blocks!.slice(1))).not.toMatch(/bold|italic/)
})

test('while a text is edited, Ctrl+C, X and V with a range are the text’s alone, though a card is the canvas selection', async ({ page }) => {
  const card = await at(page, 640, 112)
  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press('Control+c')
  expect(await readClipboard(page)).toBe('정리')
  await page.keyboard.press('Control+x')
  expect(await editedText(page)).toMatchObject({ value: 'Fearless ' })
  expect(await count(page)).toBe(5)
  await page.keyboard.press('Control+v')
  await page.keyboard.press('Control+v')
  expect(await editedText(page)).toMatchObject({ value: 'Fearless 정리정리', focused: true })
  expect(await count(page)).toBe(5)
})

test('Ctrl+C and Ctrl+V in the frame name and Font size fields act on the field', async ({ page }) => {
  await row(page, 'L').click()
  const name = page.getByLabel('Name', { exact: true })
  await name.click()
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.press('Control+c')
  expect(await readClipboard(page)).toBe('LOONA [X X]')
  await writeClipboard(page, 'LOONA 1/3')
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.press('Control+v')
  await expect(name).toHaveValue('LOONA 1/3')
  expect(await count(page)).toBe(5)
  await page.keyboard.press('Escape')

  await row(page, 'r').click()
  const size = page.getByLabel('Font size')
  await size.click()
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.press('Control+c')
  expect(await readClipboard(page)).toBe('18')
  await writeClipboard(page, '30')
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.press('Control+v')
  await expect(size).toHaveValue('30')
  expect(await count(page)).toBe(5)
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await objects(page)).find((o) => o.id === 'r')?.fontSize).toBe(30)
})

test('a locked selection copies and cuts nothing; a blank or non-image external clipboard adds nothing', async ({ page }) => {
  await row(page, 'u').click()
  await page.keyboard.press('Control+Shift+L')
  await expect(page.locator('.inspector-title')).toHaveText('Text · Locked')
  await writeClipboard(page, 'sentinel')
  await page.keyboard.press('Control+c')
  expect(await readClipboard(page)).toBe('sentinel')
  await page.keyboard.press('Control+x')
  expect(await readClipboard(page)).toBe('sentinel')
  expect(await count(page)).toBe(5)

  await writeClipboard(page, '   \n\t  ')
  await pointAt(page, 800, 560)
  await page.mouse.click((await at(page, 800, 560)).x, (await at(page, 800, 560)).y)
  await page.keyboard.press('Control+v')
  await page.waitForTimeout(200)
  expect(await count(page)).toBe(5)

  // Non-image file alone adds nothing (in-memory DataTransfer; never touches OS clipboard).
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array([37, 80, 68, 70])], 'notes.pdf', { type: 'application/pdf' }))
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await page.waitForTimeout(200)
  expect(await count(page)).toBe(5)
  await expect(undoButton(page)).toBeEnabled() // (the lock)
  await undoButton(page).click()
  await expect(undoButton(page)).toBeDisabled() // only the lock was recorded
})

test('external plain text pasted outside an edit creates a selected text box at pointer or view centre, joins a frame, preserves newlines/Unicode/URLs literally, undoes/redoes and survives reload', async ({ page }) => {
  const host = (await page.locator('.canvas-host').boundingBox())!
  const centreOf = (id: string) => page.evaluate((id) => {
    const r = document.querySelector('.scene-layer [data-id="' + id + '"]')!.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, id)
  const sample = '# Heading\n- **Butterfly** (나비) 🎶\nhttps://example.com/cover.png'

  // Write both text/plain and text/html: canvas paste must ignore HTML and Markdown and paste plain text literally.
  await page.evaluate(async (text) => {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob(['<h1>Ignored HTML</h1><p><strong>Bold</strong></p>'], { type: 'text/html' }),
      }),
    ])
  }, sample)

  // Pointer inside UNFORGIVEN: joins frame U, centred on pointer, selected, not autoediting.
  const inFrame = await at(page, 800, 220)
  await page.mouse.move(inFrame.x, inFrame.y)
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const pasted = (await objects(page))[3]!
  expect(pasted).toMatchObject({ type: 'text', text: sample, frameId: 'U', fontSize: 24, angle: 0 })
  expect(pasted.blocks).toBeUndefined()
  expect((pasted as { spans?: unknown }).spans).toBeUndefined()
  expect((pasted as { headings?: unknown }).headings).toBeUndefined()
  await expect(row(page, pasted.id)).toHaveAttribute('aria-selected', 'true')
  expect(await editedText(page)).toBeNull()
  const c1 = await centreOf(pasted.id)
  expect(Math.abs(c1.x - inFrame.x)).toBeLessThan(2)
  expect(Math.abs(c1.y - inFrame.y)).toBeLessThan(2)

  // Pointer over inspector panel: lands at the centre of the view.
  const panel = (await page.locator('.inspector').boundingBox())!
  await page.mouse.move(panel.x + 20, panel.y + 10)
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await objects(page)).length).toBe(5)
  const atView = (await objects(page))[4]!
  expect(atView).toMatchObject({ type: 'text', text: sample })
  const c2 = await centreOf(atView.id)
  expect(Math.abs(c2.x - (host.x + host.width / 2))).toBeLessThan(2)
  expect(Math.abs(c2.y - (host.y + host.height / 2))).toBeLessThan(2)

  // Undo, redo, save and reload.
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  await redoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(5)
  await waitSaved(page)
  await page.reload()
  await expect(row(page, atView.id)).toBeVisible()
  expect((await objects(page))[3]).toEqual(pasted)
  expect((await objects(page))[4]).toEqual(atView)
})

test('external text pasted while inline frame link picker is focused stays in the picker, and malformed internal payload never falls back to external text', async ({ page }) => {
  await row(page, 'u').click()
  await page.keyboard.press('Control+k')
  const search = page.locator('.link-picker input')
  await expect(search).toBeFocused()
  await writeClipboard(page, 'LOONA')
  await page.keyboard.press('Control+v')
  await expect(search).toHaveValue('LOONA')
  expect(await count(page)).toBe(5)
  await page.keyboard.press('Escape')

  // Malformed internal payload alongside valid text/plain must remain a no-op.
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.setData('application/x-yuriful-objects', '{malformed')
    dt.setData('text/plain', 'Must not fall back')
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await page.waitForTimeout(200)
  expect(await count(page)).toBe(5)
  await expect(undoButton(page)).toBeDisabled()
})

test('oversized external stress text is rejected with a notice before mutating the board, and a subsequent short paste saves and reloads cleanly', async ({ page }) => {
  await pointAt(page, 800, 560)
  await writeClipboard(page, 'x '.repeat(150_000))
  await page.keyboard.press('Control+v')
  await expect(page.getByText('Text was not pasted: it is too long for a single card.')).toBeVisible()
  expect(await count(page)).toBe(5)
  expect(await objects(page)).toHaveLength(3)
  await expect(undoButton(page)).toBeDisabled()

  // Pasting a short note afterwards must save only the existing board + short note and reload cleanly.
  await writeClipboard(page, 'Short follow-up note')
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const note = (await objects(page))[3]!
  expect(note).toMatchObject({ type: 'text', text: 'Short follow-up note' })
  await waitSaved(page)

  await page.reload()
  await expect(page.locator('.toolbar')).toBeVisible()
  await expect(row(page, note.id)).toBeVisible()
  expect(await count(page)).toBe(6)
  expect((await objects(page)).map((o) => o.id)).toEqual(['r', 'cover', 'u', note.id])
})

type InMemoryPasteOpts = {
  images?: Array<{ name: string; width: number; height: number; color: string }>
  corruptImages?: string[]
  plain?: string
  html?: string
  internal?: string
  targetSelector?: string
}

/** Dispatches a native in-memory ClipboardEvent with real PNG blobs without touching the OS clipboard. */
async function pasteInMemory(page: Page, opts: InMemoryPasteOpts) {
  await page.evaluate(async (o) => {
    const dt = new DataTransfer()
    if (o.internal !== undefined) dt.setData('application/x-yuriful-objects', o.internal)
    if (o.plain !== undefined) dt.setData('text/plain', o.plain)
    if (o.html !== undefined) dt.setData('text/html', o.html)
    for (const img of o.images ?? []) {
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const ctx = c.getContext('2d')!
      ctx.fillStyle = img.color
      ctx.fillRect(0, 0, img.width, img.height)
      const blob = await new Promise<Blob>((resolve) => c.toBlob((b) => resolve(b!), 'image/png'))
      dt.items.add(new File([blob], img.name, { type: 'image/png' }))
    }
    for (const name of o.corruptImages ?? []) {
      dt.items.add(new File([new Uint8Array([0, 1, 2, 3])], name, { type: 'image/png' }))
    }
    const target = o.targetSelector ? document.querySelector(o.targetSelector)! : document.body
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, opts)
}

test('external image paste: screenshot PNG, image+URL precedence, URL-only literal text, two sequential reference images, batch undo, next text paste, and reload', async ({ page }) => {
  const host = (await page.locator('.canvas-host').boundingBox())!
  const centreOf = (id: string) => page.evaluate((id) => {
    const r = document.querySelector('.scene-layer [data-id="' + id + '"]')!.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, id)

  // 1. Screenshot-style PNG with pointer inside UNFORGIVEN: exactly 1 image (no files/items duplication), frame-owned, centred on pointer.
  const inFrame = await at(page, 800, 220)
  await page.mouse.move(inFrame.x, inFrame.y)
  await pasteInMemory(page, { images: [{ name: 'screenshot.png', width: 160, height: 100, color: '#4f46e5' }] })
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const shot = (await objects(page))[3]!
  expect(shot).toMatchObject({ type: 'image', frameId: 'U', angle: 0 })
  await expect(row(page, shot.id)).toHaveAttribute('aria-selected', 'true')
  const cShot = await centreOf(shot.id)
  expect(Math.abs(cShot.x - inFrame.x)).toBeLessThan(2)
  expect(Math.abs(cShot.y - inFrame.y)).toBeLessThan(2)

  // 2. Image + URL + HTML both offered: pastes the image ONLY (ignores URL/HTML).
  const panel = (await page.locator('.inspector').boundingBox())!
  await page.mouse.move(panel.x + 20, panel.y + 10)
  await pasteInMemory(page, {
    images: [{ name: 'reference-1.png', width: 120, height: 90, color: '#059669' }],
    plain: 'https://example.com/reference-1.png',
    html: '<img src="https://example.com/reference-1.png">',
  })
  await expect.poll(async () => (await objects(page)).length).toBe(5)
  const ref1 = (await objects(page))[4]!
  expect(ref1.type).toBe('image')
  const cRef1 = await centreOf(ref1.id)
  expect(Math.abs(cRef1.x - (host.x + host.width / 2))).toBeLessThan(2)
  expect(Math.abs(cRef1.y - (host.y + host.height / 2))).toBeLessThan(2)

  // 3. Second sequential reference image at a different board point.
  const openSpot = await at(page, 800, 520)
  await page.mouse.move(openSpot.x, openSpot.y)
  await pasteInMemory(page, { images: [{ name: 'reference-2.png', width: 140, height: 100, color: '#d97706' }] })
  await expect.poll(async () => (await objects(page)).length).toBe(6)
  const ref2 = (await objects(page))[5]!
  expect(ref2.type).toBe('image')
  expect(ref2.frameId).toBeUndefined()

  // 4. URL-only paste: pastes as literal text box (no fetch, no HTML parsing).
  await pasteInMemory(page, { plain: 'https://example.com/url-only.png', html: '<a href="https://example.com/url-only.png">link</a>' })
  await expect.poll(async () => (await objects(page)).length).toBe(7)
  const urlCard = (await objects(page))[6]!
  expect(urlCard).toMatchObject({ type: 'text', text: 'https://example.com/url-only.png' })

  // 5. Batch of two images in one paste event is ONE undo step.
  await pasteInMemory(page, {
    images: [
      { name: 'pair-a.png', width: 80, height: 80, color: '#dc2626' },
      { name: 'pair-b.png', width: 80, height: 80, color: '#2563eb' },
    ],
  })
  await expect.poll(async () => (await objects(page)).length).toBe(9)
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(7)

  // Undo/redo across text + sequential image, then save and reload with assets intact.
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(6)
  await redoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(7)
  await waitSaved(page)

  await page.reload()
  await expect(page.locator('.toolbar')).toBeVisible()
  await expect(row(page, shot.id)).toBeVisible()
  await expect(row(page, ref1.id)).toBeVisible()
  await expect(row(page, ref2.id)).toBeVisible()
  await expect(row(page, urlCard.id)).toBeVisible()
  expect((await objects(page)).map((o) => o.id)).toEqual(['r', 'cover', 'u', shot.id, ref1.id, ref2.id, urlCard.id])
  // Verify pasted image bytes decoded and rendered after reload.
  const loadedWidths = await page.evaluate((ids) =>
    ids.map((id) => (document.querySelector(`.scene-layer [data-id="${id}"] img`) as HTMLImageElement | null)?.naturalWidth ?? 0),
    [shot.id, ref1.id, ref2.id],
  )
  expect(loadedWidths).toEqual([160, 120, 140])
})

test('external image paste respects focus guards, malformed internal payload no-op, and surfaces corrupt image errors without mutating the board', async ({ page }) => {
  // Corrupt image reports importer error and adds nothing.
  await pointAt(page, 800, 520)
  await pasteInMemory(page, { corruptImages: ['corrupt.png'], plain: 'https://example.com/corrupt.png' })
  await expect(page.getByText('Could not read corrupt.png.')).toBeVisible()
  expect(await count(page)).toBe(5)
  await expect(undoButton(page)).toBeDisabled()

  // Malformed internal payload with a valid PNG beside it stays a no-op.
  await pasteInMemory(page, {
    internal: '{malformed',
    images: [{ name: 'ignored.png', width: 40, height: 40, color: '#000' }],
  })
  await page.waitForTimeout(200)
  expect(await count(page)).toBe(5)
  await expect(undoButton(page)).toBeDisabled()

  // Inline frame link picker focused: image paste is ignored by the canvas.
  await row(page, 'u').click()
  await page.keyboard.press('Control+k')
  await expect(page.locator('.link-picker input')).toBeFocused()
  await pasteInMemory(page, {
    images: [{ name: 'picker.png', width: 40, height: 40, color: '#000' }],
    targetSelector: '.link-picker input',
  })
  await page.waitForTimeout(200)
  expect(await count(page)).toBe(5)
  await page.keyboard.press('Escape')

  // Editing an existing text box: image paste is ignored by the canvas.
  const card = await at(page, 640, 112)
  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await pasteInMemory(page, {
    images: [{ name: 'editing.png', width: 40, height: 40, color: '#000' }],
    targetSelector: '.scene-layer .ProseMirror',
  })
  await page.waitForTimeout(200)
  expect(await count(page)).toBe(5)
})

test('delayed clipboard image paste never steals focus from a newer text edit, never hijacks a newer selection, and never commits or breaks undo of a newer crop', async ({ page }) => {
  // Helper: dispatch an in-memory paste whose File.arrayBuffer() waits on a page-level gate.
  const startDelayedPaste = async (name: string, color: string) => {
    await page.evaluate(async ({ name, color }) => {
      const c = document.createElement('canvas')
      c.width = 100
      c.height = 80
      const ctx = c.getContext('2d')!
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 100, 80)
      const blob = await new Promise<Blob>((resolve) => c.toBlob((b) => resolve(b!), 'image/png'))
      const buf = await blob.arrayBuffer()
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      ;(window as unknown as { __releaseDelayedPaste?: () => void }).__releaseDelayedPaste = release
      const file = new File([buf], name, { type: 'image/png' })
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => {
          await gate
          return buf.slice(0)
        },
      })
      const dt = new DataTransfer()
      // Add via a custom clipboardData proxy exposing the gated File without touching OS clipboard.
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', {
        value: {
          files: [file],
          items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }],
          types: ['Files'],
          getData: (t: string) => dt.getData(t),
        },
      })
      document.body.dispatchEvent(ev)
    }, { name, color })
  }
  const releaseDelayedPaste = () =>
    page.evaluate(() => {
      ;(window as unknown as { __releaseDelayedPaste?: () => void }).__releaseDelayedPaste?.()
    })

  // 1. Delayed paste + user starts typing in an existing text box: edit keeps focus; paste lands after Esc as its own undo step.
  await pointAt(page, 800, 220) // inside UNFORGIVEN
  await startDelayedPaste('delayed-text.png', '#4f46e5')
  const card = await at(page, 640, 112)
  await page.mouse.dblclick(card.x, card.y)
  await expect.poll(async () => (await editedText(page))?.focused).toBe(true)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' alpha')
  await releaseDelayedPaste()
  await page.waitForTimeout(200)
  expect(await editedText(page)).toMatchObject({ focused: true, value: 'Fearless 정리 alpha' })
  expect(await objects(page)).toHaveLength(3) // queued while editing
  await page.keyboard.type(' beta')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const img1 = (await objects(page))[3]!
  expect(img1).toMatchObject({ type: 'image', frameId: 'U' })
  expect((await objects(page)).find((o) => o.id === 'u')?.text).toBe('Fearless 정리 alpha beta')
  await expect(row(page, 'u')).toHaveAttribute('aria-selected', 'true')
  // Undo #1 removes only the pasted image; Undo #2 reverts the text edit.
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(3)
  expect((await objects(page)).find((o) => o.id === 'u')?.text).toBe('Fearless 정리 alpha beta')
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).find((o) => o.id === 'u')?.text).toBe('Fearless 정리')

  // 2. Delayed paste + user selects a different item (r): selection stays on r, so Delete removes r (not the pasted image).
  await pointAt(page, 800, 520)
  await startDelayedPaste('delayed-sel.png', '#059669')
  await row(page, 'r').click()
  await expect(row(page, 'r')).toHaveAttribute('aria-selected', 'true')
  await releaseDelayedPaste()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const img2 = (await objects(page))[3]!
  await expect(row(page, 'r')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await objects(page)).some((o) => o.id === 'r')).toBe(false)
  expect((await objects(page)).some((o) => o.id === img2.id)).toBe(true)
  // Restore r for step 3.
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).some((o) => o.id === 'r')).toBe(true)
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(3)

  // 3. Delayed paste + user starts and adjusts a crop: crop stays open; applying crop and undoing undoes paste then crop independently.
  await pointAt(page, 800, 520)
  await startDelayedPaste('delayed-crop.png', '#d97706')
  await row(page, 'cover').click()
  await page.getByRole('button', { name: 'Crop image', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible()
  // Drag the right crop edge inward by 30px (cover is at 90, 440, 120x80).
  const rightEdge = await at(page, 210, 480)
  await page.mouse.move(rightEdge.x, rightEdge.y)
  await page.mouse.down()
  await page.mouse.move(rightEdge.x - 30, rightEdge.y, { steps: 4 })
  await page.mouse.up()
  await releaseDelayedPaste()
  await page.waitForTimeout(200)
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible()
  expect(await objects(page)).toHaveLength(3) // still queued during crop
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const croppedCover = (await objects(page)).find((o) => o.id === 'cover') as Rec & { crop?: { width: number } }
  expect(croppedCover.crop?.width).toBeLessThan(120)
  // Undo #1 removes the pasted image; Undo #2 undoes the crop!
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(3)
  expect(((await objects(page)).find((o) => o.id === 'cover') as Rec & { crop?: unknown }).crop).toBeDefined()
  await undoButton(page).click()
  await expect.poll(async () => ((await objects(page)).find((o) => o.id === 'cover') as Rec & { crop?: unknown }).crop).toBeUndefined()

  // 4. Delayed paste while typing in Font size field (text u already selected): field stays mounted/focused, draft commits or cancels cleanly, separate undo from paste.
  await row(page, 'u').click()
  await expect(row(page, 'u')).toHaveAttribute('aria-selected', 'true')
  await pointAt(page, 800, 520)
  await startDelayedPaste('delayed-fontsize.png', '#0ea5e9')
  const sizeField = page.getByLabel('Font size')
  await sizeField.click()
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.type('31')
  await releaseDelayedPaste()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  await expect(sizeField).toBeFocused()
  await expect(sizeField).toHaveValue('31')
  await expect(row(page, 'u')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await objects(page)).find((o) => o.id === 'u')?.fontSize).toBe(31)
  // Undo #1 reverts font size (31 -> 20), Undo #2 removes the pasted image.
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).find((o) => o.id === 'u')?.fontSize).toBe(20)
  expect(await objects(page)).toHaveLength(4)
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(3)

  // Font size cancel (Esc) after delayed paste arrival keeps the pasted image and discards only the draft.
  await pointAt(page, 800, 520)
  await startDelayedPaste('delayed-fontsize-esc.png', '#14b8a6')
  await sizeField.click()
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.type('44')
  await releaseDelayedPaste()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  await expect(sizeField).toBeFocused()
  await expect(sizeField).toHaveValue('44')
  await page.keyboard.press('Escape')
  await expect(sizeField).toHaveValue('20')
  expect((await objects(page)).find((o) => o.id === 'u')?.fontSize).toBe(20)
  expect(await objects(page)).toHaveLength(4)
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(3)

  // 5. Delayed paste while typing in Frame Name field (frame U already selected): commit & cancel preserve draft and separate undo.
  await row(page, 'U').click()
  await expect(row(page, 'U')).toHaveAttribute('aria-selected', 'true')
  await pointAt(page, 800, 520)
  await startDelayedPaste('delayed-framename.png', '#a855f7')
  const nameField = page.getByLabel('Name', { exact: true })
  await nameField.click()
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.type('New Spread')
  await releaseDelayedPaste()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  await expect(nameField).toBeFocused()
  await expect(nameField).toHaveValue('New Spread')
  await expect(row(page, 'U')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await storedDoc(page)).frames?.find((f) => f.id === 'U')?.name).toBe('New Spread')
  // Undo #1 reverts frame rename, Undo #2 removes the pasted image.
  await undoButton(page).click()
  await expect.poll(async () => (await storedDoc(page)).frames?.find((f) => f.id === 'U')?.name).toBe('UNFORGIVEN')
  expect(await objects(page)).toHaveLength(4)
  await undoButton(page).click()
  await expect.poll(async () => (await objects(page)).length).toBe(3)

  // Frame Name cancel (Esc) after delayed paste arrival keeps the pasted image and discards only the name draft.
  await pointAt(page, 800, 520)
  await startDelayedPaste('delayed-framename-esc.png', '#ec4899')
  await nameField.click()
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.type('Discarded Name')
  await releaseDelayedPaste()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  await expect(nameField).toBeFocused()
  await expect(nameField).toHaveValue('Discarded Name')
  await page.keyboard.press('Escape')
  await expect(nameField).toHaveValue('UNFORGIVEN')
  expect((await storedDoc(page)).frames?.find((f) => f.id === 'U')?.name).toBe('UNFORGIVEN')
  expect(await objects(page)).toHaveLength(4)
})

test('cut a frame and paste it: it keeps its name, its contents move with it, a locked member stays behind loose', async ({ page }) => {
  await row(page, 'cover').click()
  await page.keyboard.press('Control+Shift+L')
  await row(page, 'L').click()
  await page.keyboard.press('Control+x')
  await expect.poll(async () => (await storedDoc(page)).frames?.map((f) => f.id)).toEqual(['U'])
  expect((await objects(page)).map((o) => [o.id, o.frameId])).toEqual([['cover', undefined], ['u', 'U']])
  await pointAt(page, 760, 450)
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await storedDoc(page)).frames?.length).toBe(2)
  const doc = await storedDoc(page)
  const frame = doc.frames![1]!
  expect(frame).toMatchObject({ name: 'LOONA [X X]', width: 460, height: 520 })
  expect((doc.objects as Rec[]).filter((o) => o.frameId === frame.id).map((o) => o.text)).toEqual([REVIEW_TEXT])
  expect((doc.objects as Rec[]).filter((o) => o.type === 'image')).toHaveLength(1) // the locked cover, not doubled
  // Pasted again while that name is on the board, it is a copy.
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await storedDoc(page)).frames?.map((f) => f.name)).toEqual(['UNFORGIVEN', 'LOONA [X X]', 'LOONA [X X] copy'])
})

test('in a zoomed and panned view a turned card lands under the pointer, and in the middle of the view from a panel; a cut picture pasted after a reload is left out with a message', async ({ page }) => {
  const view = { zoom: 0.8, panX: 20, panY: 10 }
  await openBlank(page)
  await seedRaw(page, 3, {
    ...board,
    viewport: view,
    objects: [
      { id: 't', type: 'text', text: 'Butterfly (나비)\nsoars', spans: [{ start: 0, end: 9, bold: true }], headings: [1], left: 120, top: 120, angle: 25, width: 260, fontSize: 18, frameId: 'L', surface: 'card' },
      { id: 'cover', type: 'image', assetId: 'art', left: 120, top: 300, angle: 0, scaleX: 1, scaleY: 1, frameId: 'L' },
      { id: 'cap', type: 'text', text: 'Cover, 2019', left: 120, top: 384, angle: 0, width: 120, fontSize: 14, frameId: 'L', captionOf: 'cover' },
    ],
  }, [{ id: 'art', name: 'Cover.png', width: 120, height: 80 }])
  await openApp(page)
  const host = (await page.locator('.canvas-host').boundingBox())!
  const toPage = (x: number, y: number) => ({ x: host.x + x * view.zoom + view.panX, y: host.y + y * view.zoom + view.panY })
  const centreOf = (id: string) => page.evaluate((id) => {
    const r = document.querySelector('.scene-layer [data-id="' + id + '"]')!.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, id)

  await row(page, 't').click()
  await page.keyboard.press('Control+c')
  const p = toPage(700, 250) // inside UNFORGIVEN
  await page.mouse.move(p.x, p.y)
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const copy = (await objects(page))[3]!
  expect(copy).toMatchObject({ angle: 25, frameId: 'U', surface: 'card', fontSize: 18 })
  const c = await centreOf(copy.id)
  expect(Math.abs(c.x - p.x)).toBeLessThan(2)
  expect(Math.abs(c.y - p.y)).toBeLessThan(2)

  const panel = (await page.locator('.inspector').boundingBox())!
  await page.mouse.move(panel.x + 20, panel.y + 10)
  await page.keyboard.press('Control+v')
  await expect.poll(async () => (await objects(page)).length).toBe(5)
  const mid = await centreOf((await objects(page))[4]!.id)
  expect(Math.abs(mid.x - (host.x + host.width / 2))).toBeLessThan(2)
  expect(Math.abs(mid.y - (host.y + host.height / 2))).toBeLessThan(2)

  // The picture and its caption, cut: after a reload its bytes are gone from this device.
  await row(page, 'cover').click()
  await page.keyboard.press('Control+x')
  await expect.poll(async () => (await objects(page)).some((o) => o.id === 'cover' || o.id === 'cap')).toBe(false)
  await waitSaved(page)
  await page.reload()
  await expect(page.locator('.toolbar')).toBeVisible()
  const q = toPage(300, 250)
  await page.mouse.click(q.x, q.y)
  await page.keyboard.press('Control+v')
  await expect(page.getByText('An image was not pasted: it is no longer on this board.')).toBeVisible()
  await expect.poll(async () => (await objects(page)).length).toBe(4)
  const caption = (await objects(page))[3]!
  expect(caption).toMatchObject({ text: 'Cover, 2019' })
  expect(caption.captionOf).toBeUndefined()
})
