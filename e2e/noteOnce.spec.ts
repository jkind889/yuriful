/**
 * Real-browser tests for N4: one card of a note on a board (docs/agent-canvas-slice-8-plan.md,
 * rule N4.1 to N4.7). Every test runs its own vault server on a temporary folder and a
 * free port (`e2e/vaultProcess.ts`) and drives the app through the page, the folder's API and the
 * `yuriful` CLI command (`server/readingCommand.ts`).
 */
import { expect, test } from './fixtures.ts'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findRunningVault } from '../server/local.ts'
import { run } from '../server/readingCommand.ts'
import { runInProcess } from '../server/readingCommand.testkit.ts'
import { addressOf } from '../src/model/boardAddress.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { parseProposal } from '../src/model/proposals/index.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { FrameRecord, ObjectRecord, TextRecord } from '../src/model/types.ts'
import { foldCase } from '../src/model/vaultNames.ts'
import type { LiveContext, LiveContextAnswer, ProposalDraftAnswer, ProposalDraftRequest } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { newVaultContext } from './boardPages.ts'
import { pollForSave, APP_READY_MS, AUTOSAVE_QUIET_MS, SELECT_ALL, quickBoardSaves, redoButton, undoButton, waitAutosaveQuiet } from './helpers.ts'
import { headerSaveStatus, openBoardAddress, snapshotVaultHistory, startVaultProcess } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const BOARD_FILE = 'Notes.board.jsonl'
const BOARD_ID = 'board-note-once-n4'
const EMPTY_CANVAS = { x: 900, y: 650 }

// Copied from e2e/notes.spec.ts (private to that file).
const card = (id: string, extra: Partial<TextRecord> & { text: string }, at: { left: number; top: number }): TextRecord => ({
  type: 'text',
  id,
  left: at.left,
  top: at.top,
  angle: 0,
  fontSize: 20,
  width: 280,
  ...extra,
})

// Copied from e2e/notes.spec.ts (private to that file).
const cardEl = (page: Page, id: string) => page.locator(`.scene-layer [data-id="${id}"]`)
const editorEl = (page: Page) => page.locator('.scene-layer [contenteditable="true"].ProseMirror')
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Selection' })
const fileField = (page: Page) => page.getByRole('textbox', { name: 'File', exact: true })
const toolbarUndo = (page: Page) => page.getByRole('group', { name: 'History' }).getByRole('button', { name: 'Undo', exact: true })

// Copied from e2e/notes.spec.ts (private to that file).
async function centre(page: Page, id: string) {
  const box = await cardEl(page, id).boundingBox()
  if (!box) throw new Error(`card ${id} is not on screen`)
  return { x: box.x + Math.min(40, box.width / 2), y: box.y + Math.min(14, box.height / 2) }
}

// Copied from e2e/notes.spec.ts (private to that file).
async function select(page: Page, id: string) {
  const at = await centre(page, id)
  await page.mouse.click(at.x, at.y)
}

// Copied from e2e/notes.spec.ts (private to that file).
async function edit(page: Page, id: string) {
  const at = await centre(page, id)
  await page.mouse.dblclick(at.x, at.y)
  await expect(editorEl(page)).toBeVisible()
}

// Copied from e2e/proposals.spec.ts (private to that file).
const proposalsButton = (page: Page, count: number): Locator =>
  page.getByRole('button', { name: `Proposals, ${count} waiting`, exact: true })
const proposalsPanel = (page: Page): Locator => page.getByRole('complementary', { name: 'Proposals' })
const proposalRow = (page: Page, proposalId: string, n: number): Locator =>
  proposalsPanel(page).locator(`[data-proposal="${proposalId}"][data-n="${n}"]`)
const rowAcceptButton = (row: Locator, n: number): Locator => row.getByRole('button', { name: `Accept change ${n}`, exact: true })
const rowRejectButton = (row: Locator, n: number): Locator => row.getByRole('button', { name: `Reject change ${n}`, exact: true })
const mark = (page: Page, proposalId: string, n: number): Locator =>
  page.locator(`.pending-layer [data-proposal="${proposalId}"][data-n="${n}"]`)

// Copied from e2e/proposals.spec.ts (private to that file).
async function expectButtonOff(btn: Locator): Promise<void> {
  await expect(btn).toBeVisible()
  const off = await btn.evaluate((el) => (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true')
  expect(off, 'expected button to be disabled or aria-disabled="true"').toBe(true)
}

// Copied from e2e/proposals.spec.ts (private to that file).
async function waitLiveConnected(vault: VaultProcess): Promise<void> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`http://127.0.0.1:${running.port}/api/live/context`, {
      headers: { Authorization: `Bearer ${running.token}` },
    })
    const ans = (await res.json()) as LiveContextAnswer
    if (ans.ok) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Timed out waiting for the tab live link to connect')
}

// Copied from e2e/proposals.spec.ts (private to that file).
async function readLiveContext(vault: VaultProcess): Promise<LiveContext> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const res = await fetch(`http://127.0.0.1:${running.port}/api/live/context`, {
    headers: { Authorization: `Bearer ${running.token}` },
  })
  const ans = (await res.json()) as LiveContextAnswer
  if (!ans.ok) throw new Error(`GET /api/live/context returned ${JSON.stringify(ans)}`)
  return ans.context
}

