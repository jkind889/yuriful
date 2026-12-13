/**
 * Real-browser tests for Step 7d of Slice 7 (the proposals panel: A21, A27, A35, A38 to A41,
 * T3, T38, T53 to T64).
 *
 * Every vault test starts its own vault server on a temporary folder and free port
 * (`e2e/vaultProcess.ts`), sends real proposals through `POST /api/boards/<file>/proposals` with
 * the folder's key, and drives the app strictly through the page (never calling Editor's proposal
 * methods directly). Viewport and selection reads use the server's real `GET /api/live/context`
 * route.
 */
import { acquireWarmedContext, expect, test } from './fixtures.ts'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { findRunningVault } from '../server/local.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { parseProposal } from '../src/model/proposals/index.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { ObjectRecord } from '../src/model/types.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import type {
  ImageAnswer,
  LiveContext,
  LiveContextAnswer,
  ProposalDraftAnswer,
  ProposalDraftRequest,
} from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, NEW_BOARD, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { APP_READY_MS, drag, pngBuffer, quickBoardSaves, undoButton, waitAutosaveQuiet } from './helpers.ts'
import {
  openBoardAddress,
  ownBoardsOnly,
  readVaultBoard,
  snapshotVaultHistory,
  startVaultProcess,
  waitVaultSaved,
} from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const BOARD_FILE = 'Studio sleeves.board.jsonl'
const BOARD_ID = 'board-proposals-7d'
const SECOND_BOARD_FILE = 'Tour posters.board.jsonl'
const SECOND_BOARD_ID = 'board-other-7d'
const COVER_ASSET_ID = 'assetcover7d'
const COVER_ASSET_FILE = imageFileName({ id: COVER_ASSET_ID, name: 'cover.png', type: 'image/png' })

/** Shared reference board: two frames, one captioned image, and four texts with distinct targets (T15). */
function makeStudioBoard(extraObjects: readonly ObjectRecord[] = [], extraFrames: BoardState['frames'] = []): BoardState {
  return {
    title: 'Studio sleeves',
    frames: [
      { id: 'f-sleeves', name: 'Sleeves', code: 'F3', left: 40, top: 60, width: 420, height: 320 },
      { id: 'f-notes', name: 'Notes', code: 'F4', left: 520, top: 60, width: 380, height: 320 },
      ...extraFrames,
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
      {
        type: 'text',
        id: 'tx-resize',
        code: 'R4',
        text: 'Liner width',
        left: 320,
        top: 440,
        angle: 0,
        width: 200,
        fontSize: 18,
        surface: 'card',
      },
      {
        type: 'text',
        id: 'tx-delete',
        code: 'D7',
        text: 'Old draft',
        left: 560,
        top: 440,
        angle: 0,
        width: 200,
        fontSize: 18,
        surface: 'card',
      },
      ...extraObjects,
    ],
    wires: [{ id: 'w-1', fromFrameId: 'f-sleeves', fromEdge: 'right', toFrameId: 'f-notes', toEdge: 'left', arrow: true }],
  }
}

const OTHER_BOARD: BoardState = {
  title: 'Tour posters',
  frames: [{ id: 'f-tour', name: 'Dates', code: 'F6', left: 60, top: 60, width: 360, height: 260 }],
  objects: [
    {
      type: 'text',
      id: 'tx-tour',
      code: 'T6',
      frameId: 'f-tour',
      text: 'Autumn tour dates',
      left: 90,
      top: 100,
      angle: 0,
      width: 220,
      fontSize: 18,
      surface: 'card',
    },
  ],
}

// ---- Vault and server helpers (copied from e2e/pendingLayer.spec.ts, no edits there) ------------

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

