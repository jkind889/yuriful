/**
 * Real-browser tests for Slice 2c: the tab saving to a real Yuriful vault server
 * (docs/agent-canvas-slice-2-plan.md, rules 11, 12, 12a, 17, 18, 25 to 27, 29, 34 to 36,
 * "Words on screen", and "The tab and the command (2c)", points 6 to 8).
 *
 * Every vault test starts its own `npm run vault` process on its own temporary folder and free
 * port, and opens its own isolated browser context. Port 5173 and the shared e2e dev server
 * port (5199) are never used for vault tests; only the final test (point 7) uses the plain
 * dev server to verify the old browser-storage path stays intact.
 */
import { expect, test } from '@playwright/test'
import type { Browser, BrowserContext, Dialog, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { ImageRecord, TextRecord } from '../src/model/types.ts'
import { boardFileName } from '../src/model/vaultNames.ts'
import { holdFile } from '../src/persistence/vaultRules.testkit.ts'
import { APP_READY_MS, AUTOSAVE_QUIET_MS, drag, dropImage, pngBuffer, sceneToPage, status, storedDoc } from './helpers.ts'
import {
  headerSaveFull,
  headerSaveStatus,
  listVaultAssets,
  listVaultBoardFiles,
  ownBoardsOnly,
  readVaultBoard,
  snapshotVaultHistory,
  startVaultProcess,
  waitVaultSaved,
  boardAddress,
} from './vaultProcess.ts'
import type { VaultProcess, VaultProcessOptions } from './vaultProcess.ts'

test.describe.configure({ mode: 'default' })

const UNIT = { zoom: 1, panX: 0, panY: 0 }
const OTHER_TAB_CONFLICT_MESSAGE =
  'This board was changed in another tab, so this tab stopped saving. Reload to continue from the saved board; changes made here since its last save are not saved.'
const OUTSIDE_CHANGE_MESSAGE =
  'This board was changed outside Yuriful, so this tab stopped saving. Reload to continue from the saved board; changes made here since its last save are not saved.'
const UNREACHABLE_HEADER_MESSAGE = 'Can’t reach Yuriful. Changes stay in this tab and save when it is back.'
const STARTUP_UNREACHABLE_MESSAGE = 'Can’t reach Yuriful. Reload to try again.'

const banner = (page: Page) => page.getByTestId('readonly-banner')
const reducedId = (id: string) => id.replace(/[^\p{L}\p{N}]/gu, '')

/**
 * Verifies an image file in `assets/` without fixing how many id characters the name carries
 * (at least 8, up to the whole reduced id). Requires no hyphen in the id segment so `moodboard-`
 * does not match `moodboard-hero-...`.
 */
function expectStoredAssetFile(
  folder: string,
  expectedName: string,
  ext: string,
  assetId: string,
  expectedBytes: Buffer,
): string {
  const prefix = `${expectedName}-`
  const suffix = `.${ext}`
  const matches = listVaultAssets(folder).filter((file) => {
    if (!file.startsWith(prefix) || !file.endsWith(suffix)) return false
    const between = file.slice(prefix.length, file.length - suffix.length)
    return !between.includes('-')
  })
  expect(matches, `expected exactly one asset matching ${prefix}<id>${suffix}`).toHaveLength(1)
  const fileName = matches[0]!
  const idPart = fileName.slice(prefix.length, fileName.length - suffix.length)
  expect(idPart.length, `id part of ${fileName} must be at least 8 characters`).toBeGreaterThanOrEqual(8)
  expect(idPart, `id part of ${fileName} must hold only letters and digits`).toMatch(/^[\p{L}\p{N}]+$/u)
  expect(
    reducedId(assetId).startsWith(idPart),
    `id part "${idPart}" of ${fileName} must begin reduced assetId "${reducedId(assetId)}"`,
  ).toBe(true)
  expect(Buffer.compare(fs.readFileSync(path.join(folder, 'assets', fileName)), expectedBytes)).toBe(0)
  return fileName
}

async function withVaultBrowser(
  browser: Browser,
  opts: VaultProcessOptions,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page; errors: string[] }) => Promise<void>,
): Promise<void> {
  const vault = await startVaultProcess(opts)
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await ownBoardsOnly(context)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await run({ vault, context, page, errors })
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

async function openVaultPage(page: Page, url: string): Promise<void> {
  await page.goto(url)
  await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
}

async function renameBoardTitle(page: Page, title: string): Promise<void> {
  const input = page.getByRole('textbox', { name: 'Board title', exact: true })
  await input.fill(title)
  await input.press('Enter')
}

async function addTextAt(page: Page, sceneX: number, sceneY: number, text: string): Promise<void> {
  const at = await sceneToPage(page, UNIT)
  const pt = at(sceneX, sceneY)
  await page.keyboard.press('t')
  await page.mouse.click(pt.x, pt.y)
  const editor = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
  await expect(editor).toBeVisible()
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
}

/** Dispatches an in-memory paste of an image File with exact bytes (never touches the OS clipboard). */
async function pasteImageBytes(page: Page, name: string, mimeType: string, bytes: Buffer): Promise<void> {
  await page.evaluate(
    ({ name, mimeType, base64 }) => {
      const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([raw], name, { type: mimeType }))
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    },
    { name, mimeType, base64: bytes.toString('base64') },
  )
}

