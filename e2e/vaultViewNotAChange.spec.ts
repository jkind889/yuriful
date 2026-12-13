/**
 * Real-browser tests for Slice 2e ("In a folder, the view is not a change to save",
 * docs/agent-canvas-slice-2-plan.md, rules V1 to V7).
 *
 * Every vault test runs against its own vault server on a temporary folder and a free
 * port (`e2e/vaultProcess.ts`), never port 5173 or the shared e2e dev server port. Only the final
 * V7 test runs against the plain e2e dev server to confirm browser-storage behaviour is unchanged.
 */
import { acquireWarmedContext, expect, test } from './fixtures.ts'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { APP_READY_MS, AUTOSAVE_QUIET_MS, drag, sceneToPage, status, storedDoc } from './helpers.ts'
import {
  headerSaveFull,
  headerSaveStatus,
  listVaultBoardFiles,
  ownBoardsOnly,
  readVaultBoard,
  startVaultProcess,
  waitVaultSaved,
  openBoardAddress,
} from './vaultProcess.ts'
import type { VaultProcess, VaultProcessOptions } from './vaultProcess.ts'

const UNIT = { zoom: 1, panX: 0, panY: 0 }
const banner = (page: Page) => page.getByTestId('readonly-banner')

function makeSeedBoard(opts: { missingImage?: boolean } = {}): { fileName: string; text: string; anchorId: string } {
  const board: BoardState = {
    title: 'View Board',
    frames: [
      { id: 'frame-hero', name: 'Hero', left: 100, top: 120, width: 360, height: 240 },
      { id: 'frame-detail', name: 'Detail', left: 900, top: 420, width: 320, height: 220 },
    ],
    objects: [
      ...(opts.missingImage
        ? [{ type: 'image' as const, id: 'img-missing', left: 130, top: 150, angle: 0, assetId: 'missing-asset-v6', scaleX: 1, scaleY: 1, frameId: 'frame-hero' }]
        : []),
      { type: 'text', id: 'card-anchor', left: 140, top: 180, angle: 0, text: 'Anchor card', fontSize: 24, width: 220, frameId: 'frame-hero' },
      { type: 'text', id: 'card-detail', left: 940, top: 460, angle: 0, text: 'Detail note', fontSize: 24, width: 220, frameId: 'frame-detail' },
    ],
  }
  const text = writeBoardFile(board, { id: opts.missingImage ? 'board-view-ro-2e' : 'board-view-2e', savedBy: 'test-seed' })
  if (!text) throw new Error('writeBoardFile failed for seed board')
  return { fileName: 'View Board.board.jsonl', text, anchorId: 'card-anchor' }
}

/** Exact byte-for-byte snapshot of every file in `folder`. */
function snapshotFolder(folder: string): string {
  const out: Array<[string, string]> = []
  const visit = (dir: string, rel: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(full, child)
      else if (entry.isFile()) out.push([child, fs.readFileSync(full).toString('base64')])
    }
  }
  visit(folder, '')
  return JSON.stringify(out)
}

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

/** Observes every text transition of `.save-status` so even a brief flicker to "Unsaved changes" is caught. */
async function watchHeaderStatus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.querySelector('.save-status')
    if (!el) throw new Error('.save-status not found')
    const w = window as unknown as { __statusLog?: string[]; __statusObserver?: MutationObserver }
    w.__statusObserver?.disconnect()
    const log = [(el.textContent ?? '').trim()]
    w.__statusLog = log
    const obs = new MutationObserver(() => {
      const next = (el.textContent ?? '').trim()
      if (log[log.length - 1] !== next) log.push(next)
    })
    obs.observe(el, { childList: true, subtree: true, characterData: true })
    w.__statusObserver = obs
  })
}

async function readHeaderStatusLog(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __statusLog?: string[]; __statusObserver?: MutationObserver }
    w.__statusObserver?.disconnect()
    return w.__statusLog ?? []
  })
}

function trackSaveRequests(page: Page): { count: () => number; stop: () => void } {
  let saves = 0
  const onRequest = (req: { url(): string; method(): string }) => {
    if (req.method() === 'POST' && req.url().endsWith('/save')) saves++
  }
  page.on('request', onRequest)
  return { count: () => saves, stop: () => page.off('request', onRequest) }
}

/**
 * Closes the page as a person closing the tab would, accepting any leave warning, and waits until it
 * has closed: `page.close({ runBeforeUnload: true })` does not wait, so a warning could come after a check.
 */
