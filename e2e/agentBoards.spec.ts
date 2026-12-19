import fs from 'node:fs'
import path from 'node:path'
import { vaultFonts } from '../server/vaultFonts.ts'
import { callTool } from '../server/readingTools.ts'
import { readBoardFile } from '../src/model/boardFile.ts'
import { retitleBoardInPage, waitForBoardReady, waitForListReady, withBoardsVault } from './boardPages.ts'
import { expect, test } from './fixtures.ts'
import { pngBuffer } from './helpers.ts'
import { waitVaultSaved } from './vaultProcess.ts'

test('an answer arrives unread, fits the actual words on open and keeps its origin after an edit', { tag: ['@board-order', '@vault-process'] }, async ({ browser }) => {
  await withBoardsVault(browser, {}, async ({ vault, page, errors }) => {
    const image = path.join(vault.folder, 'sun.png')
    fs.writeFileSync(image, pngBuffer(120, 80))
    const outline = `## Light\nlayout: column\n\n### Amber\n${'Warm tones and soft light. '.repeat(6)}\n\n![Sunlit room](<${image.replaceAll('\\', '/')}>)\n*Morning sun*`
    const previewed = await callTool(vault.folder, 'preview_board', { outline }, { agent: 'Studio', run: 'study' })
    expect(previewed.isError, previewed.text).toBe(false)
    const result = await callTool(vault.folder, 'create_board', {
      title: 'Sleeve study', request: 'Show me a warm palette', outline,
    }, { agent: 'Studio', run: 'study' })
    expect(result.isError, result.text).toBe(false)
    await page.goto(`${vault.url}/boards`)
    await waitForListReady(page)
    const row = page.locator('.board-row').filter({ hasText: 'Show me a warm palette' })
    await expect(row).toContainText('Made by Studio')
    await expect(row).toContainText('Unread')
    await row.getByRole('link', { name: 'Sleeve study' }).click()
    await waitForBoardReady(page, 'Sleeve study')
    const records = () => {
      const files = path.join(vault.folder, 'boards')
      const file = fs.readdirSync(files).find(f => f.startsWith('Sleeve') && f.endsWith('.board.jsonl'))!
      const read = readBoardFile(fs.readFileSync(path.join(files, file), 'utf8'))
      if (!read.ok) throw new Error(read.detail)
      return read.board.objects
    }
    const [text, photo, caption] = records()
    const tile = (id: string) => page.locator(`.scene-layer [data-id="${id}"]`)
    await expect(tile(caption!.id)).toContainText('Morning sun')
    const words = (await tile(text!.id).boundingBox())!
    const picture = (await tile(photo!.id).boundingBox())!
    expect(picture.y).toBeGreaterThan(words.y + words.height)
    expect((await tile(caption!.id).boundingBox())!.y).toBeGreaterThan(picture.y + picture.height)
    const follow = async (board: string, words: string) => {
      const who = { agent: 'Studio', run: 'next' }
      const changes = [{ kind: 'words', item: text!.id, words }]
      const looked = await callTool(vault.folder, 'preview_proposal', { board }, who)
      expect(looked.isError, looked.text).toBe(false)
      const shown = await callTool(vault.folder, 'preview_proposal', { board, changes }, who)
      expect(shown.isError, shown.text).toBe(false)
      return callTool(vault.folder, 'follow_up', { board, reason: 'Shorten the note', changes }, who)
    }
    expect((await follow('Sleeve study', 'Unaccepted')).text).toContain('waits')
    await expect(page.getByRole('button', { name: /Proposals/i })).toBeVisible()
    await retitleBoardInPage(page, 'Sleeve print')
    await waitVaultSaved(page, vault.folderName)
    await page.reload()
    await waitForBoardReady(page, 'Sleeve print')
    expect(records()[1]).toMatchObject({ agentDescription: 'Sunlit room' })
    await page.goto(`${vault.url}/boards`)
    await expect(row).toContainText('Sleeve print')
    await expect(row).not.toContainText('Unread')
    // Renaming saved measured card positions, but nobody edited those cards.
    expect((await follow('Sleeve print', 'Brighter')).text).toContain('applied')
    expect(records()[0]).toMatchObject({ text: 'Brighter' })
    expect(errors).toEqual([])
  })
})

