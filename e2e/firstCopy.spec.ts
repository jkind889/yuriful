/**
 * Real-browser tests for Slice 2d ("The first copy"): rules 30 to 33a, the grid "The first copy
 * (rules 30 to 33)", "Words on screen", and "The first copy (2d), fixed here so tests can be
 * written from this document" (points 1 to 9).
 *
 * Every test uses its own temporary vault folder, free port (never 5173 or `E2E_PORT`), and
 * isolated browser context. Tests in this file run one after another (`mode: 'default'`).
 */
import { acquireWarmedContext, expect, test } from './fixtures.ts'
import type { Browser, BrowserContext, Page, Route } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { applyOps } from '../src/model/ops.ts'
import { expandOps } from '../src/model/opsCompact.ts'
import { boardFileName, imageFileName } from '../src/model/vaultNames.ts'
import {
  SELECT_ALL,
  APP_READY_MS,
  AUTOSAVE_QUIET_MS,
  dbVersion,
  drag,
  sceneToPage,
  seedMilestone1,
  seedRaw,
  snapshotIdb,
  status,
  storedDoc,
  tamperIdb,
  waitSaved,
} from './helpers.ts'
import {
  COMPLETE_ASSETS,
  COMPLETE_VIEW,
  EMPTY_BOARD,
  MILESTONE_1_ASSETS,
  ORPHAN_ASSET,
  boardStateOf,
  completeBoard,
  hasYurifulDatabase,
  holdIdb,
  milestone1Board,
  openBlankAt,
  rawIdbRow,
  readRawCopiedMark,
  readVaultHistoryRawLines,
  seedVaultFixture,
  sha256Hex,
  snapshotVaultTree,
  startPlainDevServer,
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

// Exact strings from `src/persistence/hydrate.ts` (today's browser-storage read-only reasons).
const UNREADABLE_MSG = 'The saved board could not be read. It is shown read-only so it cannot be overwritten.'
const NEWER_BUILD_MSG = 'This board was saved by a newer yuriful. It is read-only here so that nothing in it is lost.'
const MISSING_ONE_IMAGE_MSG =
  '1 saved image could not be loaded. The board is read-only so the original and its images stay exactly as stored.'
const STORAGE_BUSY_MSG =
  'Storage is held by another yuriful tab, so the board could not be loaded. Close other yuriful tabs, then reload this one.'

// Exact strings from "Words on screen" and "The first copy (2d)" (points 4, 6 and 8).
const copyNotice = (folder: string) => `Your board was copied to ${folder}. The copy in this browser is unchanged.`
const copyFailedPrefix = (folder: string) => `Your board could not be copied to ${folder}: `
const COPY_FAILED_SUFFIX = ' Nothing was changed. Reload to try again.'
const movedToVaultMsg = (folder: string) =>
  `This board now lives in your vault ${folder}. Start Yuriful on that folder to work on it.`

const PREFS_KEY = 'yuriful.prefs.v1'
const UNIT = { zoom: 1, panX: 0, panY: 0 }

const banner = (page: Page) => page.getByTestId('readonly-banner')
const bannerMessage = (page: Page) => banner(page).locator('span')
const titleInput = (page: Page) => page.getByRole('textbox', { name: 'Board title', exact: true })

async function withVaultContext(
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
    await run({ vault, context, page, errors })
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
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

async function expectCopiedMark(page: Page, expectedFolder: string): Promise<{ folder: string; at: number }> {
  const raw = await readRawCopiedMark(page)
  expect(raw, 'expected yuriful.copied.v1 mark in localStorage').not.toBeNull()
  const parsed = JSON.parse(raw!) as Record<string, unknown>
  expect(parsed.folder).toBe(expectedFolder)
  expect(typeof parsed.at).toBe('number')
  expect(Number.isFinite(parsed.at)).toBe(true)
  expect(parsed.at as number).toBeGreaterThan(0)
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

test.describe('the first copy (Slice 2d: rules 30 to 33a)', () => {
  test('browser holds nothing, empty vault (points 1, 2, 3): opens a new empty board, writes nothing, shows no notice or mark, and creates no browser database', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Fresh Empty Vault' }, async ({ vault, page, errors }) => {
      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(page.locator('.empty-state')).toBeVisible()
      await expect(banner(page)).toHaveCount(0)
      await expect
        .poll(() => headerSaveFull(page))
        .toContain(`Nothing on this board yet. Changes save automatically to ${vault.folderName}.`)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(toasts.list()).toEqual([])
      await expect(page.locator('.toast')).toHaveCount(0)
      expect(await readRawCopiedMark(page)).toBeNull()
      // Point 2: where the browser holds no Yuriful database, none is made.
      expect(await hasYurifulDatabase(page)).toBe(false)
      expect(errors).toEqual([])
    })
  })

  test('complete browser board, empty vault (rules 30, 31; points 2, 4, 8, 9): copies board, images, history and view; leaves browser storage byte-for-byte unchanged; reload copies nothing and shows no notice', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Studio Copy Vault' }, async ({ vault, page, errors }) => {
      const { doc, assets, assetBuffers } = completeBoard()
      const expectedBoard = boardStateOf(doc)

      await openBlankAt(page, vault.url)
      // Include an unreferenced asset in browser storage to prove rule 31 (never pruned) and point 4 (only used images copied).
      await seedRaw(page, 4, doc, [...assets, ORPHAN_ASSET])
      // Point 9: canvas preferences stay in browser localStorage and continue to apply.
      const customPrefs = JSON.stringify({ feedback: false, captionSnap: false })
      await page.evaluate(
        ({ key, value }) => window.localStorage.setItem(key, value),
        { key: PREFS_KEY, value: customPrefs },
      )

      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)
      const rowBefore = await rawIdbRow(page)
      expect(versionBefore).toBe(4)
      expect(Object.keys(idbBefore.assets).sort()).toEqual([...assets.map((a) => a.id), ORPHAN_ASSET.id].sort())

      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      await expect(banner(page)).toHaveCount(0)

      // Notice shown once with exact words (point 4 / Words on screen).
      const expectedNotice = copyNotice(vault.folderName)
      await expect.poll(() => toasts.list()).toContain(expectedNotice)
      expect(toasts.list()).toEqual([expectedNotice])

      // One board file named after the title (rule 11), equal to the browser's board in everything but the view.
      expect(listVaultBoardFiles(vault.folder)).toEqual([boardFileName('Album review: Blonde', new Set())])
      const onDisk = readVaultBoard(vault.folder)!
      expect(onDisk).not.toBeNull()
      expect(onDisk.parsed.board).toEqual(expectedBoard)
      expect(onDisk.text).not.toContain('viewport')
      expect(writeBoardFile(onDisk.parsed.board, onDisk.parsed.meta)).toBe(onDisk.text)

      // One file per used image, named by rule 12 (whole reduced id, safe name), exact bytes; orphan excluded.
      const expectedAssetFiles = assets
        .map((a) => imageFileName({ id: a.id, name: a.name, type: 'image/png' }))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      expect(listVaultAssets(vault.folder)).toEqual(withCompanions(expectedAssetFiles))
      for (const a of assets) {
        const fileName = imageFileName({ id: a.id, name: a.name, type: 'image/png' })
        expect(Buffer.compare(fs.readFileSync(path.join(vault.folder, 'assets', fileName)), assetBuffers[a.id]!)).toBe(0)
      }

      // Exactly one history line with author { kind: 'yuriful', why: 'import' } and base null.
      expectSingleImportHistory(vault.folder, onDisk.bytes, expectedBoard)

      // View preserved (zoom and pan) and appearance applied.
      await expect(page.locator('.zoom-readout')).toHaveText(`${Math.round(COMPLETE_VIEW.zoom * 100)}%`)
      const frontBox = await itemBoxRelativeToCanvas(page, 'img-front')
      expect(Math.abs(frontBox.x - (160 * COMPLETE_VIEW.zoom + COMPLETE_VIEW.panX))).toBeLessThanOrEqual(2)
      expect(Math.abs(frontBox.y - (120 * COMPLETE_VIEW.zoom + COMPLETE_VIEW.panY))).toBeLessThanOrEqual(2)
      await expect(page.locator('.workspace')).toHaveAttribute('data-board-pattern', 'grid')
      await expect(titleInput(page)).toHaveValue('Album review: Blonde')
      await expect(titleInput(page)).toBeEnabled()

      // Copied mark written (point 8) and canvas prefs untouched (point 9).
      await expectCopiedMark(page, vault.folderName)
      expect(await page.evaluate((k) => window.localStorage.getItem(k), PREFS_KEY)).toBe(customPrefs)

      // Rule 31 & point 2: browser's IndexedDB is byte for byte what it was (including orphan asset).
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(versionBefore)
      expect(await rawIdbRow(page)).toEqual(rowBefore)

      // Snapshot the whole vault folder, reload, and confirm no notice and no byte changed.
      const folderAfterCopy = snapshotVaultTree(vault.folder)
      toasts.clear()
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(toasts.list()).toEqual([])
      await expect(page.locator('.toast')).toHaveCount(0)
      expect(snapshotVaultTree(vault.folder)).toBe(folderAfterCopy)
      await expect(page.locator('.zoom-readout')).toHaveText(`${Math.round(COMPLETE_VIEW.zoom * 100)}%`)
      const frontAfterReload = await itemBoxRelativeToCanvas(page, 'img-front')
      expect(Math.abs(frontAfterReload.x - frontBox.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(frontAfterReload.y - frontBox.y)).toBeLessThanOrEqual(2)

      // Confirm the tab is genuinely editable and saves further edits to the vault without touching IndexedDB.
      await titleInput(page).fill('Edited in vault')
      await titleInput(page).press('Enter')
      await waitVaultSaved(page, vault.folderName)
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.title).toBe('Edited in vault')
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(versionBefore)
      expect(errors).toEqual([])
    })
  })

  test('rule N7: after the copy and after the reload that follows, Layers lists an image under the name it had in the browser (a name a file can hold in full)', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Names Copy Vault' }, async ({ vault, page, errors }) => {
      const { doc, assets } = completeBoard()
      const [front, back] = assets as [(typeof assets)[number], (typeof assets)[number]]
      expect(front.name).toBe('Front cover.png')
      expect(back.name).toBe('Back: detail?.png')
      await openBlankAt(page, vault.url)
      await seedRaw(page, 4, doc, assets)

      const label = (id: string) => page.getByRole('listbox', { name: 'Layers', exact: true }).locator(`[data-layer-id="${id}"] .layer-label`)
      const expectLabels = async (back: string) => {
        await expect(label('img-front')).toHaveText('Front cover.png')
        await expect(label('img-back')).toHaveText(back)
        for (const a of assets) await expect(page.locator('.layers-list')).not.toContainText(a.id.replace(/[^\p{L}\p{N}]/gu, ''))
      }

      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      // N7: what the copy writes is unchanged.
      expect(listVaultAssets(vault.folder)).toEqual(
        withCompanions(assets.map((a) => imageFileName({ id: a.id, name: a.name, type: 'image/png' }))),
      )
      // Right after the copy the tab still holds the browser's name for an image whose name a file cannot hold in full.
      await expectLabels(back.name)
      const folderAfterCopy = snapshotVaultTree(vault.folder)

      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      // Rule 12 unchanged (N3): after the reload, that name is in the file's form, without the id.
      await expectLabels('Back detail.png')
      expect(snapshotVaultTree(vault.folder)).toBe(folderAfterCopy)
      expect(errors).toEqual([])
    })
  })

  test('milestone 1 browser board, empty vault (rule 31, point 4): copies in the newest vault shape while keeping the browser database at version 1', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Milestone One Vault' }, async ({ vault, page, errors }) => {
      const { doc, assets, assetBuffers } = milestone1Board()
      const expectedBoard = boardStateOf(doc)

      await openBlankAt(page, vault.url)
      await seedMilestone1(page, doc, assets)

      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)
      const rowBefore = await rawIdbRow(page)
      expect(versionBefore).toBe(1)
      expect(rowBefore.keys).toEqual(['doc', 'id', 'updatedAt'])
      expect(rowBefore.rev).toBeUndefined()

      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      await expect(banner(page)).toHaveCount(0)
      await expect.poll(() => toasts.list()).toContain(copyNotice(vault.folderName))

      // Written in the newest vault board-file shape with all objects and images.
      expect(listVaultBoardFiles(vault.folder)).toEqual([boardFileName('Old album notes', new Set())])
      const onDisk = readVaultBoard(vault.folder)!
      expect(onDisk.parsed.board).toEqual(expectedBoard)
      expect(writeBoardFile(onDisk.parsed.board, onDisk.parsed.meta)).toBe(onDisk.text)
      expect(onDisk.text.split('\n')[0]).toContain('"format":1')

      const expectedAssetFiles = MILESTONE_1_ASSETS.map((a) =>
        imageFileName({ id: a.id, name: a.name, type: 'image/png' }),
      ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      expect(listVaultAssets(vault.folder)).toEqual(withCompanions(expectedAssetFiles))
      for (const a of MILESTONE_1_ASSETS) {
        const fileName = imageFileName({ id: a.id, name: a.name, type: 'image/png' })
        expect(Buffer.compare(fs.readFileSync(path.join(vault.folder, 'assets', fileName)), assetBuffers[a.id]!)).toBe(0)
      }

      expectSingleImportHistory(vault.folder, onDisk.bytes, expectedBoard)
      await expect(page.locator('.zoom-readout')).toHaveText('125%')
      await expectCopiedMark(page, vault.folderName)

      // Browser's database stays at version 1, without gaining a `rev` or changing any byte.
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(1)
      expect(await rawIdbRow(page)).toEqual(rowBefore)

      // Drawing a frame (which in browser mode promotes IDB to v2) saves to the vault and still leaves IDB at v1.
      const at = await sceneToPage(page, { zoom: 1.25, panX: 60, panY: 40 })
      await page.keyboard.press('f')
      await drag(page, at(50, 50), at(350, 260))
      await waitVaultSaved(page, vault.folderName)
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.frames.length ?? 0).toBe(1)
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(1)
      expect(await rawIdbRow(page)).toEqual(rowBefore)
      expect(errors).toEqual([])
    })
  })

  test('not copied — unreadable browser board (rule 32, point 5): shows today’s read-only sentence, leaves vault empty, writes no mark, leaves browser storage unchanged', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Unreadable Guard Vault' }, async ({ vault, page, errors }) => {
      await openBlankAt(page, vault.url)
      await seedRaw(page, 1, { version: 99, junk: true })
      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)

      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(banner(page)).toBeVisible()
      await expect(bannerMessage(page)).toHaveText(UNREADABLE_MSG)
      await expect(headerSaveStatus(page)).toContainText('Not saving')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(toasts.list()).toEqual([])
      expect(await readRawCopiedMark(page)).toBeNull()
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(versionBefore)
      expect(errors).toEqual([])
    })
  })

  test('not copied — browser board from a newer build (rule 32, point 5): shows today’s read-only sentence, leaves vault empty, writes no mark, leaves browser storage unchanged', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Newer Guard Vault' }, async ({ vault, page, errors }) => {
      await openBlankAt(page, vault.url)
      await seedRaw(page, 6, {
        version: 1,
        title: 'From the future',
        objects: [{ type: 'text', id: 'f-txt', left: 100, top: 100, angle: 0, text: 'Future note', fontSize: 20, width: 200 }],
        viewport: UNIT,
      })
      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)
      expect(versionBefore).toBe(6)

      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(banner(page)).toBeVisible()
      await expect(bannerMessage(page)).toHaveText(NEWER_BUILD_MSG)
      await expect(headerSaveStatus(page)).toContainText('Not saving')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(toasts.list()).toEqual([])
      expect(await readRawCopiedMark(page)).toBeNull()
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(6)
      expect(errors).toEqual([])
    })
  })

  test('not copied — browser board with a missing image (rule 32, point 5): shows today’s read-only sentence, leaves vault empty, writes no mark, leaves browser storage unchanged', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Missing Image Vault' }, async ({ vault, page, errors }) => {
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
      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)

      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(banner(page)).toBeVisible()
      await expect(bannerMessage(page)).toHaveText(MISSING_ONE_IMAGE_MSG)
      await expect(headerSaveStatus(page)).toContainText('Not saving')
      await expect(page.locator('.scene-layer')).toContainText('Partial view note')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(toasts.list()).toEqual([])
      expect(await readRawCopiedMark(page)).toBeNull()
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(versionBefore)
      expect(errors).toEqual([])
    })
  })

  test('not copied — browser board with an undecodable image (rule 32, point 5): shows today’s read-only sentence, leaves vault empty, writes no mark, leaves browser storage unchanged', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Corrupt Image Vault' }, async ({ vault, page, errors }) => {
      const [first, second] = COMPLETE_ASSETS
      await openBlankAt(page, vault.url)
      await seedRaw(
        page,
        2,
        {
          version: 2,
          title: 'Corrupt image board',
          frames: [],
          objects: [
            { type: 'image', id: 'img-1', left: 120, top: 120, angle: 0, assetId: first!.id, scaleX: 1, scaleY: 1 },
            { type: 'image', id: 'img-2', left: 360, top: 120, angle: 0, assetId: second!.id, scaleX: 1, scaleY: 1 },
          ],
          viewport: UNIT,
        },
        [first!, second!],
      )
      await tamperIdb(page, 'corrupt-second-asset')
      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)

      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(banner(page)).toBeVisible()
      await expect(bannerMessage(page)).toHaveText(MISSING_ONE_IMAGE_MSG)
      await expect(headerSaveStatus(page)).toContainText('Not saving')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(listVaultAssets(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(toasts.list()).toEqual([])
      expect(await readRawCopiedMark(page)).toBeNull()
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(versionBefore)
      expect(errors).toEqual([])
    })
  })

  test('not copied — browser storage held by another tab (rule 32, point 5): shows today’s read-only sentence, leaves vault empty, and reload copies once released', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Busy Storage Vault' }, async ({ vault, context, page, errors }) => {
      const { doc, assets } = milestone1Board('Held by another tab')
      const holder = await context.newPage()
      let release: (() => Promise<void>) | null = null
      try {
        await openBlankAt(holder, vault.url)
        await seedMilestone1(holder, doc, assets)
        const idbBefore = await snapshotIdb(holder)
        const versionBefore = await dbVersion(holder)

        release = await holdIdb(holder)

        await page.addInitScript(() => {
          ;(window as unknown as { __idbDeadlines?: { openDeadlineMs?: number } }).__idbDeadlines = { openDeadlineMs: 800 }
        })
        const toasts = await watchToasts(page)
        await page.goto(vault.url)
        // IndexedDbBoardStore waits `openDeadlineMs` (15s by default) before reporting StorageBusyError.
        await expect(banner(page)).toBeVisible({ timeout: 30_000 })
        await expect(bannerMessage(page)).toHaveText(STORAGE_BUSY_MSG)
        await expect(headerSaveStatus(page)).toContainText('Not saving')

        expect(listVaultBoardFiles(vault.folder)).toEqual([])
        expect(listVaultAssets(vault.folder)).toEqual([])
        expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
        expect(toasts.list()).toEqual([])
        expect(await readRawCopiedMark(page)).toBeNull()

        // Release the other tab's hold: browser storage stays byte for byte unchanged, and reload tries again and copies.
        await release()
        release = null
        expect(await snapshotIdb(holder)).toEqual(idbBefore)
        expect(await dbVersion(holder)).toBe(versionBefore)
        await holder.close()

        await page.reload()
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, vault.folderName)
        await expect(banner(page)).toHaveCount(0)
        await expect.poll(() => toasts.list()).toContain(copyNotice(vault.folderName))
        expect(listVaultBoardFiles(vault.folder)).toEqual([boardFileName('Held by another tab', new Set())])
        expect(await snapshotIdb(page)).toEqual(idbBefore)
        expect(await dbVersion(page)).toBe(versionBefore)
        expect(errors).toEqual([])
      } finally {
        if (release) await release()
      }
    })
  })

  test('vault already has a board, browser holds nothing (rule 33, point 1): shows vault board, copies nothing, creates no browser database, shows no notice or mark', async ({ browser }) => {
    test.setTimeout(60_000)
    const fixture = seedVaultFixture('Vault Original')
    await withVaultContext(
      browser,
      {
        folderName: 'Populated Vault Empty Browser',
        seedBoardFile: { fileName: fixture.fileName, text: fixture.text },
        seedAssets: fixture.assets,
      },
      async ({ vault, page, errors }) => {
        const folderBefore = snapshotVaultTree(vault.folder)
        const toasts = await watchToasts(page)

        await openBoardAddress(page, vault)
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, vault.folderName)
        await expect(banner(page)).toHaveCount(0)
        await expect(titleInput(page)).toHaveValue('Vault Original')
        await expect(page.locator('.scene-layer')).toContainText('Already lives in the vault')
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)

        expect(snapshotVaultTree(vault.folder)).toBe(folderBefore)
        expect(toasts.list()).toEqual([])
        expect(await readRawCopiedMark(page)).toBeNull()
        expect(await hasYurifulDatabase(page)).toBe(false)
        expect(errors).toEqual([])
      },
    )
  })

  test('vault already has a board, browser holds a complete different board (rule 33, point 1): shows vault board, copies nothing, leaves browser storage untouched, shows no notice or mark', { tag: '@board-order' }, async ({ browser }) => {
    test.setTimeout(60_000)
    const fixture = seedVaultFixture('Vault Original')
    await withVaultContext(
      browser,
      {
        folderName: 'Populated Vault Different Browser',
        seedBoardFile: { fileName: fixture.fileName, text: fixture.text },
        seedAssets: fixture.assets,
      },
      async ({ vault, page, errors }) => {
        const { doc, assets } = completeBoard('Browser Different Board')
        await openBlankAt(page, vault.url)
        await seedRaw(page, 4, doc, assets)
        const idbBefore = await snapshotIdb(page)
        const versionBefore = await dbVersion(page)
        const rowBefore = await rawIdbRow(page)
        const folderBefore = snapshotVaultTree(vault.folder)

        const toasts = await watchToasts(page)
        await openBoardAddress(page, vault)
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, vault.folderName)
        await expect(banner(page)).toHaveCount(0)
        await expect(titleInput(page)).toHaveValue('Vault Original')
        await expect(page.locator('.scene-layer')).toContainText('Already lives in the vault')
        await expect(page.locator('.scene-layer')).not.toContainText('Front sleeve study')
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)

        expect(snapshotVaultTree(vault.folder)).toBe(folderBefore)
        expect(toasts.list()).toEqual([])
        expect(await readRawCopiedMark(page)).toBeNull()
        expect(await snapshotIdb(page)).toEqual(idbBefore)
        expect(await dbVersion(page)).toBe(versionBefore)
        expect(await rawIdbRow(page)).toEqual(rowBefore)
        expect(errors).toEqual([])
      },
    )
  })

  test('vault already has a board, browser holds an unreadable board (rule 33, point 1): shows vault board editable, copies nothing, leaves browser storage untouched, shows no notice or mark', async ({ browser }) => {
    test.setTimeout(60_000)
    const fixture = seedVaultFixture('Vault Original')
    await withVaultContext(
      browser,
      {
        folderName: 'Populated Vault Unreadable Browser',
        seedBoardFile: { fileName: fixture.fileName, text: fixture.text },
        seedAssets: fixture.assets,
      },
      async ({ vault, page, errors }) => {
        await openBlankAt(page, vault.url)
        await seedRaw(page, 1, { version: 99, junk: true })
        const idbBefore = await snapshotIdb(page)
        const versionBefore = await dbVersion(page)
        const folderBefore = snapshotVaultTree(vault.folder)

        const toasts = await watchToasts(page)
        await openBoardAddress(page, vault)
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, vault.folderName)
        await expect(banner(page)).toHaveCount(0)
        await expect(titleInput(page)).toHaveValue('Vault Original')
        await expect(page.locator('.scene-layer')).toContainText('Already lives in the vault')
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)

        expect(snapshotVaultTree(vault.folder)).toBe(folderBefore)
        expect(toasts.list()).toEqual([])
        expect(await readRawCopiedMark(page)).toBeNull()
        expect(await snapshotIdb(page)).toEqual(idbBefore)
        expect(await dbVersion(page)).toBe(versionBefore)
        expect(errors).toEqual([])
      },
    )
  })

  test('vault already has an unreadable board, browser holds a complete board (rule 33, point 1): opens vault read-only without copying or touching browser storage', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(
      browser,
      {
        folderName: 'Damaged Vault Valid Browser',
        seedBoardFile: { fileName: 'Broken.board.jsonl', text: 'not valid json\n' },
      },
      async ({ vault, page, errors }) => {
        const { doc, assets } = completeBoard('Browser Valid Board')
        await openBlankAt(page, vault.url)
        await seedRaw(page, 4, doc, assets)
        const idbBefore = await snapshotIdb(page)
        const versionBefore = await dbVersion(page)
        const folderBefore = snapshotVaultTree(vault.folder)

        const toasts = await watchToasts(page)
        await openBoardAddress(page, vault)
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await expect(banner(page)).toBeVisible()
        await expect(bannerMessage(page)).toHaveText(UNREADABLE_MSG)
        await expect(headerSaveStatus(page)).toContainText('Not saving')
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)

        expect(snapshotVaultTree(vault.folder)).toBe(folderBefore)
        expect(toasts.list()).toEqual([])
        expect(await readRawCopiedMark(page)).toBeNull()
        expect(await snapshotIdb(page)).toEqual(idbBefore)
        expect(await dbVersion(page)).toBe(versionBefore)
        expect(errors).toEqual([])
      },
    )
  })

  test('copy cannot be saved (point 6): shows browser board read-only with copy-failed sentence, writes no board file or mark, and reload copies it', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Copy Failed Vault' }, async ({ vault, page, errors }) => {
      const { doc, assets, assetBuffers } = completeBoard('Retry Copy Board')
      const expectedBoard = boardStateOf(doc)

      await openBlankAt(page, vault.url)
      await seedRaw(page, 4, doc, assets)
      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)

      // Abort the copy's save request cleanly (no race with stopping the process mid-load).
      const abortSave = (route: Route) => route.abort('connectionrefused')
      await page.route('**/api/boards/*/save', abortSave)

      const toasts = await watchToasts(page)
      await page.goto(vault.url)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(banner(page)).toBeVisible()
      await expect(headerSaveStatus(page)).toContainText('Not saving')

      const message = (await bannerMessage(page).textContent())?.trim() ?? ''
      const prefix = copyFailedPrefix(vault.folderName)
      expect(message.startsWith(prefix), `expected banner "${message}" to start with "${prefix}"`).toBe(true)
      expect(message.endsWith(COPY_FAILED_SUFFIX), `expected banner "${message}" to end with "${COPY_FAILED_SUFFIX}"`).toBe(true)
      const reasonPart = message.slice(prefix.length, message.length - COPY_FAILED_SUFFIX.length).trim()
      expect(reasonPart.length, 'expected a non-empty reason in the copy-failed sentence').toBeGreaterThan(0)

      // The browser's board is shown read-only; no board file, no history, no mark (images already uploaded may remain per point 6).
      await expect(titleInput(page)).toHaveValue('Retry Copy Board')
      await expect(titleInput(page)).toBeDisabled()
      await expect(page.locator('.scene-layer')).toContainText('Front sleeve study')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
      expect(await readRawCopiedMark(page)).toBeNull()
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(versionBefore)

      // Releasing the route and reloading copies the board cleanly (reusing any image already in assets/).
      await page.unroute('**/api/boards/*/save', abortSave)
      toasts.clear()
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page, vault.folderName)
      await expect(banner(page)).toHaveCount(0)
      await expect.poll(() => toasts.list()).toContain(copyNotice(vault.folderName))

      expect(listVaultBoardFiles(vault.folder)).toEqual([boardFileName('Retry Copy Board', new Set())])
      const onDisk = readVaultBoard(vault.folder)!
      expect(onDisk.parsed.board).toEqual(expectedBoard)
      const expectedAssetFiles = assets
        .map((a) => imageFileName({ id: a.id, name: a.name, type: 'image/png' }))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      expect(listVaultAssets(vault.folder)).toEqual(withCompanions(expectedAssetFiles))
      for (const a of assets) {
        const fileName = imageFileName({ id: a.id, name: a.name, type: 'image/png' })
        expect(Buffer.compare(fs.readFileSync(path.join(vault.folder, 'assets', fileName)), assetBuffers[a.id]!)).toBe(0)
      }
      expectSingleImportHistory(vault.folder, onDisk.bytes, expectedBoard)
      await expectCopiedMark(page, vault.folderName)
      expect(await snapshotIdb(page)).toEqual(idbBefore)
      expect(await dbVersion(page)).toBe(versionBefore)
      expect(errors).toEqual([])
    })
  })

  test('two tabs open the empty vault at once (point 7): one copies, both show the editable board, vault holds one board, one history line and each image once, and only one tab shows the notice', async ({ browser }) => {
    test.setTimeout(90_000)
    const vault = await startVaultProcess({ folderName: 'Concurrent Copy Vault' })
    const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
    await ownBoardsOnly(context)
    const { doc, assets, assetBuffers } = completeBoard('Two Tabs Board')
    const expectedBoard = boardStateOf(doc)

    let releaseBarrier!: () => void
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve
    })
    let barrierTimer: ReturnType<typeof setTimeout> | null = null
    try {
      // Seed the browser's board at the vault's address first, then close the seeding page.
      const seeder = await context.newPage()
      await openBlankAt(seeder, vault.url)
      await seedRaw(seeder, 4, doc, assets)
      const idbBefore = await snapshotIdb(seeder)
      const versionBefore = await dbVersion(seeder)
      await seeder.close()

      // Hold the first GET /api/vault until the second tab also requests it so both observe `board: null` together.
      let vaultHits = 0
      barrierTimer = setTimeout(releaseBarrier, 10_000)
      const vaultGate = async (route: Route) => {
        vaultHits++
        if (vaultHits === 1) {
          await barrier
        } else if (vaultHits === 2) {
          if (barrierTimer) clearTimeout(barrierTimer)
          releaseBarrier()
        }
        await route.continue()
      }
      await context.route('**/api/vault', vaultGate)

      const [tabA, tabB] = await Promise.all([context.newPage(), context.newPage()])
      const errors: string[] = []
      tabA.on('pageerror', (e) => errors.push(e.message))
      tabB.on('pageerror', (e) => errors.push(e.message))
      const [toastsA, toastsB] = await Promise.all([watchToasts(tabA), watchToasts(tabB)])

      // Open both tabs without waiting for the first.
      await Promise.all([tabA.goto(vault.url), tabB.goto(vault.url)])

      await Promise.all([
        expect(tabA.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS }),
        expect(tabB.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS }),
      ])
      await Promise.all([waitVaultSaved(tabA, vault.folderName), waitVaultSaved(tabB, vault.folderName)])
      await context.unroute('**/api/vault', vaultGate)
      expect(vaultHits).toBeGreaterThanOrEqual(2)

      // Both tabs show the board and are editable (no read-only banner).
      for (const tab of [tabA, tabB]) {
        await expect(banner(tab)).toHaveCount(0)
        await expect(titleInput(tab)).toHaveValue('Two Tabs Board')
        await expect(titleInput(tab)).toBeEnabled()
        await expect(tab.getByRole('button', { name: 'Text' })).toBeEnabled()
        await expect(tab.locator('.scene-layer')).toContainText('Front sleeve study')
      }

      await tabA.waitForTimeout(AUTOSAVE_QUIET_MS)

      // Vault holds one board file, one history line, and each image once.
      expect(listVaultBoardFiles(vault.folder)).toEqual([boardFileName('Two Tabs Board', new Set())])
      const onDisk = readVaultBoard(vault.folder)!
      expect(onDisk.parsed.board).toEqual(expectedBoard)
      const expectedAssetFiles = assets
        .map((a) => imageFileName({ id: a.id, name: a.name, type: 'image/png' }))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      expect(listVaultAssets(vault.folder)).toEqual(withCompanions(expectedAssetFiles))
      for (const a of assets) {
        const fileName = imageFileName({ id: a.id, name: a.name, type: 'image/png' })
        expect(Buffer.compare(fs.readFileSync(path.join(vault.folder, 'assets', fileName)), assetBuffers[a.id]!)).toBe(0)
      }
      expectSingleImportHistory(vault.folder, onDisk.bytes, expectedBoard)

      // Exactly one tab showed the copy notice.
      const expectedNotice = copyNotice(vault.folderName)
      const noticedTabs = [toastsA.list(), toastsB.list()].filter((list) => list.includes(expectedNotice))
      expect(noticedTabs).toHaveLength(1)

      await expectCopiedMark(tabA, vault.folderName)
      expect(await snapshotIdb(tabA)).toEqual(idbBefore)
      expect(await dbVersion(tabA)).toBe(versionBefore)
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

  test('rule 33a (point 8): after a copy, stopping Yuriful and starting the plain dev server on the same port opens the browser copy read-only without changing or pruning browser storage', { tag: '@vault-process' }, async ({ browser }) => {
    test.setTimeout(120_000)
    const vault = await startVaultProcess({ folderName: 'Studio Vault' })
    const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
    await ownBoardsOnly(context)
    let devServer: PlainDevServer | null = null
    try {
      const { doc, assets } = completeBoard('Moved Board')
      const vaultPage = await context.newPage()
      const errors: string[] = []
      vaultPage.on('pageerror', (e) => errors.push(e.message))

      // Seed browser storage with the board plus an orphan asset so we also prove nothing is pruned under rule 33a.
      await openBlankAt(vaultPage, vault.url)
      await seedRaw(vaultPage, 4, doc, [...assets, ORPHAN_ASSET])
      const idbBefore = await snapshotIdb(vaultPage)
      const versionBefore = await dbVersion(vaultPage)

      // Open the vault so the copy runs and writes the mark.
      await vaultPage.goto(vault.url)
      await expect(vaultPage.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(vaultPage, vault.folderName)
      await expectCopiedMark(vaultPage, vault.folderName)
      await vaultPage.close()

      // Stop Yuriful and start the plain Vite dev server on the exact same port.
      await vault.stop()
      devServer = await startPlainDevServer(vault.port)

      const devPage = await context.newPage()
      devPage.on('pageerror', (e) => errors.push(e.message))
      await devPage.goto(`${devServer.url}/`)
      await expect(devPage.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(banner(devPage)).toBeVisible()
      await expect(bannerMessage(devPage)).toHaveText(movedToVaultMsg(vault.folderName))
      await expect(status(devPage)).toContainText('Not saving')

      // The browser's copy is shown read-only; editing controls are disabled.
      await expect(titleInput(devPage)).toHaveValue('Moved Board')
      await expect(titleInput(devPage)).toBeDisabled()
      await expect(devPage.getByRole('button', { name: 'Text' })).toBeDisabled()
      await expect(devPage.getByRole('button', { name: 'Add image' })).toBeDisabled()
      await expect(devPage.locator('.scene-layer')).toContainText('Front sleeve study')

      // Attempt edits and wait past the autosave debounce: browser storage must stay byte for byte unchanged.
      await devPage.keyboard.press('t')
      await devPage.mouse.click(300, 300)
      await devPage.keyboard.type('must not save')
      await devPage.keyboard.press(SELECT_ALL)
      await devPage.keyboard.press('Delete')
      await devPage.waitForTimeout(AUTOSAVE_QUIET_MS)

      expect(await snapshotIdb(devPage)).toEqual(idbBefore)
      expect(await dbVersion(devPage)).toBe(versionBefore)
      expect(errors).toEqual([])
    } finally {
      try {
        await devServer?.stop()
      } finally {
        try {
          await context.close()
        } finally {
          await vault.cleanup()
        }
      }
    }
  })

  // These cases start on a plain board. Only the switch above needs the previous vault port.
  test('rule 33a (point 8): without a copied mark, the plain app stays editable', async ({ browser, baseURL }) => {
    test.setTimeout(90_000)
    const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
    await ownBoardsOnly(context)
    try {
      const page = await context.newPage()
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))

      await openBlankAt(page, baseURL!)
      await seedRaw(page, 1, {
        version: 1,
        title: 'Plain Dev Board',
        objects: [{ type: 'text', id: 'p-1', left: 120, top: 140, angle: 0, text: 'Editable as today', fontSize: 20, width: 240 }],
        viewport: UNIT,
      })

      await page.goto(`${baseURL}/`)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitSaved(page)
      await expect(banner(page)).toHaveCount(0)
      await expect(titleInput(page)).toBeEnabled()

      await titleInput(page).fill('Plain Dev Edited')
      await titleInput(page).press('Enter')
      await waitSaved(page)
      await expect.poll(async () => (await storedDoc(page)).title).toBe('Plain Dev Edited')
      expect(errors).toEqual([])
    } finally {
      await context.close()
    }
  })

  test('rule 33a (point 8): with an unreadable mark (not JSON, or JSON without a folder name), the plain app stays editable', async ({ browser, baseURL }) => {
    test.setTimeout(90_000)
    for (const badMark of ['not json', JSON.stringify({ at: 1_700_000_000_000 })]) {
      const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
      await ownBoardsOnly(context)
      try {
        const page = await context.newPage()
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))

        await openBlankAt(page, baseURL!)
        await seedRaw(page, 1, {
          version: 1,
          title: 'Bad Mark Board',
          objects: [{ type: 'text', id: 'b-1', left: 120, top: 140, angle: 0, text: 'Still editable', fontSize: 20, width: 220 }],
          viewport: UNIT,
        })
        await writeRawCopiedMark(page, badMark)

        await page.goto(`${baseURL}/`)
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitSaved(page)
        await expect(banner(page)).toHaveCount(0)
        await expect(titleInput(page)).toBeEnabled()

        await titleInput(page).fill('Bad Mark Edited')
        await titleInput(page).press('Enter')
        await waitSaved(page)
        await expect.poll(async () => (await storedDoc(page)).title).toBe('Bad Mark Edited')
        expect(errors).toEqual([])
      } finally {
        await context.close()
      }
    }
  })
})
