/**
 * Real-browser and command tests for Slice 2g ("After the Mac check: a folder Yuriful cannot write
 * to", docs/agent-canvas-slice-2-plan.md, rules W1 to W8 and "Words on screen").
 *
 * Every test makes a real temporary folder unwritable (`icacls <dir> /deny "<user>:(WD,AD,WEA,WA)"` on
 * Windows, `chmod 0o555` on macOS and Linux) and always restores it in a `finally` so temporary
 * directories can be removed cleanly. Never uses port 5173, `E2E_PORT`, or any folder outside the
 * test's own temporary directory. Tests run sequentially (`mode: 'default'`).
 */
import { expect, test } from '@playwright/test'
import type { Browser, BrowserContext, Dialog, Page } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { applyOps } from '../src/model/ops.ts'
import { expandOps } from '../src/model/opsCompact.ts'
import type { ImageRecord, TextRecord } from '../src/model/types.ts'
import { boardFileName, imageFileName } from '../src/model/vaultNames.ts'
import { isOtherBoardFile } from '../src/persistence/testing/otherBoards.ts'
import {
  APP_READY_MS,
  AUTOSAVE_QUIET_MS,
  dbVersion,
  dropImage,
  pngBuffer,
  sceneToPage,
  seedRaw,
  snapshotIdb,
} from './helpers.ts'
import {
  EMPTY_BOARD,
  ORPHAN_ASSET,
  boardStateOf,
  completeBoard,
  openBlankAt,
  rawIdbRow,
  readRawCopiedMark,
  readVaultHistoryRawLines,
  sha256Hex,
  watchToasts,
  writeRawCopiedMark,
} from './firstCopyHelpers.ts'
import {
  claimVaultCache,
  getFreePort,
  headerSaveFull,
  headerSaveStatus,
  listVaultAssets,
  listVaultBoardFiles,
  ownBoardsOnly,
  readVaultBoard,
  snapshotVaultHistory,
  startVaultProcess,
  waitVaultSaved,
  openBoardAddress,
} from './vaultProcess.ts'
import type { VaultProcess, VaultProcessOptions } from './vaultProcess.ts'

test.describe.configure({ mode: 'default' })

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const UNIT = { zoom: 1, panX: 0, panY: 0 }

/** Rule 29's first automatic retry interval is 2,000 ms; W4 waits comfortably past it to confirm none fires. */
const PAST_FIRST_RETRY_MS = 3_500

const DEC_3_THIS_YEAR = new Date(new Date().getFullYear(), 11, 3, 12, 0, 0).getTime()
const PRIOR_MARK_RAW = JSON.stringify({ folder: 'Yuriful', at: DEC_3_THIS_YEAR })
const PRIOR_OFFER_SENTENCE = 'This browser’s board was copied to Yuriful on 3 December.'

const UNREACHABLE_HEADER_DETAIL = 'Can’t reach Yuriful. Changes stay in this tab and save when it is back.'
const copyNotice = (folder: string) => `Your board was copied to ${folder}. The copy in this browser is unchanged.`

const banner = (page: Page) => page.getByTestId('readonly-banner')
const bannerMessage = (page: Page) => banner(page).locator('span')
const strip = (page: Page) => page.getByTestId('copy-offer')
const copyButton = (page: Page) => strip(page).getByRole('button', { name: 'Copy it here too', exact: true })
const titleInput = (page: Page) => page.getByRole('textbox', { name: 'Board title', exact: true })
const retryButton = (page: Page) => page.getByRole('button', { name: 'Retry', exact: true })

// ---- real OS folder write-denial helper -----------------------------------------------------

/**
 * Makes a real directory unwritable by the OS while keeping reads working:
 * - Windows: `icacls <dir> /deny "<username>:(WD,AD,WEA,WA)"`, restored with `icacls <dir> /remove:d "<username>"`.
 *   The specific write rights only: the generic `(W)` also denies SYNCHRONIZE, which stops the
 *   folder being listed, so it would make a folder that cannot be read (outside step 2g).
 * - macOS / Linux: `chmod 0o555`, restored to its previous mode bits
 *
 * Returns an idempotent restore function. Always call it inside `finally` before removing the dir.
 */