// Adapted from sendProposal in e2e/proposals.spec.ts (private to that file) to return status and raw answer for refusal checks.
async function postProposal(
  vault: VaultProcess,
  body: ProposalDraftRequest,
  boardFile = BOARD_FILE,
): Promise<{ status: number; answer: ProposalDraftAnswer }> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const vaultRes = await fetch(`http://127.0.0.1:${running.port}/api/vault`, {
    headers: { Authorization: `Bearer ${running.token}` },
  })
  const vaultInfo = (await vaultRes.json()) as { vault: string }
  const res = await fetch(`http://127.0.0.1:${running.port}/api/boards/${encodeURIComponent(boardFile)}/proposals`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${running.token}`,
      [VAULT_HEADER]: vaultInfo.vault,
      [AGENT_HEADER]: 'Codex',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const answer = (await res.json()) as ProposalDraftAnswer
  return { status: res.status, answer }
}

// Copied from e2e/proposals.spec.ts (private to that file).
function readProposalOnDisk(folder: string, proposalId: string, boardId = BOARD_ID): Proposal | null {
  const full = path.join(folder, '.yuriful', 'proposals', boardId, `${proposalId}.json`)
  if (!fs.existsSync(full)) return null
  return parseProposal(JSON.parse(fs.readFileSync(full, 'utf8')))
}

function listProposalFiles(folder: string, boardId = BOARD_ID): string[] {
  const dir = path.join(folder, '.yuriful', 'proposals', boardId)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => !f.startsWith('.') && f.endsWith('.json'))
}

function readBoardOnDisk(folder: string, fileName = BOARD_FILE): { text: string; objects: TextRecord[] } {
  const filePath = path.join(folder, 'boards', fileName)
  const text = fs.readFileSync(filePath, 'utf8')
  const parsed = readBoardFile(text)
  if (!parsed.ok) throw new Error(`Expected valid board file at ${filePath}, got ${parsed.reason}: ${parsed.detail}`)
  const objects = parsed.board.objects.filter((o): o is TextRecord => o.type === 'text')
  return { text, objects }
}

/** Holds N4.1: asserts no two text records of the saved board name the same noteFile. */
function assertNoDuplicateNoteFiles(folder: string, fileName = BOARD_FILE): void {
  const noteFiles = readBoardOnDisk(folder, fileName)
    .objects.map((o) => o.noteFile)
    .filter((f): f is string => f !== undefined)
  const folded = noteFiles.map(foldCase)
  expect(new Set(folded).size, `duplicate noteFile in ${fileName}: ${JSON.stringify(noteFiles)}`).toBe(folded.length)
}

async function waitSavedBoard(folder: string, ready: (objects: TextRecord[]) => boolean, fileName = BOARD_FILE): Promise<void> {
  await pollForSave(() => ready(readBoardOnDisk(folder, fileName).objects), 15_000).toBe(true)
}

function snapshotNotesDir(notesDir: string): Array<[string, string]> {
  if (!fs.existsSync(notesDir)) return []
  return fs
    .readdirSync(notesDir)
    .filter((f) => !f.startsWith('.'))
    .sort()
    .map((f) => [f, fs.readFileSync(path.join(notesDir, f), 'utf8')])
}

interface WriteWatch {
  boardSaves: string[]
  noteWrites: string[]
  clear(): void
}

function watchWrites(page: Page): WriteWatch {
  const boardSaves: string[] = []
  const noteWrites: string[] = []
  page.on('request', (req) => {
    const pathname = new URL(req.url()).pathname
    if (req.method() === 'POST' && pathname.endsWith('/save')) boardSaves.push(`${req.method()} ${pathname}`)
    if ((req.method() === 'PUT' || req.method() === 'POST') && pathname.startsWith('/api/notes')) {
      noteWrites.push(`${req.method()} ${pathname}`)
    }
  })
  return {
    boardSaves,
    noteWrites,
    clear() {
      boardSaves.length = 0
      noteWrites.length = 0
    },
  }
}

interface Env {
  vault: VaultProcess
  context: BrowserContext
  page: Page
  notesDir: string
  writes: WriteWatch
  note(name: string): string | null
}

// Adapted from withNotesBoard in e2e/notes.spec.ts (private to that file), adding extraBoards and write-request watching.
async function withNoteOnceBoard(
  browser: Browser,
  seed: {
    objects: ObjectRecord[]
    frames?: FrameRecord[]
    notes?: Record<string, string>
    extraBoards?: Array<{ fileName: string; id: string; title: string; objects: ObjectRecord[] }>
    boardFile?: string
    boardId?: string
    boardTitle?: string
  },
  runTest: (env: Env) => Promise<void>,
): Promise<void> {
  const boardFile = seed.boardFile ?? BOARD_FILE
  const boardId = seed.boardId ?? BOARD_ID
  const board: BoardState = { title: seed.boardTitle ?? 'Notes', frames: seed.frames ?? [], objects: seed.objects }
  const text = writeBoardFile(board, { id: boardId, savedBy: 'test-seed' })
  if (!text) throw new Error('writeBoardFile failed')
  const vault = await startVaultProcess({ folderName: 'Studio', seedBoardFile: { fileName: boardFile, text } })
  const notesDir = path.join(vault.folder, 'notes')
  fs.mkdirSync(notesDir, { recursive: true })
  for (const [name, content] of Object.entries(seed.notes ?? {})) {
    fs.writeFileSync(path.join(notesDir, name), content, 'utf8')
  }
  for (const extra of seed.extraBoards ?? []) {
    const extraText = writeBoardFile({ title: extra.title, frames: [], objects: extra.objects }, { id: extra.id, savedBy: 'test-seed' })
    if (!extraText) throw new Error(`writeBoardFile failed for ${extra.fileName}`)
    fs.writeFileSync(path.join(vault.folder, 'boards', extra.fileName), extraText, 'utf8')
  }
  const context = await newVaultContext(browser)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: vault.url })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const writes = watchWrites(page)
  const note = (name: string) => {
    const p = path.join(notesDir, name)
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null
  }
  try {
    await quickBoardSaves({ page }, test.info())
    await page.goto(`${vault.url}${addressOf(boardFile)}`)
    await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
    await runTest({ vault, context, page, notesDir, writes, note })
    expect(errors).toEqual([])
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

// =================================================================================================
// N4.2: Insert existing note… labels notes on this board, jumps/selects without adding or saving, filters both
// =================================================================================================

// Holds N4.2 (and N4.1): Insert existing note… marks notes already on this board with "On this board", selecting an in-view card without moving or saving, filtering both, and placing another note as today.
test('N4.2: Insert existing note… shows "On this board", selects an in-view card without moving view or saving, filters both, and still places another note', async ({
  browser,
}) => {
  const pressing = card('card-pressing', { text: 'Sleeve pressing details', noteFile: 'Pressing notes.md' }, { left: 200, top: 160 })
  await withNoteOnceBoard(
    browser,
    {
      objects: [pressing],
      notes: {
        'Pressing notes.md': 'Sleeve pressing details\n',
        'Tracklist.md': 'Sleeve tracklist\n',
      },
    },
    async ({ page, vault, writes }) => {
      await expect(cardEl(page, 'card-pressing')).toContainText('Sleeve pressing details')
      await waitLiveConnected(vault)
      await expect.poll(async () => (await readLiveContext(vault)).visibleIds).toContain('card-pressing')
      expect((await readLiveContext(vault)).selectedIds).toEqual([])

      const vpBefore = (await readLiveContext(vault)).viewport
      const boardBefore = readBoardOnDisk(vault.folder).text
      const historyBefore = snapshotVaultHistory(vault.folder)
      writes.clear()

      // Open Insert existing note…: Pressing notes.md carries "On this board", Tracklist.md does not.
      await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
      const picker = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
      const pressingRow = picker.getByRole('button', { name: /Pressing notes\.md/ })
      const tracklistRow = picker.getByRole('button', { name: /Tracklist\.md/ })
      await expect(pressingRow).toBeVisible()
      await expect(tracklistRow).toBeVisible()
      await expect(pressingRow).toContainText('On this board')
      await expect(tracklistRow).not.toContainText('On this board')

      // Typed filter text finds both notes (shared word in first line) and each individually.
      const filter = picker.getByRole('searchbox', { name: 'Filter notes' })
      await filter.fill('sleeve')
      await expect(pressingRow).toBeVisible()
      await expect(tracklistRow).toBeVisible()
      await filter.fill('Pressing')
      await expect(pressingRow).toBeVisible()
      await expect(tracklistRow).toHaveCount(0)
      await filter.fill('Track')
      await expect(tracklistRow).toBeVisible()
      await expect(pressingRow).toHaveCount(0)
      await filter.fill('')

      // Choose Pressing notes.md while its card is wholly in view: closes picker, selects card,
      // adds nothing, keeps Undo off, leaves view still, and sends no board or note save.
      await pressingRow.click()
      await expect(picker).toHaveCount(0)
      await expect(page.locator('.scene-layer [data-id]')).toHaveCount(1)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['card-pressing'])
      await expect(fileField(page)).toHaveValue('Pressing notes')
      await expect(undoButton(page)).toBeDisabled()
      await expect(headerSaveStatus(page)).not.toContainText(/Unsaved|Saving/i)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect((await readLiveContext(vault)).viewport).toEqual(vpBefore)
      expect(writes.boardSaves).toEqual([])
      expect(writes.noteWrites).toEqual([])
      expect(readBoardOnDisk(vault.folder).text).toBe(boardBefore)
      expect(snapshotVaultHistory(vault.folder)).toBe(historyBefore)

      // Choosing the other note still places a card as today.
      await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
      const pickerAgain = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
      await pickerAgain.getByRole('button', { name: /Tracklist\.md/ }).click()
      await expect(pickerAgain).toHaveCount(0)
      await expect(page.locator('.scene-layer [data-id]')).toHaveCount(2)
      await expect(page.locator('.scene-layer')).toContainText('Sleeve tracklist')
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Tracklist.md'))
      assertNoDuplicateNoteFiles(vault.folder)
    },
  )
})

// Holds N4.2 (and N4.1): Insert existing note… on a card scrolled far out of view selects it and brings it into view with no card added, no Undo and no save.
test('N4.2: Insert existing note… on a note whose card is far out of view selects it and brings it into view without adding or saving', async ({ browser }) => {
  const far = card('card-far', { text: 'Far pressing details', noteFile: 'Pressing notes.md' }, { left: 2800, top: 2000 })
  await withNoteOnceBoard(
    browser,
    {
      objects: [far],
      notes: {
        'Pressing notes.md': 'Far pressing details\n',
        'Tracklist.md': 'Side A\n',
      },
    },
    async ({ page, vault, writes }) => {
      await waitLiveConnected(vault)
      expect((await readLiveContext(vault)).visibleIds).not.toContain('card-far')
      expect((await readLiveContext(vault)).selectedIds).toEqual([])
      const boardBefore = readBoardOnDisk(vault.folder).text
      const historyBefore = snapshotVaultHistory(vault.folder)
      writes.clear()

      await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
      const picker = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
      const pressingRow = picker.getByRole('button', { name: /Pressing notes\.md/ })
      await pressingRow.click()

      await expect(picker).toHaveCount(0)
      await expect(page.locator('.scene-layer [data-id]')).toHaveCount(1)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['card-far'])
      await expect.poll(async () => (await readLiveContext(vault)).visibleIds).toContain('card-far')
      await expect(cardEl(page, 'card-far')).toBeVisible()
      const box = (await cardEl(page, 'card-far').boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(1280)
      expect(box.y + box.height).toBeLessThanOrEqual(800)

      await expect(undoButton(page)).toBeDisabled()
      await expect(headerSaveStatus(page)).not.toContainText(/Unsaved|Saving/i)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(writes.boardSaves).toEqual([])
      expect(writes.noteWrites).toEqual([])
      expect(readBoardOnDisk(vault.folder).text).toBe(boardBefore)
      expect(snapshotVaultHistory(vault.folder)).toBe(historyBefore)
      assertNoDuplicateNoteFiles(vault.folder)
    },
  )
})

// =================================================================================================
// N4.3: Choose file… does not offer a note another card of the board shows
// =================================================================================================

// Holds N4.3 (and N4.1): Choose file… hides notes already shown on another card, offers unshown notes, and offers a note again once its card is deleted.
test('N4.3: Choose file… omits notes already on this board, links to an unshown note, and offers a note again after its card is deleted', async ({
  browser,
}) => {
  // Choose file… opens from a missing note card in the Inspector; card A starts missing so Choose file… is shown.
  const cardA = card('card-a', { text: 'Last known words of A', noteFile: 'Missing A.md' }, { left: 120, top: 120 })
  const cardB = card('card-b', { text: 'Words of B', noteFile: 'Note B.md' }, { left: 480, top: 120 })
  const otherBoardCard = card('card-other-b', { text: 'Words of B', noteFile: 'Note B.md' }, { left: 120, top: 120 })

  await withNoteOnceBoard(
    browser,
    {
      objects: [cardA, cardB],
      notes: {
        'Note B.md': 'Words of B\n',
        'Note C.md': 'Words of C\n',
      },
      extraBoards: [{ fileName: 'Other.board.jsonl', id: 'board-other-n4-3', title: 'Other', objects: [otherBoardCard] }],
    },
    async ({ page, vault, notesDir, note }) => {
      await expect(cardEl(page, 'card-b')).toContainText('Words of B')
      await expect(page.locator('.note-badge[data-kind="missing"]')).toHaveText('Missing note')

      // Select A, open Choose file…: Note B.md is NOT offered; Note C.md IS offered.
      await select(page, 'card-a')
      await inspector(page).getByRole('button', { name: 'Choose file…', exact: true }).click()
      const picker = page.getByRole('dialog', { name: 'Choose file', exact: true })
      await expect(picker.getByRole('button', { name: /Note C\.md/ })).toBeVisible()
      await expect(picker.getByRole('button', { name: /Note B\.md/ })).toHaveCount(0)

      // Choosing C links A to Note C.md as today.
      await picker.getByRole('button', { name: /Note C\.md/ }).click()
      await expect(picker).toHaveCount(0)
      await expect(cardEl(page, 'card-a')).toContainText('Words of C')
      await expect(page.locator('.note-badge')).toHaveCount(0)
      await waitSavedBoard(vault.folder, (objs) => objs.find((o) => o.id === 'card-a')?.noteFile === 'Note C.md')
      assertNoDuplicateNoteFiles(vault.folder)

      // Delete B's card (Other.board.jsonl still shows Note B.md, so the file stays in notes/).
      await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
      await select(page, 'card-b')
      await page.keyboard.press('Delete')
      await expect(cardEl(page, 'card-b')).toHaveCount(0)
      await waitSavedBoard(vault.folder, (objs) => !objs.some((o) => o.id === 'card-b'))
      expect(note('Note B.md')).toBe('Words of B\n')

      // Make A missing again so Choose file… opens on A: Note B.md is offered again and can be chosen.
      fs.unlinkSync(path.join(notesDir, 'Note C.md'))
      await expect(page.locator('.note-badge[data-kind="missing"]')).toHaveText('Missing note')
      await select(page, 'card-a')
      await inspector(page).getByRole('button', { name: 'Choose file…', exact: true }).click()
      const pickerAfterDelete = page.getByRole('dialog', { name: 'Choose file', exact: true })
      await expect(pickerAfterDelete.getByRole('button', { name: /Note B\.md/ })).toBeVisible()
      await pickerAfterDelete.getByRole('button', { name: /Note B\.md/ }).click()
      await expect(pickerAfterDelete).toHaveCount(0)
      await expect(cardEl(page, 'card-a')).toContainText('Words of B')
      await waitSavedBoard(vault.folder, (objs) => objs.find((o) => o.id === 'card-a')?.noteFile === 'Note B.md')
      assertNoDuplicateNoteFiles(vault.folder)
    },
  )
})

// =================================================================================================
// N4.4: Duplicate, paste and Create Markdown note stay unchanged
// =================================================================================================

// Holds N4.4 (and N4.1): Duplicate, paste and Create Markdown note each create a distinct file and leave no note on two cards.
test('N4.4: Duplicate, paste and Create Markdown note each make a file of their own and keep one card per note', async ({ browser }) => {
  const noteCard = card('card-note', { text: 'cached', noteFile: 'Pressing notes.md' }, { left: 120, top: 120 })
  const plainCard = card('card-plain', { text: 'Liner draft\nSecond line' }, { left: 120, top: 340 })
  await withNoteOnceBoard(
    browser,
    {
      objects: [noteCard, plainCard],
      notes: { 'Pressing notes.md': 'Matte sleeve\n' },
    },
    async ({ page, vault, note }) => {
      await expect(cardEl(page, 'card-note')).toContainText('Matte sleeve')

      // Duplicate makes "Pressing notes 2.md".
      await select(page, 'card-note')
      await page.getByRole('button', { name: 'Duplicate', exact: true }).click()
      await pollForSave(() => note('Pressing notes 2.md')).toBe('Matte sleeve\n')
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Pressing notes 2.md'))
      assertNoDuplicateNoteFiles(vault.folder)

      // Copy and paste makes "Pressing notes 3.md".
      await select(page, 'card-note')
      await page.keyboard.press('ControlOrMeta+c')
      await page.keyboard.press('ControlOrMeta+v')
      await pollForSave(() => note('Pressing notes 3.md')).toBe('Matte sleeve\n')
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Pressing notes 3.md'))
      expect(note('Pressing notes.md')).toBe('Matte sleeve\n')
      assertNoDuplicateNoteFiles(vault.folder)

      // Create Markdown note on plain text makes "Liner draft.md".
      await select(page, 'card-plain')
      await inspector(page).getByRole('button', { name: 'Create Markdown note', exact: true }).click()
      const nameInput = page.getByRole('textbox', { name: 'Note name', exact: true })
      await expect(nameInput).toHaveValue('Liner draft')
      await nameInput.press('Enter')
      await pollForSave(() => note('Liner draft.md')).toBe('Liner draft\n\nSecond line')
      await waitSavedBoard(vault.folder, (objs) => objs.find((o) => o.id === 'card-plain')?.noteFile === 'Liner draft.md')

      const noteFiles = readBoardOnDisk(vault.folder)
        .objects.map((o) => o.noteFile)
        .filter((f): f is string => f !== undefined)
        .sort()
      expect(noteFiles).toEqual(['Liner draft.md', 'Pressing notes 2.md', 'Pressing notes 3.md', 'Pressing notes.md'])
      assertNoDuplicateNoteFiles(vault.folder)
    },
  )
})

// =================================================================================================
// N4.5: Proposals refuse notes already on this board or repeated, and mark placed notes out of date
// =================================================================================================

// Holds N4.5 (and N4.1): folder API and CLI refuse adding a note already on this board or adding the same note twice, storing nothing.
test('N4.5: proposals refuse a note already on this board (API & CLI) and a proposal whose two changes add the same note', async ({
  browser,
}) => {
  test.setTimeout(90_000)
  const pressing = card('card-pressing', { text: 'Pressing details', noteFile: 'Pressing notes.md', code: 'N3' }, { left: 120, top: 120 })
  await withNoteOnceBoard(
    browser,
    {
      objects: [pressing],
      notes: {
        'Pressing notes.md': 'Pressing details\n',
        'Tracklist.md': 'Side A\n\nTrack one\n',
      },
    },
    async ({ page, vault }) => {
      await expect(cardEl(page, 'card-pressing')).toContainText('Pressing details')
      await waitLiveConnected(vault)

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-n4-propose-'))
      try {
        // 1. Folder API refuses adding a note already on the board; nothing is stored.
        const alreadyApi = await postProposal(vault, {
          reason: 'Place pressing notes again',
          changes: [{ kind: 'add-text', note: 'Pressing notes.md' }],
        })
        expect(alreadyApi.status).toBe(422)
        expect(alreadyApi.answer.ok).toBe(false)
        if (!alreadyApi.answer.ok && alreadyApi.answer.error === 'invalid-draft') {
          expect(alreadyApi.answer.refusals.some((r) => r.includes('Pressing notes.md') && r.endsWith('is already on this board.'))).toBe(true)
        } else {
          throw new Error(`Expected invalid-draft refusal, got ${JSON.stringify(alreadyApi.answer)}`)
        }
        expect(listProposalFiles(vault.folder)).toEqual([])

        // 2. CLI `propose` refuses adding a note already on the board; nothing is stored.
        const alreadyFile = path.join(tmpDir, 'already.json')
        fs.writeFileSync(alreadyFile, JSON.stringify([{ kind: 'add-text', note: 'Pressing notes.md' }]), 'utf8')
        const alreadyCli = await runInProcess(run, [vault.folder, 'propose', BOARD_FILE, '--reason', 'Place pressing notes again', '--file', alreadyFile])
        expect(alreadyCli.code).toBe(1)
        expect(alreadyCli.out).toBe('')
        expect(alreadyCli.err).toContain('Pressing notes.md')
        expect(alreadyCli.err.trim().endsWith('is already on this board.')).toBe(true)
        expect(listProposalFiles(vault.folder)).toEqual([])

        // 3. Two changes adding the same note (not yet on the board): refused by API and CLI, naming the note; nothing is stored.
        const twiceApi = await postProposal(vault, {
          reason: 'Add tracklist twice',
          changes: [
            { kind: 'add-text', note: 'Tracklist.md' },
            { kind: 'add-text', note: 'Tracklist.md' },
          ],
        })
        expect(twiceApi.status).toBe(422)
        expect(twiceApi.answer.ok).toBe(false)
        if (!twiceApi.answer.ok && twiceApi.answer.error === 'invalid-draft') {
          expect(twiceApi.answer.refusals.some((r) => r.includes('Tracklist.md'))).toBe(true)
        } else {
          throw new Error(`Expected invalid-draft refusal for duplicate note, got ${JSON.stringify(twiceApi.answer)}`)
        }
        expect(listProposalFiles(vault.folder)).toEqual([])

        const twiceFile = path.join(tmpDir, 'twice.json')
        fs.writeFileSync(
          twiceFile,
          JSON.stringify([
            { kind: 'add-text', note: 'Tracklist.md' },
            { kind: 'add-text', note: 'Tracklist.md' },
          ]),
          'utf8',
        )
        const twiceCli = await runInProcess(run, [vault.folder, 'propose', BOARD_FILE, '--reason', 'Add tracklist twice', '--file', twiceFile])
        expect(twiceCli.code).toBe(1)
        expect(twiceCli.err).toContain('Tracklist.md')
        expect(listProposalFiles(vault.folder)).toEqual([])

        assertNoDuplicateNoteFiles(vault.folder)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    },
  )
})

// Holds N4.5 (and N4.1): a proposal adding an unshown note accepts as today, and one whose note is placed via Insert existing note… before deciding goes out of date in both the panel and CLI `proposals`.
test('N4.5: a proposal adding an unshown note works as today, and goes out of date once placed via Insert existing note… before deciding', async ({
  browser,
}) => {
  test.setTimeout(90_000)
  const pressing = card('card-pressing', { text: 'Pressing details', noteFile: 'Pressing notes.md', code: 'N3' }, { left: 120, top: 120 })
  await withNoteOnceBoard(
    browser,
    {
      objects: [pressing],
      notes: {
        'Pressing notes.md': 'Pressing details\n',
        'Tracklist.md': 'Side A\n\nTrack one\n',
        'Sleeve copy.md': 'Gatefold matte\n',
      },
    },
    async ({ page, vault }) => {
      await expect(cardEl(page, 'card-pressing')).toContainText('Pressing details')
      await waitLiveConnected(vault)

      // 1. Proposal adding a note NOT on the board (Sleeve copy.md): accepted and placed as today.
      const sleevePost = await postProposal(vault, {
        reason: 'Add sleeve copy note',
        changes: [{ kind: 'add-text', note: 'Sleeve copy.md' }],
      })
      expect(sleevePost.status).toBe(201)
      if (!sleevePost.answer.ok) throw new Error(`Expected 201, got ${JSON.stringify(sleevePost.answer)}`)
      const sleeveProp = sleevePost.answer.proposal
      await expect(mark(page, sleeveProp.id, 1)).toBeVisible({ timeout: 15_000 })
      await proposalsButton(page, 1).click()
      await rowAcceptButton(proposalRow(page, sleeveProp.id, 1), 1).click()
      await expect(page.locator('.scene-layer')).toContainText('Gatefold matte')
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Sleeve copy.md'))
      await proposalsButton(page, 0).click()
      await expect(proposalsPanel(page)).toHaveCount(0)

      // 2. Proposal adding Tracklist.md (not yet on the board): filed fine, then person places
      //    Tracklist.md with Insert existing note… before deciding -> row goes out of date with "... was added to this board since.",
      //    Accept is off, CLI `proposals` sees the same state and reason, and Reject works.
      const trackPost = await postProposal(vault, {
        reason: 'Add tracklist note',
        changes: [{ kind: 'add-text', note: 'Tracklist.md' }],
      })
      expect(trackPost.status).toBe(201)
      if (!trackPost.answer.ok) throw new Error(`Expected 201, got ${JSON.stringify(trackPost.answer)}`)
      const trackProp = trackPost.answer.proposal
      await expect(mark(page, trackProp.id, 1)).toBeVisible({ timeout: 15_000 })

      // Person places Tracklist.md with Insert existing note… before deciding.
      await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
      const picker = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
      await picker.getByRole('button', { name: /Tracklist\.md/ }).click()
      await expect(picker).toHaveCount(0)
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Tracklist.md'))

      // Open Proposals panel: row is out of date, sentence names Tracklist.md and ends "was added to this board since.", Accept is off.
      await proposalsButton(page, 1).click()
      const row = proposalRow(page, trackProp.id, 1)
      await expect(row).toBeVisible()
      const noteEl = row.locator('.proposal-row-note')
      await expect(noteEl).toBeVisible()
      const reasonText = (await noteEl.innerText()).trim()
      expect(reasonText).toContain('Tracklist.md')
      expect(reasonText.endsWith('was added to this board since.')).toBe(true)
      await expectButtonOff(rowAcceptButton(row, 1))

      // Agent reading it back (`proposals` CLI) sees the same out-of-date state and reason.
      const cliList = await runInProcess(run, [vault.folder, 'proposals', BOARD_FILE])
      expect(cliList.code).toBe(0)
      expect(cliList.err).toBe('')
      expect(cliList.out).toContain(`out of date. ${reasonText}`)

      // Reject works and removes the row.
      await rowRejectButton(row, 1).click()
      await expect(row).toHaveCount(0)
      await expect(proposalsPanel(page)).toContainText('Nothing waiting.')
      await expect.poll(() => readProposalOnDisk(vault.folder, trackProp.id)?.items[0]?.outcome?.state).toBe('rejected')
      assertNoDuplicateNoteFiles(vault.folder)
    },
  )
})

// =================================================================================================
// N4.6: Opening a hand-written board with duplicate note cards splits extras; clean board writes nothing
// =================================================================================================

// Holds N4.6 (and N4.1): opening a board with three cards naming one note keeps the note on the first in stored order, forks the other two with no undo step, persists across reload, and isolates typing.
test('N4.6: a hand-written board with three cards of one note keeps the first and gives the other two their own files with no undo step', async ({
  browser,
}) => {
  const c1 = card('c1', { text: 'Pressing details', noteFile: 'Pressing notes.md' }, { left: 80, top: 80 })
  const c2 = card('c2', { text: 'Second card last known words', noteFile: 'Pressing notes.md' }, { left: 420, top: 80 })
  const c3 = card('c3', { text: 'Pressing details', noteFile: 'Pressing notes.md' }, { left: 80, top: 300 })

  await withNoteOnceBoard(
    browser,
    {
      objects: [c1, c2, c3],
      notes: { 'Pressing notes.md': 'Pressing details\n' },
    },
    async ({ page, vault, note }) => {
      // Wait for the two duplicate cards to get files of their own and for the saved board to record all three distinct files.
      await pollForSave(() => note('Pressing notes 2.md'), 15_000).not.toBeNull()
      await pollForSave(() => note('Pressing notes 3.md'), 15_000).not.toBeNull()
      await waitSavedBoard(vault.folder, (objs) => {
        const files = objs.map((o) => o.noteFile).filter((f): f is string => f !== undefined)
        return files.length === 3 && new Set(files).size === 3
      })

      const saved = readBoardOnDisk(vault.folder).objects
      const s1 = saved.find((o) => o.id === 'c1')!
      const s2 = saved.find((o) => o.id === 'c2')!
      const s3 = saved.find((o) => o.id === 'c3')!

      // First card in stored order keeps Pressing notes.md; the other two got Pressing notes 2.md and Pressing notes 3.md.
      expect(s1.noteFile).toBe('Pressing notes.md')
      expect([s2.noteFile, s3.noteFile].sort()).toEqual(['Pressing notes 2.md', 'Pressing notes 3.md'])
      const file2 = s2.noteFile!
      const file3 = s3.noteFile!

      // Each card's file holds the words that card shows.
      await expect(cardEl(page, 'c1')).toHaveText('Pressing details')
      const c2Shown = (await cardEl(page, 'c2').innerText()).trim()
      const c3Shown = (await cardEl(page, 'c3').innerText()).trim()
      expect(c2Shown.length).toBeGreaterThan(0)
      expect(c3Shown.length).toBeGreaterThan(0)
      expect(note('Pressing notes.md')?.trim()).toBe('Pressing details')
      expect(note(file2)?.trim()).toBe(c2Shown)
      expect(note(file3)?.trim()).toBe(c3Shown)

      // No undo step was made by splitting on open.
      await expect(undoButton(page)).toBeDisabled()
      assertNoDuplicateNoteFiles(vault.folder)

      // Reload shows the same three cards and files.
      await page.reload()
      await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
      await expect(cardEl(page, 'c1')).toHaveText('Pressing details')
      await expect(cardEl(page, 'c2')).toHaveText(c2Shown)
      await expect(cardEl(page, 'c3')).toHaveText(c3Shown)

      // Typing in c2 changes only c2's own file; the other two files and cards stay untouched.
      const file3Before = note(file3)
      await edit(page, 'c2')
      await page.keyboard.press(SELECT_ALL)
      await page.keyboard.type('Only in second copy')
      await page.keyboard.press('Escape')
      await expect(editorEl(page)).toHaveCount(0)

      await pollForSave(() => note(file2)?.trim(), 15_000).toBe('Only in second copy')
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(note('Pressing notes.md')).toBe('Pressing details\n')
      expect(note(file3)).toBe(file3Before)
      await expect(cardEl(page, 'c1')).toHaveText('Pressing details')
      await expect(cardEl(page, 'c3')).toHaveText(c3Shown)
      assertNoDuplicateNoteFiles(vault.folder)
    },
  )
})

// Holds N4.6 (and N4.1): a valid board (one card per note) opens with zero board saves and zero note saves.
test('N4.6: opening a board with one card per note writes nothing at all (no board save and no note save)', { tag: '@save-timing' }, async ({ browser }) => {
  const c1 = card('c1', { text: 'Pressing details', noteFile: 'Pressing notes.md' }, { left: 80, top: 80 })
  const c2 = card('c2', { text: 'Side A', noteFile: 'Tracklist.md' }, { left: 420, top: 80 })
  const plain = card('c3', { text: 'Loose caption' }, { left: 80, top: 300 })

  const board: BoardState = { title: 'Clean', frames: [], objects: [c1, c2, plain] }
  const seeded = writeBoardFile(board, { id: 'board-clean-n4-6', savedBy: 'test-seed' })
  if (!seeded) throw new Error('writeBoardFile failed')
  const vault = await startVaultProcess({ folderName: 'Studio', seedBoardFile: { fileName: BOARD_FILE, text: seeded } })
  const notesDir = path.join(vault.folder, 'notes')
  fs.mkdirSync(notesDir, { recursive: true })
  fs.writeFileSync(path.join(notesDir, 'Pressing notes.md'), 'Pressing details\n', 'utf8')
  fs.writeFileSync(path.join(notesDir, 'Tracklist.md'), 'Side A\n', 'utf8')

  const boardBefore = readBoardOnDisk(vault.folder).text
  const historyBefore = snapshotVaultHistory(vault.folder)
  const notesBefore = snapshotNotesDir(notesDir)

  const context = await newVaultContext(browser)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const writes = watchWrites(page)

  try {
    await quickBoardSaves({ page }, test.info())
    await openBoardAddress(page, vault)
    await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
    await expect(cardEl(page, 'c1')).toHaveText('Pressing details')
    await expect(cardEl(page, 'c2')).toHaveText('Side A')

    await page.waitForTimeout(AUTOSAVE_QUIET_MS)
    expect(writes.boardSaves).toEqual([])
    expect(writes.noteWrites).toEqual([])
    expect(readBoardOnDisk(vault.folder).text).toBe(boardBefore)
    expect(snapshotVaultHistory(vault.folder)).toBe(historyBefore)
    expect(snapshotNotesDir(notesDir)).toEqual(notesBefore)
    await expect(undoButton(page)).toBeDisabled()
    assertNoDuplicateNoteFiles(vault.folder)
    expect(errors).toEqual([])
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
})

// =================================================================================================
// N4.7: The same note on two boards of one folder works as today
// =================================================================================================

// Holds N4.7 (and N4.1): two boards in one folder can each hold one card of the same note; typing on one and reloading the other shows the new words.
test('N4.7: the same note on two boards of one folder stays linked to its file across boards', async ({ browser }) => {
  const b1Card = card('b1-note', { text: 'cached', noteFile: 'Shared.md' }, { left: 120, top: 120 })
  const b2Card = card('b2-note', { text: 'cached', noteFile: 'Shared.md' }, { left: 120, top: 120 })

  await withNoteOnceBoard(
    browser,
    {
      boardFile: 'Board One.board.jsonl',
      boardId: 'board-one-n4-7',
      boardTitle: 'Board One',
      objects: [b1Card],
      extraBoards: [{ fileName: 'Board Two.board.jsonl', id: 'board-two-n4-7', title: 'Board Two', objects: [b2Card] }],
      notes: { 'Shared.md': 'Original shared words\n' },
    },
    async ({ page: page1, context, vault, notesDir, note }) => {
      await expect(cardEl(page1, 'b1-note')).toHaveText('Original shared words')

      const page2 = await context.newPage()
      const page2Errors: string[] = []
      page2.on('pageerror', (e) => page2Errors.push(e.message))
      try {
        await quickBoardSaves({ page: page2 }, test.info())
        await page2.goto(`${vault.url}${addressOf('Board Two.board.jsonl')}`)
        await expect(undoButton(page2)).toBeVisible({ timeout: APP_READY_MS })
        await expect(cardEl(page2, 'b2-note')).toHaveText('Original shared words')

        // Type on Board One and wait for Shared.md to save.
        await edit(page1, 'b1-note')
        await page1.keyboard.press(SELECT_ALL)
        await page1.keyboard.type('Updated from board one')
        await page1.keyboard.press('Escape')
        await expect(editorEl(page1)).toHaveCount(0)
        await pollForSave(() => note('Shared.md'), 15_000).toBe('Updated from board one\n')

        // Reload Board Two: it shows the updated words from Shared.md, with no split copy created.
        await page2.reload()
        await expect(undoButton(page2)).toBeVisible({ timeout: APP_READY_MS })
        await expect(cardEl(page2, 'b2-note')).toHaveText('Updated from board one')
        expect(fs.readdirSync(notesDir).sort()).toEqual(['Shared.md'])

        assertNoDuplicateNoteFiles(vault.folder, 'Board One.board.jsonl')
        assertNoDuplicateNoteFiles(vault.folder, 'Board Two.board.jsonl')
        expect(page2Errors).toEqual([])
      } finally {
        await page2.close()
      }
    },
  )
})

// =================================================================================================
// N4.1: Undo and Redo through Insert existing note…, delete, Undo, Redo never leaves two cards of one note
// =================================================================================================

// Holds N4.1: Undo and Redo through Insert existing note…, delete the card, Undo, Redo never leaves two cards naming the same noteFile.
test('N4.1: Undo and Redo through Insert existing note…, delete, Undo, Redo never leaves two cards of the same note', async ({ browser }) => {
  const other = card('card-other', { text: 'Loose words' }, { left: 80, top: 80 })
  await withNoteOnceBoard(
    browser,
    {
      objects: [other],
      notes: { 'Tracklist.md': 'Side A\n\nOne\n' },
    },
    async ({ page, vault, note }) => {
      const countOfTracklist = () => readBoardOnDisk(vault.folder).objects.filter((o) => o.noteFile === 'Tracklist.md').length

      // 1. Insert existing note… places Tracklist.md (1 card).
      await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
      const picker = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
      await picker.getByRole('button', { name: /Tracklist\.md/ }).click()
      await expect(picker).toHaveCount(0)
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Tracklist.md'))
      expect(countOfTracklist()).toBe(1)
      assertNoDuplicateNoteFiles(vault.folder)

      // 2. Delete the placed card (0 cards, file binned).
      await page.keyboard.press('Delete')
      await pollForSave(() => note('Tracklist.md'), 15_000).toBeNull()
      await waitSavedBoard(vault.folder, (objs) => !objs.some((o) => o.noteFile === 'Tracklist.md'))
      expect(countOfTracklist()).toBe(0)
      assertNoDuplicateNoteFiles(vault.folder)

      // 3. Undo delete: card and file return (1 card).
      await toolbarUndo(page).click()
      await pollForSave(() => note('Tracklist.md'), 15_000).toBe('Side A\n\nOne\n')
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Tracklist.md'))
      expect(countOfTracklist()).toBe(1)
      assertNoDuplicateNoteFiles(vault.folder)

      // 4. Redo delete: card goes again (0 cards).
      await redoButton(page).click()
      await pollForSave(() => note('Tracklist.md'), 15_000).toBeNull()
      await waitSavedBoard(vault.folder, (objs) => !objs.some((o) => o.noteFile === 'Tracklist.md'))
      expect(countOfTracklist()).toBe(0)
      assertNoDuplicateNoteFiles(vault.folder)

      // 5. Undo twice back to before Insert existing note… (1 card, then 0 cards).
      await toolbarUndo(page).click()
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Tracklist.md'))
      expect(countOfTracklist()).toBe(1)
      assertNoDuplicateNoteFiles(vault.folder)

      await toolbarUndo(page).click()
      await waitSavedBoard(vault.folder, (objs) => !objs.some((o) => o.noteFile === 'Tracklist.md'))
      expect(countOfTracklist()).toBe(0)
      assertNoDuplicateNoteFiles(vault.folder)

      // 6. Redo Insert existing note…: back to 1 card, never 2.
      await redoButton(page).click()
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.noteFile === 'Tracklist.md'))
      expect(countOfTracklist()).toBe(1)
      assertNoDuplicateNoteFiles(vault.folder)
    },
  )
})

// =================================================================================================
// N5: words typed into a note are never replaced by the first reading of its file
// =================================================================================================

/**
 * Holds the next GET of the note `file` until `release` is called; `seen` settles once it is held. Later GETs
 * and saves (PUT) of the note pass at once.
 */
async function holdNoteRead(page: Page, file: string): Promise<{ seen: Promise<void>; release: () => void; held: () => number }> {
  const pathname = `/api/notes/${encodeURIComponent(file)}`
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  let noticed = () => {}
  const seen = new Promise<void>((r) => (noticed = r))
  let held = 0
  let open = true
  await page.route(
    (url) => url.pathname === pathname,
    async (route) => {
      if (route.request().method() === 'GET' && open && held === 0) {
        held++
        noticed()
        await gate
      }
      await route.continue()
    },
  )
  return {
    seen,
    release: () => {
      open = false
      release()
    },
    held: () => held,
  }
}

// Holds N5.1, N5.2 and N5.4: while a note's first read is out, its card shows the words the board stored and cannot be
// opened for typing; when the read answers, the card shows the file's words, opening has written nothing, and typing works.
test('N5: a note card cannot be typed into until its file is first read, so the read replaces nothing typed', { tag: ['@smoke', '@save-timing'] }, async ({ browser }) => {
  const pressing = card('card-pressing', { text: 'Matte sleeve', noteFile: 'Pressing notes.md' }, { left: 200, top: 160 })
  await withNoteOnceBoard(
    browser,
    { objects: [pressing], notes: { 'Pressing notes.md': 'Gloss sleeve\n' } },
    async ({ page, vault, writes, note }) => {
      await expect(cardEl(page, 'card-pressing')).toContainText('Gloss sleeve')
      const boardBefore = readBoardOnDisk(vault.folder).text
      // Open the board again with the note's first read held, as on a slow or cloud-synced folder.
      const read = await holdNoteRead(page, 'Pressing notes.md')
      writes.clear()
      try {
        await page.reload()
        await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
        await read.seen
        await expect(cardEl(page, 'card-pressing')).toContainText('Matte sleeve')

        // Double-click to type, as a person would, then pause long enough for the board to save.
        const at = await centre(page, 'card-pressing')
        await page.mouse.dblclick(at.x, at.y)
        await page.waitForTimeout(300)
        const couldType = (await editorEl(page).count()) > 0
        if (couldType) {
          await page.keyboard.press('End')
          await page.keyboard.type(' typed before the read')
          await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.id === 'card-pressing' && o.text.includes('typed before the read')))
        } else {
          // Enter on the selected card does not open it either.
          await select(page, 'card-pressing')
          await page.keyboard.press('Enter')
          await page.waitForTimeout(300)
          await expect(editorEl(page)).toHaveCount(0)
          await expect(cardEl(page, 'card-pressing')).toContainText('Matte sleeve')
        }
        // As for a copy waiting for its file: the File field and the word-format buttons are off.
        await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
        await select(page, 'card-pressing')
        await expect(fileField(page)).toHaveValue('Pressing notes')
        await expect(fileField(page)).toBeDisabled()
        await expect(inspector(page).getByRole('button', { name: 'H1 (Heading 1)', exact: true })).toBeDisabled()
        // It is still the note's card: Insert existing note… on the note selects it and adds nothing.
        await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
        await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual([])
        await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
        const placer = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
        await expect(placer.getByRole('button', { name: /Pressing notes\.md/ })).toContainText('On this board')
        await placer.getByRole('button', { name: /Pressing notes\.md/ }).click()
        await expect(placer).toHaveCount(0)
        await expect(page.locator('.scene-layer [data-id]')).toHaveCount(1)
        await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['card-pressing'])
        await expect(undoButton(page)).toBeDisabled()
        expect(read.held()).toBe(1)
        read.release()

        await expect(cardEl(page, 'card-pressing')).toContainText(couldType ? 'typed before the read' : 'Gloss sleeve')
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        // Nothing typed is lost: words that could be typed are on the card and in the file.
        if (couldType) {
          await expect(cardEl(page, 'card-pressing')).toContainText('typed before the read')
          expect(note('Pressing notes.md')).toContain('typed before the read')
        }
        expect(couldType, 'the card could be typed into before its file was read').toBe(false)
      } finally {
        read.release()
      }

      // The card shows the file's words, and opening wrote nothing: no note save, no board save.
      await expect(cardEl(page, 'card-pressing')).toHaveText('Gloss sleeve')
      await expect(undoButton(page)).toBeDisabled()
      expect(writes.noteWrites).toEqual([])
      expect(writes.boardSaves).toEqual([])
      expect(readBoardOnDisk(vault.folder).text).toBe(boardBefore)
      expect(note('Pressing notes.md')).toBe('Gloss sleeve\n')

      // Once read, the File field and the word-format buttons are on again.
      await expect(fileField(page)).toBeEnabled()
      await expect(inspector(page).getByRole('button', { name: 'H1 (Heading 1)', exact: true })).toBeEnabled()

      // Once read, typing works and reaches the file and the saved board.
      await edit(page, 'card-pressing')
      await page.keyboard.press('End')
      await page.keyboard.type(' typed after the read')
      await page.keyboard.press('Escape')
      await expect(cardEl(page, 'card-pressing')).toContainText('Gloss sleeve typed after the read')
      await pollForSave(() => note('Pressing notes.md'), 15_000).toBe('Gloss sleeve typed after the read\n')
      await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.id === 'card-pressing' && o.text.includes('typed after the read')))
    },
  )
})

// Holds N4.3 (and N4.1): a note placed on the board while Choose file… is still reading it is not linked to the missing
// card as well: the missing card stays missing and one card shows the note, on screen and in the saved board.
test('N4.3: a note placed by Insert existing note… while Choose file… reads it stays on one card; the missing card stays missing', async ({ browser }) => {
  const cardA = card('card-a', { text: 'Last known words of A', noteFile: 'Missing A.md' }, { left: 120, top: 120 })
  await withNoteOnceBoard(
    browser,
    { objects: [cardA], notes: { 'Note C.md': 'Words of C\n' } },
    async ({ page, vault }) => {
      await expect(page.locator('.note-badge[data-kind="missing"]')).toHaveText('Missing note')
      const cardsOfC = page.locator('.scene-layer [data-id]').filter({ hasText: 'Words of C' })

      // Choose file… on the missing card picks Note C.md; its read is held.
      await select(page, 'card-a')
      await inspector(page).getByRole('button', { name: 'Choose file…', exact: true }).click()
      const chooser = page.getByRole('dialog', { name: 'Choose file', exact: true })
      const read = await holdNoteRead(page, 'Note C.md')
      try {
        await chooser.getByRole('button', { name: /Note C\.md/ }).click()
        await read.seen
        // Meanwhile Insert existing note… places the same note (its own read is not held).
        await page.keyboard.press('Escape')
        await expect(chooser).toHaveCount(0)
        await page.getByRole('button', { name: 'Insert existing note…', exact: true }).click()
        const placer = page.getByRole('dialog', { name: 'Insert existing note', exact: true })
        await placer.getByRole('button', { name: /Note C\.md/ }).click()
        await expect(placer).toHaveCount(0)
        await expect(cardsOfC).toHaveCount(1)
        await waitSavedBoard(vault.folder, (objs) => objs.some((o) => o.id !== 'card-a' && o.noteFile === 'Note C.md'))
      } finally {
        read.release()
      }

      // The held read answers: the missing card is not linked to the note the board now shows.
      await waitAutosaveQuiet(page, test.info())
      await expect(cardEl(page, 'card-a')).toContainText('Last known words of A')
      await expect(page.locator('.note-badge[data-kind="missing"]')).toHaveCount(1)
      await expect(cardsOfC).toHaveCount(1)
      const saved = readBoardOnDisk(vault.folder).objects
      expect(saved.find((o) => o.id === 'card-a')?.noteFile).toBe('Missing A.md')
      expect(saved.filter((o) => o.noteFile === 'Note C.md')).toHaveLength(1)
      assertNoDuplicateNoteFiles(vault.folder)
    },
  )
})