test('a styled freeform draft keeps its geometry after opening, saving and reloading', { tag: ['@board-order', '@vault-process'] }, async ({ browser }) => {
  await withBoardsVault(browser, {}, async ({ vault, page, errors }) => {
    const image = path.join(vault.folder, 'scene.png')
    fs.writeFileSync(image, pngBuffer(120, 80))
    const draft = {
      outline: `## Set\nStation\n\n![Platform](<${image.replaceAll('\\', '/')}>)\n*After midnight*`,
      style: {
        background: '#badaee', pattern: 'none', font: 'serif', color: '#213144',
        frames: [{ name: 'Set', freeform: true, left: 100, top: 120, width: 840, height: 420,
          cards: [{ left: 40, top: 130, width: 280, fontSize: 32 }, { left: 360, top: 35, width: 450, fontSize: 16 }] }],
      },
    }
    const previewed = await callTool(vault.folder, 'preview_board', draft)
    expect(previewed.isError, previewed.text).toBe(false)
    const result = await callTool(vault.folder, 'create_board', { ...draft, title: 'Platform', request: 'Plan the shot' })
    expect(result.isError, result.text).toBe(false)
    await page.goto(`${vault.url}/boards`)
    await waitForListReady(page)
    await page.getByRole('link', { name: 'Platform', exact: true }).click()
    await waitForBoardReady(page, 'Platform')
    await retitleBoardInPage(page, 'Night shoot')
    await waitVaultSaved(page, vault.folderName)
    await page.reload()
    await waitForBoardReady(page, 'Night shoot')
    const read = readBoardFile(fs.readFileSync(path.join(vault.folder, 'boards', 'Night shoot.board.jsonl'), 'utf8'))
    if (!read.ok) throw Error(read.detail)
    expect(read.board.appearance?.style).toMatchObject({ background: '#badaee', pattern: 'none' })
    const [text, photo, caption] = read.board.objects
    expect(text).toMatchObject({ left: 140, top: 250, font: 'serif', fontSize: 32, color: '#213144' })
    expect(photo).toMatchObject({ left: 460, top: 155, scaleX: 3.75, scaleY: 3.75 })
    expect(caption).toMatchObject({ captionOf: photo!.id, fontSize: 16 })
    const box = (id: string) => page.locator(`.scene-layer [data-id="${id}"]`).boundingBox()
    const pic = (await box(photo!.id))!
    expect(pic.x).toBeGreaterThan((await box(text!.id))!.x)
    expect((await box(caption!.id))!.y).toBeGreaterThan(pic.y + pic.height)
    expect(errors).toEqual([])
  })
})

