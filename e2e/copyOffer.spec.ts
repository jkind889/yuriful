/**
 * Real-browser tests for Slice 2f ("A browser that has already copied its board offers the copy
 * instead of making it"): rules O1 to O10, the table of worked examples (in order), and rule 31.
 *
 * Every test uses its own temporary vault folder, free port (never 5173 or `E2E_PORT`), and
 * isolated browser context. Tests in this file run one after another (`mode: 'default'`).
 */
import { expect, test, withWarmedContext } from './fixtures.ts'
import type { Browser, BrowserContext, Page, Route } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { applyOps } from '../src/model/ops.ts'
import { expandOps } from '../src/model/opsCompact.ts'
import { boardFileName, imageFileName } from '../src/model/vaultNames.ts'
import {
  APP_READY_MS,
  AUTOSAVE_QUIET_MS,
  dbVersion,
  drag,
  dropImage,
  pngBuffer,
  sceneToPage,
  seedRaw,
  snapshotIdb,
  status,
  undoButton,
} from './helpers.ts'
import type { SeedAsset } from './helpers.ts'
import {
  COMPLETE_ASSETS,
  COMPLETE_VIEW,
  EMPTY_BOARD,
  ORPHAN_ASSET,
  boardStateOf,
  completeBoard,
  hasYurifulDatabase,
  openBlankAt,
  rawIdbRow,
  readRawCopiedMark,
  readVaultHistoryRawLines,
  seedVaultFixture,
  sha256Hex,
  snapshotVaultTree,
  startPlainAppServer,
  watchToasts,
  writeRawCopiedMark,
} from './firstCopyHelpers.ts'
import type { PlainDevServer } from './firstCopyHelpers.ts'
import {
  headerSaveFull,
  headerSaveStatus,
  listVaultAssets,
  withCompanions,
  listVaultBoardFiles,
  ownBoardsOnly,
  readVaultBoard,
  startVaultProcess,
  waitVaultSaved,
  openBoardAddress,
} from './vaultProcess.ts'
import type { VaultProcess, VaultProcessOptions } from './vaultProcess.ts'

// Exact strings from the plan (O3, O4, O6, O10 / rule 33a) and `src/persistence/hydrate.ts`.
const MISSING_ONE_IMAGE_MSG =
  '1 saved image could not be loaded. The board is read-only so the original and its images stay exactly as stored.'
const copyNotice = (folder: string) => `Your board was copied to ${folder}. The copy in this browser is unchanged.`
const copyOfferFailed = (folder: string, reason: string) => `Your board could not be copied to ${folder}: ${reason}.`
const movedToVaultMsg = (folder: string) =>
  `This board now lives in your vault ${folder}. Start Yuriful on that folder to work on it.`

// "Moodboard" was copied to `Yuriful` on 3 December (of this computer's current local year).
const DEC_3_THIS_YEAR = new Date(new Date().getFullYear(), 11, 3, 12, 0, 0).getTime()
const PRIOR_MARK = { folder: 'Yuriful', at: DEC_3_THIS_YEAR }
const PRIOR_MARK_RAW = JSON.stringify(PRIOR_MARK)
const PRIOR_OFFER_SENTENCE = 'This browser’s board was copied to Yuriful on 3 December.'

const UNIT = { zoom: 1, panX: 0, panY: 0 }

const strip = (page: Page) => page.getByTestId('copy-offer')
const copyButton = (page: Page) => strip(page).getByRole('button', { name: 'Copy it here too', exact: true })
const closeButton = (page: Page) => strip(page).getByRole('button', { name: 'Close', exact: true })
const banner = (page: Page) => page.getByTestId('readonly-banner')
const bannerMessage = (page: Page) => banner(page).locator('span')
const titleInput = (page: Page) => page.getByRole('textbox', { name: 'Board title', exact: true })

async function withVaultContext(
  browser: Browser,
  opts: VaultProcessOptions,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page; errors: string[] }) => Promise<void>,
): Promise<void> {
  const vault = await startVaultProcess(opts)
  try {
    await withWarmedContext(browser, async (context) => {
      await ownBoardsOnly(context)
      const page = await context.newPage()
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await run({ vault, context, page, errors })
    })
  } finally {
    await vault.cleanup()
  }
}

