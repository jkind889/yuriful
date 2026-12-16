import { acquireWarmedContext, expect, test } from './fixtures.ts'
import type { Locator, Page } from '@playwright/test'
import WebSocket from 'ws'
import { findRunningVault } from '../server/local.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { AGENT_HEADER, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { albumSpread, APP_READY_MS, editHasFocus, openApp, openBlank, quickBoardSaves, seedRaw, snapshotIdb, undoButton, waitSaved } from './helpers.ts'
import { withBoardsVault, waitForListReady } from './boardPages.ts'
import { openBoardAddress, ownBoardsOnly, startVaultProcess } from './vaultProcess.ts'

test.beforeEach(quickBoardSaves)

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const workspace = (page: Page) => page.locator('.workspace')
const themeAttr = (page: Page) => page.evaluate(() => document.documentElement.dataset.studioTheme ?? null)
const themePanel = (page: Page) => page.getByRole('region', { name: 'Theme' })
const layer = (page: Page, id: string) => page.getByRole('option').and(page.locator(`[data-layer-id="${id}"]`))
const storedAppearance = async (page: Page) => JSON.parse((await snapshotIdb(page)).doc)?.appearance
const storedObject = async (page: Page, id: string) => JSON.parse((await snapshotIdb(page)).doc)?.objects.find((o: { id: string }) => o.id === id)

/** Chooses a studio theme in the header and closes the switcher. */
async function chooseTheme(page: Page, name: string) {
  await button(page, 'Theme').click()
  await button(page, name).click()
  await page.keyboard.press('Escape')
  await expect(themePanel(page)).toHaveCount(0)
}

/** A board with a frame and loose texts: default ink, a chosen colour and paper outside the frame, default ink inside it. */
const INK_BOARD = {
  version: 3,
  title: 'Ink on the table',
  frames: [{ id: 'press', name: 'Pressing', left: 40, top: 40, width: 300, height: 200 }],
  objects: [
    { id: 'inside', type: 'text', text: 'In the frame', left: 80, top: 100, angle: 0, width: 180, height: 40, fontSize: 18, frameId: 'press' },
    { id: 'loose', type: 'text', text: 'Loose note', left: 500, top: 100, angle: 0, width: 180, height: 40, fontSize: 18 },
    { id: 'red', type: 'text', text: 'Red note', left: 500, top: 200, angle: 0, width: 180, height: 40, fontSize: 18, color: '#d92d20' },
    { id: 'paper', type: 'text', text: 'Paper note', left: 500, top: 300, angle: 0, width: 180, height: 60, fontSize: 18, surface: 'card' },
  ],
  viewport: { zoom: 1, panX: 0, panY: 0 },
}
const inkOf = (page: Page, id: string) => page.locator(`.scene-layer [data-id="${id}"] > .scene-text-body`)
const DEFAULT_INK = 'rgb(29, 34, 48)'

/** The sRGB relative luminance of a computed colour (`rgb(…)` or `rgba(…)`), as `isDarkHexColor` measures it. */
const luminanceOf = (locator: Locator, property: 'color' | 'background-color') =>
  locator.evaluate((el, prop) => {
    const [r, g, b] = (getComputedStyle(el).getPropertyValue(prop).match(/[\d.]+/g) ?? []).map(Number)
    const ch = (v = 0) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
  }, property)
/** Light ink or chrome: well clear of the dark threshold (0.28). */
const LIGHT = 0.5

