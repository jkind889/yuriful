import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { callTool } from '../server/readingTools.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { makeImage, makeText } from '../src/model/reading/reading.testkit.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import { waitForBoardReady, withBoardsVault } from './boardPages.ts'
import { expect, test } from './fixtures.ts'
import { pagePixels, pngBuffer, undoButton, waitAutosaveQuiet } from './helpers.ts'

const board = 'Sleeves'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const preview = (page: Page) => page.getByRole('region', { name: 'Preview' }).locator('canvas')
const picture = (page: Page) => preview(page).evaluate(c => {
  const el = c as HTMLCanvasElement
  return [el.width, el.height, el.toDataURL().length]
})

async function open(page: Page, folder: string, url: string) {
  const assetId = 'sleeveproof01'
  const file = path.join(folder, 'boards', board + '.board.jsonl')
  const png = imageFileName({ id: assetId, name: 'cover.png', type: 'image/png' })
  fs.mkdirSync(path.join(folder, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'assets', png), pngBuffer(280, 280, 31, 'quadrants'))
  const text = writeBoardFile({ title: board, frames: [], objects: [
    makeImage('cover', { assetId, left: 140, top: 110, sourceWidth: 280, sourceHeight: 280, code: 'K4' }),
    makeText('type', 'FIELD NOTES', { left: 530, top: 130, fontSize: 32, width: 260, code: 'X9' }),
    makeText('credit', 'Photographs by Aki', { left: 530, top: 295, fontSize: 20, width: 230, code: 'A3' }),
  ] }, { id: 'sleeves-board', savedBy: 'Studio' })
  if (!text) throw Error('Invalid fixture')
  fs.writeFileSync(file, text)
  await page.goto(url + '/b/' + board)
  await waitForBoardReady(page, board)
  const disk = () => fs.readFileSync(file, 'utf8')
  const saved = () => {
    const r = readBoardFile(disk())
    if (!r.ok) throw Error('Could not read the saved board')
    return r.board
  }
  const tool = async (name: string, args: object) => {
    const r = await callTool(folder, name, { board, ...args }, { agent: 'Studio', run: 'A' })
    expect(r.isError, r.text).toBe(false)
    return r.text
  }
  return { disk, saved, tool }
}

