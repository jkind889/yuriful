import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadImage } from '@napi-rs/canvas'
import { DOC_VERSION, type BoardDoc } from '../src/model/types.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { findRunningVault } from '../server/local.ts'
import { callTool } from '../server/readingTools.ts'
import { getFreePort, launchVault } from '../server/vaultCommand.testkit.ts'
import { expect, test } from './fixtures.ts'
import { pngBuffer } from './helpers.ts'
import { claimVaultCache } from './vaultProcess.ts'

test('real hidden browser enforces look-first, preview_proposal overview + close-up, passes, Allow direct edits, and keeps propose_capture exempt @vault-process', async ({ browser }) => {
  const cache = claimVaultCache()
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-preview-gate-'))
  const folder = path.join(parent, 'Studio')
  fs.mkdirSync(folder, { recursive: true })
  const port = await getFreePort()
  const proc = await launchVault(folder, port, ['--init', '--device', 'test'], {
    env: { ...process.env, ...cache.env },
  })
  try {
    const agentA = { agent: 'AgentA', run: 'run-a' }
    const agentB = { agent: 'AgentB', run: 'run-b' }
    const sample = path.join(folder, 'sample.png')
    fs.writeFileSync(sample, pngBuffer(320, 200, 1, 'quadrants'))
    const outline = '## Hero\nlayout: column\nOpening line\n\n## Neighbour\nlayout: column\nBeside hero'

    // 1. create_board refuses without preview_board pass, succeeds after preview_board (even with new title/request), works only once.
    const blockedCreate = await callTool(folder, 'create_board', { title: 'Draft', request: 'Try one', outline }, agentA)
    expect(blockedCreate.isError).toBe(true)
    expect(blockedCreate.text).toMatch(/preview_board/i)

    const previewedBoard = await callTool(folder, 'preview_board', { outline }, agentA)
    expect(previewedBoard.isError, previewedBoard.text).toBe(false)
    expect(previewedBoard.image?.mimeType).toBe('image/png')

    const created = await callTool(folder, 'create_board', { title: 'Editorial', request: 'Updated title & request', outline }, agentA)
    expect(created.isError, created.text).toBe(false)

    const reuseCreate = await callTool(folder, 'create_board', { title: 'Editorial 2', request: 'Reuse pass', outline }, agentA)
    expect(reuseCreate.isError).toBe(true)
    expect(reuseCreate.text).toMatch(/preview_board/i)

    // 2. preview_proposal requires look-first before previewing changes, then returns two PNGs (Overview + Close view).
    const changesA = [
      { kind: 'add-text', words: 'Caption note from Agent A', place: { in: 'Hero' } },
      { kind: 'add-image', file: sample, caption: 'Quad study', place: { in: 'Hero' } },
    ]
    const skippedLook = await callTool(folder, 'preview_proposal', { board: 'Editorial', changes: changesA }, agentA)
    expect(skippedLook.isError).toBe(true)
    expect(skippedLook.text).toMatch(/look/i)

    const lookA = await callTool(folder, 'preview_proposal', { board: 'Editorial' }, agentA)
    expect(lookA.isError, lookA.text).toBe(false)
    expect(lookA.image?.mimeType).toBe('image/png')
    const lookImg = await loadImage(Buffer.from(lookA.image!.data, 'base64'))
    expect(lookImg.width).toBeGreaterThan(200)

    const previewA = await callTool(folder, 'preview_proposal', { board: 'Editorial', changes: changesA }, agentA)
    expect(previewA.isError, previewA.text).toBe(false)
    expect(previewA.stills).toHaveLength(2)
    const overviewImg = await loadImage(Buffer.from(previewA.stills![0]!.data, 'base64'))
    const closeImg = await loadImage(Buffer.from(previewA.stills![1]!.data, 'base64'))
    expect(overviewImg.width).toBeGreaterThan(200)
    expect(closeImg.width).toBeGreaterThan(200)

    // Agent B also looks and earns a pass on the same board revision.
    const changesB = [{ kind: 'add-text', words: 'Note from Agent B', place: { in: 'Neighbour' } }]
    expect((await callTool(folder, 'preview_proposal', { board: 'Editorial' }, agentB)).isError).toBe(false)
    expect((await callTool(folder, 'preview_proposal', { board: 'Editorial', changes: changesB }, agentB)).isError).toBe(false)

    // Agent A submits with a freely chosen reason.
    const propA = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Add study and note', changes: changesA }, agentA)
    expect(propA.isError, propA.text).toBe(false)
    // Second submit with the same pass refuses (one-time pass).
    const reuseA = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Duplicate', changes: changesA }, agentA)
    expect(reuseA.isError).toBe(true)

    // Agent A's additions now wait on the board, so Agent B looks again at where its own would go.
    const late = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Add neighbour note', changes: changesB }, agentB)
    expect(late.isError).toBe(true)
    expect(late.text).toContain('Preview them again')
    expect((await callTool(folder, 'preview_proposal', { board: 'Editorial', changes: changesB }, agentB)).isError).toBe(false)
    const propB = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Add neighbour note', changes: changesB }, agentB)
    expect(propB.isError, propB.text).toBe(false)
    const review = await callTool(folder, 'list_proposals', { board: 'Editorial', review: true }, agentB)
    expect(review.text).toMatch(/checks?[^\n]*passed/i)

    // 3. Enable Allow direct edits on Editorial via a real browser tab: propose_changes STILL requires a fresh look + preview pass!
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      await page.goto(`${proc.url}/b/Editorial`)
      await page.getByRole('button', { name: 'Canvas options' }).click()
      await page.getByRole('checkbox', { name: /Allow direct edits/i }).click()
      await expect(page.getByRole('checkbox', { name: /Allow direct edits/i })).toBeChecked()
    } finally {
      await context.close()
    }

    const directChanges = [{ kind: 'add-text', words: 'Direct edit note', place: { in: 'Hero' } }]
    const blockedDirect = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Direct without pass', changes: directChanges }, agentA)
    expect(blockedDirect.isError).toBe(true)
    expect((await callTool(folder, 'preview_proposal', { board: 'Editorial' }, agentA)).isError).toBe(false)
    expect((await callTool(folder, 'preview_proposal', { board: 'Editorial', changes: directChanges }, agentA)).isError).toBe(false)
    const appliedDirect = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Direct after pass', changes: directChanges }, agentA)
    expect(appliedDirect.isError, appliedDirect.text).toBe(false)
    expect(appliedDirect.text).toContain('applied')

    // 4. propose_capture stays 1-call exempt with no pass required.
    const cap = await callTool(folder, 'capture', { text: 'Quick Stash reference' }, agentB)
    expect(cap.isError, cap.text).toBe(false)
    const capId = cap.text.match(/\b[a-f0-9]{32}\b/)?.[0]
    expect(capId).toBeTruthy()
    const filed = await callTool(folder, 'propose_capture', { id: capId!, board: 'Editorial', frame: 'Hero' }, agentB)
    expect(filed.isError, filed.text).toBe(false)

    // 5. Real-DOM proposal layout parity: previewing `place: { below }` a narrow wrapped freeform text card
    //    matches the accepted card's Y coordinate (no overlap with the wrapped anchor).
    const wrappedBoard = path.join(folder, 'boards', 'Wrapped.board.jsonl')
    const anchorWords = Array.from({ length: 18 }, (_, i) => `Wrapped line segment ${i + 1} with plenty of text`).join(' ')
    const wrappedDoc: BoardDoc = {
      version: DOC_VERSION,
      title: 'Wrapped',
      frames: [],
      objects: [{
        id: 'tx-anchor',
        type: 'text',
        code: 'T1',
        text: anchorWords,
        width: 160,
        fontSize: 16,
        left: 80,
        top: 60,
        angle: 0,
      }],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    const wrappedText = writeBoardFile(wrappedDoc, { id: 'wrapped-board-id', savedBy: 'test' })
    expect(wrappedText).toBeTruthy()
    fs.writeFileSync(wrappedBoard, wrappedText!)

    const lookWrapped = await callTool(folder, 'preview_proposal', { board: 'Wrapped' }, agentA)
    expect(lookWrapped.isError, lookWrapped.text).toBe(false)
    const running = await findRunningVault(folder)
    expect(running).toBeTruthy()
    const belowChanges = [{ kind: 'add-text', words: 'Placed cleanly below', place: { below: 'tx-anchor' } }]
    const previewRes = await fetch(`${proc.url}/api/boards/${encodeURIComponent('Wrapped.board.jsonl')}/preview-proposal`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${running!.token}`,
        'Content-Type': 'application/json',
        'X-Yuriful-Agent': 'AgentA',
      },
      body: JSON.stringify({ changes: belowChanges }),
    })
    const previewJson = await previewRes.json() as {
      ok: boolean
      detail?: string
      refusals?: string[]
      boxes: Array<{ id: string; top: number; bottom: number }>
    }
    expect(previewRes.status, JSON.stringify(previewJson)).toBe(200)
    expect(previewJson.ok).toBe(true)
    const previewAnchor = previewJson.boxes.find(b => b.id === 'tx-anchor')!
    const previewAdded = previewJson.boxes.find(b => b.id !== 'tx-anchor')!
    expect(previewAnchor.bottom).toBeGreaterThan(250)
    expect(previewAdded.top).toBeCloseTo(previewAnchor.bottom + 24, 0)

    const proposedWrapped = await callTool(folder, 'propose_changes', {
      board: 'Wrapped', reason: 'Place below wrapped card', changes: belowChanges,
    }, agentA)
    expect(proposedWrapped.isError, proposedWrapped.text).toBe(false)

    // Accept in real Chromium and verify accepted top matches the preview top.
    const ctx2 = await browser.newContext()
    try {
      const page = await ctx2.newPage()
      await page.goto(`${proc.url}/b/Wrapped`)
      await page.getByRole('button', { name: /Proposals/i }).click()
      await page.getByRole('button', { name: 'Accept all' }).click()
      await expect.poll(() => fs.readFileSync(wrappedBoard, 'utf8')).toContain('Placed cleanly below')
      const read = readBoardFile(fs.readFileSync(wrappedBoard, 'utf8'))
      expect(read.ok).toBe(true)
      const acceptedAdded = read.ok ? read.board.objects.find(o => o.id !== 'tx-anchor') : undefined
      expect(acceptedAdded?.top).toBeDefined()
      expect(Math.abs(acceptedAdded!.top - previewAdded.top)).toBeLessThan(2)
    } finally {
      await ctx2.close()
    }

    // 6. Real-DOM direct-edit parity: on an agent board with Allow direct edits ON,
    //    submitting `place: { below }` a narrow wrapped text card saves at the preview's Y coordinate (no overlap).
    const directWords = Array.from({ length: 6 }, (_, i) => `Wrapped line segment ${i + 1} with plenty of text`).join(' ')
    const directOutline = `## Free\n${directWords}`
    const directStyle = { frames: [{ name: 'Free', freeform: true, width: 420, height: 1800, cards: [{ width: 160, left: 20, top: 20 }] }] }
    const directBoardPreview = await callTool(folder, 'preview_board', { outline: directOutline, style: directStyle }, agentA)
    expect(directBoardPreview.isError, directBoardPreview.text).toBe(false)
    const directCreated = await callTool(folder, 'create_board', {
      title: 'Wrapped Direct',
      request: 'Direct wrapped test',
      outline: directOutline,
      style: directStyle,
    }, agentA)
    expect(directCreated.isError, directCreated.text).toBe(false)
    const directFile = path.join(folder, 'boards', 'Wrapped Direct.board.jsonl')
    const directReadBefore = readBoardFile(fs.readFileSync(directFile, 'utf8'))
    expect(directReadBefore.ok).toBe(true)
    const directAnchorId = directReadBefore.ok ? directReadBefore.board.objects[0]!.id : ''
    const directBoardId = directReadBefore.ok ? directReadBefore.meta.id : ''
    const enableRes = await fetch(`${proc.url}/api/boards/${encodeURIComponent('Wrapped Direct.board.jsonl')}/direct-edits`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${running!.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: directBoardId, enabled: true }),
    })
    expect(enableRes.status).toBe(200)

    expect((await callTool(folder, 'preview_proposal', { board: 'Wrapped Direct' }, agentA)).isError).toBe(false)
    const directBelow = [{ kind: 'add-text', words: 'Direct below wrapped', place: { below: directAnchorId } }]
    const directPreviewRes = await fetch(`${proc.url}/api/boards/${encodeURIComponent('Wrapped Direct.board.jsonl')}/preview-proposal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${running!.token}`, 'Content-Type': 'application/json', 'X-Yuriful-Agent': 'AgentA' },
      body: JSON.stringify({ changes: directBelow }),
    })
    const directPreviewJson = await directPreviewRes.json() as { ok: boolean; boxes: Array<{ id: string; top: number; bottom: number }> }
    expect(directPreviewRes.status, JSON.stringify(directPreviewJson)).toBe(200)
    const directPreviewAnchor = directPreviewJson.boxes.find(b => b.id === directAnchorId)!
    const directPreviewAdded = directPreviewJson.boxes.find(b => b.id !== directAnchorId && b.top >= directPreviewAnchor.bottom)!
    expect(directPreviewAnchor.bottom).toBeGreaterThan(250)

    const directSubmitted = await callTool(folder, 'propose_changes', {
      board: 'Wrapped Direct', reason: 'Direct below wrapped card', changes: directBelow,
    }, agentA)
    expect(directSubmitted.isError, directSubmitted.text).toBe(false)
    expect(directSubmitted.text).toContain('applied')
    const directReadAfter = readBoardFile(fs.readFileSync(directFile, 'utf8'))
    expect(directReadAfter.ok).toBe(true)
    const directSavedAdded = directReadAfter.ok ? directReadAfter.board.objects.find(o => o.id !== directAnchorId) : undefined
    expect(directSavedAdded?.top).toBeDefined()
    expect(Math.abs(directSavedAdded!.top - directPreviewAdded.top)).toBeLessThan(2)
  } finally {
    await proc.stop().catch(() => proc.kill())
    cache.release()
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
