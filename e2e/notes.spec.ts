/**
 * Real-browser tests for Step 5d of the Slice 5 plan (notes as files: N16 to N20, T1 to T11, spec
 * rules 64 to 69). Every test runs its own vault server on a temporary folder and a free
 * port (`e2e/vaultProcess.ts`) and drives the files in `notes/` from the file system, as Obsidian or
 * another editor would. Synthetic album-sleeve notes only.
 */
import { expect, test } from './fixtures.ts'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { FrameRecord, ObjectRecord, TextRecord } from '../src/model/types.ts'
import { pollForSave, APP_READY_MS, quickBoardSaves, undoButton } from './helpers.ts'
import { newVaultContext } from './boardPages.ts'
import { openBoardAddress, readVaultBoard, startVaultProcess, waitVaultSaved } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const RICH = [
  '---',
  'tags: [sleeve]',
  '---',
  '',
  '# Pressing notes',
  '',
  '#### Kept as it is',
  '',
  '| Side | Tracks |',
  '|------|--------|',
  '| A    | 5      |',
  '',
  '<!-- ask the plant -->',
  '',
  'Last line',
  '',
].join('\n')

interface NotesBoard {
  vault: VaultProcess
  context: BrowserContext
  page: Page
  errors: string[]
  notesDir: string
  note(name: string): string | null
}

const card = (id: string, extra: Partial<TextRecord> & { text: string }, at: { left: number; top: number }): TextRecord => ({
  type: 'text',
  id,
  left: at.left,
  top: at.top,
  angle: 0,
  fontSize: 20,
  width: 320,
  ...extra,
})

/**
 * A vault with `boards/Notes.board.jsonl` holding `objects` and `frames`, `notes/` holding `notes`, and
 * `boards/Wall.board.jsonl` holding `wall` when it is given, open in a page on the first board.
 */
