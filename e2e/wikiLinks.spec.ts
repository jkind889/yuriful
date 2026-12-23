import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { makeFrame, makeText, makeWire } from '../src/model/reading/reading.testkit.ts'
import type { Scene } from '../src/model/types.ts'
import { waitForBoardReady, withBoardsVault } from './boardPages.ts'
import { expect, test } from './fixtures.ts'
import { quickBoardSaves, redoButton, undoButton, waitAutosaveQuiet } from './helpers.ts'

function put(folder: string, title: string, scene: Scene) {
  const text = writeBoardFile({ title, ...scene }, { id: 'board-' + title, savedBy: 'Studio' })
  if (!text) throw Error('Invalid board fixture')
  const file = path.join(folder, 'boards', title + '.board.jsonl')
  fs.writeFileSync(file, text)
  return () => {
    const read = readBoardFile(fs.readFileSync(file, 'utf8'))
    if (!read.ok) throw Error('Could not reopen ' + title)
    return read.board
  }
}

const notePath = (dir: string, name: string) => path.join(dir, 'notes', name + '.md')
function note(dir: string, name: string, content: string) {
  fs.mkdirSync(path.join(dir, 'notes'), {recursive:true})
  fs.writeFileSync(notePath(dir, name), content)
}

const card = (page: Page, id: string) => page.locator('.scene-layer [data-id="' + id + '"]')
const layer = (page: Page, id: string) => page.locator('[data-layer-id="' + id + '"]')
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true })

async function follow(page: Page, id: string, prefix = '[[') {
  const pos = await card(page,id).evaluate((el, search) => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let t = text.nextNode(); t; t = text.nextNode()) {
      const start = t.textContent?.indexOf(search) ?? -1
      if (start < 0) continue
      const range = document.createRange()
      range.setStart(t, start + 2)
      range.setEnd(t, start + 3)
      const r = range.getBoundingClientRect()
      return [r.x + r.width / 2, r.y + r.height / 2] as const
    }
    throw Error('No written link')
  }, prefix)
  await page.keyboard.down('Control')
  try { await page.mouse.click(...pos) } finally { await page.keyboard.up('Control') }
}

test('X2 renames follow two open boards, including Undo and the next save on the linked board', async ({browser}, info) => {
  await withBoardsVault(browser, {quickSaves: info}, async ({page, context, vault, errors}) => {
    const dir = vault.folder
    const raw = '\uFEFF**Paper**  \r\n\r\n[[**Pocket**]] / [[Studio#Ink]]\r\n'
    note(dir, 'Pocket', 'Gatefold')
    note(dir, 'Plan', raw)
    const source = put(dir, 'Studio', {
      frames:[makeFrame('frame', { name:'Ink', left:430, top:300 })],
      objects:[makeText('note', 'Gatefold', { noteFile:'Pocket.md',left:180,top:120 }),
        makeText('local','[[Studio#Ink]]',{left:180,top:220})],
    })
    const linked = put(dir, 'Wall', { frames:[], objects:[
      makeText('plain','[[Pocket]] / [[Studio#Ink]]',{left:140,top:120,width:480}),
      makeText('plan','cached',{noteFile:'Plan.md',left:140,top:250,width:480}),
    ] })
    const other = await context.newPage()
    other.on('pageerror', err => errors.push(err.message))
    await quickBoardSaves({page:other}, info)
    await other.goto(vault.url+'/b/Wall')
    await waitForBoardReady(other, 'Wall')
    await expect(card(other,'plan')).toContainText('[[Studio#Ink]]')
    await page.goto(vault.url+'/b/Studio')
    await waitForBoardReady(page, 'Studio')
    await layer(page, 'note').click()
    await field(page, 'File').fill('Sleeve')
    await field(page, 'File').press('Enter')
    await expect(card(other,'plain')).toContainText('[[Sleeve]]')
    await expect(card(other,'plan')).toContainText('[[Sleeve]]')
    await layer(page,'frame').click()
    await field(page,'Name').fill('Foil')
    await field(page,'Name').press('Enter')
    let resume!: () => void
    const held = new Promise<void>(resolve => { resume = resolve })
    for (const [action, name] of [[null,'Foil'],[undoButton(page),'Ink'],[redoButton(page),'Foil']] as const) {
      if (action && name === 'Foil') {
        // While the linked tab checks the new revision, make a real edit there.
        await other.route('**/api/boards/Wall.board.jsonl', async route => {
          const response = await route.fetch()
          await held
          await route.fulfill({ response })
        }, { times: 1 })
      }
      if (action) await action.click()
      const link = '[[Studio#' + name + ']]'
      await expect(card(page,'local')).toContainText(link)
      await expect(card(other,'plain')).toContainText(link)
      await expect(card(other,'plan')).toContainText(link)
      expect(fs.readFileSync(notePath(dir,'Plan'),'utf8')).toBe(raw.replace('Pocket','Sleeve').replace('Ink',name))
      expect(source().frames[0]!.name).toBe(name)
    }
    await other.bringToFront()
    const box = (await card(other,'plain').boundingBox())!
    await other.mouse.move(box.x + 34, box.y + 12)
    await other.mouse.down()
    await other.mouse.move(box.x + 96, box.y + 12, { steps: 5 })
    await other.mouse.up()
    await waitAutosaveQuiet(other, info)
    resume()
    await expect.poll(() => linked().objects[0]?.left).toBeGreaterThan(140)
    await other.reload()
    await waitForBoardReady(other,'Wall')
    await expect(card(other,'plain')).toContainText('[[Sleeve]] / [[Studio#Foil]]')
    await expect(card(other,'plan')).toContainText('[[Sleeve]] / [[Studio#Foil]]')
    expect(errors).toEqual([])
  })
})

