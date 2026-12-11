/**
 * Real-browser tests for several cards of one note on one board
 * (docs/agent-canvas-slice-8-plan.md, rule N3.1 to N3.8). Each test runs its own `npm run vault`
 * process on a temporary folder and a free port (`e2e/vaultProcess.ts`), and holds back
 * `PUT /api/notes/**` answers whenever N3 requires cards to agree at once without waiting for a save.
 */
import { expect, test } from '@playwright/test'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { findRunningVault } from '../server/local.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { LAYOUT_GAP } from '../src/model/frameLayout.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { FrameRecord, ObjectRecord, TextRecord } from '../src/model/types.ts'
import type { ProposalDraftAnswer, ProposalDraftRequest } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { APP_READY_MS, SELECT_ALL, redoButton, undoButton } from './helpers.ts'
import { newVaultContext } from './boardPages.ts'
import { openBoardAddress, readVaultBoard, startVaultProcess } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const BOARD_FILE = 'Notes.board.jsonl'
const NOTE = 'Pressing notes.md'
const EMPTY_CANVAS = { x: 760, y: 560 }

// Vault specs start their own server per test; run sequentially within this file so servers never race on .vite/vault.
test.describe.configure({ mode: 'default' })

// Copied from e2e/noteCancel.spec.ts (private to that file).
const text = (id: string, words: string, extra: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left: 0,
  top: 0,
  angle: 0,
  fontSize: 20,
  width: 260,
  text: words,
  ...extra,
})

// Copied from e2e/noteCancel.spec.ts / e2e/notes.spec.ts (private to those files).
const cardEl = (page: Page, id: string) => page.locator(`.scene-layer [data-id="${id}"]`)
const editorEl = (page: Page) => page.locator('.scene-layer [contenteditable="true"].ProseMirror')

// Copied from e2e/proposals.spec.ts (private to that file).
const proposalsButton = (page: Page, count: number): Locator =>
  page.getByRole('button', { name: `Proposals, ${count} waiting`, exact: true })
const proposalsPanel = (page: Page): Locator => page.getByRole('complementary', { name: 'Proposals' })
const proposalRow = (page: Page, proposalId: string, n: number): Locator =>
  proposalsPanel(page).locator(`[data-proposal="${proposalId}"][data-n="${n}"]`)
const rowAcceptButton = (row: Locator, n: number): Locator =>
  row.getByRole('button', { name: `Accept change ${n}`, exact: true })

// Copied from e2e/noteCancel.spec.ts (private to that file).
async function waitLiveConnected(vault: VaultProcess): Promise<void> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`http://127.0.0.1:${running.port}/api/live/context`, { headers: { Authorization: `Bearer ${running.token}` } })
    if (((await res.json()) as { ok: boolean }).ok) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Timed out waiting for the tab live link to connect')
}

