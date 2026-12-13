/**
 * Slice 4 step 4e ("search on the board list" and opening a board at `#<id>`,
 * docs/agent-canvas-slice-4-plan.md: rules R42 to R44, "Settled before the tests of 4e were
 * written" points 1 to 11, and rule V1 of Slice 2).
 *
 * Vault tests each start a fresh `npm run vault` process on a temporary folder and free port
 * (never port 5173) with `ownBoardsOnly` applied, so they run cleanly in all three recording
 * shapes. Search words are chosen not to match the two other boards of `otherBoards.ts`.
 */
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import { viewKey } from '../src/persistence/viewStore.ts'
import {
  addNoteOnCanvas,
  boardsHeading,
  boardsList,
  deleteBoardViaApi,
  dispatchTabReturn,
  getPageMarker,
  newBoardLink,
  openBeforeSentinel,
  actionMenuItem,
  readonlyBanner,
  renameInput,
  retitleBoardInPage,
  rowActionsButton,
  setPageMarker,
  titleInput,
  waitForBoardReady,
  waitForListReady,
} from './boardPages.ts'
import {
  deletedBoardsButton,
  expectHitItem,
  expectLandedOnTarget,
  hitHref,
  hitLinkByLine,
  readClearCanvas,
  readDrawnView,
  readItemScreenBox,
  logHeaderStatusFromLoad,
  readHeaderStatusLog,
  readHeaderStatusSinceLoad,
  searchBox,
  searchResults,
  seedCaption,
  seedFrame,
  seedImage,
  seedText,
  selectedLayerIds,
  snapshotFolderWithMtimes,
  spacePan,
  trackNonGetRequests,
  watchHeaderStatus,
  withSearchVault,
  writeSearchBoard,
} from './boardSearchPages.ts'
import { APP_READY_MS, AUTOSAVE_QUIET_MS, SELECT_ALL, waitSaved } from './helpers.ts'
import { headerSaveStatus } from './vaultProcess.ts'

test.describe.configure({ mode: 'default' })

const BASE_MS = new Date(2026, 11, 6, 12, 0, 0, 0).getTime()

/** Waits until the board's remembered view in localStorage matches `expected` (zoom within 1%, pan within 2 px). */
async function waitForRememberedView(
  page: Page,
  boardId: string,
  expected: { zoom: number; panX?: number; panY?: number },
): Promise<void> {
  const key = viewKey(boardId)
  await expect
    .poll(
      async () =>
        page.evaluate(
          ({ storageKey, target }) => {
            const raw = localStorage.getItem(storageKey)
            if (!raw) return false
            try {
              const parsed = JSON.parse(raw) as { zoom?: unknown; panX?: unknown; panY?: unknown }
              if (typeof parsed.zoom !== 'number' || typeof parsed.panX !== 'number' || typeof parsed.panY !== 'number') return false
              if (Math.abs(parsed.zoom - target.zoom) / target.zoom > 0.01) return false
              if (target.panX !== undefined && Math.abs(parsed.panX - target.panX) > 2) return false
              if (target.panY !== undefined && Math.abs(parsed.panY - target.panY) > 2) return false
              return true
            } catch {
              return false
            }
          },
          { storageKey: key, target: expected },
        ),
      { timeout: APP_READY_MS },
    )
    .toBe(true)
}

/** Rule V1: since the board said "Saved to Yuriful" as it loaded, its header's words have not changed, also for a moment. */
async function expectStatusUntouchedSinceLoad(page: Page): Promise<void> {
  await page.waitForTimeout(AUTOSAVE_QUIET_MS)
  expect(await readHeaderStatusSinceLoad(page, 'Saved to Yuriful')).toEqual(['Saved to Yuriful'])
}