async function seedMoodboardWithMark(
  page: Page,
  origin: string,
  title = 'Moodboard',
): Promise<{
  doc: Record<string, unknown>
  assets: readonly SeedAsset[]
  assetBuffers: Record<string, Buffer>
  expectedBoard: ReturnType<typeof boardStateOf>
  idbBefore: Awaited<ReturnType<typeof snapshotIdb>>
  versionBefore: number
  rowBefore: Awaited<ReturnType<typeof rawIdbRow>>
}> {
  const { doc, assets, assetBuffers } = completeBoard(title)
  const expectedBoard = boardStateOf(doc)
  await openBlankAt(page, origin)
  // Include an unreferenced asset so every copy test also proves rule 31 (never pruned) and O4 (only used images copied).
  await seedRaw(page, 4, doc, [...assets, ORPHAN_ASSET])
  await writeRawCopiedMark(page, PRIOR_MARK_RAW)
  const idbBefore = await snapshotIdb(page)
  const versionBefore = await dbVersion(page)
  const rowBefore = await rawIdbRow(page)
  return { doc, assets, assetBuffers, expectedBoard, idbBefore, versionBefore, rowBefore }
}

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

async function expectCopiedMark(page: Page, expectedFolder: string, minAt?: number): Promise<{ folder: string; at: number }> {
  const raw = await readRawCopiedMark(page)
  expect(raw, 'expected yuriful.copied.v1 mark in localStorage').not.toBeNull()
  const parsed = JSON.parse(raw!) as Record<string, unknown>
  expect(parsed.folder).toBe(expectedFolder)
  expect(typeof parsed.at).toBe('number')
  expect(Number.isFinite(parsed.at)).toBe(true)
  if (minAt !== undefined) expect(parsed.at as number).toBeGreaterThanOrEqual(minAt)
  return { folder: parsed.folder as string, at: parsed.at as number }
}

function expectSingleImportHistory(folder: string, boardFileBytes: Buffer, expectedBoard: ReturnType<typeof boardStateOf>): void {
  const history = readVaultHistoryRawLines(folder)
  expect(history).toHaveLength(1)
  const line = history[0]!
  expect(line.v).toBe(1)
  expect(line.author).toEqual({ kind: 'yuriful', why: 'import' })
  expect(line.base).toBeNull()
  expect(line.rev).toBe(sha256Hex(boardFileBytes))
  expect(typeof line.at).toBe('number')
  expect(Number.isFinite(line.at)).toBe(true)
  expect(Array.isArray(line.ops)).toBe(true)
  expect(line.ops.length).toBeGreaterThan(0)
  const replayed = applyOps(EMPTY_BOARD, expandOps(line.ops, EMPTY_BOARD))
  expect(replayed).toEqual(expectedBoard)
}

function expectCopiedFolder(
  folder: string,
  title: string,
  expectedBoard: ReturnType<typeof boardStateOf>,
  assets: readonly SeedAsset[],
  assetBuffers: Record<string, Buffer>,
): void {
  expect(listVaultBoardFiles(folder)).toEqual([boardFileName(title, new Set())])
  const onDisk = readVaultBoard(folder)!
  expect(onDisk).not.toBeNull()
  expect(onDisk.parsed.board).toEqual(expectedBoard)
  expect(onDisk.text).not.toContain('viewport')
  expect(writeBoardFile(onDisk.parsed.board, onDisk.parsed.meta)).toBe(onDisk.text)

  const expectedAssetFiles = assets
    .map((a) => imageFileName({ id: a.id, name: a.name, type: 'image/png' }))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  expect(listVaultAssets(folder)).toEqual(withCompanions(expectedAssetFiles))
  for (const a of assets) {
    const fileName = imageFileName({ id: a.id, name: a.name, type: 'image/png' })
    expect(Buffer.compare(fs.readFileSync(path.join(folder, 'assets', fileName)), assetBuffers[a.id]!)).toBe(0)
  }

  expectSingleImportHistory(folder, onDisk.bytes, expectedBoard)
}

async function expectBrowserStorageUnchanged(
  page: Page,
  idbBefore: Awaited<ReturnType<typeof snapshotIdb>>,
  versionBefore: number,
  rowBefore: Awaited<ReturnType<typeof rawIdbRow>>,
): Promise<void> {
  expect(await snapshotIdb(page)).toEqual(idbBefore)
  expect(await dbVersion(page)).toBe(versionBefore)
  expect(await rawIdbRow(page)).toEqual(rowBefore)
}

