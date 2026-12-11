/**
 * Cancelling a gesture undoes the gesture alone: a note changed outside Yuriful while a drag or a
 * scale is held keeps its new words when the gesture is put back (Esc, the window losing focus), and a
 * later saved change never writes the old words over the file. Found by a review on 2026-12-11. Runs
 * its own `npm run vault` process on a temporary folder and a free port (`e2e/vaultProcess.ts`).
 */
import { expect, test } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { findRunningVault } from '../server/local.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { TextRecord } from '../src/model/types.ts'
import type { ProposalDraftAnswer, ProposalDraftRequest } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { APP_READY_MS, drag, fetchRetrying, undoButton } from './helpers.ts'
import { newVaultContext } from './boardPages.ts'
import { openBoardAddress, readVaultBoard, startVaultProcess } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const NOTE = 'Pressing notes.md'
const PARAGRAPH = 'An outside paragraph written by another editor.'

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

const cardEl = (page: Page, id: string) => page.locator(`.scene-layer [data-id="${id}"]`)

/**
 * The bottom-right corner handle of the selected card: just outside its words' corner, where Fabric
 * shows a resize cursor (its selection box has a little padding round the card).
 */
async function cornerHandle(page: Page, id: string): Promise<{ x: number; y: number }> {
  const box = (await cardEl(page, id).boundingBox())!
  const p = { x: box.x + box.width + 2, y: box.y + box.height + 2 }
  await page.mouse.move(p.x, p.y)
  const cursor = await page.locator('.canvas-container canvas.upper-canvas').evaluate((el) => (el as HTMLElement).style.cursor)
  if (!cursor.endsWith('-resize')) throw new Error(`no handle at the corner (cursor ${cursor})`)
  return p
}

type Interruption = 'Esc on a drag' | 'Esc on a scale' | 'the window losing focus during a drag'

for (const interruption of ['Esc on a drag', 'Esc on a scale', 'the window losing focus during a drag'] as const satisfies readonly Interruption[]) {
  test(`${interruption}: a note changed outside meanwhile keeps its new words, and a later saved change keeps them in the file`, async ({ browser }) => {
    const board: BoardState = {
      title: 'Notes',
      frames: [],
      objects: [text('note', 'Short', { left: 100, top: 100, noteFile: NOTE }), text('loose', 'A loose card', { left: 500, top: 100 })],
    }
    const seeded = writeBoardFile(board, { id: 'board-note-cancel', savedBy: 'test-seed' })
    if (!seeded) throw new Error('writeBoardFile failed')
    const vault = await startVaultProcess({ folderName: 'Studio', seedBoardFile: { fileName: 'Notes.board.jsonl', text: seeded } })
    const notesDir = path.join(vault.folder, 'notes')
    fs.mkdirSync(notesDir, { recursive: true })
    const noteFile = path.join(notesDir, NOTE)
    fs.writeFileSync(noteFile, 'Short\n', 'utf8')
    const context = await newVaultContext(browser)
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const saved = () => (readVaultBoard(vault.folder)?.parsed.board.objects ?? []).filter((o): o is TextRecord => o.type === 'text')
    try {
      await openBoardAddress(page, vault)
      await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
      await expect(cardEl(page, 'note')).toContainText('Short')
      const looseBefore = (await cardEl(page, 'loose').boundingBox())!

      // The gesture, held.
      if (interruption === 'Esc on a scale') {
        await page.mouse.click(looseBefore.x + 20, looseBefore.y + 10)
        await expect(page.locator('.inspector-title')).toHaveText('Text')
        const handle = await cornerHandle(page, 'loose')
        await drag(page, handle, { x: handle.x + 120, y: handle.y + 60 }, { hold: true, steps: 8 })
        // A scale, not a change of width: the card grows in both directions.
        await expect.poll(async () => (await cardEl(page, 'loose').boundingBox())!.height).toBeGreaterThan(looseBefore.height * 1.2)
      } else {
        await drag(page, { x: looseBefore.x + 20, y: looseBefore.y + 10 }, { x: looseBefore.x + 140, y: looseBefore.y + 90 }, { hold: true, steps: 8 })
        await expect.poll(async () => (await cardEl(page, 'loose').boundingBox())!.x).not.toBe(looseBefore.x)
      }

      // The note changes outside while the gesture is held, and the card shows it.
      const outside = `Short\n\n${PARAGRAPH}\n`
      fs.writeFileSync(noteFile, outside, 'utf8')
      await expect(cardEl(page, 'note')).toContainText(PARAGRAPH, { timeout: 15_000 })

      // The gesture is put back.
      if (interruption === 'the window losing focus during a drag') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      else await page.keyboard.press('Escape')
      await page.mouse.up()

      // Where it was and what size it was, exactly; the note keeps its file's words.
      const looseAfter = (await cardEl(page, 'loose').boundingBox())!
      expect(looseAfter).toEqual(looseBefore)
      await expect(cardEl(page, 'note')).toContainText(PARAGRAPH)

      // A later change that is saved: the loose card is deleted (selected afresh, so the click does not open it for typing).
      await page.mouse.click(600, 600)
      await expect(page.locator('.inspector-title')).toHaveCount(0)
      await page.mouse.click(looseAfter.x + 20, looseAfter.y + 10)
      await expect(page.locator('.inspector-title')).toHaveText('Text')
      await page.keyboard.press('Delete')
      await expect(cardEl(page, 'loose')).toHaveCount(0)
      await expect.poll(() => saved().some((o) => o.id === 'loose'), { timeout: 15_000 }).toBe(false)
      await page.waitForTimeout(1500) // longer than a note's save delay: a write of old words would have landed

      expect(fs.readFileSync(noteFile, 'utf8')).toBe(outside)
      await expect(cardEl(page, 'note')).toContainText(PARAGRAPH)
      expect(saved().find((o) => o.id === 'note')?.text).toContain(PARAGRAPH)
      expect(errors).toEqual([])
    } finally {
      try {
        await context.close()
      } finally {
        await vault.cleanup()
      }
    }
  })
}

