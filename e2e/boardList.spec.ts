/**
 * Slice 3c-1 ("seeing and opening boards", docs/agent-canvas-slice-3-plan.md):
 * real-browser tests of the board list page (/boards) and plain-dev-server behaviour
 * (rules B8 to B15, point 3, and point 7).
 *
 * Vault tests run against a real `npm run vault` process on a temporary folder and free port, with
 * `ownBoardsOnly` applied so every test holds in all three recording shapes. The final test uses
 * Playwright's plain development server (`baseURL`) to verify behaviour without a folder.
 */
import { expect, test } from '@playwright/test'
import type { BoardList } from '../src/persistence/vaultApi.ts'
import { isOtherBoardFile } from '../src/persistence/testing/otherBoards.ts'
import { APP_READY_MS, waitSaved } from './helpers.ts'
import { headerSaveStatus } from './vaultProcess.ts'
import {
  actionMenuItem,
  actionsMenu,
  addNoteOnCanvas,
  boardsHeading,
  boardsList,
  deletedBoardRestoreButton,
  deletedBoardsButton,
  deletedBoardsList,
  dispatchTabReturn,
  getPageMarker,
  listNotice,
  listNoticeRestoreButton,
  newBoardLink,
  readonlyBanner,
  renameInput,
  retitleBoardInPage,
  rowActionsButton,
  setPageMarker,
  titleInput,
  waitForBoardReady,
  waitForListReady,
  withBoardsVault,
  writeSeedBoard,
} from './boardPages.ts'

test.describe.configure({ mode: 'default' })

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** Independent local-time formatting for B8 expectations (does not import the function under test). */
function expectedTimeWords(changedMs: number, now: Date): string {
  const d = new Date(changedMs)
  const two = (n: number) => String(n).padStart(2, '0')
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `today ${two(d.getHours())}:${two(d.getMinutes())}`
  }
  const dayMonth = `${d.getDate()} ${MONTHS[d.getMonth()]!}`
  return d.getFullYear() === now.getFullYear() ? dayMonth : `${dayMonth} ${d.getFullYear()}`
}