async function withNotesBoard(
  browser: Browser,
  seed: { objects: ObjectRecord[]; frames?: FrameRecord[]; notes?: Record<string, string>; wall?: ObjectRecord[] },
  run: (env: NotesBoard) => Promise<void>,
): Promise<void> {
  const board: BoardState = { title: 'Notes', frames: seed.frames ?? [], objects: seed.objects }
  const text = writeBoardFile(board, { id: 'board-notes-5d', savedBy: 'test-seed' })
  if (!text) throw new Error('writeBoardFile failed')
  const vault = await startVaultProcess({ folderName: 'Studio', seedBoardFile: { fileName: 'Notes.board.jsonl', text } })
  const notesDir = path.join(vault.folder, 'notes')
  fs.mkdirSync(notesDir, { recursive: true })
  for (const [name, content] of Object.entries(seed.notes ?? {})) fs.writeFileSync(path.join(notesDir, name), content, 'utf8')
  if (seed.wall) {
    const wall = writeBoardFile({ title: 'Wall', frames: [], objects: seed.wall }, { id: 'board-notes-wall', savedBy: 'test-seed' })
    if (!wall) throw new Error('writeBoardFile failed')
    fs.writeFileSync(path.join(vault.folder, 'boards', 'Wall.board.jsonl'), wall, 'utf8')
  }
  const context = await newVaultContext(browser)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: vault.url })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const note = (name: string) => {
    const p = path.join(notesDir, name)
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null
  }
  try {
    await quickBoardSaves({ page }, test.info())
    await openBoardAddress(page, vault)
    await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
    await run({ vault, context, page, errors, notesDir, note })
    expect(errors).toEqual([])
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

const cardEl = (page: Page, id: string) => page.locator(`.scene-layer [data-id="${id}"]`)
const editorEl = (page: Page) => page.locator('.scene-layer [contenteditable="true"].ProseMirror')
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Selection' })
const fileField = (page: Page) => page.getByRole('textbox', { name: 'File', exact: true })

async function centre(page: Page, id: string) {
  const box = await cardEl(page, id).boundingBox()
  if (!box) throw new Error(`card ${id} is not on screen`)
  return { x: box.x + Math.min(40, box.width / 2), y: box.y + Math.min(14, box.height / 2) }
}

async function select(page: Page, id: string) {
  const at = await centre(page, id)
  await page.mouse.click(at.x, at.y)
}

async function edit(page: Page, id: string) {
  const at = await centre(page, id)
  await page.mouse.dblclick(at.x, at.y)
  await expect(editorEl(page)).toBeVisible()
}

/** The board as saved in the folder, once a save has written what `ready` waits for. */
async function savedObjects(folder: string): Promise<TextRecord[]> {
  return (readVaultBoard(folder)?.parsed.board.objects ?? []).filter((o): o is TextRecord => o.type === 'text')
}

async function waitSavedBoard(folder: string, ready: (objects: TextRecord[]) => boolean) {
  await pollForSave(async () => ready(await savedObjects(folder)), 15_000).toBe(true)
}

/** The texts of `boards/Wall.board.jsonl` as the folder holds it. */
function wallObjects(folder: string): TextRecord[] {
  const parsed = readBoardFile(fs.readFileSync(path.join(folder, 'boards', 'Wall.board.jsonl'), 'utf8'))
  if (!parsed.ok) throw new Error('Wall.board.jsonl does not read')
  return parsed.board.objects.filter((o): o is TextRecord => o.type === 'text')
}

test('N16, T1, T4, T8: Create Markdown note names the file from the first line, drops frame links quietly, and Undo brings the text back as it was', async ({ browser }) => {
  const frames: FrameRecord[] = [{ id: 'frame-sleeve', name: 'Sleeve', left: 700, top: 100, width: 300, height: 200 }]
  const plain = card('card-plain', { text: 'Pressing plan\nAsk about Sleeve', spans: [{ start: 24, end: 30, link: 'frame-sleeve' }] }, { left: 120, top: 140 })
  await withNotesBoard(browser, { objects: [plain], frames }, async ({ page, vault, note }) => {
    await select(page, 'card-plain')
    await expect(inspector(page).locator('.inspector-title')).toHaveText('Text')
    await inspector(page).getByRole('button', { name: 'Create Markdown note', exact: true }).click()
    const name = page.getByRole('textbox', { name: 'Note name', exact: true })
    await expect(name).toHaveValue('Pressing plan')
    await expect(name).toBeFocused()

    // Escape leaves without a file.
    await name.press('Escape')
    await expect(name).toHaveCount(0)
    expect(fs.readdirSync(path.join(vault.folder, 'notes'))).toEqual([])

    await inspector(page).getByRole('button', { name: 'Create Markdown note', exact: true }).click()
    await page.getByRole('textbox', { name: 'Note name', exact: true }).press('Enter')
    await pollForSave(() => note('Pressing plan.md')).toBe('Pressing plan\n\nAsk about Sleeve')
    await expect(fileField(page)).toHaveValue('Pressing plan')
    await waitSavedBoard(vault.folder, (objs) => objs.find((o) => o.id === 'card-plain')?.noteFile === 'Pressing plan.md')
    await expect(inspector(page).locator('.inspector-title')).toHaveText('Note')
    const turned = (await savedObjects(vault.folder)).find((o) => o.id === 'card-plain')!
    expect(JSON.stringify(turned)).not.toContain('frame-sleeve')

    await undoButton(page).click()
    await pollForSave(() => note('Pressing plan.md')).toBeNull()
    await waitSavedBoard(vault.folder, (objs) => {
      const o = objs.find((x) => x.id === 'card-plain')
      return !!o && o.noteFile === undefined && JSON.stringify(o).includes('frame-sleeve')
    })
    await expect(cardEl(page, 'card-plain')).toContainText('Ask about Sleeve')

    await page.getByRole('button', { name: 'Redo', exact: true }).click()
    await pollForSave(() => note('Pressing plan.md')).toBe('Pressing plan\n\nAsk about Sleeve')

    // A name already taken is refused in the field.
    await undoButton(page).click()
    await pollForSave(() => note('Pressing plan.md')).toBeNull()
    fs.writeFileSync(path.join(vault.folder, 'notes', 'Pressing plan.md'), 'Someone else’s\n', 'utf8')
    await select(page, 'card-plain')
    await inspector(page).getByRole('button', { name: 'Create Markdown note', exact: true }).click()
    // The name it offers steps round the taken one; typed in, the taken name is refused.
    await expect(page.getByRole('textbox', { name: 'Note name', exact: true })).toHaveValue('Pressing plan 2')
    await page.getByRole('textbox', { name: 'Note name', exact: true }).fill('Pressing plan')
    await page.getByRole('textbox', { name: 'Note name', exact: true }).press('Enter')
    await expect(inspector(page).getByRole('alert')).toBeVisible()
    await expect(fileField(page)).toHaveCount(0)
    expect(note('Pressing plan.md')).toBe('Someone else’s\n')
  })
})

test('rule 66, N18: editing a note on the canvas writes only the changed line; front matter, H4, table and comment stay byte for byte', async ({ browser }) => {
  const n = card('card-note', { text: 'cached', noteFile: 'Pressing notes.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [n], notes: { 'Pressing notes.md': RICH } }, async ({ page, note }) => {
    await expect(cardEl(page, 'card-note')).toContainText('Last line')
    await expect(cardEl(page, 'card-note')).not.toContainText('cached')
    expect(note('Pressing notes.md')).toBe(RICH) // opening wrote nothing
    await edit(page, 'card-note')
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(', edited')
    await page.keyboard.press('Escape')
    await expect(editorEl(page)).toHaveCount(0)
    await pollForSave(() => note('Pressing notes.md')).toBe(RICH.replace('Last line', 'Last line, edited'))
  })
})

test('closing the tab asks first while a note’s words are still on their way to its file, and not once they are there', async ({ browser }) => {
  const objects = [card('card-n', { text: 'Low water', noteFile: 'Tides.md' }, { left: 120, top: 140 })]
  await withNotesBoard(browser, { objects, notes: { 'Tides.md': 'Low water\n' } }, async ({ page, vault, note }) => {
    let release = () => {}
    const written = new Promise<void>((done) => (release = done))
    await page.route('**/api/notes/**', async (route) => {
      if (route.request().method() === 'PUT') await written
      await route.continue()
    })
    const asked: string[] = []
    page.on('dialog', (d) => {
      asked.push(d.type())
      void d.dismiss() // stay
    })
    await edit(page, 'card-n')
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' at noon')
    await page.keyboard.press('Escape')
    await waitSavedBoard(vault.folder, (objs) => objs[0]?.text === 'Low water at noon')
    await waitVaultSaved(page, vault.folderName)
    expect(note('Tides.md')).toBe('Low water\n')
    await page.close({ runBeforeUnload: true })
    await expect.poll(() => asked).toEqual(['beforeunload'])
    expect(page.isClosed()).toBe(false)

    release()
    await pollForSave(() => note('Tides.md')).toBe('Low water at noon\n')
    await page.waitForTimeout(300) // the answer is back in the tab
    const closed = page.waitForEvent('close')
    await page.close({ runBeforeUnload: true })
    await closed
    expect(asked).toHaveLength(1)
  })
})

