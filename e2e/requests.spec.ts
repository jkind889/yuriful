import fs from 'node:fs'
import path from 'node:path'
import { callTool } from '../server/readingTools.ts'
import { readBoardFile } from '../src/model/boardFile.ts'
import { waitForBoardReady, withBoardsVault } from './boardPages.ts'
import { test, expect } from './fixtures.ts'
import { drag, pngBuffer, undoButton } from './helpers.ts'

test('a pin follows the original through crop and Undo, and its request receives a linked proposal and a question', {tag: '@board-order'}, async ({browser}) => {
  await withBoardsVault(browser, {}, async ({page, vault, errors}) => {
    const image = path.join(vault.folder, 'stock.png')
    fs.writeFileSync(image, pngBuffer(400, 260, 1, 'quadrants'))
    const board = 'Paper study'
    const tool = async (name: string, args: object) => {
      const result = await callTool(vault.folder, name, args, {agent:'Studio',run:'print'})
      expect(result.isError, result.text).toBe(false)
      return result
    }
    await tool('create_board', {title:board, request:'Paper choices', outline:'## Samples\nlayout: column\n![Stock](<' + image.replaceAll('\\','/') + '>)'})
    const file = path.join(vault.folder,'boards',board + '.board.jsonl')
    const record = () => {
      const data = readBoardFile(fs.readFileSync(file,'utf8'))
      if (!data.ok) throw Error(data.detail)
      const photo = data.board.objects[0]!
      if (photo.type !== 'image') throw Error('Missing photo')
      return photo
    }
    const item = record().id
    await page.goto(vault.url + '/boards')
    await page.getByRole('link',{name:board,exact:true}).click()
    await waitForBoardReady(page,board)
    const tile = page.locator('.scene-layer [data-id="' + item + '"]')
    await expect(tile).toBeVisible()
    const b = (await tile.boundingBox())!
    const select = () => page.mouse.click(b.x + b.width * .36,b.y + b.height * .45)
    await select()
    const button = (name:string) => page.getByRole('button',{name,exact:true})
    await button('Annotation').click()
    const a = {x:b.x + .78*b.width, y:b.y + .25*b.height}
    const end = {x:b.x + .94*b.width, y:b.y + .45*b.height}
    await drag(page,a,end,{hold:true})
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(page.locator('.pin-marker')).toHaveCount(0)
    await button('Annotation').click()
    await drag(page,a,end)
    const words = page.getByRole('dialog', { name: 'Annotation' }).getByRole('textbox')
    await words.fill('Dry edges')
    await button('Save annotation').click()
    await expect.poll(() => record().pins?.[0]?.words).toBe('Dry edges')
    const pin = page.locator('.pin-marker').first()
    await expect(pin).toHaveAttribute('data-outside','false')
    // The crop puts both pins on the same point on its right edge.
    await button('Annotation').click()
    await drag(page,{ x:b.x + .60*b.width, y:a.y },{ x:b.x + .73*b.width, y:end.y })
    await words.fill('Rough grain')
    await button('Save annotation').click()
    await expect.poll(() => record().pins?.length).toBe(2)
    await button('Crop image').click()
    await drag(page,{x:b.x+b.width,y:b.y+b.height/2},{x:b.x+b.width*.55,y:b.y+b.height/2})
    await page.keyboard.press('Enter')
    await expect(pin).toHaveAttribute('data-outside','true')
    await expect(pin).toHaveAccessibleName('Choose from 2 annotations')
    await expect.poll(() => record().crop?.width ?? 400).toBeLessThan(300)
    const result = await tool('read_item',{board,item})
    expect(result.text).toContain('Dry edges')
    expect(result.pins).toMatchObject([{outside:true,words:'Dry edges',mimeType:'image/png'},{outside:true,words:'Rough grain',mimeType:'image/png'}])
    for (const note of ['Dry edges','Rough grain']) {
      await page.locator('.pin-marker').last().click()
      await page.getByRole('button',{name:new RegExp(note)}).click()
      await expect(words).toHaveValue(note)
      await button('Cancel').click()
    }
    await undoButton(page).click()
    await expect(pin).toHaveAttribute('data-outside','false')
    await expect.poll(() => record().crop).toBeUndefined()
    await page.reload()
    await waitForBoardReady(page,board)
    await pin.click()
    await expect(button('Delete annotation')).toHaveText('Delete')
    await button('Ask about this area').click()
    await page.getByRole('dialog', { name: 'Ask agent' }).getByRole('textbox').fill('What makes the edge look dry?')
    await button('Post request').click()
    const card = page.getByRole('article',{name:'Agent request'})
    await expect(card).toContainText('look dry')
    const id = await card.getAttribute('data-request')
    const saved = fs.readFileSync(file,'utf8')
    const grip = button('Move request')
    const box = (await grip.boundingBox())!
    const from = { x:box.x + box.width / 2, y:box.y + box.height / 2 }
    const to = { x:from.x, y:from.y + 80 }
    const top = async () => (await grip.boundingBox())!.y
    await drag(page,from,to,{hold:true})
    await expect.poll(top).toBeCloseTo(box.y + 80,0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect.poll(top).toBeCloseTo(box.y,0)
    const moved = page.waitForResponse(r => r.url().includes('/requests?') && r.request().method() === 'POST')
    await drag(page,from,to)
    expect((await moved).ok()).toBe(true)
    await expect.poll(top).toBeCloseTo(box.y + 80,0)
    await expect(undoButton(page)).toBeDisabled()
    await page.reload()
    await waitForBoardReady(page,board)
    await expect(grip).toBeVisible()
    await expect.poll(top).toBeCloseTo(box.y + 80,0)
    // The agent and connector both follow the region through Replace and Undo.
    const original = record().pins![0]!.region
    const checkRegion = async () => {
      const region = record().pins![0]!.region
      expect((await tool('list_requests',{board})).text).toContain(JSON.stringify(region))
      const dot = (await page.locator('.request-line circle').boundingBox())!
      const mark = (await pin.boundingBox())!
      expect(dot.x + dot.width/2).toBeCloseTo(mark.x + mark.width/2,0)
      expect(dot.y + dot.height/2).toBeCloseTo(mark.y + mark.height/2,0)
    }
    await select()
    const chooser = page.waitForEvent('filechooser')
    await button('Replace image').click()
    await (await chooser).setFiles({name:'large.png',mimeType:'image/png',buffer:pngBuffer(800,520,1,'quadrants')})
    await expect.poll(() => record().pins![0]!.region.x).toBeCloseTo(original.x*2,1)
    await checkRegion()
    await undoButton(page).click()
    await expect.poll(() => record().pins![0]!.region).toEqual(original)
    await checkRegion()
    await page.reload()
    await waitForBoardReady(page,board)
    await expect(card).toBeVisible()
    const requests = (await tool('list_requests',{board})).text
    expect(requests).toContain(id)
    expect(requests).toContain('source pixels')
    await tool('claim_request',{board,id})
    await expect(card).toContainText('Claimed by Studio')
    const proposed = await tool('propose_changes',{board,reason:'Add technique', changes:[{kind:'add-text',words:'Dry brush'}]})
    const proposal = /Proposal ([\w-]+)/.exec(proposed.text)![1]
    await tool('answer_request',{board,id,words:'Less ink on the roller.',proposal})
    await expect(card).toContainText('Less ink')
    await button('View proposal').click()
    await expect(page.locator('section.proposal[data-proposal="' + proposal + '"]')).toBeVisible()
    await page.keyboard.press('Escape')
    await tool('ask_question',{board,items:[item],words:'Which stock?',choices:['Matte','Satin']})
    await button('Satin').click()
    await expect.poll(async () => (await tool('list_replies',{})).text).toContain('Reply: Satin')
    await expect(undoButton(page)).toBeDisabled()
    await page.reload()
    await waitForBoardReady(page,board)
    await expect(card).toContainText('Less ink')
    await expect(page.getByText('You chose Satin')).toBeVisible()
    expect(fs.readFileSync(file,'utf8')).toBe(saved)
    expect(errors).toEqual([])
  })
})