test.describe('board list page in a folder (B8 to B15, point 7)', () => {
  test('B8, point 7: lists boards newest first, breaks same-moment ties by file name, and shows each link, href, and time words', async ({ browser }) => {
    test.setTimeout(90_000)
    const now = new Date()
    const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 2, 0, 0).getTime()
    const tiedMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3, 11, 20, 0, 0).getTime()
    const lastYearMs = new Date(now.getFullYear() - 1, 11, 3, 15, 0, 0, 0).getTime()

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          // Seed Zebra before Alpha with the exact same mtime so Alpha sorting first proves file-name tie-breaking.
          { fileName: 'Zebra.board.jsonl', id: 'id-zebra', title: 'Zebra', mtimeMs: tiedMs },
          { fileName: 'Archive.board.jsonl', id: 'id-archive', title: 'Archive', mtimeMs: lastYearMs },
          { fileName: 'Tour posters.board.jsonl', id: 'id-tour', title: 'Tour posters', mtimeMs: todayMs },
          { fileName: 'Alpha.board.jsonl', id: 'id-alpha', title: 'Alpha', mtimeMs: tiedMs },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await expect(page).toHaveTitle('Boards · yuriful')
        await expect(boardsHeading(page)).toBeVisible()

        const list = boardsList(page)
        await expect(list).toBeVisible()
        const items = list.getByRole('listitem')
        await expect(items).toHaveCount(4)

        const expected: ReadonlyArray<{ title: string; href: string; when: string }> = [
          { title: 'Tour posters', href: '/b/Tour%20posters', when: expectedTimeWords(todayMs, now) },
          { title: 'Alpha', href: '/b/Alpha', when: expectedTimeWords(tiedMs, now) },
          { title: 'Zebra', href: '/b/Zebra', when: expectedTimeWords(tiedMs, now) },
          { title: 'Archive', href: '/b/Archive', when: expectedTimeWords(lastYearMs, now) },
        ]

        for (const [index, row] of expected.entries()) {
          const item = items.nth(index)
          const link = item.getByRole('link', { name: row.title, exact: true })
          await expect(link, `row ${index} link`).toBeVisible()
          await expect(link, `row ${index} href`).toHaveAttribute('href', row.href)
          await expect(item, `row ${index} time`).toContainText(row.when)
        }
        expect(errors).toEqual([])
      },
    )
  })

  test('B9, point 7: shows file names for the two boards sharing an exact title and for no other board', async ({ browser }) => {
    test.setTimeout(90_000)
    const base = new Date(2026, 11, 6, 12, 0, 0, 0).getTime()

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood-1', title: 'Moodboard', mtimeMs: base + 30_000 },
          { fileName: 'Moodboard 2.board.jsonl', id: 'id-mood-2', title: 'Moodboard', mtimeMs: base + 20_000 },
          { fileName: 'Lowercase.board.jsonl', id: 'id-lower', title: 'moodboard', mtimeMs: base + 10_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: base },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        const items = boardsList(page).getByRole('listitem')
        await expect(items).toHaveCount(4)

        await expect(items.nth(0).getByRole('link', { name: 'Moodboard', exact: true })).toHaveAttribute('href', '/b/Moodboard')
        await expect(items.nth(0)).toContainText('Moodboard.board.jsonl')

        await expect(items.nth(1).getByRole('link', { name: 'Moodboard', exact: true })).toHaveAttribute('href', '/b/Moodboard%202')
        await expect(items.nth(1)).toContainText('Moodboard 2.board.jsonl')

        // Different capitalisation is not a shared title: must not show its file name.
        await expect(items.nth(2).getByRole('link', { name: 'moodboard', exact: true })).toHaveAttribute('href', '/b/Lowercase')
        await expect(items.nth(2)).not.toContainText('Lowercase.board.jsonl')
        await expect(items.nth(2)).not.toContainText('.board.jsonl')

        await expect(items.nth(3).getByRole('link', { name: 'Sleeves', exact: true })).toHaveAttribute('href', '/b/Sleeves')
        await expect(items.nth(3)).not.toContainText('Sleeves.board.jsonl')
        await expect(items.nth(3)).not.toContainText('.board.jsonl')

        expect(errors).toEqual([])
      },
    )
  })

  test('B10, point 7: unreadable and newer board files are listed by file name with their reasons and open read-only when clicked', async ({ browser }) => {
    test.setTimeout(90_000)
    const base = new Date(2026, 11, 6, 12, 0, 0, 0).getTime()

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Healthy.board.jsonl', id: 'id-healthy', title: 'Healthy', mtimeMs: base + 20_000 },
          { kind: 'unreadable', fileName: 'Broken.board.jsonl', mtimeMs: base + 10_000 },
          { kind: 'newer', fileName: 'Future.board.jsonl', id: 'id-future', title: 'Future title', mtimeMs: base },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        const items = boardsList(page).getByRole('listitem')
        await expect(items).toHaveCount(3)

        // Healthy board: normal title, no error wording.
        await expect(items.nth(0).getByRole('link', { name: 'Healthy', exact: true })).toHaveAttribute('href', '/b/Healthy')
        await expect(items.nth(0)).not.toContainText('can’t be read')
        await expect(items.nth(0)).not.toContainText('saved by a newer Yuriful')

        // Unreadable file: listed under file name with "can’t be read".
        const brokenLink = items.nth(1).getByRole('link', { name: 'Broken.board.jsonl', exact: true })
        await expect(brokenLink).toHaveAttribute('href', '/b/Broken')
        await expect(items.nth(1)).toContainText('can’t be read')

        // Newer file: listed under file name with "saved by a newer Yuriful".
        const futureLink = items.nth(2).getByRole('link', { name: 'Future.board.jsonl', exact: true })
        await expect(futureLink).toHaveAttribute('href', '/b/Future')
        await expect(items.nth(2)).toContainText('saved by a newer Yuriful')

        // Clicking the unreadable board opens it read-only as today.
        await brokenLink.click()
        await expect(page).toHaveURL(`${vault.url}/b/Broken`)
        await expect(readonlyBanner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(readonlyBanner(page)).toContainText('Read-only')
        await expect(readonlyBanner(page)).toContainText('The saved board could not be read. It is shown read-only so it cannot be overwritten.')
        await expect(headerSaveStatus(page)).toContainText('Not saving')

        // Clicking the newer board opens it read-only as today.
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await boardsList(page).getByRole('link', { name: 'Future.board.jsonl', exact: true }).click()
        await expect(page).toHaveURL(`${vault.url}/b/Future`)
        await expect(readonlyBanner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(readonlyBanner(page)).toContainText('Read-only')
        await expect(readonlyBanner(page)).toContainText('This board was saved by a newer yuriful. It is read-only here so that nothing in it is lost.')
        await expect(headerSaveStatus(page)).toContainText('Not saving')

        expect(errors).toEqual([])
      },
    )
  })

  test('point 7: a board file held by another program (state "busy") is listed under its file name with "open in another program"', async ({ browser }) => {
    test.setTimeout(90_000)
    const base = new Date(2026, 11, 6, 12, 0, 0, 0).getTime()

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Healthy.board.jsonl', id: 'id-healthy', title: 'Healthy', mtimeMs: base }],
      },
      async ({ vault, page, errors }) => {
        // Augment the real list response with a busy row so this test runs identically on Windows, macOS, and Linux.
        await page.route(
          (url) => url.pathname === '/api/boards',
          async (route) => {
            const response = await route.fetch()
            const list = (await response.json()) as BoardList
            await route.fulfill({
              response,
              json: {
                ...list,
                boards: [
                  { file: 'Held.board.jsonl', id: null, title: null, changed: base + 10_000, state: 'busy' },
                  ...list.boards.filter((r) => !isOtherBoardFile(r.file)),
                ],
              },
            })
          },
        )

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        const firstItem = boardsList(page).getByRole('listitem').first()
        await expect(firstItem.getByRole('link', { name: 'Held.board.jsonl', exact: true })).toHaveAttribute('href', '/b/Held')
        await expect(firstItem).toContainText('open in another program')
        expect(errors).toEqual([])
      },
    )
  })

  test('B11, B12, point 7: each row is a link that opens on Enter, and "New board" is a link to /new', async ({ browser }) => {
    test.setTimeout(90_000)
    const base = new Date(2026, 11, 6, 12, 0, 0, 0).getTime()

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: base + 10_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Opened by Enter', mtimeMs: base },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // B12: "New board" is a link going to /new.
        const newLink = newBoardLink(page)
        await expect(newLink).toBeVisible()
        await expect(newLink).toHaveAttribute('href', '/new')
        await newLink.click()
        await expect(page).toHaveURL(`${vault.url}/new`)
        await waitForBoardReady(page, 'Untitled board')

        // B11: row is a link with href, and pressing Enter on it opens the board.
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        const sleevesLink = boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })
        await expect(sleevesLink).toHaveAttribute('href', '/b/Sleeves')
        await sleevesLink.focus()
        await expect(sleevesLink).toBeFocused()
        await page.keyboard.press('Enter')

        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')
        await expect(page.locator('.scene-layer')).toContainText('Opened by Enter')
        expect(errors).toEqual([])
      },
    )
  })

  test('B13, B2, point 7: /boards in an empty folder says "No boards yet." with no list and offers New board, while / goes to /new', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, context, page, errors }) => {
      await page.goto(`${vault.url}/boards`)
      await waitForListReady(page)
      await expect(page).toHaveTitle('Boards · yuriful')
      await expect(page.getByText('No boards yet.', { exact: true })).toBeVisible()
      await expect(boardsList(page)).toHaveCount(0)
      await expect(newBoardLink(page)).toBeVisible()
      await expect(newBoardLink(page)).toHaveAttribute('href', '/new')

      // Reaching / in the same empty folder goes to /new instead of showing the empty list.
      const tab2 = await context.newPage()
      tab2.on('pageerror', (e) => errors.push(e.message))
      await tab2.goto(`${vault.url}/`)
      await expect(tab2).toHaveURL(`${vault.url}/new`)
      await waitForBoardReady(tab2, 'Untitled board')
      await expect(tab2.getByText('No boards yet.')).toHaveCount(0)
      expect(errors).toEqual([])
    })
  })

  test('B14, point 7: a board added to the folder from outside appears after the tab is hidden and shown again, and not before', async ({ browser }) => {
    test.setTimeout(90_000)
    const older = new Date(2026, 11, 5, 10, 0, 0, 0).getTime()
    const newer = new Date(2026, 11, 6, 16, 0, 0, 0).getTime()

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: older }],
      },
      async ({ vault, page, errors }) => {
        let boardListRequests = 0
        page.on('request', (req) => {
          if (new URL(req.url()).pathname === '/api/boards') boardListRequests++
        })

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await expect(boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()

        const requestsAfterLoad = boardListRequests
        await setPageMarker(page, 'list-same-document')

        // Add a newer board straight into boards/ on disk from outside Yuriful.
        writeSeedBoard(vault.folder, {
          fileName: 'Outside arrival.board.jsonl',
          id: 'id-outside',
          title: 'Outside arrival',
          mtimeMs: newer,
        })

        // Nothing is pushed while the tab remains visible.
        await expect(boardsList(page).getByRole('link', { name: 'Outside arrival' })).toHaveCount(0)
        expect(boardListRequests).toBe(requestsAfterLoad)

        // Hiding and showing the tab reloads the list in place and shows the new board at the top.
        await dispatchTabReturn(page)
        await expect(boardsList(page).getByRole('link', { name: 'Outside arrival', exact: true })).toBeVisible()
        const items = boardsList(page).getByRole('listitem')
        await expect(items).toHaveCount(2)
        await expect(items.nth(0).getByRole('link', { name: 'Outside arrival', exact: true })).toHaveAttribute('href', '/b/Outside%20arrival')
        await expect(items.nth(1).getByRole('link', { name: 'Moodboard', exact: true })).toHaveAttribute('href', '/b/Moodboard')
        expect(await getPageMarker(page)).toBe('list-same-document')
        expect(errors).toEqual([])
      },
    )
  })

  test('B15, point 7: when GET /api/boards fails, /boards shows "Can’t reach Yuriful. Reload to try again." with no rows and no New board link, and recovers on reload', async ({ browser }) => {
    test.setTimeout(90_000)
    const base = new Date(2026, 11, 6, 12, 0, 0, 0).getTime()

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: base }],
      },
      async ({ vault, page, errors }) => {
        const boardsUrl = (url: URL) => url.pathname === '/api/boards'
        const abortBoards = (route: Parameters<Parameters<typeof page.route>[1]>[0]) => route.abort('connectionrefused')
        await page.route(boardsUrl, abortBoards)

        await page.goto(`${vault.url}/boards`)
        await expect(page.getByText('Can’t reach Yuriful. Reload to try again.')).toBeVisible({ timeout: APP_READY_MS })
        await expect(boardsList(page)).toHaveCount(0)
        await expect(page.getByRole('link', { name: 'Moodboard' })).toHaveCount(0)
        await expect(newBoardLink(page)).toHaveCount(0)

        // Once Yuriful answers again, reloading shows the list.
        await page.unroute(boardsUrl, abortBoards)
        await page.reload()
        await waitForListReady(page)
        await expect(boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()
        expect(errors).toEqual([])
      },
    )
  })
})

