/**
 * Real-browser tests for Step 7e: placing proposed additions and moves into layout frames
 * (docs/agent-canvas-slice-7-plan.md A11–A19, A26, T5, T12, T18; Slice 8 M3–M9, Y21, Y44, Y49,
 * L5, G1–G7, E3).
 *
 * Uses Column, Grid, Masonry and Rows frames,
 * starts real vault servers on temporary scratch folders via `e2e/vaultProcess.ts`,
 * drives Accept and Undo strictly through the page UI, and uses no clipboard APIs.
 */
import { acquireWarmedContext, expect, test } from './fixtures.ts'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { findRunningVault } from '../server/local.ts'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { LAYOUT_GAP, LAYOUT_PAD, columnWidth } from '../src/model/frameLayout.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { ImageRecord, ObjectRecord, TextRecord } from '../src/model/types.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import type {
  ImageAnswer,
  LiveContextAnswer,
  ProposalDraftAnswer,
  ProposalDraftRequest,
} from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, NEW_BOARD, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { APP_READY_MS, pngBuffer, quickBoardSaves, undoButton, waitAutosaveQuiet } from './helpers.ts'
import {
  openBoardAddress,
  ownBoardsOnly,
  readVaultBoard,
  startVaultProcess,
  waitVaultSaved,
} from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const BOARD_FILE = 'Layout proposals.board.jsonl'
const BOARD_ID = 'board-proposal-layout-7e'
const SEED_PHOTO_ID = 'seedphoto7e01'
const SEED_PHOTO_FILE = imageFileName({ id: SEED_PHOTO_ID, name: 'loose-photo.png', type: 'image/png' })
const MAS_PHOTO_A_ID = 'masphoto7e01'
const MAS_PHOTO_A_FILE = imageFileName({ id: MAS_PHOTO_A_ID, name: 'mas-a.png', type: 'image/png' })
const MAS_PHOTO_B_ID = 'masphoto7e02'
const MAS_PHOTO_B_FILE = imageFileName({ id: MAS_PHOTO_B_ID, name: 'mas-b.png', type: 'image/png' })
const MAS_PHOTO_C_ID = 'masphoto7e03'
const MAS_PHOTO_C_FILE = imageFileName({ id: MAS_PHOTO_C_ID, name: 'mas-c.png', type: 'image/png' })

interface Box {
  x: number
  y: number
  width: number
  height: number
}

// ---- Vault & UI helpers (reusing e2e/vaultProcess.ts and e2e/helpers.ts) ------------------------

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
  const headers = {
    Authorization: `Bearer ${running.token}`,
    [VAULT_HEADER]: vaultInfo.vault,
    [AGENT_HEADER]: 'Codex',
    'Content-Type': 'application/json',
  }
  const boardUrl = `http://127.0.0.1:${running.port}/api/boards/${encodeURIComponent(BOARD_FILE)}`
  const submit = () => fetch(`${boardUrl}/proposals`, { method: 'POST', headers, body: JSON.stringify(body) })
  let res = await submit()
  let ans = (await res.json()) as ProposalDraftAnswer
  if (res.status === 409 && !ans.ok && (ans as { error?: string }).error === 'no-pass') {
    const look = await fetch(`${boardUrl}/preview-proposal`, { method: 'POST', headers, body: JSON.stringify({}) })
    if (!look.ok) throw new Error(`POST preview-proposal (look) failed (${look.status}): ${await look.text()}`)
    const preview = await fetch(`${boardUrl}/preview-proposal`, { method: 'POST', headers, body: JSON.stringify({ changes: body.changes }) })
    if (!preview.ok) throw new Error(`POST preview-proposal (changes) failed (${preview.status}): ${await preview.text()}`)
    res = await submit()
    ans = (await res.json()) as ProposalDraftAnswer
  }
  if (res.status !== 201 || !ans.ok) {
    throw new Error(`POST proposals failed (${res.status}): ${JSON.stringify(ans)}`)
  }
  return ans.proposal
}

const proposalsButton = (page: Page, count: number): Locator =>
  page.getByRole('button', { name: `Proposals, ${count} waiting`, exact: true })
const proposalsPanel = (page: Page): Locator => page.getByRole('complementary', { name: 'Proposals' })
const proposalBlock = (page: Page, proposalId: string): Locator =>
  proposalsPanel(page).locator(`[data-proposal="${proposalId}"]:not([data-n])`)
const proposalRow = (page: Page, proposalId: string, n: number): Locator =>
  proposalsPanel(page).locator(`[data-proposal="${proposalId}"][data-n="${n}"]`)
