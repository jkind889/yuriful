/**
 * Helpers and locators for Slice 4 step 4e real-browser tests (`e2e/boardSearch.spec.ts`,
 * docs/agent-canvas-slice-4-plan.md: rules R42 to R44, "Settled before the tests of 4e were
 * written" points 1 to 11).
 *
 * Reuses `e2e/boardPages.ts`, `e2e/vaultProcess.ts` and `e2e/helpers.ts` without modifying them.
 * Every vault context goes through `newVaultContext` (`ownBoardsOnly`), so tests run cleanly in
 * all three recording shapes.
 */
import { expect } from '@playwright/test'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { addressOf } from '../src/model/boardAddress.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { FrameRecord, ImageRecord, TextRecord } from '../src/model/types.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import { clampZoom } from '../src/model/viewport.ts'
import { newVaultContext, readVaultToken, writeSeedBoard } from './boardPages.ts'
import { APP_READY_MS, drag, pngBuffer } from './helpers.ts'
import { startVaultProcess } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

// ---- Board and asset seeding -------------------------------------------------------------------

export interface SearchSeedAsset {
  id: string
  /** Original file name (e.g. `warm-grain-test-03.png`). */
  name: string
  width?: number
  height?: number
  seed?: number
}

export type SearchSeedBoard =
  | {
      kind?: 'ok'
      fileName: string
      id: string
      board: BoardState
      assets?: readonly SearchSeedAsset[]
      mtimeMs?: number
      savedBy?: string
    }
  | {
      kind: 'unreadable'
      fileName: string
      mtimeMs?: number
    }
  | {
      kind: 'newer'
      fileName: string
      id?: string
      title?: string
      mtimeMs?: number
    }

export const seedFrame = (id: string, name: string, patch: Partial<FrameRecord> = {}): FrameRecord => ({
  id,
  name,
  left: 0,
  top: 0,
  width: 420,
  height: 280,
  ...patch,
})

export const seedText = (id: string, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left: 20,
  top: 20,
  angle: 0,
  text,
  fontSize: 18,
  width: 240,
  drawnHeight: 40,
  ...patch,
})

export const seedImage = (id: string, assetId: string, patch: Partial<ImageRecord> = {}): ImageRecord => ({
  type: 'image',
  id,
  assetId,
  left: 20,
  top: 20,
  angle: 0,
  scaleX: 1,
  scaleY: 1,
  sourceWidth: 200,
  sourceHeight: 150,
  ...patch,
})

export const seedCaption = (id: string, imageId: string, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left: 20,
  top: 180,
  angle: 0,
  text,
  fontSize: 14,
  width: 200,
  drawnHeight: 30,
  captionOf: imageId,
  ...patch,
})

/** Writes one rich board (frames, texts, images, captions, and PNG assets) into `folder`. */
export function writeSearchBoard(folder: string, spec: SearchSeedBoard): string {
  if (spec.kind === 'unreadable' || spec.kind === 'newer') {
    return writeSeedBoard(folder, spec)
  }
  if (spec.assets && spec.assets.length > 0) {
    const assetsDir = path.join(folder, 'assets')
    fs.mkdirSync(assetsDir, { recursive: true })
    for (const asset of spec.assets) {
      const file = imageFileName({ id: asset.id, name: asset.name, type: 'image/png' })
      fs.writeFileSync(path.join(assetsDir, file), pngBuffer(asset.width ?? 200, asset.height ?? 150, asset.seed ?? 0))
    }
  }
  const boardsDir = path.join(folder, 'boards')
  fs.mkdirSync(boardsDir, { recursive: true })
  const text = writeBoardFile(spec.board, { id: spec.id, savedBy: spec.savedBy ?? 'test-seed' })
  if (text === null) throw new Error(`Failed to serialize board ${spec.fileName}`)
  const filePath = path.join(boardsDir, spec.fileName)
  fs.writeFileSync(filePath, text, 'utf8')
  if (spec.mtimeMs !== undefined) {
    const sec = spec.mtimeMs / 1000
    fs.utimesSync(filePath, sec, sec)
  }
  return filePath
}