test('closing the tab still asks after a note’s file has been refused more than five times, until it holds the words', async ({ browser }) => {
  test.setTimeout(60_000)
  const objects = [card('card-n', { text: 'Low water', noteFile: 'Tides.md' }, { left: 120, top: 140 })]
  await withNotesBoard(browser, { objects, notes: { 'Tides.md': 'Low water\n' } }, async ({ page, vault, note }) => {
    let refused = 0
    await page.route('**/api/notes/**', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue()
      refused++
      await route.fulfill({ status: 423, json: { ok: false, error: 'busy', path: 'Tides.md' } })
    })
    const asked: string[] = []
    page.on('dialog', (d) => {
      asked.push(d.type())
      void d.dismiss() // stay
    })
    await edit(page, 'card-n')
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' at noon')
    await page.keyboard.press('Escape')
    await waitSavedBoard(vault.folder, (objs) => objs[0]?.text === 'Low water at noon')
    await expect.poll(() => refused, { timeout: 30_000 }).toBeGreaterThan(5)
    await waitVaultSaved(page, vault.folderName)
    await page.close({ runBeforeUnload: true })
    await expect.poll(() => asked).toEqual(['beforeunload'])
    expect(note('Tides.md')).toBe('Low water\n')

    await page.unroute('**/api/notes/**')
    await pollForSave(() => note('Tides.md')).toBe('Low water at noon\n')
    await page.waitForTimeout(300) // the answer is back in the tab
    const closed = page.waitForEvent('close')
    await page.close({ runBeforeUnload: true })
    await closed
    expect(asked).toHaveLength(1)
  })
})

