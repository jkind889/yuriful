/**
 * Real-browser tests for Step 7c of Slice 7 (proposals in the tab: A20 to A27, A36 to A38,
 * T3, T29 to T38).
 *
 * Every vault test starts its own vault server on a temporary folder and free port
 * (`e2e/vaultProcess.ts`), sends real proposals to `POST /api/boards/<file>/proposals` with the
 * folder's key as an agent would, and reaches `Editor`'s Step 7c methods through a spec-only probe
 * installed via `page.addInitScript` on the zero-route init hook (no test hook is added to app code).
 */
import { acquireWarmedContext, expect, test } from './fixtures.ts'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { findRunningVault } from '../server/local.ts'
import { PREVIEW_DELAY_MS } from '../src/editor/previewCapture.ts'
import { previewDir, readPreview } from '../server/previews.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { PLACE_GAP, parseProposal } from '../src/model/proposals/index.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { BoardDoc, Viewport } from '../src/model/types.ts'
import { idPartOf, imageFileName } from '../src/model/vaultNames.ts'
import type { LiveView } from '../src/persistence/liveClient.ts'
import type { ImageAnswer, ProposalDraftAnswer, ProposalDraftRequest } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, NEW_BOARD, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import {
  APP_READY_MS,
  AUTOSAVE_QUIET_MS,
  SELECT_ALL,
  drag,
  pngBuffer,
  quickBoardSaves,
  redoButton,
  sceneToPage,
  undoButton,
  waitAutosaveQuiet,
} from './helpers.ts'
import {
  listVaultAssets,
  openBoardAddress,
  ownBoardsOnly,
  readVaultBoard,
  snapshotVaultHistory,
  startVaultProcess,
  waitVaultSaved,
} from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const BOARD_FILE = 'Studio sleeves.board.jsonl'
const BOARD_ID = 'board-pending-7c'
const COVER_ASSET_ID = 'assetcover7c'
const COVER_ASSET_FILE = imageFileName({ id: COVER_ASSET_ID, name: 'cover.png', type: 'image/png' })

interface PendingProbe {
  proposals(): Array<{
    proposal: Proposal
    rows: Array<{ n: number; status: { state: string; why?: string; note?: string }; resolved?: Record<string, unknown> }>
  }>
  accept(id: string, rows?: readonly number[]): Promise<{ applied: number[]; notApplied: Array<{ n: number; why: string }> }>
  reject(id: string, rows?: readonly number[]): Promise<{ applied: number[]; notApplied: Array<{ n: number; why: string }> }>
  shown(): boolean
  setShown(shown: boolean): void
  doc(): BoardDoc
  viewport(): Viewport
  liveView(): LiveView | null
  state(): { canUndo: boolean; canRedo: boolean; editingText: boolean }
}

declare global {
  interface Window {
    __pending: PendingProbe
  }
}

/**
 * Injects `window.__pending` via the zero-route init hook on each created `Page`. Exposes only
 * public `Editor` methods so the spec can call `acceptProposal`, `rejectProposal`, `pendingProposals`
 * and `setPendingShown`.
 */
async function installPendingProbe(page: Page) {
  await page.addInitScript(() => {
    type ProbeEditor = {
      pendingProposals: PendingProbe['proposals']
      acceptProposal: PendingProbe['accept']
      rejectProposal: PendingProbe['reject']
      pendingShown: PendingProbe['shown']
      setPendingShown: PendingProbe['setShown']
      getDoc: PendingProbe['doc']
      getViewport: PendingProbe['viewport']
      liveView: PendingProbe['liveView']
      getState: () => { canUndo: boolean; canRedo: boolean; editingText: boolean }
    }
    ;(window as unknown as { __yurifulOnEditorInit?: (ed: ProbeEditor) => void }).__yurifulOnEditorInit = (ed) => {
      window.__pending = {
        proposals: () => ed.pendingProposals(),
        accept: (id, rows) => ed.acceptProposal(id, rows),
        reject: (id, rows) => ed.rejectProposal(id, rows),
        shown: () => ed.pendingShown(),
        setShown: (v) => ed.setPendingShown(v),
        doc: () => ed.getDoc(),
        viewport: () => ed.getViewport(),
        liveView: () => ed.liveView(),
        state: () => ({
          canUndo: ed.getState().canUndo,
          canRedo: ed.getState().canRedo,
          editingText: ed.getState().editingText,
        }),
      }
    }
  })
}