test('switch through all studio themes live without dirtying the board, persist across reload, and support keyboard nav', async ({ page }) => {
  await page.goto('/')
  await expect.poll(() => themeAttr(page)).toBeNull()
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(241, 243, 248)')
  await expect(workspace(page)).toHaveAttribute('data-board-pattern', 'dots')

  const trigger = button(page, 'Theme')
  await trigger.click()
  const panel = page.getByRole('region', { name: 'Theme' })
  await expect(panel).toBeVisible()
  await expect(button(page, 'Current')).toHaveAttribute('aria-pressed', 'true')

  const expected = [
    { name: 'Darkroom Pro', id: 'darkroom', bg: 'rgb(20, 23, 27)', pattern: 'dots' },
    { name: 'Nocturne', id: 'nocturne', bg: 'rgb(19, 22, 26)', pattern: 'dots' },
    { name: 'Studio Dock', id: 'studio-dock', bg: 'rgb(236, 238, 242)', pattern: 'dots' },
    { name: 'Drafting', id: 'drafting', bg: 'rgb(228, 235, 230)', pattern: 'grid' },
    { name: 'Folio', id: 'folio', bg: 'rgb(234, 231, 224)', pattern: 'dots' },
  ] as const

  for (const item of expected) {
    await button(page, item.name).click()
    await expect(panel).toBeVisible()
    await expect(button(page, item.name)).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => themeAttr(page)).toBe(item.id)
    await expect(workspace(page)).toHaveCSS('background-color', item.bg)
    await expect(workspace(page)).toHaveAttribute('data-board-pattern', item.pattern)
    // Paper shadow invariant: never 'none'.
    const paperShadow = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper-shadow').trim())
    expect(paperShadow).not.toBe('')
    expect(paperShadow).not.toBe('none')
  }

  // Switching studio themes never writes or dirties the board or adds an undo step.
  await expect(undoButton(page)).toBeDisabled()
  expect(await snapshotIdb(page)).toEqual({ doc: 'null', updatedAt: null, assets: {} })

  // Step buttons cycle cleanly (Folio -> Current -> Folio -> Drafting).
  await button(page, 'Next theme').click()
  await expect.poll(() => themeAttr(page)).toBeNull()
  await button(page, 'Previous theme').click()
  await expect.poll(() => themeAttr(page)).toBe('folio')
  await button(page, 'Previous theme').click()
  await expect.poll(() => themeAttr(page)).toBe('drafting')

  // Arrow keys move focus across options; Escape closes and returns focus to trigger.
  await button(page, 'Drafting').focus()
  await page.keyboard.press('ArrowDown')
  await expect(button(page, 'Folio')).toBeFocused()
  await page.keyboard.press('Home')
  await expect(button(page, 'Current')).toBeFocused()
  await page.keyboard.press('End')
  await expect(button(page, 'Folio')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeFocused()

  // Persists across reload, and Escape closes the popover even after mouse-only clicks.
  await page.reload()
  await expect.poll(() => themeAttr(page)).toBe('drafting')
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(228, 235, 230)')
  await expect(workspace(page)).toHaveAttribute('data-board-pattern', 'grid')
  await trigger.click()
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('studio theme preserves a saved board appearance and does not interrupt an active text edit', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Appearance').click()
  await button(page, 'Warm paper').click()
  await page.keyboard.press('Escape')
  await waitSaved(page)

  // Start editing text, then switch studio theme: caret stays active and board appearance stays Warm paper.
  await page.keyboard.press('t')
  await page.mouse.click(260, 220)
  await expect.poll(() => editHasFocus(page)).toBe(true)
  await page.keyboard.type('Still typing')

  await button(page, 'Theme').click()
  await button(page, 'Darkroom Pro').click()
  await expect.poll(() => themeAttr(page)).toBe('darkroom')
  await expect.poll(() => editHasFocus(page)).toBe(true)
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(243, 233, 214)')
  await expect(workspace(page)).toHaveAttribute('data-board-pattern', 'none')
  await expect.poll(() => luminanceOf(page.locator('.header'), 'background-color')).toBeLessThan(0.28)
  await button(page, 'Nocturne').click()
  await expect.poll(() => themeAttr(page)).toBe('nocturne')
  await expect.poll(() => editHasFocus(page)).toBe(true)
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(243, 233, 214)')
  await expect.poll(() => luminanceOf(page.locator('.header'), 'background-color')).toBeLessThan(0.28)
})

test('Theme switcher is available on the Boards list and updates /boards live', async ({ browser }, testInfo) => {
  await withBoardsVault(
    browser,
    { boards: [{ fileName: 'studio.yuriful', id: 'board-studio', title: 'Album Moods' }], quickSaves: testInfo },
    async ({ vault, page, errors }) => {
      await page.goto(`${vault.url}/boards`)
      await waitForListReady(page)
      const trigger = button(page, 'Theme')
      await expect(trigger).toBeVisible()
      await trigger.click()
      await button(page, 'Folio').click()
      await expect.poll(() => themeAttr(page)).toBe('folio')
      await expect.poll(() => luminanceOf(page.locator('.header'), 'background-color')).toBeGreaterThan(LIGHT)
      for (const [name, id] of [['Darkroom Pro', 'darkroom'], ['Nocturne', 'nocturne']] as const) {
        await button(page, name).click()
        await expect.poll(() => themeAttr(page)).toBe(id)
        await expect.poll(() => luminanceOf(page.locator('.header'), 'background-color')).toBeLessThan(0.28)
      }
      expect(errors).toEqual([])
    },
  )
})

test('Appearance starts from the backdrop on screen: Darkroom Pro keeps its charcoal, Drafting its grid', async ({ page }) => {
  await page.goto('/')
  await chooseTheme(page, 'Darkroom Pro')
  await button(page, 'Appearance').click()
  const panel = page.getByRole('region', { name: 'Board appearance' })
  await expect(panel.getByLabel('Background')).toHaveValue('#14171b')
  await expect(button(page, 'Default dots')).toHaveAttribute('aria-pressed', 'false')

  // Only the pattern changes: the charcoal stays, and that is what is saved.
  await panel.getByRole('combobox', { name: 'Pattern', exact: true }).selectOption('none')
  await expect.poll(() => storedAppearance(page)).toEqual({ style: { background: '#14171b', pattern: 'none', patternColor: '#2a3038' } })
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(20, 23, 27)')
  await expect(workspace(page)).toHaveAttribute('data-board-pattern', 'none')

  // Reset gives the board back to the theme.
  await button(page, 'Reset appearance').click()
  await expect.poll(() => storedAppearance(page)).toBeUndefined()
  await expect(workspace(page)).toHaveCSS('background-color', 'rgb(20, 23, 27)')
  await expect(workspace(page)).toHaveAttribute('data-board-pattern', 'dots')
  await page.keyboard.press('Escape')

  await chooseTheme(page, 'Drafting')
  await button(page, 'Appearance').click()
  await expect(panel.getByRole('combobox', { name: 'Pattern', exact: true })).toHaveValue('grid')
  await expect(button(page, 'Default dots')).toHaveAttribute('aria-pressed', 'false')
  await panel.getByLabel('Preset name').fill('Drafting grid')
  await button(page, 'Save preset').click()
  // The preset is what is on screen; the board itself still follows the theme.
  await expect.poll(() => storedAppearance(page)).toEqual({
    presets: [{ name: 'Drafting grid', style: { background: '#e4ebe6', pattern: 'grid', patternColor: '#cdd9d1' } }],
  })
  await expect(button(page, 'Drafting grid')).toHaveAttribute('aria-pressed', 'true')
})

test('an open Theme switcher takes the keys from a selected card, and a closed one gives Escape back to crop', async ({ page }) => {
  await openBlank(page)
  await seedRaw(page, 3, INK_BOARD)
  await openApp(page)
  // Selected on the canvas, as a person would: the focus stays with the page.
  const card = (await page.locator('.scene-layer [data-id="loose"]').boundingBox())!
  await page.mouse.click(card.x + card.width / 2, card.y + card.height / 2)
  await expect(layer(page, 'loose')).toHaveAttribute('aria-selected', 'true')

  // A click opens the switcher with the keys on its options.
  await button(page, 'Theme').click()
  await expect(button(page, 'Current')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(button(page, 'Darkroom Pro')).toBeFocused()
  await page.keyboard.press('Delete')
  await page.keyboard.press('Backspace')
  await expect(themePanel(page)).toBeVisible()
  await expect(page.locator('.scene-layer [data-id="loose"]')).toBeVisible()
  await expect(undoButton(page)).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(themePanel(page)).toHaveCount(0)
  await expect(button(page, 'Theme')).toBeFocused()

  // Tabbing on past the last option closes the switcher, so no other panel shares its Escape.
  await button(page, 'Theme').click()
  await button(page, 'Folio').focus()
  await page.keyboard.press('Tab')
  await expect(themePanel(page)).toHaveCount(0)
})

test('Escape closes the Theme switcher during a crop, and the next Escape ends the crop', async ({ page }) => {
  const { doc, assets } = albumSpread()
  await openBlank(page)
  await seedRaw(page, 2, { ...doc }, assets)
  await openApp(page)
  await layer(page, 'front').click()
  await button(page, 'Crop image').click()
  const inspectorTitle = page.locator('.inspector-title')
  await expect(inspectorTitle).toHaveText('Crop image')

  await button(page, 'Theme').focus()
  await page.keyboard.press('Enter')
  await expect(themePanel(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(themePanel(page)).toHaveCount(0)
  await expect(inspectorTitle).toHaveText('Crop image')
  await page.keyboard.press('Escape')
  await expect(inspectorTitle).not.toHaveText('Crop image')
  await expect(undoButton(page)).toBeDisabled()
})

test('Darkroom Pro and Nocturne draw default ink straight on their dark table in chalk, and nothing else', async ({ page }) => {
  await openBlank(page)
  await seedRaw(page, 3, INK_BOARD)
  await openApp(page)
  for (const id of ['loose', 'inside', 'paper']) await expect(inkOf(page, id)).toHaveCSS('color', DEFAULT_INK)

  for (const name of ['Darkroom Pro', 'Nocturne']) {
    await chooseTheme(page, name)
    await expect(workspace(page)).toHaveAttribute('data-canvas-dark', 'true')
    await expect.poll(() => luminanceOf(inkOf(page, 'loose'), 'color'), `loose default ink in ${name}`).toBeGreaterThan(LIGHT)
    await expect(inkOf(page, 'inside')).toHaveCSS('color', DEFAULT_INK)
    await expect(inkOf(page, 'paper')).toHaveCSS('color', DEFAULT_INK)
    await expect(inkOf(page, 'red')).toHaveCSS('color', 'rgb(217, 45, 32)')
  }

  // A light theme draws the stored ink again.
  await chooseTheme(page, 'Studio Dock')
  await expect(workspace(page)).not.toHaveAttribute('data-canvas-dark', /.*/)
  await expect(inkOf(page, 'loose')).toHaveCSS('color', DEFAULT_INK)

  // A board's own light backdrop keeps dark ink under either dark theme.
  await chooseTheme(page, 'Nocturne')
  await button(page, 'Appearance').click()
  await button(page, 'Warm paper').click()
  await page.keyboard.press('Escape')
  await expect(workspace(page)).not.toHaveAttribute('data-canvas-dark', /.*/)
  await expect(inkOf(page, 'loose')).toHaveCSS('color', DEFAULT_INK)
  await chooseTheme(page, 'Darkroom Pro')
  await expect(workspace(page)).not.toHaveAttribute('data-canvas-dark', /.*/)
  await expect(inkOf(page, 'loose')).toHaveCSS('color', DEFAULT_INK)

  // Only the drawing changed: the text keeps the default ink it was stored with.
  await waitSaved(page)
  expect((await storedObject(page, 'loose')).color).toBeUndefined()
})

test('a folder board’s header keeps every control and the save status in the window at 1121 and 1025 px', async ({ browser }) => {
  test.setTimeout(90_000)
  const board: BoardState = {
    title: 'Sleeves',
    frames: [{ id: 'f-notes', name: 'Notes', code: 'F4', left: 40, top: 60, width: 400, height: 300 }],
    objects: [],
  }
  const seed = writeBoardFile(board, { id: 'b-header', savedBy: 'test' })
  if (seed === null) throw new Error('the seed board would not load')
  const vault = await startVaultProcess({ folderName: 'Album-review', seedBoardFile: { fileName: 'Sleeves.board.jsonl', text: seed } })
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  await ownBoardsOnly(context)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let agent: WebSocket | null = null
  try {
    await quickBoardSaves({ page }, test.info())
    await openBoardAddress(page, vault)
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })

    const running = await findRunningVault(vault.folder)
    if (!running) throw new Error('Yuriful is not running')
    const auth = { Authorization: `Bearer ${running.token}` }
    for (let i = 0; i < 100 && !((await (await fetch(`http://127.0.0.1:${running.port}/api/live/context`, { headers: auth })).json()) as { ok: boolean }).ok; i++) {
      await new Promise((r) => setTimeout(r, 100))
    }
    agent = new WebSocket(`ws://127.0.0.1:${running.port}/api/live?role=agent&name=Codex`, { headers: auth })
    await new Promise<void>((resolve, reject) => {
      agent!.once('open', () => resolve())
      agent!.once('error', reject)
    })
    const { vault: key } = (await (await fetch(`http://127.0.0.1:${running.port}/api/vault`, { headers: auth })).json()) as { vault: string }
    const filed = await fetch(`http://127.0.0.1:${running.port}/api/boards/${encodeURIComponent('Sleeves.board.jsonl')}/proposals`, {
      method: 'POST',
      headers: { ...auth, [VAULT_HEADER]: key, [AGENT_HEADER]: 'Codex', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'A checklist', changes: [{ kind: 'add-text', words: 'Sleeve checklist', place: { in: 'F4' } }] }),
    })
    expect(filed.status).toBe(201)
    await expect(page.getByRole('button', { name: 'Proposals, 1 waiting', exact: true })).toBeVisible()
    await expect(page.locator('.agent-status')).toBeVisible()
    await expect(page.locator('.save-status')).toBeVisible()

    const controls = [
      ['Proposals', page.getByRole('button', { name: 'Proposals, 1 waiting', exact: true })],
      ['Appearance', button(page, 'Appearance')],
      ['Canvas options', button(page, 'Canvas options')],
      ['Theme', button(page, 'Theme')],
      ['the agent status', page.locator('.agent-status')],
      ['the save status', page.locator('.save-status')],
    ] as const
    for (const theme of ['Current', 'Darkroom Pro', 'Nocturne', 'Studio Dock', 'Drafting', 'Folio']) {
      await chooseTheme(page, theme)
      for (const width of [1121, 1025]) {
        await page.setViewportSize({ width, height: 800 })
        for (const [name, locator] of controls) {
          const box = await locator.boundingBox()
          expect(box, `${name} in ${theme} at ${width} px`).not.toBeNull()
          expect(box!.x, `${name} starts inside in ${theme} at ${width} px`).toBeGreaterThanOrEqual(0)
          expect(box!.x + box!.width, `${name} ends inside in ${theme} at ${width} px`).toBeLessThanOrEqual(width + 0.5)
        }
        const header = await page.locator('.header').evaluate((el) => [el.scrollWidth, el.clientWidth])
        expect(header[0], `the header overflows in ${theme} at ${width} px`).toBeLessThanOrEqual(header[1]!)
      }
      await page.setViewportSize({ width: 1280, height: 800 })
    }
    expect(errors).toEqual([])
  } finally {
    agent?.close()
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
})

test('layout clearances: floating Boards menu stays clickable, Darkroom Pro Inbox clears Undo at 720px, Folio toolbar clears 400px height, and dock aria-orientation matches layout', async ({ browser }) => {
  test.setTimeout(60_000)
  const board: BoardState = {
    title: 'Sleeves',
    frames: [
      { id: 'f-left', name: 'Left', code: 'F1', left: 40, top: 60, width: 300, height: 200 },
      { id: 'f-right', name: 'Right', code: 'F2', left: 2400, top: 60, width: 300, height: 200 },
    ],
    objects: [{ id: 't-1', type: 'text', left: 80, top: 100, angle: 0, width: 160, fontSize: 16, text: 'Note' }],
  }
  const second: BoardState = { title: 'Posters', frames: [], objects: [] }
  const seed = writeBoardFile(board, { id: 'b-main', savedBy: 'test' })
  const seed2 = writeBoardFile(second, { id: 'b-second', savedBy: 'test' })
  if (!seed || !seed2) throw new Error('failed to seed boards')
  const vault = await startVaultProcess({ folderName: 'Album-review', seedBoardFile: { fileName: 'Sleeves.board.jsonl', text: seed } })
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  await ownBoardsOnly(context)
  const page = await context.newPage()
  try {
    // Write a second board so the Boards menu has a top board above Sleeves.
    const fs = await import('node:fs')
    const path = await import('node:path')
    fs.writeFileSync(path.join(vault.folder, 'boards', 'Posters.board.jsonl'), seed2, 'utf8')
    await quickBoardSaves({ page }, test.info())
    await page.goto(`${vault.url}/b/Sleeves`)
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })

    // 1. aria-orientation reflects horizontal docks vs vertical rails.
    await expect(page.getByRole('toolbar', { name: 'Tools' })).toHaveAttribute('aria-orientation', 'vertical')
    await chooseTheme(page, 'Nocturne')
    await expect(page.getByRole('toolbar', { name: 'Tools' })).toHaveAttribute('aria-orientation', 'horizontal')
    await chooseTheme(page, 'Studio Dock')
    await expect(page.getByRole('toolbar', { name: 'Tools' })).toHaveAttribute('aria-orientation', 'horizontal')

    // 2. Open Boards menu in two-row floating mode (Nocturne at 1025px, Studio Dock at 1025px): first item is top-most under pointer.
    for (const theme of ['Nocturne', 'Studio Dock']) {
      await chooseTheme(page, theme)
      await page.setViewportSize({ width: 1025, height: 800 })
      await page.getByRole('button', { name: 'Boards', exact: true }).click()
      const firstItem = page.locator('.board-menu-list [role="menuitem"]').first()
      await expect(firstItem).toBeVisible()
      const box = (await firstItem.boundingBox())!
      const hitIsMenu = await page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y)
        return !!el?.closest('.board-menu-list')
      }, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
      expect(hitIsMenu, `first Boards menu item unobstructed in ${theme} at 1025 px`).toBe(true)
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 1280, height: 800 })
    }

    // 3. Darkroom Pro Inbox at 720x800: Undo button stays clear of Zoom & Layers.
    await chooseTheme(page, 'Darkroom Pro')
    await expect(page.getByRole('toolbar', { name: 'Tools' })).toHaveAttribute('aria-orientation', 'vertical')
    await page.setViewportSize({ width: 720, height: 800 })
    await button(page, 'Inbox').click()
    await expect(page.locator('.inbox-tray')).toBeVisible()
    const undoBox = (await undoButton(page).boundingBox())!
    const zoomBox = (await page.locator('.controls-right').boundingBox())!
    expect(undoBox.x + undoBox.width).toBeLessThan(zoomBox.x)
    const undoHit = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.controls-left'), {
      x: undoBox.x + undoBox.width / 2,
      y: undoBox.y + undoBox.height / 2,
    })
    expect(undoHit).toBe(true)
    await button(page, 'Inbox').click()

    // 4. Folio short window (1280x400): Wire and Add note tools remain unobstructed by Board map / History.
    await chooseTheme(page, 'Folio')
    await page.setViewportSize({ width: 1280, height: 400 })
    for (const label of ['Wire frames or cards', 'Add note…']) {
      const toolBtn = page.getByRole('button', { name: label, exact: true })
      const box = (await toolBtn.boundingBox())!
      const hitTool = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.toolbar'), {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      })
      expect(hitTool, `${label} unobstructed in Folio at 1280x400`).toBe(true)
    }
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
})