test('looking around a board and closing it asks nothing and leaves alone a file that holds what no card can show', async ({ browser }) => {
  const notes = { 'Blank.md': '\r\n', 'Styled.md': '<span data-font="display">Tide</span>\n' }
  const objects = [
    card('card-blank', { text: 'Old words', noteFile: 'Blank.md' }, { left: 80, top: 100 }),
    card('card-styled', { text: 'Old words', font: 'display', noteFile: 'Styled.md' }, { left: 80, top: 260 }),
  ]
  await withNotesBoard(browser, { objects, notes }, async ({ page, vault, note }) => {
    const puts: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'PUT' && r.url().includes('/api/notes/')) puts.push(r.url())
    })
    const asked: string[] = []
    page.on('dialog', (d) => {
      asked.push(d.type())
      void d.accept()
    })
    await expect(cardEl(page, 'card-styled')).toHaveText('Tide')
    await expect(cardEl(page, 'card-blank')).not.toContainText('Old words')
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await page.waitForTimeout(700) // longer than a note waits before it is saved
    await waitVaultSaved(page, vault.folderName)
    const closed = page.waitForEvent('close')
    await page.close({ runBeforeUnload: true })
    await closed
    await new Promise((done) => setTimeout(done, 300)) // a write sent as the page went would have landed
    expect(asked).toEqual([])
    expect(puts).toEqual([])
    for (const [name, bytes] of Object.entries(notes)) expect(note(name)).toBe(bytes)
  })
})

test('N17, T5, T10: Insert existing note… places a note from notes/, and Recently deleted brings a binned one back', async ({ browser }) => {
  const other = card('card-other', { text: 'Loose words' }, { left: 80, top: 80 })
  await withNotesBoard(browser, { objects: [other], notes: { 'Tracklist.md': 'Side A\n\nOne\n' } }, async ({ page, vault, note }) => {
    await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
    await picker.getByRole('searchbox', { name: 'Filter notes' }).fill('track')
    await picker.getByRole('button', { name: /Tracklist\.md/ }).click()
    await expect(picker).toHaveCount(0)
    await expect(page.locator('.scene-layer')).toContainText('Side A')
    await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Tracklist.md'))

    // Deleting its only card bins the file, with Undo on the line that says so.
    // The placed card is selected already (a click on it now would start editing).
    await page.keyboard.press('Delete')
    await expect(page.locator('.toast')).toContainText('Tracklist.md moved to the bin')
    await pollForSave(() => note('Tracklist.md')).toBeNull()

    await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
    const again = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
    await again.getByRole('button', { name: 'Recently deleted (1)' }).click()
    await again.getByRole('button', { name: 'Restore Tracklist.md' }).click()
    await pollForSave(() => note('Tracklist.md')).toBe('Side A\n\nOne\n')
  })
})

test('T6, T7: duplicate and paste make files of their own; the last card bins its file with Undo; a card on another board leaves it', async ({ browser }) => {
  const a = card('card-a', { text: 'cached', noteFile: 'Sleeve.md' }, { left: 100, top: 100 })
  const s1 = card('card-s1', { text: 'cached', noteFile: 'Shared.md' }, { left: 100, top: 400 })
  // N4: the note's other card is on another board of the folder.
  const s2 = card('card-s2', { text: 'cached', noteFile: 'Shared.md' }, { left: 100, top: 100 })
  const last = card('card-last', { text: 'cached', noteFile: 'Last.md' }, { left: 600, top: 400 })
  await withNotesBoard(browser, { objects: [a, s1, last], wall: [s2], notes: { 'Sleeve.md': 'Matte sleeve\n', 'Shared.md': 'Both places\n', 'Last.md': 'Only here\n' } }, async ({ page, vault, note }) => {
    await expect(cardEl(page, 'card-a')).toContainText('Matte sleeve')
    await select(page, 'card-a')
    await page.getByRole('button', { name: 'Duplicate', exact: true }).click()
    await pollForSave(() => note('Sleeve 2.md')).toBe('Matte sleeve\n')
    await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Sleeve 2.md'))

    await select(page, 'card-a')
    await page.keyboard.press('ControlOrMeta+c')
    await page.keyboard.press('ControlOrMeta+v')
    await pollForSave(() => note('Sleeve 3.md')).toBe('Matte sleeve\n')
    await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Sleeve 3.md'))
    expect(note('Sleeve.md')).toBe('Matte sleeve\n')

    // A card of a note another board still shows: the file stays, nothing is said.
    await expect(cardEl(page, 'card-s1')).toContainText('Both places')
    await select(page, 'card-s1')
    await page.keyboard.press('Delete')
    await waitSavedBoard(vault.folder, (objs) => !objs.some((o) => o.id === 'card-s1'))
    expect(note('Shared.md')).toBe('Both places\n')
    await expect(page.locator('.toast-action')).toHaveCount(0)

    // The last card of a note: binned, and Undo brings file and card back.
    await expect(cardEl(page, 'card-last')).toContainText('Only here')
    await select(page, 'card-last')
    await page.keyboard.press('Delete')
    await expect(page.locator('.toast')).toContainText('Last.md moved to the bin')
    await pollForSave(() => note('Last.md')).toBeNull()
    await page.locator('.toast-action').click()
    await pollForSave(() => note('Last.md')).toBe('Only here\n')
    await expect(cardEl(page, 'card-last')).toContainText('Only here')
  })
})