// Copied from e2e/noteCancel.spec.ts (private to that file).
async function sendProposal(vault: VaultProcess, body: ProposalDraftRequest): Promise<Proposal> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const info = (await (await fetch(`http://127.0.0.1:${running.port}/api/vault`, { headers: { Authorization: `Bearer ${running.token}` } })).json()) as { vault: string }
  const res = await fetch(`http://127.0.0.1:${running.port}/api/boards/${encodeURIComponent(BOARD_FILE)}/proposals`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${running.token}`, [VAULT_HEADER]: info.vault, [AGENT_HEADER]: 'Codex', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const ans = (await res.json()) as ProposalDraftAnswer
  if (res.status !== 201 || !ans.ok) throw new Error(`POST proposals failed (${res.status}): ${JSON.stringify(ans)}`)
  return ans.proposal
}

interface RecordedPut {
  url: string
  content: string | null
}

interface HeldPut extends RecordedPut {
  release: () => void
}

interface NoteSaveGate {
  puts: RecordedPut[]
  held: HeldPut[]
  holdAll(on: boolean): void
  holdNext(count?: number): void
  waitForHeld(): Promise<HeldPut>
  releaseAll(): void
  abortAndClose(): void
}

async function installNoteSaveGate(page: Page): Promise<NoteSaveGate> {
  let holdAllFlag = false
  let holdRemaining = 0
  let closing = false
  const puts: RecordedPut[] = []
  const held: HeldPut[] = []
  let waiter: ((entry: HeldPut) => void) | null = null

  await page.route('**/api/notes/**', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    let content: string | null = null
    try {
      const body = route.request().postDataJSON() as { content?: unknown } | null
      if (body && typeof body.content === 'string') content = body.content
    } catch {
      /* ignore unparseable body */
    }
    const rec: RecordedPut = { url: route.request().url(), content }
    puts.push(rec)

    const shouldHold = holdAllFlag || holdRemaining > 0
    if (!holdAllFlag && holdRemaining > 0) holdRemaining--
    if (shouldHold) {
      let release!: () => void
      const gate = new Promise<void>((r) => {
        release = r
      })
      const entry: HeldPut = { ...rec, release }
      held.push(entry)
      if (waiter) {
        const w = waiter
        waiter = null
        w(entry)
      }
      await gate
      const idx = held.indexOf(entry)
      if (idx >= 0) held.splice(idx, 1)
    }
    if (closing) return route.abort().catch(() => {})
    await route.continue().catch(() => {})
  })

  return {
    puts,
    held,
    holdAll: (on: boolean) => {
      holdAllFlag = on
    },
    holdNext: (count = 1) => {
      holdRemaining += count
    },
    waitForHeld: () => {
      if (held[0]) return Promise.resolve(held[0])
      return new Promise<HeldPut>((resolve) => {
        waiter = resolve
      })
    },
    releaseAll: () => {
      holdAllFlag = false
      holdRemaining = 0
      for (const entry of held.splice(0)) entry.release()
    },
    abortAndClose: () => {
      closing = true
      holdAllFlag = false
      holdRemaining = 0
      for (const entry of held.splice(0)) entry.release()
    },
  }
}

interface Env {
  vault: VaultProcess
  context: BrowserContext
  page: Page
  notesDir: string
  saveGate: NoteSaveGate
  note(name?: string): string | null
  savedTexts(): TextRecord[]
}

// Adapted from withNotesBoard in e2e/notes.spec.ts (private to that file), adding NoteSaveGate.
async function withNoteCardsBoard(
  browser: Browser,
  seed: { objects: ObjectRecord[]; frames?: FrameRecord[]; notes?: Record<string, string> },
  run: (env: Env) => Promise<void>,
): Promise<void> {
  const board: BoardState = { title: 'Notes', frames: seed.frames ?? [], objects: seed.objects }
  const seeded = writeBoardFile(board, { id: 'board-note-cards-n3', savedBy: 'test-seed' })
  if (!seeded) throw new Error('writeBoardFile failed')
  const vault = await startVaultProcess({ folderName: 'Studio', seedBoardFile: { fileName: BOARD_FILE, text: seeded } })
  const notesDir = path.join(vault.folder, 'notes')
  fs.mkdirSync(notesDir, { recursive: true })
  for (const [name, content] of Object.entries(seed.notes ?? {})) {
    fs.writeFileSync(path.join(notesDir, name), content, 'utf8')
  }
  const context = await newVaultContext(browser)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const saveGate = await installNoteSaveGate(page)
  const note = (name = NOTE) => {
    const p = path.join(notesDir, name)
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null
  }
  const savedTexts = () => (readVaultBoard(vault.folder)?.parsed.board.objects ?? []).filter((o): o is TextRecord => o.type === 'text')
  try {
    await openBoardAddress(page, vault)
    await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
    await run({ vault, context, page, notesDir, saveGate, note, savedTexts })
    expect(errors).toEqual([])
  } finally {
    saveGate.abortAndClose()
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

async function openEdit(page: Page, id: string) {
  const box = (await cardEl(page, id).boundingBox())!
  await page.mouse.dblclick(box.x + 20, box.y + 12)
  await expect(cardEl(page, id).locator('[contenteditable="true"].ProseMirror')).toBeFocused()
}

async function replaceAndClickAway(page: Page, id: string, words: string) {
  await openEdit(page, id)
  await page.keyboard.press(SELECT_ALL)
  await page.keyboard.type(words)
  await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
  await expect(editorEl(page)).toHaveCount(0)
}

// Holds N3.1: ending an edit in A updates B at once, and Undo/Redo move both straight away and after saves answer.
test('N3.1: two cards — type in A and click away updates B at once; Undo and Redo move both straight away', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'First words\n' },
      objects: [
        text('a', 'First words', { left: 80, top: 80, noteFile: NOTE }),
        text('b', 'First words', { left: 400, top: 80, noteFile: NOTE }),
      ],
    },
    async ({ page, saveGate, note }) => {
      await expect(cardEl(page, 'a')).toHaveText('First words')
      await expect(cardEl(page, 'b')).toHaveText('First words')

      // Hold the save's answer so we prove B updates at once when A's edit ends.
      saveGate.holdAll(true)
      await replaceAndClickAway(page, 'a', 'Edited in A')
      await expect(cardEl(page, 'a')).toHaveText('Edited in A', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Edited in A', { timeout: 3_000 })

      saveGate.releaseAll()
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('Edited in A\n')

      // Undo: both show the old words straight away (with save held) and still after the save answers.
      saveGate.holdAll(true)
      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('First words', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('First words', { timeout: 3_000 })

      saveGate.releaseAll()
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('First words\n')
      await expect(cardEl(page, 'a')).toHaveText('First words')
      await expect(cardEl(page, 'b')).toHaveText('First words')

      // Redo: both show the new words straight away (with save held).
      saveGate.holdAll(true)
      await redoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('Edited in A', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Edited in A', { timeout: 3_000 })

      saveGate.releaseAll()
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('Edited in A\n')
    },
  )
})

// Holds N3.1: three cards of one note agree at once on edit, Undo and Redo even with every save held back the whole time.
test('N3.1: three cards agree at once on edit, Undo and Redo with every save held back the whole time', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'First words\n' },
      objects: [
        text('a', 'First words', { left: 80, top: 80, noteFile: NOTE }),
        text('b', 'First words', { left: 400, top: 80, noteFile: NOTE }),
        text('c', 'First words', { left: 80, top: 260, noteFile: NOTE }),
      ],
    },
    async ({ page, saveGate }) => {
      await expect(cardEl(page, 'c')).toHaveText('First words')

      saveGate.holdAll(true)
      await replaceAndClickAway(page, 'a', 'All three together')
      await expect(cardEl(page, 'a')).toHaveText('All three together', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('All three together', { timeout: 3_000 })
      await expect(cardEl(page, 'c')).toHaveText('All three together', { timeout: 3_000 })

      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('First words', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('First words', { timeout: 3_000 })
      await expect(cardEl(page, 'c')).toHaveText('First words', { timeout: 3_000 })

      await redoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('All three together', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('All three together', { timeout: 3_000 })
      await expect(cardEl(page, 'c')).toHaveText('All three together', { timeout: 3_000 })
    },
  )
})

// Holds N3.2: B in a column frame grows and pushes the card below it down in the same undo step when A's edit ends.
test('N3.2: B in a column frame and A outside — ending A’s edit grows B and moves the card below in one undo step', async ({ browser }) => {
  const frame: FrameRecord = { id: 'f-col', name: 'Column', left: 80, top: 80, width: 300, height: 320, layout: 'column' }
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'Short\n' },
      frames: [frame],
      objects: [
        text('b', 'Short', { frameId: 'f-col', noteFile: NOTE }),
        text('under', 'Below card', { frameId: 'f-col' }),
        text('a', 'Short', { left: 460, top: 80, noteFile: NOTE }),
      ],
    },
    async ({ page, saveGate }) => {
      await expect(cardEl(page, 'b')).toHaveText('Short')
      const bBefore = (await cardEl(page, 'b').boundingBox())!
      const underBefore = (await cardEl(page, 'under').boundingBox())!

      saveGate.holdAll(true)
      const longWords = 'A much longer paragraph that wraps across several lines inside the column frame so the note grows tall.'
      await replaceAndClickAway(page, 'a', longWords)

      // Straight away (with save held): B shows the words, grew taller, and `under` sits one gap below B.
      await expect(cardEl(page, 'b')).toHaveText(longWords, { timeout: 3_000 })
      const bAfter = (await cardEl(page, 'b').boundingBox())!
      const underAfter = (await cardEl(page, 'under').boundingBox())!
      expect(bAfter.height).toBeGreaterThan(bBefore.height + 20)
      expect(underAfter.y).toBeGreaterThan(underBefore.y + 20)
      expect(Math.round(underAfter.y - (bAfter.y + bAfter.height))).toBe(LAYOUT_GAP)

      // One Undo restores words and layout places together.
      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('Short', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Short', { timeout: 3_000 })
      await expect(undoButton(page)).toBeDisabled()
      const bUndone = (await cardEl(page, 'b').boundingBox())!
      const underUndone = (await cardEl(page, 'under').boundingBox())!
      expect(Math.abs(bUndone.height - bBefore.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(underUndone.y - underBefore.y)).toBeLessThanOrEqual(1)

      // Redo restores both words and places together.
      await redoButton(page).click()
      await expect(cardEl(page, 'b')).toHaveText(longWords, { timeout: 3_000 })
      const bRedone = (await cardEl(page, 'b').boundingBox())!
      const underRedone = (await cardEl(page, 'under').boundingBox())!
      expect(Math.round(underRedone.y - (bRedone.y + bRedone.height))).toBe(LAYOUT_GAP)
    },
  )
})

// Holds N3.3: accepting a proposal that changes a note card's words updates every card of that note in that step.
test('N3.3: accepting a proposal that changes a note card’s words updates every card of the note in one undo step', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'Original note\n' },
      objects: [
        text('a', 'Original note', { left: 80, top: 80, code: 'N3', noteFile: NOTE }),
        text('b', 'Original note', { left: 400, top: 80, code: 'N4', noteFile: NOTE }),
      ],
    },
    async ({ page, vault, saveGate, note }) => {
      await expect(cardEl(page, 'a')).toHaveText('Original note')
      await expect(cardEl(page, 'b')).toHaveText('Original note')
      await waitLiveConnected(vault)

      const prop = await sendProposal(vault, {
        reason: 'Reword the pressing note',
        changes: [{ kind: 'words', item: 'N3', words: 'Proposed note words' }],
      })
      await expect(proposalsButton(page, 1)).toBeVisible({ timeout: 15_000 })
      await proposalsButton(page, 1).click()
      await expect(proposalsPanel(page)).toBeVisible()

      // Hold note saves so both cards must agree at once when the proposal is accepted.
      saveGate.holdAll(true)
      await rowAcceptButton(proposalRow(page, prop.id, 1), 1).click()
      await expect(cardEl(page, 'a')).toHaveText('Proposed note words', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Proposed note words', { timeout: 3_000 })

      // One Undo takes both cards back straight away.
      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('Original note', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Original note', { timeout: 3_000 })
      await expect(undoButton(page)).toBeDisabled()

      // Redo brings both forward and saves to the file once released.
      await redoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('Proposed note words', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Proposed note words', { timeout: 3_000 })
      saveGate.releaseAll()
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('Proposed note words\n')
    },
  )
})

// Holds N3.4: while A is open and typed into, B keeps the old words even after the pause save writes the file; ending the edit updates B.
test('N3.4: while A is open and typed into, B keeps old words after the pause save; ending A’s edit updates B', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'Before typing\n' },
      objects: [
        text('a', 'Before typing', { left: 80, top: 80, noteFile: NOTE }),
        text('b', 'Before typing', { left: 400, top: 80, noteFile: NOTE }),
      ],
    },
    async ({ page, saveGate, note }) => {
      await expect(cardEl(page, 'b')).toHaveText('Before typing')

      await openEdit(page, 'a')
      await page.keyboard.press(SELECT_ALL)
      await page.keyboard.type('Typed while open')

      // Wait until the pause autosave has written the typed words to the file while A stays open.
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('Typed while open\n')
      await expect(cardEl(page, 'a').locator('[contenteditable="true"].ProseMirror')).toBeFocused()
      await expect(cardEl(page, 'b')).toHaveText('Before typing')

      // End A's edit with saves held: B takes the words at once.
      saveGate.holdAll(true)
      await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
      await expect(editorEl(page)).toHaveCount(0)
      await expect(cardEl(page, 'b')).toHaveText('Typed while open', { timeout: 3_000 })

      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('Before typing', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Before typing', { timeout: 3_000 })
    },
  )
})

// Holds N3.5: after saves answer, no undo step has been rewritten — Undo and Redo checked straight away without waiting for a save.
test('N3.5: after saves answer, Undo and Redo step through "one", "zero", and "two" on both cards straight away', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'zero\n' },
      objects: [
        text('a', 'zero', { left: 80, top: 80, noteFile: NOTE }),
        text('b', 'zero', { left: 400, top: 80, noteFile: NOTE }),
      ],
    },
    async ({ page, saveGate, note }) => {
      await expect(cardEl(page, 'b')).toHaveText('zero')

      await replaceAndClickAway(page, 'a', 'one')
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('one\n')

      await replaceAndClickAway(page, 'a', 'two')
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('two\n')
      await expect(cardEl(page, 'b')).toHaveText('two', { timeout: 5_000 })

      // Hold saves so Undo cannot be repaired by a save answering afterwards (rewriting every undo step fails here).
      saveGate.holdAll(true)

      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('one', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('one', { timeout: 3_000 })

      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('zero', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('zero', { timeout: 3_000 })

      await redoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('one', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('one', { timeout: 3_000 })

      await redoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('two', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('two', { timeout: 3_000 })
    },
  )
})

// Holds N3.6: going straight from typing in A to double-clicking B and typing nothing keeps A's words, makes one Undo step, and never writes old words.
test('N3.6: type in A, then double-click B and type nothing, then click away — both keep A’s words and old words are never written', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'Original words\n' },
      objects: [
        text('a', 'Original words', { left: 80, top: 80, noteFile: NOTE }),
        text('b', 'Original words', { left: 400, top: 80, noteFile: NOTE }),
      ],
    },
    async ({ page, saveGate, note, savedTexts }) => {
      await expect(cardEl(page, 'b')).toHaveText('Original words')
      saveGate.puts.length = 0

      await openEdit(page, 'a')
      await page.keyboard.press(SELECT_ALL)
      await page.keyboard.type('Fresh from A')

      // Go straight from editing A to double-clicking B without ending A first.
      const bBox = (await cardEl(page, 'b').boundingBox())!
      await page.mouse.dblclick(bBox.x + 20, bBox.y + 12)
      const bEditor = cardEl(page, 'b').locator('[contenteditable="true"].ProseMirror')
      await expect(bEditor).toBeFocused()
      await expect(bEditor).toHaveText('Fresh from A', { timeout: 3_000 })

      // Type nothing in B and click away.
      await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
      await expect(editorEl(page)).toHaveCount(0)

      await expect.poll(() => note(), { timeout: 15_000 }).toBe('Fresh from A\n')
      await expect.poll(() => savedTexts().find((o) => o.id === 'b')?.text, { timeout: 15_000 }).toBe('Fresh from A')

      await expect(cardEl(page, 'a')).toHaveText('Fresh from A')
      await expect(cardEl(page, 'b')).toHaveText('Fresh from A')
      expect(saveGate.puts.length).toBeGreaterThan(0)
      expect(saveGate.puts.some((p) => p.content === 'Original words\n')).toBe(false)

      // One Undo brings both cards back to the words before A's edit, straight away.
      saveGate.holdAll(true)
      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('Original words', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Original words', { timeout: 3_000 })
      await expect(undoButton(page)).toBeDisabled()
    },
  )
})

// Holds N3.7: holding A's save while ending an edit in B leaves B's words on both cards, the file and history, and Undo gives A's words.
test('N3.7: hold A’s save, end an edit in B while held, then release A’s save — B’s words win everywhere and Undo gives A’s', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'Start\n' },
      objects: [
        text('a', 'Start', { left: 80, top: 80, noteFile: NOTE }),
        text('b', 'Start', { left: 400, top: 80, noteFile: NOTE }),
      ],
    },
    async ({ page, saveGate, note }) => {
      await expect(cardEl(page, 'b')).toHaveText('Start')

      // Hold only A's save; wait until A's PUT is actually in flight.
      saveGate.holdNext(1)
      await replaceAndClickAway(page, 'a', 'From A')
      const heldA = await saveGate.waitForHeld()
      expect(heldA.content).toBe('From A\n')

      // While A's save is held, edit B to other words and end the edit.
      await replaceAndClickAway(page, 'b', 'From B')
      await expect(cardEl(page, 'a')).toHaveText('From B', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('From B', { timeout: 3_000 })

      // Release A's save and wait for saves to settle.
      heldA.release()
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('From B\n')
      await expect(cardEl(page, 'a')).toHaveText('From B')
      await expect(cardEl(page, 'b')).toHaveText('From B')

      // Hold saves and check history straight away: Start -> From A -> From B on both cards.
      saveGate.holdAll(true)
      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('From A', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('From A', { timeout: 3_000 })

      await undoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('Start', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('Start', { timeout: 3_000 })

      await redoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('From A', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('From A', { timeout: 3_000 })

      await redoButton(page).click()
      await expect(cardEl(page, 'a')).toHaveText('From B', { timeout: 3_000 })
      await expect(cardEl(page, 'b')).toHaveText('From B', { timeout: 3_000 })
    },
  )
})

// Holds N3.8: an outside file change updates both cards when idle, and merges when A is open so both hold the same words when A's edit ends.
test('N3.8: file changed from outside updates both cards when idle, and merges while A is open so both agree when A’s edit ends', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'First line\n\nSecond line\n' },
      objects: [
        text('a', 'First line\nSecond line', { left: 80, top: 80, noteFile: NOTE }),
        text('b', 'First line\nSecond line', { left: 400, top: 80, noteFile: NOTE }),
      ],
    },
    async ({ page, notesDir, note }) => {
      const notePath = path.join(notesDir, NOTE)
      await expect(cardEl(page, 'a')).toContainText('First line')
      await expect(cardEl(page, 'b')).toContainText('First line')

      // No edit open: outside change updates both cards.
      fs.writeFileSync(notePath, 'Outside first\n\nSecond line\n', 'utf8')
      await expect(cardEl(page, 'a')).toContainText('Outside first', { timeout: 15_000 })
      await expect(cardEl(page, 'b')).toContainText('Outside first', { timeout: 15_000 })

      // A open for typing as the file changes outside: merges into A without ending the edit.
      await openEdit(page, 'a')
      await page.keyboard.press('ControlOrMeta+Home')
      await page.keyboard.press('End')
      await page.keyboard.type(' mine')
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('Outside first mine\n\nSecond line\n')

      fs.writeFileSync(notePath, 'Outside first mine\n\nSecond line\n\nThird line outside\n', 'utf8')
      await expect(editorEl(page)).toContainText('Third line outside', { timeout: 15_000 })
      await page.keyboard.type(' again')
      await expect(editorEl(page)).toContainText('Outside first mine again')

      // End A's edit: both cards hold the same merged words.
      await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
      await expect(editorEl(page)).toHaveCount(0)
      await expect.poll(() => note(), { timeout: 15_000 }).toBe('Outside first mine again\n\nSecond line\n\nThird line outside\n')
      await expect(cardEl(page, 'a')).toContainText('Outside first mine again')
      await expect(cardEl(page, 'a')).toContainText('Third line outside')
      await expect(cardEl(page, 'b')).toContainText('Outside first mine again')
      await expect(cardEl(page, 'b')).toContainText('Third line outside')
      expect(await cardEl(page, 'b').innerText()).toBe(await cardEl(page, 'a').innerText())
    },
  )
})

// Holds N3 (unchanged edit): ending an edit with words unchanged makes no undo step, changes no card, and writes nothing.
test('N3 (unchanged edit): ending an edit with words unchanged makes no undo step, changes no card, and sends no save', async ({ browser }) => {
  await withNoteCardsBoard(
    browser,
    {
      notes: { [NOTE]: 'Steady words\n' },
      objects: [
        text('a', 'Steady words', { left: 80, top: 80, noteFile: NOTE }),
        text('b', 'Steady words', { left: 400, top: 80, noteFile: NOTE }),
      ],
    },
    async ({ page, saveGate, note }) => {
      await expect(cardEl(page, 'a')).toHaveText('Steady words')
      await expect(cardEl(page, 'b')).toHaveText('Steady words')
      saveGate.puts.length = 0

      // Open A, type nothing, click away.
      await openEdit(page, 'a')
      await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
      await expect(editorEl(page)).toHaveCount(0)
      await expect(undoButton(page)).toBeDisabled()
      await expect(cardEl(page, 'a')).toHaveText('Steady words')
      await expect(cardEl(page, 'b')).toHaveText('Steady words')
      expect(saveGate.puts).toEqual([])

      // Open A, type a character and backspace it back to the original words, click away.
      await openEdit(page, 'a')
      await page.keyboard.press('End')
      await page.keyboard.type('x')
      await page.keyboard.press('Backspace')
      await page.mouse.click(EMPTY_CANVAS.x, EMPTY_CANVAS.y)
      await expect(editorEl(page)).toHaveCount(0)
      await expect(undoButton(page)).toBeDisabled()
      await expect(cardEl(page, 'a')).toHaveText('Steady words')
      await expect(cardEl(page, 'b')).toHaveText('Steady words')
      expect(note()).toBe('Steady words\n')
      expect(saveGate.puts).toEqual([])
    },
  )
})