const MOODBOARD: BoardState = {
  title: 'Studio sleeves',
  frames: [
    { id: 'f-sleeves', name: 'Sleeves', code: 'F3', left: 40, top: 60, width: 420, height: 320 },
    { id: 'f-notes', name: 'Notes', code: 'F4', left: 520, top: 60, width: 380, height: 320 },
  ],
  objects: [
    {
      type: 'image',
      id: 'im-cover',
      code: 'K4',
      frameId: 'f-sleeves',
      assetId: COVER_ASSET_ID,
      left: 70,
      top: 90,
      angle: 0,
      scaleX: 1,
      scaleY: 1,
      sourceWidth: 200,
      sourceHeight: 140,
    },
    {
      type: 'text',
      id: 'cp-cover',
      code: 'C6',
      frameId: 'f-sleeves',
      captionOf: 'im-cover',
      text: 'First pressing sleeve',
      left: 70,
      top: 242,
      angle: 0,
      width: 200,
      fontSize: 16,
    },
    {
      type: 'text',
      id: 'tx-notes',
      code: 'GQ',
      frameId: 'f-notes',
      text: 'Pressing notes',
      left: 560,
      top: 100,
      angle: 0,
      width: 220,
      fontSize: 18,
      surface: 'card',
    },
    {
      type: 'text',
      id: 'tx-loose',
      code: 'X9',
      text: 'Gatefold stock',
      left: 70,
      top: 440,
      angle: 0,
      width: 220,
      fontSize: 18,
      surface: 'card',
    },
  ],
  wires: [{ id: 'w-1', fromFrameId: 'f-sleeves', fromEdge: 'right', toFrameId: 'f-notes', toEdge: 'left', arrow: true }],
}

async function waitLiveConnected(vault: VaultProcess): Promise<void> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`http://127.0.0.1:${running.port}/api/live/context`, {
      headers: { Authorization: `Bearer ${running.token}` },
    })
    const ans = (await res.json()) as { ok: boolean }
    if (ans.ok) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Timed out waiting for the tab live link to connect')
}

async function uploadAgentImage(vault: VaultProcess, id: string, name: string, bytes: Buffer): Promise<string> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const vaultRes = await fetch(`http://127.0.0.1:${running.port}/api/vault`, {
    headers: { Authorization: `Bearer ${running.token}` },
  })
  const vaultInfo = (await vaultRes.json()) as { vault: string }
  const head = `${JSON.stringify({ name, type: 'image/png', base: null, ids: [id] })}\n`
  const body = Buffer.concat([Buffer.from(head, 'utf8'), bytes])
  const res = await fetch(`http://127.0.0.1:${running.port}/api/assets/${encodeURIComponent(id)}?board=${NEW_BOARD}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${running.token}`,
      [VAULT_HEADER]: vaultInfo.vault,
      [AGENT_HEADER]: 'Codex',
      'Content-Type': 'application/octet-stream',
    },
    body,
  })
  const ans = (await res.json()) as ImageAnswer
  if (res.status !== 200 || !ans.ok) throw new Error(`PUT asset failed (${res.status}): ${JSON.stringify(ans)}`)
  return ans.file
}

