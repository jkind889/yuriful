/**
 * Real-browser tests for step 4a-0: "the board says how big its cards are"
 * (docs/agent-canvas-slice-4-plan.md, rules Z1 to Z8).
 *
 * Every test starts its own vault server on its own temporary folder and free port
 * (`e2e/vaultProcess.ts`), runs in an isolated browser context, reads the real `.board.jsonl`
 * file from disk after saves, and cleans up its temporary folder in `finally`.
 *
 * Step 3-0 of the Slice 3 plan: these tests run again on a folder that also holds two other boards
 * from the start (`src/persistence/testing/otherBoardsShape.ts`). `readVaultBoard` reads the test's
 * own board only, and `ownBoardsOnly` keeps the tab on it; the two others are checked as left alone.
 *
 * Box-reading helper: `itemBoxRelativeToCanvas` (the same `.scene-layer [data-id="${id}"]`
 * helper used in `e2e/vault.spec.ts` and `e2e/vaultViewNotAChange.spec.ts`).
 */
import { acquireWarmedContext, expect, test } from './fixtures.ts'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import fs from 'node:fs'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { ImageRecord, TextRecord } from '../src/model/types.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import { SELECT_ALL, APP_READY_MS, AUTOSAVE_QUIET_MS, drag, dropImage, pngBuffer, quickBoardSaves, sceneToPage } from './helpers.ts'
import {
  headerSaveStatus,
  ownBoardsOnly,
  readVaultBoard,
  snapshotVaultHistory,
  startVaultProcess,
  waitVaultSaved,
  openBoardAddress,
} from './vaultProcess.ts'
import type { VaultProcess, VaultProcessOptions } from './vaultProcess.ts'

const UNIT = { zoom: 1, panX: 0, panY: 0 }
const banner = (page: Page) => page.getByTestId('readonly-banner')
const paperButton = (page: Page) => page.getByRole('button', { name: 'Paper', exact: true })
const autoHeightButton = (page: Page) => page.getByRole('button', { name: 'Auto height', exact: true })
const undoButton = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true })
const redoButton = (page: Page) => page.getByRole('button', { name: 'Redo', exact: true })
const layersList = (page: Page) => page.getByRole('listbox', { name: 'Layers', exact: true })
const proseEditor = (page: Page) => page.locator('.scene-layer [contenteditable="true"].ProseMirror')

async function withVaultBrowser(
  browser: Browser,
  opts: VaultProcessOptions,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page; errors: string[] }) => Promise<void>,
): Promise<void> {
  const vault = await startVaultProcess(opts)
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  await ownBoardsOnly(context)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await quickBoardSaves({ page }, test.info())
    await run({ vault, context, page, errors })
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

async function openVaultPage(page: Page, vault: VaultProcess): Promise<void> {
  await openBoardAddress(page, vault)
  await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
}

async function addTextAt(page: Page, sceneX: number, sceneY: number, text: string): Promise<void> {
  const at = await sceneToPage(page, UNIT)
  const pt = at(sceneX, sceneY)
  await page.keyboard.press('t')
  await page.mouse.click(pt.x, pt.y)
  const editor = proseEditor(page)
  await expect(editor).toBeVisible()
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) await page.keyboard.press('Enter')
    if (lines[i]!.length > 0) await page.keyboard.type(lines[i]!)
  }
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
}

/** Page bounding box of a rendered scene object (`e2e/vault.spec.ts` selector). */
async function itemPageBox(page: Page, id: string): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator(`.scene-layer [data-id="${id}"]`).boundingBox()
  if (!box) throw new Error(`Missing bounding box for item ${id}`)
  return box
}

/** Screen bounding box of a rendered scene object relative to `.canvas-host` (from `e2e/vault.spec.ts`). */
async function itemBoxRelativeToCanvas(page: Page, id: string): Promise<{ x: number; y: number; width: number; height: number }> {
  const [hostBox, itemBox] = await Promise.all([
    page.locator('.canvas-host').boundingBox(),
    page.locator(`.scene-layer [data-id="${id}"]`).boundingBox(),
  ])
  if (!hostBox || !itemBox) throw new Error(`Missing bounding box for canvas or item ${id}`)
  return {
    x: itemBox.x - hostBox.x,
    y: itemBox.y - hostBox.y,
    width: itemBox.width,
    height: itemBox.height,
  }
}

