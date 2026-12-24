/**
 * Real-browser desktop and phone proposal review tests for Repo-to-Board `drop`.
 * Uses a real vault process with the hidden preview browser, isolated temporary folders,
 * and free ports.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addressOf } from '../src/model/boardAddress.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { DOC_VERSION, type BoardDoc } from '../src/model/types.ts'
import { YURIFUL_MJS } from '../server/readingCommand.testkit.ts'
import { getFreePort, launchVault } from '../server/vaultCommand.testkit.ts'
import { waitForBoardReady } from './boardPages.ts'
import { expect, test } from './fixtures.ts'
import { APP_READY_MS, pngBuffer } from './helpers.ts'
import { startPhoneLink, type PhoneLink } from './phoneLink.ts'
import { claimVaultCache } from './vaultProcess.ts'

function runDropCli(
  args: readonly string[],
  cwd: string,
  vaultFolder: string,
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const base = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^(npm_lifecycle_event|init_cwd)$/i.test(name)),
    )
    const child = spawn(process.execPath, [YURIFUL_MJS, ...args], {
      cwd,
      env: { ...base, YURIFUL_VAULT: vaultFolder },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    child.once('error', reject)
    child.once('close', (code) => resolve({ code, out, err }))
  })
}

test('desktop proposal review: drop from foreign cwd, inspect details and both previews, and accept all @vault-process', async ({ browser }) => {
  test.setTimeout(90_000)
  const cache = claimVaultCache()
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-drop-desktop-'))
  const folder = path.join(parent, 'Studio')
  const foreignRepo = path.join(parent, 'foreign repo')
  fs.mkdirSync(folder, { recursive: true })
  fs.mkdirSync(path.join(foreignRepo, 'shots'), { recursive: true })
  fs.writeFileSync(path.join(foreignRepo, 'shots', 'after.png'), pngBuffer(320, 200, 1, 'quadrants'))

  const port = await getFreePort()
  const proc = await launchVault(folder, port, ['--init', '--device', 'test'], {
    env: { ...process.env, ...cache.env },
  })
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  try {
    const boardFile = 'Review Board.board.jsonl'
    const boardPath = path.join(folder, 'boards', boardFile)
    const seedDoc: BoardDoc = {
      version: DOC_VERSION,
      title: 'Review Board',
      frames: [
        { id: 'f-review', name: 'Review', code: 'F1', left: 60, top: 60, width: 680, height: 600, layout: 'masonry', columns: 2 },
      ],
      objects: [
        { type: 'text', id: 'tx-seed', code: 'T1', frameId: 'f-review', left: 80, top: 80, width: 300, fontSize: 18, angle: 0, text: 'Existing review note', surface: 'card' },
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    const seedText = writeBoardFile(seedDoc, { id: 'board-drop-desktop', savedBy: 'test' })
    if (!seedText) throw new Error('Could not serialize seed board')
    fs.writeFileSync(boardPath, seedText, 'utf8')

    const dropped = await runDropCli(
      [
        'drop', 'Review Board',
        '--frame', 'Review',
        '--image', './shots/after.png',
        '--title', 'Toolbar polish',
        '--note', 'Fixed header wrap on narrow screens.',
        '--agent', 'RepoBot',
        '--model', 'Opus 5',
        '--run', 'drop-run-42',
        '--reason', 'Check toolbar wrap fix',
      ],
      foreignRepo,
      folder,
    )
    expect(dropped.code, dropped.err).toBe(0)
    expect(dropped.err).toBe('')

    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    await page.goto(`${proc.url}${addressOf(boardFile)}`)
    await waitForBoardReady(page, 'Review Board')

    await page.getByRole('button', { name: /^Proposals, 2 waiting/ }).click()
    const panel = page.getByRole('complementary', { name: 'Proposals' })
    await expect(panel).toBeVisible()

    // Reason, model/agent/run details, and dropped changes.
    await expect(panel.locator('.proposal-reason')).toHaveText('Check toolbar wrap fix')
    await expect(panel.locator('.proposal-author')).toHaveText('Opus 5')
    await panel.getByText('Details', { exact: true }).click()
    const details = panel.locator('.proposal-details')
    await expect(details).toContainText('RepoBot')
    await expect(details).toContainText('Passed')
    await expect(details.locator('[title="drop-run-42"]')).toBeVisible()

    await expect(panel.locator('.proposal-row')).toHaveCount(2)
    await expect(panel).toContainText('Adds text in “Review”')
    await expect(panel).toContainText('Toolbar polish')
    await expect(panel).toContainText('Fixed header wrap on narrow screens.')
    await expect(panel).toContainText('Adds an image in “Review”')

    // Preview image loads cleanly in both Close view and Overview.
    const closeBtn = panel.getByRole('button', { name: 'Close view' })
    const overviewBtn = panel.getByRole('button', { name: 'Overview' })
    await expect(closeBtn).toHaveAttribute('aria-pressed', 'true')
    const previewImg = panel.locator('.proposal-preview-open img').first()
    await expect(previewImg).toBeVisible()
    await expect.poll(() => previewImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
    expect(await previewImg.getAttribute('src')).toContain('/preview/close')

    await overviewBtn.click()
    await expect(overviewBtn).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => previewImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
    expect(await previewImg.getAttribute('src')).toContain('/preview/overview')

    // Accept all places both the text card and picture onto the board and saves cleanly.
    await panel.getByRole('button', { name: 'Accept all' }).click()
    await expect(panel.getByText('Nothing waiting.')).toBeVisible()
    await expect(page.locator('.scene-layer [data-id]').filter({ hasText: 'Toolbar polish' })).toBeVisible()
    await expect(page.locator('.scene-layer img')).toHaveCount(1)

    await expect.poll(() => {
      const read = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      return read.ok ? read.board.objects.length : 0
    }).toBe(3)
    const saved = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.board.objects.some((o) => o.type === 'text' && o.frameId === 'f-review' && o.text.includes('Toolbar polish') && o.text.includes('Fixed header wrap on narrow screens.'))).toBe(true)
      expect(saved.board.objects.some((o) => o.type === 'image' && o.frameId === 'f-review')).toBe(true)
    }
    expect(errors).toEqual([])
  } finally {
    await context.close()
    await proc.stop().catch(() => proc.kill())
    cache.release()
    fs.rmSync(parent, { recursive: true, force: true })
  }
})

test('phone proposal review: drop into frame, inspect waiting bar and proposal sheet, and accept to disk @vault-process', async ({ browser }) => {
  test.setTimeout(90_000)
  const cache = claimVaultCache()
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-drop-phone-'))
  const folder = path.join(parent, 'Studio')
  const foreignRepo = path.join(parent, 'foreign repo')
  fs.mkdirSync(folder, { recursive: true })
  fs.mkdirSync(path.join(foreignRepo, 'shots'), { recursive: true })
  fs.writeFileSync(path.join(foreignRepo, 'shots', 'mobile.png'), pngBuffer(240, 160, 2, 'quadrants'))

  const port = await getFreePort()
  const proc = await launchVault(folder, port, ['--init', '--device', 'test'], {
    env: { ...process.env, ...cache.env },
  })
  let link: PhoneLink | null = null
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
    storageState: { cookies: [], origins: [] },
  })
  try {
    const boardFile = 'Mobile Review.board.jsonl'
    const boardPath = path.join(folder, 'boards', boardFile)
    const seedDoc: BoardDoc = {
      version: DOC_VERSION,
      title: 'Mobile Review',
      frames: [
        { id: 'f-review', name: 'Review', code: 'F1', left: 40, top: 40, width: 420, height: 600, layout: 'column' },
      ],
      objects: [
        { type: 'text', id: 'tx-seed', code: 'T1', frameId: 'f-review', left: 60, top: 60, width: 300, fontSize: 20, angle: 0, text: 'Initial mobile note', surface: 'card' },
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    const seedText = writeBoardFile(seedDoc, { id: 'board-drop-phone', savedBy: 'test' })
    if (!seedText) throw new Error('Could not serialize seed board')
    fs.writeFileSync(boardPath, seedText, 'utf8')

    link = await startPhoneLink(folder, test.info().project.use.baseURL!)
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    await page.goto(link.url + addressOf(boardFile))
    await expect(page.locator('.phone-top h1')).toHaveText('Mobile Review', { timeout: APP_READY_MS })
    await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)

    const dropped = await runDropCli(
      [
        'drop', 'Mobile Review',
        '--frame', 'Review',
        '--image', './shots/mobile.png',
        '--title', 'Mobile spacing',
        '--note', 'Tightened card gap on phone.',
        '--agent', 'RepoBot',
        '--reason', 'Check mobile touch spacing',
      ],
      foreignRepo,
      folder,
    )
    expect(dropped.code, dropped.err).toBe(0)
    expect(dropped.err).toBe('')

    const waitingBtn = page.getByRole('button', { name: '1 waiting' })
    await expect(waitingBtn).toBeVisible({ timeout: 10_000 })
    await waitingBtn.tap()

    const sheet = page.getByRole('dialog', { name: 'Proposal' })
    await expect(sheet).toBeVisible()
    await expect(sheet).toContainText('RepoBot')
    await expect(sheet).toContainText('Check mobile touch spacing')
    await expect(sheet).toContainText('Adds text in “Review”')
    await expect(sheet).toContainText('Mobile spacing')
    await expect(sheet).toContainText('Tightened card gap on phone.')
    await expect(sheet).toContainText('Adds an image in “Review”')

    // Wait past DecisionSheet's 400ms accidental-tap guard, then tap Accept.
    await page.waitForTimeout(500)
    await sheet.getByRole('button', { name: 'Accept' }).tap()
    await expect(sheet).toHaveCount(0)
    await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)

    const saved = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.board.objects.some((o) => o.type === 'text' && o.frameId === 'f-review' && o.text.includes('Mobile spacing') && o.text.includes('Tightened card gap on phone.'))).toBe(true)
      expect(saved.board.objects.some((o) => o.type === 'image' && o.frameId === 'f-review')).toBe(true)
    }
    expect(errors).toEqual([])
  } finally {
    await context.close()
    link?.close()
    await proc.stop().catch(() => proc.kill())
    cache.release()
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