/** Creates a genuine browser-decodable JPEG via offscreen canvas, pastes it under `name`, and returns its exact bytes. */
async function pasteGeneratedJpeg(page: Page, name: string): Promise<Buffer> {
  const base64 = await page.evaluate(async (fileName) => {
    const canvas = document.createElement('canvas')
    canvas.width = 120
    canvas.height = 80
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#c2410c'
    ctx.fillRect(0, 0, 120, 80)
    ctx.fillStyle = '#fef3c7'
    ctx.fillRect(20, 20, 80, 40)
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.9)
    })
    const buf = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (const byte of buf) binary += String.fromCharCode(byte)
    const dt = new DataTransfer()
    dt.items.add(new File([buf], fileName, { type: 'image/jpeg' }))
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    return btoa(binary)
  }, name)
  return Buffer.from(base64, 'base64')
}

/** Screen bounding box of a rendered scene object relative to `.canvas-host`. */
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

test.describe('vault in a real browser (Slice 2c)', () => {
  test('rules 6, 7, 11, 25 and Words on screen: empty vault opens empty, writes nothing until first edit, then saves board file named after title matching writeBoardFile', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Studio Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(banner(page)).toHaveCount(0)

      // Exact empty-board string from "Words on screen".
      await expect
        .poll(() => headerSaveFull(page))
        .toContain(`Nothing on this board yet. Changes save automatically to ${vault.folderName}.`)

      // Wait longer than the 500ms autosave debounce to confirm nothing is written before the first edit.
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      // First edit: name the board so the first saved file follows rule 11, then add two text items in order.
      await renameBoardTitle(page, 'Album review: Blonde')
      await waitVaultSaved(page, vault.folderName)

      await addTextAt(page, 160, 220, 'First note')
      await addTextAt(page, 460, 220, 'Second note')
      await waitVaultSaved(page, vault.folderName)

      await expect
        .poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0, { timeout: 10_000 })
        .toBe(2)

      const files = listVaultBoardFiles(vault.folder)
      expect(files).toEqual([boardFileName('Album review: Blonde', new Set())])

      const onDisk = readVaultBoard(vault.folder)!
      expect(onDisk.parsed.board.title).toBe('Album review: Blonde')
      expect(writeBoardFile(onDisk.parsed.board, onDisk.parsed.meta)).toBe(onDisk.text)
      const texts = onDisk.parsed.board.objects.filter((o): o is TextRecord => o.type === 'text')
      expect(texts.map((t) => t.text)).toEqual(['First note', 'Second note'])
      expect(errors).toEqual([])
    })
  })

  test('rule 27: reload preserves the board and view, while a new browser context opens the same board at the default view', async ({ browser }) => {
    test.setTimeout(60_000)
    const vault = await startVaultProcess({ folderName: 'View Default Vault' })
    let ctx1: BrowserContext | null = null
    let ctx2: BrowserContext | null = null
    try {
      ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      await ownBoardsOnly(ctx1)
      const page1 = await ctx1.newPage()
      await openVaultPage(page1, boardAddress(vault))
      await renameBoardTitle(page1, 'Reload board')
      await addTextAt(page1, 180, 220, 'Survives reload')
      await waitVaultSaved(page1, vault.folderName)
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)

      const saved = readVaultBoard(vault.folder)!
      const item = saved.parsed.board.objects[0] as TextRecord
      const defaultBox = await itemBoxRelativeToCanvas(page1, item.id)

      // Zoom in twice (100% -> 125% -> 156%) and pan away from the default view.
      await page1.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await page1.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await expect(page1.locator('.zoom-readout')).toHaveText('156%')
      await page1.keyboard.down('Space')
      await drag(page1, { x: 640, y: 400 }, { x: 780, y: 500 })
      await page1.keyboard.up('Space')

      // Reload in the same context: same board and remembered view.
      await page1.reload()
      await expect(page1.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page1, vault.folderName)
      await expect(page1.getByRole('textbox', { name: 'Board title', exact: true })).toHaveValue('Reload board')
      await expect(page1.locator(`.scene-layer [data-id="${item.id}"]`)).toContainText('Survives reload')
      await expect(page1.locator('.zoom-readout')).toHaveText('156%')

      await ctx1.close()
      ctx1 = null

      // New browser context (no stored view for this board): same board, default view (100%, pan 0,0).
      ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      await ownBoardsOnly(ctx2)
      const page2 = await ctx2.newPage()
      await openVaultPage(page2, boardAddress(vault))
      await waitVaultSaved(page2, vault.folderName)
      await expect(page2.getByRole('textbox', { name: 'Board title', exact: true })).toHaveValue('Reload board')
      await expect(page2.locator(`.scene-layer [data-id="${item.id}"]`)).toContainText('Survives reload')
      await expect(page2.locator('.zoom-readout')).toHaveText('100%')

      const reopenedBox = await itemBoxRelativeToCanvas(page2, item.id)
      expect(Math.abs(reopenedBox.x - defaultBox.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(reopenedBox.y - defaultBox.y)).toBeLessThanOrEqual(2)
    } finally {
      if (ctx1) await ctx1.close()
      if (ctx2) await ctx2.close()
      await vault.cleanup()
    }
  })

  test('rules 18, 26: panning and zooming leave the board file and history byte-unchanged, and reload in the same context restores the view', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Pan Zoom Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await addTextAt(page, 200, 220, 'Anchor card')
      await waitVaultSaved(page, vault.folderName)
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)

      const beforeBoard = readVaultBoard(vault.folder)!
      const beforeHistory = snapshotVaultHistory(vault.folder)
      const itemId = beforeBoard.parsed.board.objects[0]!.id
      const boxBefore = await itemBoxRelativeToCanvas(page, itemId)

      // Zoom in twice first, measure the zoomed card, then pan clearly on both axes so zoom and pan cannot cancel out.
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await expect(page.locator('.zoom-readout')).toHaveText('156%')
      const boxAfterZoom = await itemBoxRelativeToCanvas(page, itemId)
      expect(boxAfterZoom.width).toBeGreaterThan(boxBefore.width * 1.3)

      await page.keyboard.down('Space')
      await drag(page, { x: 640, y: 400 }, { x: 790, y: 495 })
      await page.keyboard.up('Space')

      const boxMoved = await itemBoxRelativeToCanvas(page, itemId)
      expect(Math.abs(boxMoved.x - boxAfterZoom.x)).toBeGreaterThan(100)
      expect(Math.abs(boxMoved.y - boxAfterZoom.y)).toBeGreaterThan(60)

      // Wait longer than the 500ms autosave debounce: view-only changes must write nothing.
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(Buffer.compare(fs.readFileSync(beforeBoard.filePath), beforeBoard.bytes)).toBe(0)
      expect(snapshotVaultHistory(vault.folder)).toBe(beforeHistory)

      // Reload in the same context: view returns to where it was left, still without writing.
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      await expect(page.locator('.zoom-readout')).toHaveText('156%')

      const boxAfterReload = await itemBoxRelativeToCanvas(page, itemId)
      expect(Math.abs(boxAfterReload.x - boxMoved.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(boxAfterReload.y - boxMoved.y)).toBeLessThanOrEqual(2)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(Buffer.compare(fs.readFileSync(beforeBoard.filePath), beforeBoard.bytes)).toBe(0)
      expect(snapshotVaultHistory(vault.folder)).toBe(beforeHistory)
      expect(errors).toEqual([])
    })
  })

  test('rules 12, 12a: dropped hero-ref.png, pasted image.png outside and inside a named frame, and pasted IMG_2041.JPG keep their exact names and bytes', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Images Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await renameBoardTitle(page, 'Moodboard')
      await waitVaultSaved(page, vault.folderName)

      // Draw a frame and name it "Hero".
      const at = await sceneToPage(page, UNIT)
      await page.keyboard.press('f')
      await drag(page, at(100, 120), at(460, 420))
      await expect(page.locator('.inspector-title')).toHaveText('Frame')
      const frameNameInput = page.getByLabel('Name', { exact: true })
      await frameNameInput.fill('Hero')
      await frameNameInput.press('Enter')
      await page.keyboard.press('Escape')

      await expect
        .poll(() => readVaultBoard(vault.folder)?.parsed.board.frames.find((f) => f.name === 'Hero')?.id ?? null)
        .not.toBeNull()
      const heroFrameId = readVaultBoard(vault.folder)!.parsed.board.frames.find((f) => f.name === 'Hero')!.id

      const seenAssetIds = new Set<string>()
      const waitForNextImage = async (expectedCount: number): Promise<ImageRecord> => {
        await expect
          .poll(
            () => readVaultBoard(vault.folder)?.parsed.board.objects.filter((o) => o.type === 'image').length ?? 0,
            { timeout: 15_000 },
          )
          .toBe(expectedCount)
        await waitVaultSaved(page, vault.folderName)
        const images = readVaultBoard(vault.folder)!.parsed.board.objects.filter((o): o is ImageRecord => o.type === 'image')
        const added = images.find((img) => !seenAssetIds.has(img.assetId))
        if (!added) throw new Error('Expected a newly saved image record in the board file')
        seenAssetIds.add(added.assetId)
        return added
      }

      // 1. Dropped hero-ref.png -> assets/hero-ref-<id>.png with exact bytes.
      const heroRefBytes = pngBuffer(120, 80, 1)
      await dropImage(page, 'hero-ref.png', heroRefBytes.toString('base64'), at(720, 200))
      const dropped = await waitForNextImage(1)
      expectStoredAssetFile(vault.folder, 'hero-ref', 'png', dropped.assetId, heroRefBytes)

      // 2. Pasted image.png on board "Moodboard" outside any frame -> assets/moodboard-<id>.png.
      await page.keyboard.press('Escape')
      const loosePoint = at(720, 440)
      await page.mouse.move(loosePoint.x, loosePoint.y)
      const loosePasteBytes = pngBuffer(100, 90, 2)
      await pasteImageBytes(page, 'image.png', 'image/png', loosePasteBytes)
      const loosePasted = await waitForNextImage(2)
      expect(loosePasted.frameId).toBeUndefined()
      expectStoredAssetFile(vault.folder, 'moodboard', 'png', loosePasted.assetId, loosePasteBytes)

      // 3. Pasted image.png inside frame "Hero" on "Moodboard" -> assets/moodboard-hero-<id>.png.
      await page.keyboard.press('Escape')
      const inHeroPoint = at(280, 270)
      await page.mouse.move(inHeroPoint.x, inHeroPoint.y)
      const heroPasteBytes = pngBuffer(90, 70, 3)
      await pasteImageBytes(page, 'image.png', 'image/png', heroPasteBytes)
      const inHeroPasted = await waitForNextImage(3)
      expect(inHeroPasted.frameId).toBe(heroFrameId)
      expectStoredAssetFile(vault.folder, 'moodboard-hero', 'png', inHeroPasted.assetId, heroPasteBytes)
      // Re-check `moodboard-` now that `moodboard-hero-` also exists in assets/.
      expectStoredAssetFile(vault.folder, 'moodboard', 'png', loosePasted.assetId, loosePasteBytes)

      // 4. Pasted file with its own name (IMG_2041.JPG) keeps its name -> assets/IMG_2041-<id>.jpg.
      await page.keyboard.press('Escape')
      const jpgPoint = at(720, 560)
      await page.mouse.move(jpgPoint.x, jpgPoint.y)
      const jpgBytes = await pasteGeneratedJpeg(page, 'IMG_2041.JPG')
      const jpgPasted = await waitForNextImage(4)
      expectStoredAssetFile(vault.folder, 'IMG_2041', 'jpg', jpgPasted.assetId, jpgBytes)
      expect(errors).toEqual([])
    })
  })

  test('rule 29 and Words on screen: stopping Yuriful shows unreachable status, stays editable, and saves both edits automatically when Yuriful is back', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultBrowser(browser, { folderName: 'Offline Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await addTextAt(page, 160, 180, 'Before stop')
      await waitVaultSaved(page, vault.folderName)

      // Mark the window and watch for any unexpected beforeunload: Yuriful coming back must not reload the tab.
      await page.evaluate(() => {
        ;(window as unknown as { __yurifulStayAlive?: string }).__yurifulStayAlive = 'same-page'
      })
      let sawUnexpectedBeforeUnload = false
      const dismissBeforeUnload = (dialog: Dialog) => {
        if (dialog.type() === 'beforeunload') sawUnexpectedBeforeUnload = true
        void dialog.dismiss()
      }
      page.on('dialog', dismissBeforeUnload)

      // Stop the server while the tab stays open.
      await vault.stop()

      // First edit while server is gone -> header reports unreachable, board stays editable (no read-only banner).
      await addTextAt(page, 160, 320, 'Edit one while offline')
      await expect(headerSaveStatus(page)).toContainText('Can’t reach Yuriful', { timeout: 15_000 })
      await expect.poll(() => headerSaveFull(page)).toContain(UNREACHABLE_HEADER_MESSAGE)
      await expect(banner(page)).toHaveCount(0)

      // Second edit while server is still gone must work cleanly in the tab.
      await addTextAt(page, 460, 320, 'Edit two while offline')
      await expect(page.locator('.scene-layer')).toContainText('Edit two while offline')

      // Start the server again on the same folder and port; do NOT click Retry.
      await vault.restart()

      // Automatic retry (2s, growing up to 30s) saves both edits and returns the header to Saved without reloading.
      await waitVaultSaved(page, vault.folderName, 40_000)

      const markerAfter = await page.evaluate(
        () => (window as unknown as { __yurifulStayAlive?: string }).__yurifulStayAlive,
      )
      expect(markerAfter, 'Yuriful coming back must not reload the page').toBe('same-page')
      expect(sawUnexpectedBeforeUnload, 'Yuriful coming back must not raise beforeunload').toBe(false)
      page.off('dialog', dismissBeforeUnload)

      const onDisk = readVaultBoard(vault.folder)!
      const texts = onDisk.parsed.board.objects.filter((o): o is TextRecord => o.type === 'text').map((t) => t.text)
      expect(texts).toEqual(['Before stop', 'Edit one while offline', 'Edit two while offline'])
      expect(errors).toEqual([])
    })
  })

  test('rule 29: Retry saves at once when Yuriful is back, and leaving while unreachable raises beforeunload', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultBrowser(browser, { folderName: 'Retry Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await addTextAt(page, 160, 180, 'Initial note')
      await waitVaultSaved(page, vault.folderName)

      // Mark the window and watch for any unexpected beforeunload up through clicking Retry.
      await page.evaluate(() => {
        ;(window as unknown as { __yurifulStayAlive?: string }).__yurifulStayAlive = 'same-page'
      })
      let sawUnexpectedBeforeUnload = false
      const dismissBeforeUnload = (dialog: Dialog) => {
        if (dialog.type() === 'beforeunload') sawUnexpectedBeforeUnload = true
        void dialog.dismiss()
      }
      page.on('dialog', dismissBeforeUnload)

      await vault.stop()
      await renameBoardTitle(page, 'Saved via Retry')
      await expect(headerSaveStatus(page)).toContainText('Can’t reach Yuriful', { timeout: 15_000 })
      const retry = page.getByRole('button', { name: 'Retry' })
      await expect(retry).toBeVisible()

      await vault.restart()
      await retry.click()
      await waitVaultSaved(page, vault.folderName, 5_000)
      const markerAfter = await page.evaluate(
        () => (window as unknown as { __yurifulStayAlive?: string }).__yurifulStayAlive,
      )
      expect(markerAfter, 'Yuriful coming back and clicking Retry must not reload the page').toBe('same-page')
      expect(sawUnexpectedBeforeUnload, 'Yuriful coming back and clicking Retry must not raise beforeunload').toBe(false)
      page.off('dialog', dismissBeforeUnload)

      expect(readVaultBoard(vault.folder)!.parsed.board.title).toBe('Saved via Retry')

      // Stopping again and making an unsaved edit raises the browser's leave warning on close (rule 29).
      await vault.stop()
      await renameBoardTitle(page, 'Unsaved while gone')
      await expect(headerSaveStatus(page)).toContainText('Can’t reach Yuriful', { timeout: 15_000 })

      let sawBeforeUnload = false
      page.on('dialog', (dialog) => {
        if (dialog.type() === 'beforeunload') sawBeforeUnload = true
        void dialog.accept()
      })
      await page.close({ runBeforeUnload: true })
      await expect.poll(() => sawBeforeUnload, { timeout: 5_000 }).toBe(true)
      expect(errors).toEqual([])
    })
  })

  test('point 8 and Words on screen: no answer from GET /api/vault at startup opens read-only without showing a board from browser storage', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'No Answer Vault' }, async ({ vault, page, errors }) => {
      // Seed an older board directly into IndexedDB at this vault's origin via a blank page so
      // we can prove point 8 never falls back to browser storage when GET /api/vault gets no answer.
      await page.route('**/__blank', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>blank</title>' }),
      )
      await page.goto(`${vault.url}/__blank`)
      await page.evaluate(
        () =>
          new Promise<void>((resolve, reject) => {
            const open = indexedDB.open('yuriful', 1)
            open.onupgradeneeded = () => {
              if (!open.result.objectStoreNames.contains('boards')) open.result.createObjectStore('boards', { keyPath: 'id' })
              if (!open.result.objectStoreNames.contains('assets')) open.result.createObjectStore('assets', { keyPath: 'id' })
            }
            open.onerror = () => reject(open.error)
            open.onsuccess = () => {
              const db = open.result
              const tx = db.transaction(['boards'], 'readwrite')
              tx.objectStore('boards').put({
                id: 'current',
                rev: 'browser-sentinel',
                updatedAt: 1,
                doc: {
                  version: 1,
                  title: 'Browser Only Sentinel',
                  objects: [
                    { type: 'text', id: 'idb-1', left: 100, top: 100, angle: 0, text: 'Must never appear', fontSize: 24, width: 240 },
                  ],
                  viewport: { zoom: 1, panX: 0, panY: 0 },
                },
              })
              tx.oncomplete = () => {
                db.close()
                resolve()
              }
              tx.onerror = () => reject(tx.error)
            }
          }),
      )

      // Abort GET /api/vault to simulate the server stopping between serving the page and answering /api/vault.
      await page.route('**/api/vault', (route) => route.abort('connectionrefused'))
      await page.goto(`${vault.url}/`)

      await expect(banner(page)).toBeVisible({ timeout: APP_READY_MS })
      await expect(banner(page)).toContainText('Read-only')
      await expect(banner(page)).toContainText(STARTUP_UNREACHABLE_MESSAGE)
      await expect(headerSaveStatus(page)).toContainText('Not saving')

      // Neither the browser-storage board nor any vault board is shown or written.
      await expect(page.getByRole('textbox', { name: 'Board title', exact: true })).not.toHaveValue('Browser Only Sentinel')
      await expect(page.locator('.scene-layer [data-id]')).toHaveCount(0)
      await expect(page.locator('.scene-layer')).not.toContainText('Must never appear')
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(errors).toEqual([])
    })
  })

  test('rule 17 and Words on screen (Windows): a board file held open by another program fails with Couldn’t save and detail, writes nothing, and Retry saves after release', async ({ browser }) => {
    test.skip(process.platform !== 'win32', 'Windows-only: POSIX allows renaming over an open file (rule 17)')
    test.setTimeout(60_000)

    await withVaultBrowser(browser, { folderName: 'Held File Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await addTextAt(page, 160, 180, 'Before hold')
      await waitVaultSaved(page, vault.folderName)
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)

      const before = readVaultBoard(vault.folder)!
      let release: (() => Promise<void>) | undefined = holdFile(before.filePath)
      try {
        await addTextAt(page, 160, 340, 'Edited during hold')

        // Server retries up to 2s before reporting busy (rule 17).
        await expect(headerSaveStatus(page)).toContainText('Couldn’t save', { timeout: 15_000 })
        await expect
          .poll(() => headerSaveFull(page))
          .toContain(`${before.fileName} is open in another program. Close it there, then Retry.`)
        const retry = page.getByRole('button', { name: 'Retry' })
        await expect(retry).toBeVisible()
        await expect(banner(page)).toHaveCount(0)
        expect(Buffer.compare(fs.readFileSync(before.filePath), before.bytes)).toBe(0)

        await release()
        release = undefined

        await retry.click()
        await waitVaultSaved(page, vault.folderName)

        const after = readVaultBoard(vault.folder)!
        const texts = after.parsed.board.objects.filter((o): o is TextRecord => o.type === 'text').map((t) => t.text)
        expect(texts).toEqual(['Before hold', 'Edited during hold'])
        expect(errors).toEqual([])
      } finally {
        if (release) await release()
      }
    })
  })

  test('rule 35 and Words on screen: a board file changed outside Yuriful refuses the tab’s next edit, goes read-only without overwriting, and Reload loads the outside board', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Outside Edit Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await addTextAt(page, 160, 180, 'Original from tab')
      await waitVaultSaved(page, vault.folderName)
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)

      const before = readVaultBoard(vault.folder)!
      const outsideBoard: BoardState = {
        title: 'Changed Outside',
        frames: [],
        objects: [
          { type: 'text', id: 'outside-1', left: 160, top: 200, angle: 0, text: 'Written outside Yuriful', fontSize: 24, width: 320 },
        ],
      }
      const outsideText = writeBoardFile(outsideBoard, { id: before.parsed.meta.id, savedBy: before.parsed.meta.savedBy })
      if (!outsideText) throw new Error('writeBoardFile failed for outsideBoard')
      fs.writeFileSync(before.filePath, outsideText, 'utf8')
      const outsideBytes = fs.readFileSync(before.filePath)

      // Next edit in the open tab must be refused and turn the tab read-only.
      await addTextAt(page, 460, 320, 'Stale edit in tab')
      await expect(banner(page)).toBeVisible({ timeout: 15_000 })
      await expect(banner(page)).toContainText('Read-only')
      await expect(banner(page)).toContainText(OUTSIDE_CHANGE_MESSAGE)
      await expect(headerSaveStatus(page)).toContainText('Not saving')

      // Wait past debounce to confirm the outside version on disk was never overwritten.
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(Buffer.compare(fs.readFileSync(before.filePath), outsideBytes)).toBe(0)

      // Reload loads the outside version and becomes editable again.
      await banner(page).getByRole('button', { name: 'Reload' }).click()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      await expect(banner(page)).toHaveCount(0)
      await expect(page.getByRole('textbox', { name: 'Board title', exact: true })).toHaveValue('Changed Outside')
      await expect(page.locator('.scene-layer')).toContainText('Written outside Yuriful')
      await expect(page.locator('.scene-layer')).not.toContainText('Stale edit in tab')
      expect(errors).toEqual([])
    })
  })

  test('rule 34: two tabs on one vault board — the second tab’s stale edit goes read-only naming another tab (not outside Yuriful) and never overwrites', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Two Tabs Vault' }, async ({ vault, context, page: first, errors }) => {
      await openVaultPage(first, boardAddress(vault))
      await addTextAt(first, 160, 180, 'Initial shared note')
      await waitVaultSaved(first, vault.folderName)
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)

      const second = await context.newPage()
      const secondErrors: string[] = []
      second.on('pageerror', (e) => secondErrors.push(e.message))
      await openVaultPage(second, boardAddress(vault))
      await waitVaultSaved(second, vault.folderName)

      // First tab edits and saves.
      await first.bringToFront()
      await addTextAt(first, 460, 180, 'Saved by first tab')
      await waitVaultSaved(first, vault.folderName)
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(2)
      const afterFirst = readVaultBoard(vault.folder)!

      // Second tab makes a stale edit: refused with today's "another tab" wording, not "outside Yuriful".
      await second.bringToFront()
      await addTextAt(second, 160, 360, 'Stale edit from second tab')
      await expect(banner(second)).toBeVisible({ timeout: 15_000 })
      await expect(banner(second)).toContainText('Read-only')
      await expect(banner(second)).toContainText(OTHER_TAB_CONFLICT_MESSAGE)
      await expect(banner(second)).not.toContainText('outside Yuriful')
      await expect(headerSaveStatus(second)).toContainText('Not saving')

      // File on disk still matches the first tab's saved board byte for byte.
      await second.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(Buffer.compare(fs.readFileSync(afterFirst.filePath), afterFirst.bytes)).toBe(0)

      // Reloading the second tab shows the first tab's work.
      await banner(second).getByRole('button', { name: 'Reload' }).click()
      await expect(second.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(second, vault.folderName)
      await expect(banner(second)).toHaveCount(0)
      await expect(second.locator('.scene-layer')).toContainText('Saved by first tab')
      expect([...errors, ...secondErrors]).toEqual([])
    })
  })

  test('rule 36 (a): closing the tab well after the half-second save delay persists the edit to the board file', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Close After Delay Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await addTextAt(page, 160, 180, 'Seeded item')
      await waitVaultSaved(page, vault.folderName)

      await renameBoardTitle(page, 'Closed after half second')
      // Wait well past the 500ms autosave debounce before closing.
      await page.waitForTimeout(1_000)
      page.on('dialog', (d) => void d.accept())
      await page.close({ runBeforeUnload: true })

      await expect
        .poll(() => readVaultBoard(vault.folder)?.parsed.board.title ?? null, { timeout: 5_000 })
        .toBe('Closed after half second')
      expect(errors).toEqual([])
    })
  })

  test('rule 36 (b): closing the tab inside the half-second window on a small board either writes the edit within two seconds or raises beforeunload (never neither)', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Fast Close Small Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      await addTextAt(page, 160, 180, 'Small initial note')
      await waitVaultSaved(page, vault.folderName)

      let sawBeforeUnload = false
      page.on('dialog', (dialog) => {
        if (dialog.type() === 'beforeunload') sawBeforeUnload = true
        void dialog.accept()
      })

      // Edit and close immediately (well inside the 500ms debounce window).
      const titleInput = page.getByRole('textbox', { name: 'Board title', exact: true })
      await titleInput.fill('Fast close small edit')
      await titleInput.press('Enter')
      await page.close({ runBeforeUnload: true })

      // Per "Settled while 2c's tests were written" (Closing straight after an edit, rule 36):
      // never lose the edit silently, and with the leave warning accepted it reaches disk within 2s.
      const deadline = Date.now() + 2_000
      let savedOnDisk = false
      while (Date.now() < deadline) {
        const board = readVaultBoard(vault.folder)
        if (board?.parsed.board.title === 'Fast close small edit') {
          savedOnDisk = true
          break
        }
        await new Promise((r) => setTimeout(r, 50))
      }
      expect(
        savedOnDisk || sawBeforeUnload,
        'closing inside 500ms must either deliver the edit within 2s or raise beforeunload (never neither)',
      ).toBe(true)
      expect(
        savedOnDisk,
        'with the leave warning accepted, the edit must reach the board file within two seconds (rule 36)',
      ).toBe(true)
      expect(errors).toEqual([])
    })
  })

  test('rule 36 (b): closing the tab inside the half-second window on a 400-item board (>64 KB) either writes the edit within two seconds or raises beforeunload (never neither)', async ({ browser }) => {
    test.setTimeout(90_000)

    const objects: TextRecord[] = Array.from({ length: 400 }, (_, i) => ({
      type: 'text',
      id: `item-${String(i).padStart(3, '0')}`,
      left: (i % 20) * 260,
      top: Math.floor(i / 20) * 140,
      angle: 0,
      text: `Reference card ${i + 1}: listening notes, sleeve typography, colour palette and paper stock details for spread ${Math.floor(i / 10) + 1}.`,
      fontSize: 16,
      width: 220,
    }))
    const largeBoard: BoardState = { title: 'Large Reference Board', frames: [], objects }
    const seedText = writeBoardFile(largeBoard, { id: 'large-board-36', savedBy: 'test-seed' })
    if (!seedText) throw new Error('Failed to serialize 400-item board')
    // Must exceed the browser's 64 KB keepalive/unload payload cap (measurement M1).
    expect(Buffer.byteLength(seedText, 'utf8')).toBeGreaterThan(65_536)
    expect(readBoardFile(seedText).ok).toBe(true)

    await withVaultBrowser(
      browser,
      {
        folderName: 'Fast Close Large Vault',
        seedBoardFile: { fileName: 'Large Reference Board.board.jsonl', text: seedText },
      },
      async ({ vault, page, errors }) => {
        await page.goto(boardAddress(vault))
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: 30_000 })
        await waitVaultSaved(page, vault.folderName, 30_000)

        let sawBeforeUnload = false
        page.on('dialog', (dialog) => {
          if (dialog.type() === 'beforeunload') sawBeforeUnload = true
          void dialog.accept()
        })

        // Edit and close immediately (well inside the 500ms debounce window).
        const titleInput = page.getByRole('textbox', { name: 'Board title', exact: true })
        await titleInput.fill('Fast close large edit')
        await titleInput.press('Enter')
        await page.close({ runBeforeUnload: true })

        const deadline = Date.now() + 2_000
        let savedOnDisk = false
        while (Date.now() < deadline) {
          const board = readVaultBoard(vault.folder)
          if (board?.parsed.board.title === 'Fast close large edit') {
            savedOnDisk = true
            break
          }
          await new Promise((r) => setTimeout(r, 50))
        }
        expect(
          savedOnDisk || sawBeforeUnload,
          'closing a 400-item board inside 500ms must either deliver the edit within 2s or raise beforeunload (never neither)',
        ).toBe(true)
        expect(
          savedOnDisk,
          'with the leave warning accepted, the 400-item board edit must reach the board file within two seconds (rule 36)',
        ).toBe(true)
        expect(errors).toEqual([])
      },
    )
  })

  test('rule N2: a dropped "Train window.png" is listed in Layers under that name before and after a reload, never with its id', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Names Vault' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, boardAddress(vault))
      const at = await sceneToPage(page, UNIT)
      const bytes = pngBuffer(120, 80, 4)
      await dropImage(page, 'Train window.png', bytes.toString('base64'), at(400, 300))
      await expect
        .poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.filter((o) => o.type === 'image').length ?? 0, { timeout: 15_000 })
        .toBe(1)
      await waitVaultSaved(page, vault.folderName)
      const image = readVaultBoard(vault.folder)!.parsed.board.objects.find((o): o is ImageRecord => o.type === 'image')!
      const file = expectStoredAssetFile(vault.folder, 'Train window', 'png', image.assetId, bytes)
      const label = page.getByRole('listbox', { name: 'Layers', exact: true }).locator(`[data-layer-id="${image.id}"] .layer-label`)
      await expect(label).toHaveText('Train window.png')

      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      await expect(label).toHaveText('Train window.png')
      await expect(page.locator('.layers-list')).not.toContainText(reducedId(image.assetId))
      // Nothing was written again for it.
      expect(listVaultAssets(vault.folder)).toEqual([file])
      expect(errors).toEqual([])
    })
  })
})

test.describe('started the old way (point 7)', () => {
  test('point 7: the plain dev server still saves to browser storage with "Saved on this device"', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    await page.goto('/')
    await expect(page.locator('.empty-state')).toBeVisible({ timeout: APP_READY_MS })
    await expect
      .poll(() => headerSaveFull(page))
      .toContain('Nothing on this board yet. Changes save automatically on this device.')

    await addTextAt(page, 160, 220, 'Still in browser storage')
    await expect(status(page)).toContainText('Saved on this device')

    const doc = await storedDoc(page)
    expect(doc.objects.some((o) => o.type === 'text' && o.text === 'Still in browser storage')).toBe(true)
    expect(errors).toEqual([])
  })
})
