/**
 * Slice 2c in a real browser, two things the given tests do not settle.
 *
 * - The view with a vault (rules 18 and 26): panning and zooming write nothing to the vault, and a
 *   reload in the same browser opens the board where it was left. The given test of the same rules
 *   pans by about as much as its zoom moves the card, so its check that the card moved cannot pass;
 *   this one pans across instead.
 * - Yuriful coming back (rule 29): the edit made while it was stopped saves in the same page, which
 *   neither reloads itself nor raises the leave warning (hot reload is off in a vault).
 */
import { acquireWarmedContext, expect, test } from './fixtures.ts'
import fs from 'node:fs'
import { APP_READY_MS, AUTOSAVE_QUIET_MS, drag, sceneToPage } from './helpers.ts'
import { openBoardAddress, ownBoardsOnly, readVaultBoard, snapshotVaultHistory, startVaultProcess, waitVaultSaved } from './vaultProcess.ts'

test('rules 18 and 26: a pan and a zoom change no byte in the vault, and a reload opens the same view', async ({ browser }) => {
  test.setTimeout(60_000)
  const vault = await startVaultProcess({ folderName: 'View Vault' })
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  await ownBoardsOnly(context)
  try {
    const page = await context.newPage()
    await openBoardAddress(page, vault)
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    const at = await sceneToPage(page, { zoom: 1, panX: 0, panY: 0 })
    const pt = at(200, 220)
    await page.keyboard.press('t')
    await page.mouse.click(pt.x, pt.y)
    await page.keyboard.type('Anchor')
    await page.keyboard.press('Escape')
    await waitVaultSaved(page, vault.folderName)
    await expect.poll(() => readVaultBoard(vault.folder)?.parsed.board.objects.length ?? 0).toBe(1)
    const before = readVaultBoard(vault.folder)!
    const history = snapshotVaultHistory(vault.folder)
    const card = page.locator(`.scene-layer [data-id="${before.parsed.board.objects[0]!.id}"]`)
    const boxBefore = (await card.boundingBox())!

    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await expect(page.locator('.zoom-readout')).toHaveText('125%')
    await page.keyboard.down('Space')
    await drag(page, { x: 640, y: 400 }, { x: 900, y: 600 })
    await page.keyboard.up('Space')
    const boxMoved = (await card.boundingBox())!
    expect(Math.hypot(boxMoved.x - boxBefore.x, boxMoved.y - boxBefore.y)).toBeGreaterThan(100)

    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(fs.readFileSync(before.filePath).equals(before.bytes)).toBe(true)
    expect(snapshotVaultHistory(vault.folder)).toBe(history)

    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await waitVaultSaved(page, vault.folderName)
    await expect(page.locator('.zoom-readout')).toHaveText('125%')
    const boxAfter = (await card.boundingBox())!
    expect(Math.abs(boxAfter.x - boxMoved.x)).toBeLessThanOrEqual(2)
    expect(Math.abs(boxAfter.y - boxMoved.y)).toBeLessThanOrEqual(2)
    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(fs.readFileSync(before.filePath).equals(before.bytes)).toBe(true)
    expect(snapshotVaultHistory(vault.folder)).toBe(history)
  } finally {
    await context.close()
    await vault.cleanup()
  }
})

test('rule 29: when Yuriful comes back the edit saves in the same page, which never reloads itself or warns about leaving', { tag: '@vault-process' }, async ({ browser }) => {
  test.setTimeout(90_000)
  const vault = await startVaultProcess({ folderName: 'Comeback Vault' })
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  await ownBoardsOnly(context)
  try {
    const page = await context.newPage()
    const dialogs: string[] = []
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type())
      void dialog.dismiss() // a leave warning dismissed keeps the page, so the marker alone would not catch it
    })
    let navigations = 0
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations++
    })
    // What the console shows while the page loads (hot reload off: nothing that is an error or a warning).
    const loadConsole: string[] = []
    const onConsole = (m: { type(): string; text(): string }) => loadConsole.push(`${m.type()}: ${m.text()}`)
    page.on('console', onConsole)

    await openBoardAddress(page, vault)
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    const at = await sceneToPage(page, { zoom: 1, panX: 0, panY: 0 })
    const first = at(200, 220)
    await page.keyboard.press('t')
    await page.mouse.click(first.x, first.y)
    await page.keyboard.type('Before the stop')
    await page.keyboard.press('Escape')
    await waitVaultSaved(page, vault.folderName)
    page.off('console', onConsole)
    console.log(`Console while the vault page loaded:\n${loadConsole.join('\n') || '(nothing)'}`)
    expect(loadConsole.filter((line) => line.startsWith('error') || line.startsWith('warning'))).toEqual([])
    navigations = 0
    await page.evaluate(() => {
      ;(window as unknown as { yurifulMarker?: string }).yurifulMarker = 'the same page'
    })

    await vault.stop()
    const second = at(200, 360)
    await page.keyboard.press('t')
    await page.mouse.click(second.x, second.y)
    await page.keyboard.type('While Yuriful was stopped')
    await page.keyboard.press('Escape')
    await expect(page.locator('.save-status')).toContainText('Can’t reach Yuriful', { timeout: 15_000 })

    await vault.restart()
    await waitVaultSaved(page, vault.folderName, 40_000)
    // A page that reloads itself does so a moment after Yuriful answers again; give it the time to.
    await page.waitForTimeout(1_200)

    expect(await page.evaluate(() => (window as unknown as { yurifulMarker?: string }).yurifulMarker)).toBe('the same page')
    expect(navigations).toBe(0)
    expect(dialogs).toEqual([])
    const texts = readVaultBoard(vault.folder)!.parsed.board.objects.map((o) => (o as { text?: string }).text)
    expect(texts).toEqual(['Before the stop', 'While Yuriful was stopped'])
  } finally {
    await context.close()
    await vault.cleanup()
  }
})
