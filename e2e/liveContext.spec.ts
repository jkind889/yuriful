/**
 * Real-browser tests of the live link (agent canvas, Slice 6 plan, rules L8 to L11; spec rules 31 to
 * 33, section 7.1 V1 and V2): "Show labels" on the canvas, the header's connected agents and their
 * pulse, `live_context` and `read_picture` against a real tab, and the saved picture once the tab has
 * closed.
 *
 * Every test starts its own vault server on its own temporary folder and free port
 * (`e2e/vaultProcess.ts`), drives a real Chromium tab on it, calls the agent tools in this process
 * as an agent's client would, and cleans up in `finally`.
 */
import { acquireWarmedContext, expect, test } from './fixtures.ts'
import type { Browser, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import WebSocket from 'ws'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { findRunningVault } from '../server/local.ts'
import { pictureInfo } from '../server/previews.ts'
import { CONTENT_NOTICE, callTool } from '../server/readingTools.ts'
import { APP_READY_MS, drag, quickBoardSaves, sceneToPage } from './helpers.ts'
import { openBoardAddress, readVaultBoard, snapshotVaultHistory, startVaultProcess, waitVaultSaved } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const UNIT = { zoom: 1, panX: 0, panY: 0 }
const FILE = 'Live board.board.jsonl'

const text = (id: string, words: string, left: number, top: number, code: string, frameId?: string): BoardState['objects'][number] => ({
  type: 'text', id, left, top, angle: 0, text: words, fontSize: 16, width: 160, code, ...(frameId !== undefined && { frameId }),
})

const BOARD: BoardState = {
  title: 'Live board',
  frames: [{ id: 'f-covers', name: 'Covers', left: 40, top: 60, width: 400, height: 300, code: 'K4' }],
  objects: [text('t-note', 'Warm grain', 80, 140, 'Q7', 'f-covers'), text('t-loose', 'Loose note', 600, 140, 'M6'), text('t-far', 'Far away', 5000, 5000, 'R3')],
}

async function withLiveVault(browser: Browser, run: (env: { vault: VaultProcess; page: Page; close: () => Promise<void> }) => Promise<void>) {
  const seed = writeBoardFile(BOARD, { id: 'b-live', savedBy: 'test' })
  if (seed === null) throw new Error('the seed board would not load')
  const vault = await startVaultProcess({ seedBoardFile: { fileName: FILE, text: seed } })
  const context = (await acquireWarmedContext(browser)) ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await quickBoardSaves({ page }, test.info())
    await openBoardAddress(page, vault)
    await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
    await expect(page.locator('.scene-layer [data-id="t-loose"]')).toBeVisible()
    await run({ vault, page, close: () => context.close() })
    expect(errors).toEqual([])
  } finally {
    try {
      await context.close()
    } finally {
      await vault.cleanup()
    }
  }
}

async function showLabels(page: Page) {
  await page.getByRole('button', { name: 'Canvas options', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Show labels' }).check()
  await page.getByRole('button', { name: 'Canvas options', exact: true }).click()
}

/** Where an item's box is drawn, in page pixels. */
async function boxOf(page: Page, id: string) {
  const box = await page.locator(`.scene-layer [data-id="${id}"]`).boundingBox()
  if (!box) throw new Error(`no box for ${id}`)
  return box
}

/** The tab's live context as the server holds it, once it says `test` of it. */
async function contextWhen(vault: VaultProcess, test: (c: Record<string, unknown>) => boolean) {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  let last: unknown = null
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`http://127.0.0.1:${running.port}/api/live/context`, { headers: { Authorization: `Bearer ${running.token}` } })
    last = await res.json()
    const answer = last as { ok: boolean; context?: Record<string, unknown> }
    if (answer.ok && answer.context && test(answer.context)) return answer.context
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`the context never came: ${JSON.stringify(last)}`)
}

const sameIds = (want: string[]) => (c: Record<string, unknown>) => JSON.stringify([...(c.selectedIds as string[])].sort()) === JSON.stringify([...want].sort())

async function agent(vault: VaultProcess, name: string): Promise<WebSocket> {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const ws = new WebSocket(`ws://127.0.0.1:${running.port}/api/live?role=agent&name=${encodeURIComponent(name)}`, { headers: { Authorization: `Bearer ${running.token}` } })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  return ws
}