/**
 * The list page in a narrow window (B8, B12, at any width a window can be given):
 * N1. From 320 px up, the heading, New board, each row's title and each row's time are inside the
 *     window, with no sideways scrolling of the list page.
 * N2. A long title wraps inside its row; the time stays on one line and is never pushed out.
 */
test.describe('the list page at any window width (B8, B12, N1, N2)', () => {
  const LONG_TITLE = 'Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it'.padEnd(120, '!')
  const AT = new Date(2026, 11, 1, 9, 30, 0, 0).getTime()

  for (const width of [320, 480, 683, 1280]) {
    test(`N1, N2: at ${width} px wide, New board and every row's title, file name and time are inside the window, and the page does not scroll sideways`, async ({ browser }) => {
      test.setTimeout(90_000)
      expect(LONG_TITLE).toHaveLength(120)
      await withBoardsVault(
        browser,
        {
          folderName: 'Yuriful',
          boards: [
            { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: AT + 30_000 },
            { fileName: 'Record jackets.board.jsonl', id: 'id-long', title: LONG_TITLE, mtimeMs: AT + 20_000 },
            { fileName: 'Moodboard.board.jsonl', id: 'id-mood-1', title: 'Moodboard', mtimeMs: AT + 10_000 },
            { fileName: 'Moodboard 2.board.jsonl', id: 'id-mood-2', title: 'Moodboard', mtimeMs: AT },
          ],
        },
        async ({ vault, page, errors }) => {
          await page.setViewportSize({ width, height: 800 })
          await page.goto(`${vault.url}/boards`)
          await waitForListReady(page)
          const items = boardsList(page).getByRole('listitem')
          await expect(items).toHaveCount(4)

          const inside = async (what: string, locator: ReturnType<typeof page.locator>) => {
            await expect(locator, what).toBeVisible()
            const box = await locator.boundingBox()
            expect(box, what).not.toBeNull()
            expect(box!.x, `${what}: left edge`).toBeGreaterThanOrEqual(0)
            expect(box!.x + box!.width, `${what}: right edge at ${width} px`).toBeLessThanOrEqual(width + 0.5)
          }

          await inside('the heading', boardsHeading(page))
          await inside('New board', newBoardLink(page))
          const when = expectedTimeWords(AT, new Date())
          const titles = ['Sleeves', LONG_TITLE, 'Moodboard', 'Moodboard']
          const timeHeights: number[] = []
          for (const [index, title] of titles.entries()) {
            const item = items.nth(index)
            await inside(`row ${index}'s link`, item.getByRole('link', { name: title, exact: true }))
            const time = item.getByText(when, { exact: true })
            await inside(`row ${index}'s time`, time)
            timeHeights.push((await time.boundingBox())!.height)
          }
          await inside('the first file name', items.nth(2).getByText('Moodboard.board.jsonl'))
          await inside('the second file name', items.nth(3).getByText('Moodboard 2.board.jsonl'))

          // N2: the long title wraps onto more than one line; the time beside it stays on one, as on a short row.
          const longLink = items.nth(1).getByRole('link', { name: LONG_TITLE, exact: true })
          expect(await longLink.evaluate((el) => el.getClientRects().length)).toBeGreaterThan(1)
          expect(timeHeights[1]).toBeCloseTo(timeHeights[0]!, 0)

          const widths = await page.evaluate(() => {
            const main = document.querySelector('main')!
            return { page: [document.documentElement.scrollWidth, document.documentElement.clientWidth], main: [main.scrollWidth, main.clientWidth] }
          })
          expect(widths.page[0], 'the page scrolls sideways').toBeLessThanOrEqual(widths.page[1]!)
          expect(widths.main[0], 'the list scrolls sideways').toBeLessThanOrEqual(widths.main[1]!)
          expect(errors).toEqual([])
        },
      )
    })
  }
})

