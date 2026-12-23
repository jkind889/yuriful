/**
 * The phone view in a real browser ("Phone view" in docs/expected-behavior.md): V1 to V10, C1, C4, D1 to D4.
 *
 * Each test has its own folder and server, a 390 by 844 touch screen, and real touches sent through the
 * browser's own input (`Input.dispatchTouchEvent`), so that pointer events, capture and `touch-action` are
 * the browser's. The page never calls the Editor. With `link`, the phone goes through the real private link
 * (`phoneLink.ts`), as every phone does; without it the vault serves the page itself and takes it for a tab.
 */
import type { Browser, CDPSession, Page, WebSocketRoute } from '@playwright/test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { findRunningVault } from '../server/local.ts'
import { addressOf } from '../src/model/boardAddress.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { Proposal } from '../src/model/proposals/index.ts'
import type { ObjectRecord } from '../src/model/types.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import { textRevision } from '../src/persistence/sha256.ts'
import type { ImageAnswer, ProposalDraftAnswer, ProposalDraftRequest, SaveAnswer } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER, NEW_BOARD, VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { expect, test } from './fixtures.ts'
import { APP_READY_MS, pngBuffer } from './helpers.ts'
import { holdFileLikeAnotherProgram } from './boardPages.ts'
import { startPhoneLink } from './phoneLink.ts'
import type { PhoneLink } from './phoneLink.ts'
import { boardAddress, startVaultProcess, waitVaultSaved } from './vaultProcess.ts'
import type { VaultProcess } from './vaultProcess.ts'

const FILE = 'Harbour study.board.jsonl'
const ID = 'board-phone-view'
const SCREEN = { width: 390, height: 844 }
const COVER = { id: 'assetphonecover', name: 'cover.png', type: 'image/png' }
const NOTE = 'Tide notes.md'
/** How many times slower the board moves with `slow`, so that a finger is sure to land while it does. */
const SLOWER = 3

const card = (id: string, code: string, text: string, left: number, top: number, extra: object = {}): ObjectRecord =>
  ({ type: 'text', id, code, text, left, top, angle: 0, width: 300, fontSize: 24, surface: 'card', ...extra }) as ObjectRecord

/** Three frames in tour order (Morning, The water, Night), a picture with its caption, and a loose card. */
function harbour(): BoardState {
  return {
    title: 'Harbour study',
    frames: [
      { id: 'f-morning', name: 'Morning', code: 'F1', left: 0, top: 0, width: 1000, height: 700 },
      { id: 'f-water', name: 'The water', code: 'F2', left: 1200, top: 0, width: 1000, height: 700 },
      { id: 'f-night', name: 'Night', code: 'F3', left: 0, top: 900, width: 1000, height: 700 },
    ],
    objects: [
      { type: 'image', id: 'im-cover', code: 'K1', frameId: 'f-morning', assetId: COVER.id, left: 60, top: 80, angle: 0, scaleX: 2, scaleY: 2, sourceWidth: 200, sourceHeight: 140 },
      { type: 'text', id: 'cp-cover', code: 'C1', frameId: 'f-morning', captionOf: 'im-cover', text: 'Harbour at six', left: 60, top: 380, angle: 0, width: 400, fontSize: 24 },
      card('tx-sky', 'T1', 'Low cloud over the breakwater', 560, 100, { frameId: 'f-morning' }),
      card('tx-splash', 'T2', 'Splash height is about a metre', 1300, 120, { frameId: 'f-water' }),
      card('tx-loose', 'T3', 'Ask the harbour master', 1500, 1100),
    ],
  }
}

const seedText = (board: BoardState) => {
  const text = writeBoardFile(board, { id: ID, savedBy: 'test-seed' })
  if (text === null) throw new Error('The board could not be written.')
  return text
}

interface Env {
  vault: VaultProcess
  page: Page
  fingers: Fingers
}

async function onPhone(
  browser: Browser,
  run: (env: Env) => Promise<void>,
  opts: { board?: BoardState | null; notes?: Record<string, string>; open?: boolean; reduced?: boolean; link?: boolean; slow?: boolean } = {},
) {
  const board = opts.board === undefined ? harbour() : opts.board
  const vault = await startVaultProcess({
    folderName: 'Studio',
    ...(board && { seedBoardFile: { fileName: FILE, text: seedText(board) }, seedAssets: { [imageFileName(COVER)]: pngBuffer(200, 140) } }),
  })
  let link: PhoneLink | null = null
  const context = await browser.newContext({
    viewport: SCREEN,
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
    storageState: { cookies: [], origins: [] },
    ...(opts.reduced && { reducedMotion: 'reduce' as const }),
  })
  try {
    for (const [name, words] of Object.entries(opts.notes ?? {})) {
      fs.mkdirSync(path.join(vault.folder, 'notes'), { recursive: true })
      fs.writeFileSync(path.join(vault.folder, 'notes', name), words)
    }
    const page = await context.newPage()
    // Only the clock a move is timed by: the browser's own frames, and its own way to call one off, stay.
    if (opts.slow) await page.addInitScript((by) => {
      const real = performance.now.bind(performance)
      const start = real()
      performance.now = () => start + (real() - start) / by
    }, SLOWER)
    const fingers = new Fingers(await context.newCDPSession(page))
    if (opts.link) link = await startPhoneLink(vault.folder, test.info().project.use.baseURL!)
    if (opts.open !== false) await openBoard(page, vault, link)
    await run({ vault, page, fingers })
  } finally {
    await context.close()
    link?.close()
    await vault.cleanup()
  }
}

/** The same board open in a tab on the computer, beside the phone. */
async function onComputer(browser: Browser, vault: VaultProcess, run: (tab: Page) => Promise<void>, prepare?: (tab: Page) => Promise<void>) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  try {
    const tab = await context.newPage()
    await prepare?.(tab)
    await tab.goto(boardAddress(vault))
    await waitVaultSaved(tab, vault.folderName, APP_READY_MS)
    await expect(item(tab, 'tx-loose')).toBeVisible()
    await tab.getByRole('button', { name: 'Fit to content', exact: true }).click()
    await still(tab)
    await run(tab)
  } finally {
    await context.close()
  }
}
/** Has the phone look at the folder now, as it does when its network comes back, rather than at its next look. */
const lookNow = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event('online')))
/** Holds requests back until `release`. `held` settles when the first one waits. */
function hold() {
  let release = () => {}
  let arrived = () => {}
  const gate = new Promise<void>((done) => (release = done))
  const held = new Promise<void>((done) => (arrived = done))
  return { held, release, wait: () => (arrived(), gate) }
}

const phoneUrl = (vault: VaultProcess, at: string) => `${vault.url}/phone.html?at=${encodeURIComponent(at)}`

async function openBoard(page: Page, vault: VaultProcess, link: PhoneLink | null = null) {
  await page.goto(link ? link.url + addressOf(FILE) : phoneUrl(vault, addressOf(FILE)))
  await expect(page.locator('.phone-top h1')).not.toBeEmpty({ timeout: APP_READY_MS })
  await still(page)
}

/** Real touches, with a little time between the moves, as a finger's come. */
class Fingers {
  private readonly cdp: CDPSession
  constructor(cdp: CDPSession) {
    this.cdp = cdp
  }
  private send(type: 'touchStart' | 'touchMove' | 'touchEnd', points: ReadonlyArray<{ x: number; y: number; id?: number }>) {
    return this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ id: i, ...p })) })
  }
  async tap(x: number, y: number) {
    await this.send('touchStart', [{ x, y }])
    await this.send('touchEnd', [])
  }
  async drag(from: readonly [number, number], to: readonly [number, number], { steps = 8, wait = 12 } = {}) {
    await this.send('touchStart', [{ x: from[0], y: from[1] }])
    for (let i = 1; i <= steps; i++) {
      await this.send('touchMove', [{ x: from[0] + ((to[0] - from[0]) * i) / steps, y: from[1] + ((to[1] - from[1]) * i) / steps }])
      await new Promise((r) => setTimeout(r, wait))
    }
    await this.send('touchEnd', [])
  }
  /** A finger that lands and stays. */
  async hold(x: number, y: number) {
    await this.send('touchStart', [{ x, y }])
  }
  /** Two fingers around `mid`, from `a` apart to `b` apart. */
  async pinch(mid: readonly [number, number], a: number, b: number, { up = true } = {}) {
    const at = (d: number) => [{ x: mid[0] - d / 2, y: mid[1] }, { x: mid[0] + d / 2, y: mid[1] }]
    await this.send('touchStart', at(a))
    for (let i = 1; i <= 10; i++) {
      await this.send('touchMove', at(a + ((b - a) * i) / 10))
      await new Promise((r) => setTimeout(r, 12))
    }
    if (up) await this.send('touchEnd', [])
  }
  async lift() {
    await this.send('touchEnd', [])
  }
  /** Lifts the first of two fingers and moves the other, from `at` to `to`. */
  async leaveOne(first: readonly [number, number], at: readonly [number, number], to: readonly [number, number]) {
    await this.send('touchEnd', [{ x: first[0], y: first[1], id: 0 }])
    for (let i = 1; i <= 6; i++) await this.send('touchMove', [{ x: at[0] + ((to[0] - at[0]) * i) / 6, y: at[1] + ((to[1] - at[1]) * i) / 6, id: 1 }])
    await this.send('touchEnd', [])
  }
}