function makeUnwritable(dir: string): () => void {
  let restored = false
  if (process.platform === 'win32') {
    const user = process.env.USERNAME || os.userInfo().username
    const deny = spawnSync('icacls', [dir, '/deny', `${user}:(WD,AD,WEA,WA)`], { encoding: 'utf8', windowsHide: true })
    if (deny.status !== 0) {
      throw new Error(`icacls /deny failed on ${dir} (${String(deny.status)}): ${deny.stdout}\n${deny.stderr}`)
    }
    return () => {
      if (restored) return
      restored = true
      if (!fs.existsSync(dir)) return
      const allow = spawnSync('icacls', [dir, '/remove:d', user], { encoding: 'utf8', windowsHide: true })
      if (allow.status !== 0) {
        throw new Error(`icacls /remove:d failed on ${dir} (${String(allow.status)}): ${allow.stdout}\n${allow.stderr}`)
      }
    }
  }
  const prevMode = fs.statSync(dir).mode & 0o777
  fs.chmodSync(dir, 0o555)
  return () => {
    if (restored) return
    restored = true
    if (fs.existsSync(dir)) fs.chmodSync(dir, prevMode)
  }
}

// ---- shared browser & process helpers -------------------------------------------------------

async function withVaultContext(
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

async function openVaultPage(page: Page, vault: VaultProcess): Promise<void> {
  await openBoardAddress(page, vault)
  await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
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

function trackRequests(page: Page): {
  saveCount: () => number
  assetPutCount: () => number
  stop: () => void
} {
  let saves = 0
  let puts = 0
  const onRequest = (req: { url(): string; method(): string }) => {
    if (req.method() === 'POST' && req.url().endsWith('/save')) saves++
    if (req.method() === 'PUT' && req.url().includes('/api/assets/')) puts++
  }
  page.on('request', onRequest)
  return {
    saveCount: () => saves,
    assetPutCount: () => puts,
    stop: () => page.off('request', onRequest),
  }
}

function listDirAll(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/** Everything in boards/ but the two other boards of the recording (Slice 3, step 3a), which the end of each test checks. */
// The two other boards and their reading files (Slice 4, step 4c) are the recording's.
const listBoardsDir = (boardsDir: string): string[] => listDirAll(boardsDir).filter((n) => !isOtherBoardFile(n) && !isOtherBoardFile(n.replace(/\.md$/, '.board.jsonl')))
/** A board file's reading file (Slice 4, R31), which the save before the folder was locked wrote. */
const readingOf = (boardFile: string): string => boardFile.replace(/\.board\.jsonl$/, '.md')

function canConnectTcp(host: string, port: number, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    let done = false
    const finish = (connected: boolean) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(connected)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

async function runVaultCommand(
  args: readonly string[],
  timeoutMs = 30_000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  // The tests judge the command's own words. With both NO_COLOR (from the person's shell) and
  // FORCE_COLOR (set by Playwright for its workers), Node prints its own warning on stderr first.
  const cache = claimVaultCache()
  const env = { ...cache.env }
  delete env.NO_COLOR
  delete env.FORCE_COLOR
  const child = spawn(process.execPath, ['server/vault.mjs', ...args], {
    cwd: REPO_ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8')
  })
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
      reject(new Error(`vault command timed out after ${timeoutMs}ms.\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, timeoutMs)

    child.once('error', (err) => {
      clearTimeout(timer)
      cache.release()
      reject(err)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      cache.release()
      resolve({ code, stdout, stderr })
    })
  })
}

// ---- tests ----------------------------------------------------------------------------------

test.describe('a folder Yuriful cannot write to (Slice 2g: rules W1 to W8)', () => {
  test('rules W1, W2, W4: edit into an unwritable boards/ shows "Couldn’t save" and Retry, does not retry automatically, stays editable, leaves disk untouched, and Retry saves once writable', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Morning references' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await addTextAt(page, 160, 180, 'Before lock')
      await waitVaultSaved(page, 'Morning references')
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)

      const beforeBoard = readVaultBoard(vault.folder)!
      const beforeHistory = snapshotVaultHistory(vault.folder)
      const boardsDir = path.join(vault.folder, 'boards')
      const beforeReading = fs.readFileSync(path.join(boardsDir, readingOf(beforeBoard.fileName)))
      const reqs = trackRequests(page)
      let restore: (() => void) | null = makeUnwritable(boardsDir)
      try {
        await addTextAt(page, 160, 320, 'Blocked note')

        await expect(headerSaveStatus(page)).toContainText('Couldn’t save', { timeout: 15_000 })
        await expect(headerSaveStatus(page)).not.toContainText('Can’t reach Yuriful')
        await expect
          .poll(() => headerSaveFull(page))
          .toContain(
            'Yuriful isn’t allowed to write to Morning references/boards. Check the folder’s permissions, then Retry.',
          )
        await expect(retryButton(page)).toBeVisible()
        await expect(retryButton(page)).toBeEnabled()
        await expect(banner(page)).toHaveCount(0)
        await expect(titleInput(page)).toBeEnabled()

        // No automatic retry: wait comfortably past rule 29's 2-second first retry interval.
        const countAfterFailure = reqs.saveCount()
        expect(countAfterFailure).toBeGreaterThanOrEqual(1)
        await page.waitForTimeout(PAST_FIRST_RETRY_MS)
        expect(reqs.saveCount(), 'unwritable folder must not trigger automatic retries').toBe(countAfterFailure)
        await expect(headerSaveStatus(page)).toContainText('Couldn’t save')

        // Board file byte for byte as before, no stray temporary file, history unchanged.
        expect(Buffer.compare(fs.readFileSync(beforeBoard.filePath), beforeBoard.bytes)).toBe(0)
        expect(listBoardsDir(boardsDir)).toEqual([beforeBoard.fileName, readingOf(beforeBoard.fileName)])
        expect(fs.readFileSync(path.join(boardsDir, readingOf(beforeBoard.fileName))).equals(beforeReading)).toBe(true)
        expect(snapshotVaultHistory(vault.folder)).toBe(beforeHistory)

        // The board stays editable while in "Couldn’t save".
        await addTextAt(page, 460, 320, 'Second edit while locked')
        await expect(page.locator('.scene-layer')).toContainText('Blocked note')
        await expect(page.locator('.scene-layer')).toContainText('Second edit while locked')
        await expect.poll(() => reqs.saveCount(), { timeout: 10_000 }).toBeGreaterThan(countAfterFailure)
        await expect(headerSaveStatus(page)).toContainText('Couldn’t save')
        expect(Buffer.compare(fs.readFileSync(beforeBoard.filePath), beforeBoard.bytes)).toBe(0)
        expect(listBoardsDir(boardsDir)).toEqual([beforeBoard.fileName, readingOf(beforeBoard.fileName)])
        expect(fs.readFileSync(path.join(boardsDir, readingOf(beforeBoard.fileName))).equals(beforeReading)).toBe(true)

        // Restore permissions and press Retry -> both edits save immediately.
        restore()
        restore = null
        await retryButton(page).click()
        await waitVaultSaved(page, 'Morning references', 15_000)
        await expect(retryButton(page)).toHaveCount(0)

        const afterBoard = readVaultBoard(vault.folder)!
        const texts = afterBoard.parsed.board.objects.filter((o): o is TextRecord => o.type === 'text').map((t) => t.text)
        expect(texts).toEqual(['Before lock', 'Blocked note', 'Second edit while locked'])

        // Reload confirms persistence.
        await page.reload()
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, 'Morning references')
        await expect(page.locator('.scene-layer')).toContainText('Blocked note')
        await expect(page.locator('.scene-layer')).toContainText('Second edit while locked')
        expect(errors).toEqual([])
      } finally {
        reqs.stop()
        restore?.()
      }
    })
  })

  test('rule W4: leaving the tab while it shows "Couldn’t save" for an unwritable folder raises the browser leave warning', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultContext(browser, { folderName: 'Morning references' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await addTextAt(page, 160, 180, 'Saved before lock')
      await waitVaultSaved(page, 'Morning references')
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)

      const beforeBoard = readVaultBoard(vault.folder)!
      const boardsDir = path.join(vault.folder, 'boards')
      const beforeReading = fs.readFileSync(path.join(boardsDir, readingOf(beforeBoard.fileName)))
      const restore = makeUnwritable(boardsDir)
      try {
        await addTextAt(page, 160, 320, 'Unsaved while locked')
        await expect(headerSaveStatus(page)).toContainText('Couldn’t save', { timeout: 15_000 })
        await expect
          .poll(() => headerSaveFull(page))
          .toContain(
            'Yuriful isn’t allowed to write to Morning references/boards. Check the folder’s permissions, then Retry.',
          )

        let sawBeforeUnload = false
        page.on('dialog', (dialog: Dialog) => {
          if (dialog.type() === 'beforeunload') sawBeforeUnload = true
          void dialog.accept()
        })
        await page.close({ runBeforeUnload: true })
        await expect.poll(() => sawBeforeUnload, { timeout: 5_000 }).toBe(true)
        await expect.poll(() => page.isClosed(), { timeout: 5_000 }).toBe(true)

        expect(Buffer.compare(fs.readFileSync(beforeBoard.filePath), beforeBoard.bytes)).toBe(0)
        expect(listBoardsDir(boardsDir)).toEqual([beforeBoard.fileName, readingOf(beforeBoard.fileName)])
        expect(fs.readFileSync(path.join(boardsDir, readingOf(beforeBoard.fileName))).equals(beforeReading)).toBe(true)
        expect(errors).toEqual([])
      } finally {
        restore?.()
      }
    })
  })

  test('rules W1, W2, W4: dropping an image into an unwritable assets/ shows "Couldn’t save" naming assets, does not retry automatically, leaves assets/ empty, and Retry saves once writable', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Morning references' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await addTextAt(page, 160, 180, 'Before photo')
      await waitVaultSaved(page, 'Morning references')
      await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)

      const beforeBoard = readVaultBoard(vault.folder)!
      const beforeHistory = snapshotVaultHistory(vault.folder)
      const assetsDir = path.join(vault.folder, 'assets')
      const photoBytes = pngBuffer(140, 100, 3)
      const reqs = trackRequests(page)
      let restore: (() => void) | null = makeUnwritable(assetsDir)
      try {
        const at = await sceneToPage(page, UNIT)
        await dropImage(page, 'photo.png', photoBytes.toString('base64'), at(440, 280))

        await expect(headerSaveStatus(page)).toContainText('Couldn’t save', { timeout: 15_000 })
        await expect(headerSaveStatus(page)).not.toContainText('Can’t reach Yuriful')
        await expect
          .poll(() => headerSaveFull(page))
          .toContain(
            'Yuriful isn’t allowed to write to Morning references/assets. Check the folder’s permissions, then Retry.',
          )
        await expect(retryButton(page)).toBeVisible()
        await expect(banner(page)).toHaveCount(0)

        // Photo stays on the canvas in the tab.
        await expect(page.getByRole('listbox', { name: 'Layers', exact: true })).toContainText('photo.png')

        // No automatic retry past rule 29's 2-second interval, and no save was sent.
        const putsAfterFailure = reqs.assetPutCount()
        expect(putsAfterFailure).toBe(1)
        expect(reqs.saveCount()).toBe(0)
        await page.waitForTimeout(PAST_FIRST_RETRY_MS)
        expect(reqs.assetPutCount()).toBe(putsAfterFailure)
        expect(reqs.saveCount()).toBe(0)

        // Nothing written in assets/ (no partial or temp file), board and history unchanged.
        expect(listDirAll(assetsDir)).toEqual([])
        expect(Buffer.compare(fs.readFileSync(beforeBoard.filePath), beforeBoard.bytes)).toBe(0)
        expect(snapshotVaultHistory(vault.folder)).toBe(beforeHistory)

        // Make assets/ writable and press Retry -> photo and board save.
        restore()
        restore = null
        await retryButton(page).click()
        await waitVaultSaved(page, 'Morning references', 15_000)
        await expect(retryButton(page)).toHaveCount(0)

        const afterBoard = readVaultBoard(vault.folder)!
        const images = afterBoard.parsed.board.objects.filter((o): o is ImageRecord => o.type === 'image')
        expect(images).toHaveLength(1)
        const expectedAssetFile = imageFileName({ id: images[0]!.assetId, name: 'photo.png', type: 'image/png' })
        expect(listVaultAssets(vault.folder)).toEqual([expectedAssetFile])
        expect(Buffer.compare(fs.readFileSync(path.join(assetsDir, expectedAssetFile)), photoBytes)).toBe(0)

        await page.reload()
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, 'Morning references')
        await expect(page.getByRole('listbox', { name: 'Layers', exact: true })).toContainText('photo.png')
        expect(errors).toEqual([])
      } finally {
        reqs.stop()
        restore?.()
      }
    })
  })

  test('rule W6 (first copy): opening an empty folder whose boards/ cannot be written shows read-only with the permission reason, leaves browser storage and mark untouched, and Reload copies once writable', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Second' }, async ({ vault, page, errors }) => {
      const { doc, assets, assetBuffers } = completeBoard('Moodboard')
      const expectedBoard = boardStateOf(doc)

      await openBlankAt(page, vault.url)
      await seedRaw(page, 4, doc, [...assets, ORPHAN_ASSET])
      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)
      const rowBefore = await rawIdbRow(page)

      const toasts = await watchToasts(page)
      const boardsDir = path.join(vault.folder, 'boards')
      let restore: (() => void) | null = makeUnwritable(boardsDir)
      try {
        await openBoardAddress(page, vault)
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await expect(banner(page)).toBeVisible({ timeout: 15_000 })
        await expect(bannerMessage(page)).toHaveText(
          'Your board could not be copied to Second: Yuriful isn’t allowed to write to Second/boards. Nothing was changed. Reload to try again.',
        )
        await expect(headerSaveStatus(page)).toContainText('Not saving')
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)

        // No board file, no stray temp file, no history, no mark, browser storage untouched.
        expect(listBoardsDir(boardsDir)).toEqual([])
        expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
        expect(await readRawCopiedMark(page)).toBeNull()
        expect(await snapshotIdb(page)).toEqual(idbBefore)
        expect(await dbVersion(page)).toBe(versionBefore)
        expect(await rawIdbRow(page)).toEqual(rowBefore)

        // Restore boards/ writable and reload -> copy succeeds.
        restore()
        restore = null
        await page.reload()
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, 'Second', 20_000)
        await expect(banner(page)).toHaveCount(0)
        await expect(titleInput(page)).toHaveValue('Moodboard')
        await expect.poll(() => toasts.list(), { timeout: 15_000 }).toContain(copyNotice('Second'))

        expect(listVaultBoardFiles(vault.folder)).toEqual([boardFileName('Moodboard', new Set())])
        const onDisk = readVaultBoard(vault.folder)!
        expect(onDisk.parsed.board).toEqual(expectedBoard)
        expect(writeBoardFile(onDisk.parsed.board, onDisk.parsed.meta)).toBe(onDisk.text)
        for (const a of assets) {
          const fileName = imageFileName({ id: a.id, name: a.name, type: 'image/png' })
          expect(Buffer.compare(fs.readFileSync(path.join(vault.folder, 'assets', fileName)), assetBuffers[a.id]!)).toBe(0)
        }
        const history = readVaultHistoryRawLines(vault.folder)
        expect(history).toHaveLength(1)
        expect(history[0]!.author).toEqual({ kind: 'yuriful', why: 'import' })
        expect(history[0]!.base).toBeNull()
        expect(history[0]!.rev).toBe(sha256Hex(onDisk.bytes))
        expect(applyOps(EMPTY_BOARD, expandOps(history[0]!.ops, EMPTY_BOARD))).toEqual(expectedBoard)

        const rawMark = await readRawCopiedMark(page)
        expect(rawMark).not.toBeNull()
        expect((JSON.parse(rawMark!) as { folder: string }).folder).toBe('Second')
        expect(await snapshotIdb(page)).toEqual(idbBefore)
        expect(await dbVersion(page)).toBe(versionBefore)
        expect(await rawIdbRow(page)).toEqual(rowBefore)
        expect(errors).toEqual([])
      } finally {
        restore?.()
      }
    })
  })

  test('rule W6 (Copy it here too): pressing the strip button when boards/ cannot be written shows the permission sentence, keeps the strip and mark, and succeeds once writable', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Second' }, async ({ vault, page, errors }) => {
      const { doc, assets, assetBuffers } = completeBoard('Moodboard')
      const expectedBoard = boardStateOf(doc)

      await openBlankAt(page, vault.url)
      await seedRaw(page, 4, doc, [...assets, ORPHAN_ASSET])
      await writeRawCopiedMark(page, PRIOR_MARK_RAW)
      const idbBefore = await snapshotIdb(page)
      const versionBefore = await dbVersion(page)
      const rowBefore = await rawIdbRow(page)

      const toasts = await watchToasts(page)
      await openBoardAddress(page, vault)
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(strip(page)).toBeVisible({ timeout: APP_READY_MS })
      await expect(strip(page)).toContainText(PRIOR_OFFER_SENTENCE)

      const boardsDir = path.join(vault.folder, 'boards')
      let restore: (() => void) | null = makeUnwritable(boardsDir)
      try {
        await copyButton(page).click()

        const expectedFailure =
          'Your board could not be copied to Second: Yuriful isn’t allowed to write to Second/boards.'
        await expect.poll(() => toasts.list(), { timeout: 15_000 }).toContain(expectedFailure)

        // Empty board stays editable, strip stays usable, no board file or history, mark unchanged.
        await expect(banner(page)).toHaveCount(0)
        await expect(page.locator('.empty-state')).toBeVisible()
        await expect(titleInput(page)).toHaveValue('Untitled board')
        await expect(titleInput(page)).toBeEnabled()
        await expect(strip(page)).toBeVisible()
        await expect(copyButton(page)).toBeEnabled()

        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(listBoardsDir(boardsDir)).toEqual([])
        expect(readVaultHistoryRawLines(vault.folder)).toEqual([])
        expect(await readRawCopiedMark(page)).toBe(PRIOR_MARK_RAW)
        expect(await snapshotIdb(page)).toEqual(idbBefore)
        expect(await dbVersion(page)).toBe(versionBefore)
        expect(await rawIdbRow(page)).toEqual(rowBefore)

        // Make boards/ writable and press "Copy it here too" again -> copy succeeds.
        restore()
        restore = null
        toasts.clear()
        await copyButton(page).click()

        await waitVaultSaved(page, 'Second', 20_000)
        await expect(titleInput(page)).toHaveValue('Moodboard', { timeout: APP_READY_MS })
        await expect(strip(page)).toHaveCount(0)
        await expect(banner(page)).toHaveCount(0)
        await expect.poll(() => toasts.list(), { timeout: 15_000 }).toContain(copyNotice('Second'))

        expect(listVaultBoardFiles(vault.folder)).toEqual([boardFileName('Moodboard', new Set())])
        const onDisk = readVaultBoard(vault.folder)!
        expect(onDisk.parsed.board).toEqual(expectedBoard)
        for (const a of assets) {
          const fileName = imageFileName({ id: a.id, name: a.name, type: 'image/png' })
          expect(Buffer.compare(fs.readFileSync(path.join(vault.folder, 'assets', fileName)), assetBuffers[a.id]!)).toBe(0)
        }
        const history = readVaultHistoryRawLines(vault.folder)
        expect(history).toHaveLength(1)
        expect(history[0]!.author).toEqual({ kind: 'yuriful', why: 'import' })
        expect(history[0]!.base).toBeNull()

        const rawMark = await readRawCopiedMark(page)
        expect(rawMark).not.toBeNull()
        expect((JSON.parse(rawMark!) as { folder: string }).folder).toBe('Second')
        expect(await snapshotIdb(page)).toEqual(idbBefore)
        expect(await dbVersion(page)).toBe(versionBefore)
        expect(await rawIdbRow(page)).toEqual(rowBefore)
        expect(errors).toEqual([])
      } finally {
        restore?.()
      }
    })
  })

  test('rule W8: stopping Yuriful still shows "Can’t reach Yuriful", retries automatically, and saves when Yuriful is back', async ({ browser }) => {
    test.setTimeout(90_000)
    await withVaultContext(browser, { folderName: 'Morning references' }, async ({ vault, page, errors }) => {
      await openVaultPage(page, vault)
      await addTextAt(page, 160, 180, 'Before stop')
      await waitVaultSaved(page, 'Morning references')

      await vault.stop()
      const reqs = trackRequests(page)
      try {
        await addTextAt(page, 160, 320, 'Edited while stopped')
        await expect(headerSaveStatus(page)).toContainText('Can’t reach Yuriful', { timeout: 15_000 })
        await expect(headerSaveStatus(page)).not.toContainText('Couldn’t save')
        await expect.poll(() => headerSaveFull(page)).toContain(UNREACHABLE_HEADER_DETAIL)
        await expect(banner(page)).toHaveCount(0)

        // Contrast with W4: rule 29 automatic retry DOES fire past 2,000 ms.
        await expect.poll(() => reqs.saveCount(), { timeout: 6_000 }).toBeGreaterThanOrEqual(2)
      } finally {
        reqs.stop()
      }

      await vault.restart()
      await waitVaultSaved(page, 'Morning references', 40_000)
      const afterBoard = readVaultBoard(vault.folder)!
      const texts = afterBoard.parsed.board.objects.filter((o): o is TextRecord => o.type === 'text').map((t) => t.text)
      expect(texts).toEqual(['Before stop', 'Edited while stopped'])
      expect(errors).toEqual([])
    })
  })

  test('rule W7: starting Yuriful on an existing folder it cannot write to prints one sentence with no stack trace, leaves it empty, and listens on nothing', { tag: '@base-only' }, async () => {
    test.setTimeout(60_000)
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-e2e-w7-existing-'))
    const folder = path.join(parent, 'Locked Refs')
    fs.mkdirSync(folder)
    const port = await getFreePort()
    const restore = makeUnwritable(folder)
    try {
      const res = await runVaultCommand([folder, '--port', String(port)])
      expect(res.code).not.toBe(0)
      expect(res.stdout).not.toContain('http://')
      expect(res.stdout.trim()).toBe('')
      expect(res.stderr.trim()).toBe(`Yuriful isn’t allowed to write to ${folder}.`)
      expect(res.stderr).not.toMatch(/\n\s+at\s+/)
      expect(res.stderr).not.toContain('Error:')
      expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
      expect(listDirAll(folder)).toEqual([])
    } finally {
      restore?.()
      fs.rmSync(parent, { recursive: true, force: true })
    }
  })

  test('rule W7: starting Yuriful on a non-existent folder inside an unwritable parent prints one sentence with no stack trace and listens on nothing', { tag: '@base-only' }, async () => {
    test.setTimeout(60_000)
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-e2e-w7-parent-'))
    const lockedParent = path.join(parent, 'Locked')
    fs.mkdirSync(lockedParent)
    const childFolder = path.join(lockedParent, 'refs')
    const port = await getFreePort()
    const restore = makeUnwritable(lockedParent)
    try {
      const res = await runVaultCommand([childFolder, '--port', String(port)])
      expect(res.code).not.toBe(0)
      expect(res.stdout).not.toContain('http://')
      expect(res.stdout.trim()).toBe('')
      expect(res.stderr.trim()).toBe(`Yuriful isn’t allowed to write to ${childFolder}.`)
      expect(res.stderr).not.toMatch(/\n\s+at\s+/)
      expect(res.stderr).not.toContain('Error:')
      expect(await canConnectTcp('127.0.0.1', port)).toBe(false)
      expect(fs.existsSync(childFolder)).toBe(false)
    } finally {
      restore?.()
      fs.rmSync(parent, { recursive: true, force: true })
    }
  })
})