async function selectByLayerRow(page: Page, id: string): Promise<void> {
  const row = layersList(page).locator(`[data-layer-id="${id}"]`)
  await row.click()
  await expect(row).toHaveAttribute('aria-selected', 'true')
}

function boardTextById(folder: string, id: string): TextRecord | undefined {
  const found = readVaultBoard(folder)?.parsed.board.objects.find((o) => o.id === id)
  return found?.type === 'text' ? found : undefined
}

function boardImageById(folder: string, id: string): ImageRecord | undefined {
  const found = readVaultBoard(folder)?.parsed.board.objects.find((o) => o.id === id)
  return found?.type === 'image' ? found : undefined
}

function rawRecordLineById(boardText: string, id: string): Record<string, unknown> | undefined {
  const lines = boardText.trimEnd().split('\n')
  for (let i = 1; i < lines.length; i++) {
    const rec = JSON.parse(lines[i]!) as Record<string, unknown>
    if (rec.id === id) return rec
  }
  return undefined
}

async function spacePan(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.keyboard.down('Space')
  await drag(page, from, to)
  await page.keyboard.up('Space')
}

// ==================================================================================================
// Real-browser vault tests for Z1 to Z8
// Catches: tab not wiring `withSizes` into saves, measuring the wrong box (e.g. body without paper
// sheet, or transformed/zoomed rect), stale heights after text/width/paper/undo/redo edits, leaking
// `drawnHeight` onto fixed-height texts, changing image source sizes on crop, rewriting untouched
// cards' lines on move, writing on open/pan/zoom of unsized boards, or failing a save right after load.
// ==================================================================================================