test('V2, L10: "Show labels" draws each code at its item’s top-left, lets presses and drags through, and saves nothing by itself', async ({ browser }) => {
  await withLiveVault(browser, async ({ vault, page }) => {
    await waitVaultSaved(page, vault.folderName).catch(() => {})
    await page.waitForTimeout(2000) // anything the opening saves has gone
    const board = readVaultBoard(vault.folder)!.text
    const history = snapshotVaultHistory(vault.folder)

    await expect(page.locator('.label-pill')).toHaveCount(0)
    await showLabels(page)
    const pill = (code: string) => page.locator('.label-pill', { hasText: new RegExp(`^${code}$`) })
    await expect(pill('K4')).toBeVisible()
    await expect(pill('Q7')).toBeVisible()
    await expect(pill('M6')).toBeVisible()
    await expect(pill('R3')).toHaveCount(0) // far out of view
    // Dark, upright, at the top-left of each item.
    const host = (await page.locator('.canvas-host').boundingBox())!
    const at = await sceneToPage(page, UNIT)
    const k4 = (await pill('K4').boundingBox())!
    expect(Math.abs(k4.x - at(40, 60).x)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(k4.y - at(40, 60).y)).toBeLessThanOrEqual(1.5)
    const note = await boxOf(page, 't-note')
    const q7 = (await pill('Q7').boundingBox())!
    expect(Math.abs(q7.x - note.x)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(q7.y - note.y)).toBeLessThanOrEqual(1.5)
    expect(await pill('K4').evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color, getComputedStyle(el).pointerEvents])).toEqual(['rgb(20, 24, 32)', 'rgb(255, 255, 255)', 'none'])
    expect(host.width).toBeGreaterThan(0)

    // Switching labels on writes nothing.
    await page.waitForTimeout(1500)
    expect(readVaultBoard(vault.folder)!.text).toBe(board)
    expect(snapshotVaultHistory(vault.folder)).toBe(history)

    // A press on a pill reaches the card under it.
    await page.mouse.click(q7.x + 4, q7.y + 4)
    await contextWhen(vault, sameIds(['t-note']))

    // A drag moves the card, and its pill with it, in step.
    const loose = await boxOf(page, 't-loose')
    await drag(page, { x: loose.x + loose.width / 2, y: loose.y + loose.height / 2 }, { x: loose.x + loose.width / 2 + 120, y: loose.y + loose.height / 2 + 40 })
    await expect.poll(async () => Math.round((await pill('M6').boundingBox())!.x - (await boxOf(page, 't-loose')).x)).toBe(0)
    expect(Math.round((await boxOf(page, 't-loose')).x - loose.x)).toBe(120)
    await waitVaultSaved(page, vault.folderName)
    await expect.poll(() => readVaultBoard(vault.folder)!.parsed.board.objects.find((o) => o.id === 't-loose')?.left).toBe(720)

    // Zooming keeps the pill the same size, at the item's corner.
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await expect.poll(async () => Math.round((await pill('Q7').boundingBox())!.x - (await boxOf(page, 't-note')).x)).toBe(0)
    expect(Math.round((await pill('Q7').boundingBox())!.height)).toBe(Math.round(q7.height))

    // Off again: no pills.
    await page.getByRole('button', { name: 'Canvas options', exact: true }).click()
    await page.getByRole('checkbox', { name: 'Show labels' }).uncheck()
    await expect(page.locator('.label-pill')).toHaveCount(0)
  })
})

test('V1, L9: the header names connected agents, pulses when one reads, and clears when they go', async ({ browser }) => {
  await withLiveVault(browser, async ({ vault, page }) => {
    const status = page.locator('.agent-status')
    await expect(status).toHaveCount(0)
    const codex = await agent(vault, 'Codex')
    await expect(status).toHaveText('Codex connected')
    const claude = await agent(vault, 'Claude Code')
    await expect(status).toHaveText('2 agents connected')
    await expect(status).toHaveAttribute('title', 'Codex, Claude Code')

    // The header never takes the focus from what the person was doing.
    const title = page.getByRole('textbox', { name: 'Board title', exact: true })
    await title.focus()

    await expect(page.locator('.agent-dot.is-pulse')).toHaveCount(0)
    await contextWhen(vault, () => true)
    const read = await callTool(vault.folder, 'live_context', {}, { agent: 'Codex' })
    expect(read.isError).toBe(false)
    await expect(page.locator('.agent-dot.is-pulse')).toHaveCount(1)
    await expect(page.locator('.agent-dot.is-pulse')).toHaveCount(0, { timeout: 3000 })
    const pic = await callTool(vault.folder, 'read_picture', { target: 'K4', width: 256 }, { agent: 'Claude Code' })
    expect(pic.isError).toBe(false)
    await expect(page.locator('.agent-dot.is-pulse')).toHaveCount(1)
    await expect(title).toBeFocused()

    codex.close()
    await expect(status).toHaveText('Claude Code connected')
    claude.terminate()
    await expect(status).toHaveCount(0)
  })
})

