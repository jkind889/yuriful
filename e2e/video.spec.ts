import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { InboxItem } from '../src/model/inbox.ts'
import type { ObjectRecord, VideoRecord } from '../src/model/types.ts'
import { readBoardOnDisk, readVaultToken, waitForBoardReady, withBoardsVault } from './boardPages.ts'
import { test, expect } from './fixtures.ts'
import {
  dbVersion, drag, openApp, openBlank, pollForSave, quickBoardSaves, redoButton, sceneToPage,
  seedRaw, snapshotIdb, storedDoc, storedWhen, undoButton, waitAutosaveQuiet, waitSaved,
} from './helpers.ts'
import { listVaultAssets, waitVaultSaved } from './vaultProcess.ts'
import { animatedGif, badMp4, videoFile } from './videoFixture.ts'

// Keep the recording in one worker. Each test still gets its own storage.
test.describe.configure({ mode: 'default' })

const seed = { title: 'Clips', id: 'board-clips', fileName: 'Clips.board.jsonl' }
const card = (page: Page) => page.locator('.scene-video')
const row = (page: Page, id: string) => page.locator(`[data-layer-id="${id}"]`)
const inspector = (page: Page, name: string) => page.locator('.inspector').getByRole('button', { name, exact: true })

async function openEmpty(page: Page) {
  await page.goto('/')
  await waitForBoardReady(page)
}

async function importClip(page: Page) {
  const file = await videoFile(page)
  await page.getByTestId('image-input').setInputFiles(file)
  await expect(card(page)).toBeVisible()
  return file
}

// The transparent Fabric canvas takes the pointer over the painted card.
async function centre(item: Locator) {
  const box = (await item.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function expectColour(image: Locator, colour: 'red' | 'blue') {
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => {
    if (!img.naturalWidth) return
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.drawImage(img, 0, 0, 1, 1)
    const [r, , b] = ctx.getImageData(0, 0, 1, 1).data
    if (r! - b! > 100) return 'red'
    if (b! - r! > 100) return 'blue'
  })).toBe(colour)
}

function firstVideo(objects: ObjectRecord[]) {
  const clip = objects[0]
  if (clip?.type !== 'video') throw Error('Expected a saved video')
  return clip
}

function checkClip(clip: VideoRecord) {
  expect(clip).toMatchObject({ type: 'video', sourceWidth: 320, sourceHeight: 180, posterAssetId: expect.any(String) })
  expect(clip.durationSec).toBeGreaterThan(0.5)
  // Three samples for this short clip, in addition to its poster and original file.
  expect(clip.keyframeAssetIds).toHaveLength(3)
  expect(new Set([clip.assetId, clip.posterAssetId, ...clip.keyframeAssetIds!]).size).toBe(5)
}

async function checkRange(page: Page, url: string, bytes: Buffer) {
  const range = await page.request.get(url, { headers: { Range: 'bytes=4-19' } })
  expect(range.status()).toBe(206)
  expect(range.headers()).toMatchObject({ 'accept-ranges': 'bytes', 'content-range': `bytes 4-19/${bytes.length}` })
  expect(await range.body()).toEqual(bytes.subarray(4, 20))
}

test('a folder board restores the poster and Layers without downloading the clip', { tag: '@board-order' }, async ({ browser }, info) => {
  await withBoardsVault(browser, { boards: [seed], quickSaves: info }, async ({ page, vault, errors }) => {
    await page.goto(vault.url + '/b/Clips')
    await waitForBoardReady(page, seed.title)
    await expect(page.getByTestId('image-input')).toHaveAttribute('accept', 'image/*,video/mp4,video/webm')
    const file = await importClip(page)
    await waitVaultSaved(page, vault.folderName)
    const objects = readBoardOnDisk(vault.folder, seed.fileName).parsed.board.objects
    expect(objects).toHaveLength(1)
    const clip = firstVideo(objects)
    checkClip(clip)
    const asset = listVaultAssets(vault.folder).find(name => name.endsWith('.webm'))!
    expect(fs.readFileSync(path.join(vault.folder, 'assets', asset))).toEqual(file.buffer)
    const layer = row(page, clip.id)
    await expectColour(card(page).locator('img'), 'red')
    await expectColour(layer.locator('.layer-thumb-video img'), 'red')
    await expect(layer.getByTestId('layer-video-badge')).toBeVisible()

    const methods: string[] = []
    const url = vault.url + '/api/assets/' + encodeURIComponent(asset)
    page.on('request', req => {
      if (req.url() === url) methods.push(req.method())
    })
    await page.reload()
    await waitForBoardReady(page, seed.title)
    await expectColour(card(page).locator('img'), 'red')
    await expect(card(page).locator('.scene-video-badge')).toBeVisible()
    await expect(card(page).locator('video')).toHaveCount(0)
    expect(methods).toContain('HEAD')
    expect(methods).not.toContain('GET')
    await checkRange(page, url, file.buffer)
    expect(errors).toEqual([])
  })
})

