import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { NO_BROWSER } from '../server/previewBrowser.ts'
import { callTool } from '../server/readingTools.ts'
import { getFreePort, launchVault } from '../server/vaultCommand.testkit.ts'
import { expect, test } from './fixtures.ts'
import { pngBuffer } from './helpers.ts'
import { claimVaultCache } from './vaultProcess.ts'

async function withRealVault(
  extraEnv: Record<string, string>,
  work: (folder: string) => Promise<void>,
): Promise<void> {
  const cache = claimVaultCache()
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-preview-browser-'))
  const folder = path.join(parent, 'Studio')
  fs.mkdirSync(folder, { recursive: true })
  const port = await getFreePort()
  const proc = await launchVault(folder, port, ['--init', '--device', 'test'], {
    env: { ...process.env, ...cache.env, ...extraEnv },
  })
  try {
    await work(folder)
  } finally {
    await proc.stop().catch(() => proc.kill())
    cache.release()
    fs.rmSync(parent, { recursive: true, force: true })
  }
}

test('hidden browser renders preview_board with real masonry + dark paper and no-tab read_picture fresh from disk @vault-process', async () => {
  await withRealVault({}, async (folder) => {
    const sample = path.join(folder, 'sample.png')
    fs.writeFileSync(sample, pngBuffer(320, 200, 1, 'quadrants'))
    const draft = {
      outline: '## M\nlayout: masonry\n### Long\n' + 'many words '.repeat(12) + '\n\n### Short\n\n### Last\n\n![Study](<' + sample.replaceAll('\\', '/') + '>)',
      style: { frames: [{ name: 'M', columns: 2, cards: [{}, {}, { color: '#ffffff' }] }] },
    }
    const boardsBefore = fs.readdirSync(path.join(folder, 'boards'))
    const assetsBefore = fs.readdirSync(path.join(folder, 'assets'))

    const proof = await callTool(folder, 'preview_board', draft, { agent: 'Studio' })
    expect(proof.isError, proof.text).toBe(false)
    expect(proof.image?.mimeType).toBe('image/png')
    expect(fs.readdirSync(path.join(folder, 'boards'))).toEqual(boardsBefore)
    expect(fs.readdirSync(path.join(folder, 'assets'))).toEqual(assetsBefore)

    // Verify real dark paper (#2b2f38) lands in the left masonry column and not the right.
    const png = await loadImage(Buffer.from(proof.image!.data, 'base64'))
    expect(png.width).toBeGreaterThan(200)
    expect(png.height).toBeGreaterThan(150)
    const ctx = createCanvas(png.width, png.height).getContext('2d')
    ctx.drawImage(png, 0, 0)
    const pixels = ctx.getImageData(0, 0, png.width, png.height).data
    const darkPaper = [0, 0]
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.abs(pixels[i]! - 43) <= 2 && Math.abs(pixels[i + 1]! - 47) <= 2 && Math.abs(pixels[i + 2]! - 56) <= 2) {
        const side = (i / 4) % png.width < png.width / 2 ? 0 : 1
        darkPaper[side]!++
      }
    }
    expect(darkPaper[0]).toBeGreaterThan(500)
    expect(darkPaper[1]).toBe(0)

    // Create a board and verify no-tab read_picture draws frames, whole board, and labels via the hidden browser.
    const created = await callTool(folder, 'create_board', {
      title: 'Study',
      request: 'Test hidden browser read_picture',
      outline: '## Hero\nlayout: column\nOpening line\n\n![Still](<' + sample.replaceAll('\\', '/') + '>)\n\n## Notes\nSecond column note',
    }, { agent: 'Studio', run: 'r1' })
    expect(created.isError, created.text).toBe(false)

    const framePic = await callTool(folder, 'read_picture', { board: 'Study', target: 'Hero', labels: true, width: 800 }, { agent: 'Studio' })
    expect(framePic.isError, framePic.text).toBe(false)
    expect(framePic.image?.mimeType).toBe('image/webp')
    expect(framePic.text).toContain('Hero')
    expect(framePic.text).toContain('Labels drawn on it:')
    expect(framePic.text).not.toContain('Saved picture')

    const boardPic = await callTool(folder, 'read_picture', { board: 'Study', target: 'board', labels: false, width: 900 }, { agent: 'Studio' })
    expect(boardPic.isError, boardPic.text).toBe(false)
    expect(boardPic.image?.mimeType).toBe('image/webp')
    expect(boardPic.text).toContain('No labels are drawn on it.')

    const viewPic = await callTool(folder, 'read_picture', { board: 'Study', target: 'viewport' }, { agent: 'Studio' })
    expect(viewPic.isError).toBe(true)
    expect(viewPic.text).toContain('open')
  })
})

test('preview_board and no-tab read_picture refuse cleanly when no browser is available @vault-process', async () => {
  await withRealVault({ YURIFUL_PREVIEW_BROWSER: 'none' }, async (folder) => {
    const proof = await callTool(folder, 'preview_board', { outline: '## Frame\nHello' }, { agent: 'Studio' })
    expect(proof.isError).toBe(true)
    expect(proof.text).toContain(NO_BROWSER)

    const created = await callTool(folder, 'create_board', {
      title: 'Plain',
      request: 'Check refusal',
      outline: '## Frame\nHello',
    }, { agent: 'Studio', run: 'r2' })
    expect(created.isError, created.text).toBe(false)

    const pic = await callTool(folder, 'read_picture', { board: 'Plain', target: 'Frame' }, { agent: 'Studio' })
    expect(pic.isError).toBe(true)
    expect(pic.text).toContain(NO_BROWSER)
  })
})