test('L11, spec rule 31: live_context gives exactly the selection and what is in view', { tag: '@vault-process' }, async ({ browser }) => {
  await withLiveVault(browser, async ({ vault, page }) => {
    const note = await boxOf(page, 't-note')
    const loose = await boxOf(page, 't-loose')
    await page.mouse.click(note.x + 10, note.y + 8)
    await page.keyboard.down('Shift')
    await page.mouse.click(loose.x + 10, loose.y + 8)
    await page.keyboard.up('Shift')
    await contextWhen(vault, sameIds(['t-note', 't-loose']))

    const res = await callTool(vault.folder, 'live_context', {})
    expect(res).toEqual({
      isError: false,
      text: [
        `${CONTENT_NOTICE}`,
        '',
        `Board: “Live board” (\`${FILE}\`)`,
        '',
        '## Selected (2)',
        '',
        'Warm grain',
        '[Q7] ^t-note',
        '',
        'Loose note',
        '[M6] ^t-loose',
        '',
        '## In view (3)',
        '',
        '- frame “Covers” [K4] (^f-covers)',
        '- text [Q7] (^t-note): Warm grain',
        '- text [M6] (^t-loose): Loose note',
        '',
      ].join('\n'),
    })

    // Nothing selected, after Escape: said so, never guessed.
    await page.keyboard.press('Escape')
    await contextWhen(vault, sameIds([]))
    expect((await callTool(vault.folder, 'live_context', {})).text).toContain('## Selected (0)\n\nNothing is selected.\n')
  })
})

test('L11, spec rules 32 and 33: read_picture draws a frame, the selection and the view live with labels, then the saved picture once the tab has closed', { tag: '@vault-process' }, async ({ browser }) => {
  await withLiveVault(browser, async ({ vault, page, close }) => {
    await contextWhen(vault, () => true)
    const webpOf = (data: string) => pictureInfo(Buffer.from(data, 'base64'))

    const frame = await callTool(vault.folder, 'read_picture', { target: 'K4' })
    expect(frame.isError).toBe(false)
    expect(frame.image?.mimeType).toBe('image/webp')
    expect(webpOf(frame.image!.data)).toEqual({ type: 'image/webp', width: 1024, height: 768 })
    expect(frame.text).toBe(
      `${CONTENT_NOTICE}\n\nPicture of “K4” on “Live board” (\`${FILE}\`), 1024 × 768 pixels, drawn now by the open Yuriful tab.\n\nLabels drawn on it:\n- K4: frame “Covers” [K4] (^f-covers)\n- Q7: text [Q7] (^t-note): Warm grain\n`,
    )

    // The label is drawn on the picture: a dark pill at the frame's corner, which the picture without labels does not have.
    const bare = await callTool(vault.folder, 'read_picture', { target: 'Covers', labels: false })
    expect(bare.text).toContain('No labels are drawn on it.')
    const corner = await page.evaluate(async ([a, b]) => {
      const pixel = async (data: string) => {
        const img = await createImageBitmap(await (await fetch(`data:image/webp;base64,${data}`)).blob())
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        const ctx = c.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        // The darkest pixel where the pill sits (2 px in from the corner, 18 px high).
        const d = ctx.getImageData(2, 2, 28, 18).data
        let darkest = 255
        for (let i = 0; i < d.length; i += 4) darkest = Math.min(darkest, Math.max(d[i]!, d[i + 1]!, d[i + 2]!))
        return darkest
      }
      return [await pixel(a!), await pixel(b!)]
    }, [frame.image!.data, bare.image!.data])
    expect(corner[0]).toBeLessThan(80)
    expect(corner[1]).toBeGreaterThan(180)

    // The selection, at the width asked for.
    const loose = await boxOf(page, 't-loose')
    await page.mouse.click(loose.x + 10, loose.y + 8)
    await contextWhen(vault, sameIds(['t-loose']))
    const sel = await callTool(vault.folder, 'read_picture', { target: 'selection', width: 512 })
    expect(sel.isError).toBe(false)
    expect(webpOf(sel.image!.data)?.width).toBe(512)
    expect(sel.text).toContain('- M6: text [M6] (^t-loose): Loose note')

    // The view: the canvas's proportions.
    const host = (await page.locator('.canvas-host').boundingBox())!
    const view = await callTool(vault.folder, 'read_picture', { target: 'viewport' })
    const size = webpOf(view.image!.data)!
    expect(size.width).toBe(1024)
    expect(Math.abs(size.height - Math.round((1024 * host.height) / host.width))).toBeLessThanOrEqual(2)

    // A target the tab cannot find is refused with its sentence.
    const none = await callTool(vault.folder, 'read_picture', { target: 'Z9' })
    expect(none).toEqual({ isError: true, text: `${CONTENT_NOTICE}\n\nNothing on this board has the id, label code or frame name “Z9”.` })

    // A change is saved; the frame's picture is drawn after it and kept in .yuriful/previews/.
    await drag(page, { x: loose.x + 10, y: loose.y + 8 }, { x: loose.x + 60, y: loose.y + 8 })
    await waitVaultSaved(page, vault.folderName)
    const index = path.join(vault.folder, '.yuriful', 'previews', 'b-live', 'index.json')
    await expect.poll(() => fs.existsSync(index) && 'f-covers' in (JSON.parse(fs.readFileSync(index, 'utf8')) as object), { timeout: 20_000 }).toBe(true)
    await page.waitForTimeout(1000)

    await close()
    await expect.poll(async () => (await callTool(vault.folder, 'live_context', {})).text).toBe(`${CONTENT_NOTICE}\n\nNo Yuriful tab is open on a board right now.`)
    // While Yuriful is running with no tab open, read_picture draws fresh from disk in the hidden browser with labels.
    const headless = await callTool(vault.folder, 'read_picture', { target: 'Covers' })
    expect(headless.isError, headless.text).toBe(false)
    expect(webpOf(headless.image!.data)?.type).toBe('image/webp')
    expect(headless.text).toBe(
      `${CONTENT_NOTICE}\n\nPicture of “Covers” on “Live board” (\`${FILE}\`), 1024 × 768 pixels, drawn now by Yuriful from the saved board.\n\nLabels drawn on it:\n- K4: frame “Covers” [K4] (^f-covers)\n- Q7: text [Q7] (^t-note): Warm grain\n`,
    )
    const view2 = await callTool(vault.folder, 'read_picture', { target: 'viewport' })
    expect(view2).toEqual({ isError: true, text: `${CONTENT_NOTICE}\n\nNo Yuriful tab is open on a board right now. A picture of the current view needs a Yuriful tab open on the board.` })

    // Once Yuriful stops, read_picture falls back to the saved frame preview with its age and no labels.
    await vault.stop()
    const saved = await callTool(vault.folder, 'read_picture', { target: 'Covers' })
    expect(saved.isError).toBe(false)
    expect(webpOf(saved.image!.data)?.type).toBe('image/webp')
    const entry = (JSON.parse(fs.readFileSync(index, 'utf8')) as Record<string, { updatedAt: number; width: number; height: number }>)['f-covers']!
    expect(saved.text).toBe(
      `${CONTENT_NOTICE}\n\nSaved picture of the frame “Covers” [K4] on “Live board” (\`${FILE}\`), ${entry.width} × ${entry.height} pixels, drawn ${new Date(entry.updatedAt).toISOString()} (less than a minute ago). The board has not changed since.\n\nYuriful is not running on ${vault.folderName}. This is the picture saved with the board; saved pictures have no labels drawn on them.\n`,
    )
  })
})