const item = (page: Page, id: string) => page.locator(`.scene-layer [data-id="${id}"]`)
const box = async (page: Page, id: string) => {
  const b = await item(page, id).boundingBox()
  if (!b) throw new Error(`${id} is not on the screen`)
  return b
}
/** Where everything on the board is on the screen. */
const where = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.scene-layer [data-id]')].map((el) => {
      const r = el.getBoundingClientRect()
      return [el.dataset.id, ...[r.left, r.top, r.width].map((n) => Math.round(n * 10) / 10)]
    }),
  )
/** Waits until nothing on the board moves. */
async function still(page: Page) {
  await expect(async () => {
    const a = JSON.stringify(await where(page))
    await page.waitForTimeout(70)
    expect(JSON.stringify(await where(page))).toBe(a)
  }).toPass({ timeout: 5000, intervals: [30] })
}
const centre = (b: { x: number; y: number; width: number; height: number }): [number, number] => [b.x + b.width / 2, b.y + b.height / 2]
const frameBar = (page: Page) => page.locator('.phone-frames')
const fit = (page: Page) => page.getByRole('button', { name: 'Fit whole board' })

async function expectWhole(page: Page) {
  await still(page)
  const [a, b, c] = [await box(page, 'f-morning'), await box(page, 'f-water'), await box(page, 'f-night')]
  expect(a.x).toBeGreaterThan(10)
  expect(a.x).toBeLessThan(15)
  expect(b.x + b.width).toBeGreaterThan(SCREEN.width - 15)
  expect(b.x + b.width).toBeLessThan(SCREEN.width - 10)
  const bar = (await page.locator('.phone-top').boundingBox())!
  expect(a.y).toBeGreaterThan(bar.y + bar.height)
  expect(c.y + c.height).toBeLessThan(SCREEN.height)
  await expect(frameBar(page)).toBeHidden()
}
async function expectFrame(page: Page, id: string, name: string, place: string) {
  await expect(frameBar(page)).toBeVisible()
  await expect(frameBar(page)).toContainText(name)
  await expect(frameBar(page)).toContainText(place)
  await still(page)
  const b = await box(page, id)
  expect(b.width).toBeGreaterThan(SCREEN.width - 30)
  expect(b.x).toBeGreaterThan(10)
}

/** Every file of the folder with a hash of its bytes. */
function listing(folder: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else out[path.relative(folder, full)] = createHash('sha1').update(fs.readFileSync(full)).digest('hex')
    }
  }
  walk(folder)
  return out
}
const boardPath = (vault: VaultProcess) => path.join(vault.folder, 'boards', FILE)
const objectsOnDisk = (vault: VaultProcess) => {
  const read = readBoardFile(fs.readFileSync(boardPath(vault), 'utf8'))
  if (!read.ok) throw new Error(read.detail)
  return read.board.objects
}
const wordsOnDisk = (vault: VaultProcess) => objectsOnDisk(vault).flatMap((o) => (o.type === 'text' ? [o.text] : []))

async function server(vault: VaultProcess) {
  const running = await findRunningVault(vault.folder)
  if (!running) throw new Error('Yuriful is not running')
  const base = `http://127.0.0.1:${running.port}`
  const res = await fetch(`${base}/api/vault`, { headers: { Authorization: `Bearer ${running.token}` } })
  const info = (await res.json()) as { vault: string }
  return { base, headers: { Authorization: `Bearer ${running.token}`, [VAULT_HEADER]: info.vault } }
}
async function propose(vault: VaultProcess, body: object): Promise<Proposal> {
  const { base, headers } = await server(vault)
  const res = await fetch(`${base}/api/boards/${encodeURIComponent(FILE)}/proposals`, {
    method: 'POST',
    headers: { ...headers, [AGENT_HEADER]: 'Claude', 'Content-Type': 'application/json' },
    body: JSON.stringify(body as ProposalDraftRequest),
  })
  const answer = (await res.json()) as ProposalDraftAnswer
  if (!answer.ok) throw new Error(JSON.stringify(answer))
  return answer.proposal
}
/** A save as the computer's own tab makes one, which the server tells phones of and no tab. */
async function saveOnComputer(vault: VaultProcess, change: (board: BoardState) => BoardState) {
  const { base, headers } = await server(vault)
  const now = fs.readFileSync(boardPath(vault), 'utf8')
  const read = readBoardFile(now)
  if (!read.ok) throw new Error(read.detail)
  const { title, frames, objects, wires, appearance } = read.board
  const text = seedText(change({ title, frames, objects, ...(wires && { wires }), ...(appearance && { appearance }) }))
  const res = await fetch(`${base}/api/boards/${encodeURIComponent(FILE)}/save`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ base: textRevision(now), id: ID, rev: textRevision(text), text, at: Date.now() }),
  })
  const answer = (await res.json()) as SaveAnswer
  if (!answer.ok) throw new Error(JSON.stringify(answer))
}
const withWords = (id: string, text: string) => (b: BoardState): BoardState => ({ ...b, objects: b.objects.map((o) => (o.id === id ? ({ ...o, text } as ObjectRecord) : o)) })

/** Every request that is not a read. */
function writesOf(page: Page) {
  const seen: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD') seen.push(`${r.method()} ${decodeURIComponent(new URL(r.url()).pathname)}`)
  })
  return seen
}