test.describe('the board says how big its cards are (step 4a-0: Z1 to Z8)', () => {
  test('Z1, Z3: creating a text writes drawnHeight matching its box height in the page at 100% zoom within 1 unit', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Sizes Text Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await expect(page.locator('.zoom-readout')).toHaveText('100%')

      await addTextAt(page, 280, 180, 'Hello reference board')
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0, { timeout: 15_000 }).toBe(1)
      await waitVaultSaved(page, vault.folderName)

      const onDisk = readVaultBoard(vault.folder)!
      const rec = onDisk.parsed.board.objects[0] as TextRecord
      expect(rec.type).toBe('text')
      expect(typeof rec.drawnHeight).toBe('number')
      expect(rec.drawnHeight!).toBeGreaterThan(0)

      const box = await itemBoxRelativeToCanvas(page, rec.id)
      expect(Math.abs(rec.drawnHeight! - box.height)).toBeLessThanOrEqual(1)
      expect(writeBoardFile(onDisk.parsed.board, onDisk.parsed.meta)).toBe(onDisk.text)
      expect(errors).toEqual([])
    })
  })

  test('Z6: drawnHeight grows when text wraps to 3+ lines, shrinks back to 1 line, grows when narrowed, and changes when paper is switched off and on', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultBrowser(browser, { folderName: 'Sizes Reflow Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await expect(page.locator('.zoom-readout')).toHaveText('100%')

      // 1. One short line.
      await addTextAt(page, 280, 160, 'One short line')
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0, { timeout: 15_000 }).toBe(1)
      await waitVaultSaved(page, vault.folderName)

      const first = readVaultBoard(vault.folder)!.parsed.board.objects[0] as TextRecord
      const id = first.id
      expect(first.drawnHeight).toBeDefined()
      const h1 = first.drawnHeight!
      const box1 = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(h1 - box1.height)).toBeLessThanOrEqual(1)

      // 2. Type until it wraps to at least three lines -> drawnHeight grows.
      const card1 = await itemPageBox(page, id)
      await page.mouse.dblclick(card1.x + card1.width / 2, card1.y + card1.height / 2)
      await expect(proseEditor(page)).toBeVisible()
      await page.keyboard.press(SELECT_ALL)
      await page.keyboard.type(
        'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty',
      )
      await page.keyboard.press('Escape')
      await expect(proseEditor(page)).toHaveCount(0)

      await expect.poll(() => boardTextById(vault.folder, id)?.text.includes('twenty') ?? false, { timeout: 15_000 }).toBe(true)
      await waitVaultSaved(page, vault.folderName)
      const wrapped = boardTextById(vault.folder, id)!
      const h3 = wrapped.drawnHeight!
      expect(h3).toBeGreaterThan(h1 * 1.8)
      const box3 = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(h3 - box3.height)).toBeLessThanOrEqual(1)

      // 3. Delete back to one line -> drawnHeight shrinks back.
      const card3 = await itemPageBox(page, id)
      await page.mouse.dblclick(card3.x + card3.width / 2, card3.y + card3.height / 2)
      await expect(proseEditor(page)).toBeVisible()
      await page.keyboard.press(SELECT_ALL)
      await page.keyboard.press('Backspace')
      await page.keyboard.type('One two three')
      await page.keyboard.press('Escape')
      await expect(proseEditor(page)).toHaveCount(0)

      await expect.poll(() => boardTextById(vault.folder, id)?.text ?? '', { timeout: 15_000 }).toBe('One two three')
      await waitVaultSaved(page, vault.folderName)
      const back = boardTextById(vault.folder, id)!
      const hBack = back.drawnHeight!
      expect(hBack).toBeLessThan(h3)
      expect(Math.abs(hBack - h1)).toBeLessThanOrEqual(1)
      const boxBack = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(hBack - boxBack.height)).toBeLessThanOrEqual(1)

      // 4. Narrow the text via its right side handle (`mr`) so "One two three" wraps -> drawnHeight grows.
      await selectByLayerRow(page, id)
      await expect(page.locator('.inspector-title')).toHaveText('Text')
      const beforeNarrowBox = await itemPageBox(page, id)
      const widthBeforeNarrow = back.width
      const mr = { x: beforeNarrowBox.x + beforeNarrowBox.width + 2, y: beforeNarrowBox.y + beforeNarrowBox.height / 2 }
      await drag(page, mr, { x: mr.x - 155, y: mr.y }, { steps: 10 })

      await expect
        .poll(() => (boardTextById(vault.folder, id)?.width ?? widthBeforeNarrow) < widthBeforeNarrow - 60, { timeout: 15_000 })
        .toBe(true)
      await waitVaultSaved(page, vault.folderName)
      const narrowed = boardTextById(vault.folder, id)!
      const hNarrowed = narrowed.drawnHeight!
      expect(hNarrowed).toBeGreaterThan(hBack + 10)
      const boxNarrowed = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(hNarrowed - boxNarrowed.height)).toBeLessThanOrEqual(1)

      // 5. Switch paper off and on -> drawnHeight changes with the sheet.
      // On a vault's dynamic port, a newly created text starts with paper on (`surface: 'card'`).
      await selectByLayerRow(page, id)
      expect(narrowed.surface).toBe('card')
      const hPaperOn = hNarrowed

      await paperButton(page).click()
      await expect.poll(() => boardTextById(vault.folder, id)?.surface, { timeout: 15_000 }).toBeUndefined()
      await waitVaultSaved(page, vault.folderName)
      const paperOff = boardTextById(vault.folder, id)!
      const hPaperOff = paperOff.drawnHeight!
      expect(hPaperOff).toBeLessThan(hPaperOn - 10)
      const boxOff = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(hPaperOff - boxOff.height)).toBeLessThanOrEqual(1)

      await paperButton(page).click()
      await expect.poll(() => boardTextById(vault.folder, id)?.surface, { timeout: 15_000 }).toBe('card')
      await waitVaultSaved(page, vault.folderName)
      const paperBackOn = boardTextById(vault.folder, id)!
      const hPaperBackOn = paperBackOn.drawnHeight!
      expect(hPaperBackOn).toBeGreaterThan(hPaperOff + 10)
      expect(Math.abs(hPaperBackOn - hPaperOn)).toBeLessThanOrEqual(1)
      const boxBackOn = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(hPaperBackOn - boxBackOn.height)).toBeLessThanOrEqual(1)
      expect(errors).toEqual([])
    })
  })

  test('Z1: giving a text a fixed height stores height and omits drawnHeight, and Auto height restores drawnHeight', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Sizes Fixed Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await addTextAt(page, 280, 120, 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6')
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0, { timeout: 15_000 }).toBe(1)
      await waitVaultSaved(page, vault.folderName)

      const initial = readVaultBoard(vault.folder)!.parsed.board.objects[0] as TextRecord
      const id = initial.id
      expect(initial.height).toBeUndefined()
      expect(initial.drawnHeight).toBeGreaterThan(120)

      // Drag the bottom handle (`mb`) up to fix the height.
      await selectByLayerRow(page, id)
      await expect(page.locator('.inspector-title')).toHaveText('Text')
      const card = await itemPageBox(page, id)
      const mb = { x: card.x + card.width / 2, y: card.y + card.height + 2 }
      await drag(page, mb, { x: mb.x, y: mb.y - 90 }, { steps: 10 })

      await expect.poll(() => boardTextById(vault.folder, id)?.height !== undefined, { timeout: 15_000 }).toBe(true)
      await waitVaultSaved(page, vault.folderName)

      const onDisk = readVaultBoard(vault.folder)!
      const fixed = boardTextById(vault.folder, id)!
      expect(fixed.height).toBeGreaterThan(0)
      expect(fixed.drawnHeight).toBeUndefined()
      expect('drawnHeight' in fixed).toBe(false)
      const rawLine = rawRecordLineById(onDisk.text, id)!
      expect(rawLine.height).toBe(fixed.height)
      expect('drawnHeight' in rawLine).toBe(false)

      // Auto height returns it to growing -> height disappears and drawnHeight comes back.
      await expect(autoHeightButton(page)).toBeVisible()
      await autoHeightButton(page).click()
      await expect.poll(() => boardTextById(vault.folder, id)?.height, { timeout: 15_000 }).toBeUndefined()
      await waitVaultSaved(page, vault.folderName)

      const auto = boardTextById(vault.folder, id)!
      expect(auto.drawnHeight).toBeGreaterThan(120)
      const boxAuto = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(auto.drawnHeight! - boxAuto.height)).toBeLessThanOrEqual(1)
      expect(errors).toEqual([])
    })
  })

  test('Z2, Z3: adding an image of known size stores sourceWidth and sourceHeight, and cropping leaves them unchanged', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Sizes Image Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      const at = await sceneToPage(page, UNIT)

      // Add a 320×200 PNG via real DragEvent drop (same helper as `e2e/vault.spec.ts`, never the clipboard).
      const bytes = pngBuffer(320, 200, 1)
      await dropImage(page, 'sleeve-ref.png', bytes.toString('base64'), at(460, 280))

      await expect
        .poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.filter((o) => o.type === 'image').length ?? 0, { timeout: 15_000 })
        .toBe(1)
      await waitVaultSaved(page, vault.folderName)

      const added = readVaultBoard(vault.folder)!.parsed.board.objects.find((o): o is ImageRecord => o.type === 'image')!
      expect(added.sourceWidth).toBe(320)
      expect(added.sourceHeight).toBe(200)
      expect(added.crop).toBeUndefined()

      // Crop the image: sourceWidth and sourceHeight must stay 320×200.
      await selectByLayerRow(page, added.id)
      await expect(page.locator('.inspector-title')).toHaveText('Image')
      await page.locator('.inspector').getByRole('button', { name: 'Crop image', exact: true }).click()
      await expect(page.getByTestId('crop-help')).toBeVisible()

      await drag(
        page,
        at(added.left + 320 * added.scaleX, added.top + 200 * added.scaleY),
        at(added.left + 240 * added.scaleX, added.top + 150 * added.scaleY),
        { steps: 8 },
      )
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('crop-help')).toBeHidden()

      await expect.poll(() => boardImageById(vault.folder, added.id)?.crop !== undefined, { timeout: 15_000 }).toBe(true)
      await waitVaultSaved(page, vault.folderName)

      const cropped = boardImageById(vault.folder, added.id)!
      expect(cropped.crop).toBeDefined()
      expect(cropped.crop!.width).toBeLessThan(320)
      expect(cropped.crop!.height).toBeLessThan(200)
      expect(cropped.sourceWidth).toBe(320)
      expect(cropped.sourceHeight).toBe(200)
      expect(errors).toEqual([])
    })
  })

  test('Z5: with three texts saved, moving one changes only that text’s line in the board file', { tag: '@board-order' }, async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Sizes One Line Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await addTextAt(page, 260, 160, 'First card')
      await addTextAt(page, 560, 160, 'Second card')
      await addTextAt(page, 260, 380, 'Third card')

      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0, { timeout: 15_000 }).toBe(3)
      await waitVaultSaved(page, vault.folderName)

      const before = readVaultBoard(vault.folder)!
      const beforeTexts = before.parsed.board.objects.filter((o): o is TextRecord => o.type === 'text')
      expect(beforeTexts).toHaveLength(3)
      for (const t of beforeTexts) expect(t.drawnHeight, `${t.text} has drawnHeight before move`).toBeGreaterThan(0)

      const second = beforeTexts.find((t) => t.text === 'Second card')!
      const beforeLines = before.text.trimEnd().split('\n')

      // Drag only the second text.
      const secondBox = await itemPageBox(page, second.id)
      const from = { x: secondBox.x + secondBox.width / 2, y: secondBox.y + secondBox.height / 2 }
      await drag(page, from, { x: from.x + 100, y: from.y + 70 }, { steps: 8 })

      await expect
        .poll(() => Math.abs((boardTextById(vault.folder, second.id)?.left ?? second.left) - second.left) > 50, { timeout: 15_000 })
        .toBe(true)
      await waitVaultSaved(page, vault.folderName)

      const after = readVaultBoard(vault.folder)!
      const afterLines = after.text.trimEnd().split('\n')
      expect(afterLines.length).toBe(beforeLines.length)

      const changedIndexes = beforeLines.flatMap((line, i) => (line !== afterLines[i] ? [i] : []))
      expect(changedIndexes).toHaveLength(1)
      expect((JSON.parse(afterLines[changedIndexes[0]!]!) as { id: string }).id).toBe(second.id)
      expect(errors).toEqual([])
    })
  })

  test('Z4: opening a board whose cards lack sizes and panning/zooming leaves the board file byte-unchanged; moving one card fills sizes for every card', { tag: '@save-timing' }, async ({ browser }) => {
    test.setTimeout(60_000)

    const assetId = 'img-z4-asset'
    const assetFile = imageFileName({ id: assetId, name: 'ref.png', type: 'image/png' })
    const seedBoard: BoardState = {
      title: 'Unsized Board',
      frames: [{ id: 'f1', name: 'Spread', left: 220, top: 80, width: 660, height: 460 }],
      objects: [
        { type: 'text', id: 't1', left: 260, top: 140, angle: 0, text: 'Move me', fontSize: 20, width: 220, frameId: 'f1' },
        { type: 'text', id: 't2', left: 540, top: 140, angle: 0, text: 'Leave me alone', fontSize: 20, width: 220, frameId: 'f1' },
        { type: 'text', id: 'tf', left: 260, top: 300, angle: 0, text: 'Fixed card', fontSize: 20, width: 220, height: 120, frameId: 'f1' },
        { type: 'image', id: 'i1', left: 540, top: 280, angle: 0, assetId, scaleX: 1, scaleY: 1, frameId: 'f1' },
      ],
    }
    const seedText = writeBoardFile(seedBoard, { id: 'board-z4-e2e', savedBy: 'test-seed' })
    if (!seedText) throw new Error('writeBoardFile failed for Z4 seed board')
    expect(seedText).not.toContain('drawnHeight')
    expect(seedText).not.toContain('sourceWidth')
    expect(seedText).not.toContain('sourceHeight')

    await withVaultBrowser(
      browser,
      {
        folderName: 'Quiet Sizes Vault',
        seedBoardFile: { fileName: 'Unsized Board.board.jsonl', text: seedText },
        seedAssets: { [assetFile]: pngBuffer(240, 160, 2) },
      },
      async ({ vault, page, errors }) => {
        await openVaultPage(page, vault)
        await waitVaultSaved(page, vault.folderName)

        const before = readVaultBoard(vault.folder)!
        const beforeHistory = snapshotVaultHistory(vault.folder)

        // Pan and zoom, then wait past the autosave debounce: board file bytes and history must be untouched.
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('156%')
        await spacePan(page, { x: 640, y: 400 }, { x: 760, y: 470 })
        await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
        await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('100%')

        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(Buffer.compare(fs.readFileSync(before.filePath), before.bytes)).toBe(0)
        expect(snapshotVaultHistory(vault.folder)).toBe(beforeHistory)

        // Now move ONE card (`t1`): after that save, every card in the file has its size.
        const t1Box = await itemPageBox(page, 't1')
        const from = { x: t1Box.x + t1Box.width / 2, y: t1Box.y + t1Box.height / 2 }
        await drag(page, from, { x: from.x + 60, y: from.y + 40 }, { steps: 8 })

        await expect
          .poll(() => Math.abs((boardTextById(vault.folder, 't1')?.left ?? 260) - 260) > 25, { timeout: 15_000 })
          .toBe(true)
        await waitVaultSaved(page, vault.folderName)

        const after = readVaultBoard(vault.folder)!
        const t1 = boardTextById(vault.folder, 't1')!
        const t2 = boardTextById(vault.folder, 't2')!
        const tf = boardTextById(vault.folder, 'tf')!
        const i1 = boardImageById(vault.folder, 'i1')!

        expect(t1.drawnHeight).toBeGreaterThan(0)
        expect(t2.drawnHeight).toBeGreaterThan(0)
        expect(tf.height).toBe(120)
        expect('drawnHeight' in tf).toBe(false)
        expect(i1.sourceWidth).toBe(240)
        expect(i1.sourceHeight).toBe(160)
        const rawFrame = rawRecordLineById(after.text, 'f1')!
        expect('drawnHeight' in rawFrame).toBe(false)
        expect('sourceWidth' in rawFrame).toBe(false)
        expect('sourceHeight' in rawFrame).toBe(false)
        expect(errors).toEqual([])
      },
    )
  })

  test('Z8: typing, undo, redo, then saving stores drawnHeight matching the text as it then is', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Sizes Undo Redo Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await addTextAt(page, 280, 180, 'Short')
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0, { timeout: 15_000 }).toBe(1)
      await waitVaultSaved(page, vault.folderName)

      const initial = readVaultBoard(vault.folder)!.parsed.board.objects[0] as TextRecord
      const id = initial.id
      const hShort = initial.drawnHeight!
      expect(hShort).toBeGreaterThan(0)

      // Type three additional lines.
      const card = await itemPageBox(page, id)
      await page.mouse.dblclick(card.x + card.width / 2, card.y + card.height / 2)
      await expect(proseEditor(page)).toBeVisible()
      await page.keyboard.press('Control+End')
      await page.keyboard.press('Enter')
      await page.keyboard.type('Line two')
      await page.keyboard.press('Enter')
      await page.keyboard.type('Line three')
      await page.keyboard.press('Enter')
      await page.keyboard.type('Line four')
      await page.keyboard.press('Escape')
      await expect(proseEditor(page)).toHaveCount(0)

      await expect.poll(() => boardTextById(vault.folder, id)?.text.includes('Line four') ?? false, { timeout: 15_000 }).toBe(true)
      await waitVaultSaved(page, vault.folderName)
      const hTall = boardTextById(vault.folder, id)!.drawnHeight!
      expect(hTall).toBeGreaterThan(hShort * 1.8)

      // Undo -> back to "Short", stored drawnHeight matches the short text.
      await undoButton(page).click()
      await expect.poll(() => boardTextById(vault.folder, id)?.text ?? '', { timeout: 15_000 }).toBe('Short')
      await waitVaultSaved(page, vault.folderName)
      const afterUndo = boardTextById(vault.folder, id)!
      const boxUndo = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(afterUndo.drawnHeight! - hShort)).toBeLessThanOrEqual(1)
      expect(Math.abs(afterUndo.drawnHeight! - boxUndo.height)).toBeLessThanOrEqual(1)

      // Redo -> back to four lines, stored drawnHeight matches the tall text.
      await redoButton(page).click()
      await expect.poll(() => boardTextById(vault.folder, id)?.text.includes('Line four') ?? false, { timeout: 15_000 }).toBe(true)
      await waitVaultSaved(page, vault.folderName)
      const afterRedo = boardTextById(vault.folder, id)!
      const boxRedo = await itemBoxRelativeToCanvas(page, id)
      expect(Math.abs(afterRedo.drawnHeight! - hTall)).toBeLessThanOrEqual(1)
      expect(Math.abs(afterRedo.drawnHeight! - boxRedo.height)).toBeLessThanOrEqual(1)
      await expect(redoButton(page)).toBeDisabled()
      expect(errors).toEqual([])
    })
  })

  test('Z7: a save right after load, before cards could be measured, still succeeds and writes a valid board file', { tag: '@save-timing' }, async ({ browser }) => {
    test.setTimeout(60_000)

    const assetId = 'img-z7-offscreen'
    const assetFile = imageFileName({ id: assetId, name: 'offscreen.png', type: 'image/png' })
    const seedBoard: BoardState = {
      title: 'Immediate Save Seed',
      frames: [],
      objects: [
        { type: 'text', id: 't-on', left: 180, top: 180, angle: 0, text: 'On-screen unsized', fontSize: 20, width: 220 },
        { type: 'text', id: 't-off', left: 12000, top: 12000, angle: 0, text: 'Off-screen unsized card', fontSize: 20, width: 220 },
        { type: 'text', id: 't-sized', left: 480, top: 180, angle: 0, text: 'Already sized', fontSize: 20, width: 220, drawnHeight: 77 },
        { type: 'image', id: 'i-off', left: 12400, top: 12000, angle: 0, assetId, scaleX: 1, scaleY: 1 },
      ],
    }
    const seedText = writeBoardFile(seedBoard, { id: 'board-z7-e2e', savedBy: 'test-seed' })
    if (!seedText) throw new Error('writeBoardFile failed for Z7 seed board')

    await withVaultBrowser(
      browser,
      {
        folderName: 'Immediate Save Vault',
        seedBoardFile: { fileName: 'Immediate Save Seed.board.jsonl', text: seedText },
        seedAssets: { [assetFile]: pngBuffer(200, 150, 3) },
      },
      async ({ vault, page, errors }) => {
        // Trigger a save as soon as the title input becomes editable, without waiting for idle layout/render frames.
        await openBoardAddress(page, vault, { waitUntil: 'domcontentloaded' })
        const titleInput = page.getByRole('textbox', { name: 'Board title', exact: true })
        await expect(titleInput).toBeVisible({ timeout: APP_READY_MS })
        await expect(titleInput).toBeEnabled({ timeout: APP_READY_MS })

        await titleInput.fill('Saved right after load')
        await titleInput.press('Enter')

        await waitVaultSaved(page, vault.folderName, 15_000)
        await expect(headerSaveStatus(page)).toContainText(`Saved to ${vault.folderName}`)
        await expect(banner(page)).toHaveCount(0)

        await expect
          .poll(() => readVaultBoard(vault.folder)?.parsed.board.title ?? '', { timeout: 15_000 })
          .toBe('Saved right after load')

        const onDisk = readVaultBoard(vault.folder)!
        expect(writeBoardFile(onDisk.parsed.board, onDisk.parsed.meta)).toBe(onDisk.text)

        // Every size written into the file must be a positive finite number (never 0, NaN, or null).
        for (const line of onDisk.text.trimEnd().split('\n').slice(1)) {
          const rec = JSON.parse(line) as Record<string, unknown>
          for (const key of ['drawnHeight', 'sourceWidth', 'sourceHeight']) {
            if (key in rec) {
              expect(typeof rec[key], `${String(rec.id)}.${key} is number`).toBe('number')
              expect(Number.isFinite(rec[key]) && (rec[key] as number) > 0, `${String(rec.id)}.${key} > 0`).toBe(true)
            }
          }
        }

        // Unchanged card that already had a size keeps it (Z5 + Z7).
        expect(boardTextById(vault.folder, 't-sized')?.drawnHeight).toBe(77)
        expect(errors).toEqual([])
      },
    )
  })
})