test('three arrangements compare independently, the chosen one is a single undo and the others stay open', async ({ browser }, info) => {
  await withBoardsVault(browser, { quickSaves: info }, async ({ page, vault, errors }) => {
    const { tool, saved, disk } = await open(page, vault.folder, vault.url)
    const before = disk()
    await button(page, 'Versions').click()
    await button(page, 'Ask for 3 arrangements').click()
    await page.getByRole('textbox', { name: 'Creative direction' }).fill('Try three placements for the credit.')
    await button(page, 'Post request').click()
    const request = page.getByRole('article', { name: 'Agent request' })
    await expect(request).toContainText('three placements')
    const id = await request.getAttribute('data-request')
    expect(await tool('list_requests', {})).toContain('three arrangements')
    const arrangements = []
    for (const [reason, place] of [
      ['Beneath the photo', { below: 'K4' }],
      ['Beside the title', { beside: 'X9' }],
      ['Under the title', { below: 'X9' }],
    ] as const) {
      const result = await tool('propose_changes', { reason, changes: [{ kind: 'move', items: ['A3'], place }] })
      arrangements.push(/Proposal ([\w-]+)/.exec(result)![1])
    }
    await tool('answer_request', { id, words: 'Three placements.', arrangements })
    await button(page, 'Compare arrangements').click()
    await expect(preview(page)).toBeVisible()
    const first = await picture(page)
    await page.getByRole('combobox', { name: 'Compare with' }).selectOption({ label: 'Beside the title' })
    await expect(page.getByRole('region', { name: 'Reference' }).locator('canvas')).toBeVisible()
    await page.getByRole('button', { name: /Under the title/ }).click()
    await expect(button(page, 'Accept version')).toBeEnabled()
    expect(await picture(page)).not.toEqual(first)
    // Moving just the credit must not make the unchanged cover look larger.
    // Its coloured squares cross the horizontal centre of both drawings.
    const edges = []
    for (const sheet of await page.locator('.versions-stage .version-sheet').all()) {
      const box = (await sheet.boundingBox())!
      const { data, width } = await pagePixels(page, box.x, box.y + box.height / 2, box.width, 1)
      const xs = []
      for (let x = 0; x < width; x++) {
        const rgb = data.subarray(4 * x, 4 * x + 3)
        if (Math.max(...rgb) - Math.min(...rgb) > 80) xs.push(x)
      }
      expect(xs.length).toBeGreaterThan(30)
      edges.push({ start: xs[0]!, end: xs.at(-1)! })
    }
    expect(edges).toHaveLength(2)
    expect(Math.abs(edges[0]!.start - edges[1]!.start)).toBeLessThan(3)
    expect(Math.abs(edges[0]!.end - edges[1]!.end)).toBeLessThan(3)
    await page.keyboard.press('Escape')
    await expect(request).toBeVisible()
    expect(disk()).toBe(before)
    await expect(undoButton(page)).toBeDisabled()

    await page.getByRole('button', { name: 'Proposals, 3 waiting' }).click()
    await page.locator('section.proposal').filter({ hasText: 'Beneath the photo' }).getByText('View version').click()
    await expect(preview(page)).toBeVisible()
    expect(await picture(page)).toEqual(first)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Proposals, 3 waiting' }).click()
    // The reply normally owns its keys. After accepting, Undo belongs to the board.
    await button(page, 'Compare arrangements').press('Enter')
    await expect(button(page, 'Accept version')).toBeEnabled()
    await button(page, 'Accept version').press('Enter')
    await expect(page.getByRole('dialog', { name: 'Versions' })).toHaveCount(0)
    const credit = () => saved().objects.find(o => o.id === 'credit')!
    await expect.poll(() => credit().left).toBe(140)
    expect(credit().top).toBeGreaterThan(390)
    await expect(page.getByRole('button', { name: 'Proposals, 2 waiting' })).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect.poll(() => credit().left).toBe(530)
    await expect(undoButton(page)).toBeDisabled()
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(() => credit().left).toBe(140)
    // The request and the waiting list arrive independently. Let the reply
    // appear first, then release the list without touching the canvas.
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/boards/*/proposals', async route => {
      await held
      await route.continue()
    })
    await page.reload()
    await waitForBoardReady(page, board)
    await expect(request).toContainText('Three placements.')
    release()
    await expect(page.getByRole('button', { name: 'Proposals, 2 waiting' })).toBeVisible()
    await button(page, 'Compare arrangements').click({ timeout: 5000 })
    await expect(page.locator('.versions-strip button')).toHaveCount(2)
    expect(errors).toEqual([])
  })
})

test('scrubbing to a deleted picture reads its original file and cannot edit the hidden board', async ({ browser }, info) => {
  await withBoardsVault(browser, { quickSaves: info }, async ({ page, vault, errors }) => {
    const { saved, disk } = await open(page, vault.folder, vault.url)
    await page.locator('[data-layer-id="cover"]').click()
    await page.keyboard.press('Delete')
    await expect.poll(() => saved().objects.length).toBe(2)
    await page.reload()
    await waitForBoardReady(page, board)
    await page.locator('[data-layer-id="type"]').click()
    const before = disk()
    const writes: string[] = []
    page.on('request', r => { if (r.method() !== 'GET' && r.url().includes('/save')) writes.push(r.url()) })
    await button(page, 'Versions').click()
    const slider = page.getByRole('slider', { name: 'Saved changes' })
    await expect(slider).toBeEnabled()
    await expect(preview(page)).toBeVisible()
    const last = await picture(page)
    const pic = page.waitForResponse(r => r.url().includes('/api/assets/') && r.ok())
    await slider.press('Home')
    await pic
    await expect(preview(page)).toBeVisible()
    const past = await picture(page)
    expect(past).not.toEqual(last)
    await expect(page.getByText(/picture missing/)).toHaveCount(0)
    await page.getByRole('dialog').getByRole('button', { name: 'Zoom in' }).click()
    await page.keyboard.press('Delete')
    await page.keyboard.press('Control+z')
    await button(page, 'Latest').click()
    await expect(preview(page)).toBeVisible()
    expect(await picture(page)).toEqual(last)
    await button(page, 'Close versions').click()
    await waitAutosaveQuiet(page, info)
    expect(writes).toEqual([])
    expect(disk()).toBe(before)
    await expect(undoButton(page)).toBeDisabled()
    expect(errors).toEqual([])
  })
})