test('rename_board renames an open board live and refuses while the tab is busy', { tag: ['@board-order'] }, async ({ browser }) => {
  await withBoardsVault(browser, {}, async ({ vault, page, errors }) => {
    await page.goto(`${vault.url}/new`)
    await waitForBoardReady(page)
    await retitleBoardInPage(page, 'Draft notes')
    await waitVaultSaved(page, vault.folderName)
    await expect(page).toHaveURL(/\/b\/Draft%20notes$/)

    // Personal boards never show Allow direct edits in Canvas options.
    await page.getByRole('button', { name: 'Canvas options' }).click()
    await expect(page.getByRole('checkbox', { name: 'Allow direct edits' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    // Focusing the board title marks the tab busy, so an agent rename is refused cleanly.
    const titleInput = page.getByLabel('Board title')
    await titleInput.click()
    const busyReply = await callTool(vault.folder, 'rename_board', { board: 'Draft notes', title: 'Renamed while busy' }, { agent: 'Studio', run: 'r1' })
    expect(busyReply.isError).toBe(true)
    await page.keyboard.press('Escape')
    await expect(titleInput).not.toBeFocused()

    // Once idle, rename_board renames on disk and updates the open tab's title and URL live without conflict.
    const renamed = await callTool(vault.folder, 'rename_board', { board: 'Draft notes', title: 'Yuriful ideas' }, { agent: 'Studio', run: 'r2' })
    expect(renamed.isError, renamed.text).toBe(false)
    await expect(titleInput).toHaveValue('Yuriful ideas')
    await expect(page).toHaveURL(/\/b\/Yuriful%20ideas$/)
    await expect(page.getByText(`Saved to ${vault.folderName}`)).toBeVisible()

    // Subsequent edits in the same tab still save cleanly (no read-only conflict).
    await retitleBoardInPage(page, 'Yuriful ideas v2')
    await waitVaultSaved(page, vault.folderName)
    await expect(page).toHaveURL(/\/b\/Yuriful%20ideas%20v2$/)
    expect(errors).toEqual([])
  })
})

test('Allow direct edits toggles in Canvas options and All boards, updates an open board live with Undo, and protects active typing', { tag: ['@board-order'] }, async ({ browser }) => {
  await withBoardsVault(browser, {}, async ({ vault, page, errors }) => {
    const created = await callTool(vault.folder, 'create_board', {
      title: 'yuriful ideas',
      request: 'Collect product ideas',
      outline: '## Backlog\nlayout: column\n\nFirst idea',
    }, { agent: 'Studio', run: 'ideas-1' })
    expect(created.isError, created.text).toBe(false)

    await page.goto(`${vault.url}/boards`)
    await waitForListReady(page)
    const row = page.locator('.board-row').filter({ hasText: 'Collect product ideas' })
    await expect(row).not.toContainText('Direct edits')
    await row.getByRole('link', { name: 'yuriful ideas', exact: true }).click()
    await waitForBoardReady(page, 'yuriful ideas')

    // User adds a personal text card on the agent-created board.
    await page.getByRole('button', { name: 'Text' }).click()
    const canvasBox = (await page.locator('.canvas-host').boundingBox())!
    await page.mouse.click(canvasBox.x + 620, canvasBox.y + 220)
    await page.keyboard.type('Owner note')
    await page.keyboard.press('Escape')
    await waitVaultSaved(page, vault.folderName)

    const readDoc = () => {
      const file = fs.readdirSync(path.join(vault.folder, 'boards')).find((f) => f.toLowerCase().startsWith('yuriful ideas') && f.endsWith('.board.jsonl'))!
      const read = readBoardFile(fs.readFileSync(path.join(vault.folder, 'boards', file), 'utf8'))
      if (!read.ok) throw new Error(read.detail)
      return read.board
    }
    const ownerCard = readDoc().objects.find((o) => o.type === 'text' && o.text.includes('Owner note'))!
    expect(ownerCard).toBeTruthy()

    // With Allow direct edits OFF (default), propose_changes still waits for approval.
    const pendingBefore = await callTool(vault.folder, 'propose_changes', {
      board: 'yuriful ideas',
      reason: 'Wait while toggle is off',
      changes: [{ kind: 'add-text', words: 'Waiting card', place: { in: 'Backlog' } }],
    }, { agent: 'Studio', run: 'off-1' })
    expect(pendingBefore.isError, pendingBefore.text).toBe(false)
    expect(pendingBefore.text).toContain('waits')
    await expect(page.getByRole('button', { name: /Proposals/i })).toBeVisible()

    // Turn ON Allow direct edits inside Canvas options.
    await page.getByRole('button', { name: 'Canvas options' }).click()
    const toggle = page.getByRole('checkbox', { name: 'Allow direct edits' })
    await expect(toggle).toBeVisible()
    await expect(toggle).not.toBeChecked()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await page.keyboard.press('Escape')

    // Pan the canvas so we can verify viewport is preserved across live updates.
    await page.keyboard.down('Space')
    await page.mouse.move(canvasBox.x + 500, canvasBox.y + 300)
    await page.mouse.down()
    await page.mouse.move(canvasBox.x + 580, canvasBox.y + 340, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Space')
    const beforePan = await page.locator(`.scene-layer [data-id="${ownerCard.id}"]`).boundingBox()

    // Now propose_changes applies directly to ALL cards (including the owner's card) while the board stays open.
    const applied = await callTool(vault.folder, 'propose_changes', {
      board: 'yuriful ideas',
      reason: 'Refine owner card and add follow-up',
      changes: [
        { kind: 'words', item: ownerCard.id, words: 'Owner note (polished)' },
        { kind: 'add-text', words: 'Live agent card', place: { in: 'Backlog' } },
      ],
    }, { agent: 'Studio', run: 'live-1' })
    expect(applied.isError, applied.text).toBe(false)
    expect(applied.text).toContain('(applied)')
    await expect(page.locator(`.scene-layer [data-id="${ownerCard.id}"]`)).toContainText('Owner note (polished)')
    await expect(page.locator('.scene-layer')).toContainText('Live agent card')
    await expect(page.getByText(`Saved to ${vault.folderName}`)).toBeVisible()

    // Viewport stayed where the person panned.
    const afterPan = await page.locator(`.scene-layer [data-id="${ownerCard.id}"]`).boundingBox()
    expect(Math.abs(afterPan!.x - beforePan!.x)).toBeLessThan(2)
    expect(Math.abs(afterPan!.y - beforePan!.y)).toBeLessThan(2)

    // Ctrl+Z undoes the live-adopted agent edit cleanly.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator(`.scene-layer [data-id="${ownerCard.id}"]`)).toContainText('Owner note')
    await expect(page.locator('.scene-layer')).not.toContainText('Live agent card')
    await waitVaultSaved(page, vault.folderName)

    // Active typing protection: while typing in a card, an agent edit falls back to a proposal instead of clobbering.
    const ownerTile = page.locator(`.scene-layer [data-id="${ownerCard.id}"]`)
    const box = (await ownerTile.boundingBox())!
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
    await page.keyboard.type(' draft')
    const whileTyping = await callTool(vault.folder, 'propose_changes', {
      board: 'yuriful ideas',
      reason: 'Do not interrupt active typing',
      changes: [{ kind: 'words', item: ownerCard.id, words: 'Clobbered?' }],
    }, { agent: 'Studio', run: 'typing-1' })
    expect(whileTyping.isError, whileTyping.text).toBe(false)
    expect(whileTyping.text).toContain('waits')
    await page.keyboard.press('Escape')
    await waitVaultSaved(page, vault.folderName)
    await expect(ownerTile).toContainText('Owner note draft')

    // All boards shows the Direct edits badge and lets the owner turn it off from the row Actions menu.
    await page.goto(`${vault.url}/boards`)
    await waitForListReady(page)
    await expect(row).toContainText('Direct edits')
    await row.getByRole('button', { name: 'Actions for yuriful ideas' }).click()
    await page.getByRole('menuitem', { name: 'Turn off direct edits' }).click()
    await expect(row).not.toContainText('Direct edits')
    expect(errors).toEqual([])
  })
})

test('live updates lock against stale edits while loading, protect another tab’s human edits from Undo, and keep Canvas options focus on Space', async ({ browser }) => {
  await withBoardsVault(browser, {}, async ({ vault, context, page: tabA, errors }) => {
    const image = path.join(vault.folder, 'slow.png')
    fs.writeFileSync(image, pngBuffer(120, 80))
    const created = await callTool(vault.folder, 'create_board', {
      title: 'Sync lab',
      request: 'Verify live sync safety',
      outline: '## Notes\nlayout: column\n\nStart card',
    }, { agent: 'Studio', run: 'sync-1' })
    expect(created.isError, created.text).toBe(false)

    await tabA.goto(`${vault.url}/b/Sync%20lab`)
    await waitForBoardReady(tabA, 'Sync lab')

    // Finding 3: keyboard Space on Allow direct edits keeps focus so Escape closes Canvas options cleanly.
    const optionsBtn = tabA.getByRole('button', { name: 'Canvas options' })
    await optionsBtn.focus()
    await tabA.keyboard.press('Enter')
    const directBox = tabA.getByRole('checkbox', { name: 'Allow direct edits' })
    await directBox.focus()
    await tabA.keyboard.press('Space')
    await expect(directBox).toBeChecked()
    await expect(directBox).toBeFocused()
    await tabA.keyboard.press('Escape')
    await expect(directBox).toHaveCount(0)
    await expect(optionsBtn).toBeFocused()

    // Finding 1a: delay the new image asset; attempts to edit during load cannot lose work to a 409.
    let releaseAsset!: () => void
    const assetBlocked = new Promise<void>((r) => { releaseAsset = r })
    let sawAsset = false
    await tabA.route('**/api/assets/*', async (route) => {
      sawAsset = true
      await assetBlocked
      await route.continue()
    }, { times: 1 })
    const imgReply = await callTool(vault.folder, 'propose_changes', {
      board: 'Sync lab',
      reason: 'Add image',
      changes: [{ kind: 'add-image', file: image, place: { in: 'Notes' } }],
    }, { agent: 'Studio', run: 'sync-img' })
    expect(imgReply.isError, imgReply.text).toBe(false)
    await expect.poll(() => sawAsset).toBe(true)
    await expect(tabA.getByLabel('Board title')).toBeDisabled()
    releaseAsset()
    await expect(tabA.getByLabel('Board title')).toBeEnabled()
    await expect(tabA.locator('.scene-image')).toHaveCount(1)

    // Subsequent edit saves cleanly with no 409 / read-only banner.
    await tabA.getByRole('button', { name: 'Text' }).click()
    const box = (await tabA.locator('.canvas-host').boundingBox())!
    await tabA.mouse.click(box.x + 620, box.y + 220)
    await tabA.keyboard.type('After image')
    await tabA.keyboard.press('Escape')
    await waitVaultSaved(tabA, vault.folderName)
    await expect(tabA.locator('.scene-layer')).toContainText('After image')

    // Finding 2: open Tab B on the same board; delay Tab B's board fetch while Tab A adopts and saves a human card.
    const tabB = await context.newPage()
    tabB.on('pageerror', (e) => errors.push(e.message))
    await tabB.goto(`${vault.url}/b/Sync%20lab`)
    await waitForBoardReady(tabB, 'Sync lab')

    let releaseBoardB!: () => void
    const boardBBlocked = new Promise<void>((r) => { releaseBoardB = r })
    let sawBoardB = false
    await tabB.route('**/api/boards/Sync%20lab.board.jsonl', async (route) => {
      sawBoardB = true
      await boardBBlocked
      await route.continue()
    }, { times: 1 })

    const agentCard = await callTool(vault.folder, 'propose_changes', {
      board: 'Sync lab',
      reason: 'Add agent card',
      changes: [{ kind: 'add-text', words: 'Agent shared card', place: { in: 'Notes' } }],
    }, { agent: 'Studio', run: 'sync-2' })
    expect(agentCard.isError, agentCard.text).toBe(false)
    await expect(tabA.locator('.scene-layer')).toContainText('Agent shared card')
    await expect.poll(() => sawBoardB).toBe(true)

    // Human adds and saves a card in Tab A before Tab B's delayed fetch resolves.
    await tabA.getByRole('button', { name: 'Text' }).click()
    await tabA.mouse.click(box.x + 620, box.y + 340)
    await tabA.keyboard.type('Tab A human card')
    await tabA.keyboard.press('Escape')
    await waitVaultSaved(tabA, vault.folderName)

    releaseBoardB()
    // Tab B refuses the mismatched revision and Ctrl+Z never removes Tab A's saved human card.
    await tabB.waitForTimeout(200)
    await tabB.keyboard.press('ControlOrMeta+z')
    await tabB.waitForTimeout(200)
    const onDisk = readBoardFile(fs.readFileSync(path.join(vault.folder, 'boards', 'Sync lab.board.jsonl'), 'utf8'))
    expect(onDisk.ok).toBe(true)
    if (onDisk.ok) {
      expect(onDisk.board.objects.some((o) => o.type === 'text' && o.text.includes('Tab A human card'))).toBe(true)
    }

    // Round 2 Finding 2: a one-shot 503 asset failure fails closed with Reload instead of unlocking on a stale base.
    await tabB.close()
    const image2 = path.join(vault.folder, 'fail503.png')
    fs.writeFileSync(image2, pngBuffer(90, 60))
    await tabA.route('**/api/assets/*', async (route) => {
      await route.fulfill({ status: 503, body: 'unavailable' })
    }, { times: 1 })
    const failedImg = await callTool(vault.folder, 'propose_changes', {
      board: 'Sync lab',
      reason: 'Add second image',
      changes: [{ kind: 'add-image', file: image2, place: { in: 'Notes' } }],
    }, { agent: 'Studio', run: 'sync-503' })
    expect(failedImg.isError, failedImg.text).toBe(false)
    await expect(tabA.getByRole('button', { name: 'Reload' })).toBeVisible()
    await expect(tabA.getByLabel('Board title')).toBeDisabled()
    expect(errors).toEqual([])
  })
})

test('a style follow-up waits while open, previews the imported font, and accepts as one undoable edit', { tag: '@vault-process' }, async ({ browser }) => {
  await withBoardsVault(browser, {}, async ({ vault, page, errors }) => {
    const board = 'Signal'
    const outline = '## Cover\nNight service'
    const previewed = await callTool(vault.folder, 'preview_board', { outline })
    expect(previewed.isError, previewed.text).toBe(false)
    const created = await callTool(vault.folder, 'create_board', { title: board, request: 'Try a type treatment', outline })
    expect(created.isError, created.text).toBe(false)
    const saved = () => {
      const read = readBoardFile(fs.readFileSync(path.join(vault.folder, 'boards', board + '.board.jsonl'), 'utf8'))
      if (!read.ok) throw Error(read.detail)
      return read.board
    }
    await page.goto(vault.url + '/b/' + board)
    await waitForBoardReady(page, board)
    const viewer = path.resolve('node_modules/playwright-core/lib/vite/traceViewer')
    const file = fs.readdirSync(viewer).find(name => name.endsWith('.ttf'))!
    const font = await vaultFonts(vault.folder).importFont('Studio.ttf', fs.readFileSync(path.join(viewer, file)))
    const item = saved().objects[0]!.id
    const changes = [
      { kind: 'style', item, style: { font: font.id, align: 'right', color: '#ffddbb', background: 'transparent', fontSize: 41 } },
      { kind: 'style', item: 'Cover', style: { fill: '#172839' } },
    ]
    const looked = await callTool(vault.folder, 'preview_proposal', { board })
    expect(looked.isError, looked.text).toBe(false)
    const shown = await callTool(vault.folder, 'preview_proposal', { board, changes })
    expect(shown.isError, shown.text).toBe(false)
    const answer = await callTool(vault.folder, 'follow_up', { board, reason: 'Match the sign', changes })
    expect(answer.text).toContain('waits')
    await page.getByRole('button', { name: /Proposals, 2 waiting/ }).click()
    const proposal = page.locator('section.proposal')
    await expect(proposal).toContainText('Studio')
    await proposal.getByText('View version').click()
    const accept = page.getByRole('button', { name: 'Accept version', exact: true })
    await expect(accept).toBeEnabled()
    expect(await page.evaluate(id => Array.from(document.fonts).some(f => f.family === id && f.status === 'loaded'), font.id)).toBe(true)
    expect(saved().frames[0]).not.toHaveProperty('fill')
    await accept.click()
    const styled = page.locator(`.scene-layer [data-id="${item}"] .yuriful-prose[data-font="${font.id}"]`)
    await expect(styled).toHaveCSS('text-align', 'right')
    await expect.poll(() => saved().frames[0]?.fill).toBe('#172839')
    expect(saved().objects[0]).toMatchObject({ text: 'Night service', font: font.id, fontSize: 41, color: '#ffddbb' })
    expect(saved().objects[0]).not.toHaveProperty('surface')
    await page.keyboard.press('Control+z')
    await expect.poll(() => saved().frames[0]?.fill).toBeUndefined()
    expect(saved().objects[0]).not.toHaveProperty('font')
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(() => saved().frames[0]?.fill).toBe('#172839')
    await page.reload()
    await waitForBoardReady(page, board)
    await expect(styled).toHaveCSS('font-family', new RegExp(font.id))
    expect(errors).toEqual([])
  })
})