test('X1, X4 a missing note is created beside the source once and can be followed after reload', async ({browser}, info) => {
  await withBoardsVault(browser, {quickSaves:info}, async ({page,vault,errors}) => {
    const board = put(vault.folder,'Studio', {frames:[],objects:[
      makeText('a','[[Sleeve]]',{left:180,top:200}),
    ]})
    await page.goto(vault.url+'/b/Studio')
    await waitForBoardReady(page,'Studio')
    await follow(page,'a')
    await expect(field(page,'File')).toHaveValue('Sleeve')
    await expect.poll(() => board().objects.length).toBe(2)
    const placed = board().objects[1]!
    expect(placed).toMatchObject({ type:'text',noteFile:'Sleeve.md' })
    expect(placed.left).toBeGreaterThan(420)
    expect(Math.abs(placed.top - 200)).toBeLessThan(2)
    expect(fs.readFileSync(notePath(vault.folder,'Sleeve'),'utf8')).toBe('')
    await page.reload()
    await waitForBoardReady(page,'Studio')
    await follow(page,'a')
    await expect(field(page,'File')).toHaveValue('Sleeve')
    expect(board().objects).toHaveLength(2)
    expect(errors).toEqual([])
  })
})

test('X1, X3, X5 a note links back to the wired card and an unplaced note, then follows its frame reference', async ({browser}, info) => {
  await withBoardsVault(browser, { quickSaves: info }, async ({page, vault, errors}) => {
    const dir = vault.folder
    note(dir, 'Proof', '[[Wall#Ink]]')
    note(dir, 'Pressing', 'Check [[Proof|the proofs]]')
    const read = put(dir, 'Studio', {
      frames: [],
      objects: [
        makeText('sleeve', 'Back cover', {left:120, top:240}),
        makeText('proof', '[[Wall#Ink]]', {left:500, top:240, noteFile:'Proof.md'}),
      ],
      wires: [makeWire('line', 'sleeve', 'proof')],
    })
    put(dir, 'Wall', { frames:[makeFrame('ink', { name:'Ink', left:300, top:200 })], objects:[] })
    await page.goto(vault.url + '/b/Studio')
    await waitForBoardReady(page, 'Studio')
    await layer(page, 'proof').click()
    const panel = page.locator('.inspector')
    await expect(panel).toContainText('Linked from')
    await expect(panel).toContainText('Back cover')
    await panel.locator('.linked-unplaced').filter({hasText:'Pressing'}).getByRole('button', {name:'Insert note here'}).click()
    await expect(field(page, 'File')).toHaveValue('Pressing')
    await expect.poll(() => read().objects.length).toBe(3)
    const added = read().objects.find(o => o.type === 'text' && o.noteFile === 'Pressing.md')!
    const before = await card(page, 'proof').boundingBox()
    await follow(page, added.id)
    await expect(field(page,'File')).toHaveValue('Proof')
    expect(fs.readFileSync(notePath(dir, 'Proof'), 'utf8')).toBe('[[Wall#Ink]]')
    // openAt centres the card after the inspector has settled, two paints after selection.
    await expect.poll(async () => (await card(page, 'proof').boundingBox())?.y).not.toBe(before?.y)
    await follow(page, 'proof')
    await waitForBoardReady(page, 'Wall')
    await expect(field(page, 'Name')).toHaveValue('Ink')
    expect(errors).toEqual([])
  })
})

