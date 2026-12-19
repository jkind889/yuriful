import fs from 'node:fs'
import path from 'node:path'
import { callTool } from '../server/readingTools.ts'
import { requests } from '../server/requests.ts'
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
    const words = 'Dark ink\n\n    Pale paper\n\n* **Star**\n\nSecond draft'
    const id = captureId(await tool('capture',{text:words}))
    await tool('propose_capture',{id, board:title})
    expect(fs.readFileSync(file,'utf8')).toBe(before)
    expect(await tool('list_stash',{})).toContain(id)
    await page.goto(vault.url + '/b/' + title)
    await waitForBoardReady(page,title)
    await page.getByRole('button',{name:/Proposals, 1 waiting/}).click()
    await page.getByRole('button',{name:'Accept all',exact:true}).click()
    const card = page.locator('.scene-layer [data-id="inbox-' + id + '"]')
    await expect(card).toContainText('* **Star**')
    await expect(card.locator('pre')).toHaveCount(0)
    const waiting = async () => (await tool('list_stash',{})).includes(id)
    await expect.poll(waiting).toBe(false)
    await undoButton(page).click()
    await expect(card).toHaveCount(0)
    await expect.poll(waiting).toBe(true)
    await redoButton(page).click()
    await expect.poll(waiting).toBe(false)
    await page.reload()
    await waitForBoardReady(page,title)
    await expect(card).toContainText('* **Star**')
    const saved = readBoardFile(fs.readFileSync(file,'utf8'))
    expect(saved.ok && saved.board.objects[0]).toMatchObject({ text: words })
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
    const sorted = await callTool(vault.folder,'sort_stash',{id,group:'Sleeves'})
    expect(sorted.isError,sorted.text).toBe(false)
    const button = (name:string) => page.getByRole('button',{name,exact:true})
    await page.goto(vault.url + '/boards')
    await button('Stash').click()
    const tile = page.locator('.inbox-card').filter({hasText:'Blue.png'})
    await expect(page.getByRole('heading',{name:'Sleeves'})).toBeVisible()
    await expect(tile.locator('img')).toBeVisible()
    await expect(tile).toHaveAttribute('draggable','false')
    await button('Close Stash').click()
    await page.getByRole('link',{name:title,exact:true}).click()
    await waitForBoardReady(page,title)
    await button('Stash').click()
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
    await button('Stash').click()
    await expect(page.getByText('Nothing in your Stash yet.')).toBeVisible()
    await expect(placed).toBeVisible()
    expect(errors).toEqual([])
  })
})

test('the full Stash protects the selected card and Escape returns to the tray', async ({browser}) => {
  await withBoardsVault(browser, {boards:[{...seed,note:'Original note'}]}, async ({page,vault,errors}) => {
    await page.goto(vault.url + '/b/' + title)
    await waitForBoardReady(page,title)
    const note = page.locator('.scene-layer [data-id="txt-board-pocket"]')
    const box = (await note.boundingBox())!
    await page.mouse.click(box.x + 8,box.y + 8)
    await page.getByRole('button',{name:'Stash',exact:true}).click()
    await page.getByRole('button',{name:'Open Stash',exact:true}).click()
    await expect(page.locator('.inbox-board')).toBeFocused()
    await page.keyboard.press('Delete')
    await page.keyboard.press('Escape')
    await expect(page.locator('.inbox-tray')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.inbox')).toHaveCount(0)
    await expect(note).toHaveCount(1)
    expect(errors).toEqual([])
  })
})

test('a refused capture and the next draft both survive closing and reopening the tray', async ({browser}) => {
  await withBoardsVault(browser, {boards:[seed]}, async ({page,vault,errors}) => {
    await page.goto(vault.url + '/b/' + title)
    await waitForBoardReady(page,title)
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/stash', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      await held
      await route.fulfill({ status:409, json:{ok:false,detail:'Could not save these words.'} })
    })
    const open = page.getByRole('button',{name:'Stash',exact:true})
    await open.click()
    const input = page.locator('.inbox-words')
    await input.fill('First words')
    await input.press('Enter')
    await expect(page.locator('.inbox-sending')).toBeVisible()
    await input.fill('Second draft')
    await page.getByRole('button',{name:'Close Stash'}).click()
    const replied = page.waitForResponse(r => r.url().endsWith('/api/stash') && r.status() === 409)
    release()
    await replied
    await open.click()
    await expect(input).toHaveValue('Second draft')
    await expect(page.locator('.inbox-recovery')).toContainText('First words')
    await page.unroute('**/api/stash')
    await page.locator('.inbox-recovery button').click()
    await expect(input).toHaveValue('First words')
    await input.press('Enter')
    await expect(page.locator('.inbox-card')).toContainText('First words')
    await page.locator('.inbox-recovery button').click()
    await expect(input).toHaveValue('Second draft')
    await input.press('Enter')
    await expect(page.locator('.inbox-card')).toHaveCount(2)
    expect(errors).toEqual([])
  })
})