test.describe('in this browser', () => {
  test.beforeEach(quickBoardSaves)

  test('hover shows controls without auto-playing after a version 5 reload; clicking Play plays until Pause', async ({ page }) => {
    await openEmpty(page)
    const file = await importClip(page)
    await waitSaved(page)
    expect(await dbVersion(page)).toBe(5)
    const doc = await storedDoc(page)
    expect(doc.version).toBe(5)
    const clip = firstVideo(doc.objects as ObjectRecord[])
    checkClip(clip)
    const saved = await snapshotIdb(page)
    expect(saved.assets[clip.assetId]).toMatchObject({ type: file.mimeType, len: file.buffer.length })
    await page.reload()
    await waitForBoardReady(page, doc.title)
    await expectColour(card(page).locator('img'), 'red')
    const pt = await centre(card(page))
    await page.mouse.move(pt.x, pt.y)
    const player = card(page).locator('video')
    await expect(page.getByTestId('video-controls')).toBeVisible()
    await expect(player).toHaveCount(0)
    await page.getByTestId('video-play-btn').click()
    await expect(player).toBeVisible()
    await expect(player).toHaveJSProperty('muted', true)
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
    // Leaving hover keeps playback running until Pause is clicked.
    await page.mouse.move(2, 2)
    await expect(player).toBeVisible()
    await expect(player).toHaveJSProperty('paused', false)
    await page.mouse.move(pt.x, pt.y)
    await page.getByTestId('video-play-btn').click()
    await expect(player).toHaveJSProperty('paused', true)
    await page.mouse.move(2, 2)
    await expect(player).toHaveCount(0)
    await expectColour(card(page).locator('img'), 'red')
    expect(await snapshotIdb(page)).toEqual(saved)
  })

  test('scrub to blue, change the poster, undo and redo it, then trim and reopen', async ({ page }) => {
    await openEmpty(page)
    await importClip(page)
    await waitSaved(page)
    const saved = async () => firstVideo((await storedDoc(page)).objects as ObjectRecord[])
    const original = await saved()
    const layer = row(page, original.id)
    await layer.click()
    await expect(page.locator('.inspector-title')).toHaveText('Video')
    await expect(page.getByTestId('video-controls')).toBeVisible()
    await expect(page.getByTestId('video-time')).toContainText(':')
    await expect(page.getByTestId('video-mute-btn')).toBeVisible()
    const play = page.getByTestId('video-play-btn')
    const player = card(page).locator('video')
    await play.click()
    await expect(player).toBeVisible()
    await expect(player).toHaveJSProperty('paused', false)
    await page.getByTestId('inspector-video-mute').click()
    await expect(player).toHaveJSProperty('muted', false)
    await play.click()
    await expect(player).toHaveJSProperty('paused', true)
    await page.getByTestId('inspector-video-loop').click()
    await pollForSave(saved).toMatchObject({ loop: false, muted: false })
    const scrub = page.getByTestId('video-scrub')
    const box = (await scrub.boundingBox())!
    await scrub.click({ position: { x: box.width * 0.8, y: box.height / 2 } })
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.seeking ? 0 : v.currentTime / v.duration)).toBeGreaterThan(0.65)
    await page.getByTestId('video-set-poster').click()
    const poster = card(page).locator('img')
    await expectColour(poster, 'blue')
    await pollForSave(async () => (await saved()).posterAssetId).not.toBe(original.posterAssetId)
    const changed = await saved()
    expect(changed.posterAssetId).toBeTruthy()
    expect(changed.assetId).toBe(original.assetId)
    await undoButton(page).click()
    await expectColour(poster, 'red')
    await pollForSave(saved).toMatchObject({ posterAssetId: original.posterAssetId })
    await redoButton(page).click()
    await expectColour(poster, 'blue')
    await pollForSave(saved).toMatchObject({ posterAssetId: changed.posterAssetId })

    await layer.click()
    const start = page.getByTestId('video-trim-start')
    const end = page.getByTestId('video-trim-end')
    await expect(page.getByTestId('video-trim-set-in')).toBeVisible()
    await expect(page.getByTestId('video-trim-set-out')).toBeVisible()
    await start.fill('0.2')
    await start.blur()
    await end.fill('0.9')
    await end.blur()
    await pollForSave(saved).toMatchObject({ trimStartSec: 0.2, trimEndSec: 0.9 })
    await waitSaved(page)
    await page.reload()
    await waitForBoardReady(page)
    await layer.click()
    await expectColour(poster, 'blue')
    expect(Number(await start.inputValue())).toBe(0.2)
    expect(Number(await end.inputValue())).toBe(0.9)
    await page.getByTestId('video-trim-clear').click()
    await pollForSave(async () => {
      const clip = await saved()
      return [clip.trimStartSec, clip.trimEndSec]
    }).toEqual([undefined, undefined])
  })

  test('lock a video, then move it with its caption into a frame, duplicate, delete and undo', async ({ page }) => {
    const viewport = { zoom: 1, panX: 0, panY: 0 }
    const frame = { id: 'frame', name: 'Cuts', left: 80, top: 100, width: 400, height: 350 }
    await openBlank(page)
    await seedRaw(page, 2, { version: 2, title: 'Shots', viewport, frames: [frame], objects: [] })
    await openApp(page)
    await importClip(page)
    const id = (await card(page).getAttribute('data-id'))!
    await inspector(page, 'Lock').click()
    await expect(page.locator('.inspector-title')).toHaveText('Video · Locked')
    await page.keyboard.press('Delete')
    const locked = await storedWhen(page, d => d.objects[0]?.locked === true)
    expect(locked.objects[0]?.frameId).toBeUndefined()
    await inspector(page, 'Unlock').click()
    await inspector(page, 'Add caption').click()
    await expect(page.locator('.scene-layer .ProseMirror[contenteditable=true]')).toBeFocused()
    await page.keyboard.type('Cut to blue')
    await page.keyboard.press('Escape')
    const at = await sceneToPage(page, viewport)
    await drag(page, await centre(card(page)), at(280, 240))
    const moved = await storedWhen(page, d => d.objects.length === 2 && d.objects.every(o => o.frameId === frame.id))
    expect(moved.objects.find(o => o.id === id)?.left).toBeLessThan(locked.objects[0]!.left)
    expect(moved.objects).toContainEqual(expect.objectContaining({ captionOf: id, text: 'Cut to blue' }))

    await row(page, id).click()
    await page.keyboard.press('Control+d')
    await expect(card(page)).toHaveCount(2)
    const copied = await storedWhen(page, d => d.objects.length === 4)
    const copy = copied.objects.find(o => o.id !== id && o.assetId === locked.objects[0]!.assetId)!
    expect(copy).toMatchObject({ type: 'video', frameId: frame.id })
    expect(copied.objects).toContainEqual(expect.objectContaining({ captionOf: copy.id, text: 'Cut to blue', frameId: frame.id }))
    await page.keyboard.press('Delete')
    await expect(card(page)).toHaveCount(1)
    await storedWhen(page, d => d.objects.length === 2 && d.objects.some(o => o.id === id))
    await undoButton(page).click()
    await expect(card(page)).toHaveCount(2)
    await pollForSave(() => storedDoc(page)).toEqual(copied)
  })

  test('ten playing cards evict the two oldest players and leave their posters', async ({ page }) => {
    await openEmpty(page)
    await importClip(page)
    for (let i = 1; i < 10; i++) await page.keyboard.press('Control+d')
    await expect(card(page)).toHaveCount(10)
    const ids = await card(page).evaluateAll(cards => cards.map(c => c.getAttribute('data-id')!))
    // Hover alone releases a player on leave. Use Layers to reach covered cards
    // and press Play to keep each running as we move on to the next.
    for (const [i, id] of ids.entries()) {
      await row(page, id).click()
      await page.getByTestId('inspector-video-play').click()
      const player = page.locator(`.scene-video[data-id="${id}"] video`)
      await expect(player).toBeVisible()
      await expect(player).toHaveJSProperty('paused', false)
      await expect(card(page).locator('video')).toHaveCount(Math.min(i + 1, 8))
    }
    for (const id of ids.slice(0, 2)) {
      const evicted = page.locator(`.scene-video[data-id="${id}"]`)
      await expect(evicted.locator('video')).toHaveCount(0)
      await expectColour(evicted.locator('img'), 'red')
      await expect(evicted.locator('.scene-video-badge')).toBeVisible()
    }
  })

  test('an unreadable MP4 and a video one byte over 50 MB leave the existing board intact', async ({ page }, info) => {
    await openEmpty(page)
    await importClip(page)
    await waitSaved(page)
    const before = await snapshotIdb(page)
    const picker = page.getByTestId('image-input')
    const toast = page.locator('.toast-error')
    await picker.setInputFiles(badMp4)
    await expect(toast).toContainText(/bad\.mp4.*unsupported video codec/i)
    await expect(card(page)).toHaveCount(1)
    // Build a real File in the page without transferring 50 MB through the test runner.
    await picker.evaluate((input: HTMLInputElement) => {
      const mb = new Blob([new Uint8Array(1024 * 1024)])
      const transfer = new DataTransfer()
      transfer.items.add(new File([...Array(50).fill(mb), 'x'], 'large.webm', { type: 'video/webm' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await expect(toast).toContainText(/large\.webm.*50 MB/i)
    await waitAutosaveQuiet(page, info)
    await expect(card(page)).toHaveCount(1)
    await expectColour(card(page).locator('img'), 'red')
    expect(await snapshotIdb(page)).toEqual(before)
    await undoButton(page).click()
    await expect(card(page)).toHaveCount(0)
  })

  test('click Play plays until Pause, trim bounds stay tight, and partly offscreen cards keep controls clickable above the bottom dock', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openEmpty(page)
    await importClip(page)
    await waitSaved(page)
    const pt = await centre(card(page))
    await page.mouse.move(pt.x, pt.y)
    const player = card(page).locator('video')
    await expect(page.getByTestId('video-controls')).toBeVisible()
    await expect(player).toHaveCount(0)
    await page.getByTestId('video-play-btn').click()
    await expect(player).toBeVisible()
    await expect(player).toHaveJSProperty('paused', false)
    await page.getByTestId('video-play-btn').click()
    await expect(player).toHaveJSProperty('paused', true)
    await expect(page.getByTestId('video-play-btn')).toHaveAttribute('aria-label', 'Play video')

    // Trim Out stays enforced frame-by-frame for both looping and non-looping playback.
    const saved = async () => firstVideo((await storedDoc(page)).objects as ObjectRecord[])
    const clip = await saved()
    await row(page, clip.id).click()
    const start = page.getByTestId('video-trim-start')
    const end = page.getByTestId('video-trim-end')
    await start.fill('0.05')
    await start.blur()
    await end.fill('0.2')
    await end.blur()
    await pollForSave(saved).toMatchObject({ trimStartSec: 0.05, trimEndSec: 0.2 })
    await page.getByTestId('inspector-video-play').click()
    const maxLoopTime = await player.evaluate((v: HTMLVideoElement) => new Promise<number>((resolve) => {
      let max = 0
      const finishAt = performance.now() + 450
      const step = () => {
        if (v.currentTime > max) max = v.currentTime
        if (performance.now() < finishAt) requestAnimationFrame(step)
        else resolve(max)
      }
      requestAnimationFrame(step)
    }))
    expect(maxLoopTime).toBeLessThanOrEqual(0.24)
    await page.getByTestId('inspector-video-loop').click()
    await end.fill('0.4')
    await end.blur()
    await pollForSave(saved).toMatchObject({ loop: false, trimEndSec: 0.4 })
    await page.getByTestId('inspector-video-play').click()
    await expect(player).toHaveJSProperty('paused', true)
    expect(await player.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThanOrEqual(0.42)

    // Pan the card partly off the bottom edge and hover its visible slice: controls stay inside the viewport and clickable above the bottom dock.
    await page.keyboard.down('Space')
    await drag(page, { x: 200, y: 200 }, { x: 200, y: 550 })
    await page.keyboard.up('Space')
    const box = (await card(page).boundingBox())!
    expect(box.y).toBeLessThan(800)
    expect(box.y + box.height).toBeGreaterThan(800)
    await page.mouse.move(box.x + box.width / 2, Math.min(box.y + 40, 720))
    const controls = page.getByTestId('video-controls')
    await expect(controls).toBeVisible()
    const ctrlBox = (await controls.boundingBox())!
    expect(ctrlBox.y).toBeGreaterThanOrEqual(0)
    expect(ctrlBox.y + ctrlBox.height).toBeLessThanOrEqual(800)
    // Verify the bottom dock does not intercept clicks on the scrub track.
    const scrub = page.getByTestId('video-scrub')
    const sBox = (await scrub.boundingBox())!
    await page.mouse.click(sBox.x + sBox.width * 0.5, sBox.y + sBox.height / 2)
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.1)
  })

  test('animated GIF freezes on frame 1 at rest and plays until paused from hover or Inspector while staying an ImageRecord', async ({ page }) => {
    await openEmpty(page)
    await page.getByTestId('image-input').setInputFiles(animatedGif)
    const gifCard = page.locator('.scene-image[data-animated="true"]')
    await expect(gifCard).toBeVisible()
    await expect(gifCard).toHaveAttribute('data-playing', 'false')
    await expect(gifCard.locator('.scene-video-badge')).toHaveText('▶ GIF')
    await expectColour(gifCard.locator('img'), 'red')
    await waitSaved(page)
    const doc = await storedDoc(page)
    expect(doc.objects[0]).toMatchObject({ type: 'image' })
    const stillSrc = await gifCard.locator('img').getAttribute('src')

    // Hover reveals compact Play GIF pill without auto-playing; clicking Play keeps playing after pointer leaves.
    const pt = await centre(gifCard)
    await page.mouse.move(pt.x, pt.y)
    await expect(page.getByTestId('video-controls')).toBeVisible()
    await expect(page.getByTestId('video-play-btn')).toHaveAttribute('aria-label', 'Play GIF')
    await page.getByTestId('video-play-btn').click()
    await expect(gifCard).toHaveAttribute('data-playing', 'true')
    expect(await gifCard.locator('img').getAttribute('src')).not.toBe(stillSrc)
    await page.mouse.move(2, 2)
    await expect(gifCard).toHaveAttribute('data-playing', 'true')

    // Inspector shows Pause GIF and keeps Image tools (Crop) intact.
    await row(page, doc.objects[0]!.id).click()
    await expect(page.getByTestId('inspector-gif-play')).toHaveText('Pause GIF')
    await expect(inspector(page, 'Crop image')).toBeVisible()
    await page.getByTestId('inspector-gif-play').click()
    await expect(gifCard).toHaveAttribute('data-playing', 'false')
    expect(await gifCard.locator('img').getAttribute('src')).toBe(stillSrc)
    await expect(page.getByTestId('inspector-gif-play')).toHaveText('Play GIF')
  })
})

test('a phone video gets its stills in Stash before placement on the folder board', { tag: '@board-order' }, async ({ browser }, info) => {
  await withBoardsVault(browser, { boards: [seed], quickSaves: info }, async ({ page, vault, errors }) => {
    const file = await videoFile(page)
    const url = vault.url + '/api/stash/video'
    const response = await page.request.post(url, {
      headers: {
        Authorization: 'Bearer ' + readVaultToken(vault.folder),
        'X-Yuriful-Agent': 'Phone', 'X-Yuriful-Name': encodeURIComponent(file.name), 'Content-Type': file.mimeType,
      },
      data: file.buffer,
    })
    expect(response.status()).toBe(200)
    const { item } = await response.json() as { item: InboxItem }
    const capture = () => JSON.parse(fs.readFileSync(path.join(vault.folder, 'stash', '.captures', item.id + '.json'), 'utf8')) as InboxItem
    expect(capture()).toMatchObject({ source: 'Phone', video: { asset: item.id, size: file.buffer.length } })
    expect(capture().video?.posterAsset).toBeUndefined()
    expect(capture().video?.keyframeAssets).toBeUndefined()

    await page.goto(vault.url + '/b/Clips')
    await waitForBoardReady(page, seed.title)
    const stream = url + '/' + item.id
    expect((await page.request.head(stream)).status()).toBe(200)
    await checkRange(page, stream, file.buffer)
    await page.getByRole('button', { name: 'Stash', exact: true }).click()
    const tile = page.locator('.inbox-card').filter({ hasText: 'Phone' })
    await expect.poll(() => capture().video, { timeout: 10_000 }).toMatchObject({
      width: 320, height: 180, posterAsset: expect.any(String), keyframeAssets: expect.any(Array),
    })
    const meta = capture().video!
    expect(meta.keyframeAssets).toHaveLength(3)
    expect(meta.durationSec).toBeGreaterThan(0.5)
    await expectColour(tile.locator('img'), 'red')
    await expect(tile).toHaveAttribute('draggable', 'true')
    await tile.dragTo(page.locator('.canvas-host'), { targetPosition: { x: 520, y: 280 } })
    await expect(tile).toHaveCount(0)
    await expectColour(card(page).locator('img'), 'red')
    await waitVaultSaved(page, vault.folderName)
    const objects = readBoardOnDisk(vault.folder, seed.fileName).parsed.board.objects
    expect(objects).toMatchObject([{
      type: 'video', id: 'inbox-' + item.id, assetId: item.id, posterAssetId: meta.posterAsset,
      keyframeAssetIds: meta.keyframeAssets, durationSec: meta.durationSec,
    }])
    await page.reload()
    await waitForBoardReady(page, seed.title)
    await expectColour(card(page).locator('img'), 'red')
    expect(errors).toEqual([])
  })
})