test.describe('V: the board', () => {
  test('opens whole, and Fit comes back to it @smoke', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      await expectWhole(page)
      await expect(fit(page)).toBeHidden()
      await fingers.drag([200, 600], [150, 700], { steps: 12, wait: 60 })
      await fit(page).tap()
      await expectWhole(page)
      expect(await page.evaluate(() => [document.scrollingElement!.scrollTop, document.scrollingElement!.scrollWidth, window.visualViewport!.scale])).toEqual([0, SCREEN.width, 1])
    })
  })

  test('zooms around what is between the fingers, and one finger carries on without a jump', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      const before = await box(page, 'f-water')
      const mid = centre(before)
      await fingers.pinch(mid, 60, 180, { up: false })
      await still(page)
      const after = await box(page, 'f-water')
      expect(after.width / before.width).toBeCloseTo(3, 1)
      expect(Math.abs(centre(after)[0] - mid[0])).toBeLessThan(1)
      expect(Math.abs(centre(after)[1] - mid[1])).toBeLessThan(1)
      const right = [mid[0] + 90, mid[1]] as const
      await fingers.leaveOne([mid[0] - 90, mid[1]], right, [right[0] - 60, right[1] + 90])
      await still(page)
      const panned = await box(page, 'f-water')
      expect(Math.abs(panned.width - after.width)).toBeLessThan(1)
      expect(Math.abs(panned.x - after.x + 60)).toBeLessThan(12)
      expect(Math.abs(panned.y - after.y - 90)).toBeLessThan(17)
      expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1)
    })
  })

  test('zooms out no further than the whole board, and can’t be pushed off the screen', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      await fingers.pinch([195, 420], 300, 60)
      await expectWhole(page)
      for (let i = 0; i < 4; i++) await fingers.drag([360, 500], [20, 500])
      await still(page)
      const water = await box(page, 'f-water')
      expect(water.x + water.width).toBeGreaterThan(50)
    })
  })

  test('opens a tapped frame, swipes in tour order and stops at the ends', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      const water = await box(page, 'f-water')
      await fingers.tap(water.x + water.width / 2, water.y + water.height - 8)
      await expectFrame(page, 'f-water', 'The water', '2 of 3')
      await fingers.drag([300, 420], [90, 430])
      await expectFrame(page, 'f-night', 'Night', '3 of 3')
      await fingers.drag([300, 420], [90, 430])
      await expectFrame(page, 'f-night', 'Night', '3 of 3')
      await expect(page.getByRole('button', { name: 'Next frame' })).toBeDisabled()
      await fingers.drag([90, 420], [300, 430])
      await fingers.drag([90, 420], [300, 430])
      await expectFrame(page, 'f-morning', 'Morning', '1 of 3')
      await page.getByRole('button', { name: 'Next frame' }).tap()
      await expectFrame(page, 'f-water', 'The water', '2 of 3')
      await fit(page).tap()
      await expectWhole(page)
    })
  })

  test('only pans once zoomed in', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      const morning = await box(page, 'f-morning')
      await fingers.tap(morning.x + 12, morning.y + morning.height - 6)
      await expectFrame(page, 'f-morning', 'Morning', '1 of 3')
      await fingers.pinch([195, 420], 100, 200)
      await still(page)
      const before = await box(page, 'f-morning')
      await fingers.drag([300, 420], [120, 425])
      await still(page)
      const after = await box(page, 'f-morning')
      expect(Math.abs(after.width - before.width)).toBeLessThan(1)
      expect(after.x).toBeLessThan(before.x - 150)
      await expect(frameBar(page)).toContainText('Morning')
    })
  })

  test('names the frame a drag leaves in the middle, and goes on from there', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      const night = await box(page, 'f-night')
      await fingers.tap(...centre(night))
      await expectFrame(page, 'f-night', 'Night', '3 of 3')
      await fingers.drag([195, 300], [195, 630]) // Morning is above Night
      await still(page)
      await expect(frameBar(page)).toContainText('Morning')
      await expect(frameBar(page)).toContainText('1 of 3')
      await fingers.tap(...centre(await box(page, 'tx-sky')))
      await expect(page.getByRole('dialog')).toContainText('Low cloud over the breakwater')
      await page.getByRole('button', { name: 'Close' }).tap()
      await still(page)
      await page.getByRole('button', { name: 'Next frame' }).tap()
      await expectFrame(page, 'f-water', 'The water', '2 of 3')
      await fingers.drag([195, 600], [195, 400]) // no frame is below it
      await still(page)
      await expect(frameBar(page)).toContainText('The water')
      await page.getByRole('button', { name: 'Next frame' }).tap()
      await expectFrame(page, 'f-night', 'Night', '3 of 3')
    })
  })

  test('a swipe, a drag and a pinch take over from a view that is still moving', async ({ browser }) => {
    await onPhone(
      browser,
      async ({ page, fingers }) => {
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(String(e)))
        const morning = await box(page, 'f-morning')
        await fingers.tap(morning.x + 12, morning.y + morning.height - 6)
        await expectFrame(page, 'f-morning', 'Morning', '1 of 3')
        const rest = await box(page, 'f-morning')
        /** Sets off to The water and lands a finger when Morning has gone `gone` px to the left. */
        const setOff = async (gone: number) => {
          await page.getByRole('button', { name: 'Next frame' }).evaluate((b: HTMLElement) => b.click())
          await page.waitForFunction((x) => document.querySelector('.scene-layer [data-id="f-morning"]')!.getBoundingClientRect().left < x, 12 - gone, { polling: 'raf' })
        }
        /** The frame bar names the frame in the middle of the screen, or is gone when none is there. */
        const expectNamed = async () => {
          await still(page)
          const middle = { x: SCREEN.width / 2, y: SCREEN.height / 2 }
          for (const [id, name] of [['f-morning', 'Morning'], ['f-water', 'The water']] as const) {
            const b = await box(page, id)
            if (b.x <= middle.x && middle.x <= b.x + b.width && b.y <= middle.y && middle.y <= b.y + b.height) return expect(frameBar(page)).toContainText(name)
          }
          await expect(frameBar(page)).toBeHidden()
        }
        const back = async () => {
          await fit(page).tap()
          await expectWhole(page)
          await fingers.tap(morning.x + 12, morning.y + morning.height - 6)
          await expectFrame(page, 'f-morning', 'Morning', '1 of 3')
        }

        // A finger stops it where it is, and lets it finish when it does nothing.
        await setOff(40)
        await fingers.hold(195, 420)
        await still(page)
        const held = await box(page, 'f-morning')
        expect(held.x).toBeLessThan(0)
        await page.waitForTimeout(500) // too long for a tap
        expect((await box(page, 'f-water')).x).toBeGreaterThan(20)
        await fingers.lift()
        await expectFrame(page, 'f-water', 'The water', '2 of 3')

        // A swipe goes on to the next frame.
        await back()
        expect(await box(page, 'f-morning')).toEqual(rest)
        await setOff(40)
        await fingers.drag([300, 420], [90, 430])
        await expectFrame(page, 'f-night', 'Night', '3 of 3')

        // A drag and a pinch leave it near where it was stopped: just off Morning, and nearly at The water.
        await back()
        await setOff(15)
        await fingers.drag([200, 420], [205, 520])
        await expectNamed()
        const dragged = await box(page, 'f-morning')
        expect(Math.abs(dragged.width - rest.width)).toBeLessThan(1)
        expect(dragged.y).toBeGreaterThan(rest.y + 60)
        await back()
        await setOff(330)
        await fingers.pinch([195, 420], 100, 130)
        await expectNamed()
        expect((await box(page, 'f-water')).width).toBeGreaterThan(rest.width * 1.2)
        expect(errors).toEqual([])
      },
      { slow: true },
    )
  })

  test('moves at once for less motion', async ({ browser }) => {
    await onPhone(
      browser,
      async ({ page, fingers }) => {
        const water = await box(page, 'f-water')
        await fingers.tap(water.x + water.width / 2, water.y + water.height - 8)
        const widths = await page.evaluate(async () => {
          const seen: number[] = []
          for (let i = 0; i < 12; i++) {
            await new Promise((r) => requestAnimationFrame(r))
            seen.push(Math.round(document.querySelector('.scene-layer [data-id="f-water"]')!.getBoundingClientRect().width))
          }
          return [...new Set(seen)]
        })
        expect(widths).toHaveLength(1)
        expect(widths[0]).toBeGreaterThan(SCREEN.width - 30)
      },
      { reduced: true },
    )
  })

  test('writes nothing: no request, and every file of the folder is as it was', async ({ browser }) => {
    const board = harbour()
    board.objects.push(card('nt-tide', 'N1', 'Old words', 1500, 1300, { noteFile: NOTE }))
    await onPhone(
      browser,
      async ({ page, vault, fingers }) => {
        const writes = writesOf(page)
        const before = listing(vault.folder)
        await openBoard(page, vault)
        await expect(item(page, 'nt-tide')).toContainText('High at nine')
        await fingers.drag([200, 600], [120, 500])
        await fingers.pinch([195, 420], 100, 260)
        await fit(page).tap()
        await page.keyboard.press('Delete')
        await page.keyboard.press('Control+v')
        await lookNow(page)
        await page.waitForTimeout(2000) // past the editor's own save, and that look at the folder
        await page.goto('about:blank')
        await page.waitForTimeout(700)
        expect(writes).toEqual([])
        expect(listing(vault.folder)).toEqual(before)
      },
      { board, notes: { [NOTE]: '# Tide notes\n\nHigh at nine\n' }, open: false },
    )
  })

  test('takes a save made on the computer without a reload, and keeps the view', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault, fingers }) => {
      await fingers.pinch([195, 420], 100, 190)
      await still(page)
      const before = await box(page, 'f-water')
      await page.route('**/api/boards', (route) => route.abort()) // told by the live link, not found by a look at the folder
      await saveOnComputer(vault, withWords('tx-loose', 'The harbour master said yes'))
      await expect(item(page, 'tx-loose')).toContainText('said yes', { timeout: 3000 })
      expect(await box(page, 'f-water')).toEqual(before)
    }, { link: true })
  })

  test('finds a file changed outside Yuriful at its next look, which nothing announces', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      fs.writeFileSync(boardPath(vault), seedText(withWords('tx-loose', 'Written by another program')(harbour())))
      await expect(item(page, 'tx-loose')).toContainText('another program', { timeout: 20_000 })
    }, { link: true })
  })

  test('keeps the view when the open frame is deleted, and the frame bar goes', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault, fingers }) => {
      const water = await box(page, 'f-water')
      await fingers.tap(water.x + water.width / 2, water.y + water.height - 8)
      await expectFrame(page, 'f-water', 'The water', '2 of 3')
      const before = await box(page, 'f-morning')
      await saveOnComputer(vault, (b) => ({ ...b, frames: b.frames.filter((f) => f.id !== 'f-water'), objects: b.objects.filter((o) => o.frameId !== 'f-water') }))
      await expect(frameBar(page)).toBeHidden({ timeout: 3000 })
      expect(await box(page, 'f-morning')).toEqual(before)
      await expect(fit(page)).toBeVisible()
    }, { link: true })
  })

  test('is no open tab to an agent, which hears of the computer’s own tab only', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault, fingers }) => {
      await fingers.pinch([195, 420], 100, 190)
      await page.waitForTimeout(600)
      const { base, headers } = await server(vault)
      const context = (await (await fetch(`${base}/api/live/context`, { headers })).json()) as { ok: boolean }
      expect(context.ok).toBe(false)
    })
  })

  test('says so when the board is deleted, with a way back', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      fs.rmSync(boardPath(vault))
      await lookNow(page)
      await expect(page.getByRole('alert')).toContainText('This board was deleted.', { timeout: 12_000 })
      await page.getByRole('link', { name: 'Boards' }).tap()
      await expect(page).toHaveURL(/at=%2Fboards/)
    })
  })

  test('says so when the computer is away, and goes on when it is back', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      await vault.stop()
      await lookNow(page)
      await expect(page.getByText('Can’t reach the computer.')).toBeVisible({ timeout: 12_000 })
      await vault.restart()
      await saveOnComputer(vault, withWords('tx-loose', 'Back again'))
      await expect(item(page, 'tx-loose')).toContainText('Back again', { timeout: 20_000 })
      await expect(page.getByText('Can’t reach the computer.')).toHaveCount(0)
    })
  })

  test('shows a board with no frames', async ({ browser }) => {
    await onPhone(
      browser,
      async ({ page, fingers }) => {
        expect((await box(page, 'tx-loose')).width).toBeCloseTo(300, 0) // one card is shown at 100%
        await fingers.drag([300, 300], [90, 310])
        await expect(fit(page)).toBeVisible()
        await expect(frameBar(page)).toBeHidden()
      },
      { board: { title: 'One card', frames: [], objects: [harbour().objects.at(-1)!] } },
    )
  })

  test('shows an empty board', async ({ browser }) => {
    await onPhone(
      browser,
      async ({ page, fingers }) => {
        await expect(page.getByText('Nothing on this board yet.')).toBeVisible()
        await fingers.drag([300, 300], [90, 310])
        await fingers.pinch([195, 420], 100, 200)
        await fingers.tap(200, 400)
        await expect(page.getByText('Nothing on this board yet.')).toBeVisible()
      },
      { board: { title: 'Empty', frames: [], objects: [] } },
    )
  })

  test('fits again when the phone is turned, and keeps the centre of any other view', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      const turned = { width: SCREEN.height, height: SCREEN.width }
      await page.setViewportSize(turned)
      await still(page)
      const night = await box(page, 'f-night')
      expect(night.y + night.height).toBeGreaterThan(turned.height - 16)
      expect(night.y + night.height).toBeLessThan(turned.height)
      await page.setViewportSize(SCREEN)
      await expectWhole(page)
      await fingers.pinch([195, 420], 80, 240)
      await still(page)
      const a = await box(page, 'f-water')
      await page.setViewportSize(turned)
      await still(page)
      const b = await box(page, 'f-water')
      expect(Math.abs(b.width - a.width)).toBeLessThan(1)
      expect(Math.abs(b.x - a.x - (turned.width - SCREEN.width) / 2)).toBeLessThan(1)
      expect(Math.abs(b.y - a.y - (turned.height - SCREEN.height) / 2)).toBeLessThan(1)
    })
  })

  test('lists the boards, says when a name is unknown, and never makes one', async ({ browser }) => {
    await onPhone(
      browser,
      async ({ page, vault }) => {
        const writes = writesOf(page)
        await page.goto(phoneUrl(vault, '/b/Nowhere'))
        await expect(page.getByText('No board named “Nowhere”.')).toBeVisible()
        await page.goto(phoneUrl(vault, '/new'))
        await page.getByRole('link', { name: /Harbour study/ }).tap()
        await expect(page.locator('.phone-top h1')).toHaveText('Harbour study')
        await expectWhole(page)
        expect(writes).toEqual([])
      },
      { open: false },
    )
  })

  test('says so in a folder without a board, and copies none into it', async ({ browser }) => {
    await onPhone(
      browser,
      async ({ page, vault }) => {
        const before = listing(vault.folder)
        const writes = writesOf(page)
        await page.goto(phoneUrl(vault, '/'))
        await expect(page.getByText('No boards yet.')).toBeVisible()
        expect(writes).toEqual([])
        expect(listing(vault.folder)).toEqual(before)
      },
      { board: null, open: false },
    )
  })
})

