import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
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

    // Create a board (after preview_board pass) and verify no-tab read_picture draws frames, whole board, and labels via the hidden browser.
    const studyOutline = '## Hero\nlayout: column\nOpening line\n\n![Still](<' + sample.replaceAll('\\', '/') + '>)\n\n## Notes\nSecond column note'
    const studyPreview = await callTool(folder, 'preview_board', { outline: studyOutline }, { agent: 'Studio', run: 'r1' })
    expect(studyPreview.isError, studyPreview.text).toBe(false)
    const created = await callTool(folder, 'create_board', {
      title: 'Study',
      request: 'Test hidden browser read_picture',
      outline: studyOutline,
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

    // Linked Markdown notes, legacy unsized images overlapping a frame, and a frame named "All" all render accurately when closed.
    fs.mkdirSync(path.join(folder, 'notes'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'notes', 'brief.md'), '# First heading\n\nInitial line\n')
    const widePng = pngBuffer(1200, 220, 2, 'quadrants')
    fs.writeFileSync(path.join(folder, 'assets', imageFileName({ id: 'wide-legacy', name: 'wide.png', type: 'image/png' })), widePng)
    const closedBoard = writeBoardFile({
      title: 'EdgeCases',
      frames: [
        { id: 'f-all', name: 'All', left: 670, top: 90, width: 320, height: 240 },
        { id: 'f-other', name: 'Other', left: 1200, top: 90, width: 320, height: 240 },
      ],
      objects: [
        { type: 'text', id: 'n-1', left: 1220, top: 120, width: 260, fontSize: 18, angle: 0, text: '', noteFile: 'brief.md' },
        { type: 'image', id: 'img-wide', assetId: 'wide-legacy', left: 100, top: 110, angle: 0, scaleX: 1, scaleY: 1 },
      ],
    }, { id: 'board-edge-cases', savedBy: 'test' })
    if (!closedBoard) throw Error('Could not write EdgeCases board')
    fs.writeFileSync(path.join(folder, 'boards', 'EdgeCases.board.jsonl'), closedBoard)

    const noteBefore = await callTool(folder, 'read_picture', { board: 'EdgeCases', target: 'n-1', labels: false, width: 512 }, { agent: 'Studio' })
    expect(noteBefore.isError, noteBefore.text).toBe(false)
    fs.writeFileSync(path.join(folder, 'notes', 'brief.md'), '# Updated heading\n\n- Fresh bullet one\n- Fresh bullet two\n')
    const noteAfter = await callTool(folder, 'read_picture', { board: 'EdgeCases', target: 'n-1', labels: false, width: 512 }, { agent: 'Studio' })
    expect(noteAfter.isError, noteAfter.text).toBe(false)
    expect(noteAfter.image!.data).not.toBe(noteBefore.image!.data)

    const allFramePic = await callTool(folder, 'read_picture', { board: 'EdgeCases', target: 'All', labels: true, width: 640 }, { agent: 'Studio' })
    expect(allFramePic.isError, allFramePic.text).toBe(false)
    expect(allFramePic.text).toContain('frame “All”')
    expect(allFramePic.text).toContain('(^img-wide)')
    expect(allFramePic.text).not.toContain('frame “Other”')
  })
})

test('preview_board and no-tab read_picture refuse cleanly when no browser is available @vault-process', async () => {
  await withRealVault({ YURIFUL_PREVIEW_BROWSER: 'none' }, async (folder) => {
    const proof = await callTool(folder, 'preview_board', { outline: '## Frame\nHello' }, { agent: 'Studio' })
    expect(proof.isError).toBe(true)
    expect(proof.text).toContain(NO_BROWSER)

    // Without a browser, create_board cannot obtain a preview pass either; seed a board directly to verify no-tab read_picture refusal too.
    const blockedCreate = await callTool(folder, 'create_board', {
      title: 'Plain',
      request: 'Check refusal',
      outline: '## Frame\nHello',
    }, { agent: 'Studio', run: 'r2' })
    expect(blockedCreate.isError).toBe(true)

    const plainBoard = writeBoardFile({
      title: 'Plain',
      frames: [{ id: 'f-plain', name: 'Frame', left: 40, top: 40, width: 320, height: 220 }],
      objects: [{ type: 'text', id: 't-plain', frameId: 'f-plain', left: 56, top: 56, width: 260, fontSize: 18, angle: 0, text: 'Hello' }],
    }, { id: 'board-plain', savedBy: 'test' })
    if (!plainBoard) throw Error('Could not write Plain board')
    fs.writeFileSync(path.join(folder, 'boards', 'Plain.board.jsonl'), plainBoard)

    const pic = await callTool(folder, 'read_picture', { board: 'Plain', target: 'Frame' }, { agent: 'Studio' })
    expect(pic.isError).toBe(true)
    expect(pic.text).toContain(NO_BROWSER)
  })
})
