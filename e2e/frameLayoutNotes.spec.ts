/**
 * A note card in a layout frame whose file is changed outside Yuriful while the board is open
 * (docs/agent-canvas-slice-8-plan.md, rules Y20, Y21 and Y48; review fix 5 of Step 8b). Runs its own
 * vault server on a temporary folder and a free port (`e2e/vaultProcess.ts`).
 */
import { expect, test } from './fixtures.ts'
import type { Browser, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { LAYOUT_GAP } from '../src/model/frameLayout.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { TextRecord } from '../src/model/types.ts'
import { APP_READY_MS, quickBoardSaves, redoButton, undoButton } from './helpers.ts'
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

const cardEl = (page: Page, id: string) => page.locator(`.scene-layer [data-id="${id}"]`)
const GROWN = 'An outside paragraph that wraps over many lines of the column. '.repeat(8).trim()

/**
 * A column frame holding a note card and a card under it, and a loose card, in a folder; `body` runs on
 * the open board. `grow()` writes the note's file from outside; `gapOnScreen()` and `gapSaved()` are the
 * room between the note and the card under it (null in the save until it holds the grown words);
 * `savedIds()` the texts in the board file.
 */
async function withNoteBoard(browser: Browser, body: (env: { page: Page; grow: () => void; gapOnScreen: () => Promise<number>; gapSaved: () => number | null; savedIds: () => string[]; errors: string[] }) => Promise<void>) {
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
    await quickBoardSaves({ page }, test.info())
    await openBoardAddress(page, vault)
    await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
    await expect(cardEl(page, 'note')).toContainText('Short words')
    await body({
      page,
      errors,
      savedIds: () => saved().map((o) => o.id),
      grow: () => fs.writeFileSync(path.join(notesDir, 'Grow.md'), `${GROWN}\n`, 'utf8'),
      gapOnScreen: async () => {
        const note = (await cardEl(page, 'note').boundingBox())!
        const tail = (await cardEl(page, 'tail').boundingBox())!
        return Math.round(tail.y - (note.y + note.height))
      },
      gapSaved: () => {
        const objs = saved()
        const note = objs.find((o) => o.id === 'note')
        const tail = objs.find((o) => o.id === 'tail')
        if (!note || !tail || note.drawnHeight === undefined || !note.text.startsWith('An outside')) return null
        return Math.round(tail.top - (note.top + note.drawnHeight))
      },
    })
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

test('a note in a layout frame that grows in its file pushes the card below down, on screen and in the saved board; Undo and Redo keep it so (Y48)', async ({ browser }) => {
  await withNoteBoard(browser, async ({ page, grow, gapOnScreen, gapSaved, savedIds, errors }) => {
    // One ordinary step first, so that Undo has something to take back.
    const loose = (await cardEl(page, 'loose').boundingBox())!
    await page.mouse.click(loose.x + 20, loose.y + 10)
    await page.keyboard.press('Delete')
    await expect(cardEl(page, 'loose')).toHaveCount(0)

    grow()
    await expect(cardEl(page, 'note')).toContainText('An outside paragraph', { timeout: 15_000 })

    // On screen: the card below starts one gap under the note's bottom. In the board file: no overlap.
    await expect.poll(gapOnScreen, { timeout: 10_000 }).toBe(LAYOUT_GAP)
    await expect.poll(gapSaved, { timeout: 15_000 }).toBe(LAYOUT_GAP)

    // Undo takes back the deletion, the note keeps its file's words, and the card below stays under it
    // (Y48): on screen at once, and in the board file once saved.
    await undoButton(page).click()
    await expect(cardEl(page, 'loose')).toHaveCount(1)
    await expect(cardEl(page, 'note')).toContainText('An outside paragraph')
    expect(await gapOnScreen()).toBe(LAYOUT_GAP)
    await expect.poll(() => savedIds().includes('loose'), { timeout: 15_000 }).toBe(true)
    expect(gapSaved()).toBe(LAYOUT_GAP)
    await expect(redoButton(page)).toBeEnabled()

    // Redo is still there and deletes the loose card again; the room stays.
    await redoButton(page).click()
    await expect(cardEl(page, 'loose')).toHaveCount(0)
    expect(await gapOnScreen()).toBe(LAYOUT_GAP)
    await undoButton(page).click()
    await expect(cardEl(page, 'loose')).toHaveCount(1)
    expect(await gapOnScreen()).toBe(LAYOUT_GAP)
    expect(errors).toEqual([])
  })
})

test('a note that grows in its file while a drag is held: Esc puts the drag back and the card below stays under the note, on screen and in the saved board (Y48, point 5)', async ({ browser }) => {
  await withNoteBoard(browser, async ({ page, grow, gapOnScreen, gapSaved, errors }) => {
    const loose = (await cardEl(page, 'loose').boundingBox())!
    await page.mouse.move(loose.x + 20, loose.y + 10)
    await page.mouse.down()
    await page.mouse.move(loose.x + 120, loose.y + 90, { steps: 6 })
    grow()
    await expect(cardEl(page, 'note')).toContainText('An outside paragraph', { timeout: 15_000 })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    const back = (await cardEl(page, 'loose').boundingBox())!
    expect(Math.round(back.x)).toBe(Math.round(loose.x))
    expect(Math.round(back.y)).toBe(Math.round(loose.y))
    await expect.poll(gapOnScreen, { timeout: 5_000 }).toBe(LAYOUT_GAP)
    await expect.poll(gapSaved, { timeout: 15_000 }).toBe(LAYOUT_GAP)
    await expect(undoButton(page)).toBeDisabled()
    expect(errors).toEqual([])
  })
})
