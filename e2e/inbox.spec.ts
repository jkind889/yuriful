import fs from 'node:fs'
import path from 'node:path'
import { callTool } from '../server/readingTools.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { waitForBoardReady, withBoardsVault } from './boardPages.ts'
import { expect, test } from './fixtures.ts'
import { pngBuffer, redoButton, undoButton } from './helpers.ts'

const title = 'Pocket'
const seed = { fileName: title + '.board.jsonl', id: 'board-pocket', title }
const captureId = (text: string) => {
  const id = text.match(/\b[a-f0-9]{32}\b/)?.[0]
  if (!id) throw Error(text)
  return id
}

test('a proposed capture waits for approval and follows the saved board through Undo and Redo', async ({ browser }, info) => {
  await withBoardsVault(browser, { boards:[seed], quickSaves:info }, async ({page,vault,errors}) => {
    const tool = async (name:string, args:object) => {
      const result = await callTool(vault.folder,name,args,{agent:'Studio'})
      expect(result.isError,result.text).toBe(false)
      return result.text
    }
    const file = path.join(vault.folder,'boards',seed.fileName)
    const before = fs.readFileSync(file,'utf8')
    const words = 'Navy **ink** on a label'
    const id = captureId(await tool('capture',{text:words}))
    await tool('propose_capture',{id, board:title})
    expect(fs.readFileSync(file,'utf8')).toBe(before)
    expect(await tool('list_inbox',{})).toContain(id)
    await page.goto(vault.url + '/b/' + title)
    await waitForBoardReady(page,title)
    await page.getByRole('button',{name:/Proposals, 1 waiting/}).click()
    await page.getByRole('button',{name:'Accept all',exact:true}).click()
    const card = page.locator('.scene-layer [data-id="inbox-' + id + '"]')
    await expect(card).toContainText(words)
    const waiting = async () => (await tool('list_inbox',{})).includes(id)
    await expect.poll(waiting).toBe(false)
    await undoButton(page).click()
    await expect(card).toHaveCount(0)
    await expect.poll(waiting).toBe(true)
    await redoButton(page).click()
    await expect.poll(waiting).toBe(false)
    await page.reload()
    await waitForBoardReady(page,title)
    await expect(card).toContainText(words)
    const saved = readBoardFile(fs.readFileSync(file,'utf8'))
    expect(saved.ok && saved.board.objects.filter(o => o.id === 'inbox-' + id)).toHaveLength(1)
    expect(errors).toEqual([])
  })
})

test('a grouped picture dragged from the tray goes back on immediate Undo and stays in its layout on Redo', async ({browser}) => {
  await withBoardsVault(browser, {}, async ({page,vault,errors}) => {
    const file = path.join(vault.folder,'boards',seed.fileName)
    const source = writeBoardFile({
      title, frames:[{id:'f', name:'Covers', layout:'column', left:440, top:180, width:340, height:240}],
      objects:[{id:'note',type:'text',text:'First printing',frameId:'f',left:456,top:196,fontSize:22,width:308,angle:0}],
    }, {id:seed.id,savedBy:'Studio'})
    if (!source) throw Error('Bad fixture')
    fs.writeFileSync(file,source)
    const image = path.join(vault.folder,'Blue.png')
    fs.writeFileSync(image,pngBuffer(350,210,1,'quadrants'))
    const id = captureId((await callTool(vault.folder,'capture',{image})).text)
    const sorted = await callTool(vault.folder,'sort_inbox',{id,group:'Sleeves'})
    expect(sorted.isError,sorted.text).toBe(false)
    const button = (name:string) => page.getByRole('button',{name,exact:true})
    await page.goto(vault.url + '/boards')
    await button('Inbox').click()
    const tile = page.locator('.inbox-card').filter({hasText:'Blue.png'})
    await expect(page.getByRole('heading',{name:'Sleeves'})).toBeVisible()
    await expect(tile.locator('img')).toBeVisible()
    await expect(tile).toHaveAttribute('draggable','false')
    await button('Close inbox').click()
    await page.getByRole('link',{name:title,exact:true}).click()
    await waitForBoardReady(page,title)
    await button('Inbox').click()
    const note = page.locator('.scene-layer [data-id="note"]')
    await expect(tile.locator('img')).toBeVisible()
    await expect(page.getByRole('heading',{name:'Sleeves'})).toBeVisible()
    const slot = (await note.boundingBox())!
    const host = page.locator('.canvas-host')
    const box = (await host.boundingBox())!
    await tile.dragTo(host, {targetPosition:{x:slot.x + slot.width / 2 - box.x, y:slot.y + 4 - box.y}})
    const placed = page.locator('.scene-layer [data-id="inbox-' + id + '"]')
    await expect(placed).toBeVisible()
    await expect(tile).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(tile).toBeVisible()
    await expect(placed).toHaveCount(0)
    await redoButton(page).click()
    await expect(placed).toBeVisible()
    await expect(tile).toHaveCount(0)
    await expect.poll(() => {
      const saved = readBoardFile(fs.readFileSync(file,'utf8'))
      return saved.ok && saved.board.objects.map(o => [o.id,o.frameId])
    }).toEqual([['inbox-' + id,'f'], ['note','f']])
    await page.reload()
    await waitForBoardReady(page,title)
    await button('Inbox').click()
    await expect(page.getByText('Nothing waiting.')).toBeVisible()
    await expect(placed).toBeVisible()
    expect(errors).toEqual([])
  })
})