test('N19, T9: renaming in the panel renames the file and every card of it, on every board; a taken name is refused where it is typed', async ({ browser }) => {
  const c1 = card('card-1', { text: 'cached', noteFile: 'Old name.md' }, { left: 100, top: 100 })
  // N4: the note's other card is on another board of the folder.
  const c2 = card('card-2', { text: 'cached', noteFile: 'Old name.md' }, { left: 100, top: 100 })
  await withNotesBoard(browser, { objects: [c1], wall: [c2], notes: { 'Old name.md': 'Words\n', 'Taken.md': 'Other\n' } }, async ({ page, vault, note }) => {
    await expect(cardEl(page, 'card-1')).toContainText('Words')
    await select(page, 'card-1')
    await fileField(page).fill('New name')
    await fileField(page).press('Enter')
    await pollForSave(() => note('New name.md')).toBe('Words\n')
    expect(note('Old name.md')).toBeNull()
    await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.id === 'card-1' && o.noteFile === 'New name.md'))
    await pollForSave(() => wallObjects(vault.folder).find((o) => o.id === 'card-2')?.noteFile, 15_000).toBe('New name.md')
    await expect(page.locator('.save-status')).not.toContainText('changed')

    await page.mouse.click(900, 650)
    await select(page, 'card-1')
    await expect(fileField(page)).toHaveValue('New name')
    await fileField(page).fill('Taken')
    await fileField(page).press('Enter')
    await expect(inspector(page).getByRole('alert')).toBeVisible()
    await expect(fileField(page)).toHaveValue('New name')
    expect(note('Taken.md')).toBe('Other\n')
  })
})

test('rule 67: a note changed outside while not edited shows the new words, the Changed outside pill and the change, and Restore writes the old words back', { tag: '@vault-process' }, async ({ browser }) => {
  const c = card('card-out', { text: 'cached', noteFile: 'Outside.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [c], notes: { 'Outside.md': 'Before words\n' } }, async ({ page, notesDir, note }) => {
    await expect(cardEl(page, 'card-out')).toContainText('Before words')
    fs.writeFileSync(path.join(notesDir, 'Outside.md'), 'After words\n', 'utf8')
    await expect(cardEl(page, 'card-out')).toContainText('After words')
    await expect(page.locator('.note-badge[data-kind="outside"]')).toContainText('Changed outside')

    await select(page, 'card-out')
    await inspector(page).getByRole('button', { name: /Changed outside/ }).click()
    const diff = page.getByRole('region', { name: 'Before and after' })
    await expect(diff.locator('.note-diff-removed')).toHaveText('Before words')
    await expect(diff.locator('.note-diff-added')).toHaveText('After words')
    await diff.getByRole('button', { name: 'Restore', exact: true }).click()
    await pollForSave(() => note('Outside.md')).toBe('Before words\n')
    await expect(cardEl(page, 'card-out')).toContainText('Before words')
    await expect(page.locator('.note-badge')).toHaveCount(0)
  })
})

