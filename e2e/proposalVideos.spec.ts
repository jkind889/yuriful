import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DOC_VERSION, type BoardDoc, type VideoRecord } from '../src/model/types.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { captureCardId } from '../src/model/inboxPlacement.ts'
import { findImageFile } from '../src/model/vaultNames.ts'
import { findRunningVault } from '../server/local.ts'
import { callTool } from '../server/readingTools.ts'
import { getFreePort, launchVault } from '../server/vaultCommand.testkit.ts'
import { expect, test } from './fixtures.ts'
import { badMp4, videoFile } from './videoFixture.ts'
import { claimVaultCache } from './vaultProcess.ts'

test('add-video and Stash video propose_capture work end to end through hidden-browser extraction, pending ghost, Accept, playback, Reject cleanup and Allow direct edits @vault-process', async ({ browser }) => {
  const cache = claimVaultCache()
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-proposal-videos-'))
  const folder = path.join(parent, 'Studio')
  fs.mkdirSync(folder, { recursive: true })
  const port = await getFreePort()
  const proc = await launchVault(folder, port, ['--init', '--device', 'test'], {
    env: { ...process.env, ...cache.env },
  })
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const page = await ctx.newPage()
  try {
    // Generate a real 320x180 WebM clip once inside Chromium.
    await page.goto(`${proc.url}/boards`)
    const clip = await videoFile(page)
    const clipPath = path.join(parent, 'Colours.webm')
    const clip2Path = path.join(parent, 'RejectMe.webm')
    const badPath = path.join(parent, 'bad.mp4')
    fs.writeFileSync(clipPath, clip.buffer)
    fs.writeFileSync(clip2Path, clip.buffer)
    fs.writeFileSync(badPath, badMp4.buffer)

    const agent = { agent: 'AgentVideo', run: 'run-video' }
    const boardPath = path.join(folder, 'boards', 'VideoBoard.board.jsonl')
    const baseDoc: BoardDoc = {
      version: DOC_VERSION,
      title: 'VideoBoard',
      frames: [{ id: 'f-clips', name: 'Clips', left: 60, top: 80, width: 760, height: 480 }],
      objects: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    fs.writeFileSync(boardPath, writeBoardFile(baseDoc, { id: 'video-board-id', savedBy: 'test' })!)

    // Look first
    const look = await callTool(folder, 'preview_proposal', { board: 'VideoBoard' }, agent)
    expect(look.isError, look.text).toBe(false)

    // 1. Corrupt video is refused cleanly and grants no pass.
    const badPreview = await callTool(folder, 'preview_proposal', {
      board: 'VideoBoard',
      changes: [{ kind: 'add-video', file: badPath, place: { in: 'Clips' } }],
    }, agent)
    expect(badPreview.isError).toBe(true)

    // 2. Valid add-video with caption extracts cover poster + keyframes in hidden browser and submits.
    const changes = [{ kind: 'add-video', file: clipPath, caption: 'Colour study clip', place: { in: 'Clips' } }]
    const preview = await callTool(folder, 'preview_proposal', { board: 'VideoBoard', changes }, agent)
    expect(preview.isError, preview.text).toBe(false)
    expect(preview.stills?.length).toBe(2)

    const proposed = await callTool(folder, 'propose_changes', {
      board: 'VideoBoard',
      reason: 'Add colour study video clip',
      changes,
    }, agent)
    expect(proposed.isError, proposed.text).toBe(false)

    // Inspect stored proposal to confirm poster & keyframes were reused from preview extraction.
    const propDir = path.join(folder, '.yuriful', 'proposals', 'video-board-id')
    const propJsonPath = fs.readdirSync(propDir).find(f => f.endsWith('.json'))!
    const storedProp = JSON.parse(fs.readFileSync(path.join(propDir, propJsonPath), 'utf8'))
    const videoRow = storedProp.items[0]
    expect(videoRow.kind).toBe('add-video')
    expect(videoRow.sourceWidth).toBe(320)
    expect(videoRow.sourceHeight).toBe(180)
    expect(videoRow.posterAsset).toBeTruthy()
    expect(videoRow.keyframeAssets?.length).toBeGreaterThanOrEqual(1)

    // 3. Open board in Chromium: verify pending ghost poster + play badge, Accept, immediate playback & reload!
    await page.goto(`${proc.url}/b/VideoBoard`)
    const propBtn = page.getByRole('button', { name: /Proposals, 1 waiting/ })
    await expect(propBtn).toBeVisible()
    await expect(page.locator('img.pending-ghost.pending-picture').first()).toBeVisible()
    await expect(page.locator('.pending-video-badge').first()).toBeVisible()

    await propBtn.click()
    const panel = page.getByRole('complementary', { name: 'Proposals' })
    await expect(panel).toContainText('Adds a video with a caption in “Clips”')
    await panel.getByRole('button', { name: 'Accept all' }).click()

    await expect.poll(() => {
      const parsed = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      return parsed.ok ? parsed.board.objects.filter(o => o.type === 'video').length : 0
    }).toBe(1)

    const saved = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
    expect(saved.ok).toBe(true)
    if (!saved.ok) throw new Error('expected saved video board')
    const vid = saved.board.objects.find((o): o is VideoRecord => o.type === 'video')!
    // Exact asset IDs from the proposal (zero re-extraction on accept!).
    expect(vid.assetId).toBe(videoRow.asset)
    expect(vid.posterAssetId).toBe(videoRow.posterAsset)
    expect(vid.keyframeAssetIds).toEqual(videoRow.keyframeAssets)
    expect(vid.sourceWidth).toBe(320)
    expect(vid.sourceHeight).toBe(180)

    // Reload persists the v5 video board cleanly.
    await page.reload()
    await expect(page.getByText('Colour study clip').first()).toBeVisible()

    // 4. Rejecting a freshly uploaded add-video proposal cleans up its video, poster & keyframes from assets/.
    expect((await callTool(folder, 'preview_proposal', { board: 'VideoBoard' }, agent)).isError).toBe(false)
    const rejChanges = [{ kind: 'add-video', file: clip2Path, place: { in: 'Clips' } }]
    const rejPrev = await callTool(folder, 'preview_proposal', { board: 'VideoBoard', changes: rejChanges }, agent)
    expect(rejPrev.isError, rejPrev.text).toBe(false)
    const rejSub = await callTool(folder, 'propose_changes', {
      board: 'VideoBoard',
      reason: 'Proposal to reject for upload cleanup test',
      changes: rejChanges,
    }, agent)
    expect(rejSub.isError, rejSub.text).toBe(false)

    const allJson = fs.readdirSync(propDir).filter(f => f.endsWith('.json'))
    const rejPropFile = allJson.find(f => f !== propJsonPath)!
    const rejProp = JSON.parse(fs.readFileSync(path.join(propDir, rejPropFile), 'utf8'))
    const rejVideoAsset = rejProp.items[0].asset as string
    const rejPosterAsset = rejProp.items[0].posterAsset as string
    const assetsDir = path.join(folder, 'assets')
    expect(findImageFile(rejVideoAsset, fs.readdirSync(assetsDir))).toBeTruthy()
    expect(findImageFile(rejPosterAsset, fs.readdirSync(assetsDir))).toBeTruthy()

    await page.reload()
    await page.getByRole('button', { name: /Proposals, 1 waiting/ }).click()
    await page.getByRole('complementary', { name: 'Proposals' }).getByRole('button', { name: 'Reject all' }).click()
    await expect.poll(() => findImageFile(rejVideoAsset, fs.readdirSync(assetsDir))).toBeNull()
    await expect.poll(() => findImageFile(rejPosterAsset, fs.readdirSync(assetsDir))).toBeNull()

    // 5. Stash video propose_capture (1-call exempt) extracts stills via hidden browser, creates proposal, accepts!
    const cap = await callTool(folder, 'capture', { video: clipPath }, agent)
    expect(cap.isError, cap.text).toBe(false)
    const capId = cap.text.match(/\b[a-f0-9]{32}\b/)?.[0]
    expect(capId).toBeTruthy()

    const stashProp = await callTool(folder, 'propose_capture', {
      id: capId!,
      board: 'VideoBoard',
      frame: 'Clips',
    }, agent)
    expect(stashProp.isError, stashProp.text).toBe(false)

    await page.reload()
    await page.getByRole('button', { name: /Proposals, 1 waiting/ }).click()
    await page.getByRole('complementary', { name: 'Proposals' }).getByRole('button', { name: 'Accept all' }).click()

    await expect.poll(() => {
      const parsed = readBoardFile(fs.readFileSync(boardPath, 'utf8'))
      return parsed.ok ? parsed.board.objects.some(o => o.id === captureCardId(capId!)) : false
    }).toBe(true)

    // 6. Allow direct edits (follow_up) applies add-video directly to disk!
    const draftBoard = await callTool(folder, 'preview_board', { outline: '## Clips\nIntro card' }, agent)
    expect(draftBoard.isError, draftBoard.text).toBe(false)
    const createdBoard = await callTool(folder, 'create_board', {
      title: 'DirectVideo',
      request: 'Direct video test',
      outline: '## Clips\nIntro card',
    }, agent)
    expect(createdBoard.isError, createdBoard.text).toBe(false)

    const running = await findRunningVault(folder)
    const directFile = path.join(folder, 'boards', 'DirectVideo.board.jsonl')
    const directRead = readBoardFile(fs.readFileSync(directFile, 'utf8'))
    expect(directRead.ok).toBe(true)
    const toggle = await fetch(`${proc.url}/api/boards/${encodeURIComponent('DirectVideo.board.jsonl')}/direct-edits`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${running!.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: directRead.ok ? directRead.meta.id : '', enabled: true }),
    })
    expect(toggle.status).toBe(200)

    expect((await callTool(folder, 'preview_proposal', { board: 'DirectVideo' }, agent)).isError).toBe(false)
    const directChanges = [{ kind: 'add-video', file: clipPath, place: { in: 'Clips' } }]
    const directPrev = await callTool(folder, 'preview_proposal', { board: 'DirectVideo', changes: directChanges }, agent)
    expect(directPrev.isError, directPrev.text).toBe(false)
    const directFollow = await callTool(folder, 'follow_up', {
      board: 'DirectVideo',
      reason: 'Add video clip directly',
      changes: directChanges,
    }, agent)
    expect(directFollow.isError, directFollow.text).toBe(false)

    const afterDirect = readBoardFile(fs.readFileSync(directFile, 'utf8'))
    expect(afterDirect.ok).toBe(true)
    if (!afterDirect.ok) throw new Error('expected DirectVideo')
    const directVid = afterDirect.board.objects.find((o): o is VideoRecord => o.type === 'video')!
    expect(directVid).toBeTruthy()
    expect(directVid.posterAssetId).toBeTruthy()
    expect(directVid.keyframeAssetIds?.length).toBeGreaterThanOrEqual(1)
  } finally {
    await ctx.close()
    await proc.stop().catch(() => proc.kill())
    cache.release()
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
