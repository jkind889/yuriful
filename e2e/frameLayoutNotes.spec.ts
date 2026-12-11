/**
 * A note card in a layout frame whose file is changed outside Yuriful while the board is open
 * (docs/agent-canvas-slice-8-plan.md, rules Y20 and Y21; review fix 5 of Step 8b). Runs its own
 * `npm run vault` process on a temporary folder and a free port (`e2e/vaultProcess.ts`).
 */
import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { LAYOUT_GAP } from '../src/model/frameLayout.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { TextRecord } from '../src/model/types.ts'
import { APP_READY_MS, undoButton } from './helpers.ts'
import { newVaultContext } from './boardPages.ts'
import { openBoardAddress, readVaultBoard, startVaultProcess } from './vaultProcess.ts'

const text = (id: string, words: string, extra: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left: 0,
  top: 0,
  angle: 0,
  fontSize: 20,
  width: 300,
  text: words,
  ...extra,
})

const cardEl = (page: import('@playwright/test').Page, id: string) => page.locator(`.scene-layer [data-id="${id}"]`)

test('a note in a layout frame that grows in its file pushes the card below down, on screen and in the saved board; Undo does what it did', async ({ browser }) => {
  const board: BoardState = {
    title: 'Notes',
    frames: [{ id: 'f', name: 'Mood', left: 100, top: 80, width: 400, height: 300, layout: 'column' }],
    objects: [
      text('note', 'Short words', { frameId: 'f', noteFile: 'Grow.md' }),
      text('tail', 'The card below', { frameId: 'f' }),
      text('loose', 'A loose card', { left: 700, top: 100 }),
    ],
  }
  const seeded = writeBoardFile(board, { id: 'board-layout-notes', savedBy: 'test-seed' })
  if (!seeded) throw new Error('writeBoardFile failed')
  const vault = await startVaultProcess({ folderName: 'Studio', seedBoardFile: { fileName: 'Notes.board.jsonl', text: seeded } })
  const notesDir = path.join(vault.folder, 'notes')
  fs.mkdirSync(notesDir, { recursive: true })
  fs.writeFileSync(path.join(notesDir, 'Grow.md'), 'Short words\n', 'utf8')
  const context = await newVaultContext(browser)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const saved = () => (readVaultBoard(vault.folder)?.parsed.board.objects ?? []).filter((o): o is TextRecord => o.type === 'text')
  try {
    await openBoardAddress(page, vault)
    await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
    await expect(cardEl(page, 'note')).toContainText('Short words')

    // One ordinary step first, so that Undo has something to take back.
    const loose = (await cardEl(page, 'loose').boundingBox())!
    await page.mouse.click(loose.x + 20, loose.y + 10)
    await page.keyboard.press('Delete')
    await expect(cardEl(page, 'loose')).toHaveCount(0)

    const grown = 'An outside paragraph that wraps over many lines of the column. '.repeat(8).trim()
    fs.writeFileSync(path.join(notesDir, 'Grow.md'), `${grown}\n`, 'utf8')
    await expect(cardEl(page, 'note')).toContainText('An outside paragraph', { timeout: 15_000 })

    // On screen: the card below starts one gap under the note's bottom.
    await expect.poll(async () => {
      const note = (await cardEl(page, 'note').boundingBox())!
      const tail = (await cardEl(page, 'tail').boundingBox())!
      return Math.round(tail.y - (note.y + note.height))
    }, { timeout: 10_000 }).toBe(LAYOUT_GAP)

    // In the board file: no overlap.
    await expect.poll(() => {
      const objs = saved()
      const note = objs.find((o) => o.id === 'note')
      const tail = objs.find((o) => o.id === 'tail')
      if (!note || !tail || note.drawnHeight === undefined || !note.text.startsWith('An outside')) return null
      return Math.round(tail.top - (note.top + note.drawnHeight))
    }, { timeout: 15_000 }).toBe(LAYOUT_GAP)

    // Undo takes back the deletion, as it did before, and the note keeps its file's words.
    await undoButton(page).click()
    await expect(cardEl(page, 'loose')).toHaveCount(1)
    await expect(cardEl(page, 'note')).toContainText('An outside paragraph')
    expect(errors).toEqual([])
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
})
