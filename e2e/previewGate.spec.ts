import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadImage } from '@napi-rs/canvas'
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

    // Agent A submits with a freely chosen reason; waiting proposal does NOT cancel Agent B's pass.
    const propA = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Add study and note', changes: changesA }, agentA)
    expect(propA.isError, propA.text).toBe(false)
    // Second submit with the same pass refuses (one-time pass).
    const reuseA = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Duplicate', changes: changesA }, agentA)
    expect(reuseA.isError).toBe(true)

    // Agent B's pass still works because Agent A's waiting proposal did not change the board revision.
    const propB = await callTool(folder, 'propose_changes', { board: 'Editorial', reason: 'Add neighbour note', changes: changesB }, agentB)
    expect(propB.isError, propB.text).toBe(false)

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
  } finally {
    await proc.stop().catch(() => proc.kill())
    cache.release()
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