async function closeThroughLeaveWarning(page: Page): Promise<void> {
  await page.close({ runBeforeUnload: true })
  await expect.poll(() => page.isClosed(), { timeout: 5_000 }).toBe(true)
}

/**
 * The view the board is drawn at now: the scene layer's own transform. The zoom readout changes as
 * soon as the view does, but the layer takes the new view only at the canvas's next render.
 */
async function drawnView(page: Page): Promise<{ zoom: number; panX: number; panY: number }> {
  const transform = await page.locator('.scene-world').evaluate((el) => (el as HTMLElement).style.transform)
  const m = /^matrix\(([^)]*)\)$/.exec(transform)?.[1]?.split(',').map(Number)
  if (!m || m.length !== 6 || m.some((n) => !Number.isFinite(n))) return { zoom: NaN, panX: NaN, panY: NaN }
  return { zoom: m[0]!, panX: m[4]!, panY: m[5]! }
}

async function spacePan(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.keyboard.down('Space')
  await drag(page, from, to)
  await page.keyboard.up('Space')
}

test.describe('in a folder, the view is not a change to save (Slice 2e)', () => {
  test('rule V1: on a saved board, panning, zooming, zoom to fit, jumping to a frame and returning, and the frame tour never change the header words or write to the folder', async ({ browser }) => {
    test.setTimeout(60_000)
    const seed = makeSeedBoard()
    await withVaultBrowser(
      browser,
      { folderName: 'Quiet Header Vault', seedBoardFile: { fileName: seed.fileName, text: seed.text } },
      async ({ vault, page, errors }) => {
        await openVaultPage(page, vault)
        await waitVaultSaved(page, vault.folderName)

        const folderBefore = snapshotFolder(vault.folder)
        const saves = trackSaveRequests(page)
        await watchHeaderStatus(page)

        // Zoom in, zoom out, zoom in again.
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('125%')
        await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('100%')
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('125%')

        // Pan.
        await spacePan(page, { x: 640, y: 400 }, { x: 840, y: 520 })

        // Zoom to fit.
        await page.getByRole('button', { name: 'Fit to content', exact: true }).click()
        await expect(page.locator('.zoom-readout')).not.toHaveText('125%')

        // Jump to frame and return.
        await page.keyboard.press('j')
        const search = page.getByRole('combobox', { name: 'Search frames' })
        await expect(search).toBeVisible()
        await search.fill('Hero')
        await search.press('Enter')
        const returnButton = page.getByRole('button', { name: 'Return to start' })
        await expect(returnButton).toBeVisible()
        await returnButton.click()
        await expect(returnButton).toHaveCount(0)

        // Frame tour.
        await page.getByRole('button', { name: 'Frame tour', exact: true }).click()
        const tour = page.getByRole('dialog', { name: 'Frame tour' })
        await expect(tour).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(tour).toHaveCount(0)

        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        const log = await readHeaderStatusLog(page)
        saves.stop()

        expect(log).toEqual([`Saved to ${vault.folderName}`])
        expect(saves.count()).toBe(0)
        expect(snapshotFolder(vault.folder)).toBe(folderBefore)
        expect(errors).toEqual([])
      },
    )
  })

  test('rule V1: closing the tab right after a pan or zoom on a saved board raises no beforeunload leave warning', async ({ browser }) => {
    test.setTimeout(60_000)
    const seed = makeSeedBoard()
    await withVaultBrowser(
      browser,
      { folderName: 'No Warning Vault', seedBoardFile: { fileName: seed.fileName, text: seed.text } },
      async ({ vault, page, errors }) => {
        await openVaultPage(page, vault)
        await waitVaultSaved(page, vault.folderName)

        const folderBefore = snapshotFolder(vault.folder)
        const saves = trackSaveRequests(page)
        let sawBeforeUnload = false
        page.on('dialog', (dialog) => {
          if (dialog.type() === 'beforeunload') sawBeforeUnload = true
          void dialog.accept()
        })

        // Pan and zoom, then close at once (well inside the 500 ms window).
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await spacePan(page, { x: 640, y: 400 }, { x: 820, y: 500 })
        await closeThroughLeaveWarning(page)
        saves.stop()

        expect(sawBeforeUnload).toBe(false)
        expect(saves.count()).toBe(0)
        expect(snapshotFolder(vault.folder)).toBe(folderBefore)
        expect(errors).toEqual([])
      },
    )
  })

  test('rule V2: pan and zoom, reload at once and close-then-reopen at once open at the same view, with no save request and the folder unchanged byte for byte', { tag: '@board-order' }, async ({ browser }) => {
    test.setTimeout(60_000)
    const seed = makeSeedBoard()
    await withVaultBrowser(
      browser,
      { folderName: 'Remember View Vault', seedBoardFile: { fileName: seed.fileName, text: seed.text } },
      async ({ vault, context, page, errors }) => {
        await openVaultPage(page, vault)
        await waitVaultSaved(page, vault.folderName)

        const folderBefore = snapshotFolder(vault.folder)
        const saves = trackSaveRequests(page)

        // Zoom twice and pan clearly on both axes, then reload immediately without waiting.
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('156%')
        // The readout can lead the scene by one paint. Measure both ends of the pan at the same zoom.
        await expect.poll(async () => (await drawnView(page)).zoom).toBe(1.5625)
        const boxZoomed = await itemBoxRelativeToCanvas(page, seed.anchorId)
        await spacePan(page, { x: 640, y: 400 }, { x: 820, y: 510 })
        const boxAfterPan1 = await itemBoxRelativeToCanvas(page, seed.anchorId)
        expect(Math.abs(boxAfterPan1.x - boxZoomed.x)).toBeGreaterThan(100)
        expect(Math.abs(boxAfterPan1.y - boxZoomed.y)).toBeGreaterThan(60)
        expect(saves.count()).toBe(0)

        await page.reload()
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, vault.folderName)
        await expect(page.locator('.zoom-readout')).toHaveText('156%')
        const boxAfterReload = await itemBoxRelativeToCanvas(page, seed.anchorId)
        expect(Math.abs(boxAfterReload.x - boxAfterPan1.x)).toBeLessThanOrEqual(2)
        expect(Math.abs(boxAfterReload.y - boxAfterPan1.y)).toBeLessThanOrEqual(2)
        expect(saves.count()).toBe(0)
        expect(snapshotFolder(vault.folder)).toBe(folderBefore)

        // Pan again, close the tab at once (no beforeunload), and open a fresh tab in the same browser context.
        let sawBeforeUnload = false
        page.on('dialog', (dialog) => {
          if (dialog.type() === 'beforeunload') sawBeforeUnload = true
          void dialog.accept()
        })
        await spacePan(page, { x: 640, y: 400 }, { x: 500, y: 310 })
        const boxAfterPan2 = await itemBoxRelativeToCanvas(page, seed.anchorId)
        expect(Math.abs(boxAfterPan2.x - boxAfterReload.x)).toBeGreaterThan(80)
        await closeThroughLeaveWarning(page)
        expect(sawBeforeUnload).toBe(false)
        saves.stop()

        const reopened = await context.newPage()
        await openVaultPage(reopened, vault)
        await waitVaultSaved(reopened, vault.folderName)
        await expect(reopened.locator('.zoom-readout')).toHaveText('156%')
        const boxAfterReopen = await itemBoxRelativeToCanvas(reopened, seed.anchorId)
        expect(Math.abs(boxAfterReopen.x - boxAfterPan2.x)).toBeLessThanOrEqual(2)
        expect(Math.abs(boxAfterReopen.y - boxAfterPan2.y)).toBeLessThanOrEqual(2)

        await reopened.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(snapshotFolder(vault.folder)).toBe(folderBefore)
        expect(errors).toEqual([])
      },
    )
  })

  test('rule V3: a view change while an edit is pending keeps "Unsaved changes", sends one save for the edit, and preserves both edit and view across reload', async ({ browser }) => {
    test.setTimeout(60_000)
    const seed = makeSeedBoard()
    await withVaultBrowser(
      browser,
      { folderName: 'Pending Edit Vault', seedBoardFile: { fileName: seed.fileName, text: seed.text } },
      async ({ vault, page, errors }) => {
        await openVaultPage(page, vault)
        await waitVaultSaved(page, vault.folderName)

        const saves = trackSaveRequests(page)
        await watchHeaderStatus(page)

        // Edit the title, then pan repeatedly every 200 ms for 1,200 ms: if view changes restarted
        // the 500 ms debounce, the save would be starved past 1,200 ms; under V3 it fires on time
        // at ~500 ms right in the middle of panning, and later pans never flip back to Unsaved changes.
        await renameBoardTitle(page, 'Edited while zooming')
        await expect(headerSaveStatus(page)).toHaveText('Unsaved changes')
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await page.mouse.move(640, 400)
        for (let i = 0; i < 6; i++) {
          await page.waitForTimeout(200)
          await page.mouse.wheel(-30, -20)
        }

        // Already saved during the 1,200 ms of continuous panning (not postponed until 500 ms after the last pan).
        expect(saves.count()).toBe(1)
        await expect(headerSaveStatus(page)).toContainText(`Saved to ${vault.folderName}`)
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        const log = await readHeaderStatusLog(page)
        saves.stop()

        // The edit went through as a single save; later pans never triggered another save or flashed Unsaved changes.
        expect(saves.count()).toBe(1)
        expect(log[0]).toBe(`Saved to ${vault.folderName}`)
        expect(log[1]).toBe('Unsaved changes')
        expect(log[log.length - 1]).toBe(`Saved to ${vault.folderName}`)
        expect(log.filter((s) => s === 'Unsaved changes')).toHaveLength(1)
        expect(readVaultBoard(vault.folder)!.parsed.board.title).toBe('Edited while zooming')

        const boxBeforeReload = await itemBoxRelativeToCanvas(page, seed.anchorId)
        await page.reload()
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, vault.folderName)
        await expect(page.getByRole('textbox', { name: 'Board title', exact: true })).toHaveValue('Edited while zooming')
        await expect(page.locator('.zoom-readout')).toHaveText('125%')
        const boxAfterReload = await itemBoxRelativeToCanvas(page, seed.anchorId)
        expect(Math.abs(boxAfterReload.x - boxBeforeReload.x)).toBeLessThanOrEqual(2)
        expect(Math.abs(boxAfterReload.y - boxBeforeReload.y)).toBeLessThanOrEqual(2)
        expect(errors).toEqual([])
      },
    )
  })

  test('rule V3: a view change while a save is in flight keeps "Saving…", sends no second save after it finishes, and preserves both edit and view on reload', async ({ browser }) => {
    test.setTimeout(60_000)
    const seed = makeSeedBoard()
    await withVaultBrowser(
      browser,
      { folderName: 'In Flight Vault', seedBoardFile: { fileName: seed.fileName, text: seed.text } },
      async ({ vault, page, errors }) => {
        await openVaultPage(page, vault)
        await waitVaultSaved(page, vault.folderName)

        let releaseSave!: () => void
        let saveArrived = false
        let saveCount = 0
        await page.route('**/api/boards/*/save', async (route) => {
          saveCount++
          if (saveCount === 1) {
            saveArrived = true
            await new Promise<void>((resolve) => {
              releaseSave = resolve
            })
          }
          await route.continue()
        })

        await renameBoardTitle(page, 'Saved during pan')
        await expect.poll(() => saveArrived, { timeout: 10_000 }).toBe(true)
        await expect(headerSaveStatus(page)).toHaveText('Saving…')

        // Watch status while the save is in flight, then zoom and pan.
        await watchHeaderStatus(page)
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await spacePan(page, { x: 640, y: 400 }, { x: 800, y: 490 })
        const boxDuringFlight = await itemBoxRelativeToCanvas(page, seed.anchorId)

        const logWhileInFlight = await readHeaderStatusLog(page)
        expect(logWhileInFlight).toEqual(['Saving…'])

        releaseSave()
        await waitVaultSaved(page, vault.folderName)
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(saveCount).toBe(1)

        await page.unroute('**/api/boards/*/save')
        await page.reload()
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, vault.folderName)
        await expect(page.getByRole('textbox', { name: 'Board title', exact: true })).toHaveValue('Saved during pan')
        await expect(page.locator('.zoom-readout')).toHaveText('125%')
        const boxAfterReload = await itemBoxRelativeToCanvas(page, seed.anchorId)
        expect(Math.abs(boxAfterReload.x - boxDuringFlight.x)).toBeLessThanOrEqual(2)
        expect(Math.abs(boxAfterReload.y - boxDuringFlight.y)).toBeLessThanOrEqual(2)
        expect(errors).toEqual([])
      },
    )
  })

  test('rule V4: while Yuriful is unreachable, panning and zooming keep "Can’t reach Yuriful" and preserve both the offline edit and view once Yuriful is back', async ({ browser }) => {
    test.setTimeout(90_000)
    const seed = makeSeedBoard()
    await withVaultBrowser(
      browser,
      { folderName: 'Offline View Vault', seedBoardFile: { fileName: seed.fileName, text: seed.text } },
      async ({ vault, page, errors }) => {
        await openVaultPage(page, vault)
        await waitVaultSaved(page, vault.folderName)

        await vault.stop()
        await renameBoardTitle(page, 'Edited while offline')
        await expect(headerSaveStatus(page)).toContainText('Can’t reach Yuriful', { timeout: 15_000 })

        await watchHeaderStatus(page)
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('125%')
        await spacePan(page, { x: 640, y: 400 }, { x: 810, y: 500 })
        const boxOffline = await itemBoxRelativeToCanvas(page, seed.anchorId)

        // Wait past the 500 ms debounce: header must stay "Can’t reach Yuriful" throughout (never "Unsaved changes" or "Saving…").
        await page.waitForTimeout(800)
        const log = await readHeaderStatusLog(page)
        expect(log).toEqual(['Can’t reach Yuriful'])

        await vault.restart()
        await waitVaultSaved(page, vault.folderName, 40_000)

        await page.reload()
        await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await waitVaultSaved(page, vault.folderName)
        await expect(page.getByRole('textbox', { name: 'Board title', exact: true })).toHaveValue('Edited while offline')
        await expect(page.locator('.zoom-readout')).toHaveText('125%')
        const boxAfterReload = await itemBoxRelativeToCanvas(page, seed.anchorId)
        expect(Math.abs(boxAfterReload.x - boxOffline.x)).toBeLessThanOrEqual(2)
        expect(Math.abs(boxAfterReload.y - boxOffline.y)).toBeLessThanOrEqual(2)
        expect(errors).toEqual([])
      },
    )
  })

  test('rule V5: a new folder stays "Not saved yet" through panning and zooming, writes no board file, raises no leave warning, resets to default view on reload before edit, and carries its view into the first edit', async ({ browser }) => {
    test.setTimeout(60_000)
    await withVaultBrowser(browser, { folderName: 'Fresh View Vault' }, async ({ vault, context, page, errors }) => {
      await openVaultPage(page, vault)
      await expect(headerSaveStatus(page)).toHaveText('Not saved yet')
      await expect
        .poll(() => headerSaveFull(page))
        .toContain(`Nothing on this board yet. Changes save automatically to ${vault.folderName}.`)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      const saves = trackSaveRequests(page)
      await watchHeaderStatus(page)

      // Pan from an area clear of the centered `.empty-state` controls so the drag hits the canvas.
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await expect(page.locator('.zoom-readout')).toHaveText('125%')
      const bgBefore = await page.locator('main.workspace').evaluate((el) => getComputedStyle(el).backgroundPosition)
      await spacePan(page, { x: 260, y: 220 }, { x: 460, y: 350 })
      const bgAfter = await page.locator('main.workspace').evaluate((el) => getComputedStyle(el).backgroundPosition)
      expect(bgAfter).not.toBe(bgBefore)
      await page.getByRole('button', { name: 'Fit to content', exact: true }).click()
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await expect(page.locator('.zoom-readout')).toHaveText('125%')

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      const log = await readHeaderStatusLog(page)
      expect(log).toEqual(['Not saved yet'])
      expect(saves.count()).toBe(0)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      // Closing a never-saved tab right after a pan raises no beforeunload warning.
      let sawBeforeUnload = false
      page.on('dialog', (dialog) => {
        if (dialog.type() === 'beforeunload') sawBeforeUnload = true
        void dialog.accept()
      })
      await spacePan(page, { x: 260, y: 220 }, { x: 380, y: 290 })
      await closeThroughLeaveWarning(page)
      saves.stop()
      expect(sawBeforeUnload).toBe(false)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      // Opening the still-empty folder again starts at the default view (100%).
      const page2 = await context.newPage()
      await openVaultPage(page2, vault)
      await expect(headerSaveStatus(page2)).toHaveText('Not saved yet')
      await expect(page2.locator('.zoom-readout')).toHaveText('100%')
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      // Pan and zoom, still unsaved; then make the first edit so the view goes with the new board.
      await page2.getByRole('button', { name: 'Zoom in', exact: true }).click()
      await expect(page2.locator('.zoom-readout')).toHaveText('125%')
      await spacePan(page2, { x: 260, y: 220 }, { x: 400, y: 310 })
      await expect(headerSaveStatus(page2)).toHaveText('Not saved yet')
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      await renameBoardTitle(page2, 'Born at 125%')
      await waitVaultSaved(page2, vault.folderName)
      expect(listVaultBoardFiles(vault.folder)).toHaveLength(1)

      await page2.reload()
      await expect(page2.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await waitVaultSaved(page2, vault.folderName)
      await expect(page2.getByRole('textbox', { name: 'Board title', exact: true })).toHaveValue('Born at 125%')
      await expect(page2.locator('.zoom-readout')).toHaveText('125%')
      expect(errors).toEqual([])
    })
  })

  test('rule V6: a read-only vault board still pans and zooms, keeps "Not saving", and does not remember the view on reload', async ({ browser }) => {
    test.setTimeout(60_000)
    const seed = makeSeedBoard({ missingImage: true })
    await withVaultBrowser(
      browser,
      { folderName: 'ReadOnly View Vault', seedBoardFile: { fileName: seed.fileName, text: seed.text } },
      async ({ vault, page, errors }) => {
        await openVaultPage(page, vault)
        await expect(banner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(headerSaveStatus(page)).toContainText('Not saving')
        await expect(page.locator('.zoom-readout')).toHaveText('100%')

        const boxInitial = await itemBoxRelativeToCanvas(page, seed.anchorId)
        const saves = trackSaveRequests(page)
        await watchHeaderStatus(page)

        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('125%')
        // Measured from after the zoom has been drawn: zooming about the centre moves this card up and
        // left, against the pan.
        await expect.poll(async () => (await drawnView(page)).zoom).toBe(1.25)
        const viewZoomed = await drawnView(page)
        const boxZoomed = await itemBoxRelativeToCanvas(page, seed.anchorId)
        await spacePan(page, { x: 640, y: 400 }, { x: 820, y: 510 })
        // Measured once the whole pan has been drawn: a space pan moves the view by the pointer's travel.
        await expect
          .poll(async () => {
            const v = await drawnView(page)
            return { zoom: v.zoom, dx: Math.round(v.panX - viewZoomed.panX), dy: Math.round(v.panY - viewZoomed.panY) }
          })
          .toEqual({ zoom: 1.25, dx: 180, dy: 110 })
        const boxMoved = await itemBoxRelativeToCanvas(page, seed.anchorId)
        expect(Math.hypot(boxMoved.x - boxZoomed.x, boxMoved.y - boxZoomed.y)).toBeGreaterThan(100)

        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        const log = await readHeaderStatusLog(page)
        saves.stop()
        expect(log).toEqual(['Not saving'])
        expect(saves.count()).toBe(0)

        // Reload: read-only tab did not remember the view, so it opens back at 100% and its original position.
        await page.reload()
        await expect(banner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(page.locator('.zoom-readout')).toHaveText('100%')
        const boxAfterReload = await itemBoxRelativeToCanvas(page, seed.anchorId)
        expect(Math.abs(boxAfterReload.x - boxInitial.x)).toBeLessThanOrEqual(2)
        expect(Math.abs(boxAfterReload.y - boxInitial.y)).toBeLessThanOrEqual(2)
        expect(errors).toEqual([])
      },
    )
  })
})

test.describe('rule V7: plain dev server (browser storage)', () => {
  test('rule V7: on the plain dev server, panning and zooming still show "Unsaved changes", raise beforeunload before saving, then show "Saved on this device"', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    await page.goto('/')
    await expect(page.locator('.empty-state')).toBeVisible({ timeout: APP_READY_MS })
    await addTextAt(page, 200, 220, 'Browser view card')
    await expect(status(page)).toContainText('Saved on this device')

    await watchHeaderStatus(page)
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await spacePan(page, { x: 640, y: 400 }, { x: 800, y: 490 })

    await expect.poll(async () => (await storedDoc(page)).viewport.zoom, { timeout: 10_000 }).toBe(1.25)
    await expect(status(page)).toContainText('Saved on this device')

    const log = await readHeaderStatusLog(page)
    expect(log[0]).toBe('Saved on this device')
    expect(log).toContain('Unsaved changes')
    expect(log[log.length - 1]).toBe('Saved on this device')
    const saved = await storedDoc(page)
    expect(saved.viewport.panX !== 0 || saved.viewport.panY !== 0).toBe(true)

    // Panning again and closing at once (inside the 500 ms debounce) still raises the leave warning.
    let sawBeforeUnload = false
    page.on('dialog', (dialog) => {
      if (dialog.type() === 'beforeunload') sawBeforeUnload = true
      void dialog.accept()
    })
    await page.mouse.move(640, 400)
    await page.mouse.wheel(120, 80)
    await page.close({ runBeforeUnload: true })
    await expect.poll(() => sawBeforeUnload, { timeout: 5_000 }).toBe(true)
    expect(errors).toEqual([])
  })
})