test('X1 a rotated link on the next line never creates the note named on the line above', async ({ browser }, info) => {
  await withBoardsVault(browser, { quickSaves: info }, async ({ page, vault }) => {
    note(vault.folder, 'Proof', 'Text')
    put(vault.folder, 'Plan', { frames: [], objects: [
      makeText('plan', '[[Pressing notes]]\n[[Proof]]', { left: 180, top: 200, width: 340, angle: 20, fontSize: 20 }),
      makeText('proof', 'Text', { noteFile: 'Proof.md', left: 540, top: 200 }),
    ] })
    await page.goto(vault.url + '/b/Plan')
    await waitForBoardReady(page, 'Plan')
    await follow(page, 'plan', '[[Proof')
    await expect(field(page, 'File')).toHaveValue('Proof')
    expect(fs.existsSync(notePath(vault.folder, 'Pressing notes'))).toBe(false)
  })
})

test('X2 a save already in flight when the other board renames a frame keeps the new words', async ({ browser }, info) => {
  await withBoardsVault(browser, { quickSaves: info }, async ({ page, context, vault, errors }) => {
    const read = put(vault.folder, 'Plan', { frames: [], objects: [
      makeText('plan', 'See [[Studio#Ink]]', { left: 180, top: 200, width: 480 }),
    ] })
    put(vault.folder, 'Studio', { frames: [makeFrame('ink', { name: 'Ink', left: 80, top: 120 })], objects: [] })
    const studio = await context.newPage()
    await quickBoardSaves({ page: studio }, info)
    await studio.goto(vault.url + '/b/Studio')
    await waitForBoardReady(studio, 'Studio')
    await page.goto(vault.url + '/b/Plan')
    await waitForBoardReady(page, 'Plan')
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const save = '**/api/boards/Plan.board.jsonl/save'
    await page.route(save, async route => {
      await held
      await route.continue()
    }, { times: 1 })
    const sending = page.waitForRequest(save)
    try {
      const box = (await card(page, 'plan').boundingBox())!
      await page.mouse.dblclick(box.x + 20, box.y + 10)
      await expect(page.locator('.scene-layer [contenteditable="true"].ProseMirror')).toBeVisible()
      await page.keyboard.press('Control+End')
      await page.keyboard.insertText(' for the back cover')
      await page.keyboard.press('Escape')
      await sending
      await layer(studio, 'ink').click()
      await field(studio, 'Name').fill('Foil')
      await field(studio, 'Name').press('Enter')
      await expect(card(page, 'plan')).toContainText('Foil')
    } finally { release() }
    const words = 'See [[Studio#Foil]] for the back cover'
    await expect.poll(() => {
      const item = read().objects[0]
      return item?.type === 'text' ? item.text : null
    }).toBe(words)
    await page.reload()
    await waitForBoardReady(page, 'Plan')
    await expect(card(page, 'plan')).toHaveText(words)
    expect(errors).toEqual([])
  })
})