test('T3: a note changed outside while edited merges a new line in without moving the caret, and marks a line both changed', async ({ browser }) => {
  const c = card('card-live', { text: 'cached', noteFile: 'Live.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [c], notes: { 'Live.md': 'First line\n\nSecond line\n' } }, async ({ page, notesDir, note }) => {
    await expect(cardEl(page, 'card-live')).toContainText('Second line')
    await edit(page, 'card-live')
    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.press('End')
    await page.keyboard.type(' mine')
    await pollForSave(() => note('Live.md')).toBe('First line mine\n\nSecond line\n')

    fs.writeFileSync(path.join(notesDir, 'Live.md'), 'First line mine\n\nSecond line\n\nThird line\n', 'utf8')
    await expect(editorEl(page)).toContainText('Third line')
    await page.keyboard.type(' again')
    await expect(editorEl(page)).toContainText('First line mine again')
    await pollForSave(() => note('Live.md')).toBe('First line mine again\n\nSecond line\n\nThird line\n')

    // Undo in the edit takes back the person's typing and keeps the line that came from outside.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(editorEl(page)).not.toContainText('mine again')
    await expect(editorEl(page)).toContainText('Third line')
    await pollForSave(() => note('Live.md')).toBe('First line mine\n\nSecond line\n\nThird line\n')

    // Both change the second line: their words and the person's are both kept, and the line is marked.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('End')
    await page.keyboard.type(' typed')
    fs.writeFileSync(path.join(notesDir, 'Live.md'), 'First line mine\n\nSecond line theirs\n\nThird line\n', 'utf8')
    await expect(page.locator('.scene-layer .yp-changed-outside')).not.toHaveCount(0)
    await pollForSave(() => note('Live.md') ?? '').toContain('Second line theirs')
    await pollForSave(() => note('Live.md') ?? '').toContain('typed')
    await expect(editorEl(page)).toBeVisible()
  })
})

test('rule 69: a note deleted outside leaves its card read-only with Missing note, and Choose file… links it to another note', async ({ browser }) => {
  const c = card('card-gone', { text: 'cached', noteFile: 'Gone.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [c], notes: { 'Gone.md': 'Last known words\n', 'Other.md': 'Other words\n' } }, async ({ page, vault, notesDir }) => {
    await expect(cardEl(page, 'card-gone')).toContainText('Last known words')
    fs.unlinkSync(path.join(notesDir, 'Gone.md'))
    await expect(page.locator('.note-badge[data-kind="missing"]')).toHaveText('Missing note')
    await expect(cardEl(page, 'card-gone')).toContainText('Last known words')

    const at = await centre(page, 'card-gone')
    await page.mouse.dblclick(at.x, at.y)
    await expect(editorEl(page)).toHaveCount(0)

    await select(page, 'card-gone')
    await expect(inspector(page)).toContainText('Missing note')
    await inspector(page).getByRole('button', { name: 'Choose file…', exact: true }).click()
    await page.getByRole('dialog', { name: 'Choose file', exact: true }).getByRole('button', { name: /Other\.md/ }).click()
    await expect(cardEl(page, 'card-gone')).toContainText('Other words')
    await expect(page.locator('.note-badge')).toHaveCount(0)
    await waitSavedBoard(vault.folder, (objs) => objs.find((o) => o.id === 'card-gone')?.noteFile === 'Other.md')
    await edit(page, 'card-gone')
  })
})

// ---- Round 1 review fixes (Step 5d) ------------------------------------------------------------

test('T3: a line typed and autosaved, then saved over outside from an older copy, keeps both lines and marks the outside one', async ({ browser }) => {
  const c = card('card-draft', { text: 'cached', noteFile: 'Draft.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [c], notes: { 'Draft.md': 'Original line\n' } }, async ({ page, notesDir, note }) => {
    await expect(cardEl(page, 'card-draft')).toContainText('Original line')
    await edit(page, 'card-draft')
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' my draft')
    await pollForSave(() => note('Draft.md')).toBe('Original line my draft\n') // autosaved; the edit stays open

    fs.writeFileSync(path.join(notesDir, 'Draft.md'), 'Outside rewrite\n', 'utf8')
    await expect(editorEl(page)).toContainText('Outside rewrite')
    await expect(editorEl(page)).toContainText('Original line my draft')
    await expect(page.locator('.scene-layer .yp-changed-outside')).not.toHaveCount(0)
    await pollForSave(() => note('Draft.md')).toBe('Original line my draft\nOutside rewrite\n')
  })
})

