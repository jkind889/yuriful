import { callTool } from '../server/readingTools.ts'
import { readVaultBoard } from './vaultProcess.ts'
import { waitForBoardReady, withBoardsVault } from './boardPages.ts'
import { expect, test } from './fixtures.ts'

test('two agents’ ideas stand apart, answer one request, and become one combined proposal that Accept and Undo treat as one', async ({ browser }) => {
  await withBoardsVault(browser, {}, async ({ page, vault, errors }) => {
    const board = 'Paper study'
    const tool = async (name: string, args: object, agent = 'Studio') => {
      const result = await callTool(vault.folder, name, args, { agent, run: `run-${agent}` })
      expect(result.isError, result.text).toBe(false)
      return result.text
    }
    const idIn = (text: string) => text.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)![0]
    await tool('create_board', { title: board, request: 'Paper choices', outline: '## Samples\nCream stock' })
    await page.goto(`${vault.url}/boards`)
    await page.getByRole('link', { name: board, exact: true }).click()
    await waitForBoardReady(page, board)
    const words = () => page.locator('.scene-layer [data-id]').filter({ hasText: /Warm|Cool/ })
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })

    await page.keyboard.press('Control+a')
    await button('Ask agent').click()
    await page.getByRole('dialog', { name: 'Ask agent' }).getByRole('textbox').fill('What tone suits it?')
    await button('Post request').click()
    await expect(page.locator('.request-card')).toHaveCount(1)
    const request = (await page.locator('.request-card').getAttribute('data-request'))!

    const suggest = async (agent: string, model: string, words: string) => idIn(await tool('propose_changes', {
      board, reason: `${model}’s idea`, request, model, changes: [{ kind: 'add-text', words, place: { in: 'Samples' } }],
    }, agent))
    const codex = await suggest('Codex', 'gpt-6.3-astra', 'Warm and rough')
    await expect(page.locator('.request-card').getByRole('button', { name: 'View proposal', exact: true })).toBeVisible()
    const claude = await suggest('Claude', 'claude-opus-5-6', 'Cool and smooth')
    const marks = page.locator('.pending-layer [data-proposal][data-n="1"]')
    await expect(marks).toHaveCount(2)
    const [a, b] = await Promise.all([marks.nth(0).boundingBox(), marks.nth(1).boundingBox()])
    expect(a!.x + a!.width <= b!.x || b!.x + b!.width <= a!.x || a!.y + a!.height <= b!.y || b!.y + b!.height <= a!.y).toBe(true)

    await page.locator('.request-card').getByRole('button', { name: 'View 2 proposals', exact: true }).click()
    const versions = page.getByRole('dialog', { name: 'Versions' })
    await expect(versions).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(versions).toHaveCount(0)

    await button(/^Proposals, 2 waiting/).click()
    const panel = page.getByRole('complementary', { name: 'Proposals' })
    await expect(panel.locator('.proposal')).toHaveCount(2)
    await expect(panel.locator('.proposal-combined')).toHaveCount(0)

    await tool('propose_changes', {
      board, reason: 'Both tones, side by side', supersedes: [codex, claude],
      changes: [{ kind: 'reuse', proposal: codex, n: 1, name: 'warm' }, { kind: 'reuse', proposal: claude, n: 1, place: { below: '#warm' } }],
    })
    await expect(panel.locator('.proposal')).toHaveCount(1)
    await expect(panel.locator('.proposal-combined')).toHaveText('Combined 2 proposals')
    await expect(panel.getByText('gpt-6.3-astra · Codex')).toBeHidden()
    await panel.getByText('Details', { exact: true }).click()
    await expect(panel.getByText('gpt-6.3-astra · Codex')).toBeVisible()
    await expect(marks).toHaveCount(1)

    await panel.getByRole('button', { name: 'Accept all' }).click()
    await expect(words()).toHaveCount(2)
    await expect.poll(() => readVaultBoard(vault.folder)!.parsed.board.objects.length).toBe(3)
    await expect(panel.getByText('Nothing waiting.')).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect(words()).toHaveCount(0)
    await page.reload()
    await waitForBoardReady(page, board)
    await expect(page.locator('.pending-layer [data-proposal]')).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