test.describe('C: cards', () => {
  test('a tap in a frame opens the frame, then the card, and closing returns to the view', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      await fingers.tap(...centre(await box(page, 'im-cover')))
      await expectFrame(page, 'f-morning', 'Morning', '1 of 3')
      const before = await where(page)
      await fingers.tap(...centre(await box(page, 'im-cover')))
      await expect(page.getByRole('dialog')).toContainText('Harbour at six')
      await page.getByRole('button', { name: 'Close' }).first().tap()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await still(page)
      expect(await where(page)).toEqual(before)
    })
  })

  test('a loose card opens itself from the whole board', async ({ browser }) => {
    await onPhone(browser, async ({ page, fingers }) => {
      await fingers.tap(...centre(await box(page, 'tx-loose')))
      await expect(page.getByRole('dialog')).toContainText('Ask the harbour master')
    })
  })
})

test.describe('C2: what is known of a picture', () => {
  test('shows both descriptions and the source from the folder, and makes no file for a picture without any', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault, fingers }) => {
      const before = listing(vault.folder)
      const companion = path.join(vault.folder, 'assets', imageFileName(COVER).replace(/\.png$/, '.md'))
      const answers: number[] = []
      page.on('response', (r) => void (r.url().includes('/api/images/details') && answers.push(r.status())))
      const dialog = page.getByRole('dialog')
      const look = async () => {
        const answered = page.waitForResponse('**/api/images/details?*')
        await fingers.tap(...centre(await box(page, 'im-cover')))
        await expect(dialog).toContainText('Harbour at six')
        await answered
      }
      await fingers.tap(...centre(await box(page, 'im-cover')))
      await expectFrame(page, 'f-morning', 'Morning', '1 of 3')
      await look()
      await expect(dialog).toContainText(COVER.name) // where it came from is all that is known
      expect(fs.existsSync(companion)).toBe(false)
      expect(listing(vault.folder)).toEqual(before)
      await dialog.getByRole('button', { name: 'Close' }).tap()
      await page.waitForTimeout(400) // the next tap is not the second of two

      const words = ['---', `image: "${imageFileName(COVER)}"`, 'source: "https://example.org/harbour"', 'colours: ["#c8402a"]', '---', '', '## Your description', '', 'Warm grain, left in the sun.', '', '## Agent description', '', 'A red sail on a navy sea.', '']
      fs.writeFileSync(companion, words.join('\n'))
      const described = listing(vault.folder)
      await look()
      await expect(dialog).toContainText('Warm grain, left in the sun.')
      await expect(dialog).toContainText('Agent description')
      await expect(dialog).toContainText('A red sail on a navy sea.')
      await expect(dialog.getByRole('link', { name: 'https://example.org/harbour' })).toBeVisible()
      expect(answers).toEqual([200, 200])
      expect(listing(vault.folder)).toEqual(described)
    }, { link: true })
  })
})