async function sendProposal(vault: VaultProcess, body: ProposalDraftRequest): Promise<Proposal> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const vaultRes = await fetch(`http://127.0.0.1:${running.port}/api/vault`, {
    headers: { Authorization: `Bearer ${running.token}` },
  })
  const vaultInfo = (await vaultRes.json()) as { vault: string }
  const res = await fetch(`http://127.0.0.1:${running.port}/api/boards/${encodeURIComponent(BOARD_FILE)}/proposals`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${running.token}`,
      [VAULT_HEADER]: vaultInfo.vault,
      [AGENT_HEADER]: 'Codex',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const ans = (await res.json()) as ProposalDraftAnswer
  if (res.status !== 201 || !ans.ok) {
    throw new Error(`POST proposals failed (${res.status}): ${JSON.stringify(ans)}`)
  }
  return ans.proposal
}

function readProposalOnDisk(folder: string, proposalId: string): Proposal | null {
  const full = path.join(folder, '.yuriful', 'proposals', BOARD_ID, `${proposalId}.json`)
  if (!fs.existsSync(full)) return null
  return parseProposal(JSON.parse(fs.readFileSync(full, 'utf8')))
}

function snapshotPreviews(folder: string): string {
  const dir = previewDir(folder, BOARD_ID)
  if (!fs.existsSync(dir)) return '[]'
  const files = fs
    .readdirSync(dir)
    .sort()
    .map((f) => [f, fs.readFileSync(path.join(dir, f)).toString('base64')])
  return JSON.stringify(files)
}

async function withProposalVault(
  browser: Browser,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page }) => Promise<void>,
) {
  const seed = writeBoardFile(MOODBOARD, { id: BOARD_ID, savedBy: 'test-seed' })
  if (seed === null) throw new Error('writeBoardFile failed for MOODBOARD')
  const vault = await startVaultProcess({
    folderName: 'Studio',
    seedBoardFile: { fileName: BOARD_FILE, text: seed },
    seedAssets: { [COVER_ASSET_FILE]: pngBuffer(200, 140, 2) },
  })
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  await ownBoardsOnly(context)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: vault.url })
  const page = await context.newPage()
  await installPendingProbe(page)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await quickBoardSaves({ page }, test.info())
    await openBoardAddress(page, vault)
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(page.locator('.scene-layer [data-id="tx-loose"]')).toBeVisible()
    await waitLiveConnected(vault)
    await run({ vault, context, page })
    expect(errors).toEqual([])
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

const mark = (page: Page, proposalId: string, n: number) =>
  page.locator(`.pending-layer [data-proposal="${proposalId}"][data-n="${n}"]`)

async function cardBox(page: Page, id: string) {
  const box = await page.locator(`.scene-layer [data-id="${id}"]`).boundingBox()
  if (!box) throw new Error(`No bounding box for ${id}`)
  return box
}

test('T30, T31, T38, A36: marks appear without a reload at resolved board geometry and follow pan and zoom', async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, page }) => {
    const proposal = await sendProposal(vault, {
      reason: 'Add a pressing checklist and tighten wording',
      changes: [
        { kind: 'words', item: 'GQ', words: 'Pressing notes — 180g' },
        { kind: 'add-text', words: 'Check gatefold spine', place: { below: 'X9' } },
      ],
    })

    // Marks appear live without reloading.
    const m1 = mark(page, proposal.id, 1)
    const m2 = mark(page, proposal.id, 2)
    await expect(m1).toBeVisible()
    await expect(m2).toBeVisible()
    await expect(m1).toHaveAttribute('data-kind', 'words')
    await expect(m1).toHaveAttribute('data-state', 'pending')
    await expect(m1).toHaveText('1')
    await expect(m2).toHaveAttribute('data-kind', 'add-text')
    await expect(m2).toHaveAttribute('data-state', 'pending')
    await expect(m2).toHaveText('2')

    // Compare mark positions with board geometry at 100% zoom.
    const vp1 = await page.evaluate(() => window.__pending.viewport())
    const notesBox1 = await cardBox(page, 'tx-notes')
    const looseBox1 = await cardBox(page, 'tx-loose')
    const m1Box1 = (await m1.boundingBox())!
    const m2Box1 = (await m2.boundingBox())!

    // Row 1 (words on tx-notes) sits on/at tx-notes.
    expect(m1Box1.x).toBeGreaterThanOrEqual(notesBox1.x - 16)
    expect(m1Box1.x).toBeLessThanOrEqual(notesBox1.x + notesBox1.width + 16)
    expect(m1Box1.y).toBeGreaterThanOrEqual(notesBox1.y - 16)
    expect(m1Box1.y).toBeLessThanOrEqual(notesBox1.y + notesBox1.height + 16)

    // Row 2 (add-text below tx-loose) sits below tx-loose at tx-loose.bottom + PLACE_GAP * zoom.
    const toPage1 = await sceneToPage(page, vp1)
    const expectedBelowLeft = toPage1(70, 440).x
    const expectedBelowY = looseBox1.y + looseBox1.height + PLACE_GAP * vp1.zoom
    expect(Math.abs(m2Box1.x - expectedBelowLeft)).toBeLessThanOrEqual(16)
    expect(Math.abs(m2Box1.y - expectedBelowY)).toBeLessThanOrEqual(16)

    // Zoom in: marks follow the new viewport transform in step with the cards.
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await expect.poll(async () => (await page.evaluate(() => window.__pending.viewport())).zoom).toBeGreaterThan(vp1.zoom)
    // Wait for Fabric's after:render frame so both .scene-layer and .pending-layer have painted the zoomed viewport.
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const vp2 = await page.evaluate(() => window.__pending.viewport())
    const notesBox2 = await cardBox(page, 'tx-notes')
    const looseBox2 = await cardBox(page, 'tx-loose')
    const m1Box2 = (await m1.boundingBox())!
    const m2Box2 = (await m2.boundingBox())!
    expect(Math.abs(m1Box2.x - notesBox2.x - (m1Box1.x - notesBox1.x) * (vp2.zoom / vp1.zoom))).toBeLessThanOrEqual(16)
    expect(Math.abs(m2Box2.y - (looseBox2.y + looseBox2.height + PLACE_GAP * vp2.zoom))).toBeLessThanOrEqual(16)

    // Pan with Space+drag: marks shift by the exact screen pan delta.
    const hostBox = (await page.locator('.canvas-host').boundingBox())!
    const beforePan = await page.evaluate(() => window.__pending.viewport())
    const m2BeforePan = (await m2.boundingBox())!
    // Start on empty canvas near the top right: the Layers panel and zoom controls sit at the bottom right.
    await page.keyboard.down('Space')
    await drag(
      page,
      { x: hostBox.x + hostBox.width - 120, y: hostBox.y + 200 },
      { x: hostBox.x + hostBox.width - 240, y: hostBox.y + 260 },
    )
    await page.keyboard.up('Space')
    await expect.poll(async () => (await page.evaluate(() => window.__pending.viewport())).panX).not.toBe(beforePan.panX)
    const afterPan = await page.evaluate(() => window.__pending.viewport())
    const m2AfterPan = (await m2.boundingBox())!
    expect(Math.abs(m2AfterPan.x - m2BeforePan.x - (afterPan.panX - beforePan.panX))).toBeLessThanOrEqual(3)
    expect(Math.abs(m2AfterPan.y - m2BeforePan.y - (afterPan.panY - beforePan.panY))).toBeLessThanOrEqual(3)
  })
})

test('T37, A36: press, drag, marquee and double-click on a mark reach what is under it; nothing pending can be selected or copied', async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, page }) => {
    const proposal = await sendProposal(vault, {
      reason: 'Reword notes and add a card beside loose note',
      changes: [
        { kind: 'words', item: 'GQ', words: 'Updated pressing notes' },
        { kind: 'words', item: 'X9', words: 'Gatefold matte stock' },
        { kind: 'add-text', words: 'Ghost card beside loose', place: { beside: 'X9' } },
      ],
    })

    const m1 = mark(page, proposal.id, 1)
    const m2 = mark(page, proposal.id, 2)
    const m3 = mark(page, proposal.id, 3)
    await expect(m1).toBeVisible()
    await expect(m2).toBeVisible()
    await expect(m3).toBeVisible()

    // `.pending-layer` has pointer-events: none and aria-hidden="true".
    expect(await page.locator('.pending-layer').evaluate((el) => [getComputedStyle(el).pointerEvents, el.getAttribute('aria-hidden')])).toEqual(['none', 'true'])

    // 1. Press on mark 1 reaches tx-notes under it.
    const notesBox = await cardBox(page, 'tx-notes')
    const m1Box = (await m1.boundingBox())!
    const clickX = Math.max(notesBox.x + 6, Math.min(notesBox.x + notesBox.width - 6, m1Box.x + m1Box.width / 2))
    const clickY = Math.max(notesBox.y + 6, Math.min(notesBox.y + notesBox.height - 6, m1Box.y + m1Box.height / 2))
    await page.mouse.click(clickX, clickY)
    await expect.poll(() => page.evaluate(() => window.__pending.liveView()?.selectedIds)).toEqual(['tx-notes'])

    // 2. Drag starting on mark 1 drags tx-notes under it.
    await drag(page, { x: clickX, y: clickY }, { x: clickX + 70, y: clickY + 30 })
    const notesAfterDrag = await cardBox(page, 'tx-notes')
    expect(Math.round(notesAfterDrag.x - notesBox.x)).toBe(70)
    expect(Math.round(notesAfterDrag.y - notesBox.y)).toBe(30)

    // 3. Double-click on mark 2 over tx-loose opens text editing on tx-loose.
    const looseBox = await cardBox(page, 'tx-loose')
    const m2Box = (await m2.boundingBox())!
    const dblX = Math.max(looseBox.x + 6, Math.min(looseBox.x + looseBox.width - 6, m2Box.x + m2Box.width / 2))
    const dblY = Math.max(looseBox.y + 6, Math.min(looseBox.y + looseBox.height - 6, m2Box.y + m2Box.height / 2))
    await page.mouse.dblclick(dblX, dblY)
    await expect(page.locator('.scene-layer [contenteditable="true"].ProseMirror')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.scene-layer [contenteditable="true"].ProseMirror')).toHaveCount(0)

    // 4. Press directly on pending addition mark 3 (empty canvas underneath) selects nothing.
    const m3Box = (await m3.boundingBox())!
    await page.mouse.click(m3Box.x + m3Box.width / 2, m3Box.y + m3Box.height / 2)
    await expect.poll(() => page.evaluate(() => window.__pending.liveView()?.selectedIds)).toEqual([])

    // 5. Marquee dragged across tx-loose AND pending addition mark 3 selects only tx-loose.
    await drag(
      page,
      { x: looseBox.x - 20, y: looseBox.y - 20 },
      { x: m3Box.x + m3Box.width + 20, y: Math.max(looseBox.y + looseBox.height, m3Box.y + m3Box.height) + 20 },
    )
    await expect.poll(() => page.evaluate(() => window.__pending.liveView()?.selectedIds)).toEqual(['tx-loose'])

    // 6. Select all and copy leave pending items out.
    const realIds = ['f-sleeves', 'f-notes', 'im-cover', 'cp-cover', 'tx-notes', 'tx-loose']
    await page.keyboard.press(SELECT_ALL)
    await expect.poll(async () => (await page.evaluate(() => window.__pending.liveView()?.selectedIds ?? [])).sort()).toEqual([...realIds].sort())
    await page.keyboard.press('ControlOrMeta+c')
    await page.keyboard.press('Escape')
    const countBeforePaste = await page.evaluate(() => window.__pending.doc().objects.length)
    await page.keyboard.press('ControlOrMeta+v')
    await expect.poll(() => page.evaluate(() => window.__pending.doc().objects.length)).toBe(countBeforePaste + 4)
    const textsAfterPaste = await page.evaluate(() => window.__pending.doc().objects.filter((o) => o.type === 'text').map((o) => o.text))
    expect(textsAfterPaste).not.toContain('Ghost card beside loose')
  })
})

test('T32, A38: proposals arriving during a drag or a text edit show only when it ends, taking no focus and moving no selection', { tag: '@save-timing' }, async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, page }) => {
    // 1. Arrive mid-drag: hold mouse button down while dragging tx-loose.
    const loose = await cardBox(page, 'tx-loose')
    const startX = loose.x + 30
    const startY = loose.y + 14
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + 60, startY + 20, { steps: 5 })

    const pDrag = await sendProposal(vault, {
      reason: 'Arrived during drag',
      changes: [{ kind: 'add-text', words: 'Wait until drop', place: { beside: 'GQ' } }],
    })
    // Wait long enough for WebSocket + fetch to complete while drag is still held.
    await page.waitForTimeout(500)
    await expect(mark(page, pDrag.id, 1)).toHaveCount(0)

    // Release drag -> mark appears now, and selection stays on tx-loose.
    await page.mouse.up()
    await expect(mark(page, pDrag.id, 1)).toBeVisible()
    expect(await page.evaluate(() => window.__pending.liveView()?.selectedIds)).toEqual(['tx-loose'])

    // 2. Arrive mid-text-edit: double-click tx-notes, keep caret focused.
    const notes = await cardBox(page, 'tx-notes')
    await page.mouse.dblclick(notes.x + 30, notes.y + 14)
    const editorEl = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
    await expect(editorEl).toBeVisible()
    await expect(editorEl).toBeFocused()

    const pEdit = await sendProposal(vault, {
      reason: 'Arrived during text edit',
      changes: [{ kind: 'add-text', words: 'Wait until edit ends', place: { below: 'GQ' } }],
    })
    await page.waitForTimeout(500)
    await expect(mark(page, pEdit.id, 1)).toHaveCount(0)
    await expect(editorEl).toBeFocused()

    // Typing still goes into the edited card, then Escape ends edit and reveals mark 1 of pEdit.
    await page.keyboard.type(' + test')
    await page.keyboard.press('Escape')
    await expect(editorEl).toHaveCount(0)
    await expect(mark(page, pEdit.id, 1)).toBeVisible()
    await expect(page.locator('.scene-layer [data-id="tx-notes"]')).toContainText('test')
  })
})

test('T37, A3, A36: board file on disk, its history and its preview do not change while proposals arrive and are drawn', { tag: '@save-timing' }, async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, page }) => {
    // Make one small save first so a frame preview is written to disk before our snapshot.
    const loose = await cardBox(page, 'tx-loose')
    await drag(page, { x: loose.x + 20, y: loose.y + 10 }, { x: loose.x + 30, y: loose.y + 10 })
    await waitVaultSaved(page, vault.folderName)
    // The two captures start on a separate timer after the board is saved.
    await expect.poll(() => ['f-notes', 'f-sleeves'].every(id => readPreview(vault.folder, BOARD_ID, id) !== null)).toBe(true)

    const boardBefore = readVaultBoard(vault.folder)!.text
    const historyBefore = snapshotVaultHistory(vault.folder)
    const previewsBefore = snapshotPreviews(vault.folder)

    const proposal = await sendProposal(vault, {
      reason: 'Propose changes without touching saved board',
      changes: [
        { kind: 'add-text', words: 'Unaccepted note', place: { in: 'f-notes' } },
        { kind: 'words', item: 'GQ', words: 'Proposed rewrite' },
      ],
    })
    await expect(mark(page, proposal.id, 1)).toBeVisible()
    await expect(mark(page, proposal.id, 2)).toBeVisible()

    // A stray save could schedule a capture after its own debounce.
    await page.waitForTimeout(AUTOSAVE_QUIET_MS + PREVIEW_DELAY_MS)
    expect(readVaultBoard(vault.folder)!.text).toBe(boardBefore)
    expect(snapshotVaultHistory(vault.folder)).toBe(historyBefore)
    expect(snapshotPreviews(vault.folder)).toBe(previewsBefore)
  })
})

test('T33, T34, T36, A21, A27, T3: accept (1 undo step, 1 save, stored outcome), undo/redo, reject, and reload', async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, page }) => {
    await waitAutosaveQuiet(page, test.info())
    const historyBefore = snapshotVaultHistory(vault.folder)

    const proposal = await sendProposal(vault, {
      reason: 'Four-item studio tidy',
      changes: [
        { kind: 'add-text', words: 'Accepted sleeve note', place: { below: 'K4' } },
        { kind: 'words', item: 'GQ', words: 'Pressing notes — approved' },
        { kind: 'add-text', words: 'Rejected note' },
        { kind: 'add-text', words: 'Still waiting after reload' },
      ],
    })
    for (const n of [1, 2, 3, 4]) await expect(mark(page, proposal.id, n)).toBeVisible()

    // Accept rows 1 and 2 together -> one undo step, marks 1 and 2 vanish immediately.
    const accepted = await page.evaluate(([id]) => window.__pending.accept(id!, [1, 2]), [proposal.id])
    expect(accepted).toEqual({ applied: [1, 2], notApplied: [] })
    await expect(mark(page, proposal.id, 1)).toHaveCount(0)
    await expect(mark(page, proposal.id, 2)).toHaveCount(0)
    await expect(mark(page, proposal.id, 3)).toBeVisible()
    await expect(mark(page, proposal.id, 4)).toBeVisible()

    // Board file updates once; proposal file under .yuriful/proposals/ stores outcomes for 1 (with `made`) and 2.
    await waitVaultSaved(page, vault.folderName)
    await expect.poll(() => readVaultBoard(vault.folder)!.text).toContain('Accepted sleeve note')
    expect(readVaultBoard(vault.folder)!.text).toContain('Pressing notes — approved')
    expect(snapshotVaultHistory(vault.folder)).not.toBe(historyBefore)
    await expect.poll(() => readProposalOnDisk(vault.folder, proposal.id)?.items[0]?.outcome?.state).toBe('accepted')
    const storedAfterAccept = readProposalOnDisk(vault.folder, proposal.id)!
    expect(typeof storedAfterAccept.items[0]!.outcome?.made).toBe('string')
    expect(storedAfterAccept.items[1]!.outcome?.state).toBe('accepted')
    expect(storedAfterAccept.items[2]!.outcome).toBeUndefined()
    expect(storedAfterAccept.items[3]!.outcome).toBeUndefined()

    // Undo once: BOTH row 1 and row 2 revert in a single step, and neither mark comes back (T36).
    await undoButton(page).click()
    await expect(page.locator('.scene-layer')).not.toContainText('Accepted sleeve note')
    await expect(page.locator('.scene-layer [data-id="tx-notes"]')).toHaveText('Pressing notes')
    await expect(mark(page, proposal.id, 1)).toHaveCount(0)
    await expect(mark(page, proposal.id, 2)).toHaveCount(0)

    // Redo once: both return.
    await redoButton(page).click()
    await expect(page.locator('.scene-layer')).toContainText('Accepted sleeve note')
    await expect(page.locator('.scene-layer [data-id="tx-notes"]')).toContainText('Pressing notes — approved')
    await waitVaultSaved(page, vault.folderName)

    // Reject row 3: mark 3 disappears, board file does not change, outcome stored on disk.
    const boardBeforeReject = readVaultBoard(vault.folder)!.text
    const rejected = await page.evaluate(([id]) => window.__pending.reject(id!, [3]), [proposal.id])
    expect(rejected).toEqual({ applied: [3], notApplied: [] })
    await expect(mark(page, proposal.id, 3)).toHaveCount(0)
    await expect(mark(page, proposal.id, 4)).toBeVisible()
    await expect.poll(() => readProposalOnDisk(vault.folder, proposal.id)?.items[2]?.outcome?.state).toBe('rejected')
    await waitAutosaveQuiet(page, test.info())
    expect(readVaultBoard(vault.folder)!.text).toBe(boardBeforeReject)

    // Reload: only row 4 still waits.
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(mark(page, proposal.id, 4)).toBeVisible()
    await expect(mark(page, proposal.id, 1)).toHaveCount(0)
    await expect(mark(page, proposal.id, 2)).toHaveCount(0)
    await expect(mark(page, proposal.id, 3)).toHaveCount(0)
  })
})

test('T30, A29: a second tab on the same board sees a row go when the first tab decides it', async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, context, page: tab1 }) => {
    const tab2 = await context.newPage()
    await installPendingProbe(tab2)
    const tab2Errors: string[] = []
    tab2.on('pageerror', (e) => tab2Errors.push(e.message))
    await quickBoardSaves({ page: tab2 }, test.info())
    await openBoardAddress(tab2, vault)
    await expect(tab2.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(tab2.locator('.scene-layer [data-id="tx-loose"]')).toBeVisible()

    const proposal = await sendProposal(vault, {
      reason: 'Two-tab sync check',
      changes: [
        { kind: 'add-text', words: 'Row one' },
        { kind: 'add-text', words: 'Row two' },
      ],
    })
    await expect(mark(tab1, proposal.id, 1)).toBeVisible()
    await expect(mark(tab1, proposal.id, 2)).toBeVisible()
    await expect(mark(tab2, proposal.id, 1)).toBeVisible()
    await expect(mark(tab2, proposal.id, 2)).toBeVisible()

    // Tab 1 rejects row 1 -> Tab 2 sees mark 1 disappear without reloading while mark 2 remains.
    await tab1.evaluate(([id]) => window.__pending.reject(id!, [1]), [proposal.id])
    await expect(mark(tab1, proposal.id, 1)).toHaveCount(0)
    await expect(mark(tab2, proposal.id, 1)).toHaveCount(0)
    await expect(mark(tab2, proposal.id, 2)).toBeVisible()

    // Tab 1 accepts row 2 -> Tab 2 sees mark 2 disappear too.
    await tab1.evaluate(([id]) => window.__pending.accept(id!, [2]), [proposal.id])
    await expect(mark(tab2, proposal.id, 2)).toHaveCount(0)

    expect(tab2Errors).toEqual([])
    await tab2.close()
  })
})

test('T39, T3, A24: an agent-uploaded add-image proposal draws its faded picture, lands on Accept without re-uploading, keeps one file in assets/, and survives reload', async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, page }) => {
    const assetId = 'propimg7c01'
    const putAssetUrls: string[] = []
    page.on('request', (req) => {
      if (req.method() === 'PUT' && req.url().includes('/api/assets/')) putAssetUrls.push(req.url())
    })

    // Upload the image as `server/agentProposals.ts` does, then post the draft naming it in `images`.
    const uploadedFile = await uploadAgentImage(vault, assetId, 'insert-proof.png', pngBuffer(240, 180, 5))
    expect(idPartOf(uploadedFile)).toBe(assetId)

    const proposal = await sendProposal(vault, {
      reason: 'Add insert proof image inside Sleeves',
      changes: [{ kind: 'add-image', file: 'insert-proof.png', caption: 'Insert proof', place: { in: 'Sleeves' } }],
      images: { 'insert-proof.png': { asset: assetId, width: 240, height: 180 } },
    })

    // Faded picture and numbered mark appear without a reload.
    const m1 = mark(page, proposal.id, 1)
    await expect(m1).toBeVisible()
    await expect(m1).toHaveAttribute('data-kind', 'add-image')
    await expect(m1).toHaveAttribute('data-state', 'pending')
    await expect(m1).toHaveText('1')
    const ghostImg = page.locator('.pending-layer img')
    await expect(ghostImg).toHaveCount(1)
    await expect
      .poll(() => ghostImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 240 && el.naturalHeight === 180))
      .toBe(true)

    // Accept puts the image and its caption on the board; zero PUT /api/assets/ from the tab.
    const accepted = await page.evaluate(([id]) => window.__pending.accept(id!), [proposal.id])
    expect(accepted).toEqual({ applied: [1], notApplied: [] })
    await expect(m1).toHaveCount(0)
    await expect(page.locator('.scene-layer')).toContainText('Insert proof')

    await waitVaultSaved(page, vault.folderName)
    expect(putAssetUrls).toEqual([])

    const savedDoc = readVaultBoard(vault.folder)!.parsed.board
    const savedImage = savedDoc.objects.find((o) => o.type === 'image' && o.assetId === assetId)
    expect(savedImage).toBeDefined()
    expect(listVaultAssets(vault.folder).filter((f) => idPartOf(f) === assetId)).toEqual([uploadedFile])

    // Reload shows the accepted image and caption on the board, with no pending mark.
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    const liveCard = page.locator(`.scene-layer [data-id="${savedImage!.id}"]`)
    await expect(liveCard).toBeVisible()
    await expect
      .poll(() => liveCard.locator('img').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 240 && el.naturalHeight === 180))
      .toBe(true)
    await expect(page.locator('.scene-layer')).toContainText('Insert proof')
    await expect(mark(page, proposal.id, 1)).toHaveCount(0)
  })
})

test('W1, T18, A37: a proposed wire to a frame its own proposal moves ends on the moved box, at 100% and zoomed in', async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, page }) => {
    const proposal = await sendProposal(vault, {
      reason: 'Put Sleeves under Notes and wire them',
      changes: [
        { kind: 'move', items: ['F3'], place: { below: 'F4' } },
        { kind: 'add-wire', from: 'F4', to: 'F3' },
      ],
    })
    await expect(mark(page, proposal.id, 1)).toBeVisible()
    await expect(mark(page, proposal.id, 2)).toBeVisible()
    const rows = (await page.evaluate(() => window.__pending.proposals()))[0]!.rows
    const moved = (rows.find((r) => r.n === 1)!.resolved as { moves: Array<{ id: string; box: { left: number; top: number; right: number; bottom: number } }> }).moves[0]!
    const wire = (rows.find((r) => r.n === 2)!.resolved as { record: { toFrameId: string; toEdge: 'top' | 'right' | 'bottom' | 'left' } }).record
    expect(moved.id).toBe('f-sleeves')
    expect(wire.toFrameId).toBe('f-sleeves')
    // The moved box is not where Sleeves is now, so the two cannot be confused.
    expect(moved.box.top).toBeGreaterThan(380)
    const b = moved.box
    const anchor = {
      top: { x: (b.left + b.right) / 2, y: b.top },
      bottom: { x: (b.left + b.right) / 2, y: b.bottom },
      left: { x: b.left, y: (b.top + b.bottom) / 2 },
      right: { x: b.right, y: (b.top + b.bottom) / 2 },
    }[wire.toEdge]

    /** The dashed path's last point, on the page. */
    const pathEnd = () =>
      page.locator('.pending-layer .pending-wire').evaluate((el) => {
        const n = (el.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!.map(Number)
        const origin = (el as SVGPathElement).ownerSVGElement!.getBoundingClientRect()
        return { x: origin.left + n[n.length - 2]!, y: origin.top + n[n.length - 1]! }
      })

    for (const zoomIn of [false, true]) {
      if (zoomIn) {
        const before = await page.evaluate(() => window.__pending.viewport().zoom)
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect.poll(async () => (await page.evaluate(() => window.__pending.viewport())).zoom).toBeGreaterThan(before)
      }
      const vp = await page.evaluate(() => window.__pending.viewport())
      const want = (await sceneToPage(page, vp))(anchor.x, anchor.y)
      await expect
        .poll(async () => {
          const end = await pathEnd()
          return Math.max(Math.abs(end.x - want.x), Math.abs(end.y - want.y))
        }, { message: `zoom ${vp.zoom}` })
        .toBeLessThanOrEqual(1)
    }
  })
})

test('W2: a proposed wire to an added frame, zoomed in, is drawn as the wire Accept gives, along the whole curve', async ({ browser }) => {
  await withProposalVault(browser, async ({ vault, page }) => {
    const proposal = await sendProposal(vault, {
      reason: 'A tour frame beside Notes, wired from Sleeves',
      changes: [
        // Far apart along the wire, so the 140 px limit on its handles bites (at board scale and on the screen).
        { kind: 'add-frame', title: 'Tour', width: 300, height: 200, place: { beside: 'F4' }, name: 'tour' },
        { kind: 'add-wire', from: 'F3', to: '#tour' },
      ],
    })
    await expect(mark(page, proposal.id, 1)).toBeVisible()
    await expect(mark(page, proposal.id, 2)).toBeVisible()
    const before = await page.evaluate(() => window.__pending.viewport().zoom)
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await expect.poll(async () => (await page.evaluate(() => window.__pending.viewport())).zoom).toBeGreaterThan(before)
    await page.waitForTimeout(200)

    // The dashed curve, on the page: `M p0 C cp1 cp2 p3`.
    const dashed = await page.locator('.pending-layer .pending-wire').evaluate((el) => {
      const n = (el.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!.map(Number)
      const o = (el as SVGPathElement).ownerSVGElement!.getBoundingClientRect()
      return [0, 2, 4, 6].map((i) => ({ x: o.left + n[i]!, y: o.top + n[i + 1]! }))
    })

    // Record every curve the canvas draws from now on, taken to the page.
    await page.evaluate(() => {
      type Pt = { x: number; y: number }
      const w = window as unknown as { __curves: Pt[][]; __start: Pt | null }
      w.__curves = []
      w.__start = null
      const proto = CanvasRenderingContext2D.prototype
      const toPage = (ctx: CanvasRenderingContext2D, x: number, y: number): Pt => {
        const t = ctx.getTransform()
        const r = ctx.canvas.getBoundingClientRect()
        const sx = r.width / ctx.canvas.width
        const sy = r.height / ctx.canvas.height
        return { x: r.left + (t.a * x + t.c * y + t.e) * sx, y: r.top + (t.b * x + t.d * y + t.f) * sy }
      }
      const moveTo = proto.moveTo
      proto.moveTo = function (x: number, y: number) {
        w.__start = toPage(this, x, y)
        return moveTo.call(this, x, y)
      }
      const bezier = proto.bezierCurveTo
      proto.bezierCurveTo = function (a: number, b: number, c: number, d: number, e: number, f: number) {
        if (w.__start) w.__curves.push([w.__start, toPage(this, a, b), toPage(this, c, d), toPage(this, e, f)])
        return bezier.call(this, a, b, c, d, e, f)
      }
    })

    const accepted = await page.evaluate(([id]) => window.__pending.accept(id!), [proposal.id])
    expect(accepted).toEqual({ applied: [1, 2], notApplied: [] })
    await expect(mark(page, proposal.id, 2)).toHaveCount(0)

    const at = (c: Array<{ x: number; y: number }>, t: number) => {
      const u = 1 - t
      const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
      return { x: k.reduce((s, w, i) => s + w * c[i]!.x, 0), y: k.reduce((s, w, i) => s + w * c[i]!.y, 0) }
    }
    /** The largest gap between the dashed curve and the canvas's curve, sampled along both. */
    const gap = (c: Array<{ x: number; y: number }>) => {
      let worst = 0
      for (let i = 0; i <= 40; i++) {
        const a = at(dashed, i / 40)
        const b = at(c, i / 40)
        worst = Math.max(worst, Math.hypot(a.x - b.x, a.y - b.y))
      }
      return worst
    }
    // The accepted wire is the canvas curve that starts where the dashed one did; the old wire starts elsewhere.
    await expect
      .poll(async () => {
        const curves = await page.evaluate(() => (window as unknown as { __curves: Array<Array<{ x: number; y: number }>> }).__curves)
        const mine = curves.filter((c) => Math.hypot(c[0]!.x - dashed[0]!.x, c[0]!.y - dashed[0]!.y) < 4)
        return mine.length === 0 ? Infinity : gap(mine[mine.length - 1]!)
      })
      .toBeLessThanOrEqual(1)
  })
})

test('T29: a board opened without a folder (plain dev server) has no pending layer and asks for nothing', async ({ browser }) => {
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  const page = await context.newPage()
  await installPendingProbe(page)
  const proposalRequests: string[] = []
  page.on('request', (req) => {
    // Requests to Yuriful's API only: the dev server also serves the app's own `src/model/proposals/` modules.
    if (new URL(req.url()).pathname.startsWith('/api/') && req.url().includes('/proposals')) proposalRequests.push(req.url())
  })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await quickBoardSaves({ page }, test.info())
    await page.goto('/')
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await page.waitForTimeout(500)

    await expect(page.locator('.pending-layer')).toHaveCount(0)
    expect(proposalRequests).toEqual([])
    expect(await page.evaluate(() => window.__pending.proposals())).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})