/**
 * N1 and N2 for step 3c-2: what the row's actions add fits the window as the rows do, from 320 px up:
 * each row's Actions button, its open menu, the rename field with its hint, the notice at the foot and
 * Deleted boards open, with no sideways scrolling at any step.
 */
test.describe('the list page’s actions at any window width (N1, N2, step 3c-2)', () => {
  const LONG_TITLE = 'Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it'.padEnd(120, '!')
  const AT = new Date(2026, 11, 1, 9, 30, 0, 0).getTime()

  for (const width of [320, 480, 1280]) {
    test(`N1, N2: at ${width} px wide, each Actions button, the open menu, the rename field and its hint, the notice and Deleted boards are inside the window, and the page does not scroll sideways`, async ({ browser }) => {
      test.setTimeout(90_000)
      await withBoardsVault(
        browser,
        {
          folderName: 'Yuriful',
          boards: [
            { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: AT + 30_000 },
            { fileName: 'Record jackets.board.jsonl', id: 'id-long', title: LONG_TITLE, mtimeMs: AT + 20_000 },
            { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: AT + 10_000 },
          ],
        },
        async ({ vault, page, errors }) => {
          await page.setViewportSize({ width, height: 640 })
          await page.goto(`${vault.url}/boards`)
          await waitForListReady(page)

          const inside = async (what: string, locator: ReturnType<typeof page.locator>) => {
            await expect(locator, what).toBeVisible()
            const box = await locator.boundingBox()
            expect(box, what).not.toBeNull()
            expect(box!.x, `${what}: left edge`).toBeGreaterThanOrEqual(0)
            expect(box!.x + box!.width, `${what}: right edge at ${width} px`).toBeLessThanOrEqual(width + 0.5)
            expect(box!.y, `${what}: top edge`).toBeGreaterThanOrEqual(0)
          }
          const noSideways = async (when: string) => {
            const widths = await page.evaluate(() => {
              const main = document.querySelector('main')!
              return { page: [document.documentElement.scrollWidth, document.documentElement.clientWidth], main: [main.scrollWidth, main.clientWidth] }
            })
            expect(widths.page[0], `${when}: the page scrolls sideways`).toBeLessThanOrEqual(widths.page[1]!)
            expect(widths.main[0], `${when}: the list scrolls sideways`).toBeLessThanOrEqual(widths.main[1]!)
          }

          for (const title of ['Sleeves', LONG_TITLE, 'Moodboard']) await inside(`Actions for ${title.slice(0, 12)}`, rowActionsButton(page, title))
          await noSideways('the rows')

          // The menu of the last row, where the list ends.
          await rowActionsButton(page, 'Moodboard').click()
          for (const item of ['Rename', 'Duplicate', 'Delete'] as const) await inside(`the menu's ${item}`, actionMenuItem(page, item))
          await noSideways('the menu open')
          await page.keyboard.press('Escape')
          await expect(actionsMenu(page)).toHaveCount(0)

          // The rename field of the long title, and its hint.
          await rowActionsButton(page, LONG_TITLE).click()
          await actionMenuItem(page, 'Rename').click()
          await inside('the rename field', renameInput(page))
          await inside('the hint', page.getByText('Enter to keep · Esc to cancel', { exact: true }))
          await noSideways('the rename field open')
          await page.keyboard.press('Escape')
          await expect(renameInput(page)).toHaveCount(0)

          // The notice at the foot, and Deleted boards open.
          await rowActionsButton(page, LONG_TITLE).click()
          await actionMenuItem(page, 'Delete').click()
          await expect(listNotice(page)).toBeVisible()
          await deletedBoardsButton(page).click()
          await expect(deletedBoardsList(page)).toBeVisible()
          await inside('Deleted boards', deletedBoardsButton(page))
          await inside("the deleted board's Restore", deletedBoardRestoreButton(page, LONG_TITLE))
          await inside('the notice', listNotice(page))
          await inside("the notice's Restore", listNoticeRestoreButton(page))
          await noSideways('the notice and Deleted boards')
          expect(errors).toEqual([])
        },
      )
    })
  }
})

test.describe('without a folder (plain development server)', () => {
  // Note: passes on today's code before 3c-1 is built, because the plain development server already
  // opens browser storage on any path. Once 3c-1 adds address routing and the list page, this test
  // catches the mistake of showing /boards, /new, or B5 when started without a folder (point 3).
  test('point 3: /boards, /new, and /b/anything each show the browser’s own board with no list', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    await page.goto('/')
    await waitForBoardReady(page)
    await retitleBoardInPage(page, 'Browser board')
    await addNoteOnCanvas(page, 'Saved in browser storage')
    await waitSaved(page)

    for (const pathname of ['/boards', '/new', '/b/anything']) {
      await page.goto(pathname)
      await waitForBoardReady(page, 'Browser board')
      await expect(page.locator('.scene-layer')).toContainText('Saved in browser storage')
      await expect(headerSaveStatus(page)).toContainText('Saved on this device')
      await expect(titleInput(page)).toHaveValue('Browser board')
      await expect(boardsHeading(page)).toHaveCount(0)
      await expect(boardsList(page)).toHaveCount(0)
      await expect(newBoardLink(page)).toHaveCount(0)
      await expect(page.getByText(/There is no board named/)).toHaveCount(0)
    }

    expect(errors).toEqual([])
  })
})