/** True when `first` appears before `second` in document order. */
async function isBeforeInDom(first: Locator, second: Locator): Promise<boolean> {
  const a = await first.elementHandle()
  const b = await second.elementHandle()
  if (!a || !b) return false
  try {
    return await a.evaluate((elA, elB) => (elA.compareDocumentPosition(elB) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, b)
  } finally {
    await a.dispose()
    await b.dispose()
  }
}

test.describe('search on the board list and opening a board at #<id> (4e, R42 to R44)', () => {
  test('point 2: searchbox has name and placeholder when a folder holds a board, and is absent in an empty folder and when Yuriful cannot be reached', async ({ browser }) => {
    test.setTimeout(90_000)

    // 1. Folder holding a board: searchbox appears below "Boards" heading and above the board rows.
    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Sleeves.board.jsonl',
            id: 'board-sleeves',
            board: {
              title: 'Sleeves',
              frames: [],
              objects: [seedText('tx-1', 'Warm grain sleeve')],
            },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        const field = searchBox(page)
        await expect(field).toBeVisible()
        await expect(field).toHaveAttribute('placeholder', 'Search all boards')

        const headingBox = (await boardsHeading(page).boundingBox())!
        const fieldBox = (await field.boundingBox())!
        const listBox = (await boardsList(page).boundingBox())!
        expect(fieldBox.y, 'searchbox sits below the Boards heading').toBeGreaterThanOrEqual(headingBox.y + headingBox.height - 1)
        expect(fieldBox.y + fieldBox.height, 'searchbox sits above the Boards rows').toBeLessThanOrEqual(listBox.y + 1)

        // 2. When Yuriful cannot be reached on load, no searchbox is shown; reloading recovers it.
        const boardsUrl = (url: URL) => url.pathname === '/api/boards'
        const abortBoards = (route: Route) => route.abort('connectionrefused')
        await page.route(boardsUrl, abortBoards)
        await page.reload()

        await expect(page.getByText('Can’t reach Yuriful. Reload to try again.')).toBeVisible({ timeout: APP_READY_MS })
        await expect(searchBox(page)).toHaveCount(0)
        await expect(boardsList(page)).toHaveCount(0)

        await page.unroute(boardsUrl, abortBoards)
        await page.reload()
        await waitForListReady(page)
        await expect(searchBox(page)).toBeVisible()
        expect(errors).toEqual([])
      },
    )

    // 3. Empty folder: no searchbox on /boards.
    await withSearchVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      await page.goto(`${vault.url}/boards`)
      await waitForListReady(page)
      await expect(page.getByText('No boards yet.', { exact: true })).toBeVisible()
      await expect(newBoardLink(page)).toBeVisible()
      await expect(searchBox(page)).toHaveCount(0)
      expect(errors).toEqual([])
    })
  })

  test('point 3, R42: typing five letters quickly sends one /api/find request; pressing Enter sends at once with no duplicate after the pause; empty, spaces and quotes send nothing', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Studio.board.jsonl',
            id: 'board-studio',
            board: {
              title: 'Studio',
              frames: [],
              objects: [
                seedText('tx-grain', 'Warm grain swatch', { left: 20, top: 20 }),
                seedText('tx-velvet', 'Velvet linen proof', { left: 20, top: 120 }),
              ],
            },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        const findQueries: string[] = []
        page.on('request', (req) => {
          const url = new URL(req.url())
          if (url.pathname === '/api/find') findQueries.push(url.searchParams.get('q') ?? '')
        })

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // Five letters typed faster than the 250 ms pause produce one /api/find request.
        const field = searchBox(page)
        await field.click()
        await expect(field).toBeFocused()
        await field.pressSequentially('grain', { delay: 20 })
        await expect(hitLinkByLine(page, 'Warm grain swatch')).toBeVisible({ timeout: APP_READY_MS })
        await page.waitForTimeout(600)
        expect(findQueries).toEqual(['grain'])

        // Clearing returns the board list without sending another /api/find.
        await field.press(SELECT_ALL)
        await field.press('Backspace')
        await expect(boardsList(page)).toBeVisible({ timeout: APP_READY_MS })
        expect(findQueries).toEqual(['grain'])

        // Pressing Enter straight after typing sends one request at once, with no second request when the pause ends.
        findQueries.length = 0
        await field.fill('velvet')
        await field.press('Enter')
        await expect(hitLinkByLine(page, 'Velvet linen proof')).toBeVisible({ timeout: APP_READY_MS })
        await page.waitForTimeout(600)
        expect(findQueries).toEqual(['velvet'])

        // Empty, spaces only, and quotation marks only are treated as an empty field and send nothing.
        await field.press(SELECT_ALL)
        await field.press('Backspace')
        await expect(boardsList(page)).toBeVisible({ timeout: APP_READY_MS })
        findQueries.length = 0

        for (const blank of ['   ', '""', '   "   "   ']) {
          await field.fill(blank)
          await field.press('Enter')
          await page.waitForTimeout(450)
          expect(findQueries, `no /api/find for ${JSON.stringify(blank)}`).toEqual([])
          await expect(boardsList(page)).toBeVisible()
          await expect(searchResults(page)).toHaveCount(0)
        }

        expect(errors).toEqual([])
      },
    )
  })

  test('point 3: an older /api/find answer held back and released after a newer answer is dropped', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Swatches.board.jsonl',
            id: 'board-swatches',
            board: {
              title: 'Swatches',
              frames: [],
              objects: [
                seedText('tx-copper', 'Warm copper ink', { left: 20, top: 20 }),
                seedText('tx-grain', 'Warm grain linen', { left: 20, top: 120 }),
              ],
            },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        let firstIntercepted!: () => void
        const firstReady = new Promise<void>((resolve) => {
          firstIntercepted = resolve
        })
        let releaseFirst!: () => void
        const holdFirst = new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
        let heldOnce = false

        await page.route(
          (url) => url.pathname === '/api/find',
          async (route) => {
            const q = new URL(route.request().url()).searchParams.get('q') ?? ''
            if (q === 'warm' && !heldOnce) {
              heldOnce = true
              const response = await route.fetch()
              firstIntercepted()
              await holdFirst
              try {
                await route.fulfill({ response })
              } catch {
                // The page may have aborted the older request when newer words were typed.
              }
              return
            }
            await route.continue()
          },
        )

        try {
          await page.goto(`${vault.url}/boards`)
          await waitForListReady(page)

          const field = searchBox(page)
          await field.fill('warm')
          await field.press('Enter')
          await firstReady

          // Type further words while the first answer is still in flight.
          await field.fill('warm grain')
          await field.press('Enter')
          await expect(hitLinkByLine(page, 'Warm grain linen')).toBeVisible({ timeout: APP_READY_MS })
          await expect(hitLinkByLine(page, 'Warm copper ink')).toHaveCount(0)

          // Release the stale first answer: the second words' hits must stay and the first's must never show.
          releaseFirst()
          await page.waitForTimeout(500)
          await expect(hitLinkByLine(page, 'Warm grain linen')).toBeVisible()
          await expect(hitLinkByLine(page, 'Warm copper ink')).toHaveCount(0)
          expect(errors).toEqual([])
        } finally {
          releaseFirst()
        }
      },
    )
  })

  test('point 4, point 5, point 7, R42, R43: searching replaces Boards and Deleted boards with Search results, groups hits newest first, shows every kind’s where-text before the link as its description, marks matched words and sets exact hrefs', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Old draft.board.jsonl',
            id: 'board-binned',
            board: { title: 'Old draft', frames: [], objects: [seedText('tx-bin', 'Binned grain draft')] },
            mtimeMs: BASE_MS - 60_000,
          },
          {
            fileName: 'Older notes.board.jsonl',
            id: 'board-older',
            board: {
              title: 'Older notes',
              frames: [seedFrame('fr-scans', 'Scans', { left: 0, top: 0, width: 500, height: 420 })],
              objects: [
                seedText('tx-older', 'Warm paper grain', { left: 20, top: 20, frameId: 'fr-scans' }),
                seedImage('im-scans', 'asset-scan', { left: 20, top: 140, frameId: 'fr-scans' }),
              ],
            },
            assets: [{ id: 'asset-scan', name: 'grain-scan-01.png' }],
            mtimeMs: BASE_MS,
          },
          {
            fileName: 'Grain board.board.jsonl',
            id: 'board-grain',
            board: {
              title: 'Warm grain album',
              frames: [
                seedFrame('fr-sleeves', 'Sleeves', { left: 0, top: 0, width: 500, height: 500 }),
                seedFrame('fr-grain', 'Grain frame', { left: 600, top: 0, width: 300, height: 220 }),
              ],
              objects: [
                seedText('tx-in-frame', 'WarmGrain print note', { left: 20, top: 20, frameId: 'fr-sleeves' }),
                seedImage('im-in-frame', 'asset-sleeve', { left: 20, top: 140, frameId: 'fr-sleeves' }),
                seedCaption('cap-in-frame', 'im-in-frame', 'Grain caption inside sleeves', { left: 20, top: 300, frameId: 'fr-sleeves' }),
                seedText('tx loose#1', 'Loose Grain note', { left: 20, top: 620 }),
                seedImage('im-loose', 'asset-loose', { left: 20, top: 740 }),
                seedCaption('cap-loose', 'im-loose', 'Loose grain caption', { left: 20, top: 900 }),
              ],
            },
            assets: [
              { id: 'asset-sleeve', name: 'warm-grain-03.png' },
              { id: 'asset-loose', name: 'cobalt-grain-02.png' },
            ],
            mtimeMs: BASE_MS + 30_000,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        // Put one board in this computer's bin so "Deleted boards" is shown on /boards before searching.
        await deleteBoardViaApi(vault, 'Old draft.board.jsonl')

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await expect(boardsList(page)).toBeVisible()
        await expect(deletedBoardsButton(page)).toBeVisible()

        // Search "grain": rows and Deleted boards disappear; heading, New board and searchbox stay.
        const field = searchBox(page)
        await field.fill('grain')
        await field.press('Enter')

        const region = searchResults(page)
        await expect(region).toBeVisible({ timeout: APP_READY_MS })
        await expect(boardsHeading(page)).toBeVisible()
        await expect(newBoardLink(page)).toBeVisible()
        await expect(field).toBeVisible()
        await expect(boardsList(page)).toHaveCount(0)
        await expect(deletedBoardsButton(page)).toHaveCount(0)

        // Two boards found, most recently changed first, each with a level-2 heading holding its title link.
        const headings = region.getByRole('heading', { level: 2 })
        await expect(headings).toHaveCount(2)

        const firstBoardLink = headings.nth(0).getByRole('link', { name: 'Warm grain album', exact: true })
        await expect(firstBoardLink).toHaveAttribute('href', '/b/Grain%20board')
        await expect(headings.nth(0)).not.toContainText('.board.jsonl')

        const secondBoardLink = headings.nth(1).getByRole('link', { name: 'Older notes', exact: true })
        await expect(secondBoardLink).toHaveAttribute('href', '/b/Older%20notes')
        await expect(headings.nth(1)).not.toContainText('.board.jsonl')

        // Two hit lists, one per board.
        const hitLists = region.getByRole('list')
        await expect(hitLists).toHaveCount(2)

        // First board's 8 hits in reading order, covering every kind and where-text wording.
        const firstItems = hitLists.nth(0).getByRole('listitem')
        await expect(firstItems).toHaveCount(8)
        await expectHitItem(firstItems.nth(0), {
          line: 'Warm grain album',
          where: 'The board’s title',
          href: '/b/Grain%20board',
          marks: ['grain'],
        })
        await expectHitItem(firstItems.nth(1), {
          line: 'WarmGrain print note',
          where: 'Sleeves',
          href: hitHref('Grain board.board.jsonl', 'tx-in-frame'),
          marks: ['Grain'],
        })
        await expectHitItem(firstItems.nth(2), {
          line: 'warm-grain-03.png',
          where: 'Sleeves · image',
          href: hitHref('Grain board.board.jsonl', 'im-in-frame'),
          marks: ['grain'],
        })
        await expectHitItem(firstItems.nth(3), {
          line: 'Grain caption inside sleeves',
          where: 'Sleeves · caption',
          href: hitHref('Grain board.board.jsonl', 'cap-in-frame'),
          marks: ['Grain'],
        })
        await expectHitItem(firstItems.nth(4), {
          line: 'Grain frame',
          where: 'Frame',
          href: hitHref('Grain board.board.jsonl', 'fr-grain'),
          marks: ['Grain'],
        })
        await expectHitItem(firstItems.nth(5), {
          line: 'Loose Grain note',
          where: 'In no frame',
          href: '/b/Grain%20board#tx%20loose%231',
          marks: ['Grain'],
        })
        await expectHitItem(firstItems.nth(6), {
          line: 'cobalt-grain-02.png',
          where: 'In no frame · image',
          href: hitHref('Grain board.board.jsonl', 'im-loose'),
          marks: ['grain'],
        })
        await expectHitItem(firstItems.nth(7), {
          line: 'Loose grain caption',
          where: 'In no frame · caption',
          href: hitHref('Grain board.board.jsonl', 'cap-loose'),
          marks: ['grain'],
        })

        // Second board's 2 hits in reading order.
        const secondItems = hitLists.nth(1).getByRole('listitem')
        await expect(secondItems).toHaveCount(2)
        await expectHitItem(secondItems.nth(0), {
          line: 'Warm paper grain',
          where: 'Scans',
          href: hitHref('Older notes.board.jsonl', 'tx-older'),
          marks: ['grain'],
        })
        await expectHitItem(secondItems.nth(1), {
          line: 'grain-scan-01.png',
          where: 'Scans · image',
          href: hitHref('Older notes.board.jsonl', 'im-scans'),
          marks: ['grain'],
        })

        // Searching two words marks touching terms as one <mark> ("WarmGrain") and separate terms as two.
        await field.fill('warm grain')
        await field.press('Enter')
        await expect(hitLinkByLine(page, 'WarmGrain print note').locator('mark')).toHaveText(['WarmGrain'], { timeout: APP_READY_MS })
        await expect(hitLinkByLine(page, 'warm-grain-03.png').locator('mark')).toHaveText(['warm', 'grain'])
        await expect(hitLinkByLine(page, 'Warm paper grain').locator('mark')).toHaveText(['Warm', 'grain'])

        // Leaving search brings both Boards and Deleted boards back.
        await field.press('Escape')
        await expect(boardsList(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(deletedBoardsButton(page)).toBeVisible()
        await expect(searchResults(page)).toHaveCount(0)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 4: two boards found with the same exact title show their file names beside the heading link (not in its name), and no other board does', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Moodboard.board.jsonl',
            id: 'id-mood-1',
            board: { title: 'Moodboard', frames: [], objects: [seedText('tx-1', 'Grain and velvet study')] },
            mtimeMs: BASE_MS + 30_000,
          },
          {
            fileName: 'Moodboard 2.board.jsonl',
            id: 'id-mood-2',
            board: { title: 'Moodboard', frames: [], objects: [seedText('tx-2', 'Grain paper print')] },
            mtimeMs: BASE_MS + 20_000,
          },
          {
            fileName: 'Lowercase.board.jsonl',
            id: 'id-lower',
            board: { title: 'moodboard', frames: [], objects: [seedText('tx-3', 'Grain ink proof')] },
            mtimeMs: BASE_MS + 10_000,
          },
          {
            fileName: 'Sleeves.board.jsonl',
            id: 'id-sleeves',
            board: { title: 'Sleeves', frames: [], objects: [seedText('tx-4', 'Grain matte sleeve')] },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // All four match "grain": only the two boards with the exact title "Moodboard" show file names beside the link.
        const field = searchBox(page)
        await field.fill('grain')
        await field.press('Enter')

        const headings = searchResults(page).getByRole('heading', { level: 2 })
        await expect(headings).toHaveCount(4, { timeout: APP_READY_MS })

        const h0Link = headings.nth(0).getByRole('link')
        await expect(h0Link).toHaveCount(1)
        await expect(h0Link).toHaveAccessibleName('Moodboard')
        await expect(h0Link).toHaveAttribute('href', '/b/Moodboard')
        await expect(headings.nth(0)).toContainText('Moodboard.board.jsonl')

        const h1Link = headings.nth(1).getByRole('link')
        await expect(h1Link).toHaveCount(1)
        await expect(h1Link).toHaveAccessibleName('Moodboard')
        await expect(h1Link).toHaveAttribute('href', '/b/Moodboard%202')
        await expect(headings.nth(1)).toContainText('Moodboard 2.board.jsonl')

        // Different capitalisation ("moodboard") and a unique title ("Sleeves") do not show file names.
        const h2Link = headings.nth(2).getByRole('link')
        await expect(h2Link).toHaveAccessibleName('moodboard')
        await expect(h2Link).toHaveAttribute('href', '/b/Lowercase')
        await expect(headings.nth(2)).not.toContainText('.board.jsonl')

        const h3Link = headings.nth(3).getByRole('link')
        await expect(h3Link).toHaveAccessibleName('Sleeves')
        await expect(h3Link).toHaveAttribute('href', '/b/Sleeves')
        await expect(headings.nth(3)).not.toContainText('.board.jsonl')

        // When only one of the two "Moodboard" boards is found ("velvet"), its file name is not shown.
        await field.fill('velvet')
        await field.press('Enter')
        await expect(headings).toHaveCount(1, { timeout: APP_READY_MS })
        await expect(headings.nth(0).getByRole('link')).toHaveAccessibleName('Moodboard')
        await expect(headings.nth(0)).not.toContainText('Moodboard.board.jsonl')
        await expect(headings.nth(0)).not.toContainText('.board.jsonl')
        expect(errors).toEqual([])
      },
    )
  })

  test('point 6: nothing found, more than 50 hits and one or two unreadable boards show the exact sentences', async ({ browser }) => {
    test.setTimeout(90_000)

    const fiftyOneTexts = Array.from({ length: 51 }, (_, i) =>
      seedText(`tx-${String(i + 1).padStart(2, '0')}`, `Halftone proof ${String(i + 1).padStart(2, '0')}`, {
        left: 20,
        top: i * 80,
      }),
    )

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Many hits.board.jsonl',
            id: 'board-many',
            board: { title: 'Many hits', frames: [], objects: fiftyOneTexts },
            mtimeMs: BASE_MS + 10_000,
          },
          { kind: 'unreadable', fileName: 'Broken.board.jsonl', mtimeMs: BASE_MS },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        const field = searchBox(page)
        const region = searchResults(page)

        // Nothing found + one unreadable board (singular sentence).
        await field.fill('letterpress')
        await field.press('Enter')
        const nothingLine = region.getByText('Nothing found for “letterpress”.', { exact: true })
        const singularLine = region.getByText('Not searched, because it can’t be read: Broken.board.jsonl.', { exact: true })
        await expect(nothingLine).toBeVisible({ timeout: APP_READY_MS })
        await expect(singularLine).toBeVisible()
        await expect(region.getByRole('link')).toHaveCount(0)
        expect(await isBeforeInDom(nothingLine, singularLine), 'not-searched note appears last').toBe(true)

        // 51 matching cards -> 50 shown, followed by the "Showing the first 50" sentence, followed by not-searched last.
        await field.fill('halftone')
        await field.press('Enter')
        const hitItems = region.getByRole('list').getByRole('listitem')
        await expect(hitItems).toHaveCount(50, { timeout: APP_READY_MS })
        await expect(hitLinkByLine(page, 'Halftone proof 01')).toBeVisible()
        await expect(hitLinkByLine(page, 'Halftone proof 50')).toBeVisible()
        await expect(hitLinkByLine(page, 'Halftone proof 51')).toHaveCount(0)

        const moreLine = region.getByText('Showing the first 50. Add a word to narrow it down.', { exact: true })
        const notSearchedAfterMore = region.getByText('Not searched, because it can’t be read: Broken.board.jsonl.', { exact: true })
        await expect(moreLine).toBeVisible()
        await expect(notSearchedAfterMore).toBeVisible()
        expect(await isBeforeInDom(hitItems.nth(49), moreLine), '"Showing the first 50" sits under the hits').toBe(true)
        expect(await isBeforeInDom(moreLine, notSearchedAfterMore), 'not-searched sentence sits last').toBe(true)

        // Add a second unreadable (newer-format) board whose file name sorts before Broken.board.jsonl -> plural sentence in file-name order.
        writeSearchBoard(vault.folder, {
          kind: 'newer',
          fileName: 'Alpha future.board.jsonl',
          mtimeMs: BASE_MS + 20_000,
        })
        await field.fill('quartz')
        await field.press('Enter')
        await expect(region.getByText('Nothing found for “quartz”.', { exact: true })).toBeVisible({ timeout: APP_READY_MS })
        await expect(
          region.getByText('Not searched, because they can’t be read: Alpha future.board.jsonl, Broken.board.jsonl.', { exact: true }),
        ).toBeVisible()

        expect(errors).toEqual([])
      },
    )
  })

  test('point 6: when Yuriful stops while searching, the page shows "Can’t reach Yuriful. Reload to try again."', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Sleeves.board.jsonl',
            id: 'board-sleeves',
            board: { title: 'Sleeves', frames: [], objects: [seedText('tx-1', 'Warm grain sleeve')] },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await expect(searchBox(page)).toBeVisible()

        await vault.stop()

        const field = searchBox(page)
        await field.fill('grain')
        await field.press('Enter')
        await expect(page.getByText('Can’t reach Yuriful. Reload to try again.', { exact: true })).toBeVisible({ timeout: APP_READY_MS })
        await expect(boardsList(page)).toHaveCount(0)

        // Restarting Yuriful and reloading restores the page.
        await vault.restart()
        await page.reload()
        await waitForListReady(page)
        await expect(hitLinkByLine(page, 'Warm grain sleeve')).toBeVisible({ timeout: APP_READY_MS })
        expect(errors).toEqual([])
      },
    )
  })

  test('point 8: address follows typed words as /boards?q=... without growing history, reload and Back from a hit restore the search, clearing returns /boards, and B5 keeps its address', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Sleeves.board.jsonl',
            id: 'board-sleeves',
            board: {
              title: 'Sleeves',
              frames: [],
              objects: [
                seedText('tx-warm', 'Warm grain cover', { left: 1600, top: 1200 }),
                seedText('tx-warm-only', 'Warm copper sheet', { left: 1600, top: 1320 }),
                seedText('tx-velvet', 'Velvet liner', { left: 120, top: 120 }),
              ],
            },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        const sentinel = await openBeforeSentinel(page, vault.url)
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        const historyAtList = await page.evaluate(() => history.length)

        // Typing words updates the address in place as /boards?q=... with %20 for spaces and no extra history entry.
        const field = searchBox(page)
        await field.fill('warm')
        await field.press('Enter')
        await expect(hitLinkByLine(page, 'Warm grain cover')).toBeVisible({ timeout: APP_READY_MS })
        await expect(hitLinkByLine(page, 'Warm copper sheet')).toBeVisible()
        await expect(page).toHaveURL(`${vault.url}/boards?q=warm`)
        expect(await page.evaluate(() => history.length)).toBe(historyAtList)

        await field.fill('warm grain')
        await field.press('Enter')
        await expect(page).toHaveURL(`${vault.url}/boards?q=warm%20grain`)
        await expect(hitLinkByLine(page, 'Warm grain cover')).toBeVisible()
        await expect(hitLinkByLine(page, 'Warm copper sheet')).toHaveCount(0, { timeout: APP_READY_MS })
        expect(await page.evaluate(() => history.length)).toBe(historyAtList)

        // Reloading /boards?q=warm%20grain restores both the field and the results.
        await page.reload()
        await waitForListReady(page)
        await expect(searchBox(page)).toHaveValue('warm grain')
        await expect(hitLinkByLine(page, 'Warm grain cover')).toBeVisible({ timeout: APP_READY_MS })
        await expect(page).toHaveURL(`${vault.url}/boards?q=warm%20grain`)

        // Opening a hit and pressing Back returns to /boards?q=warm%20grain with the search restored.
        await hitLinkByLine(page, 'Warm grain cover').click()
        await waitForBoardReady(page, 'Sleeves')
        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await page.goBack()
        await waitForListReady(page)
        await expect(page).toHaveURL(`${vault.url}/boards?q=warm%20grain`)
        await expect(searchBox(page)).toHaveValue('warm grain')
        await expect(hitLinkByLine(page, 'Warm grain cover')).toBeVisible({ timeout: APP_READY_MS })

        // Clearing returns the address to /boards in place, so Back goes straight to the sentinel.
        await searchBox(page).press('Escape')
        await expect(boardsList(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(page).toHaveURL(`${vault.url}/boards`)
        await page.goBack()
        await expect(page).toHaveURL(sentinel)

        // B5: on a list shown for an unknown board address, searching and clearing leave the address as typed.
        await page.goto(`${vault.url}/b/Sleves`)
        await waitForListReady(page)
        await expect(page.getByText('There is no board named “Sleves” in Yuriful.')).toBeVisible()
        const b5Field = searchBox(page)
        await b5Field.fill('velvet')
        await b5Field.press('Enter')
        await expect(hitLinkByLine(page, 'Velvet liner')).toBeVisible({ timeout: APP_READY_MS })
        await expect(page).toHaveURL(`${vault.url}/b/Sleves`)
        await b5Field.press('Escape')
        await expect(boardsList(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(page).toHaveURL(`${vault.url}/b/Sleves`)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 9, R44: Escape and deleting clear search and reload the list, and returning to the tab refreshes active search results from disk', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'First.board.jsonl',
            id: 'board-first',
            board: { title: 'First', frames: [], objects: [seedText('tx-1', 'Velvet cover stock')] },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await setPageMarker(page, 'same-list-doc')

        // Active search sees a board added on disk once the tab returns (B14 + R44), and not before.
        const field = searchBox(page)
        await field.fill('velvet')
        await field.press('Enter')
        await expect(hitLinkByLine(page, 'Velvet cover stock')).toBeVisible({ timeout: APP_READY_MS })

        writeSearchBoard(vault.folder, {
          fileName: 'Outside velvet.board.jsonl',
          id: 'board-outside-velvet',
          board: { title: 'Outside velvet', frames: [], objects: [seedText('tx-out', 'Velvet proof from disk')] },
          mtimeMs: BASE_MS + 20_000,
        })
        await page.waitForTimeout(300)
        await expect(hitLinkByLine(page, 'Velvet proof from disk')).toHaveCount(0)

        await dispatchTabReturn(page)
        await expect(hitLinkByLine(page, 'Velvet proof from disk')).toBeVisible({ timeout: APP_READY_MS })
        await expect(hitLinkByLine(page, 'Velvet cover stock')).toBeVisible()
        expect(await getPageMarker(page)).toBe('same-list-doc')

        // Add another board on disk before leaving search; Escape clears the field and reloads the board list.
        writeSearchBoard(vault.folder, {
          fileName: 'Fresh arrival.board.jsonl',
          id: 'board-fresh',
          board: { title: 'Fresh arrival', frames: [], objects: [seedText('tx-fresh', 'Linen sample')] },
          mtimeMs: BASE_MS + 40_000,
        })
        await field.focus()
        await expect(field).toBeFocused()
        await field.press('Escape')
        await expect(field).toHaveValue('')
        await expect(searchResults(page)).toHaveCount(0)
        await expect(boardsList(page).getByRole('link', { name: 'Fresh arrival', exact: true })).toBeVisible({ timeout: APP_READY_MS })

        // Deleting the words also clears search and reloads the list.
        await field.fill('velvet')
        await field.press('Enter')
        await expect(hitLinkByLine(page, 'Velvet cover stock')).toBeVisible({ timeout: APP_READY_MS })
        await field.press(SELECT_ALL)
        await field.press('Backspace')
        await expect(field).toHaveValue('')
        await expect(searchResults(page)).toHaveCount(0)
        await expect(boardsList(page)).toBeVisible({ timeout: APP_READY_MS })
        expect(errors).toEqual([])
      },
    )
  })

  test('point 10, R43, V1: clicking a text, caption or frame hit and pressing Enter on an image hit open the board with the target whole, centred, at zoom 1 and selected, strip #id and save nothing', async ({ browser }) => {
    test.setTimeout(120_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        warm: true,
        boards: [
          {
            fileName: 'Studio.board.jsonl',
            id: 'board-studio',
            board: {
              title: 'Studio',
              frames: [seedFrame('fr-sleeves', 'Sleeves grain', { left: 2600, top: 1800, width: 420, height: 280 })],
              objects: [
                seedText('tx-far', 'Far grain note', { left: -2400, top: 1900, width: 240, drawnHeight: 40 }),
                seedImage('im-far', 'asset-far', { left: 2800, top: -1800, sourceWidth: 220, sourceHeight: 160 }),
                seedCaption('cap-far', 'im-far', 'Far grain caption', { left: 2800, top: -1630, width: 220, drawnHeight: 30 }),
              ],
            },
            assets: [{ id: 'asset-far', name: 'far-grain-01.png', width: 220, height: 160 }],
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        const beforeFolder = snapshotFolderWithMtimes(vault.folder)
        const nonGets = trackNonGetRequests(page)
        await logHeaderStatusFromLoad(page)

        // 1. Click a text hit.
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await searchBox(page).fill('grain')
        await searchBox(page).press('Enter')
        const textHit = hitLinkByLine(page, 'Far grain note')
        await expect(textHit).toHaveAttribute('href', '/b/Studio#tx-far')
        const historyBeforeClick = await page.evaluate(() => history.length)

        await textHit.click()
        await waitForBoardReady(page, 'Studio')
        await expect(page).toHaveURL(`${vault.url}/b/Studio`)
        expect(await page.evaluate(() => history.length)).toBe(historyBeforeClick + 1)
        await expectLandedOnTarget(page, { id: 'tx-far', initialZoom: 1, expectedInspectorTitle: 'Text' })
        await expect(headerSaveStatus(page)).toHaveText('Saved to Yuriful', { timeout: APP_READY_MS })
        await watchHeaderStatus(page)
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(await readHeaderStatusLog(page)).toEqual(['Saved to Yuriful'])
        expect(await readHeaderStatusSinceLoad(page, 'Saved to Yuriful')).toEqual(['Saved to Yuriful'])

        // 2. Press Enter on an image hit.
        await page.goto(`${vault.url}/boards?q=grain`)
        await waitForListReady(page)
        const imageHit = hitLinkByLine(page, 'far-grain-01.png')
        await expect(imageHit).toHaveAttribute('href', '/b/Studio#im-far')
        await imageHit.focus()
        await expect(imageHit).toBeFocused()
        await page.keyboard.press('Enter')

        await waitForBoardReady(page, 'Studio')
        await expect(page).toHaveURL(`${vault.url}/b/Studio`)
        await expectLandedOnTarget(page, {
          id: 'im-far',
          initialZoom: 1,
          sceneSize: { width: 220, height: 160 },
          expectedInspectorTitle: 'Image',
        })
        await expectStatusUntouchedSinceLoad(page)

        // 3. Click a caption hit: selects the caption itself, as a click on it does.
        await page.goto(`${vault.url}/boards?q=grain`)
        await waitForListReady(page)
        await hitLinkByLine(page, 'Far grain caption').click()
        await waitForBoardReady(page, 'Studio')
        await expect(page).toHaveURL(`${vault.url}/b/Studio`)
        await expectLandedOnTarget(page, {
          id: 'cap-far',
          initialZoom: 1,
          expectedInspectorTitle: 'Text',
          expectDetachCaption: true,
        })
        await expectStatusUntouchedSinceLoad(page)

        // 4. Click a frame hit.
        await page.goto(`${vault.url}/boards?q=grain`)
        await waitForListReady(page)
        await hitLinkByLine(page, 'Sleeves grain').click()
        await waitForBoardReady(page, 'Studio')
        await expect(page).toHaveURL(`${vault.url}/b/Studio`)
        await expectLandedOnTarget(page, {
          id: 'fr-sleeves',
          initialZoom: 1,
          sceneSize: { width: 420, height: 280 },
          expectedInspectorTitle: 'Frame',
        })
        await expectStatusUntouchedSinceLoad(page)

        // Nothing was saved across all four opens.
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        await expect(headerSaveStatus(page)).toHaveText('Saved to Yuriful')
        expect(nonGets.list()).toEqual([])
        expect(snapshotFolderWithMtimes(vault.folder)).toBe(beforeFolder)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 10, R43: a frame larger than the window zooms out with 80 px padding, remembered zoom is kept when the target fits and never exceeded, encoded #ids work, and reload opens at the remembered view', async ({ browser }) => {
    test.setTimeout(120_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        warm: true,
        boards: [
          {
            fileName: 'Wide.board.jsonl',
            id: 'board-wide',
            board: {
              title: 'Wide',
              frames: [
                seedFrame('fr-huge', 'Huge grain spread', { left: 4600, top: -2200, width: 2400, height: 1600 }),
                seedFrame('fr-small', 'Small grain frame', { left: -3000, top: -1800, width: 320, height: 220 }),
              ],
              objects: [
                seedText('tx-tiny', 'Tiny grain note', { left: 2200, top: 2400, width: 180, drawnHeight: 36 }),
                seedText('tx enc#1', 'Encoded grain note', { left: -2600, top: 2100, width: 220, drawnHeight: 36 }),
              ],
            },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        const beforeFolder = snapshotFolderWithMtimes(vault.folder)
        const nonGets = trackNonGetRequests(page)

        // 1. Frame larger than the window: zooms out from 1 to fit the clear part with 80 px padding on each side.
        await page.goto(`${vault.url}/boards?q=grain`)
        await waitForListReady(page)
        await hitLinkByLine(page, 'Huge grain spread').click()
        await waitForBoardReady(page, 'Wide')
        await expect(page).toHaveURL(`${vault.url}/b/Wide`)
        const hugeLanded = await expectLandedOnTarget(page, {
          id: 'fr-huge',
          initialZoom: 1,
          sceneSize: { width: 2400, height: 1600 },
          expectedInspectorTitle: 'Frame',
        })
        expect(hugeLanded.view.zoom, 'zoomed out well below 1 for a 2400x1600 frame').toBeLessThan(0.6)

        // 2. Remembered zoom below 1 (51%) is kept and never zoomed in on a small frame.
        await page.getByRole('button', { name: /Reset to 100%/ }).click()
        const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true })
        await zoomOut.click()
        await zoomOut.click()
        await zoomOut.click()
        await waitForRememberedView(page, 'board-wide', { zoom: 0.512 })

        await page.goto(`${vault.url}/b/Wide#fr-small`)
        await waitForBoardReady(page, 'Wide')
        await expect(page).toHaveURL(`${vault.url}/b/Wide`)
        await expectLandedOnTarget(page, {
          id: 'fr-small',
          initialZoom: 0.512,
          sceneSize: { width: 320, height: 220 },
          expectedInspectorTitle: 'Frame',
        })

        // 3. Remembered zoom above 1 (156%) is kept when the target fits, and zoomed out when it does not.
        await page.getByRole('button', { name: /Reset to 100%/ }).click()
        const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true })
        await zoomIn.click()
        await zoomIn.click()
        await waitForRememberedView(page, 'board-wide', { zoom: 1.5625 })

        await page.goto(`${vault.url}/b/Wide#tx-tiny`)
        await waitForBoardReady(page, 'Wide')
        await expect(page).toHaveURL(`${vault.url}/b/Wide`)
        await expectLandedOnTarget(page, { id: 'tx-tiny', initialZoom: 1.5625, expectedInspectorTitle: 'Text' })

        await page.goto(`${vault.url}/b/Wide#fr-huge`)
        await waitForBoardReady(page, 'Wide')
        await expect(page).toHaveURL(`${vault.url}/b/Wide`)
        await expectLandedOnTarget(page, {
          id: 'fr-huge',
          initialZoom: 1.5625,
          sceneSize: { width: 2400, height: 1600 },
          expectedInspectorTitle: 'Frame',
        })

        // 4. Encoded #id works, strips #..., and a later reload opens at the browser's remembered view instead of jumping back.
        await page.getByRole('button', { name: /Reset to 100%/ }).click()
        await waitForRememberedView(page, 'board-wide', { zoom: 1 })

        await page.goto(`${vault.url}/b/Wide#tx%20enc%231`)
        await waitForBoardReady(page, 'Wide')
        await expect(page).toHaveURL(`${vault.url}/b/Wide`)
        const encLanded = await expectLandedOnTarget(page, { id: 'tx enc#1', initialZoom: 1, expectedInspectorTitle: 'Text' })

        await spacePan(page, { x: 640, y: 400 }, { x: 340, y: 200 })
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        // The scene layer draws the new zoom on the next frame: wait for it before reading the view.
        await expect.poll(async () => (await readDrawnView(page)).zoom, { timeout: APP_READY_MS }).toBeCloseTo(1.25, 3)
        const rememberedView = await readDrawnView(page)
        expect(Math.hypot(rememberedView.panX - encLanded.view.panX, rememberedView.panY - encLanded.view.panY)).toBeGreaterThan(100)
        await waitForRememberedView(page, 'board-wide', rememberedView)

        await page.reload()
        await waitForBoardReady(page, 'Wide')
        await expect(page).toHaveURL(`${vault.url}/b/Wide`)
        expect(await selectedLayerIds(page)).toEqual([])
        const afterReload = await readDrawnView(page)
        expect(Math.abs(afterReload.zoom - rememberedView.zoom)).toBeLessThanOrEqual(0.01)
        expect(Math.abs(afterReload.panX - rememberedView.panX)).toBeLessThanOrEqual(2)
        expect(Math.abs(afterReload.panY - rememberedView.panY)).toBeLessThanOrEqual(2)

        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(nonGets.list()).toEqual([])
        expect(snapshotFolderWithMtimes(vault.folder)).toBe(beforeFolder)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 10, R43: an unknown #id and a board title hit open the board as usual with nothing selected, and an unreadable board with #id opens read-only and strips the hash', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        warm: true,
        boards: [
          {
            fileName: 'Grain album.board.jsonl',
            id: 'board-album',
            board: {
              title: 'Grain album',
              frames: [],
              objects: [seedText('tx-a', 'Quiet linen card', { left: 160, top: 180 })],
            },
            mtimeMs: BASE_MS + 10_000,
          },
          { kind: 'unreadable', fileName: 'Broken.board.jsonl', mtimeMs: BASE_MS },
        ],
      },
      async ({ vault, page, errors }) => {
        // Establish a non-default remembered view on Grain album first.
        await page.goto(`${vault.url}/b/Grain%20album`)
        await waitForBoardReady(page, 'Grain album')
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect(page.locator('.zoom-readout')).toHaveText('125%')
        await spacePan(page, { x: 640, y: 400 }, { x: 840, y: 540 })
        const rememberedView = await readDrawnView(page)
        await waitForRememberedView(page, 'board-album', rememberedView)

        const beforeFolder = snapshotFolderWithMtimes(vault.folder)
        const nonGets = trackNonGetRequests(page)

        // 1. Unknown #id: opens at the exact remembered view, nothing selected, strips #... in place.
        const historyBeforeUnknown = await page.evaluate(() => history.length)
        await page.goto(`${vault.url}/b/Grain%20album#no-such-card`)
        await waitForBoardReady(page, 'Grain album')
        await expect(page).toHaveURL(`${vault.url}/b/Grain%20album`)
        expect(await page.evaluate(() => history.length)).toBe(historyBeforeUnknown + 1)
        expect(await selectedLayerIds(page)).toEqual([])
        const viewAfterUnknown = await readDrawnView(page)
        expect(Math.abs(viewAfterUnknown.zoom - rememberedView.zoom)).toBeLessThanOrEqual(0.01)
        expect(Math.abs(viewAfterUnknown.panX - rememberedView.panX)).toBeLessThanOrEqual(2)
        expect(Math.abs(viewAfterUnknown.panY - rememberedView.panY)).toBeLessThanOrEqual(2)

        // 2. Board title hit from search: links with no # and opens at the remembered view with nothing selected.
        await page.goto(`${vault.url}/boards?q=grain`)
        await waitForListReady(page)
        // The hit, not the board's heading above it, which is a link of the same name.
        const titleHit = searchResults(page).getByRole('listitem').getByRole('link', { name: 'Grain album', exact: true })
        await expect(titleHit).toHaveAttribute('href', '/b/Grain%20album')
        await titleHit.click()
        await waitForBoardReady(page, 'Grain album')
        await expect(page).toHaveURL(`${vault.url}/b/Grain%20album`)
        expect(await selectedLayerIds(page)).toEqual([])
        const viewAfterTitleHit = await readDrawnView(page)
        expect(Math.abs(viewAfterTitleHit.zoom - rememberedView.zoom)).toBeLessThanOrEqual(0.01)
        expect(Math.abs(viewAfterTitleHit.panX - rememberedView.panX)).toBeLessThanOrEqual(2)
        expect(Math.abs(viewAfterTitleHit.panY - rememberedView.panY)).toBeLessThanOrEqual(2)

        // 3. Unreadable board with #id: opens read-only as usual and strips #... in place.
        const historyBeforeBroken = await page.evaluate(() => history.length)
        await page.goto(`${vault.url}/b/Broken#anything`)
        await expect(readonlyBanner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(readonlyBanner(page)).toContainText('Read-only')
        await expect(page).toHaveURL(`${vault.url}/b/Broken`)
        expect(await page.evaluate(() => history.length)).toBe(historyBeforeBroken + 1)

        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(nonGets.list()).toEqual([])
        expect(snapshotFolderWithMtimes(vault.folder)).toBe(beforeFolder)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 5 of the second section: a card already wholly in view is still brought to the middle and selected, and nothing is saved', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        warm: true,
        boards: [
          {
            fileName: 'Near.board.jsonl',
            id: 'board-near',
            board: { title: 'Near', frames: [], objects: [seedText('tx-near', 'Linen near the corner', { left: 160, top: 120 })] },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        // Opened as usual, the card sits whole in view near the top left, far from the middle.
        await page.goto(`${vault.url}/b/Near`)
        await waitForBoardReady(page, 'Near')
        const clear = await readClearCanvas(page)
        const before = await readItemScreenBox(page, 'tx-near')
        expect(before.left).toBeGreaterThanOrEqual(clear.left)
        expect(before.right).toBeLessThanOrEqual(clear.right)
        expect(before.top).toBeGreaterThanOrEqual(0)
        expect(before.bottom).toBeLessThanOrEqual(clear.height)
        expect(Math.hypot(before.centerX - clear.centerX, before.centerY - clear.centerY)).toBeGreaterThan(100)

        const beforeFolder = snapshotFolderWithMtimes(vault.folder)
        const nonGets = trackNonGetRequests(page)
        await logHeaderStatusFromLoad(page)
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await page.goto(`${vault.url}/b/Near#tx-near`)
        await waitForBoardReady(page, 'Near')
        await expect(page).toHaveURL(`${vault.url}/b/Near`)
        await expectLandedOnTarget(page, { id: 'tx-near', initialZoom: 1, expectedInspectorTitle: 'Text' })
        await expectStatusUntouchedSinceLoad(page)
        await expect(headerSaveStatus(page)).toHaveText('Saved to Yuriful')
        expect(nonGets.list()).toEqual([])
        expect(snapshotFolderWithMtimes(vault.folder)).toBe(beforeFolder)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 5, point 10: opening a hit in a new tab keeps the search results tab open and lands on the card in the new tab', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Sleeves.board.jsonl',
            id: 'board-sleeves',
            board: {
              title: 'Sleeves',
              frames: [],
              objects: [seedText('tx-tab', 'Cobalt grain label', { left: 2200, top: 1500 })],
            },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, context, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await searchBox(page).fill('cobalt')
        await searchBox(page).press('Enter')

        const hit = hitLinkByLine(page, 'Cobalt grain label')
        await expect(hit).toHaveAttribute('href', '/b/Sleeves#tx-tab')

        const newTabModifier = process.platform === 'darwin' ? 'Meta' : 'Control'
        const [newTab] = await Promise.all([
          context.waitForEvent('page'),
          hit.click({ modifiers: [newTabModifier] }),
        ])
        newTab.on('pageerror', (e) => errors.push(e.message))

        await waitForBoardReady(newTab, 'Sleeves')
        await expect(newTab).toHaveURL(`${vault.url}/b/Sleeves`)
        await expectLandedOnTarget(newTab, { id: 'tx-tab', initialZoom: 1, expectedInspectorTitle: 'Text' })

        // Original search results tab is untouched.
        await expect(page).toHaveURL(`${vault.url}/boards?q=cobalt`)
        await expect(hitLinkByLine(page, 'Cobalt grain label')).toBeVisible()
        expect(errors).toEqual([])
      },
    )
  })

  test('step 3c-2 beside search: going from a half-typed title to the search field keeps the title, as leaving the field always does', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Sleeves.board.jsonl',
            id: 'board-sleeves',
            board: { title: 'Sleeves', frames: [], objects: [seedText('tx-s', 'Cobalt grain sleeve')] },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Rename').click()
        const field = renameInput(page)
        await expect(field).toBeFocused()
        await field.fill('Sleeves, second pressing')

        // Straight to the search field, by mouse, typing at once: the title is kept on the way.
        await searchBox(page).click()
        await page.keyboard.type('cobalt')
        await expect(hitLinkByLine(page, 'Cobalt grain sleeve')).toBeVisible({ timeout: APP_READY_MS })
        await expect(searchBox(page)).toBeFocused()

        await searchBox(page).press('Escape')
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves, second pressing', exact: true })).toBeVisible({ timeout: APP_READY_MS })
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })).toHaveCount(0)
        expect(errors).toEqual([])
      },
    )
  })

  test('step 3c-2 beside search, G1: a rename kept by a click in the search field leaves the focus there when the answer comes, so words typed next are searched', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Sleeves.board.jsonl',
            id: 'board-sleeves',
            board: { title: 'Sleeves', frames: [], objects: [seedText('tx-s', 'Cobalt grain sleeve')] },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Rename').click()
        const field = renameInput(page)
        await expect(field).toBeFocused()
        await field.fill('Sleeves, second pressing')

        // The click in the search field keeps the title; nothing is typed until the list shows it.
        await searchBox(page).click()
        const renamedLink = boardsList(page).getByRole('link', { name: 'Sleeves, second pressing', exact: true })
        await expect(renamedLink).toBeVisible({ timeout: APP_READY_MS })
        await expect(searchBox(page)).toBeFocused()
        await expect(renamedLink).not.toBeFocused()

        // What is typed now goes into the field the person clicked, and is searched.
        await page.keyboard.type('cobalt')
        await expect(searchBox(page)).toHaveValue('cobalt')
        await expect(hitLinkByLine(page, 'Cobalt grain sleeve')).toBeVisible({ timeout: APP_READY_MS })
        await expect(searchBox(page)).toBeFocused()
        expect(errors).toEqual([])
      },
    )
  })

  test('point 11: searching and clearing on /boards leaves the browser’s remembered last board untouched', async ({ browser }) => {
    test.setTimeout(90_000)

    await withSearchVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          {
            fileName: 'Sleeves.board.jsonl',
            id: 'board-sleeves',
            board: { title: 'Sleeves', frames: [], objects: [seedText('tx-s', 'Linen sleeve')] },
            mtimeMs: BASE_MS + 10_000,
          },
          {
            fileName: 'Posters.board.jsonl',
            id: 'board-posters',
            board: { title: 'Posters', frames: [], objects: [seedText('tx-p', 'Cobalt grain poster')] },
            mtimeMs: BASE_MS,
          },
        ],
      },
      async ({ vault, page, errors }) => {
        // Visit Sleeves so the browser remembers it as the last board.
        await page.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')

        // Search on /boards for something in Posters, then clear without opening Posters.
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        const field = searchBox(page)
        await field.fill('cobalt')
        await field.press('Enter')
        await expect(hitLinkByLine(page, 'Cobalt grain poster')).toBeVisible({ timeout: APP_READY_MS })
        await field.press('Escape')
        await expect(boardsList(page)).toBeVisible({ timeout: APP_READY_MS })

        // Visiting / still opens the remembered board (Sleeves).
        await page.goto(`${vault.url}/`)
        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')
        expect(errors).toEqual([])
      },
    )
  })
})

test.describe('without a folder (plain development server)', () => {
  test('point 10 (without a folder): /boards?q=... and /b/anything#card-1 open the browser’s own board with no search UI', { tag: '@base-only' }, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    await page.goto('/')
    await waitForBoardReady(page)
    await retitleBoardInPage(page, 'Browser board')
    await addNoteOnCanvas(page, 'Saved in browser storage')
    await waitSaved(page)

    for (const target of ['/boards?q=grain', '/b/anything#card-1']) {
      await page.goto(target)
      await waitForBoardReady(page, 'Browser board')
      await expect(page.locator('.scene-layer')).toContainText('Saved in browser storage')
      await expect(headerSaveStatus(page)).toContainText('Saved on this device')
      await expect(searchBox(page)).toHaveCount(0)
      await expect(searchResults(page)).toHaveCount(0)
      await expect(boardsHeading(page)).toHaveCount(0)
      await expect(boardsList(page)).toHaveCount(0)
      await expect(titleInput(page)).toHaveValue('Browser board')
    }

    expect(errors).toEqual([])
  })
})
