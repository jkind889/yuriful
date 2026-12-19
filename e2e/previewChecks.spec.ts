import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { DOC_VERSION, type BoardDoc } from '../src/model/types.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { callTool } from '../server/readingTools.ts'
import { getFreePort, launchVault } from '../server/vaultCommand.testkit.ts'
import { expect, test } from './fixtures.ts'
import { claimVaultCache } from './vaultProcess.ts'

test('real hidden browser enforces Refused/Warned checks on preview_board, preview_proposal and propose_capture, and shows stored previews & warnings in Proposals panel @vault-process', async ({ browser }) => {
  const cache = claimVaultCache()
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-preview-checks-'))
  const folder = path.join(parent, 'Studio')
  fs.mkdirSync(folder, { recursive: true })
  const port = await getFreePort()
  const proc = await launchVault(folder, port, ['--init', '--device', 'test'], {
    env: { ...process.env, ...cache.env },
  })
  try {
    const agent = { agent: 'AgentA', run: 'run-checks' }
    const darkPhoto = path.join(folder, 'dark.png')
    const darkCanvas = createCanvas(320, 200)
    const darkCtx = darkCanvas.getContext('2d')
    darkCtx.fillStyle = '#111111'
    darkCtx.fillRect(0, 0, 320, 200)
    fs.writeFileSync(darkPhoto, darkCanvas.toBuffer('image/png'))
    const darkPhotoPath = darkPhoto.replaceAll('\\', '/')

    // 1. preview_board refuses objective faults (frames too close for lower frame name, low contrast)
    //    and returns the rendered PNG alongside Refused text while granting NO pass.
    const tooClose = await callTool(folder, 'preview_board', {
      outline: '## Top\nFirst\n\n## Bottom\nSecond',
      style: {
        frames: [
          { name: 'Top', freeform: true, left: 60, top: 80, width: 320, height: 180, cards: [{ left: 20, top: 20, width: 220 }] },
          { name: 'Bottom', freeform: true, left: 60, top: 272, width: 320, height: 180, cards: [{ left: 20, top: 20, width: 220 }] },
        ],
      },
    }, agent)
    expect(tooClose.isError).toBe(true)
    expect(tooClose.text).toMatch(/Refused:/i)
    expect(tooClose.text).toMatch(/too close/i)
    expect(tooClose.image?.mimeType).toBe('image/png')
    const refusedCreate = await callTool(folder, 'create_board', {
      title: 'Blocked', request: 'Should not create',
      outline: '## Top\nFirst\n\n## Bottom\nSecond',
      style: {
        frames: [
          { name: 'Top', freeform: true, left: 60, top: 80, width: 320, height: 180, cards: [{ left: 20, top: 20, width: 220 }] },
          { name: 'Bottom', freeform: true, left: 60, top: 272, width: 320, height: 180, cards: [{ left: 20, top: 20, width: 220 }] },
        ],
      },
    }, agent)
    expect(refusedCreate.isError).toBe(true)

    // Low contrast bare text on dark picture is refused; high-contrast white text over dark picture passes!
    const lowContrastOnPhoto = await callTool(folder, 'preview_board', {
      outline: `## Photo\n![Dark](<${darkPhotoPath}>)\n\nDark ink on dark photo`,
      style: {
        frames: [{
          name: 'Photo', freeform: true, left: 60, top: 80, width: 420, height: 320,
          cards: [
            { left: 20, top: 20, width: 320 },
            { left: 40, top: 50, width: 240, surface: 'bare', color: '#1a1a1a', fontSize: 16 },
          ],
        }],
      },
    }, agent)
    expect(lowContrastOnPhoto.isError).toBe(true)
    expect(lowContrastOnPhoto.text).toMatch(/contrast/i)
    expect(lowContrastOnPhoto.image?.mimeType).toBe('image/png')

    // Split photo (dark left third, white right two-thirds): short dark words over dark third MUST be refused!
    const splitPhoto = path.join(folder, 'split.png')
    const splitCanvas = createCanvas(300, 120)
    const splitCtx = splitCanvas.getContext('2d')
    splitCtx.fillStyle = '#111111'
    splitCtx.fillRect(0, 0, 100, 120)
    splitCtx.fillStyle = '#ffffff'
    splitCtx.fillRect(100, 0, 200, 120)
    fs.writeFileSync(splitPhoto, splitCanvas.toBuffer('image/png'))
    const splitLowContrast = await callTool(folder, 'preview_board', {
      outline: `## Split\n![Split](<${splitPhoto.replaceAll('\\', '/')}>)\n\nHidden`,
      style: {
        frames: [{
          name: 'Split', freeform: true, left: 60, top: 80, width: 400, height: 220,
          cards: [
            { left: 20, top: 20, width: 300 },
            { left: 24, top: 40, width: 290, surface: 'bare', color: '#151515', fontSize: 16 },
          ],
        }],
      },
    }, agent)
    expect(splitLowContrast.isError).toBe(true)
    expect(splitLowContrast.text).toMatch(/contrast/i)

    const readableOnPhoto = await callTool(folder, 'preview_board', {
      outline: `## Photo\n![Dark](<${darkPhotoPath}>)\n\nCrisp light ink on dark photo`,
      style: {
        frames: [{
          name: 'Photo', freeform: true, left: 60, top: 80, width: 420, height: 320,
          cards: [
            { left: 20, top: 20, width: 320 },
            { left: 40, top: 50, width: 240, surface: 'bare', color: '#ffffff', fontSize: 16 },
          ],
        }],
      },
    }, agent)
    expect(readableOnPhoto.isError, readableOnPhoto.text).toBe(false)

    // 2. Pre-existing faults on a saved board are NEVER refused or warned on unrelated proposals.
    const boardPath = path.join(folder, 'boards', 'Checks.board.jsonl')
    const existingDoc: BoardDoc = {
      version: DOC_VERSION,
      title: 'Checks',
      frames: [
        { id: 'f-left', name: 'Left', left: 60, top: 100, width: 320, height: 140, fill: '#f5f5f5' },
        { id: 'f-right', name: 'Right', left: 440, top: 100, width: 360, height: 300, fill: '#f5f5f5', layout: 'column' },
      ],
      objects: [
        // Pre-existing low-contrast card in Left — must NOT block an unrelated edit in Right.
        {
          id: 'tx-preexisting', type: 'text', frameId: 'f-left',
          text: 'Old faint card already on the board',
          width: 240, fontSize: 16, left: 80, top: 120, angle: 0, color: '#e5e5e5',
        },
        {
          id: 'tx-good', type: 'text', frameId: 'f-right',
          text: 'Readable baseline card inside right column',
          width: 320, fontSize: 16, left: 456, top: 116, angle: 0, color: '#111111', surface: 'card',
        },
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    fs.writeFileSync(boardPath, writeBoardFile(existingDoc, { id: 'checks-board-id', savedBy: 'test' })!)

    // Look first succeeds without running checks.
    const look = await callTool(folder, 'preview_proposal', { board: 'Checks' }, agent)
    expect(look.isError, look.text).toBe(false)
    expect(look.image?.mimeType).toBe('image/png')

    // Proposing a low-contrast restyle on tx-good is Refused (and returns Overview + Close view PNGs).
    const badRestyle = await callTool(folder, 'preview_proposal', {
      board: 'Checks',
      changes: [{ kind: 'style', item: 'tx-good', style: { color: '#f3f3f3' } }],
    }, agent)
    expect(badRestyle.isError).toBe(true)
    expect(badRestyle.text).toMatch(/Refused:/i)
    expect(badRestyle.text).toMatch(/contrast/i)
    expect(badRestyle.stills).toHaveLength(2)

    // Proposing a valid restyle of f-right fill (unique fill -> Warned, NOT Refused) + adding text succeeds,
    // ignores the pre-existing faint card in f-left, and stores preview PNGs + warnings with the proposal.
    const warnedChanges = [
      { kind: 'style', item: 'f-right', style: { fill: '#dbeafe' } },
      { kind: 'add-text', words: 'Fresh readable note in the right column', place: { in: 'f-right' } },
    ]
    const warnedPreview = await callTool(folder, 'preview_proposal', { board: 'Checks', changes: warnedChanges }, agent)
    expect(warnedPreview.isError, warnedPreview.text).toBe(false)
    expect(warnedPreview.text).toMatch(/Warned:/i)
    expect(warnedPreview.text).toContain('Fine if intended.')
    expect(warnedPreview.stills).toHaveLength(2)
    const ov = await loadImage(Buffer.from(warnedPreview.stills![0]!.data, 'base64'))
    expect(ov.width).toBeGreaterThan(200)

    const submitted = await callTool(folder, 'propose_changes', {
      board: 'Checks', reason: 'Tint right frame and add note', changes: warnedChanges,
    }, agent)
    expect(submitted.isError, submitted.text).toBe(false)

    // 3. Open Checks in real Chromium and verify Proposals panel shows stored preview (Close / Overview + lightbox) & warnings.
    const ctx = await browser.newContext()
    try {
      const page = await ctx.newPage()
      await page.goto(`${proc.url}/b/Checks`)
      await page.getByRole('button', { name: /Proposals/i }).click()

      const panel = page.getByRole('complementary', { name: 'Proposals' })
      await expect(panel).toBeVisible()

      // Warning callout visible with "Fine if intended."
      const warnings = panel.getByLabel('Warnings')
      await expect(warnings).toBeVisible()
      await expect(warnings).toContainText('Fine if intended.')

      // Preview image defaults to Close view and loads real pixels.
      const closeBtn = panel.getByRole('button', { name: 'Close view' })
      const overviewBtn = panel.getByRole('button', { name: 'Overview' })
      await expect(closeBtn).toHaveAttribute('aria-pressed', 'true')
      const previewImg = panel.locator('.proposal-preview-open img').first()
      await expect(previewImg).toBeVisible()
      await expect.poll(() => previewImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100)
      expect(await previewImg.getAttribute('src')).toContain('/preview/close')

      // Switch to Overview and verify it loads too.
      await overviewBtn.click()
      await expect(overviewBtn).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => previewImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100)
      expect(await previewImg.getAttribute('src')).toContain('/preview/overview')

      // Click preview opens full-size lightbox; Escape closes ONLY lightbox (panel stays open!).
      await panel.locator('.proposal-preview-open').first().click()
      const dialog = page.getByRole('dialog', { name: 'Proposal preview' })
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(panel).toBeVisible()

      // Second Escape closes the Proposals panel.
      await page.keyboard.press('Escape')
      await expect(panel).toBeHidden()
    } finally {
      await ctx.close()
    }

    // 4. propose_capture (Stash -> board, 1-call exempt) runs checks behind the scenes and stores a preview.
    const cap = await callTool(folder, 'capture', { text: 'Stash note for right column' }, agent)
    expect(cap.isError, cap.text).toBe(false)
    const capId = cap.text.match(/\b[a-f0-9]{32}\b/)?.[0]
    expect(capId).toBeTruthy()
    const filed = await callTool(folder, 'propose_capture', { id: capId!, board: 'Checks', frame: 'Right' }, agent)
    expect(filed.isError, filed.text).toBe(false)
    const propFiles = fs.readdirSync(path.join(folder, '.yuriful', 'proposals', 'checks-board-id'))
    expect(propFiles.filter(f => f.endsWith('.overview.png')).length).toBeGreaterThanOrEqual(2)

    // 5. Deleting a dark photo with saved dimensions behind white bare text on a white board MUST be refused.
    const darkAssetId = 'darkbg01'
    fs.mkdirSync(path.join(folder, 'assets'), { recursive: true })
    fs.copyFileSync(darkPhoto, path.join(folder, 'assets', `dark-${darkAssetId}.png`))
    const photoBoardPath = path.join(folder, 'boards', 'PhotoContrast.board.jsonl')
    const photoDoc: BoardDoc = {
      version: DOC_VERSION,
      title: 'PhotoContrast',
      appearance: { style: { background: '#ffffff', pattern: 'none', patternColor: '#e5e7eb' } },
      frames: [],
      objects: [
        {
          id: 'img-dark', type: 'image', assetId: darkAssetId,
          left: 40, top: 40, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 320, sourceHeight: 200,
        },
        {
          id: 'tx-white', type: 'text', text: 'White caption on dark photo',
          left: 60, top: 80, width: 240, fontSize: 16, angle: 0, color: '#ffffff',
        },
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    fs.writeFileSync(photoBoardPath, writeBoardFile(photoDoc, { id: 'photo-contrast-id', savedBy: 'test' })!)
    expect((await callTool(folder, 'preview_proposal', { board: 'PhotoContrast' }, agent)).isError).toBe(false)
    const deletedDark = await callTool(folder, 'preview_proposal', {
      board: 'PhotoContrast',
      changes: [{ kind: 'delete', item: 'img-dark' }],
    }, agent)
    expect(deletedDark.isError).toBe(true)
    expect(deletedDark.text).toMatch(/contrast/i)

    // 6. A 180-degree rotated text card whose words land on the dark third of a split photo MUST be refused.
    const splitAssetId = 'splitrt1'
    const splitRightDark = path.join(folder, 'assets', `splitr-${splitAssetId}.png`)
    const srCanvas = createCanvas(300, 120)
    const srCtx = srCanvas.getContext('2d')
    srCtx.fillStyle = '#ffffff'
    srCtx.fillRect(0, 0, 200, 120)
    srCtx.fillStyle = '#111111'
    srCtx.fillRect(200, 0, 100, 120)
    fs.writeFileSync(splitRightDark, srCanvas.toBuffer('image/png'))
    const rotBoardPath = path.join(folder, 'boards', 'RotatedContrast.board.jsonl')
    const rotDoc: BoardDoc = {
      version: DOC_VERSION,
      title: 'RotatedContrast',
      appearance: { style: { background: '#ffffff', pattern: 'none', patternColor: '#e5e7eb' } },
      frames: [],
      objects: [
        {
          id: 'img-split', type: 'image', assetId: splitAssetId,
          left: 40, top: 40, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 300, sourceHeight: 120,
        },
        {
          id: 'tx-rot', type: 'text', text: 'Hidden',
          left: 330, top: 110, width: 280, fontSize: 16, angle: 180, color: '#ffffff',
        },
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    fs.writeFileSync(rotBoardPath, writeBoardFile(rotDoc, { id: 'rot-contrast-id', savedBy: 'test' })!)
    expect((await callTool(folder, 'preview_proposal', { board: 'RotatedContrast' }, agent)).isError).toBe(false)
    const rotLowContrast = await callTool(folder, 'preview_proposal', {
      board: 'RotatedContrast',
      changes: [{ kind: 'style', item: 'tx-rot', style: { color: '#151515' } }],
    }, agent)
    expect(rotLowContrast.isError).toBe(true)
    expect(rotLowContrast.text).toMatch(/contrast/i)
  } finally {
    await proc.stop().catch(() => proc.kill())
    cache.release()
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