// ---- Two cards of one note: one card's saved edit reaches the other in every kept scene ------------

const TWIN_BOARD_FILE = 'Notes.board.jsonl'
const TYPED = 'Typed words by hand'

/** Spec-only: reaches `Editor.acceptProposal` through `window.__accept`, injected on `/src/main.tsx` (no app hook). */
async function installAcceptProbe(context: BrowserContext) {
  await context.route(/\/src\/main\.tsx(?:\?|$)/, async (route) => {
    const response = await fetchRetrying(route)
    const source = await response.text()
    await route.fulfill({
      response,
      body: `
      import { Editor as AcceptProbeEditor } from '/src/editor/Editor.ts'
      const acceptProbeInit = AcceptProbeEditor.prototype.init
      AcceptProbeEditor.prototype.init = function (...args) {
        const ed = this
        window.__accept = (id) => ed.acceptProposal(id)
        return acceptProbeInit.apply(this, args)
      }
      \n${source}`,
    })
  })
}

declare global {
  interface Window {
    __accept: (id: string) => Promise<unknown>
  }
}

/** Waits until the tab's live link is connected, so a proposal sent now reaches it. */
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

/** Sends a proposal to the board as an agent would. */
async function sendProposal(vault: VaultProcess, body: ProposalDraftRequest): Promise<Proposal> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const info = (await (await fetch(`http://127.0.0.1:${running.port}/api/vault`, { headers: { Authorization: `Bearer ${running.token}` } })).json()) as { vault: string }
  const res = await fetch(`http://127.0.0.1:${running.port}/api/boards/${encodeURIComponent(TWIN_BOARD_FILE)}/proposals`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${running.token}`, [VAULT_HEADER]: info.vault, [AGENT_HEADER]: 'Codex', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const ans = (await res.json()) as ProposalDraftAnswer
  if (res.status !== 201 || !ans.ok) throw new Error(`POST proposals failed (${res.status}): ${JSON.stringify(ans)}`)
  return ans.proposal
}

type TwinStep = 'Esc on a drag after the save' | 'Esc on a drag the save answers during' | 'an accepted proposal that adds an unrelated card'

for (const step of ['Esc on a drag after the save', 'Esc on a drag the save answers during', 'an accepted proposal that adds an unrelated card'] as const satisfies readonly TwinStep[]) {
  test(`two cards of one note: after one card's edit is saved, ${step} leaves both cards and the file on the typed words`, async ({ browser }) => {
    const board: BoardState = {
      title: 'Notes',
      frames: [],
      objects: [
        text('note', 'Short', { left: 100, top: 100, noteFile: NOTE }),
        text('twin', 'Short', { left: 100, top: 300, noteFile: NOTE }),
        text('loose', 'A loose card', { left: 500, top: 100 }),
      ],
    }
    const seeded = writeBoardFile(board, { id: 'board-note-twins', savedBy: 'test-seed' })
    if (!seeded) throw new Error('writeBoardFile failed')
    const vault = await startVaultProcess({ folderName: 'Studio', seedBoardFile: { fileName: TWIN_BOARD_FILE, text: seeded } })
    const notesDir = path.join(vault.folder, 'notes')
    fs.mkdirSync(notesDir, { recursive: true })
    const noteFile = path.join(notesDir, NOTE)
    fs.writeFileSync(noteFile, 'Short\n', 'utf8')
    const context = await newVaultContext(browser)
    if (step === 'an accepted proposal that adds an unrelated card') await installAcceptProbe(context)
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const saved = () => (readVaultBoard(vault.folder)?.parsed.board.objects ?? []).filter((o): o is TextRecord => o.type === 'text')
    // The note's save can be held, so that it answers while a drag is held.
    let releaseSave: (() => void) | null = null
    const saveHeld = new Promise<void>((resolve) => {
      if (step !== 'Esc on a drag the save answers during') return
      void page.route('**/api/notes/**', async (route) => {
        if (route.request().method() !== 'PUT' || releaseSave) return route.continue()
        const go = new Promise<void>((r) => (releaseSave = r))
        resolve()
        await go
        await route.continue()
      })
    })
    try {
      await openBoardAddress(page, vault)
      await expect(undoButton(page)).toBeVisible({ timeout: APP_READY_MS })
      await expect(cardEl(page, 'note')).toContainText('Short')
      await expect(cardEl(page, 'twin')).toContainText('Short')
      const looseBefore = (await cardEl(page, 'loose').boundingBox())!

      // Card A is typed into and the edit ends.
      const a = (await cardEl(page, 'note').boundingBox())!
      await page.mouse.dblclick(a.x + 15, a.y + 10)
      await expect(page.locator('.scene-layer [contenteditable="true"].ProseMirror')).toBeFocused()
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.type(TYPED)
      await page.keyboard.press('Escape')
      await expect(page.locator('.scene-layer [contenteditable="true"].ProseMirror')).toHaveCount(0)

      if (step === 'Esc on a drag the save answers during') {
        await saveHeld // the save is out, held
        await drag(page, { x: looseBefore.x + 20, y: looseBefore.y + 10 }, { x: looseBefore.x + 140, y: looseBefore.y + 90 }, { hold: true, steps: 8 })
        releaseSave!()
      }
      await expect.poll(() => fs.readFileSync(noteFile, 'utf8'), { timeout: 15_000 }).toBe(`${TYPED}\n`)
      await expect(cardEl(page, 'twin')).toHaveText(TYPED)

      if (step === 'Esc on a drag after the save') {
        await drag(page, { x: looseBefore.x + 20, y: looseBefore.y + 10 }, { x: looseBefore.x + 140, y: looseBefore.y + 90 }, { hold: true, steps: 8 })
        await expect.poll(async () => (await cardEl(page, 'loose').boundingBox())!.x).not.toBe(looseBefore.x)
      }
      if (step !== 'an accepted proposal that adds an unrelated card') {
        await page.keyboard.press('Escape')
        await page.mouse.up()
        expect((await cardEl(page, 'loose').boundingBox())!).toEqual(looseBefore)
      } else {
        await waitLiveConnected(vault)
        const p = await sendProposal(vault, { reason: 'Add a marker', changes: [{ kind: 'add-text', words: 'Unrelated' }] })
        await expect(page.locator(`.pending-layer [data-proposal="${p.id}"][data-n="1"]`)).toBeVisible({ timeout: 15_000 })
        await page.evaluate((id) => window.__accept(id), p.id)
        await expect(page.locator('.scene-layer').getByText('Unrelated', { exact: true })).toBeVisible()
      }

      await expect(cardEl(page, 'note')).toHaveText(TYPED)
      await expect(cardEl(page, 'twin')).toHaveText(TYPED)

      // A later change that is saved: the loose card is deleted.
      await page.mouse.click(600, 600)
      await expect(page.locator('.inspector-title')).toHaveCount(0)
      await page.mouse.click(looseBefore.x + 20, looseBefore.y + 10)
      await expect(page.locator('.inspector-title')).toHaveText('Text')
      await page.keyboard.press('Delete')
      await expect(cardEl(page, 'loose')).toHaveCount(0)
      await expect.poll(() => saved().some((o) => o.id === 'loose'), { timeout: 15_000 }).toBe(false)
      await page.waitForTimeout(1500) // longer than a note's save delay: a write of old words would have landed

      expect(fs.readFileSync(noteFile, 'utf8')).toBe(`${TYPED}\n`)
      await expect(cardEl(page, 'note')).toHaveText(TYPED)
      await expect(cardEl(page, 'twin')).toHaveText(TYPED)
      expect(saved().find((o) => o.id === 'twin')?.text).toBe(TYPED)
      expect(errors).toEqual([])
    } finally {
      try {
        await context.close()
      } finally {
        await vault.cleanup()
      }
    }
  })
}
