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
    const result = await callTool(vault.folder, 'create_board', {
      title: 'Sleeve study', request: 'Show me a warm palette',
      outline: `## Light\nlayout: column\n\n### Amber\n${'Warm tones and soft light. '.repeat(6)}\n\n![Sunlit room](<${image.replaceAll('\\', '/')}>)\n*Morning sun*`,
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
    const follow = (board: string, words: string) => callTool(vault.folder, 'follow_up', {
      board, reason: 'Shorten the note', changes: [{ kind: 'words', item: text!.id, words }],
    }, { agent: 'Studio', run: 'next' })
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

test('a style follow-up waits while open, previews the imported font, and accepts as one undoable edit', { tag: '@vault-process' }, async ({ browser }) => {
  await withBoardsVault(browser, {}, async ({ vault, page, errors }) => {
    const board = 'Signal'
    const created = await callTool(vault.folder, 'create_board', { title: board, request: 'Try a type treatment', outline: '## Cover\nNight service' })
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