test('Stash migrates legacy inbox/ silently with no count badge while Inbox surfaces vault-wide agent activity', { tag: '@board-order' }, async ({ browser }) => {
  await withBoardsVault(browser, {
    boards: [
      { fileName: 'Home.board.jsonl', id: 'board-home', title: 'Home', note: 'Home card' },
      { fileName: 'Target.board.jsonl', id: 'board-target', title: 'Target', note: 'Target card' },
    ],
  }, async ({ page, vault, errors }) => {
    // Simulate a pre-upgrade vault that has legacy inbox/ and no stash/ yet.
    fs.rmSync(path.join(vault.folder, 'stash'), { recursive: true, force: true })
    const legacyDir = path.join(vault.folder, 'inbox', '.captures')
    fs.mkdirSync(legacyDir, { recursive: true })
    const legacyId = 'a'.repeat(32)
    fs.writeFileSync(path.join(legacyDir, legacyId + '.json'), JSON.stringify({
      id: legacyId, text: 'Legacy reference note', source: 'Phone', created: Date.now() - 10_000, group: '',
    }))

    // Create all four agent activity kinds across the vault:
    // 1. Pending proposal on Target
    const prop = await callTool(vault.folder, 'propose_changes', {
      board: 'Target', reason: 'Add layout note',
      changes: [{ kind: 'add-text', words: 'Proposed line' }],
    }, { agent: 'Studio', run: 'p1' })
    expect(prop.isError, prop.text).toBe(false)

    // 2. Agent question on Home
    const asked = await callTool(vault.folder, 'ask_question', {
      board: 'Home', items: ['txt-board-home'], words: 'Keep serif or sans?', choices: ['Serif', 'Sans'],
    }, { agent: 'Studio' })
    expect(asked.isError, asked.text).toBe(false)

    // 3. New unread agent-created board
    const made = await callTool(vault.folder, 'create_board', {
      title: 'Agent Spread', request: 'Explore posters', outline: '## Posters\nlayout: column\n\nPoster study',
    }, { agent: 'Studio', run: 'b1' })
    expect(made.isError, made.text).toBe(false)

    // 4. Completed request on Home (owner creates request, agent answers)
    const homeRead = readBoardFile(fs.readFileSync(path.join(vault.folder, 'boards', 'Home.board.jsonl'), 'utf8'))
    if (!homeRead.ok) throw Error(homeRead.detail)
    const createdReq = requests(vault.folder, {
      id: 'board-home',
      doc: { ...homeRead.board, version: 3, viewport: { zoom: 1, panX: 0, panY: 0 } },
    }, null, {
      action: 'create', target: { ids: ['txt-board-home'] }, words: 'Check spacing', x: 300, y: 120,
    })
    if (!('card' in createdReq) || !createdReq.card) throw Error('Expected created request card')
    const ans = await callTool(vault.folder, 'answer_request', {
      board: 'Home', id: createdReq.card.id, words: 'Spacing looks balanced.',
    }, { agent: 'Studio' })
    expect(ans.isError, ans.text).toBe(false)

    // Open Home: verify Stash migrated legacy inbox/ -> stash/, has NO count badge, and sits left of Inbox.
    await page.goto(vault.url + '/b/Home')
    await waitForBoardReady(page, 'Home')
    const stashBtn = page.getByRole('button', { name: 'Stash', exact: true })
    const inboxBtn = page.getByRole('button', { name: /Inbox, 4 items/ })
    await expect(stashBtn).toBeVisible()
    await expect(inboxBtn).toBeVisible()
    await expect(page.getByTestId('agent-inbox-count')).toHaveText('4')
    expect((await stashBtn.boundingBox())!.x).toBeLessThan((await inboxBtn.boundingBox())!.x)

    await stashBtn.click()
    await expect(page.locator('.inbox-card')).toContainText('Legacy reference note')
    expect(fs.existsSync(path.join(vault.folder, 'stash', '.captures', legacyId + '.json'))).toBe(true)
    expect(fs.existsSync(path.join(vault.folder, 'inbox'))).toBe(false)
    await page.getByRole('button', { name: 'Close Stash' }).click()

    // Open Agent Inbox popover with a card selected: Delete must not remove the selected card.
    const homeCard = page.locator('.scene-layer [data-id="txt-board-home"]')
    const cardBox = (await homeCard.boundingBox())!
    await page.mouse.click(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2)
    await inboxBtn.click()
    const panel = page.getByRole('dialog', { name: 'Inbox' })
    await expect(panel).toBeVisible()
    await page.keyboard.press('Delete')
    await expect(panel).toBeVisible()
    await expect(homeCard).toBeVisible()
    await expect(panel).not.toContainText('Legacy reference note')
    await expect(panel).toContainText('Add layout note')
    await expect(panel).toContainText('Keep serif or sans?')
    await expect(panel).toContainText('Agent Spread')
    await expect(panel).toContainText('Spacing looks balanced.')

    // Focus the unread Agent Spread row before tab 2 clears it, then confirm Ctrl+X still cannot cut the selected card.
    await panel.getByRole('link', { name: /Agent Spread/ }).focus()

    // In a second tab on /boards: Mark all read syncs badge/rows back to tab 1, and renaming Target updates tab 1's link.
    const page2 = await page.context().newPage()
    try {
      await page2.goto(vault.url + '/boards')
      await page2.getByRole('button', { name: /Inbox, 4 items/ }).click()
      await page2.getByRole('dialog', { name: 'Inbox' }).getByRole('button', { name: 'Mark all read' }).click()
      await expect(page.getByTestId('agent-inbox-count')).toHaveText('2')
      await expect(panel).not.toContainText('Agent Spread')
      await expect(panel).not.toContainText('Spacing looks balanced.')
      await expect(panel).toContainText('Add layout note')
      await expect(panel).toContainText('Keep serif or sans?')
      await page.keyboard.press('Control+x')
      await expect(panel).toBeVisible()
      await expect(homeCard).toBeVisible()

      // Rename Target from /boards in tab 2 and confirm Home's open Inbox refreshes its link live.
      await page2.getByRole('button', { name: 'Actions for Target', exact: true }).click()
      await page2.getByRole('menuitem', { name: 'Rename' }).click()
      const renameInput = page2.getByRole('textbox', { name: 'Board title' })
      await renameInput.fill('Renamed Target')
      await renameInput.press('Enter')
      await expect(page2.getByRole('link', { name: 'Renamed Target', exact: true })).toBeVisible()
      await expect(panel.getByRole('link', { name: /Add layout note/ })).toHaveAttribute('href', '/b/Renamed%20Target?proposals=1')
    } finally {
      await page2.close()
    }

    // Clicking the proposal for Renamed Target jumps directly to /b/Renamed%20Target with Proposals open and strips ?proposals=1.
    await panel.getByText('Add layout note').click()
    await waitForBoardReady(page, 'Renamed Target')
    await expect(page).toHaveURL(/\/b\/Renamed%20Target$/)
    await expect(page.getByRole('complementary', { name: 'Proposals' })).toBeVisible()
    expect(errors).toEqual([])
  })
})