/**
 * Loads a seeded board once through `GET /api/boards/<file>` during setup so its initial history
 * line and `.md` reading file are in place before a test snapshots the folder (matching
 * `openSeededBoard` in `e2e/vaultProcess.ts`).
 */
export async function warmVaultBoard(vault: VaultProcess, fileName: string): Promise<void> {
  const token = readVaultToken(vault.folder)
  const res = await fetch(`${vault.url}/api/boards/${encodeURIComponent(fileName)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw new Error(`Warming ${fileName} answered ${res.status}.`)
  await res.arrayBuffer()
}

export interface SearchVaultOptions {
  folderName?: string
  boards?: readonly SearchSeedBoard[]
  /** When true, loads each valid seeded board once before the test runs so its history and `.md` exist before snapshotting. */
  warm?: boolean
}

export async function withSearchVault(
  browser: Browser,
  opts: SearchVaultOptions,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page; errors: string[] }) => Promise<void>,
): Promise<void> {
  const vault = await startVaultProcess({ folderName: opts.folderName ?? 'Yuriful' })
  const context = await newVaultContext(browser)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    for (const spec of opts.boards ?? []) writeSearchBoard(vault.folder, spec)
    if (opts.warm) {
      for (const spec of opts.boards ?? []) {
        if (spec.kind !== 'unreadable' && spec.kind !== 'newer') await warmVaultBoard(vault, spec.fileName)
      }
    }
    await run({ vault, context, page, errors })
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

// ---- Role & name locators (markup-independent) -------------------------------------------------

export const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search boards', exact: true })
export const searchResults = (page: Page) => page.getByRole('region', { name: 'Search results', exact: true })
export const deletedBoardsButton = (page: Page) => page.getByRole('button', { name: 'Deleted boards', exact: true })
export const hitLinkByLine = (page: Page, line: string) => searchResults(page).getByRole('link', { name: line, exact: true })
export const inspectorPanel = (page: Page) => page.getByRole('complementary', { name: 'Selection', exact: true })
export const layersListbox = (page: Page) => page.getByRole('listbox', { name: 'Layers', exact: true })

/** Point 5: a card or frame hit's address (`addressOf(file)#<encoded id>`). */
export const hitHref = (fileName: string, id: string): string => `${addressOf(fileName)}#${encodeURIComponent(id)}`

/**
 * Verifies one hit list item (point 4, point 5, point 7):
 *  - holds exactly one link;
 *  - the link is named by `line`, described by `where` (`aria-describedby`), and points to `href`;
 *  - the `where` text sits inside the same list item, outside and before the link in DOM order;
 *  - optionally, `<mark>` elements inside the link hold exactly `marks`.
 */
export async function expectHitItem(
  item: Locator,
  opts: { line: string; where: string; href: string; marks?: readonly string[] },
): Promise<void> {
  const link = item.getByRole('link')
  await expect(link, `hit "${opts.line}": single link`).toHaveCount(1)
  await expect(link, `hit "${opts.line}": accessible name`).toHaveAccessibleName(opts.line)
  await expect(link, `hit "${opts.line}": accessible description`).toHaveAccessibleDescription(opts.where)
  await expect(link, `hit "${opts.line}": href`).toHaveAttribute('href', opts.href)

  const placement = await item.evaluate((li) => {
    const a = li.querySelector('a')
    if (!a) return { ok: false, reason: 'no anchor inside listitem', text: '' }
    const ids = (a.getAttribute('aria-describedby') ?? '').trim().split(/\s+/).filter(Boolean)
    if (ids.length === 0) return { ok: false, reason: 'missing aria-describedby', text: '' }
    const els = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null)
    if (els.length !== ids.length) return { ok: false, reason: 'aria-describedby target missing', text: '' }
    const inSameItemOutsideLink = els.every((el) => li.contains(el) && !a.contains(el))
    const beforeLink = els.every((el) => (el.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
    const text = els.map((el) => (el.textContent ?? '').trim()).join(' ')
    return {
      ok: inSameItemOutsideLink && beforeLink,
      reason: !inSameItemOutsideLink ? 'where text is not inside listitem outside link' : !beforeLink ? 'where text is not before link' : 'ok',
      text,
    }
  })
  expect(placement.ok, `hit "${opts.line}": ${placement.reason}`).toBe(true)
  expect(placement.text, `hit "${opts.line}": where text`).toBe(opts.where)

  if (opts.marks !== undefined) {
    await expect(link, `hit "${opts.line}": link text`).toHaveText(opts.line)
    await expect(link.locator('mark'), `hit "${opts.line}": marked spans`).toHaveText([...opts.marks])
  }
}

// ---- Reading canvas clear area, viewport, item screen box and selection ------------------------

export interface ClearCanvas {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
  centerX: number
  centerY: number
}

/**
 * The clear part of the canvas between floating side panels (`.floating.toolbar`,
 * `.floating.inspector`, `.floating.layers`), worked out exactly as `revealFrame` in
 * `src/editor/Editor.ts` does, in CSS pixels relative to `.canvas-host`.
 */
export async function readClearCanvas(page: Page): Promise<ClearCanvas> {
  return page.evaluate(() => {
    const host = document.querySelector('.canvas-host')?.getBoundingClientRect()
    if (!host) throw new Error('.canvas-host not found')
    let clearLeft = 0
    let clearRight = Math.floor(host.width)
    for (const panel of document.querySelectorAll('.floating.toolbar, .floating.inspector, .floating.layers')) {
      if (panel.closest('.float-panel')) continue
      const r = panel.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (panel.classList.contains('toolbar') && r.width > r.height) continue
      if (r.left + r.width / 2 < host.left + host.width / 2) clearLeft = Math.max(clearLeft, r.right - host.left)
      else clearRight = Math.min(clearRight, r.left - host.left)
    }
    if (clearRight <= clearLeft) {
      clearLeft = 0
      clearRight = Math.floor(host.width)
    }
    const height = Math.floor(host.height)
    return {
      left: clearLeft,
      top: 0,
      right: clearRight,
      bottom: height,
      width: clearRight - clearLeft,
      height,
      centerX: (clearLeft + clearRight) / 2,
      centerY: height / 2,
    }
  })
}

export interface ScreenBox {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
  centerX: number
  centerY: number
}

/** A card or frame's rendered bounding box in CSS pixels relative to `.canvas-host`. */
export async function readItemScreenBox(page: Page, id: string): Promise<ScreenBox> {
  return page.evaluate((targetId) => {
    const host = document.querySelector('.canvas-host')?.getBoundingClientRect()
    if (!host) throw new Error('.canvas-host not found')
    const el = Array.from(document.querySelectorAll<HTMLElement>('.scene-layer [data-id]')).find((node) => node.dataset.id === targetId)
    if (!el) throw new Error(`Scene item not found for id "${targetId}"`)
    const r = el.getBoundingClientRect()
    const left = r.left - host.left
    const top = r.top - host.top
    return {
      left,
      top,
      right: left + r.width,
      bottom: top + r.height,
      width: r.width,
      height: r.height,
      centerX: left + r.width / 2,
      centerY: top + r.height / 2,
    }
  }, id)
}

/** The live viewport transform currently drawn by `.scene-world`. */
export async function readDrawnView(page: Page): Promise<{ zoom: number; panX: number; panY: number }> {
  const transform = await page.locator('.scene-world').evaluate((el) => (el as HTMLElement).style.transform)
  const m = /^matrix\(([^)]*)\)$/.exec(transform)?.[1]?.split(',').map(Number)
  if (!m || m.length !== 6 || m.some((n) => !Number.isFinite(n))) return { zoom: NaN, panX: NaN, panY: NaN }
  return { zoom: m[0]!, panX: m[4]!, panY: m[5]! }
}

/** The ids of every currently selected object or frame, read from the Layers panel. */
export async function selectedLayerIds(page: Page): Promise<string[]> {
  return layersListbox(page)
    .locator('[role="option"][aria-selected="true"]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.layerId ?? ''))
}

/**
 * Verifies point 10 / R43 after opening a board at `#<id>`:
 *  - `id` is the sole selected object or frame, and the inspector shows `expectedInspectorTitle`;
 *  - its screen box lies wholly inside the clear part of the canvas;
 *  - its centre is within 4 px of `(clear.centerX, clear.centerY)`;
 *  - zoom matches `initialZoom` when the box fits inside the clear part at that zoom, or else the
 *    largest zoom fitting with 80 px padding on each side (never larger than `initialZoom`),
 *    within 1% tolerance.
 */
export async function expectLandedOnTarget(
  page: Page,
  opts: {
    id: string
    initialZoom: number
    sceneSize?: { width: number; height: number }
    expectedInspectorTitle: 'Text' | 'Image' | 'Frame'
    expectDetachCaption?: boolean
  },
): Promise<{ view: { zoom: number; panX: number; panY: number }; box: ScreenBox; clear: ClearCanvas }> {
  await expect.poll(() => selectedLayerIds(page), { timeout: APP_READY_MS }).toEqual([opts.id])
  await expect(inspectorPanel(page).locator('.inspector-title')).toHaveText(opts.expectedInspectorTitle, { timeout: APP_READY_MS })
  if (opts.expectDetachCaption) {
    await expect(page.getByRole('button', { name: 'Detach caption', exact: true })).toBeVisible()
  }

  // Wait for the scene layer to draw at the landed viewport and for side panels to settle.
  await expect
    .poll(
      async () => {
        const [clear, box, view] = await Promise.all([readClearCanvas(page), readItemScreenBox(page, opts.id), readDrawnView(page)])
        return (
          Number.isFinite(view.zoom) &&
          box.width > 0 &&
          box.height > 0 &&
          Math.abs(box.centerX - clear.centerX) <= 4 &&
          Math.abs(box.centerY - clear.centerY) <= 4
        )
      },
      { timeout: APP_READY_MS },
    )
    .toBe(true)

  const [clear, box, view] = await Promise.all([readClearCanvas(page), readItemScreenBox(page, opts.id), readDrawnView(page)])

  // Wholly inside the clear part of the canvas.
  expect(box.left, `${opts.id}: left edge inside clear part`).toBeGreaterThanOrEqual(clear.left - 1)
  expect(box.right, `${opts.id}: right edge inside clear part`).toBeLessThanOrEqual(clear.right + 1)
  expect(box.top, `${opts.id}: top edge inside canvas`).toBeGreaterThanOrEqual(-1)
  expect(box.bottom, `${opts.id}: bottom edge inside canvas`).toBeLessThanOrEqual(clear.height + 1)

  // Centred within 4 px horizontally in the clear part and vertically in the canvas.
  expect(Math.abs(box.centerX - clear.centerX), `${opts.id}: centre X within 4 px`).toBeLessThanOrEqual(4)
  expect(Math.abs(box.centerY - clear.centerY), `${opts.id}: centre Y within 4 px`).toBeLessThanOrEqual(4)

  // Zoom rule: keep initialZoom when the box fits inside the clear part at initialZoom;
  // otherwise fit inside clear part with 80 px padding on each side, never exceeding initialZoom.
  const sceneW = opts.sceneSize?.width ?? box.width / view.zoom
  const sceneH = opts.sceneSize?.height ?? box.height / view.zoom
  const fitsAtInitial = sceneW * opts.initialZoom <= clear.width && sceneH * opts.initialZoom <= clear.height
  const expectedZoom = fitsAtInitial
    ? opts.initialZoom
    : clampZoom(Math.min(opts.initialZoom, Math.max(1, clear.width - 160) / Math.max(1, sceneW), Math.max(1, clear.height - 160) / Math.max(1, sceneH)))
  expect(Math.abs(view.zoom - expectedZoom) / expectedZoom, `${opts.id}: zoom ${view.zoom} vs expected ${expectedZoom}`).toBeLessThanOrEqual(0.01)

  return { view, box, clear }
}

// ---- Nothing-saved checks and folder snapshots -------------------------------------------------

/** Snapshots every directory and file under `root` with paths, exact bytes and mtimes. */
export function snapshotFolderWithMtimes(root: string): string {
  const rootStat = fs.statSync(root)
  const entries: Array<[string, 'dir', number] | [string, 'file', string, number]> = [['.', 'dir', rootStat.mtimeMs]]
  const visit = (dir: string, rel: string) => {
    const items = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const item of items) {
      const full = path.join(dir, item.name)
      const childRel = rel ? `${rel}/${item.name}` : item.name
      const stat = fs.lstatSync(full)
      if (item.isDirectory()) {
        entries.push([childRel, 'dir', stat.mtimeMs])
        visit(full, childRel)
      } else {
        entries.push([childRel, 'file', fs.readFileSync(full).toString('base64'), stat.mtimeMs])
      }
    }
  }
  visit(root, '')
  return JSON.stringify(entries)
}

/** Records any non-GET HTTP request leaving `page`. */
export function trackNonGetRequests(page: Page): { list: () => string[]; stop: () => void } {
  const nonGets: string[] = []
  const onRequest = (req: { method(): string; url(): string }) => {
    if (req.method() !== 'GET') nonGets.push(`${req.method()} ${req.url()}`)
  }
  page.on('request', onRequest)
  return { list: () => [...nonGets], stop: () => page.off('request', onRequest) }
}

/** Observes every text change of `.save-status` on a board page. */
export async function watchHeaderStatus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.querySelector('.save-status')
    if (!el) throw new Error('.save-status not found')
    const w = window as unknown as { __searchStatusLog?: string[]; __searchStatusObs?: MutationObserver }
    w.__searchStatusObs?.disconnect()
    const log = [(el.textContent ?? '').trim()]
    w.__searchStatusLog = log
    const obs = new MutationObserver(() => {
      const next = (el.textContent ?? '').trim()
      if (log[log.length - 1] !== next) log.push(next)
    })
    obs.observe(el, { childList: true, subtree: true, characterData: true })
    w.__searchStatusObs = obs
  })
}