test('T3: an outside save changing the paragraphs above and below the caret keeps the caret after the typing, and in-edit Undo takes back only the typing', async ({ browser }) => {
  const c = card('card-three', { text: 'cached', noteFile: 'Three.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [c], notes: { 'Three.md': 'First line\n\nMiddle line\n\nLast line\n' } }, async ({ page, notesDir, note }) => {
    await expect(cardEl(page, 'card-three')).toContainText('Last line')
    await edit(page, 'card-three')
    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.type('X')
    await pollForSave(() => note('Three.md')).toBe('First line\n\nMiXddle line\n\nLast line\n')

    fs.writeFileSync(path.join(notesDir, 'Three.md'), 'First line, outside\n\nMiXddle line\n\nLast line, outside\n', 'utf8')
    await expect(editorEl(page)).toContainText('First line, outside')
    await expect(editorEl(page)).toContainText('Last line, outside')
    // The caret is still right after the X.
    await page.keyboard.type('Y')
    await expect(editorEl(page)).toContainText('MiXYddle line')

    await page.keyboard.press('ControlOrMeta+z')
    await expect(editorEl(page)).toContainText('MiXddle line')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(editorEl(page)).toContainText('Middle line')
    await expect(editorEl(page)).toContainText('First line, outside')
    await expect(editorEl(page)).toContainText('Last line, outside')
    await pollForSave(() => note('Three.md')).toBe('First line, outside\n\nMiddle line\n\nLast line, outside\n')
  })
})

test('N17, rule 69: a note emptied outside keeps its card across a save and a reload; an emptied card writes an empty file; Insert existing note… places an empty file', async ({ browser }) => {
  const n = card('card-empty', { text: 'cached', noteFile: 'Blank.md' }, { left: 120, top: 120 })
  const other = card('card-other', { text: 'Loose words' }, { left: 120, top: 400 })
  await withNotesBoard(browser, { objects: [n, other], notes: { 'Blank.md': 'Some words\n', 'Empty.md': '' } }, async ({ page, vault, notesDir, note }) => {
    await expect(cardEl(page, 'card-empty')).toContainText('Some words')
    fs.writeFileSync(path.join(notesDir, 'Blank.md'), '', 'utf8')
    await expect(cardEl(page, 'card-empty')).not.toContainText('Some words')

    // An unrelated change saves the board: the empty note card is saved with it.
    await edit(page, 'card-other')
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' more')
    await page.keyboard.press('Escape')
    await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.id === 'card-other' && o.text.includes('more')))
    expect((await savedObjects(vault.folder)).find((o) => o.id === 'card-empty')?.noteFile).toBe('Blank.md')

    await page.reload()
    await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
    await expect(cardEl(page, 'card-other')).toContainText('Loose words more')
    await expect(cardEl(page, 'card-empty')).toHaveCount(1)

    // Emptying a note card by typing keeps the card and writes the empty file.
    fs.writeFileSync(path.join(notesDir, 'Blank.md'), 'Back again\n', 'utf8')
    await expect(cardEl(page, 'card-empty')).toContainText('Back again')
    await edit(page, 'card-empty')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Escape')
    await pollForSave(() => note('Blank.md')).toBe('')
    await expect(cardEl(page, 'card-empty')).toHaveCount(1)

    await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
    await picker.getByRole('button', { name: /Empty\.md/ }).click()
    await expect(picker).toHaveCount(0)
    await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Empty.md'))
  })
})

test('T3: a clash on a bold line is tinted in the edited card', async ({ browser }) => {
  const c = card('card-bold', { text: 'cached', noteFile: 'Bold.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [c], notes: { 'Bold.md': '**Warm grain**\n\nLast\n' } }, async ({ page, notesDir, note }) => {
    await expect(cardEl(page, 'card-bold')).toContainText('Warm grain')
    await edit(page, 'card-bold')
    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.press('End')
    await page.keyboard.type(' mine')
    await pollForSave(() => note('Bold.md') ?? '').toContain('mine')

    fs.writeFileSync(path.join(notesDir, 'Bold.md'), '**Bright grain**\n\nLast\n', 'utf8')
    await expect(editorEl(page)).toContainText('Bright grain')
    await expect(page.locator('.scene-layer .yp-changed-outside')).toContainText('Bright grain')
    await pollForSave(() => note('Bold.md') ?? '').toContain('**Bright grain**')
    await pollForSave(() => note('Bold.md') ?? '').toContain('mine')
  })
})