const mark = (page: Page, proposalId: string, n: number): Locator =>
  page.locator(`.pending-layer [data-proposal="${proposalId}"][data-n="${n}"]`)

async function mustBox(locator: Locator, label: string): Promise<Box> {
  const box = await locator.boundingBox()
  if (!box) throw new Error(`No bounding box for ${label}`)
  return box
}

async function sceneBox(page: Page, id: string): Promise<Box> {
  return mustBox(page.locator(`.scene-layer [data-id="${id}"]`), `.scene-layer [data-id="${id}"]`)
}

function expectBoxMatches(actual: Box, expected: Box, tol = 3, label = ''): void {
  const p = label ? `${label}: ` : ''
  expect(Math.abs(actual.x - expected.x), `${p}x (${actual.x} vs ${expected.x})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.y - expected.y), `${p}y (${actual.y} vs ${expected.y})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.width - expected.width), `${p}width (${actual.width} vs ${expected.width})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.height - expected.height), `${p}height (${actual.height} vs ${expected.height})`).toBeLessThanOrEqual(tol)
}

function layoutMemberIds(board: { objects: readonly ObjectRecord[] }, frameId: string): string[] {
  return board.objects
    .filter((o) => o.frameId === frameId && !(o.type === 'text' && o.captionOf !== undefined))
    .map((o) => o.id)
}

async function withLayoutVault(
  browser: Browser,
  board: BoardState,
  seedAssets: Record<string, Buffer>,
  readyId: string,
  run: (env: { vault: VaultProcess; context: BrowserContext; page: Page }) => Promise<void>,
) {
  const seed = writeBoardFile(board, { id: BOARD_ID, savedBy: 'test-seed' })
  if (seed === null) throw new Error('writeBoardFile failed for layout proposal board')
  const vault = await startVaultProcess({
    folderName: 'LayoutProposals',
    seedBoardFile: { fileName: BOARD_FILE, text: seed },
    seedAssets,
  })
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  await ownBoardsOnly(context)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await quickBoardSaves({ page }, test.info())
    await openBoardAddress(page, vault)
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(page.locator(`.scene-layer [data-id="${readyId}"]`)).toBeVisible()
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
// 1. Column: wrapped text + captioned photo + shared anchor + move-in + outline parity + reload + Undo
// =================================================================================================

test('Column: pending ghosts and move outline match accepted arrangement for wrapped text, captioned photo, and moved captioned photo, through reload and one Undo', async ({
  browser,
}) => {
  test.setTimeout(90_000)
  const colW = columnWidth(300, 1) // 268
  const board: BoardState = {
    title: 'Layout proposals',
    frames: [{ id: 'f-col', name: 'Sleeves', code: 'F3', left: 40, top: 60, width: 300, height: 500, layout: 'column' }],
    objects: [
      { type: 'text', id: 't-a', code: 'A3', frameId: 'f-col', text: 'First card', left: 56, top: 76, angle: 0, width: colW, fontSize: 20, surface: 'card' },
      { type: 'text', id: 't-b', code: 'C4', frameId: 'f-col', text: 'Second card', left: 56, top: 150, angle: 0, width: colW, fontSize: 20, surface: 'card' },
      { type: 'text', id: 't-c', code: 'D6', frameId: 'f-col', text: 'Third card', left: 56, top: 224, angle: 0, width: colW, fontSize: 20, surface: 'card' },
      {
        type: 'image',
        id: 'im-loose',
        code: 'K4',
        assetId: SEED_PHOTO_ID,
        left: 420,
        top: 80,
        angle: 0,
        scaleX: 1,
        scaleY: 1,
        sourceWidth: 400,
        sourceHeight: 240,
      },
      {
        type: 'text',
        id: 'cp-loose',
        code: 'P7',
        captionOf: 'im-loose',
        captionPosition: 0.85,
        text: 'Loose snapped caption',
        left: 690,
        top: 326,
        angle: 0,
        width: 140,
        fontSize: 16,
      },
    ],
  }

  await withLayoutVault(browser, board, { [SEED_PHOTO_FILE]: pngBuffer(400, 240, 2) }, 't-a', async ({ vault, page }) => {
    await waitAutosaveQuiet(page, test.info())
    const diskBefore = readVaultBoard(vault.folder)!.text
    const aBefore = await sceneBox(page, 't-a')
    const bBefore = await sceneBox(page, 't-b')
    const looseImgBefore = await sceneBox(page, 'im-loose')

    const uploadedId = 'agentphoto7e01'
    await uploadAgentImage(vault, uploadedId, 'proof.png', pngBuffer(360, 240, 7))
    const wrappedWords =
      'Heavyweight matte sleeve notes with warm analog grain, hand-numbered obi strip, and gatefold spine markings that wrap across several lines.'

    const proposal = await sendProposal(vault, {
      reason: 'Insert wrapped note and photo after A3, and move loose photo into Sleeves',
      changes: [
        { kind: 'add-text', words: wrappedWords, place: { below: 'A3' } },
        { kind: 'add-image', file: 'proof.png', caption: 'Pressing proof', place: { below: 'A3' } },
        { kind: 'move', items: ['K4'], place: { in: 'F3' } },
      ],
      images: { 'proof.png': { asset: uploadedId, width: 360, height: 240 } },
    })

    for (const n of [1, 2, 3]) await expect(mark(page, proposal.id, n)).toBeVisible()
    const ghostImg = page.locator('.pending-layer img.pending-picture')
    await expect(ghostImg).toHaveCount(1)
    await expect
      .poll(() => ghostImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 360))
      .toBe(true)

    // Open Proposals panel before reading pending boxes so before/after share identical screen layout.
    await proposalsButton(page, 3).click()
    await expect(proposalsPanel(page)).toBeVisible()
    // Guard A3: proposing changes nothing on disk.
    expect(readVaultBoard(vault.folder)!.text).toBe(diskBefore)

    const ghostTextBox = await mustBox(
      page.locator('.pending-layer .pending-card', { hasText: 'Heavyweight matte sleeve notes' }),
      'pending wrapped text ghost',
    )
    const ghostImgBox = await mustBox(ghostImg, 'pending photo ghost')
    const ghostCapBox = await mustBox(
      page.locator('.pending-layer .pending-card', { hasText: 'Pressing proof' }),
      'pending caption ghost',
    )
    const moveOutlineBox = await mustBox(page.locator('.pending-layer .pending-outline'), 'pending move outline')

    // Accept all via the panel -> one undo step.
    await proposalBlock(page, proposal.id).getByRole('button', { name: 'Accept all', exact: true }).click()
    for (const n of [1, 2, 3]) await expect(mark(page, proposal.id, n)).toHaveCount(0)
    await waitVaultSaved(page, vault.folderName)

    const saved = readVaultBoard(vault.folder)!.parsed.board
    const addedText = saved.objects.find((o): o is TextRecord => o.type === 'text' && o.text.startsWith('Heavyweight matte sleeve notes'))
    const addedImg = saved.objects.find((o): o is ImageRecord => o.type === 'image' && o.assetId === uploadedId)
    const addedCap = saved.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === addedImg?.id)
    const movedCap = saved.objects.find((o): o is TextRecord => o.id === 'cp-loose')
    expect(addedText).toBeDefined()
    expect(addedImg).toBeDefined()
    expect(addedCap).toBeDefined()
    expect(movedCap).toBeDefined()

    // Shared anchor order preserved (A19 + P8) and plain `in` appended `im-loose` at end.
    expect(layoutMemberIds(saved, 'f-col')).toEqual(['t-a', addedText!.id, addedImg!.id, 't-b', 't-c', 'im-loose'])
    // Caption stayed paired with moved photo and kept its stored captionPosition (Y49).
    expect(movedCap!.frameId).toBe('f-col')
    expect(movedCap!.captionPosition).toBe(0.85)
    expect(addedCap!.frameId).toBe('f-col')

    // T18: pending ghosts & move outline match final accepted arrangement in the real browser!
    const acceptedTextBox = await sceneBox(page, addedText!.id)
    const acceptedImgBox = await sceneBox(page, addedImg!.id)
    const acceptedCapBox = await sceneBox(page, addedCap!.id)
    const acceptedMovedBox = await sceneBox(page, 'im-loose')
    const acceptedMovedCapBox = await sceneBox(page, 'cp-loose')

    expectBoxMatches(ghostTextBox, acceptedTextBox, 3, 'Column wrapped text ghost vs accepted')
    expectBoxMatches(ghostImgBox, acceptedImgBox, 3, 'Column photo ghost vs accepted')
    expectBoxMatches(ghostCapBox, acceptedCapBox, 3, 'Column caption ghost vs accepted')
    expectBoxMatches(moveOutlineBox, acceptedMovedBox, 3, 'Column move outline vs accepted')
    // Wrapped text took Column width (not freeform 288) and photo scaled to Column width (268).
    expect(Math.abs(acceptedTextBox.width - colW)).toBeLessThanOrEqual(2)
    expect(Math.abs(acceptedImgBox.width - colW)).toBeLessThanOrEqual(2)
    expect(Math.abs(acceptedMovedBox.width - colW)).toBeLessThanOrEqual(2)
    // Moved photo's caption sits square under it at column width (Y49).
    expect(Math.abs(acceptedMovedCapBox.x - acceptedMovedBox.x)).toBeLessThanOrEqual(2)
    expect(Math.abs(acceptedMovedCapBox.width - colW)).toBeLessThanOrEqual(2)

    // Undo once (before reload, while history is live): all 3 accepted changes revert in one step, no pending marks return.
    await undoButton(page).click()
    await expect(page.locator(`.scene-layer [data-id="${addedText!.id}"]`)).toHaveCount(0)
    await expect(page.locator(`.scene-layer [data-id="${addedImg!.id}"]`)).toHaveCount(0)
    expectBoxMatches(await sceneBox(page, 't-a'), aBefore, 2, 'Column t-a after Undo')
    expectBoxMatches(await sceneBox(page, 't-b'), bBefore, 2, 'Column t-b after Undo')
    expectBoxMatches(await sceneBox(page, 'im-loose'), looseImgBefore, 2, 'Column im-loose after Undo')
    await expect(page.locator('.pending-layer .pending-mark')).toHaveCount(0)

    // Redo puts the accepted arrangement back so we can also verify reload persistence.
    await page.getByRole('button', { name: 'Redo' }).click()
    await expect(page.locator(`.scene-layer [data-id="${addedText!.id}"]`)).toBeVisible()
    await waitVaultSaved(page, vault.folderName)

    // Reload: exact arrangement survives reload with zero drift and no pending marks.
    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(page.locator(`.scene-layer [data-id="${addedText!.id}"]`)).toBeVisible()
    expectBoxMatches(await sceneBox(page, addedText!.id), acceptedTextBox, 1, 'Column text after reload')
    expectBoxMatches(await sceneBox(page, addedImg!.id), acceptedImgBox, 1, 'Column photo after reload')
    expectBoxMatches(await sceneBox(page, 'im-loose'), acceptedMovedBox, 1, 'Column moved photo after reload')
    await expect(page.locator('.pending-layer .pending-mark')).toHaveCount(0)
  })
})

// =================================================================================================
// 2. Grid: wrapped long-word text (L5 + row stretch) + portrait photo (G5) + beside & in+after + Undo + reload
// =================================================================================================

test('Grid: pending ghosts match accepted arrangement for a wrapped long-word text and a portrait photo, with single-step Undo and reload', async ({
  browser,
}) => {
  test.setTimeout(90_000)
  const cell = columnWidth(506, 3) // 150
  const board: BoardState = {
    title: 'Layout proposals',
    frames: [{ id: 'f-grid', name: 'Contact', code: 'F4', left: 40, top: 60, width: 506, height: 420, layout: 'grid', columns: 3 }],
    objects: [
      { type: 'text', id: 'g-1', code: 'G3', frameId: 'f-grid', text: 'One', left: 56, top: 76, angle: 0, width: cell, fontSize: 18, surface: 'card' },
      { type: 'text', id: 'g-2', code: 'G4', frameId: 'f-grid', text: 'Two', left: 218, top: 76, angle: 0, width: cell, fontSize: 18, surface: 'card' },
      { type: 'text', id: 'g-3', code: 'G6', frameId: 'f-grid', text: 'Three', left: 380, top: 76, angle: 0, width: cell, fontSize: 18, surface: 'card' },
    ],
  }

  await withLayoutVault(browser, board, {}, 'g-1', async ({ vault, page }) => {
    const g2Before = await sceneBox(page, 'g-2')
    const g3Before = await sceneBox(page, 'g-3')

    const portraitId = 'agentportrait7e02'
    await uploadAgentImage(vault, portraitId, 'portrait.png', pngBuffer(180, 360, 11))
    const longWordNote =
      'Supercalifragilisticexpialidocious sleeve typography study wrapping across enough lines to stretch the grid row.'

    const proposal = await sendProposal(vault, {
      reason: 'Add wrapped note beside G3 and portrait photo after G4 in Contact grid',
      changes: [
        { kind: 'add-text', words: longWordNote, place: { beside: 'G3' } },
        { kind: 'add-image', file: 'portrait.png', place: { in: 'f-grid', after: 'G4' } },
        { kind: 'words', item: 'G4', words: 'Revised credit' },
      ],
      images: { 'portrait.png': { asset: portraitId, width: 180, height: 360 } },
    })

    for (const n of [1, 2]) await expect(mark(page, proposal.id, n)).toBeVisible()
    // The new note lands exactly where G4 is now. Both numbers must remain readable.
    const addition = await mustBox(mark(page, proposal.id, 1), 'addition')
    const edit = await mustBox(mark(page, proposal.id, 3), 'credit')
    expect(Math.abs(edit.x - addition.x) >= addition.width || Math.abs(edit.y - addition.y) >= addition.height).toBe(true)
    const ghostImg = page.locator('.pending-layer img.pending-picture')
    await expect(ghostImg).toHaveCount(1)
    await expect
      .poll(() => ghostImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 180))
      .toBe(true)

    await proposalsButton(page, 3).click()
    await expect(proposalsPanel(page)).toBeVisible()

    const ghostTextBox = await mustBox(
      page.locator('.pending-layer .pending-card', { hasText: 'Supercalifragilisticexpialidocious' }),
      'pending grid text ghost',
    )
    const ghostImgBox = await mustBox(ghostImg, 'pending grid portrait ghost')

    await proposalBlock(page, proposal.id).getByRole('button', { name: 'Accept all', exact: true }).click()
    for (const n of [1, 2]) await expect(mark(page, proposal.id, n)).toHaveCount(0)
    await waitVaultSaved(page, vault.folderName)

    const saved = readVaultBoard(vault.folder)!.parsed.board
    const addedText = saved.objects.find((o): o is TextRecord => o.type === 'text' && o.text.includes('Supercalifragilisticexpialidocious'))
    const addedImg = saved.objects.find((o): o is ImageRecord => o.type === 'image' && o.assetId === portraitId)
    expect(addedText).toBeDefined()
    expect(addedImg).toBeDefined()

    // A19 + T5 order: [g-1, addedText, g-2, addedImg, g-3]; G1: no remembered `column` in Grid.
    expect(layoutMemberIds(saved, 'f-grid')).toEqual(['g-1', addedText!.id, 'g-2', addedImg!.id, 'g-3'])
    for (const o of saved.objects) expect(o.column).toBeUndefined()

    const acceptedTextBox = await sceneBox(page, addedText!.id)
    const acceptedImgBox = await sceneBox(page, addedImg!.id)

    // T18: pending ghosts match accepted boxes (width, wrapped height, and centred portrait position).
    expectBoxMatches(ghostTextBox, acceptedTextBox, 3, 'Grid wrapped text ghost vs accepted')
    expectBoxMatches(ghostImgBox, acceptedImgBox, 3, 'Grid portrait photo ghost vs accepted')

    // L5 + F10 + G5 checks on the real DOM boxes:
    expect(Math.abs(acceptedTextBox.width - cell)).toBeLessThanOrEqual(2)
    expect(acceptedTextBox.height).toBeGreaterThan(cell) // tall wrapped text stretched row 0
    expect(Math.abs(acceptedImgBox.width - 75)).toBeLessThanOrEqual(2) // 180x360 fitted inside 150x150 -> 75x150
    expect(Math.abs(acceptedImgBox.height - cell)).toBeLessThanOrEqual(2)
    // Row 1 starts LAYOUT_GAP below the stretched row 0.
    expect(Math.abs(acceptedImgBox.y - (acceptedTextBox.y + acceptedTextBox.height + LAYOUT_GAP))).toBeLessThanOrEqual(3)

    // Undo once (before reload, while history is live): reverts both additions and restores g-2, g-3 in one step.
    await undoButton(page).click()
    await expect(page.locator(`.scene-layer [data-id="${addedText!.id}"]`)).toHaveCount(0)
    await expect(page.locator(`.scene-layer [data-id="${addedImg!.id}"]`)).toHaveCount(0)
    expectBoxMatches(await sceneBox(page, 'g-2'), g2Before, 2, 'Grid g-2 after Undo')
    expectBoxMatches(await sceneBox(page, 'g-3'), g3Before, 2, 'Grid g-3 after Undo')
    await expect(page.locator('.pending-layer .pending-mark')).toHaveCount(0)

    // Redo puts both back so we can also verify reload persistence of the accepted arrangement.
    await page.getByRole('button', { name: 'Redo' }).click()
    await expect(page.locator(`.scene-layer [data-id="${addedText!.id}"]`)).toBeVisible()
    await waitVaultSaved(page, vault.folderName)

    await page.reload()
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(page.locator(`.scene-layer [data-id="${addedText!.id}"]`)).toBeVisible()
    expectBoxMatches(await sceneBox(page, addedText!.id), acceptedTextBox, 1, 'Grid text after reload')
    expectBoxMatches(await sceneBox(page, addedImg!.id), acceptedImgBox, 1, 'Grid portrait photo after reload')
  })
})

// =================================================================================================
// 3. Masonry: plain `in` deals to shortest col, `#name` partial accept, move-out closes source, Undo & reload
// =================================================================================================

test('Masonry: plain in deals to shortest column, #name partial accept pulls dependency, move-out closes source column and drops column, with Undo and reload', { tag: ['@smoke', '@vault-process'] }, async ({
  browser,
}) => {
  test.setTimeout(90_000)
  const colW = columnWidth(506, 3) // 150
  const colX = (c: number) => 40 + LAYOUT_PAD + c * (colW + LAYOUT_GAP)
  const board: BoardState = {
    title: 'Layout proposals',
    frames: [{ id: 'f-mas', name: 'Mood', code: 'F6', left: 40, top: 60, width: 506, height: 460, layout: 'masonry', columns: 3 }],
    objects: [
      {
        type: 'image',
        id: 'm-0',
        code: 'M3',
        frameId: 'f-mas',
        column: 0,
        assetId: MAS_PHOTO_A_ID,
        left: colX(0),
        top: 60 + LAYOUT_PAD,
        angle: 0,
        scaleX: colW / 300,
        scaleY: colW / 300,
        sourceWidth: 300,
        sourceHeight: 240, // 150x120
      },
      {
        type: 'text',
        id: 'm-1',
        code: 'M4',
        frameId: 'f-mas',
        column: 1,
        text: 'Short col',
        left: colX(1),
        top: 60 + LAYOUT_PAD,
        angle: 0,
        width: colW,
        fontSize: 18,
        surface: 'card',
      },
      {
        type: 'image',
        id: 'm-2',
        code: 'M6',
        frameId: 'f-mas',
        column: 2,
        assetId: MAS_PHOTO_C_ID,
        left: colX(2),
        top: 60 + LAYOUT_PAD,
        angle: 0,
        scaleX: colW / 300,
        scaleY: colW / 300,
        sourceWidth: 300,
        sourceHeight: 400, // 150x200
      },
      {
        type: 'image',
        id: 'm-0b',
        code: 'M7',
        frameId: 'f-mas',
        column: 0,
        assetId: MAS_PHOTO_B_ID,
        left: colX(0),
        top: 60 + LAYOUT_PAD + 120 + LAYOUT_GAP,
        angle: 0,
        scaleX: colW / 300,
        scaleY: colW / 300,
        sourceWidth: 300,
        sourceHeight: 360, // 150x180 (so even without m-0, col 0 is 180 > col 1's ~60)
      },
      {
        type: 'text',
        id: 'tx-anchor',
        code: 'X9',
        text: 'Outside anchor',
        left: 600,
        top: 80,
        angle: 0,
        width: 180,
        fontSize: 18,
        surface: 'card',
      },
    ],
  }

  await withLayoutVault(
    browser,
    board,
    {
      [MAS_PHOTO_A_FILE]: pngBuffer(300, 240, 3),
      [MAS_PHOTO_B_FILE]: pngBuffer(300, 360, 4),
      [MAS_PHOTO_C_FILE]: pngBuffer(300, 400, 5),
    },
    'm-0',
    async ({ vault, page }) => {
      const m0Initial = await sceneBox(page, 'm-0')
      const m0bInitial = await sceneBox(page, 'm-0b')
      const m1Initial = await sceneBox(page, 'm-1')

      const proposal = await sendProposal(vault, {
        reason: 'Add two linked cards in Mood and move M3 out beside X9',
        changes: [
          { kind: 'add-text', name: 'lead', words: 'Dealt to short column', place: { in: 'f-mas' } },
          { kind: 'add-text', words: 'Follows lead card', place: { below: '#lead' } },
          { kind: 'move', items: ['M3'], place: { beside: 'X9' } },
        ],
      })

      for (const n of [1, 2, 3]) await expect(mark(page, proposal.id, n)).toBeVisible()
      await proposalsButton(page, 3).click()
      await expect(proposalsPanel(page)).toBeVisible()

      // Capture Row 1's pending ghost box before partial accept: col 1 is shortest whether or not Row 3 runs.
      const leadGhostBox = await mustBox(
        page.locator('.pending-layer .pending-card', { hasText: 'Dealt to short column' }),
        'Masonry pending dealt card ghost',
      )

      // 1. Partial acceptance via Row 2 (`Accept change 2 with change 1`, A26 + T12):
      //    Row 1 (`#lead`) and Row 2 accept together; Row 3 stays pending.
      await proposalRow(page, proposal.id, 2)
        .getByRole('button', { name: 'Accept change 2 with change 1', exact: true })
        .click()
      await expect(mark(page, proposal.id, 1)).toHaveCount(0)
      await expect(mark(page, proposal.id, 2)).toHaveCount(0)
      await expect(mark(page, proposal.id, 3)).toBeVisible()
      await waitVaultSaved(page, vault.folderName)

      const afterPartial = readVaultBoard(vault.folder)!.parsed.board
      const leadRec = afterPartial.objects.find((o): o is TextRecord => o.type === 'text' && o.text === 'Dealt to short column')
      const followRec = afterPartial.objects.find((o): o is TextRecord => o.type === 'text' && o.text === 'Follows lead card')
      expect(leadRec).toBeDefined()
      expect(followRec).toBeDefined()
      // M4/M9: plain `in` dealt `lead` to shortest column (col 1), right under m-1; `follow` comes immediately after `lead`.
      expect(leadRec!.frameId).toBe('f-mas')
      expect(leadRec!.column).toBe(1)
      expect(followRec!.frameId).toBe('f-mas')
      const idsPartial = layoutMemberIds(afterPartial, 'f-mas')
      expect(idsPartial).toEqual(['m-0', 'm-1', 'm-2', 'm-0b', leadRec!.id, followRec!.id])
      const leadBox = await sceneBox(page, leadRec!.id)
      // T18: pending ghost for plain `in` Masonry matched the final dealt col 1 box!
      expectBoxMatches(leadGhostBox, leadBox, 3, 'Masonry plain-in ghost vs accepted')
      expect(Math.abs(leadBox.x - m1Initial.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(leadBox.y - (m1Initial.y + m1Initial.height + LAYOUT_GAP))).toBeLessThanOrEqual(3)

      // 2. Capture Row 3's move outline right before accepting Row 3, then accept Row 3 -> closes source col 0!
      const moveOutlineBox = await mustBox(page.locator('.pending-layer .pending-outline'), 'Masonry move-out outline')
      await proposalRow(page, proposal.id, 3).getByRole('button', { name: 'Accept change 3', exact: true }).click()
      await expect(mark(page, proposal.id, 3)).toHaveCount(0)
      await waitVaultSaved(page, vault.folderName)

      const afterMoveOut = readVaultBoard(vault.folder)!.parsed.board
      const m0Out = afterMoveOut.objects.find((o) => o.id === 'm-0')!
      expect(m0Out.frameId).toBeUndefined()
      expect(m0Out.column).toBeUndefined() // M3/Y44: leaving masonry drops remembered column
      expect(layoutMemberIds(afterMoveOut, 'f-mas')).toEqual(['m-1', 'm-2', 'm-0b', leadRec!.id, followRec!.id])

      const m0OutBox = await sceneBox(page, 'm-0')
      const m0bClosedBox = await sceneBox(page, 'm-0b')
      expectBoxMatches(moveOutlineBox, m0OutBox, 3, 'Masonry move-out outline vs accepted')
      // Source col 0 closed up: m-0b moved up to where m-0 originally stood.
      expect(Math.abs(m0bClosedBox.x - m0Initial.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(m0bClosedBox.y - m0Initial.y)).toBeLessThanOrEqual(2)

      // 3. Undo twice: first Undo puts m-0 back in col 0 and shifts m-0b back down; second Undo removes both lead & follow.
      await undoButton(page).click()
      expectBoxMatches(await sceneBox(page, 'm-0'), m0Initial, 2, 'Masonry m-0 after first Undo')
      expectBoxMatches(await sceneBox(page, 'm-0b'), m0bInitial, 2, 'Masonry m-0b after first Undo')
      await expect(page.locator(`.scene-layer [data-id="${leadRec!.id}"]`)).toBeVisible()

      await undoButton(page).click()
      await expect(page.locator(`.scene-layer [data-id="${leadRec!.id}"]`)).toHaveCount(0)
      await expect(page.locator(`.scene-layer [data-id="${followRec!.id}"]`)).toHaveCount(0)

      // Redo twice and reload to verify saved state survives reload cleanly.
      await page.getByRole('button', { name: 'Redo' }).click()
      await page.getByRole('button', { name: 'Redo' }).click()
      await waitVaultSaved(page, vault.folderName)

      await page.reload()
      await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
      await expect(page.locator(`.scene-layer [data-id="${leadRec!.id}"]`)).toBeVisible()
      expectBoxMatches(await sceneBox(page, 'm-0b'), m0bClosedBox, 1, 'Masonry closed col 0 after reload')
      expectBoxMatches(await sceneBox(page, 'm-0'), m0OutBox, 1, 'Masonry moved-out photo after reload')
      await expect(page.locator('.pending-layer .pending-mark')).toHaveCount(0)
    },
  )
})

test('Rows: when a loose URL widens, its outline and the credit beside it use that width', async ({ browser }) => {
  const board: BoardState = {
    title: 'Layout proposals',
    frames: [{ id: 'row', name: 'Links', left: 40, top: 60, width: 332, height: 300, layout: 'rows' }],
    objects: [
      { type: 'text', id: 'link', code: 'N3', frameId: 'row', text: 'https://example.com/photos/bluepaperandlinenarchive', left: 56, top: 76, angle: 0, width: 200, fontSize: 20, scale: 1.5 },
      { type: 'text', id: 'aside', code: 'X9', text: 'Aside', left: 440, top: 80, angle: 0, width: 120, fontSize: 18 },
    ],
  }
  await withLayoutVault(browser, board, {}, 'link', async ({ vault, page }) => {
    const proposal = await sendProposal(vault, {
      reason: 'Move the source out and credit it',
      changes: [
        { kind: 'move', items: ['N3'], place: { beside: 'X9' } },
        { kind: 'add-text', words: 'Photo credit', place: { beside: 'N3' } },
      ],
    })
    await expect(mark(page, proposal.id, 2)).toBeVisible()
    const outline = await mustBox(page.locator('.pending-layer .pending-outline'), 'link')
    await proposalsButton(page, 2).click()
    await proposalBlock(page, proposal.id).getByRole('button', { name: 'Accept all', exact: true }).click()
    await expect(mark(page, proposal.id, 2)).toHaveCount(0)
    await waitVaultSaved(page, vault.folderName)
    const saved = readVaultBoard(vault.folder)!.parsed.board
    const credit = saved.objects.find((o) => o.type === 'text' && o.text === 'Photo credit')!
    const link = await sceneBox(page, 'link')
    expect(link.width).toBeGreaterThan(300)
    expectBoxMatches(link, outline)
    expect(credit.left).toBeGreaterThanOrEqual(link.x + link.width - 1)
  })
})

test('Rows: a proposed replacement fits the row and the outgoing note keeps its drawn size through Undo and reload', async ({ browser }) => {
  const note = {
    type: 'text' as const, id: 'out', code: 'N3', frameId: 'row', text: 'Blue paper',
    left: 56, top: 76, angle: 0, width: 200, fontSize: 20, height: 80, minHeight: 40, scale: 1.5,
  }
  const board: BoardState = {
    title: 'Layout proposals',
    frames: [{ id: 'row', name: 'Sleeves', code: 'F4', left: 40, top: 60, width: 332, height: 320, layout: 'rows' }],
    objects: [note, { type: 'text', id: 'aside', code: 'X9', text: 'Aside', left: 440, top: 80, angle: 0, width: 120, fontSize: 18 }],
  }
  await withLayoutVault(browser, board, {}, 'out', async ({ vault, page }) => {
    const proposal = await sendProposal(vault, {
      reason: 'Move the old swatch aside and try a new one',
      changes: [
        { kind: 'move', items: ['N3'], place: { beside: 'X9' } },
        { kind: 'add-text', words: 'Warm grey sleeve', place: { in: 'row' } },
      ],
    })
    await expect(mark(page, proposal.id, 2)).toBeVisible()
    const outline = await mustBox(page.locator('.pending-layer .pending-outline'), 'outgoing note')
    const ghost = await mustBox(page.locator('.pending-layer .pending-card'), 'replacement')
    expect(ghost.width).toBeCloseTo(300, 0)
    expect(outline.width).toBeCloseTo(300, 0)
    expect(outline.height).toBeCloseTo(120, 0)
    await proposalsButton(page, 2).click()
    await proposalBlock(page, proposal.id).getByRole('button', { name: 'Accept all', exact: true }).click()
    await expect(mark(page, proposal.id, 2)).toHaveCount(0)
    await waitVaultSaved(page, vault.folderName)
    const saved = readVaultBoard(vault.folder)!.parsed.board
    const out = saved.objects.find((o) => o.id === 'out')!
    expect(out).toMatchObject({ width: 300, height: 120, fontSize: 30 })
    expect(out).not.toHaveProperty('scale')
    expect(out.frameId).toBeUndefined()
    const [replacement] = layoutMemberIds(saved, 'row')
    expect(replacement).toBeTruthy()
    expectBoxMatches(await sceneBox(page, replacement!), ghost)
    expectBoxMatches(await sceneBox(page, 'out'), outline)
    await undoButton(page).click()
    await expect(page.locator(`.scene-layer [data-id="${replacement}"]`)).toHaveCount(0)
    await waitVaultSaved(page, vault.folderName)
    await page.reload()
    await expect(page.locator('.scene-layer [data-id="out"]')).toBeVisible()
    expect(readVaultBoard(vault.folder)!.parsed.board.objects.find((o) => o.id === 'out')).toMatchObject({ frameId: 'row', width: 200, fontSize: 20, scale: 1.5 })
  })
})