async function sendProposal(
  vault: VaultProcess,
  body: ProposalDraftRequest,
  opts: { boardFile?: string; agent?: string } = {},
): Promise<Proposal> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const vaultRes = await fetch(`http://127.0.0.1:${running.port}/api/vault`, {
    headers: { Authorization: `Bearer ${running.token}` },
  })
  const vaultInfo = (await vaultRes.json()) as { vault: string }
  const file = opts.boardFile ?? BOARD_FILE
  const res = await fetch(`http://127.0.0.1:${running.port}/api/boards/${encodeURIComponent(file)}/proposals`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${running.token}`,
      [VAULT_HEADER]: vaultInfo.vault,
      [AGENT_HEADER]: opts.agent ?? 'Codex',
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

function readProposalOnDisk(folder: string, proposalId: string, boardId = BOARD_ID): Proposal | null {
  const full = path.join(folder, '.yuriful', 'proposals', boardId, `${proposalId}.json`)
  if (!fs.existsSync(full)) return null
  return parseProposal(JSON.parse(fs.readFileSync(full, 'utf8')))
}

// ---- Page seams (Step 7d) -----------------------------------------------------------------------

const anyProposalsButton = (page: Page): Locator => page.locator('header').getByRole('button', { name: /^Proposals\b/ })
const proposalsButton = (page: Page, count: number): Locator =>
  page.getByRole('button', { name: `Proposals, ${count} waiting`, exact: true })
const proposalsPanel = (page: Page): Locator => page.getByRole('complementary', { name: 'Proposals' })
const proposalBlock = (page: Page, proposalId: string): Locator =>
  proposalsPanel(page).locator(`[data-proposal="${proposalId}"]:not([data-n])`)
const proposalRow = (page: Page, proposalId: string, n: number): Locator =>
  proposalsPanel(page).locator(`[data-proposal="${proposalId}"][data-n="${n}"]`)
const rowTickBox = (row: Locator, n: number): Locator => row.getByRole('checkbox', { name: `Change ${n}`, exact: true })
const rowAcceptButton = (row: Locator, n: number): Locator => row.getByRole('button', { name: `Accept change ${n}`, exact: true })
const rowRejectButton = (row: Locator, n: number): Locator => row.getByRole('button', { name: `Reject change ${n}`, exact: true })
const showOnCanvasSwitch = (page: Page): Locator =>
  proposalsPanel(page).getByRole('checkbox', { name: 'Show on canvas', exact: true })
const mark = (page: Page, proposalId: string, n: number): Locator =>
  page.locator(`.pending-layer [data-proposal="${proposalId}"][data-n="${n}"]`)
const highlightedMarks = (page: Page): Locator =>
  page.locator('.pending-layer [data-highlight]:not([data-highlight="false"])')
const boardsButton = (page: Page): Locator => page.getByRole('button', { name: 'Boards', exact: true })
const boardsDot = (page: Page): Locator => boardsButton(page).locator('[data-dot]')
const boardsMenu = (page: Page): Locator => page.getByRole('menu', { name: 'Boards', exact: true })

/** Locates a board's pending proposals badge inside a container (Boards menu item or Boards list row). */
const waitingBadge = (scope: Locator, count: number): Locator => {
  const label = count === 1 ? '1 proposal waiting' : `${count} proposals waiting`
  return scope.locator(`[aria-label="${label}"]`).or(scope.getByText(label, { exact: true }))
}

async function cardBox(page: Page, id: string) {
  const box = await page.locator(`.scene-layer [data-id="${id}"]`).boundingBox()
  if (!box) throw new Error(`No bounding box for ${id}`)
  return box
}

/** Sends a proposal and proves setup succeeded by waiting for every row's Step 7c mark on the canvas. */
async function fileProposal(
  vault: VaultProcess,
  page: Page,
  body: ProposalDraftRequest,
  opts: { agent?: string } = {},
): Promise<Proposal> {
  const proposal = await sendProposal(vault, body, opts)
  for (const item of proposal.items) {
    await expect(mark(page, proposal.id, item.n)).toBeVisible()
  }
  return proposal
}

/** Opens the Proposals panel via the header button showing `expectedCount` waiting. */
async function openPanel(page: Page, expectedCount: number): Promise<Locator> {
  const btn = proposalsButton(page, expectedCount)
  await expect(btn).toBeVisible()
  await btn.click()
  const panel = proposalsPanel(page)
  await expect(panel).toBeVisible()
  return panel
}

async function expectButtonOff(btn: Locator): Promise<void> {
  await expect(btn).toBeVisible()
  const off = await btn.evaluate((el) => (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true')
  expect(off, 'expected button to be disabled or aria-disabled="true"').toBe(true)
}

async function expectButtonOn(btn: Locator): Promise<void> {
  await expect(btn).toBeVisible()
  await expect(btn).toBeEnabled()
  await expect(btn).not.toHaveAttribute('aria-disabled', 'true')
}

async function withProposalVault(
  browser: Browser,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page }) => Promise<void>,
  opts: {
    extraObjects?: readonly ObjectRecord[]
    extraFrames?: BoardState['frames']
    withSecondBoard?: boolean
  } = {},
) {
  const seed = writeBoardFile(makeStudioBoard(opts.extraObjects, opts.extraFrames), { id: BOARD_ID, savedBy: 'test-seed' })
  if (seed === null) throw new Error('writeBoardFile failed for studio board')
  const vault = await startVaultProcess({
    folderName: 'Studio',
    seedBoardFile: { fileName: BOARD_FILE, text: seed },
    seedAssets: { [COVER_ASSET_FILE]: pngBuffer(200, 140, 2) },
  })
  if (opts.withSecondBoard) {
    const second = writeBoardFile(OTHER_BOARD, { id: SECOND_BOARD_ID, savedBy: 'test-seed' })
    if (second === null) throw new Error('writeBoardFile failed for second board')
    fs.writeFileSync(path.join(vault.folder, 'boards', SECOND_BOARD_FILE), second, 'utf8')
  }
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  await ownBoardsOnly(context)
  const page = await context.newPage()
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

// =================================================================================================
// T53: Header button presence, accessible name, count (including out of date), open at 0, browser-kept
// =================================================================================================

test.describe('T53: header button', () => {
  test('T53: absent with nothing waiting, counts 1 and 3 rows (out of date included), drops as decided, stays open at zero and vanishes on close', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      // Nothing waiting -> no Proposals button in header.
      await expect(anyProposalsButton(page)).toHaveCount(0)

      // 1 row waiting -> button named "Proposals, 1 waiting".
      const p1 = await fileProposal(vault, page, {
        reason: 'One loose note',
        changes: [{ kind: 'add-text', words: 'Sleeve checklist', place: { below: 'X9' } }],
      })
      await expect(proposalsButton(page, 1)).toBeVisible()

      // 2 more rows -> 3 total; move X9 so one row goes out of date, still counted as 3 waiting.
      const p2 = await fileProposal(vault, page, {
        reason: 'Move loose and add card',
        changes: [
          { kind: 'move', items: ['X9'], place: { in: 'F4' } },
          { kind: 'add-text', words: 'Extra card', place: { in: 'F4' } },
        ],
      })
      const loose = await cardBox(page, 'tx-loose')
      await drag(page, { x: loose.x + 20, y: loose.y + 12 }, { x: loose.x + 60, y: loose.y + 12 })
      await expect(mark(page, p2.id, 1)).toHaveAttribute('data-state', 'out-of-date')
      await expect(proposalsButton(page, 3)).toBeVisible()

      // Open panel and decide rows one by one: count drops 3 -> 2 -> 1 -> 0.
      const panel = await openPanel(page, 3)
      await rowRejectButton(proposalRow(page, p2.id, 1), 1).click()
      await expect(proposalsButton(page, 2)).toBeVisible()

      await rowAcceptButton(proposalRow(page, p2.id, 2), 2).click()
      await expect(proposalsButton(page, 1)).toBeVisible()

      await rowRejectButton(proposalRow(page, p1.id, 1), 1).click()
      // At zero waiting while panel is open, panel stays with "Nothing waiting." and button stays.
      await expect(panel).toContainText('Nothing waiting.')
      await expect(proposalsButton(page, 0)).toBeVisible()

      // Closing the panel at zero removes the button.
      await proposalsButton(page, 0).click()
      await expect(panel).toHaveCount(0)
      await expect(anyProposalsButton(page)).toHaveCount(0)
    })
  })

  test('T53: never shown on a board kept in the browser', async ({ page }) => {
    await quickBoardSaves({ page }, test.info())
    await page.goto('/')
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(anyProposalsButton(page)).toHaveCount(0)
    await expect(proposalsPanel(page)).toHaveCount(0)
  })
})

// =================================================================================================
// T54: Side panel open/close, Nothing waiting, Escape focus, canvas usable, not a dialog
// =================================================================================================

test.describe('T54: side panel behaviour', () => {
  test('T54: opens/closes by button, shows Nothing waiting, Escape returns focus (and never drops to body at zero), canvas stays usable, not a dialog', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'One card for panel lifecycle',
        changes: [{ kind: 'add-text', words: 'Lifecycle note', place: { in: 'F4' } }],
      })

      // Open and close by clicking the header button.
      const panel = await openPanel(page, 1)
      await expect(panel).not.toHaveAttribute('role', 'dialog')
      await expect(page.getByRole('dialog')).toHaveCount(0)

      await proposalsButton(page, 1).click()
      await expect(panel).toHaveCount(0)

      // Open again: canvas still takes a click and a drag while the panel is open.
      await openPanel(page, 1)
      const looseBefore = await cardBox(page, 'tx-loose')
      await page.mouse.click(looseBefore.x + 20, looseBefore.y + 12)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['tx-loose'])
      await drag(page, { x: looseBefore.x + 20, y: looseBefore.y + 12 }, { x: looseBefore.x + 75, y: looseBefore.y + 28 })
      const looseAfter = await cardBox(page, 'tx-loose')
      expect(Math.round(looseAfter.x - looseBefore.x)).toBe(55)
      expect(Math.round(looseAfter.y - looseBefore.y)).toBe(16)
      await expect(panel).toBeVisible()

      // Not a focus trap: Tabbing from inside the panel eventually moves focus outside the panel.
      await showOnCanvasSwitch(page).focus()
      await expect(showOnCanvasSwitch(page)).toBeFocused()
      let leftPanel = false
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Tab')
        const stillInside = await panel.evaluate((el) => el.contains(document.activeElement))
        if (!stillInside) {
          leftPanel = true
          break
        }
      }
      expect(leftPanel, 'Tab must leave the side panel rather than trapping focus').toBe(true)

      // Escape inside the panel closes it and moves focus to the Proposals button.
      await showOnCanvasSwitch(page).focus()
      await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
      await expect(proposalsButton(page, 1)).toBeFocused()

      // Re-open, reject the last row -> panel stays open showing "Nothing waiting.".
      await openPanel(page, 1)
      await rowRejectButton(proposalRow(page, p.id, 1), 1).click()
      await expect(panel).toBeVisible()
      await expect(panel).toContainText('Nothing waiting.')

      // Escape inside at zero closes the panel and removes the button; focus is not lost to document.body.
      // Asserts `document.activeElement` is a real element other than `body`, `html`, or `null`.
      await showOnCanvasSwitch(page).focus()
      await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
      await expect(anyProposalsButton(page)).toHaveCount(0)
      const lostToBody = await page.evaluate(
        () =>
          document.activeElement === null ||
          document.activeElement === document.body ||
          document.activeElement === document.documentElement,
      )
      expect(lostToBody, 'focus must not fall to document.body when Escape closes the panel at zero').toBe(false)
    })
  })
})

// =================================================================================================
// T55: Proposal header — agent name, <time datetime>, literal reason (A35), oldest first
// =================================================================================================

test.describe('T55: proposal header and ordering', () => {
  test('T55, A35: shows agent name, time with full datetime, literal HTML/Markdown reason, and orders oldest first', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const reason1 = 'Tidy <b>sleeves</b> and **notes** [link](https://example.com)'
      const p1 = await fileProposal(
        vault,
        page,
        { reason: reason1, changes: [{ kind: 'add-text', words: 'First proposal note', place: { in: 'F4' } }] },
        { agent: 'Astra' },
      )
      // Ensure strictly later timestamp on p2.
      await new Promise((r) => setTimeout(r, 25))
      const p2 = await fileProposal(
        vault,
        page,
        { reason: 'Second pass on notes', changes: [{ kind: 'add-text', words: 'Second proposal note', place: { in: 'F3' } }] },
        { agent: 'Codex' },
      )

      const panel = await openPanel(page, 2)
      const blocks = panel.locator('[data-proposal]:not([data-n])')
      await expect(blocks).toHaveCount(2)
      const idsInOrder = await blocks.evaluateAll((els) => els.map((el) => el.getAttribute('data-proposal')))
      expect(idsInOrder).toEqual([p1.id, p2.id])

      const first = proposalBlock(page, p1.id)
      await expect(first).toContainText('Astra')
      await expect(first).toContainText(reason1)
      await expect(first.locator('b, strong, a')).toHaveCount(0)

      const timeEl = first.locator('time')
      await expect(timeEl).toBeVisible()
      const dt = await timeEl.getAttribute('datetime')
      expect(dt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/)
      expect(Math.abs(Date.parse(dt!) - p1.at)).toBeLessThan(1000)

      const second = proposalBlock(page, p2.id)
      await expect(second).toContainText('Codex')
      await expect(second).toContainText('Second pass on notes')
    })
  })
})

// =================================================================================================
// T56: Row sentence for all nine kinds, Proposed/Now blocks, XSS as text, out-of-date & fallback note
// =================================================================================================

test.describe('T56: row sentences, Proposed and Now blocks, status notes', () => {
  test('T56, A35, A39: all nine kinds show capitalized itemWords sentence, Proposed/Now blocks, and literal HTML words', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const imgId = 'propimg7d56'
      await uploadAgentImage(vault, imgId, 'proof.png', pngBuffer(200, 140, 3))
      const xssWords = 'Check spine <img src=x onerror="window.__xss=1">'

      const p = await fileProposal(vault, page, {
        reason: 'All nine kinds',
        changes: [
          { kind: 'add-text', words: xssWords, place: { in: 'F4' } },
          { kind: 'add-image', file: 'proof.png', caption: 'Insert proof caption', place: { in: 'F3' } },
          { kind: 'add-frame', title: 'Tour', width: 300, height: 200, place: { beside: 'F4' }, name: 'tour' },
          { kind: 'add-wire', from: 'F4', to: '#tour', arrow: true },
          { kind: 'move', items: ['X9'], place: { in: 'F4' } },
          { kind: 'resize', item: 'R4', width: 320 },
          { kind: 'words', item: 'GQ', words: 'Pressing notes — 180g' },
          { kind: 'delete', item: 'D7' },
          { kind: 'caption', image: 'K4', words: 'Second pressing sleeve' },
        ],
        images: { 'proof.png': { asset: imgId, width: 200, height: 140 } },
      })

      await openPanel(page, 9)

      const expectedSentences: Array<[number, string]> = [
        [1, 'Adds a text in “Notes” (F4)'],
        [2, 'Adds an image with a caption in “Sleeves” (F3)'],
        [3, 'Adds the frame “Tour” beside “Notes” (F4)'],
        [4, 'Joins “Notes” (F4) to change 3 with a wire that ends in an arrow'],
        [5, 'Moves “Gatefold stock” (X9) in “Notes” (F4)'],
        [6, 'Resizes “Liner width” (R4) to 320 wide'],
        [7, 'Changes the words of “Pressing notes” (GQ)'],
        [8, 'Deletes “Old draft” (D7)'],
        [9, 'Changes the caption of “First pressing sleeve” (K4)'],
      ]

      for (const [n, sentence] of expectedSentences) {
        const row = proposalRow(page, p.id, n)
        await expect(row).toBeVisible()
        await expect(row).toContainText(String(n))
        await expect(row).toContainText(sentence)
        await expect(rowTickBox(row, n)).toBeVisible()
        if (n === 4) {
          // T65: the wire joins a frame row 3 adds, so it is accepted with it and says so.
          await expect(row.getByRole('button', { name: 'Accept change 4 with the frame', exact: true })).toHaveText('Accept with the frame')
        } else await expect(rowAcceptButton(row, n)).toHaveText('Accept')
        await expect(rowRejectButton(row, n)).toHaveText('Reject')
      }

      // Row 1 (add-text): Proposed block with literal HTML, never rendered or run.
      const row1 = proposalRow(page, p.id, 1)
      await expect(row1).toContainText('Proposed')
      await expect(row1).toContainText(xssWords)
      await expect(row1.locator('img')).toHaveCount(0)
      expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined()

      // Row 2 (add-image with caption): Proposed block with caption words.
      const row2 = proposalRow(page, p.id, 2)
      await expect(row2).toContainText('Proposed')
      await expect(row2).toContainText('Insert proof caption')

      // Row 7 (words): Proposed AND Now equal to what the card holds now.
      const row7 = proposalRow(page, p.id, 7)
      await expect(row7).toContainText('Proposed')
      await expect(row7).toContainText('Pressing notes — 180g')
      await expect(row7).toContainText('Now')
      await expect(row7).toContainText('Pressing notes')

      // Row 9 (caption): Proposed AND Now equal to what the caption holds now.
      const row9 = proposalRow(page, p.id, 9)
      await expect(row9).toContainText('Proposed')
      await expect(row9).toContainText('Second pressing sleeve')
      await expect(row9).toContainText('Now')
      await expect(row9).toContainText('First pressing sleeve')
    })
  })

  test('T56, A7, A9: out-of-date sentence and fallback placement note appear under their rows', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Move loose and add below old draft',
        changes: [
          { kind: 'move', items: ['X9'], place: { in: 'F4' } },
          { kind: 'add-text', words: 'Follows old draft', place: { below: 'D7' } },
        ],
      })

      // Move X9 -> row 1 becomes out of date.
      const loose = await cardBox(page, 'tx-loose')
      await drag(page, { x: loose.x + 20, y: loose.y + 12 }, { x: loose.x + 60, y: loose.y + 12 })
      await expect(mark(page, p.id, 1)).toHaveAttribute('data-state', 'out-of-date')

      // Delete D7 -> row 2 gets the A9 fallback placement note.
      const del = await cardBox(page, 'tx-delete')
      await page.mouse.click(del.x + 20, del.y + 12)
      await page.keyboard.press('Delete')
      await expect(page.locator('.scene-layer [data-id="tx-delete"]')).toHaveCount(0)

      await openPanel(page, 2)
      await expect(proposalRow(page, p.id, 1)).toContainText('“Gatefold stock” (X9) was moved since.')
      await expect(proposalRow(page, p.id, 2)).toContainText('“Old draft” (D7) is gone, so this goes beside everything else.')
    })
  })
})

// =================================================================================================
// T57: Pressing a row reveals off-screen targets, leaves in-view still, highlights mark, keys & guards
// =================================================================================================

test.describe('T57: row press, viewport reveal, and mark highlight', () => {
  test('T57: brings off-screen target into view without selecting, leaves in-view still, moves data-highlight, ignores no-mark rows, works with Enter/Space, and ignores tick/buttons', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    const farCard: ObjectRecord = {
      type: 'text',
      id: 'tx-far',
      code: 'W7',
      text: 'Far away note',
      left: 2400,
      top: 1600,
      angle: 0,
      width: 220,
      fontSize: 18,
      surface: 'card',
    }
    await withProposalVault(
      browser,
      async ({ vault, page }) => {
        const p = await fileProposal(vault, page, {
          reason: 'Reveal and highlight check',
          changes: [
            { kind: 'words', item: 'W7', words: 'Far away updated' },
            { kind: 'words', item: 'X9', words: 'Gatefold updated' },
            { kind: 'words', item: 'D7', words: 'Deleted target updated' },
          ],
        })

        // Delete D7 so row 3 is out of date with no mark on the canvas (T38).
        const del = await cardBox(page, 'tx-delete')
        await page.mouse.click(del.x + 20, del.y + 12)
        await page.keyboard.press('Delete')
        await expect(page.locator('.scene-layer [data-id="tx-delete"]')).toHaveCount(0)
        await expect(mark(page, p.id, 3)).toHaveCount(0)

        // Confirm W7 is off screen and X9 is in view, nothing selected.
        await expect.poll(async () => (await readLiveContext(vault)).visibleIds).toContain('tx-loose')
        expect((await readLiveContext(vault)).visibleIds).not.toContain('tx-far')
        expect((await readLiveContext(vault)).selectedIds).toEqual([])

        await openPanel(page, 3)
        const row1 = proposalRow(page, p.id, 1)
        const row2 = proposalRow(page, p.id, 2)
        const row3 = proposalRow(page, p.id, 3)

        // 1. Pressing a row whose target (X9) is already wholly in view moves nothing and highlights mark 2 only.
        const vpInitial = (await readLiveContext(vault)).viewport
        await row2.getByText('Changes the words of “Gatefold stock” (X9)').click()
        await expect(highlightedMarks(page)).toHaveCount(1)
        await expect(mark(page, p.id, 2)).toHaveAttribute('data-highlight', /^(|true)$/)
        await page.waitForTimeout(250)
        const ctxAfterInView = await readLiveContext(vault)
        expect(ctxAfterInView.viewport).toEqual(vpInitial)
        expect(ctxAfterInView.selectedIds).toEqual([])

        // 2. Pressing a row whose target (W7) is off screen brings it into view, selects nothing, and moves highlight to mark 1.
        await row1.getByText('Changes the words of “Far away note” (W7)').click()
        await expect.poll(async () => (await readLiveContext(vault)).visibleIds).toContain('tx-far')
        const ctxAfterFar = await readLiveContext(vault)
        expect(ctxAfterFar.viewport).not.toEqual(vpInitial)
        expect(ctxAfterFar.selectedIds).toEqual([])
        await expect(highlightedMarks(page)).toHaveCount(1)
        await expect(mark(page, p.id, 1)).toHaveAttribute('data-highlight', /^(|true)$/)

        // 3. Pressing row 3 (no mark) moves nothing.
        const vpAtFar = ctxAfterFar.viewport
        await row3.getByText('Changes the words of “Old draft” (D7)').click()
        await page.waitForTimeout(250)
        expect((await readLiveContext(vault)).viewport).toEqual(vpAtFar)
        expect((await readLiveContext(vault)).selectedIds).toEqual([])

        // 4. Enter on focused row 2 brings X9 (now off screen) back into view and highlights mark 2.
        await row2.focus()
        await expect(row2).toBeFocused()
        await page.keyboard.press('Enter')
        await expect.poll(async () => (await readLiveContext(vault)).visibleIds).toContain('tx-loose')
        expect((await readLiveContext(vault)).selectedIds).toEqual([])
        await expect(highlightedMarks(page)).toHaveCount(1)
        await expect(mark(page, p.id, 2)).toHaveAttribute('data-highlight', /^(|true)$/)

        // 5. Space on focused row 1 brings W7 (now off screen) back into view and highlights mark 1.
        await row1.focus()
        await expect(row1).toBeFocused()
        await page.keyboard.press('Space')
        await expect.poll(async () => (await readLiveContext(vault)).visibleIds).toContain('tx-far')
        expect((await readLiveContext(vault)).selectedIds).toEqual([])
        await expect(highlightedMarks(page)).toHaveCount(1)
        await expect(mark(page, p.id, 1)).toHaveAttribute('data-highlight', /^(|true)$/)

        // 6. Closing the panel clears data-highlight.
        await proposalsButton(page, 3).click()
        await expect(proposalsPanel(page)).toHaveCount(0)
        await expect(highlightedMarks(page)).toHaveCount(0)

        // 7. Re-open: viewport is still at W7 (X9 is off screen). Pressing row 2's tick box or Reject button moves nothing and highlights nothing.
        await openPanel(page, 3)
        const vpBeforeTick = (await readLiveContext(vault)).viewport
        await rowTickBox(row2, 2).click()
        await expect(rowTickBox(row2, 2)).toBeChecked()
        await page.waitForTimeout(250)
        expect((await readLiveContext(vault)).viewport).toEqual(vpBeforeTick)
        await expect(highlightedMarks(page)).toHaveCount(0)

        await rowRejectButton(row2, 2).click()
        await expect(row2).toHaveCount(0)
        await page.waitForTimeout(250)
        expect((await readLiveContext(vault)).viewport).toEqual(vpBeforeTick)
        await expect(highlightedMarks(page)).toHaveCount(0)
      },
      { extraObjects: [farCard] },
    )
  })
})

// =================================================================================================
// T58: Button enabled/disabled states (out of date, mixed, all out of date, read-only, text edit)
// =================================================================================================

test.describe('T58: button states and text editing', () => {
  test('T58: Accept off on out-of-date rows and all-out-of-date proposals, on for mixed, Reject stays on; off buttons ignore presses', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      // Proposal A will be mixed (row 1 out of date, row 2 pending).
      const pMixed = await fileProposal(vault, page, {
        reason: 'Mixed proposal',
        changes: [
          { kind: 'move', items: ['X9'], place: { in: 'F4' } },
          { kind: 'add-text', words: 'Still valid card', place: { in: 'F4' } },
        ],
      })
      // Proposal B will be all out of date.
      const pAllStale = await fileProposal(vault, page, {
        reason: 'All out of date proposal',
        changes: [{ kind: 'resize', item: 'R4', width: 320 }],
      })

      // Drag X9 and R4 so pMixed row 1 and pAllStale row 1 go out of date.
      const loose = await cardBox(page, 'tx-loose')
      await drag(page, { x: loose.x + 20, y: loose.y + 12 }, { x: loose.x + 55, y: loose.y + 12 })
      const res = await cardBox(page, 'tx-resize')
      await drag(page, { x: res.x + 20, y: res.y + 12 }, { x: res.x + 55, y: res.y + 12 })
      await expect(mark(page, pMixed.id, 1)).toHaveAttribute('data-state', 'out-of-date')
      await expect(mark(page, pAllStale.id, 1)).toHaveAttribute('data-state', 'out-of-date')

      await openPanel(page, 3)

      // Mixed proposal: row 1 Accept off, Reject on; row 2 both on; Accept all & Reject all on.
      const mixedBlock = proposalBlock(page, pMixed.id)
      const mixedRow1 = proposalRow(page, pMixed.id, 1)
      const mixedRow2 = proposalRow(page, pMixed.id, 2)
      await expectButtonOff(rowAcceptButton(mixedRow1, 1))
      await expectButtonOn(rowRejectButton(mixedRow1, 1))
      await expectButtonOn(rowAcceptButton(mixedRow2, 2))
      await expectButtonOn(rowRejectButton(mixedRow2, 2))
      await expectButtonOn(mixedBlock.getByRole('button', { name: 'Accept all', exact: true }))
      await expectButtonOn(mixedBlock.getByRole('button', { name: 'Reject all', exact: true }))

      // Force-pressing the off Accept change 1 button does nothing.
      await rowAcceptButton(mixedRow1, 1).click({ force: true })
      await expect(mixedRow1).toBeVisible()
      expect(readProposalOnDisk(vault.folder, pMixed.id)?.items[0]?.outcome).toBeUndefined()

      // Tick only the out-of-date row: Accept ticked is off, Reject ticked is on.
      await rowTickBox(mixedRow1, 1).click()
      await expectButtonOff(mixedBlock.getByRole('button', { name: 'Accept ticked', exact: true }))
      await expectButtonOn(mixedBlock.getByRole('button', { name: 'Reject ticked', exact: true }))

      // Also tick the pending row: both Accept ticked and Reject ticked are on.
      await rowTickBox(mixedRow2, 2).click()
      await expectButtonOn(mixedBlock.getByRole('button', { name: 'Accept ticked', exact: true }))
      await expectButtonOn(mixedBlock.getByRole('button', { name: 'Reject ticked', exact: true }))

      // All-out-of-date proposal: row 1 Accept off, Reject on; Accept all off, Reject all on.
      const staleBlock = proposalBlock(page, pAllStale.id)
      const staleRow1 = proposalRow(page, pAllStale.id, 1)
      await expectButtonOff(rowAcceptButton(staleRow1, 1))
      await expectButtonOn(rowRejectButton(staleRow1, 1))
      const staleAcceptAll = staleBlock.getByRole('button', { name: 'Accept all', exact: true })
      await expectButtonOff(staleAcceptAll)
      await expectButtonOn(staleBlock.getByRole('button', { name: 'Reject all', exact: true }))
      await staleAcceptAll.click({ force: true })
      await expect(staleRow1).toBeVisible()
    })
  })

  test('T58: on a read-only board every Accept and Reject button is off and pressing changes nothing', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, context, page: tab1 }) => {
      const p = await fileProposal(vault, tab1, {
        reason: 'Pending before read-only',
        changes: [
          { kind: 'add-text', words: 'Read-only card one', place: { in: 'F4' } },
          { kind: 'add-text', words: 'Read-only card two', place: { in: 'F3' } },
        ],
      })

      // Open a second tab on the same board, edit & save there, then edit in tab1 to turn tab1 read-only.
      const tab2 = await context.newPage()
      await quickBoardSaves({ page: tab2 }, test.info())
      await openBoardAddress(tab2, vault)
      await expect(tab2.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(tab2.locator('.scene-layer [data-id="tx-delete"]')).toBeVisible()
      const del2 = await cardBox(tab2, 'tx-delete')
      await drag(tab2, { x: del2.x + 20, y: del2.y + 12 }, { x: del2.x + 40, y: del2.y + 12 })
      await waitVaultSaved(tab2, vault.folderName)
      await tab2.close()

      const res1 = await cardBox(tab1, 'tx-resize')
      await drag(tab1, { x: res1.x + 20, y: res1.y + 12 }, { x: res1.x + 40, y: res1.y + 12 })
      await expect(tab1.getByTestId('readonly-banner')).toBeVisible({ timeout: APP_READY_MS })

      await openPanel(tab1, 2)
      const block = proposalBlock(tab1, p.id)
      const row1 = proposalRow(tab1, p.id, 1)
      await expectButtonOff(rowAcceptButton(row1, 1))
      await expectButtonOff(rowRejectButton(row1, 1))
      await expectButtonOff(block.getByRole('button', { name: 'Accept all', exact: true }))
      await expectButtonOff(block.getByRole('button', { name: 'Reject all', exact: true }))

      // Force-clicking off buttons changes nothing.
      await rowAcceptButton(row1, 1).click({ force: true })
      await rowRejectButton(row1, 1).click({ force: true })
      await expect(row1).toBeVisible()
      await expect(tab1.locator('.scene-layer')).not.toContainText('Read-only card one')
      expect(readProposalOnDisk(vault.folder, p.id)?.items[0]?.outcome).toBeUndefined()
    })
  })

  test('T58, A22, T34: Accept finishes a text being edited, while Reject leaves it open', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Two cards during text edit',
        changes: [
          { kind: 'add-text', words: 'Accepted ends edit', place: { in: 'F3' } },
          { kind: 'add-text', words: 'Rejected keeps edit', place: { in: 'F3' } },
        ],
      })

      await openPanel(page, 2)

      // Start editing tx-notes.
      const notes = await cardBox(page, 'tx-notes')
      await page.mouse.dblclick(notes.x + 30, notes.y + 14)
      const editorEl = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
      await expect(editorEl).toBeVisible()
      await expect(editorEl).toBeFocused()

      // Reject row 2: row 2 leaves, text edit stays open.
      await rowRejectButton(proposalRow(page, p.id, 2), 2).click()
      await expect(proposalRow(page, p.id, 2)).toHaveCount(0)
      await expect(editorEl).toBeVisible()

      // Accept row 1: text edit finishes, row 1 lands on the canvas.
      await rowAcceptButton(proposalRow(page, p.id, 1), 1).click()
      await expect(editorEl).toHaveCount(0)
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(page.locator('.scene-layer')).toContainText('Accepted ends edit')
    })
  })
})

// =================================================================================================
// A21, A41, T61: Undo granularity, tick boxes, Accept/Reject ticked, Space, no view/selection change
// =================================================================================================

test.describe('A21, A41, T61: undo steps and tick boxes', () => {
  test('A21: one Accept is one undo step, three ticked accepted are one step, three accepted one by one are three steps', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Seven cards for undo granularity',
        changes: [
          { kind: 'add-text', words: 'Single step card' },
          { kind: 'add-text', words: 'Batch card A' },
          { kind: 'add-text', words: 'Batch card B' },
          { kind: 'add-text', words: 'Batch card C' },
          { kind: 'add-text', words: 'One-by-one 1' },
          { kind: 'add-text', words: 'One-by-one 2' },
          { kind: 'add-text', words: 'One-by-one 3' },
        ],
      })

      await openPanel(page, 7)
      const block = proposalBlock(page, p.id)

      // 1. Single row Accept -> 1 Undo removes it.
      await rowAcceptButton(proposalRow(page, p.id, 1), 1).click()
      await expect(page.locator('.scene-layer')).toContainText('Single step card')
      await undoButton(page).click()
      await expect(page.locator('.scene-layer')).not.toContainText('Single step card')
      await expect(undoButton(page)).toBeDisabled()

      // 2. Three ticked rows -> Accept ticked -> 1 Undo removes all three.
      for (const n of [2, 3, 4]) await rowTickBox(proposalRow(page, p.id, n), n).click()
      await block.getByRole('button', { name: 'Accept ticked', exact: true }).click()
      await expect(page.locator('.scene-layer')).toContainText('Batch card A')
      await expect(page.locator('.scene-layer')).toContainText('Batch card B')
      await expect(page.locator('.scene-layer')).toContainText('Batch card C')

      await undoButton(page).click()
      await expect(page.locator('.scene-layer')).not.toContainText('Batch card A')
      await expect(page.locator('.scene-layer')).not.toContainText('Batch card B')
      await expect(page.locator('.scene-layer')).not.toContainText('Batch card C')
      await expect(undoButton(page)).toBeDisabled()

      // 3. Three accepted one by one -> 3 Undos remove them one at a time.
      for (const n of [5, 6, 7]) {
        await rowAcceptButton(proposalRow(page, p.id, n), n).click()
      }
      await expect(page.locator('.scene-layer')).toContainText('One-by-one 1')
      await expect(page.locator('.scene-layer')).toContainText('One-by-one 2')
      await expect(page.locator('.scene-layer')).toContainText('One-by-one 3')

      await undoButton(page).click()
      await expect(page.locator('.scene-layer')).not.toContainText('One-by-one 3')
      await expect(page.locator('.scene-layer')).toContainText('One-by-one 2')

      await undoButton(page).click()
      await expect(page.locator('.scene-layer')).not.toContainText('One-by-one 2')
      await expect(page.locator('.scene-layer')).toContainText('One-by-one 1')

      await undoButton(page).click()
      await expect(page.locator('.scene-layer')).not.toContainText('One-by-one 1')
      await expect(undoButton(page)).toBeDisabled()
    })
  })

  test('A41, T61: Accept/Reject ticked labels and scope, stale ticked row skipped on Accept and rejected on Reject, Space ticks without moving selection/view, ticks clear on close and row removal', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Tick box behaviour',
        changes: [
          { kind: 'move', items: ['X9'], place: { in: 'F4' } },
          { kind: 'add-text', words: 'Ticked accept card' },
          { kind: 'add-text', words: 'Ticked reject card' },
          { kind: 'add-text', words: 'Unticked card A' },
          { kind: 'add-text', words: 'Unticked card B' },
        ],
      })

      // Make row 1 out of date.
      const loose = await cardBox(page, 'tx-loose')
      await drag(page, { x: loose.x + 20, y: loose.y + 12 }, { x: loose.x + 55, y: loose.y + 12 })
      await expect(mark(page, p.id, 1)).toHaveAttribute('data-state', 'out-of-date')

      // Select tx-notes so we can verify ticking does not move selection or viewport.
      const notes = await cardBox(page, 'tx-notes')
      await page.mouse.click(notes.x + 20, notes.y + 12)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
      const vpBefore = (await readLiveContext(vault)).viewport

      await openPanel(page, 5)
      const block = proposalBlock(page, p.id)

      // Initially nothing ticked -> buttons read Accept all / Reject all.
      await expect(block.getByRole('button', { name: 'Accept all', exact: true })).toBeVisible()
      await expect(block.getByRole('button', { name: 'Reject all', exact: true })).toBeVisible()

      // Space on focused tick box ticks row 2 without changing selection or viewport; buttons switch to Accept/Reject ticked.
      const tick2 = rowTickBox(proposalRow(page, p.id, 2), 2)
      await tick2.focus()
      await expect(tick2).toBeFocused()
      await page.keyboard.press('Space')
      await expect(tick2).toBeChecked()
      await expect(block.getByRole('button', { name: 'Accept ticked', exact: true })).toBeVisible()
      await expect(block.getByRole('button', { name: 'Reject ticked', exact: true })).toBeVisible()
      await page.waitForTimeout(250)
      expect((await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
      expect((await readLiveContext(vault)).viewport).toEqual(vpBefore)

      // Tick out-of-date row 1 as well, then Accept ticked: row 2 applies, row 1 is skipped and stays, rows 3-5 stay.
      const tick1 = rowTickBox(proposalRow(page, p.id, 1), 1)
      await tick1.click()
      await block.getByRole('button', { name: 'Accept ticked', exact: true }).click()
      await expect(proposalRow(page, p.id, 2)).toHaveCount(0)
      await expect(page.locator('.scene-layer')).toContainText('Ticked accept card')
      await expect(proposalRow(page, p.id, 1)).toBeVisible()
      await expect(proposalRow(page, p.id, 3)).toBeVisible()
      await expect(proposalRow(page, p.id, 4)).toBeVisible()
      await expect(proposalRow(page, p.id, 5)).toBeVisible()

      // Ensure row 1 (out of date) and row 3 are ticked, then Reject ticked: BOTH leave, rows 4-5 stay.
      if (!(await tick1.isChecked())) await tick1.click()
      await rowTickBox(proposalRow(page, p.id, 3), 3).click()
      await block.getByRole('button', { name: 'Reject ticked', exact: true }).click()
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(proposalRow(page, p.id, 3)).toHaveCount(0)
      await expect(proposalRow(page, p.id, 4)).toBeVisible()
      await expect(proposalRow(page, p.id, 5)).toBeVisible()
      await expect(block.getByRole('button', { name: 'Accept all', exact: true })).toBeVisible()

      // Closing and reopening the panel clears ticks.
      const tick4 = rowTickBox(proposalRow(page, p.id, 4), 4)
      await tick4.click()
      await expect(tick4).toBeChecked()
      await expect(block.getByRole('button', { name: 'Accept ticked', exact: true })).toBeVisible()
      await proposalsButton(page, 2).click()
      await expect(proposalsPanel(page)).toHaveCount(0)
      await openPanel(page, 2)
      await expect(rowTickBox(proposalRow(page, p.id, 4), 4)).not.toBeChecked()
      await expect(block.getByRole('button', { name: 'Accept all', exact: true })).toBeVisible()

      // A tick leaves with its row: tick row 4, reject row 4 -> row 5 remains unticked and buttons revert to Accept/Reject all.
      await rowTickBox(proposalRow(page, p.id, 4), 4).click()
      await expect(block.getByRole('button', { name: 'Accept ticked', exact: true })).toBeVisible()
      await rowRejectButton(proposalRow(page, p.id, 4), 4).click()
      await expect(proposalRow(page, p.id, 4)).toHaveCount(0)
      await expect(rowTickBox(proposalRow(page, p.id, 5), 5)).not.toBeChecked()
      await expect(block.getByRole('button', { name: 'Accept all', exact: true })).toBeVisible()
    })
  })
})

// =================================================================================================
// Accept and Reject through the page, end to end (disk files, bytes, reload)
// =================================================================================================

test.describe('A21, A27, T3: Accept and Reject through the page, end to end', () => {
  test('A21, A27, T3: Accept saves board and records made id, Reject leaves board bytes unchanged and records rejected, decided rows stay gone after reload', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'End-to-end save and outcome check',
        changes: [
          { kind: 'add-text', words: 'Persisted accepted card', place: { below: 'X9' } },
          { kind: 'add-text', words: 'Persisted rejected card' },
          { kind: 'add-text', words: 'Still waiting after reload' },
        ],
      })

      await openPanel(page, 3)

      // Accept row 1 via the page button.
      await rowAcceptButton(proposalRow(page, p.id, 1), 1).click()
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(mark(page, p.id, 1)).toHaveCount(0)
      await waitVaultSaved(page, vault.folderName)

      const boardAfterAccept = readVaultBoard(vault.folder)!
      const created = boardAfterAccept.parsed.board.objects.find(
        (o) => o.type === 'text' && o.text.includes('Persisted accepted card'),
      )
      expect(created).toBeDefined()
      await expect.poll(() => readProposalOnDisk(vault.folder, p.id)?.items[0]?.outcome?.state).toBe('accepted')
      expect(readProposalOnDisk(vault.folder, p.id)?.items[0]?.outcome?.made).toBe(created!.id)

      // Reject row 2 via the page button: board bytes stay identical, proposal file records rejected.
      await waitAutosaveQuiet(page, test.info())
      const boardBytesBeforeReject = readVaultBoard(vault.folder)!.bytes
      await rowRejectButton(proposalRow(page, p.id, 2), 2).click()
      await expect(proposalRow(page, p.id, 2)).toHaveCount(0)
      await expect(mark(page, p.id, 2)).toHaveCount(0)
      await expect.poll(() => readProposalOnDisk(vault.folder, p.id)?.items[1]?.outcome?.state).toBe('rejected')
      await waitAutosaveQuiet(page, test.info())
      expect(readVaultBoard(vault.folder)!.bytes.equals(boardBytesBeforeReject)).toBe(true)

      // Reload: only row 3 waits in the panel and on the canvas.
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(mark(page, p.id, 3)).toBeVisible()
      await expect(mark(page, p.id, 1)).toHaveCount(0)
      await expect(mark(page, p.id, 2)).toHaveCount(0)

      await openPanel(page, 1)
      await expect(proposalRow(page, p.id, 3)).toBeVisible()
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(proposalRow(page, p.id, 2)).toHaveCount(0)
    })
  })
})

// =================================================================================================
// T59: A row Accept could not apply stays with its sentence until the list next changes
// =================================================================================================

test.describe('T59: row that Accept could not apply', () => {
  test('T59: target edited in the tab before pressing Accept keeps the row with its sentence under it', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Reword notes while user edits',
        changes: [
          { kind: 'words', item: 'GQ', words: 'Agent proposed rewrite' },
          { kind: 'add-text', words: 'Companion card' },
        ],
      })

      await openPanel(page, 2)

      // Edit tx-notes in the tab without ending the edit: T32 keeps row 1 pending in the panel while typing.
      const notes = await cardBox(page, 'tx-notes')
      await page.mouse.dblclick(notes.x + 30, notes.y + 14)
      const editorEl = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
      await expect(editorEl).toBeVisible()
      await page.keyboard.type(' (owner edit)')

      // Press Accept change 1: Accept finishes the edit first, sees GQ changed, cannot apply row 1, and shows the sentence under it.
      const row1 = proposalRow(page, p.id, 1)
      await expectButtonOn(rowAcceptButton(row1, 1))
      await rowAcceptButton(row1, 1).click()

      await expect(editorEl).toHaveCount(0)
      await expect(row1).toBeVisible()
      await expect(row1).toContainText('“Pressing notes” (GQ) was edited since.')
      await expect(page.locator('.scene-layer [data-id="tx-notes"]')).toContainText('(owner edit)')
      await expect(page.locator('.scene-layer [data-id="tx-notes"]')).not.toContainText('Agent proposed rewrite')
    })
  })

  test('T59, T39: missing image file shows its not-applied sentence under the row until the list next changes', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const imgId = 'propimg7d59'
      const uploadedFile = await uploadAgentImage(vault, imgId, 'vanished.png', pngBuffer(200, 140, 4))
      const p = await fileProposal(vault, page, {
        reason: 'Add image whose file goes missing',
        changes: [
          { kind: 'add-image', file: 'vanished.png', place: { in: 'F3' } },
          { kind: 'add-text', words: 'Second row to trigger list change' },
        ],
        images: { 'vanished.png': { asset: imgId, width: 200, height: 140 } },
      })

      // Remove the asset file on disk and reload so the tab cannot fetch it (T39: drawn as outline, still pending).
      fs.unlinkSync(path.join(vault.folder, 'assets', uploadedFile))
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(mark(page, p.id, 1)).toBeVisible()
      await expect(mark(page, p.id, 2)).toBeVisible()

      await openPanel(page, 2)
      const row1 = proposalRow(page, p.id, 1)
      await expect(row1).not.toContainText('The image’s file is gone.')

      // Press Accept change 1: cannot apply -> row stays with T39's sentence under it.
      await rowAcceptButton(row1, 1).click()
      await expect(row1).toBeVisible()
      await expect(row1).toContainText('The image’s file is gone.')

      // Reject row 2 -> the list changes -> the transient not-applied sentence clears from row 1.
      await rowRejectButton(proposalRow(page, p.id, 2), 2).click()
      await expect(proposalRow(page, p.id, 2)).toHaveCount(0)
      await expect(row1).toBeVisible()
      await expect(row1).not.toContainText('The image’s file is gone.')
    })
  })
})

// =================================================================================================
// T60, T38: Show on canvas switch
// =================================================================================================

test.describe('T60, T38: Show on canvas switch', () => {
  test('T60, T38: on at first, off removes every mark while leaving rows, board and history untouched, on brings marks back', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      await waitAutosaveQuiet(page, test.info())
      const boardBytesBefore = readVaultBoard(vault.folder)!.bytes
      const historyBefore = snapshotVaultHistory(vault.folder)

      const p = await fileProposal(vault, page, {
        reason: 'Toggle visibility check',
        changes: [
          { kind: 'add-text', words: 'Visible ghost card', place: { below: 'X9' } },
          { kind: 'words', item: 'GQ', words: 'Reworded notes' },
        ],
      })

      await openPanel(page, 2)
      const toggle = showOnCanvasSwitch(page)
      await expect(toggle).toBeVisible()
      await expect(toggle).toBeChecked()

      // Switch off: marks vanish, rows stay in panel, board/history/undo untouched.
      await toggle.click()
      await expect(toggle).not.toBeChecked()
      await expect(page.locator('.pending-layer [data-proposal]')).toHaveCount(0)
      await expect(proposalRow(page, p.id, 1)).toBeVisible()
      await expect(proposalRow(page, p.id, 2)).toBeVisible()
      await expect(undoButton(page)).toBeDisabled()
      await waitAutosaveQuiet(page, test.info())
      expect(readVaultBoard(vault.folder)!.bytes.equals(boardBytesBefore)).toBe(true)
      expect(snapshotVaultHistory(vault.folder)).toBe(historyBefore)

      // Switch back on: marks return.
      await toggle.click()
      await expect(toggle).toBeChecked()
      await expect(mark(page, p.id, 1)).toBeVisible()
      await expect(mark(page, p.id, 2)).toBeVisible()
    })
  })
})

// =================================================================================================
// T62: Focus never stolen on arrival; keyboard decision moves focus to next, previous, then panel
// =================================================================================================

test.describe('T62: focus management', () => {
  test('T62, A38: arriving proposals move no focus and no selection while a card is selected or text is edited, with panel closed and open', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      // 1. Panel closed + card selected: arrival keeps focus and selection.
      const notes = await cardBox(page, 'tx-notes')
      await page.mouse.click(notes.x + 20, notes.y + 12)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
      await boardsButton(page).focus()
      await expect(boardsButton(page)).toBeFocused()

      const p1 = await fileProposal(vault, page, {
        reason: 'Arrival while closed and selected',
        changes: [{ kind: 'add-text', words: 'Quiet card 1' }],
      })
      await expect(proposalsButton(page, 1)).toBeVisible()
      await expect(boardsButton(page)).toBeFocused()
      expect((await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])

      // 2. Panel closed + text edited: arrival keeps focus in ProseMirror and selection intact.
      await page.mouse.dblclick(notes.x + 30, notes.y + 14)
      const editorEl = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
      await expect(editorEl).toBeVisible()
      await expect(editorEl).toBeFocused()

      const p2 = await sendProposal(vault, {
        reason: 'Arrival while closed and editing',
        changes: [{ kind: 'add-text', words: 'Quiet card 2' }],
      })
      await page.waitForTimeout(400)
      await expect(editorEl).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(editorEl).toHaveCount(0)
      await expect(mark(page, p2.id, 1)).toBeVisible()
      await expect(proposalsButton(page, 2)).toBeVisible()

      // 3. Panel open + card selected: arrival keeps focus on Show on canvas and selection on tx-loose.
      await openPanel(page, 2)
      const loose = await cardBox(page, 'tx-loose')
      await page.mouse.click(loose.x + 20, loose.y + 12)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['tx-loose'])
      await showOnCanvasSwitch(page).focus()
      await expect(showOnCanvasSwitch(page)).toBeFocused()

      const p3 = await fileProposal(vault, page, {
        reason: 'Arrival while open and selected',
        changes: [{ kind: 'add-text', words: 'Quiet card 3' }],
      })
      await expect(proposalRow(page, p3.id, 1)).toBeVisible()
      await expect(showOnCanvasSwitch(page)).toBeFocused()
      expect((await readLiveContext(vault)).selectedIds).toEqual(['tx-loose'])

      // 4. Panel open + text edited: arrival keeps focus in ProseMirror while typing.
      await page.mouse.dblclick(notes.x + 30, notes.y + 14)
      await expect(editorEl).toBeVisible()
      await expect(editorEl).toBeFocused()

      const p4 = await sendProposal(vault, {
        reason: 'Arrival while open and editing',
        changes: [{ kind: 'add-text', words: 'Quiet card 4' }],
      })
      await page.waitForTimeout(400)
      await expect(editorEl).toBeFocused()
      await page.keyboard.type(' still typing')
      await page.keyboard.press('Escape')
      await expect(editorEl).toHaveCount(0)
      await expect(proposalRow(page, p4.id, 1)).toBeVisible()
      await expect(page.locator('.scene-layer [data-id="tx-notes"]')).toContainText('still typing')
      // Sanity: p1 is still in the panel too.
      await expect(proposalRow(page, p1.id, 1)).toBeVisible()
    })
  })

  test('T62: deciding a row with the keyboard moves focus to the same control of next row, previous when last, and panel when empty', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Three rows for keyboard focus progression',
        changes: [
          { kind: 'add-text', words: 'Focus row 1' },
          { kind: 'add-text', words: 'Focus row 2' },
          { kind: 'add-text', words: 'Focus row 3' },
        ],
      })

      const panel = await openPanel(page, 3)

      // 1. Decide row 1 via Reject with Enter -> focus goes to Reject of next row (row 2).
      const reject1 = rowRejectButton(proposalRow(page, p.id, 1), 1)
      await reject1.focus()
      await expect(reject1).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(rowRejectButton(proposalRow(page, p.id, 2), 2)).toBeFocused()

      // 2. Decide last row (row 3) via Accept with Enter -> focus goes to Accept of the row before (row 2).
      const accept3 = rowAcceptButton(proposalRow(page, p.id, 3), 3)
      await accept3.focus()
      await expect(accept3).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(proposalRow(page, p.id, 3)).toHaveCount(0)
      await expect(rowAcceptButton(proposalRow(page, p.id, 2), 2)).toBeFocused()

      // 3. Decide the last remaining row (row 2) with Enter -> list is empty -> focus goes to the panel itself.
      await page.keyboard.press('Enter')
      await expect(proposalRow(page, p.id, 2)).toHaveCount(0)
      await expect(panel).toContainText('Nothing waiting.')
      await expect(panel).toBeFocused()
    })
  })
})

// =================================================================================================
// T63, A40: Boards button dot and counts in Boards menu (and Boards list)
// =================================================================================================

test.describe('T63, A40: other boards dot and counts', () => {
  test('T63, A40: dot off at first and for own board, turns on live for another board, shows singular and plural in Boards menu, turns off live when decided in a second page', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(
      browser,
      async ({ vault, context, page: tab1 }) => {
        // Nothing waiting anywhere -> dot off.
        await expect(boardsButton(tab1)).toBeVisible()
        await expect(boardsDot(tab1)).toHaveCount(0)

        // Proposal on THIS board does not light the Boards dot (mark confirms the tab received it).
        await fileProposal(vault, tab1, {
          reason: 'Own board proposal',
          changes: [{ kind: 'add-text', words: 'Own board note' }],
        })
        await expect(boardsDot(tab1)).toHaveCount(0)

        // Proposal on ANOTHER board lights the dot without reloading tab1.
        const pB1 = await sendProposal(
          vault,
          { reason: 'Other board proposal 1', changes: [{ kind: 'add-text', words: 'Poster note 1' }] },
          { boardFile: SECOND_BOARD_FILE },
        )
        await expect(boardsDot(tab1)).toBeVisible()
        await expect(proposalsButton(tab1, 1)).toBeVisible()

        // Boards menu shows singular "1 proposal waiting" for Tour posters.
        await boardsButton(tab1).click()
        const menu1 = boardsMenu(tab1)
        await expect(menu1).toBeVisible()
        const tourItem1 = menu1.getByRole('menuitem', { name: 'Tour posters', exact: true })
        await expect(waitingBadge(tourItem1, 1)).toBeVisible()
        await expect(waitingBadge(tourItem1, 1)).toContainText('1')
        await tab1.keyboard.press('Escape')
        await expect(menu1).toHaveCount(0)

        // Two more proposals on Tour posters -> Boards menu shows plural "3 proposals waiting".
        const pB2 = await sendProposal(
          vault,
          { reason: 'Other board proposal 2', changes: [{ kind: 'add-text', words: 'Poster note 2' }] },
          { boardFile: SECOND_BOARD_FILE },
        )
        const pB3 = await sendProposal(
          vault,
          { reason: 'Other board proposal 3', changes: [{ kind: 'add-text', words: 'Poster note 3' }] },
          { boardFile: SECOND_BOARD_FILE },
        )
        await boardsButton(tab1).click()
        const menu3 = boardsMenu(tab1)
        await expect(menu3).toBeVisible()
        const tourItem3 = menu3.getByRole('menuitem', { name: 'Tour posters', exact: true })
        await expect(waitingBadge(tourItem3, 3)).toBeVisible()
        await expect(waitingBadge(tourItem3, 3)).toContainText('3')
        await tab1.keyboard.press('Escape')
        await expect(menu3).toHaveCount(0)

        // Open Tour posters in a second page and decide all three proposals through its panel.
        const tab2 = await context.newPage()
        await quickBoardSaves({ page: tab2 }, test.info())
        await tab2.goto(`${vault.url}/b/${encodeURIComponent('Tour posters')}`)
        await expect(tab2.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
        await expect(mark(tab2, pB1.id, 1)).toBeVisible()
        await expect(mark(tab2, pB2.id, 1)).toBeVisible()
        await expect(mark(tab2, pB3.id, 1)).toBeVisible()

        await openPanel(tab2, 3)
        for (const id of [pB1.id, pB2.id, pB3.id]) {
          await proposalBlock(tab2, id).getByRole('button', { name: 'Reject all', exact: true }).click()
          await expect(proposalBlock(tab2, id)).toHaveCount(0)
        }
        await tab2.close()

        // Without reloading tab1, the Boards dot turns off again.
        await expect(boardsDot(tab1)).toHaveCount(0)
      },
      { withSecondBoard: true },
    )
  })

  test('T63, A40: Boards list page (/boards) shows singular and plural waiting counts beside the board name', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(
      browser,
      async ({ vault, page }) => {
        // Prove setup: send a proposal to the second board and verify the list page renders Tour posters.
        await sendProposal(
          vault,
          { reason: 'List count 1', changes: [{ kind: 'add-text', words: 'Poster item 1' }] },
          { boardFile: SECOND_BOARD_FILE },
        )
        await page.goto(`${vault.url}/boards`)
        const tourRow = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Tour posters', exact: true }) })
        await expect(tourRow).toBeVisible({ timeout: APP_READY_MS })
        await expect(waitingBadge(tourRow, 1)).toBeVisible()
        await expect(waitingBadge(tourRow, 1)).toContainText('1')

        // Two more proposals on Tour posters -> reload /boards -> plural count.
        await sendProposal(
          vault,
          { reason: 'List count 2', changes: [{ kind: 'add-text', words: 'Poster item 2' }] },
          { boardFile: SECOND_BOARD_FILE },
        )
        await sendProposal(
          vault,
          { reason: 'List count 3', changes: [{ kind: 'add-text', words: 'Poster item 3' }] },
          { boardFile: SECOND_BOARD_FILE },
        )
        await page.reload()
        await expect(tourRow).toBeVisible({ timeout: APP_READY_MS })
        await expect(waitingBadge(tourRow, 3)).toBeVisible()
        await expect(waitingBadge(tourRow, 3)).toContainText('3')
      },
      { withSecondBoard: true },
    )
  })
})

// =================================================================================================
// T64: Nothing in panel state is stored across reload
// =================================================================================================

test.describe('T64: session-only state across reload', () => {
  test('T64: after reload the panel is closed, nothing is ticked, nothing is highlighted, and marks are shown', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Transient panel state check',
        changes: [
          { kind: 'words', item: 'X9', words: 'Gatefold revised' },
          { kind: 'words', item: 'GQ', words: 'Notes revised' },
        ],
      })

      // Open panel, highlight row 1, tick row 1, and hide marks on canvas.
      await openPanel(page, 2)
      const row1 = proposalRow(page, p.id, 1)
      await row1.getByText('Changes the words of “Gatefold stock” (X9)').click()
      await expect(mark(page, p.id, 1)).toHaveAttribute('data-highlight', /^(|true)$/)
      await rowTickBox(row1, 1).click()
      await expect(rowTickBox(row1, 1)).toBeChecked()
      await showOnCanvasSwitch(page).click()
      await expect(page.locator('.pending-layer [data-proposal]')).toHaveCount(0)

      // Reload the page.
      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })

      // Panel is closed, marks are shown again, nothing is highlighted.
      await expect(proposalsPanel(page)).toHaveCount(0)
      await expect(mark(page, p.id, 1)).toBeVisible()
      await expect(mark(page, p.id, 2)).toBeVisible()
      await expect(highlightedMarks(page)).toHaveCount(0)

      // Opening the panel confirms Show on canvas is back on and nothing is ticked.
      await openPanel(page, 2)
      await expect(showOnCanvasSwitch(page)).toBeChecked()
      await expect(rowTickBox(proposalRow(page, p.id, 1), 1)).not.toBeChecked()
      await expect(rowTickBox(proposalRow(page, p.id, 2), 2)).not.toBeChecked()
      await expect(proposalBlock(page, p.id).getByRole('button', { name: 'Accept all', exact: true })).toBeVisible()
    })
  })
})

// =================================================================================================
// A39, T58: the buttons are off while the editor could not decide (here, an open crop)
// =================================================================================================

test.describe('A39, T58: buttons off mid-crop', () => {
  test('A39, T58: with a crop open every Accept and Reject is off and a press changes nothing; ending the crop turns them on', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Waiting through a crop',
        changes: [
          { kind: 'add-text', words: 'Crop wait one', place: { in: 'F4' } },
          { kind: 'add-text', words: 'Crop wait two', place: { in: 'F4' } },
        ],
      })
      await openPanel(page, 2)
      const block = proposalBlock(page, p.id)
      const row1 = proposalRow(page, p.id, 1)
      const buttons = [
        rowAcceptButton(row1, 1),
        rowRejectButton(row1, 1),
        block.getByRole('button', { name: 'Accept all', exact: true }),
        block.getByRole('button', { name: 'Reject all', exact: true }),
      ]
      for (const b of buttons) await expectButtonOn(b)

      // Select the picture from the layer list and open a crop on it.
      await page.locator('.layer-row', { hasText: 'cover.png' }).click()
      await page.getByRole('button', { name: 'Crop image', exact: true }).click()
      await expect(page.getByTestId('crop-help')).toBeVisible()

      for (const b of buttons) await expectButtonOff(b)
      for (const b of buttons) await b.click({ force: true })
      await page.waitForTimeout(400)
      await expect(page.getByTestId('crop-help')).toBeVisible()
      await expect(row1).toBeVisible()
      await expect(proposalRow(page, p.id, 2)).toBeVisible()
      await expect(page.locator('.scene-layer')).not.toContainText('Crop wait one')
      expect(readProposalOnDisk(vault.folder, p.id)?.items.every((i) => i.outcome === undefined)).toBe(true)

      // End the crop: the buttons are on again.
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('crop-help')).toHaveCount(0)
      for (const b of buttons) await expectButtonOn(b)
    })
  })
})

// =================================================================================================
// T65 (decision 9, A26): a row accepted together with another says so on its Accept button
// =================================================================================================

test.describe('T65: Accept with the frame, Accept with change N', () => {
  test('T65, A26: the button names what it brings along, accepts both as one undo step, and reads Accept once the needed row is decided', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Dependent rows',
        changes: [
          { kind: 'add-frame', title: 'Tour', width: 300, height: 200, place: { beside: 'F4' }, name: 'tour' },
          { kind: 'add-text', words: 'Tour card', place: { in: '#tour' } },
          { kind: 'add-text', words: 'Base card', name: 'base' },
          { kind: 'add-text', words: 'Under base', place: { below: '#base' } },
          { kind: 'add-frame', title: 'Left', width: 240, height: 160, name: 'left' },
          { kind: 'add-frame', title: 'Right', width: 240, height: 160, name: 'right' },
          { kind: 'add-wire', from: '#left', to: '#right' },
        ],
      })
      await openPanel(page, 7)
      const accept = (n: number, name: string) => proposalRow(page, p.id, n).getByRole('button', { name, exact: true })

      // Rows that need nothing read plain Accept.
      for (const n of [1, 3, 5, 6]) {
        await expect(accept(n, `Accept change ${n}`)).toHaveText('Accept')
      }
      // A text in a frame the proposal adds; a text below a text it adds; a wire between two frames it adds.
      await expect(accept(2, 'Accept change 2 with the frame')).toHaveText('Accept with the frame')
      await expect(accept(4, 'Accept change 4 with change 3')).toHaveText('Accept with change 3')
      await expect(accept(7, 'Accept change 7 with changes 5 and 6')).toHaveText('Accept with changes 5 and 6')
      // Reject is unchanged.
      for (const n of [2, 4, 7]) await expect(rowRejectButton(proposalRow(page, p.id, n), n)).toHaveText('Reject')

      // Pressing it lands both rows as one undo step and records both accepted.
      await accept(2, 'Accept change 2 with the frame').click()
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(proposalRow(page, p.id, 2)).toHaveCount(0)
      await expect(page.locator('.scene-layer')).toContainText('Tour card')
      await expect.poll(() => readProposalOnDisk(vault.folder, p.id)?.items.slice(0, 2).map((i) => i.outcome?.state)).toEqual(['accepted', 'accepted'])
      await expect(page.locator('.layer-row', { hasText: 'Tour' }).first()).toBeVisible()
      await undoButton(page).click()
      await expect(page.locator('.scene-layer')).not.toContainText('Tour card')
      await expect(page.locator('.layer-row', { hasText: /^Tour$/ })).toHaveCount(0)
      await expect(undoButton(page)).toBeDisabled()

      // Once the needed row is rejected, the dependent row reads Accept and falls back (A9).
      await rowRejectButton(proposalRow(page, p.id, 3), 3).click()
      await expect(proposalRow(page, p.id, 3)).toHaveCount(0)
      await expect(accept(4, 'Accept change 4')).toHaveText('Accept')
      await expect(proposalRow(page, p.id, 4)).toContainText('so this goes beside everything else.')
    })
  })

  test('T65, A26: after the frame row is rejected, the card proposed in it reads Accept and shows its fall-back sentence', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'A card in a new frame',
        changes: [
          { kind: 'add-frame', title: 'Gig', width: 300, height: 200, place: { beside: 'F4' }, name: 'gig' },
          { kind: 'add-text', words: 'Gig card', place: { in: '#gig' } },
        ],
      })
      await openPanel(page, 2)
      const row2 = proposalRow(page, p.id, 2)
      await expect(row2.getByRole('button', { name: 'Accept change 2 with the frame', exact: true })).toHaveText('Accept with the frame')
      await rowRejectButton(proposalRow(page, p.id, 1), 1).click()
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(rowAcceptButton(row2, 2)).toHaveText('Accept')
      await expect(row2).toContainText('so this goes beside everything else.')
      await rowAcceptButton(row2, 2).click()
      await expect(page.locator('.scene-layer')).toContainText('Gig card')
    })
  })
})

// =================================================================================================
// Keys: the panel behaves like every other panel (shortcuts reach the canvas; Space, Enter and Escape are its own)
// =================================================================================================

test.describe('Keys in the proposals panel', () => {
  test('Ctrl+Z undoes an Accept made with the mouse and Ctrl+Shift+Z redoes it, with no click between', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Undo by key',
        changes: [
          { kind: 'add-text', words: 'Undo by key one', place: { in: 'F4' } },
          { kind: 'add-text', words: 'Undo by key two', place: { in: 'F4' } },
        ],
      })
      await openPanel(page, 2)
      await showOnCanvasSwitch(page).focus() // the focus is in the panel, as after using it
      await rowAcceptButton(proposalRow(page, p.id, 1), 1).click()
      await expect(page.locator('.scene-layer')).toContainText('Undo by key one')
      await page.keyboard.press('Control+z')
      await expect(page.locator('.scene-layer')).not.toContainText('Undo by key one')
      await expect(undoButton(page)).toBeDisabled()
      await page.keyboard.press('Control+Shift+z')
      await expect(page.locator('.scene-layer')).toContainText('Undo by key one')
    })
  })

  test('Ctrl+Z undoes an Accept made with the keyboard, with the focus where T62 leaves it', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Undo after keyboard accept',
        changes: [
          { kind: 'add-text', words: 'Keyed card one', place: { in: 'F4' } },
          { kind: 'add-text', words: 'Keyed card two', place: { in: 'F4' } },
        ],
      })
      await openPanel(page, 2)
      await rowAcceptButton(proposalRow(page, p.id, 1), 1).focus()
      await page.keyboard.press('Enter')
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(rowAcceptButton(proposalRow(page, p.id, 2), 2)).toBeFocused()
      await expect(page.locator('.scene-layer')).toContainText('Keyed card one')
      await page.keyboard.press('Control+z')
      await expect(page.locator('.scene-layer')).not.toContainText('Keyed card one')
      await expect(undoButton(page)).toBeDisabled()
      await page.keyboard.press('Control+Shift+z')
      await expect(page.locator('.scene-layer')).toContainText('Keyed card one')
      // The undone row does not come back (decision 8), and the focus stayed in the panel.
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(rowAcceptButton(proposalRow(page, p.id, 2), 2)).toBeFocused()
    })
  })

  test('Space on a focused row holds no pan and changes no selection; Escape in the panel closes it and leaves the card selected', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Keys stay in the panel',
        changes: [{ kind: 'words', item: 'X9', words: 'Gatefold stock, 350gsm' }],
      })
      const notes = await cardBox(page, 'tx-notes')
      await page.mouse.click(notes.x + 20, notes.y + 12)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
      await openPanel(page, 1)
      const vpBefore = (await readLiveContext(vault)).viewport

      const row1 = proposalRow(page, p.id, 1)
      await row1.focus()
      await page.keyboard.down('Space')
      await page.waitForTimeout(150)
      await expect(page.locator('.workspace')).not.toHaveClass(/is-hand/)
      await page.keyboard.up('Space')
      await page.waitForTimeout(250)
      expect((await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
      expect((await readLiveContext(vault)).viewport).toEqual(vpBefore)

      // Space on a focused tick box ticks it and does nothing else.
      const tick = rowTickBox(row1, 1)
      await tick.focus()
      await page.keyboard.press('Space')
      await expect(tick).toBeChecked()
      await expect(page.locator('.workspace')).not.toHaveClass(/is-hand/)
      expect((await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])

      await page.keyboard.press('Escape')
      await expect(proposalsPanel(page)).toHaveCount(0)
      await page.waitForTimeout(250)
      expect((await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
    })
  })
})

// =================================================================================================
// T68: a decision button acts only on a press that began on it
// =================================================================================================

test.describe('T68: one press, one decision', () => {
  const threeCards = (reason: string): ProposalDraftRequest => ({
    reason,
    changes: [1, 2, 3].map((i) => ({ kind: 'add-text' as const, words: `Held card ${i}`, place: { in: 'F4' } })),
  })
  const outcomes = (vault: VaultProcess, id: string) => readProposalOnDisk(vault.folder, id)?.items.map((i) => i.outcome?.state ?? null)

  test('T68: Enter held on the first Accept through two repeats decides one row; the focus moves on (T62) and the repeats press nothing', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, threeCards('Enter held'))
      await openPanel(page, 3)
      const [row1, row2, row3] = [1, 2, 3].map((n) => proposalRow(page, p.id, n)) as [Locator, Locator, Locator]
      await rowAcceptButton(row1, 1).focus()
      await page.keyboard.down('Enter')
      await expect(row1).toHaveCount(0)
      await expect(rowAcceptButton(row2, 2)).toBeFocused()
      await page.keyboard.down('Enter') // a repeat: the key is still down
      await page.waitForTimeout(250)
      await page.keyboard.down('Enter')
      await page.waitForTimeout(250)
      await page.keyboard.up('Enter')
      await page.waitForTimeout(400)
      await expect(row2).toBeVisible()
      await expect(row3).toBeVisible()
      await expect(proposalsButton(page, 2)).toBeVisible()
      await expect(page.locator('.scene-layer')).toContainText('Held card 1')
      await expect(page.locator('.scene-layer')).not.toContainText('Held card 2')
      await expect.poll(() => outcomes(vault, p.id)).toEqual(['accepted', null, null])
    })
  })

  test('T68: Space held on Accept and released decides one row', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, threeCards('Space held'))
      await openPanel(page, 3)
      const [row1, row2, row3] = [1, 2, 3].map((n) => proposalRow(page, p.id, n)) as [Locator, Locator, Locator]
      await rowAcceptButton(row1, 1).focus()
      await page.keyboard.down('Space')
      await page.waitForTimeout(150)
      await page.keyboard.down('Space') // repeats
      await page.waitForTimeout(150)
      await page.keyboard.down('Space')
      await page.waitForTimeout(150)
      await page.keyboard.up('Space')
      await expect(row1).toHaveCount(0)
      await page.waitForTimeout(400)
      await expect(rowAcceptButton(row2, 2)).toBeFocused()
      await expect(row2).toBeVisible()
      await expect(row3).toBeVisible()
      await expect(proposalsButton(page, 2)).toBeVisible()
      await expect.poll(() => outcomes(vault, p.id)).toEqual(['accepted', null, null])
    })
  })

  test('T68: a double-click on Accept, with a row of the same height below, decides one row', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, threeCards('Double-click'))
      await openPanel(page, 3)
      const [row1, row2, row3] = [1, 2, 3].map((n) => proposalRow(page, p.id, n)) as [Locator, Locator, Locator]
      const b1 = (await rowAcceptButton(row1, 1).boundingBox())!
      expect((await row1.boundingBox())!.height).toBeCloseTo((await row2.boundingBox())!.height, 0)
      const at = { x: b1.x + b1.width / 2, y: b1.y + b1.height / 2 }
      await page.mouse.move(at.x, at.y)
      // The first click of the double-click decides row 1; the next row's Accept moves under the pointer.
      await page.mouse.down({ clickCount: 1 })
      await page.mouse.up({ clickCount: 1 })
      await expect(row1).toHaveCount(0)
      const b2 = (await rowAcceptButton(row2, 2).boundingBox())!
      expect(Math.abs(b2.x + b2.width / 2 - at.x)).toBeLessThan(2)
      expect(Math.abs(b2.y + b2.height / 2 - at.y)).toBeLessThan(2)
      // The second click of the double-click (detail 2) decides nothing.
      await page.mouse.down({ clickCount: 2 })
      await page.mouse.up({ clickCount: 2 })
      await page.waitForTimeout(400)
      await expect(row2).toBeVisible()
      await expect(row3).toBeVisible()
      await expect(proposalsButton(page, 2)).toBeVisible()
      await expect.poll(() => outcomes(vault, p.id)).toEqual(['accepted', null, null])
    })
  })

  test('T68: two separate clicks further apart than a double-click decide two rows', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, threeCards('Two clicks'))
      await openPanel(page, 3)
      const [row1, row2, row3] = [1, 2, 3].map((n) => proposalRow(page, p.id, n)) as [Locator, Locator, Locator]
      const b1 = (await rowAcceptButton(row1, 1).boundingBox())!
      const at = { x: b1.x + b1.width / 2, y: b1.y + b1.height / 2 }
      await page.mouse.click(at.x, at.y)
      await expect(row1).toHaveCount(0)
      await page.waitForTimeout(800)
      await page.mouse.click(at.x, at.y)
      await expect(row2).toHaveCount(0)
      await expect(row3).toBeVisible()
      await expect.poll(() => outcomes(vault, p.id)).toEqual(['accepted', 'accepted', null])
    })
  })
})

// =================================================================================================
// A39, T58: the buttons are off while a drag is held
// =================================================================================================

test.describe('A39, T58: buttons off during a held drag', () => {
  test('A39, T58: while a drag of a card is held every Accept and Reject is off; releasing it, or Escape, turns them on', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Waiting through a drag',
        changes: [
          { kind: 'add-text', words: 'Drag wait one', place: { in: 'F4' } },
          { kind: 'add-text', words: 'Drag wait two', place: { in: 'F4' } },
        ],
      })
      await openPanel(page, 2)
      const block = proposalBlock(page, p.id)
      const row1 = proposalRow(page, p.id, 1)
      const buttons = [
        rowAcceptButton(row1, 1),
        rowRejectButton(row1, 1),
        block.getByRole('button', { name: 'Accept all', exact: true }),
        block.getByRole('button', { name: 'Reject all', exact: true }),
      ]
      for (const b of buttons) await expectButtonOn(b)

      const loose = await cardBox(page, 'tx-loose')
      await drag(page, { x: loose.x + 20, y: loose.y + 12 }, { x: loose.x + 80, y: loose.y + 40 }, { hold: true })
      for (const b of buttons) await expectButtonOff(b)
      await page.mouse.up()
      for (const b of buttons) await expectButtonOn(b)

      const moved = await cardBox(page, 'tx-loose')
      await drag(page, { x: moved.x + 20, y: moved.y + 12 }, { x: moved.x + 80, y: moved.y + 40 }, { hold: true })
      for (const b of buttons) await expectButtonOff(b)
      await page.keyboard.press('Escape')
      for (const b of buttons) await expectButtonOn(b)
      await page.mouse.up()
      for (const b of buttons) await expectButtonOn(b)
    })
  })
})

// =================================================================================================
// T66: Copy and Cut are the panel's only while words in it are selected; Paste is never the panel's
// =================================================================================================

test.describe('clipboard', () => {
  test.describe.configure({ mode: 'serial' })

  test('words selected in a Proposed block are what a copy takes, with a card selected on the canvas', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, context, page }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      const p = await fileProposal(vault, page, {
        reason: 'Copy proposed words',
        changes: [{ kind: 'add-text', words: 'Copy these proposed words', place: { in: 'F4' } }],
      })
      const notes = await cardBox(page, 'tx-notes')
      await page.mouse.click(notes.x + 20, notes.y + 12)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
      await openPanel(page, 1)
      await page.evaluate(() => navigator.clipboard.writeText('nothing copied yet'))

      const words = proposalRow(page, p.id, 1).getByText('Copy these proposed words', { exact: true })
      await words.click({ clickCount: 3 })
      expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe('Copy these proposed words')
      await page.keyboard.press('Control+c')
      await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trim())).toBe('Copy these proposed words')
      expect((await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
    })
  })

  test('T66: after pressing a row and ticking it, a card selected on the canvas is what Copy takes and Paste adds a copy of it; words selected in the panel are still what Copy takes', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, context, page }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      const p = await fileProposal(vault, page, {
        reason: 'Copy after the panel',
        changes: [{ kind: 'add-text', words: 'Words proposed for copying', place: { in: 'F4' } }],
      })
      await openPanel(page, 1)
      const row1 = proposalRow(page, p.id, 1)
      await row1.getByText('Adds a text in “Notes” (F4)', { exact: true }).click()
      await rowTickBox(row1, 1).click()
      await expect(rowTickBox(row1, 1)).toBeChecked()

      const notes = await cardBox(page, 'tx-notes')
      await page.mouse.click(notes.x + 20, notes.y + 12)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).toEqual(['tx-notes'])
      await page.evaluate(() => navigator.clipboard.writeText('nothing copied yet'))
      await page.keyboard.press('Control+c')
      await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trim())).toBe('Pressing notes')

      const copies = page.locator('.scene-layer [data-id]').filter({ hasText: 'Pressing notes' })
      await expect(copies).toHaveCount(1)
      await page.keyboard.press('Control+v')
      await expect(copies).toHaveCount(2)
      await expect.poll(async () => (await readLiveContext(vault)).selectedIds).not.toEqual(['tx-notes'])

      // Words selected in a Proposed block, with a card still selected: the clipboard holds the words.
      const words = row1.getByText('Words proposed for copying', { exact: true })
      await words.click({ clickCount: 3 })
      await page.keyboard.press('Control+c')
      await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trim())).toBe('Words proposed for copying')
      await expect(copies).toHaveCount(2)
    })
  })
})

// =================================================================================================
// T32, T65, A9: your own decision shows at once on the rows left of that proposal, even mid-edit
// =================================================================================================

test.describe('T32: your own decision is worked out at once, also while a text is edited', () => {
  const frameAndCard: ProposalDraftRequest = {
    reason: 'A card in a new frame',
    changes: [
      { kind: 'add-frame', title: 'Gig', width: 300, height: 200, place: { beside: 'F4' }, name: 'gig' },
      { kind: 'add-text', words: 'Gig card', place: { in: '#gig' } },
    ],
  }
  const startEdit = async (page: Page) => {
    const notes = await cardBox(page, 'tx-notes')
    await page.mouse.dblclick(notes.x + 30, notes.y + 14)
    const editorEl = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
    await expect(editorEl).toBeVisible()
    return editorEl
  }

  test('T32, T65, A9: Reject of the frame row during a text edit: the card’s row reads Accept, says where it goes now, and is drawn there', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, frameAndCard)
      await openPanel(page, 2)
      const row2 = proposalRow(page, p.id, 2)
      const ghost = page.locator('.pending-layer .pending-card', { hasText: 'Gig card' })
      const inFrame = (await ghost.boundingBox())!
      const editorEl = await startEdit(page)

      await rowRejectButton(proposalRow(page, p.id, 1), 1).click()
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(editorEl).toBeVisible() // Reject leaves the edit open
      await expect(rowAcceptButton(row2, 2)).toHaveText('Accept')
      await expect(row2).toContainText('so this goes beside everything else.')
      await expect.poll(async () => { const b = await ghost.boundingBox(); return b ? Math.hypot(b.x - inFrame.x, b.y - inFrame.y) : 0 }).toBeGreaterThan(4)
      const drawn = (await ghost.boundingBox())!
      await expect(editorEl).toBeVisible()

      // Accepting it puts it where it was drawn.
      await rowAcceptButton(row2, 2).click()
      const card = page.locator('.scene-layer [data-id]').filter({ hasText: 'Gig card' })
      await expect(card).toHaveCount(1)
      const placed = (await card.boundingBox())!
      expect(Math.abs(placed.x - drawn.x)).toBeLessThan(3)
      expect(Math.abs(placed.y - drawn.y)).toBeLessThan(3)
    })
  })

  test('T32, T65: Accept of the frame row during a text edit finishes the edit, and the card’s row reads Accept', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, frameAndCard)
      await openPanel(page, 2)
      const row2 = proposalRow(page, p.id, 2)
      await expect(row2.getByRole('button', { name: 'Accept change 2 with the frame', exact: true })).toBeVisible()
      const editorEl = await startEdit(page)
      await rowAcceptButton(proposalRow(page, p.id, 1), 1).click()
      await expect(editorEl).toHaveCount(0)
      await expect(proposalRow(page, p.id, 1)).toHaveCount(0)
      await expect(rowAcceptButton(row2, 2)).toHaveText('Accept')
      await expect(row2).not.toContainText('so this goes')
    })
  })
})

// =================================================================================================
// T57: pressing a wire's row looks at the wire as drawn, not at both whole frames
// =================================================================================================

test.describe('T57: a wire’s row brings its curve into view', () => {
  // Wider than the view together: the curve between their facing edges fits in it, the two frames do not.
  const wideFrames: BoardState['frames'] = [
    { id: 'f-west', name: 'West', code: 'W2', left: -600, top: 520, width: 1000, height: 150 },
    { id: 'f-east', name: 'East', code: 'E2', left: 560, top: 520, width: 1000, height: 150 },
  ]
  const wire: ProposalDraftRequest = { reason: 'Join west and east', changes: [{ kind: 'add-wire', from: 'f-west', to: 'f-east' }] }

  test('T57: at 100%, a wire wholly in view leaves the view where it is and rings its mark', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, wire)
      await openPanel(page, 1)
      const before = (await readLiveContext(vault)).viewport
      expect(before.zoom).toBe(1)
      await proposalRow(page, p.id, 1).locator('.proposal-row-says').click()
      await expect(highlightedMarks(page)).toHaveCount(1)
      await expect(mark(page, p.id, 1)).toHaveAttribute('data-highlight', '')
      await page.waitForTimeout(300)
      expect((await readLiveContext(vault)).viewport).toEqual(before)
    }, { extraFrames: wideFrames })
  })

  test('T57: a wire whose curve is off screen is brought into view', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, wire)
      await page.mouse.move(640, 400)
      for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 400)
      await expect.poll(async () => (await readLiveContext(vault)).visibleIds).not.toContain('tx-notes')
      await openPanel(page, 1)
      const panelBox = (await proposalsPanel(page).boundingBox())!
      const offBefore = (await page.locator('.pending-wire').boundingBox())!
      expect(offBefore.y + offBefore.height).toBeLessThan(0)
      const before = (await readLiveContext(vault)).viewport
      await proposalRow(page, p.id, 1).locator('.proposal-row-says').click()
      await expect.poll(async () => (await readLiveContext(vault)).viewport).not.toEqual(before)
      await expect(mark(page, p.id, 1)).toHaveAttribute('data-highlight', '')
      const curve = (await page.locator('.pending-wire').boundingBox())!
      expect(curve.y).toBeGreaterThanOrEqual(0)
      expect(curve.y + curve.height).toBeLessThanOrEqual(800)
      expect(curve.x).toBeGreaterThanOrEqual(0)
      expect(curve.x + curve.width).toBeLessThanOrEqual(panelBox.x)
    }, { extraFrames: wideFrames })
  })
})

// =================================================================================================
// T67: in the panel's sentence, what the same proposal adds is written change N
// =================================================================================================

test.describe('T67: change N in the panel', () => {
  test('T67: a card in each of two frames the proposal adds reads “in change 1” and “in change 2”', async ({ browser }) => {
    test.setTimeout(90_000)
    await withProposalVault(browser, async ({ vault, page }) => {
      const p = await fileProposal(vault, page, {
        reason: 'Two batches',
        changes: [
          { kind: 'add-frame', title: 'Batch A', width: 300, height: 200, name: 'batch-a' },
          { kind: 'add-frame', title: 'Batch B', width: 300, height: 200, name: 'batch-b' },
          { kind: 'add-text', words: 'First batch card', place: { in: '#batch-a' } },
          { kind: 'add-text', words: 'Second batch card', place: { in: '#batch-b' } },
        ],
      })
      await openPanel(page, 4)
      await expect(proposalRow(page, p.id, 3).locator('.proposal-row-says')).toHaveText('Adds a text in change 1')
      await expect(proposalRow(page, p.id, 4).locator('.proposal-row-says')).toHaveText('Adds a text in change 2')
    })
  })
})
