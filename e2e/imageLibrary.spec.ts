import fs from 'node:fs'
import path from 'node:path'
import { callTool } from '../server/readingTools.ts'
import { weights } from '../server/modelWeights.ts'
import { readBoardFile } from '../src/model/boardFile.ts'
import { waitForBoardReady, withBoardsVault } from './boardPages.ts'
import { searchBox, searchResults, selectedLayerIds } from './boardSearchPages.ts'
import { test, expect } from './fixtures.ts'
import { pngBuffer } from './helpers.ts'

test('a picture keeps both descriptions outside board history and opens a visual match across boards', async ({browser}) => {
  await withBoardsVault(browser, {}, async ({page, vault, errors}) => {
    const tool = async (name:string, args:object) => {
      const result = await callTool(vault.folder,name,args,{agent:'Studio'})
      expect(result.isError, result.text).toBe(false)
      return result.text
    }
    const board = 'Paper study'
    for (const title of [board, 'Reprint']) {
      const image = path.join(vault.folder, title + '.png')
      fs.writeFileSync(image, pngBuffer(title === board ? 400 : 420, 260, 1, 'quadrants'))
      await tool('create_board',{title,request:'Check the colours',outline:'## Samples\n![' + (title === board ? '' : 'Print') + '](<' + image.replaceAll('\\','/') + '>)'})
    }
    const file = path.join(vault.folder,'boards',board + '.board.jsonl')
    const before = fs.readFileSync(file,'utf8')
    const data = readBoardFile(before)
    if (!data.ok) throw Error(data.detail)
    const photo = data.board.objects[0]!
    if (photo.type !== 'image') throw Error('Missing photo')
    expect(await tool('claim_images',{})).toContain(photo.assetId)
    await tool('describe_image',{asset:photo.assetId, description:'Bright mosaic'})
    await page.goto(vault.url + '/boards')
    await page.getByRole('link',{name:board,exact:true}).click()
    await waitForBoardReady(page,board)
    const tile = page.locator('.scene-layer [data-id="' + photo.id + '"]')
    await expect(tile).toBeVisible()
    const b = (await tile.boundingBox())!
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
    await page.getByRole('button',{name:'Image details',exact:true}).click()
    await expect(page.getByTestId('agent-description')).toHaveText('Bright mosaic')
    await expect(page.getByLabel('Main colours').getByRole('listitem').nth(3)).toBeVisible()
    const draft = page.getByLabel('Your description')
    const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/api/images/details'))
    await draft.fill('Silkscreen underlay')
    await draft.blur()
    expect((await saved).ok()).toBe(true)
    const read = await tool('read_item',{board,item:photo.id})
    expect(read).toContain('Silkscreen underlay')
    expect(read).toContain('Bright mosaic')
    expect(fs.readFileSync(file,'utf8')).toBe(before)
    await page.getByRole('button',{name:'Find similar',exact:true}).click()
    if (await weights().catch(() => null)) {
      const match = page.locator('.similar-match')
      await expect(match).toContainText('Reprint')
      await expect.poll(() => match.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
      const id = (await match.getAttribute('href'))!.split('#')[1]
      await match.click()
      await waitForBoardReady(page,'Reprint')
      await expect.poll(() => selectedLayerIds(page)).toEqual([id])
    } else {
      await expect(page.getByText(/model:install/)).toBeVisible()
    }
    await page.goto(vault.url + '/boards')
    await searchBox(page).fill('mosaic silkscreen')
    const original = searchResults(page).locator('a[href$="#' + photo.id + '"]')
    await original.click()
    await waitForBoardReady(page,board)
    await page.getByRole('button',{name:'Image details',exact:true}).click()
    await expect(draft).toHaveValue('Silkscreen underlay')
    // The first write has landed but its response hasn't. Reverting to the
    // original words still needs a second write, even after closing the panel.
    const route = '**/api/images/details?*'
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(route, async r => {
      const response = await r.fetch()
      await held
      await r.fulfill({response})
    }, {times:1})
    await draft.fill('Temporary words')
    await draft.blur()
    const readPicture = () => tool('read_item',{board,item:photo.id})
    const warns = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload',{cancelable:true})))
    try {
      await expect.poll(readPicture).toContain('Temporary words')
      await draft.fill('Silkscreen underlay')
      await draft.press('Escape')
      await expect(draft).toHaveCount(0)
      expect(await warns()).toBe(true)
    } finally { release() }
    await expect.poll(readPicture).toContain('Silkscreen underlay')
    await expect.poll(warns).toBe(false)
    await page.getByRole('button',{name:'Image details',exact:true}).click()
    await expect(draft).toHaveValue('Silkscreen underlay')
    // A reload with the caret still in the field must send the last keystroke.
    await draft.fill('Silkscreen underlay, second edition')
    page.once('dialog', dialog => void dialog.accept())
    await page.reload()
    await expect.poll(() => tool('read_item',{board,item:photo.id})).toContain('second edition')
    expect(errors).toEqual([])
  })
})