test('L8: a board kept in this browser opens no live link', async ({ page }) => {
  await quickBoardSaves({ page }, test.info())
  const links: string[] = []
  page.on('websocket', (ws) => links.push(ws.url()))
  await page.goto('/')
  await expect(page.locator('.toolbar')).toBeVisible({ timeout: APP_READY_MS })
  await page.waitForTimeout(1500)
  expect(links.filter((u) => u.includes('/api/live'))).toEqual([])
  await expect(page.locator('.agent-status')).toHaveCount(0)
})

test('L11: read_picture shows active text edits and mid-drag positions live', async ({ browser }) => {
  await withLiveVault(browser, async ({ vault, page }) => {
    await contextWhen(vault, () => true)
    const before = await callTool(vault.folder, 'read_picture', { target: 'K4', width: 512 })
    expect(before.isError).toBe(false)

    // Double-click Q7 ("Warm grain") and type new words without leaving text editing.
    const note = await boxOf(page, 't-note')
    await page.mouse.dblclick(note.x + 20, note.y + 10)
    await expect(page.locator('.ProseMirror')).toBeVisible()
    await page.keyboard.type(' — live draft')
    const duringEdit = await callTool(vault.folder, 'read_picture', { target: 'K4', width: 512 })
    expect(duringEdit.isError).toBe(false)
    expect(duringEdit.image!.data).not.toBe(before.image!.data)
    await page.keyboard.press('Escape')

    // Drag M6 ("Loose note") far away while still holding the mouse button; selection picture must still include M6.
    const loose = await boxOf(page, 't-loose')
    await page.mouse.move(loose.x + 20, loose.y + 10)
    await page.mouse.down()
    await page.mouse.move(loose.x + 20, loose.y + 260, { steps: 6 })
    await contextWhen(vault, sameIds(['t-loose']))
    const midDrag = await callTool(vault.folder, 'read_picture', { target: 'selection', width: 512 })
    await page.mouse.up()
    expect(midDrag.isError).toBe(false)
    expect(midDrag.text).toContain('- M6: text [M6] (^t-loose): Loose note')
  })
})