test.describe('D: what waits', () => {
  const credit = { reason: 'Credit the photographer', changes: [{ kind: 'add-text', words: 'Photo by Ines Prado', place: { in: 'f-morning' } }] }
  const waiting = (page: Page, n: number) => page.getByRole('button', { name: `${n} waiting` })
  const sheet = (page: Page) => page.getByRole('dialog', { name: 'Proposal' })
  /** The sheet takes no press in the moment after it shows a decision. */
  const press = async (page: Page, name: 'Accept' | 'Reject') => {
    await page.waitForTimeout(500)
    await sheet(page).getByRole('button', { name }).tap()
  }

  const kept = (vault: VaultProcess, id: string) => (JSON.parse(fs.readFileSync(path.join(vault.folder, '.yuriful', 'proposals', ID, `${id}.json`), 'utf8')) as Proposal).items[0]!.outcome?.state

  test('moves to the change, marks it, saves it to the folder on Accept, and sends no upload', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)
      const { base, headers } = await server(vault)
      const shot = { id: 'assetphoneshot', name: 'shot.png', type: 'image/png' }
      const head = `${JSON.stringify({ name: shot.name, type: shot.type, base: null, ids: [shot.id] })}\n`
      const put = await fetch(`${base}/api/assets/${shot.id}?board=${NEW_BOARD}`, {
        method: 'PUT',
        headers: { ...headers, [AGENT_HEADER]: 'Claude', 'Content-Type': 'application/octet-stream' },
        body: Buffer.concat([Buffer.from(head), pngBuffer(120, 90, 2)]),
      })
      expect(((await put.json()) as ImageAnswer).ok).toBe(true)
      const writes = writesOf(page)
      const before = await where(page)
      const proposal = await propose(vault, {
        ...credit,
        changes: [...credit.changes, { kind: 'add-image', file: 'shot.png', place: { in: 'f-morning' } }],
        images: { 'shot.png': { asset: shot.id, width: 120, height: 90 } },
      })
      await expect(waiting(page, 1)).toBeVisible({ timeout: 3000 }) // told by the live link, before the next look at the folder
      await waiting(page, 1).tap()
      await expect(sheet(page)).toContainText('Credit the photographer')
      const mark = page.locator(`.pending-layer [data-proposal="${proposal.id}"][data-n="1"]`).first()
      await expect(mark).toBeVisible()
      await still(page)
      const [marked, top] = [(await mark.boundingBox())!, (await sheet(page).boundingBox())!.y]
      expect(marked.y).toBeGreaterThan((await page.locator('.phone-top').boundingBox())!.y + 52)
      expect(marked.y + marked.height).toBeLessThan(top)
      await press(page, 'Accept')
      await expect(sheet(page)).toHaveCount(0)
      const saved = objectsOnDisk(vault)
      expect(wordsOnDisk(vault)).toContain('Photo by Ines Prado')
      expect(saved.some((o) => o.type === 'image' && o.assetId === shot.id)).toBe(true)
      // Everything that was there is as it was stored.
      for (const o of harbour().objects) expect(saved.find((t) => t.id === o.id)).toMatchObject({ left: o.left, top: o.top })
      await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)
      await expect(page.locator('.pending-layer [data-proposal]')).toHaveCount(0)
      await still(page)
      expect((await where(page)).filter(([id]) => before.some((b) => b[0] === id))).toEqual(before)
      expect(kept(vault, proposal.id)).toBe('accepted')
      await page.waitForTimeout(300)
      expect(writes).toEqual([`POST /api/boards/${FILE}/save`]) // the board and the answer are one request
    })
  })

  /** Asks the owner a question about the loose card, as an agent does. */
  const ask = async (vault: VaultProcess, words: string) => {
    const { base, headers } = await server(vault)
    const res = await fetch(`${base}/api/boards/${encodeURIComponent(FILE)}/requests?id=${ID}`, {
      method: 'POST',
      headers: { ...headers, [AGENT_HEADER]: 'Claude', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ask', items: ['tx-loose'], words, choices: ['Matte', 'Gloss'] }),
    })
    expect(await res.json()).toMatchObject({ ok: true })
  }

  test('shows the words a proposal would write, cut when they are long, with Accept always in reach', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the harbour log.`).join('\n\n')
      await propose(vault, { reason: 'Name the harbour', changes: [{ kind: 'words', item: 'tx-loose', words: 'Ask <b>Ines Prado</b> at Leith' }] })
      await propose(vault, { reason: 'Keep the log', changes: [{ kind: 'words', item: 'tx-sky', words: long }] })
      await propose(vault, { reason: 'Label the plates', changes: Array.from({ length: 40 }, (_, i) => ({ kind: 'add-text', words: `Plate ${i + 1}`, place: { in: 'f-night' } })) })
      await waiting(page, 3).tap()
      const lines = sheet(page).locator('.decide-changes li')
      const inReach = async () => {
        const { width, height } = page.viewportSize()!
        const all = (await sheet(page).boundingBox())!
        expect(all.height).toBeLessThanOrEqual(height / 2 + 1)
        for (const name of ['Reject', 'Accept']) {
          const b = (await sheet(page).getByRole('button', { name }).boundingBox())!
          expect(b.y).toBeGreaterThan(all.y)
          expect(b.y + b.height).toBeLessThanOrEqual(height)
          expect(b.x + b.width).toBeLessThanOrEqual(width)
        }
      }
      const next = () => sheet(page).getByRole('button', { name: 'Next' }).tap()
      for (const size of [SCREEN, { width: SCREEN.height, height: SCREEN.width }]) {
        await page.setViewportSize(size)
        await expect(lines).toHaveText(['Changes the words of “Ask the harbour master” (T3)ProposedAsk <b>Ines Prado</b> at LeithShow more'])
        await expect(sheet(page).getByRole('button', { name: 'Show more' })).toBeHidden()
        await expect(lines.locator('.decide-words-text')).toBeInViewport({ ratio: 0.99 }) // without scrolling
        await inReach()

        await next()
        const cut = (await lines.boundingBox())!.height
        expect(cut).toBeLessThan(230)
        await inReach()
        await sheet(page).getByRole('button', { name: 'Show more' }).tap()
        expect((await lines.boundingBox())!.height).toBeGreaterThan(cut * 3)
        await lines.getByText('Line 60 of the harbour log.').scrollIntoViewIfNeeded()
        await inReach()
        await sheet(page).getByRole('button', { name: 'Show less' }).tap()
        expect((await lines.boundingBox())!.height).toBe(cut)

        await next()
        await expect(lines).toHaveCount(3)
        await expect(lines.nth(2)).toContainText('Plate 3')
        await sheet(page).getByRole('button', { name: 'Show all 40 changes' }).tap()
        await expect(lines).toHaveCount(40)
        expect(new Set(await lines.allTextContents()).size).toBe(40)
        await inReach()
        await sheet(page).getByRole('button', { name: 'Show fewer' }).tap()
        for (let i = 0; i < 2; i++) await sheet(page).getByRole('button', { name: 'Previous' }).tap()
      }
    })
  })

  test('goes on in the queue from wherever an answer was given, and the boards list counts all of it', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      const list = async (says: string | null) => {
        await page.goto(phoneUrl(vault, '/boards'))
        await expect(page.getByRole('link', { name: /Harbour study/ })).toBeVisible()
        await expect(page.locator('.phone-board-waiting')).toHaveText(says === null ? [] : [says])
      }
      await ask(vault, 'Which paper?')
      await list('1 waiting')
      for (const [reason, place] of [['First', 'f-morning'], ['Second', 'f-water'], ['Third', 'f-night'], ['Fourth', 'f-night']]) {
        await propose(vault, { reason, changes: [{ kind: 'add-text', words: `${reason} words`, place: { in: place } }] })
      }
      await list('5 waiting')
      await openBoard(page, vault)
      await waiting(page, 5).tap()
      const shown = page.getByRole('dialog').getByRole('heading')
      const next = () => page.getByRole('dialog').getByRole('button', { name: 'Next' }).tap()
      await next()
      await expect(shown).toHaveText('Second')
      await press(page, 'Reject')
      await expect(shown).toHaveText('Third')
      await press(page, 'Accept')
      await expect(shown).toHaveText('Fourth')
      await next()
      await expect(shown).toHaveText('Which paper?')
      await page.waitForTimeout(500)
      await page.getByRole('dialog').getByRole('button', { name: 'Matte' }).tap()
      await expect(shown).toHaveText('Fourth') // the question was the last
      await press(page, 'Reject')
      await expect(shown).toHaveText('First')
      expect(wordsOnDisk(vault)).toContain('Third words')
      await list('1 waiting')
    })
  })

  test('accepts nothing when the board changed meanwhile, shows the change, and can be accepted then', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      await propose(vault, credit)
      await waiting(page, 1).tap()
      await page.waitForTimeout(500)
      // A look at the folder that got there first would only make this easier: hold the next ones back.
      await page.route('**/api/boards', (route) => route.abort())
      await saveOnComputer(vault, withWords('tx-loose', 'Changed on the computer'))
      await press(page, 'Accept')
      await expect(sheet(page).getByRole('alert')).toContainText('Look again')
      expect(wordsOnDisk(vault)).toContain('Changed on the computer')
      expect(wordsOnDisk(vault)).not.toContain('Photo by Ines Prado')
      await expect(item(page, 'tx-loose')).toContainText('Changed on the computer')
      await press(page, 'Accept')
      await expect(sheet(page)).toHaveCount(0)
      expect(wordsOnDisk(vault)).toEqual(expect.arrayContaining(['Changed on the computer', 'Photo by Ines Prado']))
    })
  })

  /** The credit goes on the board from the phone. A second one follows it at once, as a person working through what waits does. */
  test('is taken by a tab on the computer, which goes on editing, saving and undoing it', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      await onComputer(browser, vault, async (tab) => {
        await propose(vault, credit)
        await propose(vault, { reason: 'Date the picture', changes: [{ kind: 'add-text', words: 'June 1974', place: { in: 'f-night' } }] })
        await waiting(page, 2).tap()
        await press(page, 'Accept')
        await expect(sheet(page)).toContainText('Date the picture')
        await press(page, 'Accept')
        await expect(sheet(page)).toHaveCount(0)
        await still(page)
        const here = await where(page)
        for (const words of ['Photo by Ines Prado', 'June 1974']) await expect(tab.locator('.scene-layer')).toContainText(words)

        // The next edit on the computer saves over what the phone accepted, and the phone shows it.
        await tab.mouse.click(...centre(await box(tab, 'tx-loose')))
        await tab.keyboard.press('Delete')
        await expect.poll(() => wordsOnDisk(vault)).not.toContain('Ask the harbour master')
        expect(wordsOnDisk(vault)).toEqual(expect.arrayContaining(['Photo by Ines Prado', 'June 1974']))
        await waitVaultSaved(tab, vault.folderName)
        await expect(item(page, 'tx-loose')).toHaveCount(0, { timeout: 3000 })
        expect(await where(page)).toEqual(here.filter(([id]) => id !== 'tx-loose')) // its view stayed

        // Undo on the computer: its own edit first, then one acceptance at a time.
        await tab.keyboard.press('Control+z')
        await expect.poll(() => wordsOnDisk(vault)).toContain('Ask the harbour master')
        await tab.keyboard.press('Control+z')
        await expect.poll(() => wordsOnDisk(vault)).not.toContain('June 1974')
        expect(wordsOnDisk(vault)).toContain('Photo by Ines Prado')
        await tab.keyboard.press('Control+z')
        await expect.poll(() => wordsOnDisk(vault)).not.toContain('Photo by Ines Prado')
        await waitVaultSaved(tab, vault.folderName)
        expect(objectsOnDisk(vault).map((o) => o.id).sort()).toEqual(harbour().objects.map((o) => o.id).sort())
        await expect(page.locator('.scene-layer')).not.toContainText('Photo by Ines Prado', { timeout: 3000 })
      })
    }, { link: true })
  })

  test('waits while a text is being edited on the computer, and loses nothing on either side', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      await onComputer(browser, vault, async (tab) => {
        const proposal = await propose(vault, credit)
        await tab.mouse.dblclick(...centre(await box(tab, 'tx-loose')))
        await expect(tab.locator('.ProseMirror-focused')).toBeVisible()
        await tab.keyboard.press('Control+End')
        await tab.keyboard.type(' about the tides')

        await waiting(page, 1).tap()
        await press(page, 'Accept')
        await expect(sheet(page).getByRole('alert')).toHaveText('This board is being edited on the computer, so try again in a moment.', { timeout: 10_000 })
        expect(wordsOnDisk(vault)).not.toContain('Photo by Ines Prado')
        expect(kept(vault, proposal.id)).toBeUndefined() // it still waits
        await expect(page.locator('.scene-layer')).not.toContainText('Photo by Ines Prado')

        await tab.keyboard.press('Escape')
        await expect.poll(() => wordsOnDisk(vault)).toContain('Ask the harbour master about the tides')
        await expect(item(page, 'tx-loose')).toContainText('about the tides', { timeout: 3000 })
        await press(page, 'Accept')
        await expect(sheet(page)).toHaveCount(0)
        expect(wordsOnDisk(vault)).toEqual(expect.arrayContaining(['Ask the harbour master about the tides', 'Photo by Ines Prado']))
        await expect(tab.locator('.scene-layer')).toContainText('Photo by Ines Prado')
        await waitVaultSaved(tab, vault.folderName)
      })
    }, { link: true })
  })

  test('says so when the computer is away, and saves nothing later by itself', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      await propose(vault, credit)
      await waiting(page, 1).tap()
      const before = fs.readFileSync(boardPath(vault), 'utf8')
      await vault.stop()
      await press(page, 'Accept')
      await expect(sheet(page).getByRole('alert')).toContainText('Can’t reach the computer', { timeout: 10_000 })
      await vault.restart()
      await page.waitForTimeout(6500)
      expect(fs.readFileSync(boardPath(vault), 'utf8')).toBe(before)
      await press(page, 'Accept')
      await expect(sheet(page)).toHaveCount(0)
      expect(wordsOnDisk(vault).filter((w) => w === 'Photo by Ines Prado')).toHaveLength(1)
    })
  })

  /** The save arrives and its answer doesn't; the phone's page is then closed, or stays open and is pressed again. */
  for (const again of ['a page opened again', 'the same page'])
    test(`accepts once when the answer was lost: ${again}`, async ({ browser }) => {
      await onPhone(browser, async ({ page, vault }) => {
        const proposal = await propose(vault, credit)
        await waiting(page, 1).tap()
        await page.route('**/api/boards', (route) => route.abort()) // no look at the folder gets there first
        await page.route('**/save', async (route) => {
          await route.fetch()
          await route.abort()
        })
        await press(page, 'Accept')
        await expect(sheet(page).getByRole('alert')).toContainText('Can’t reach the computer', { timeout: 10_000 })
        expect(kept(vault, proposal.id)).toBe('accepted')
        const saved = fs.readFileSync(boardPath(vault), 'utf8')
        await page.unroute('**/save')
        if (again === 'the same page') await press(page, 'Accept')
        else {
          await page.unroute('**/api/boards')
          await page.reload()
          await still(page)
        }
        await expect(page.locator('.scene-layer')).toContainText('Photo by Ines Prado')
        await expect(sheet(page)).toHaveCount(0)
        await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)
        expect(fs.readFileSync(boardPath(vault), 'utf8')).toBe(saved)
        expect(wordsOnDisk(vault).filter((w) => w === 'Photo by Ines Prado')).toHaveLength(1)
      }, { link: true })
    })

  test('an Accept that comes after another phone’s Reject saves nothing, and says so', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      const proposal = await propose(vault, credit)
      const before = fs.readFileSync(boardPath(vault), 'utf8')
      const other = await page.context().newPage()
      await other.goto(page.url())
      for (const phone of [page, other]) await waiting(phone, 1).tap()
      const save = hold()
      await page.route('**/save', async (route) => {
        await save.wait()
        await route.continue()
      })
      await press(page, 'Accept')
      await save.held
      await press(other, 'Reject')
      await expect(sheet(other)).toHaveCount(0)
      await expect.poll(() => kept(vault, proposal.id)).toBe('rejected')
      save.release()
      await expect(page.getByText('This was already accepted or rejected, so nothing was saved.')).toBeVisible()
      await expect(page.locator('.scene-layer')).not.toContainText('Photo by Ines Prado')
      await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)
      expect(fs.readFileSync(boardPath(vault), 'utf8')).toBe(before)
      expect(kept(vault, proposal.id)).toBe('rejected')
    }, { link: true })
  })

  test('leads on from a proposal and a question that were answered elsewhere first', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      await propose(vault, credit)
      await ask(vault, 'Which paper?')
      const other = await page.context().newPage()
      await other.goto(page.url())
      for (const phone of [page, other]) await waiting(phone, 2).tap()
      const foot = page.locator('.decide-foot').getByRole('button')
      const [save, choice] = [hold(), hold()]
      await page.route('**/save', async (route) => {
        await save.wait()
        await route.continue()
      })
      await page.route('**/requests?*', async (route) => {
        if (route.request().method() === 'POST') await choice.wait()
        await route.continue()
      })

      await press(page, 'Accept')
      await save.held
      await press(other, 'Reject')
      await expect(other.getByRole('dialog', { name: 'Question' })).toBeVisible()
      save.release()
      await expect(page.getByRole('alert')).toHaveText('This was already accepted or rejected, so nothing was saved.')
      await expect(foot).toHaveText(['Next'])
      await foot.tap()
      await expect(page.getByRole('dialog').getByRole('heading')).toHaveText('Which paper?')
      await expect(foot).toHaveText(['Matte', 'Gloss'])

      await page.waitForTimeout(500)
      await foot.first().tap()
      await choice.held
      await other.getByRole('button', { name: 'Gloss' }).tap()
      await expect(other.getByRole('dialog')).toHaveCount(0)
      choice.release()
      await expect(page.getByRole('alert')).toHaveText('This question was already answered.')
      await expect(foot).toHaveText(['Close'])
      await foot.tap()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)
    }, { link: true })
  })

  test('says a Reject hasn’t reached the computer yet, and sends it later', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      const proposal = await propose(vault, credit)
      await page.route('**/outcomes', (route) => route.abort())
      await waiting(page, 1).tap()
      await press(page, 'Reject')
      await expect(sheet(page)).toHaveCount(0)
      const notice = page.getByText('Your answer hasn’t reached the computer yet.')
      await expect(notice).toBeVisible()
      await page.unroute('**/outcomes')
      await expect(notice).toHaveCount(0, { timeout: 15_000 })
      expect(kept(vault, proposal.id)).toBe('rejected')
      expect(wordsOnDisk(vault)).not.toContain('Photo by Ines Prado')
    })
  })

  test('is taken by a computer’s tab that missed it once its live link is back, and the tab saves on', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      let broken = false
      const links: WebSocketRoute[] = []
      await onComputer(
        browser,
        vault,
        async (tab) => {
          broken = true
          for (const link of links.splice(0)) await link.close()
          await propose(vault, credit)
          await waiting(page, 1).tap()
          await press(page, 'Accept')
          await expect(sheet(page)).toHaveCount(0)
          expect(wordsOnDisk(vault)).toContain('Photo by Ines Prado')
          await expect(tab.locator('.scene-layer')).not.toContainText('Photo by Ines Prado')

          broken = false
          await expect(tab.locator('.scene-layer')).toContainText('Photo by Ines Prado', { timeout: 20_000 })
          await tab.mouse.click(...centre(await box(tab, 'tx-loose')))
          await tab.keyboard.press('Delete')
          await expect.poll(() => wordsOnDisk(vault)).not.toContain('Ask the harbour master')
          await waitVaultSaved(tab, vault.folderName)
          for (let i = 0; i < 2; i++) await tab.keyboard.press('Control+z')
          await expect.poll(() => wordsOnDisk(vault)).not.toContain('Photo by Ines Prado')
          expect(wordsOnDisk(vault)).toContain('Ask the harbour master')
        },
        (tab) =>
          tab.routeWebSocket('**/api/live*', (link) => {
            if (broken) return void link.close()
            links.push(link)
            link.connectToServer()
          }),
      )
    }, { link: true })
  })

  /** A tab on the computer whose live link the test breaks and mends. */
  async function onLinkedComputer(browser: Browser, vault: VaultProcess, run: (tab: Page, link: { cut(): Promise<void>; mend(): void }) => Promise<void>) {
    let broken = false
    const links: WebSocketRoute[] = []
    const cut = async () => {
      broken = true
      for (const link of links.splice(0)) await link.close()
    }
    await onComputer(browser, vault, (tab) => run(tab, { cut, mend: () => (broken = false) }), (tab) =>
      tab.routeWebSocket('**/api/live*', (link) => {
        if (broken) return void link.close()
        links.push(link)
        link.connectToServer()
      }),
    )
  }

  test('is taken by a computer’s tab whose first look after a break failed', async ({ browser }) => {
    await onPhone(browser, async ({ page, vault }) => {
      await onLinkedComputer(browser, vault, async (tab, link) => {
        await link.cut()
        await propose(vault, credit)
        await waiting(page, 1).tap()
        await press(page, 'Accept')
        await expect(sheet(page)).toHaveCount(0)
        let looks = 0
        await tab.route((url) => decodeURIComponent(url.pathname) === `/api/boards/${FILE}`, (route) => (looks++ === 0 ? route.abort() : route.continue()))
        link.mend()
        await expect(tab.locator('.scene-layer')).toContainText('Photo by Ines Prado', { timeout: 20_000 })
        expect(looks).toBe(2)
        await tab.mouse.click(...centre(await box(tab, 'tx-loose')))
        await tab.keyboard.press('Delete')
        await expect.poll(() => wordsOnDisk(vault)).not.toContain('Ask the harbour master')
        await waitVaultSaved(tab, vault.folderName)
        expect(wordsOnDisk(vault)).toContain('Photo by Ines Prado')
        await tab.waitForTimeout(2500)
        expect(looks).toBe(2) // it stopped asking
      })
    }, { link: true })
  })

  test('comes with the newest words of a note changed on another computer during the break', async ({ browser }) => {
    const board = harbour()
    board.objects.push(card('nt-tide', 'N1', 'High at nine', 1500, 1300, { noteFile: NOTE }))
    const note = (vault: VaultProcess) => fs.readFileSync(path.join(vault.folder, 'notes', NOTE), 'utf8')
    await onPhone(
      browser,
      async ({ page, vault }) => {
        await onLinkedComputer(browser, vault, async (tab, link) => {
          await link.cut()
          await onComputer(browser, vault, async (other) => {
            await other.mouse.dblclick(...centre(await box(other, 'nt-tide')))
            await expect(other.locator('.ProseMirror-focused')).toBeVisible()
            await other.keyboard.press('Control+End')
            await other.keyboard.type(' and at ten')
            await other.keyboard.press('Escape')
            await expect.poll(() => wordsOnDisk(vault)).toContain('High at nine and at ten')
            await expect.poll(() => note(vault)).toContain('High at nine and at ten')
            await waitVaultSaved(other, vault.folderName)
          })
          await propose(vault, credit)
          await waiting(page, 1).tap()
          await press(page, 'Accept')
          await expect(sheet(page)).toHaveCount(0)
          link.mend()
          await expect(tab.locator('.scene-layer')).toContainText('Photo by Ines Prado', { timeout: 20_000 })
          await expect(item(tab, 'nt-tide')).toContainText('High at nine and at ten')
          await tab.mouse.click(...centre(await box(tab, 'tx-loose')))
          await tab.keyboard.press('Delete')
          await expect.poll(() => wordsOnDisk(vault)).not.toContain('Ask the harbour master')
          await waitVaultSaved(tab, vault.folderName)
          expect(wordsOnDisk(vault)).toEqual(expect.arrayContaining(['High at nine and at ten', 'Photo by Ines Prado']))
          expect(note(vault)).toBe('High at nine and at ten\n')
        })
      },
      { board, notes: { [NOTE]: 'High at nine\n' }, link: true },
    )
  })

  test('leaves the words typed into a note after a break in its file, however late the note is read again', async ({ browser }) => {
    const board = harbour()
    board.objects.push(card('nt-tide', 'N1', 'Low water', 1500, 1300, { noteFile: NOTE }))
    const note = (vault: VaultProcess) => fs.readFileSync(path.join(vault.folder, 'notes', NOTE), 'utf8')
    await onPhone(
      browser,
      async ({ vault }) => {
        await onLinkedComputer(browser, vault, async (tab, link) => {
          const read = hold()
          await link.cut()
          await tab.route('**/api/notes/**', async (route) => {
            if (route.request().method() !== 'GET') return route.continue()
            const response = await route.fetch() // what the file held when it was asked for
            await read.wait()
            await route.fulfill({ response })
          })
          link.mend()
          await read.held
          await tab.mouse.dblclick(...centre(await box(tab, 'nt-tide')))
          await expect(tab.locator('.ProseMirror-focused')).toBeVisible()
          await tab.keyboard.press('Control+End')
          await tab.keyboard.type(' at noon')
          await tab.keyboard.press('Escape')
          await expect.poll(() => note(vault)).toBe('Low water at noon\n')
          await expect.poll(() => wordsOnDisk(vault)).toContain('Low water at noon')
          await waitVaultSaved(tab, vault.folderName)

          const answered = tab.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes('/api/notes/'))
          read.release()
          await answered
          await tab.waitForTimeout(1500) // longer than a change waits to be saved
          expect(note(vault)).toBe('Low water at noon\n')
          await expect(item(tab, 'nt-tide')).toContainText('Low water at noon')
          await expect(tab.locator('.note-badge[data-kind="outside"]')).toHaveCount(0)
        })
        await onComputer(browser, vault, (tab) => expect(item(tab, 'nt-tide')).toContainText('Low water at noon'))
        expect(note(vault)).toBe('Low water at noon\n')
      },
      { board, notes: { [NOTE]: 'Low water\n' }, link: true, open: false },
    )
  })

  test('saves the words typed into a note that came back before the answer that it was missing', async ({ browser }) => {
    const board = harbour()
    board.objects.push(card('nt-tide', 'N1', 'Low water', 1500, 1300, { noteFile: NOTE }))
    await onPhone(
      browser,
      async ({ vault }) => {
        const file = path.join(vault.folder, 'notes', NOTE)
        await onLinkedComputer(browser, vault, async (tab, link) => {
          const read = hold()
          const told: string[] = []
          tab.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => void told.push(String(payload))))
          await link.cut()
          fs.renameSync(file, `${file}.parked`)
          await tab.waitForTimeout(1100) // the folder's watcher has seen it go, and told nobody here
          await tab.route('**/api/notes/**', async (route) => {
            if (route.request().method() !== 'GET') return route.continue()
            const response = await route.fetch()
            expect(((await response.json()) as { error?: string }).error).toBe('not-found')
            await read.wait()
            await route.fulfill({ response })
          })
          link.mend()
          await read.held
          fs.renameSync(`${file}.parked`, file)
          await expect.poll(() => told.some((m) => m.includes('note-changed') && m.includes('Low water'))).toBe(true)
          await tab.mouse.dblclick(...centre(await box(tab, 'nt-tide')))
          await expect(tab.locator('.ProseMirror-focused')).toBeVisible()
          await tab.keyboard.press('Control+End')
          await tab.keyboard.type(' at noon')
          read.release() // before the typing is saved
          await expect.poll(() => fs.readFileSync(file, 'utf8')).toBe('Low water at noon\n')
          await tab.keyboard.press('Escape')
          await expect(tab.locator('.note-badge[data-kind="missing"]')).toHaveCount(0)
          await expect(item(tab, 'nt-tide')).toContainText('Low water at noon')
        })
      },
      { board, notes: { [NOTE]: 'Low water\n' }, link: true, open: false },
    )
  })

  test('can’t be accepted again on the computer while another program holds the proposal’s file', async ({ browser }) => {
    test.skip(process.platform !== 'win32', 'Only Windows refuses to replace a file another program reads.')
    test.setTimeout(90_000)
    await onPhone(browser, async ({ page, vault }) => {
      const proposal = await propose(vault, credit)
      const release = await holdFileLikeAnotherProgram(path.join(vault.folder, '.yuriful', 'proposals', ID, `${proposal.id}.json`))
      try {
        await waiting(page, 1).tap()
        await press(page, 'Accept')
        await expect(sheet(page)).toHaveCount(0, { timeout: 15_000 })
        expect(kept(vault, proposal.id)).toBeUndefined() // held, so not written yet
        await onComputer(browser, vault, async (tab) => {
          await expect(tab.locator('.scene-layer')).toContainText('Photo by Ines Prado')
          await tab.waitForTimeout(4000) // longer than a list that waits for the held file
          await expect(tab.getByRole('button', { name: /^Proposals.*waiting/ })).toHaveCount(0)
          await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)
        })
      } finally {
        await release()
      }
      await page.reload()
      await expect.poll(() => kept(vault, proposal.id), { timeout: 15_000 }).toBe('accepted')
      expect(wordsOnDisk(vault).filter((w) => w === 'Photo by Ines Prado')).toHaveLength(1)
    }, { link: true })
  })

  test('waits while a note’s words are still being written on the computer, then is accepted', async ({ browser }) => {
    const board = harbour()
    board.objects.push(card('nt-tide', 'N1', 'High at nine', 1500, 1300, { noteFile: NOTE }))
    await onPhone(
      browser,
      async ({ page, vault }) => {
        await onComputer(browser, vault, async (tab) => {
          const note = hold()
          await tab.route('**/api/notes/**', async (route) => {
            if (route.request().method() === 'PUT') await note.wait()
            await route.continue()
          })
          await propose(vault, credit)
          await waiting(page, 1).tap()
          await tab.mouse.dblclick(...centre(await box(tab, 'nt-tide')))
          await expect(tab.locator('.ProseMirror-focused')).toBeVisible()
          await tab.keyboard.press('Control+End')
          await tab.keyboard.type(' and at ten')
          await tab.keyboard.press('Escape')
          await note.held
          await expect.poll(() => wordsOnDisk(vault)).toContain('High at nine and at ten') // the board itself is saved
          await press(page, 'Accept')
          await expect(sheet(page).getByRole('alert')).toHaveText('This board is being edited on the computer, so try again in a moment.', { timeout: 10_000 })
          expect(wordsOnDisk(vault)).not.toContain('Photo by Ines Prado')

          note.release()
          await expect.poll(() => fs.readFileSync(path.join(vault.folder, 'notes', NOTE), 'utf8')).toContain('High at nine and at ten')
          await press(page, 'Accept')
          await expect(sheet(page)).toHaveCount(0)
          await expect(tab.locator('.scene-layer')).toContainText('Photo by Ines Prado')
          await waitVaultSaved(tab, vault.folderName)
          expect(wordsOnDisk(vault)).toEqual(expect.arrayContaining(['High at nine and at ten', 'Photo by Ines Prado']))
        })
      },
      { board, notes: { [NOTE]: 'High at nine\n' }, link: true },
    )
  })

  test('leaves a note’s words and its last card to the computer, and rejects them here', async ({ browser }) => {
    const board = harbour()
    board.objects.push(card('nt-tide', 'N1', 'Tide notes\nHigh at nine', 1500, 1300, { noteFile: NOTE, headings: [1] }))
    await onPhone(
      browser,
      async ({ page, vault }) => {
        const before = fs.readFileSync(boardPath(vault), 'utf8')
        await propose(vault, { reason: 'The tide table changed', changes: [{ kind: 'words', item: 'nt-tide', words: '# Tide notes\n\nHigh at ten' }] })
        await propose(vault, { reason: 'Clear the notes away', changes: [{ kind: 'delete', item: 'nt-tide' }] })
        await waiting(page, 2).tap()
        for (const why of ['This changes a note.', 'This removes a note from this board.']) {
          await expect(sheet(page)).toContainText(why)
          await expect(sheet(page).getByRole('button', { name: 'Accept' })).toBeDisabled()
          await press(page, 'Reject')
        }
        await expect(sheet(page)).toHaveCount(0)
        await expect(page.getByRole('button', { name: /waiting/ })).toHaveCount(0)
        expect(fs.readFileSync(boardPath(vault), 'utf8')).toBe(before)
        expect(fs.readFileSync(path.join(vault.folder, 'notes', NOTE), 'utf8')).toContain('High at nine')
      },
      { board, notes: { [NOTE]: '# Tide notes\n\nHigh at nine\n' } },
    )
  })
})