test('rule 67, N20: one click on the canvas badge opens the before/after view, and Restore writes the old file back with its CRLF line endings', async ({ browser }) => {
  const c = card('card-crlf', { text: 'cached', noteFile: 'Crlf.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [c], notes: { 'Crlf.md': 'Before words\r\nSecond\r\n' } }, async ({ page, notesDir, note }) => {
    await expect(cardEl(page, 'card-crlf')).toContainText('Before words')
    fs.writeFileSync(path.join(notesDir, 'Crlf.md'), 'After words\nSecond\n', 'utf8')
    await expect(cardEl(page, 'card-crlf')).toContainText('After words')
    await page.locator('.note-badge[data-kind="outside"]').click()
    const diff = page.getByRole('region', { name: 'Before and after' })
    await expect(diff).toBeVisible()
    await expect(diff.locator('.note-diff-removed')).toHaveText('Before words')
    await diff.getByRole('button', { name: 'Restore', exact: true }).click()
    await pollForSave(() => note('Crlf.md')).toBe('Before words\r\nSecond\r\n')
  })
})

test('N19: a typed file name a file cannot have is refused where it is typed, and nothing is renamed', async ({ browser }) => {
  const c = card('card-name', { text: 'cached', noteFile: 'Sleeve.md' }, { left: 120, top: 120 })
  await withNotesBoard(browser, { objects: [c], notes: { 'Sleeve.md': 'Matte sleeve\n' } }, async ({ page, vault, note }) => {
    await expect(cardEl(page, 'card-name')).toContainText('Matte sleeve')
    await select(page, 'card-name')
    await fileField(page).fill('???')
    await fileField(page).press('Enter')
    await expect(inspector(page).getByRole('alert')).toHaveText('A file name can’t contain “?”.')
    await expect(fileField(page)).toHaveValue('Sleeve')
    expect(note('Sleeve.md')).toBe('Matte sleeve\n')
    expect(note('Note.md')).toBeNull()
    expect(fs.readdirSync(path.join(vault.folder, 'notes'))).toEqual(['Sleeve.md'])
  })
})

test('rule 69, T4: a missing note’s words cannot be formatted from the panel or the keyboard, and a note card has no Link to frame…', async ({ browser }) => {
  const frames: FrameRecord[] = [{ id: 'frame-sleeve', name: 'Sleeve', left: 700, top: 100, width: 300, height: 200 }]
  const gone = card('card-gone', { text: 'cached', noteFile: 'Gone.md' }, { left: 120, top: 120 })
  const live = card('card-live', { text: 'cached', noteFile: 'Live.md' }, { left: 120, top: 400 })
  await withNotesBoard(browser, { objects: [gone, live], frames, notes: { 'Gone.md': 'Last known words\n', 'Live.md': 'Live words\n' } }, async ({ page, notesDir }) => {
    await expect(cardEl(page, 'card-live')).toContainText('Live words')
    await select(page, 'card-live')
    await expect(inspector(page).getByRole('button', { name: 'Bold' })).toBeEnabled()
    await expect(inspector(page).getByRole('button', { name: 'Link to frame…' })).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.locator('.link-picker')).toHaveCount(0)

    await expect(cardEl(page, 'card-gone')).toContainText('Last known words')
    fs.unlinkSync(path.join(notesDir, 'Gone.md'))
    await expect(page.locator('.note-badge[data-kind="missing"]')).toHaveText('Missing note')
    await select(page, 'card-gone')
    await expect(inspector(page)).toContainText('Missing note')
    for (const name of ['Bold', 'Italic', 'Inline code', 'H1 (Heading 1)', 'Bulleted list', 'Quote', 'Code block']) {
      await expect(inspector(page).getByRole('button', { name, exact: true })).toBeDisabled()
    }
    await expect(inspector(page).getByRole('button', { name: 'Link to frame…' })).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+b')
    await expect(inspector(page).getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'false')
    await expect(undoButton(page)).toBeDisabled()
  })
})
