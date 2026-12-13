import fs from 'node:fs'
import path from 'node:path'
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
