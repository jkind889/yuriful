/**
 * The saved picture of a frame has the words where the board shows them, at the board's size, whichever
 * browser drew it. Safari's engine does not scale positioned text with the SVG that holds it, so its
 * pictures once had text twice too large and cut off. The board here starts with such a picture: opening
 * the board, with no edit, replaces it once, and writes nothing else.
 */
import fs from 'node:fs'
import path from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { PREVIEW_DRAWING } from '../src/persistence/vaultApi.ts'
import { PREVIEW_DELAY_MS } from '../src/editor/previewCapture.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { expect, test } from './fixtures.ts'
import { APP_READY_MS, pngBuffer } from './helpers.ts'
import { openBoardAddress, readVaultBoard, snapshotVaultHistory, startVaultProcess } from './vaultProcess.ts'

const FILE = 'Pictures.board.jsonl'
const BOARD: BoardState = {
  title: 'Pictures',
  frames: [
    { id: 'f-wrong', name: 'Wrong', left: 60, top: 90, width: 600, height: 400 },
    { id: 'f-right', name: 'Right', left: 720, top: 90, width: 200, height: 200 },
  ],
  objects: [
    { type: 'text', id: 't-head', frameId: 'f-wrong', left: 90, top: 120, angle: 0, text: 'Overture\nWarm grain and a quiet caption under it.', headings: [1], fontSize: 20, width: 260 },
    { type: 'text', id: 't-card', frameId: 'f-wrong', left: 380, top: 330, angle: 0, text: 'A card on paper, low in the corner.', fontSize: 16, width: 220, surface: 'card' },
  ],
}

interface Box { left: number; top: number; right: number; bottom: number }

/** The box round everything as dark as ink in a picture, or in the part of it given. */
async function inkBox(bytes: Buffer, part?: Box): Promise<Box> {
  const image = await loadImage(bytes)
  const { left, top, right, bottom } = part ?? { left: 0, top: 0, right: image.width, bottom: image.height }
  const [width, height] = [right - left, bottom - top]
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.drawImage(image, -left, -top)
  const { data } = ctx.getImageData(0, 0, width, height)
  const box = { left: width, top: height, right: 0, bottom: 0 }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i]! > 190) continue
    const x = (i / 4) % width
    const y = Math.floor(i / 4 / width)
    box.left = Math.min(box.left, x)
    box.right = Math.max(box.right, x + 1)
    box.top = Math.min(box.top, y)
    box.bottom = Math.max(box.bottom, y + 1)
  }
  return box
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()}: opening a board replaces an outdated frame picture once, with its text as on the board`, async () => {
    test.skip(!fs.existsSync(engine.executablePath()), `Playwright's ${engine.name()} is not installed (npm run test:e2e:install).`)
    const vault = await startVaultProcess({ seedBoardFile: { fileName: FILE, text: writeBoardFile(BOARD, { id: 'b-pictures', savedBy: 'test' })! } })
    const folder = path.join(vault.folder, '.yuriful', 'previews', 'b-pictures')
    const index = () => JSON.parse(fs.readFileSync(path.join(folder, 'index.json'), 'utf8')) as Record<string, { file: string; updatedAt: number; drawing?: number }>
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'f-wrong.png'), pngBuffer(300, 200))
    fs.writeFileSync(path.join(folder, 'f-right.png'), pngBuffer(100, 100))
    const entry = { updatedAt: 1, revision: '', width: 300, height: 200 }
    fs.writeFileSync(path.join(folder, 'index.json'), JSON.stringify({ 'f-wrong': { ...entry, file: 'f-wrong.png' }, 'f-right': { ...entry, file: 'f-right.png', drawing: PREVIEW_DRAWING } }))
    const before = { board: readVaultBoard(vault.folder)!.text, history: snapshotVaultHistory(vault.folder) }

    const browser = await engine.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      await openBoardAddress(page, vault)
      await expect(page.locator('.scene-layer [data-id="t-card"]')).toBeVisible({ timeout: APP_READY_MS })
      await expect.poll(() => index()['f-wrong']?.drawing, { timeout: 20_000 }).toBe(PREVIEW_DRAWING)

      const frame = (await page.locator('.scene-layer [data-id="f-wrong"]').boundingBox())!
      const inside = { left: Math.round(frame.x) + 4, top: Math.round(frame.y) + 4, right: Math.round(frame.x) + 596, bottom: Math.round(frame.y) + 396 }
      const shown = await inkBox(await page.screenshot(), inside)
      const drawn = await inkBox(fs.readFileSync(path.join(folder, index()['f-wrong']!.file)))
      // The picture is half the board's size.
      for (const side of ['left', 'top', 'right', 'bottom'] as const) {
        expect(Math.abs(drawn[side] - (shown[side] + 4) / 2), `${side}: ${JSON.stringify({ drawn, shown })}`).toBeLessThanOrEqual(2)
      }

      // Opened again, there is nothing left to draw; the picture that was right was never drawn again.
      const after = index()
      expect(after['f-right']!.updatedAt).toBe(1)
      const sent: string[] = []
      page.on('request', (r) => r.method() === 'PUT' && sent.push(r.url()))
      await page.reload()
      await expect(page.locator('.scene-layer [data-id="t-card"]')).toBeVisible({ timeout: APP_READY_MS })
      await page.waitForTimeout(PREVIEW_DELAY_MS + 500)
      expect(sent).toEqual([])
      expect(index()).toEqual(after)
      expect({ board: readVaultBoard(vault.folder)!.text, history: snapshotVaultHistory(vault.folder) }).toEqual(before)
    } finally {
      await browser.close()
      await vault.cleanup()
    }
  })
}