async function expectOfferStripVisible(page: Page): Promise<void> {
  await expect(strip(page)).toBeVisible({ timeout: APP_READY_MS })
  await expect(strip(page)).toHaveAttribute('role', 'status')
  await expect(strip(page)).toContainText(PRIOR_OFFER_SENTENCE)
  await expect(copyButton(page)).toBeVisible()
  await expect(copyButton(page)).toBeEnabled()
  await expect(closeButton(page)).toBeVisible()
  await expect(closeButton(page)).toBeEnabled()
}

test.describe('copy offer (Slice 2f: rules O1 to O10)', () => {
  // ---- Worked examples table, in order ------------------------------------------------------

  test('table row 1 (rules O2, O3): Start on the new empty folder Album-review — shows an empty untitled board, the strip, and "Not saved yet"', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)
      const toasts = await watchToasts(page)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      await expect(banner(page)).toHaveCount(0)
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(titleInput(page)).toHaveValue('Untitled board')
      await expect(titleInput(page)).toBeEnabled()
      await expect(page.locator('.scene-layer')).not.toContainText('Front sleeve study')
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')
      await expect
        .poll(() => headerSaveFull(page))
        .toContain('Nothing on this board yet. Changes save automatically to Album-review.')

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(toasts.list()).toEqual([])
      expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('table row 2 (rule O4): Press "Copy it here too" — shows Moodboard as it was on 3 December, editable, "Saved to Album-review"', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { assets, assetBuffers, expectedBoard, idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)
      const toasts = await watchToasts(page)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      const beforeClick = Date.now()
      await copyButton(page).click()

      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, 'Album-review', 20_000)
      await expect(titleInput(page)).toHaveValue('Moodboard', { timeout: APP_READY_MS })
      await expect(titleInput(page)).toBeEnabled()
      await expect(strip(page)).toHaveCount(0)
      await expect(banner(page)).toHaveCount(0)

      // Notice shown once with exact words (O4).
      const expectedNotice = copyNotice('Album-review')
      await expect.poll(() => toasts.list(), { timeout: 15_000 }).toContain(expectedNotice)
      expect(toasts.list()).toEqual([expectedNotice])

      // View preserved (zoom and pan), appearance applied, and board items visible.
      await expect(page.locator('.zoom-readout')).toHaveText(`${Math.round(COMPLETE_VIEW.zoom * 100)}%`)
      const frontBox = await itemBoxRelativeToCanvas(page, 'img-front')
      expect(Math.abs(frontBox.x - (160 * COMPLETE_VIEW.zoom + COMPLETE_VIEW.panX))).toBeLessThanOrEqual(2)
      expect(Math.abs(frontBox.y - (120 * COMPLETE_VIEW.zoom + COMPLETE_VIEW.panY))).toBeLessThanOrEqual(2)
      await expect(page.locator('.workspace')).toHaveAttribute('data-board-pattern', 'grid')
      await expect(page.locator('.scene-layer')).toContainText('Front sleeve study')

      // Folder holds one board file, each used image once, and one history line by Yuriful.
      expectCopiedFolder(vault.folder, 'Moodboard', expectedBoard, assets, assetBuffers)

      // Mark now names Album-review and this time; browser storage is unchanged.
      await expectCopiedMark(page, 'Album-review', beforeClick - 1_000)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)

      // Reloading shows Moodboard with no strip, no notice, and no vault byte changed.
      const folderAfterCopy = snapshotVaultTree(vault.folder)
      toasts.clear()
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, 'Album-review')
      await expect(strip(page)).toHaveCount(0)
      await expect(titleInput(page)).toHaveValue('Moodboard')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(toasts.list()).toEqual([])
      expect(snapshotVaultTree(vault.folder)).toBe(folderAfterCopy)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('table row 3 (rule O9): Close the strip, then reload — shows the empty board and the strip again', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      await closeButton(page).click()
      await expect(strip(page)).toHaveCount(0)
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')

      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(titleInput(page)).toHaveValue('Untitled board')
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('table row 4 (rule O8): Drop one image, then look for the strip — gone because the folder has a board of its own', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      const at = await sceneToPage(page, UNIT)
      await dropImage(page, 'fresh-shot.png', pngBuffer(120, 90, 5).toString('base64'), at(400, 300))

      await expect(strip(page)).toHaveCount(0)
      await waitVaultSaved(page, 'Album-review')
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)
      expect(listVaultBoardFiles(vault.folder)).toHaveLength(1)
      expect(readVaultBoard(vault.folder)!.parsed.board.title).toBe('Untitled board')

      // Reload: the folder now has its own board, so the strip stays gone.
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, 'Album-review')
      await expect(strip(page)).toHaveCount(0)
      expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('table row 5 (rules O8, V1): Pan and zoom around the empty board — the strip is still there', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)

      await openBoardAddress(page, vault)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await expect(page.locator('.zoom-readout')).toHaveText('125%')

      const posBefore = await page.locator('.workspace').evaluate((el) => getComputedStyle(el).backgroundPosition)
      const at = await sceneToPage(page, UNIT)
      await page.keyboard.down('Space')
      await drag(page, at(180, 220), at(420, 380))
      await page.keyboard.up('Space')
      const posAfter = await page.locator('.workspace').evaluate((el) => getComputedStyle(el).backgroundPosition)
      expect(posAfter).not.toBe(posBefore)

      await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
      await expect(page.locator('.zoom-readout')).toHaveText('100%')

      await expectOfferStripVisible(page)
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('table row 6 (rule O6): Press the button while Yuriful is stopped — empty board stays, shows copy-failed notice, and the strip stays', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)
      const toasts = await watchToasts(page)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      await vault.stop()
      await copyButton(page).click()

      const expectedFailure = copyOfferFailed('Album-review', 'Can’t reach Yuriful')
      await expect.poll(() => toasts.list(), { timeout: 15_000 }).toContain(expectedFailure)

      // Empty board stays editable, no read-only banner, and the strip remains usable.
      await expect(banner(page)).toHaveCount(0)
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(titleInput(page)).toHaveValue('Untitled board')
      await expect(titleInput(page)).toBeEnabled()
      await expectOfferStripVisible(page)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('table row 7 (rules O3, O6): Press the button when the browser’s board has a missing image — empty board stays with that board’s usual sentence and nothing is copied', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const [first, second] = COMPLETE_ASSETS
      await openBlankAt(page, vault.url)
      // Board references two images, but only the first asset exists in IndexedDB.
      await seedRaw(
        page,
        2,
        {
          version: 2,
          title: 'Missing image board',
          frames: [],
          objects: [
            { type: 'image', id: 'img-ok', left: 120, top: 120, angle: 0, assetId: first!.id, scaleX: 1, scaleY: 1 },
            { type: 'image', id: 'img-missing', left: 360, top: 120, angle: 0, assetId: second!.id, scaleX: 1, scaleY: 1 },
            { type: 'text', id: 'txt-ok', left: 120, top: 300, angle: 0, text: 'Partial view note', fontSize: 20, width: 240 },
          ],
          viewport: UNIT,
        },
        [first!],
      )
      await writeRawCopiedMark(page, PRIOR_MARK_RAW)
      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)
      const rowBefore = await rawIdbRow(page)

      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      await copyButton(page).click()
      await expect.poll(() => toasts.list(), { timeout: 15_000 }).toContain(MISSING_ONE_IMAGE_MSG)

      // Empty board stays editable, no read-only banner, strip stays in place, nothing copied.
      await expect(banner(page)).toHaveCount(0)
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(titleInput(page)).toHaveValue('Untitled board')
      await expect(titleInput(page)).toBeEnabled()
      await expectOfferStripVisible(page)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('table row 8 (rule O7): Open Album-review in two tabs and press in both — one copy lands, the other tab opens that board, no second copy', async ({ browser }) => {
    test.setTimeout(90_000)
    const vault = await startVaultProcess({ folderName: 'Album-review' })
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    await ownBoardsOnly(context)

    let releaseBarrier!: () => void
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve
    })
    let barrierTimer: ReturnType<typeof setTimeout> | null = null
    try {
      const seeder = await context.newPage()
      const { assets, assetBuffers, expectedBoard, idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(seeder, vault.url)
      await seeder.close()

      const [tabA, tabB] = await Promise.all([context.newPage(), context.newPage()])
      const errors: string[] = []
      tabA.on('pageerror', (e) => errors.push(e.message))
      tabB.on('pageerror', (e) => errors.push(e.message))
      const [toastsA, toastsB] = await Promise.all([watchToasts(tabA), watchToasts(tabB)])

      await Promise.all([tabA.goto(vault.url), tabB.goto(vault.url)])
      await Promise.all([expectOfferStripVisible(tabA), expectOfferStripVisible(tabB)])

      // Hold the first save until the second tab’s save also arrives so both race at the server.
      let saveHits = 0
      barrierTimer = setTimeout(releaseBarrier, 15_000)
      const saveGate = async (route: Route) => {
        saveHits++
        if (saveHits === 1) {
          await barrier
        } else if (saveHits === 2) {
          if (barrierTimer) clearTimeout(barrierTimer)
          releaseBarrier()
        }
        await route.continue()
      }
      await context.route('**/api/boards/*/save', saveGate)

      await Promise.all([copyButton(tabA).click(), copyButton(tabB).click()])

      await Promise.all([
        waitVaultSaved(tabA, 'Album-review', 25_000),
        waitVaultSaved(tabB, 'Album-review', 25_000),
      ])
      await context.unroute('**/api/boards/*/save', saveGate)
      expect(saveHits).toBe(2)

      for (const tab of [tabA, tabB]) {
        await expect(strip(tab)).toHaveCount(0)
        await expect(banner(tab)).toHaveCount(0)
        await expect(titleInput(tab)).toHaveValue('Moodboard', { timeout: APP_READY_MS })
        await expect(titleInput(tab)).toBeEnabled()
        await expect(tab.locator('.scene-layer')).toContainText('Front sleeve study')
      }

      await tabA.waitForTimeout(AUTOSAVE_QUIET_MS)

      // Folder holds one board file, each used image once, and one history line by Yuriful.
      expectCopiedFolder(vault.folder, 'Moodboard', expectedBoard, assets, assetBuffers)

      // Exactly one tab showed the copy notice; the refused tab opened the board without a notice (O7).
      const expectedNotice = copyNotice('Album-review')
      const noticedTabs = [toastsA.list(), toastsB.list()].filter((list) => list.includes(expectedNotice))
      expect(noticedTabs).toHaveLength(1)

      await expectCopiedMark(tabA, 'Album-review')
      await expectBrowserStorageUnchanged(tabA, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    } finally {
      if (barrierTimer) clearTimeout(barrierTimer)
      releaseBarrier()
      try {
        await context.close()
      } finally {
        await vault.cleanup()
      }
    }
  })

  test('table row 9 (rule O10): Start on Yuriful again, which has its board — shows its board with no strip, as before', async ({ browser }) => {
    test.setTimeout(60_000)
    const fixture = seedVaultFixture('Yuriful Original')
    await withVaultContext(
      browser,
      {
        folderName: 'Yuriful',
        seedBoardFile: { fileName: fixture.fileName, text: fixture.text },
        seedAssets: fixture.assets,
      },
      async ({ vault, page, errors }) => {
        const { idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)
        const folderBefore = snapshotVaultTree(vault.folder)
        const toasts = await watchToasts(page)

        await openBoardAddress(page, vault)
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, 'Yuriful')
        await expect(strip(page)).toHaveCount(0)
        await expect(banner(page)).toHaveCount(0)
        await expect(titleInput(page)).toHaveValue('Yuriful Original')
        await expect(titleInput(page)).toBeEnabled()
        await expect(page.locator('.scene-layer')).toContainText('Already lives in the vault')
        await expect(page.locator('.scene-layer')).not.toContainText('Front sleeve study')

        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(snapshotVaultTree(vault.folder)).toBe(folderBefore)
        expect(toasts.list()).toEqual([])
        expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
        await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
        expect(errors).toEqual([])
      },
    )
  })

  test('table row 10 (rules O2, O3): Start on a new empty folder in another browser that never had a board — shows an empty board with no strip', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const toasts = await watchToasts(page)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(titleInput(page)).toHaveValue('Untitled board')
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')
      await expect(strip(page)).toHaveCount(0)
      await expect(banner(page)).toHaveCount(0)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(toasts.list()).toEqual([])
      expect(await readRawCopiedMark(page)).toBeNull()
      expect(await hasYurifulDatabase(page)).toBe(false)
      expect(errors).toEqual([])
    })
  })

  // ---- Additional rule checks: O5, O8, O9, O10 (plain app after second copy) ----------------

  test('rule O5: while the copy runs, "Copy it here too" cannot be pressed again and the board cannot be edited', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { assets, assetBuffers, expectedBoard, idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)
      const toasts = await watchToasts(page)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      let saveCount = 0
      let markSaveArrived!: () => void
      const saveArrived = new Promise<void>((resolve) => {
        markSaveArrived = resolve
      })
      let releaseSave!: () => void
      const saveGate = new Promise<void>((resolve) => {
        releaseSave = resolve
      })
      const holdSave = async (route: Route) => {
        saveCount++
        if (saveCount === 1) {
          markSaveArrived()
          await saveGate
        }
        await route.continue()
      }
      await page.route('**/api/boards/*/save', holdSave)

      try {
        await copyButton(page).click()
        await saveArrived

        // ASSUMED: While the copy runs (O5), the copy-offer strip remains rendered with its
        // "Copy it here too" button disabled, and the board title input (plus any visible toolbar
        // or empty-state editing controls) is disabled so the board cannot be edited.
        await expect(copyButton(page)).toBeDisabled()
        await expect(titleInput(page)).toBeDisabled()
        const toolbar = page.locator('.toolbar')
        if (await toolbar.isVisible()) {
          await expect(toolbar.getByRole('button', { name: 'Text' })).toBeDisabled()
          await expect(toolbar.getByRole('button', { name: 'Add image' })).toBeDisabled()
        }

        // Keyboard/canvas edit attempts while copying must have no effect and send no second save.
        await page.keyboard.press('t')
        await page.mouse.click(240, 260)
        await page.keyboard.type('must not edit during copy')
        await page.keyboard.press('Escape')
        await expect(page.locator('.scene-layer')).not.toContainText('must not edit during copy')
        expect(saveCount).toBe(1)

        releaseSave()

        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, 'Album-review', 20_000)
        // Unrouted only once the held save has been continued by its handler: unrouting at once let
        // Playwright pass the held request on itself, and the handler's own continue then threw.
        await page.unroute('**/api/boards/*/save', holdSave)
        await expect(titleInput(page)).toHaveValue('Moodboard', { timeout: APP_READY_MS })
        await expect(titleInput(page)).toBeEnabled()
        await expect(strip(page)).toHaveCount(0)
        await expect.poll(() => toasts.list(), { timeout: 15_000 }).toContain(copyNotice('Album-review'))
        expect(saveCount).toBe(1)

        expectCopiedFolder(vault.folder, 'Moodboard', expectedBoard, assets, assetBuffers)
        await expectCopiedMark(page, 'Album-review')
        await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
        expect(errors).toEqual([])
      } finally {
        releaseSave()
      }
    })
  })

  test('rule O8: after the first edit the strip is gone and stays gone after an undo; a pan or zoom does not remove it', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      // Pan and zoom do not remove the strip.
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await expect(page.locator('.zoom-readout')).toHaveText('125%')
      const at = await sceneToPage(page, { zoom: 1.25, panX: 0, panY: 0 })
      await page.keyboard.down('Space')
      await drag(page, at(160, 200), at(320, 320))
      await page.keyboard.up('Space')
      await expectOfferStripVisible(page)

      // First edit removes the strip.
      await page.keyboard.press('t')
      await page.mouse.click(240, 260)
      await page.keyboard.type('First note')
      await page.keyboard.press('Escape')
      await expect(strip(page)).toHaveCount(0)
      await expect(page.locator('.scene-layer')).toContainText('First note')
      await waitVaultSaved(page, 'Album-review')

      // Undo returns the board to empty, and the strip does not come back in this tab.
      await undoButton(page).click()
      await expect(page.locator('.scene-layer')).not.toContainText('First note')
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(strip(page)).toHaveCount(0)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      await expect(strip(page)).toHaveCount(0)

      // Reload: the folder already has a board file, so the strip stays gone.
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, 'Album-review')
      await expect(strip(page)).toHaveCount(0)

      expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('rule O9: closing the strip hides it for this tab across pan and zoom, and a reload brings it back only while the folder still has no board', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(page, vault.url)

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      // Close hides the strip for this tab, even across view changes.
      await closeButton(page).click()
      await expect(strip(page)).toHaveCount(0)
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await expect(page.locator('.zoom-readout')).toHaveText('125%')
      await expect(strip(page)).toHaveCount(0)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      // Reload while the folder still has no board brings the strip back.
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expectOfferStripVisible(page)

      // Close again, then save a board of its own: a reload afterwards no longer shows the strip.
      await closeButton(page).click()
      await expect(strip(page)).toHaveCount(0)
      await titleInput(page).fill('Own album notes')
      await titleInput(page).press('Enter')
      await waitVaultSaved(page, 'Album-review')

      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, 'Album-review')
      await expect(titleInput(page)).toHaveValue('Own album notes')
      await expect(strip(page)).toHaveCount(0)

      expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
      await expectBrowserStorageUnchanged(page, idbBefore, versionBefore, rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('rule O10: after copying into Album-review, stopping Yuriful and starting the plain app on the same port shows the read-only sentence naming Album-review', async ({ browser }) => {
    test.setTimeout(120_000)
    const vault = await startVaultProcess({ folderName: 'Album-review' })
    try {
      await withWarmedContext(browser, async (context) => {
        let devServer: PlainDevServer | null = null
        try {
          await ownBoardsOnly(context)
          const vaultPage = await context.newPage()
          const errors: string[] = []
          vaultPage.on('pageerror', (e) => errors.push(e.message))
          const { assets, assetBuffers, expectedBoard, idbBefore, versionBefore, rowBefore } = await seedMoodboardWithMark(vaultPage, vault.url)

          await vaultPage.goto(vault.url)
          await expect(vaultPage.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
          await expectOfferStripVisible(vaultPage)

          await copyButton(vaultPage).click()
          await expect(vaultPage.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
          await waitVaultSaved(vaultPage, 'Album-review', 20_000)
          await expect(titleInput(vaultPage)).toHaveValue('Moodboard', { timeout: APP_READY_MS })
          await expect(strip(vaultPage)).toHaveCount(0)

          // Verify the copied folder and updated mark before stopping Yuriful.
          expectCopiedFolder(vault.folder, 'Moodboard', expectedBoard, assets, assetBuffers)
          await expectCopiedMark(vaultPage, 'Album-review')
          await expectBrowserStorageUnchanged(vaultPage, idbBefore, versionBefore, rowBefore)
          await vaultPage.close()

          // Stop Yuriful and start the in-process plain app server on the exact same port.
          await vault.stop()
          devServer = await startPlainAppServer(vault.port)

          const devPage = await context.newPage()
          devPage.on('pageerror', (e) => errors.push(e.message))
          await devPage.goto(`${devServer.url}/`)
          await expect(devPage.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
          await expect(banner(devPage)).toBeVisible()
          await expect(bannerMessage(devPage)).toHaveText(movedToVaultMsg('Album-review'))
          await expect(status(devPage)).toContainText('Not saving')
          await expect(strip(devPage)).toHaveCount(0)

          // The browser's copy is shown read-only and stays unchanged even after edit attempts.
          await expect(titleInput(devPage)).toHaveValue('Moodboard')
          await expect(titleInput(devPage)).toBeDisabled()
          await expect(devPage.getByRole('button', { name: 'Text' })).toBeDisabled()
          await expect(devPage.getByRole('button', { name: 'Add image' })).toBeDisabled()
          await expect(devPage.locator('.scene-layer')).toContainText('Front sleeve study')

          await devPage.keyboard.press('t')
          await devPage.mouse.click(300, 300)
          await devPage.keyboard.type('must not save')
          await devPage.waitForTimeout(AUTOSAVE_QUIET_MS)

          await expectBrowserStorageUnchanged(devPage, idbBefore, versionBefore, rowBefore)
          expect(errors).toEqual([])
        } finally {
          await devServer?.stop()
        }
      })
    } finally {
      await vault.cleanup()
    }
  })

  test('rule O10: a second tab whose board load is held while the first tab copies opens the copied board with no strip', async ({ browser }) => {
    test.setTimeout(90_000)
    const vault = await startVaultProcess({ folderName: 'Album-review' })
    let releaseLoad!: () => void
    const loadHeld = new Promise<void>((resolve) => {
      releaseLoad = resolve
    })
    try {
      await withWarmedContext(browser, async (context) => {
        await ownBoardsOnly(context)
        const seeder = await context.newPage()
        await seedMoodboardWithMark(seeder, vault.url)
        await seeder.close()

        const [tabA, tabB] = await Promise.all([context.newPage(), context.newPage()])
        const errors: string[] = []
        tabA.on('pageerror', (e) => errors.push(e.message))
        tabB.on('pageerror', (e) => errors.push(e.message))

        // Hold the second tab's board load: it has already heard that the folder has no board.
        let held = false
        let reachedLoad!: () => void
        const loadReached = new Promise<void>((resolve) => {
          reachedLoad = resolve
        })
        // The tab hears it from the list as it starts (B40); its board load is the store's own list, the second.
        let lists = 0
        await tabB.route('**/api/boards', async (route: Route) => {
          if (!held && route.request().method() === 'GET' && ++lists === 2) {
            held = true
            reachedLoad()
            await loadHeld
          }
          await route.continue()
        })
        await tabB.goto(vault.url)
        await loadReached

        await tabA.goto(vault.url)
        await expectOfferStripVisible(tabA)
        await copyButton(tabA).click()
        await waitVaultSaved(tabA, 'Album-review', 20_000)
        await expect(titleInput(tabA)).toHaveValue('Moodboard', { timeout: APP_READY_MS })

        releaseLoad()
        await expect(tabB.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(tabB, 'Album-review', 20_000)
        await expect(titleInput(tabB)).toHaveValue('Moodboard')
        await expect(titleInput(tabB)).toBeEnabled()
        await expect(tabB.locator('.scene-layer')).toContainText('Front sleeve study')
        await expect(strip(tabB)).toHaveCount(0)
        await expect(banner(tabB)).toHaveCount(0)
        expect(errors).toEqual([])
      })
    } finally {
      releaseLoad()
      await vault.cleanup()
    }
  })

  test('rule O3: with a folder name of 160 characters and no space, the sentence wraps and both buttons stay inside the strip and the window at 1320 and 720 px', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      await seedMoodboardWithMark(page, vault.url)
      const longFolder = 'Moodboards_for_the_album_review_'.repeat(5) // 160 characters, no space or other break
      await writeRawCopiedMark(page, JSON.stringify({ folder: longFolder, at: DEC_3_THIS_YEAR }))

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(strip(page)).toContainText(longFolder)

      type Box = { x: number; y: number; width: number; height: number }
      for (const width of [1320, 720]) {
        await page.setViewportSize({ width, height: 800 })
        const boxOf = async (name: string, locator: ReturnType<typeof strip>): Promise<Box> => {
          const box = await locator.boundingBox()
          if (!box) throw new Error(`no box for ${name} at ${width} px`)
          return box
        }
        const inside = (name: string, box: Box, outer: Box) => {
          expect(box.x, `${name} starts inside at ${width} px`).toBeGreaterThanOrEqual(outer.x - 0.5)
          expect(box.y, `${name} starts inside at ${width} px`).toBeGreaterThanOrEqual(outer.y - 0.5)
          expect(box.x + box.width, `${name} ends inside at ${width} px`).toBeLessThanOrEqual(outer.x + outer.width + 0.5)
          expect(box.y + box.height, `${name} ends inside at ${width} px`).toBeLessThanOrEqual(outer.y + outer.height + 0.5)
        }
        const windowBox: Box = { x: 0, y: 0, width, height: 800 }
        const stripBox = await boxOf('the strip', strip(page))
        inside('the strip', stripBox, windowBox)
        for (const [name, locator] of [
          ['the sentence', strip(page).locator('span')],
          ['"Copy it here too"', copyButton(page)],
          ['"Close"', closeButton(page)],
        ] as const) {
          const box = await boxOf(name, locator)
          inside(`${name} (in the strip)`, box, stripBox)
          inside(`${name} (in the window)`, box, windowBox)
        }
      }
      expect(errors).toEqual([])
    })
  })
})