/**
 * From every load of `page` on, records each change of the header's words (`.save-status`), so that a
 * test sees a change that comes and goes while a board opens at `#<id>` (rule V1), before a test
 * could start watching. Read with `readHeaderStatusSinceLoad`.
 */
export async function logHeaderStatusFromLoad(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log: string[] = []
    ;(window as unknown as { __statusSinceLoad?: string[] }).__statusSinceLoad = log
    new MutationObserver(() => {
      const el = document.querySelector('.save-status')
      const text = el ? (el.textContent ?? '').trim() : null
      if (text !== null && log[log.length - 1] !== text) log.push(text)
    }).observe(document, { childList: true, subtree: true, characterData: true })
  })
}

/** The header's words since this page loaded (`logHeaderStatusFromLoad`), from the first time they said `from` on. */
export async function readHeaderStatusSinceLoad(page: Page, from: string): Promise<string[]> {
  const log = await page.evaluate(() => (window as unknown as { __statusSinceLoad?: string[] }).__statusSinceLoad ?? [])
  const at = log.indexOf(from)
  return at < 0 ? log : log.slice(at)
}

export async function readHeaderStatusLog(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __searchStatusLog?: string[]; __searchStatusObs?: MutationObserver }
    w.__searchStatusObs?.disconnect()
    return w.__searchStatusLog ?? []
  })
}

export async function spacePan(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.keyboard.down('Space')
  await drag(page, from, to)
  await page.keyboard.up('Space')
}
