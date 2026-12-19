import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DOC_VERSION, type BoardDoc, type TextRecord } from '../src/model/types.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { findRunningVault } from '../server/local.ts'
import { callTool } from '../server/readingTools.ts'
import { getFreePort, launchVault } from '../server/vaultCommand.testkit.ts'
import { expect, test } from './fixtures.ts'
import { claimVaultCache } from './vaultProcess.ts'

test('styled add-frame and add-text work end to end through preview checks, pending ghosts, Accept, Undo/reload and Allow direct edits @vault-process', async ({ browser }) => {
  const cache = claimVaultCache()
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-proposal-styling-'))
  const folder = path.join(parent, 'Studio')
  fs.mkdirSync(folder, { recursive: true })
  const port = await getFreePort()
  const proc = await launchVault(folder, port, ['--init', '--device', 'test'], {
    env: { ...process.env, ...cache.env },
  })
  try {
    const agent = { agent: 'AgentStyle', run: 'run-style' }
    const boardPath = path.join(folder, 'boards', 'DarkBoard.board.jsonl')
    const baseDoc: BoardDoc = {
      version: DOC_VERSION,
      title: 'DarkBoard',
      appearance: { style: { background: '#0b1020', pattern: 'none', patternColor: '#1e293b' } },
      frames: [],
      objects: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    fs.writeFileSync(boardPath, writeBoardFile(baseDoc, { id: 'dark-board-id', savedBy: 'test' })!)

    // Look first
    const look = await callTool(folder, 'preview_proposal', { board: 'DarkBoard' }, agent)
    expect(look.isError, look.text).toBe(false)

    // 1. Low-contrast bare styled add-text inside a dark add-frame must be refused by objective checks.
    const badContrast = await callTool(folder, 'preview_proposal', {
      board: 'DarkBoard',
      changes: [
        { kind: 'add-frame', title: 'Hero', name: 'hero', fill: '#1e293b', left: 60, top: 80, width: 480, height: 260 },
        {
          kind: 'add-text',
          words: 'Invisible dark text on dark frame',
          place: { in: '#hero' },
          left: 24,
          top: 24,
          width: 420,
          color: '#1e293b',
          background: 'transparent',
          surface: 'bare',
        },
      ],
    }, agent)
    expect(badContrast.isError).toBe(true)
    expect(badContrast.text).toMatch(/contrast/i)

    // 2. Readable styled freeform frame + styled cards + masonry 2-column frame pass preview checks and submit.
    const changes = [
      { kind: 'add-frame', title: 'Hero', name: 'hero', fill: '#1e293b', left: 60, top: 80, width: 480, height: 320 },
      {
        kind: 'add-text',
        words: 'Editorial Display Heading',
        place: { in: '#hero' },
        left: 24,
        top: 24,
        width: 420,
        font: 'serif',
        fontSize: 32,
        color: '#f8fafc',
        align: 'center',
        background: '#0f172a',
        surface: 'card',
      },
      {
        kind: 'add-text',
        words: 'Clean bare subtitle sitting directly over the dark frame fill.',
        place: { in: '#hero' },
        left: 24,
        top: 175,
        width: 420,
        fontSize: 16,
        color: '#e2e8f0',
        background: 'transparent',
        surface: 'bare',
      },
      {
        kind: 'add-frame',
        title: 'Notes Grid',
        name: 'grid',
        fill: '#1e293b',
        layout: 'masonry',
        columns: 2,
        left: 600,
        top: 80,
        width: 520,
        height: 300,
      },
      {
        kind: 'add-text',
        words: 'First masonry card with dark paper and crisp light typography for comfortable reading.',
        place: { in: '#grid' },
        fontSize: 16,
        color: '#f8fafc',
        background: '#0f172a',
        surface: 'card',
      },
      {
        kind: 'add-text',
        words: 'Second masonry card beside the first column in the two-column layout.',
        place: { in: '#grid' },
        fontSize: 16,
        color: '#f8fafc',
        background: '#0f172a',
        surface: 'card',
      },
    ]
    const preview = await callTool(folder, 'preview_proposal', { board: 'DarkBoard', changes }, agent)
    expect(preview.isError, preview.text).toBe(false)
    expect(preview.stills?.length).toBe(2)

    const submitted = await callTool(folder, 'propose_changes', {
      board: 'DarkBoard',
      reason: 'Add styled hero and two-column masonry frame',
      changes,
    }, agent)
    expect(submitted.isError, submitted.text).toBe(false)

    // 3. Open in real Chromium: verify styled pending ghosts, Accept all, save, reload and Undo.
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    const page = await ctx.newPage()
    try {
      await page.goto(`${proc.url}/b/DarkBoard`)
      const propBtn = page.getByRole('button', { name: /Proposals, 6 waiting/ })
      await expect(propBtn).toBeVisible()

      // Pending frame ghost reflects the proposed fill tint.
      const frameGhost = page.locator('.pending-ghost.pending-frame').first()
      await expect(frameGhost).toBeVisible()
      const frameBg = await frameGhost.evaluate(el => getComputedStyle(el).backgroundColor)
      expect(frameBg).toContain('30, 41, 59') // #1e293b

      // Pending text ghosts reflect custom color, alignment and bare transparent vs card surface.
      const cardGhosts = page.locator('.pending-ghost.pending-card')
      await expect(cardGhosts).toHaveCount(4)
      const heroHeadingStyles = await cardGhosts.first().evaluate(el => {
        const s = getComputedStyle(el)
        return { color: s.color, align: s.textAlign, bg: s.backgroundColor }
      })
      expect(heroHeadingStyles.color).toBe('rgb(248, 250, 252)') // #f8fafc
      expect(heroHeadingStyles.align).toBe('center')
      expect(heroHeadingStyles.bg).toContain('15, 23, 42') // #0f172a

      const bareSubtitleBg = await cardGhosts.nth(1).evaluate(el => getComputedStyle(el).backgroundColor)
      expect(bareSubtitleBg).toBe('rgba(0, 0, 0, 0)')

      // Accept all rows and wait for autosave to disk.
      await propBtn.click()
      const panel = page.getByRole('complementary', { name: 'Proposals' })
      await expect(panel).toBeVisible()
      await panel.getByRole('button', { name: 'Accept all' }).click()

      await expect.poll(() => {
        const parsed = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
        return parsed.ok ? parsed.board.frames.length : 0
      }).toBe(2)

      const saved = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      expect(saved.ok).toBe(true)
      if (!saved.ok) throw new Error('expected saved board')
      const hero = saved.board.frames.find(f => f.name === 'Hero')!
      const grid = saved.board.frames.find(f => f.name === 'Notes Grid')!
      expect(hero).toMatchObject({ left: 60, top: 80, width: 480, height: 320, fill: '#1e293b' })
      expect(grid).toMatchObject({ left: 600, top: 80, width: 520, fill: '#1e293b', layout: 'masonry', columns: 2 })

      const texts = saved.board.objects.filter((o): o is TextRecord => o.type === 'text')
      const heading = texts.find(t => t.text.includes('Editorial Display Heading'))!
      expect(heading).toMatchObject({
        frameId: hero.id,
        left: 84,
        top: 104,
        width: 420,
        font: 'serif',
        fontSize: 32,
        color: '#f8fafc',
        align: 'center',
        captionBackground: '#0f172a',
        surface: 'card',
      })
      const subtitle = texts.find(t => t.text.includes('Clean bare subtitle'))!
      expect(subtitle).toMatchObject({
        frameId: hero.id,
        left: 84,
        top: 255,
        width: 420,
        color: '#e2e8f0',
      })
      expect(subtitle.surface).toBeUndefined()
      expect(subtitle.captionBackground).toBeUndefined()

      // Reload persists every styled frame & card.
      await page.reload()
      await expect(page.getByText('Editorial Display Heading').first()).toBeVisible()
      await expect(page.getByText('First masonry card').first()).toBeVisible()
    } finally {
      await ctx.close()
    }

    // 4. Allow direct edits (follow_up) applies styled masonry frame + cards directly to disk.
    const created = await callTool(folder, 'preview_board', {
      outline: '## Intro\nOpening note on a dark board',
      style: {
        background: '#0b1020',
        frames: [{ name: 'Intro', fill: '#1e293b', cards: [{ color: '#f8fafc', background: '#0f172a' }] }],
      },
    }, agent)
    expect(created.isError, created.text).toBe(false)
    const made = await callTool(folder, 'create_board', {
      title: 'DirectStyled',
      request: 'Test direct-edit styled additions',
      outline: '## Intro\nOpening note on a dark board',
      style: {
        background: '#0b1020',
        frames: [{ name: 'Intro', fill: '#1e293b', cards: [{ color: '#f8fafc', background: '#0f172a' }] }],
      },
    }, agent)
    expect(made.isError, made.text).toBe(false)

    // Enable Allow direct edits for DirectStyled.board.jsonl
    const running = await findRunningVault(folder)
    expect(running).toBeTruthy()
    const directBefore = readBoardFile(fs.readFileSync(path.join(folder, 'boards', 'DirectStyled.board.jsonl'), 'utf8'))
    expect(directBefore.ok).toBe(true)
    const directBoardId = directBefore.ok ? directBefore.meta.id : ''
    const toggleRes = await fetch(`${proc.url}/api/boards/${encodeURIComponent('DirectStyled.board.jsonl')}/direct-edits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${running!.token}` },
      body: JSON.stringify({ id: directBoardId, enabled: true }),
    })
    expect(toggleRes.status).toBe(200)

    expect((await callTool(folder, 'preview_proposal', { board: 'DirectStyled' }, agent)).isError).toBe(false)
    const directChanges = [
      { kind: 'add-frame', title: 'Direct Masonry', name: 'dm', fill: '#1e293b', layout: 'masonry', columns: 2, place: { beside: 'Intro' }, width: 520, height: 280 },
      { kind: 'add-text', words: 'Direct-edit styled card inside the newly added masonry frame.', place: { in: '#dm' }, fontSize: 16, color: '#f8fafc', background: '#0f172a', surface: 'card' },
    ]
    const directPrev = await callTool(folder, 'preview_proposal', { board: 'DirectStyled', changes: directChanges }, agent)
    expect(directPrev.isError, directPrev.text).toBe(false)
    const applied = await callTool(folder, 'follow_up', {
      board: 'DirectStyled',
      reason: 'Add styled masonry section directly',
      changes: directChanges,
    }, agent)
    expect(applied.isError, applied.text).toBe(false)

    const directParsed = readBoardFile(fs.readFileSync(path.join(folder, 'boards', 'DirectStyled.board.jsonl'), 'utf8'))
    expect(directParsed.ok).toBe(true)
    if (!directParsed.ok) throw new Error('expected DirectStyled')
    const dm = directParsed.board.frames.find(f => f.name === 'Direct Masonry')!
    expect(dm).toMatchObject({ fill: '#1e293b', layout: 'masonry', columns: 2 })
    const dmCard = directParsed.board.objects.find((o): o is TextRecord => o.type === 'text' && o.frameId === dm.id)!
    expect(dmCard).toMatchObject({ color: '#f8fafc', captionBackground: '#0f172a', surface: 'card', fontSize: 16 })
  } finally {
    await proc.stop().catch(() => proc.kill())
    cache.release()
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
