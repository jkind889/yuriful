/**
 * Slice 3d ("the menu in the header", docs/agent-canvas-slice-3-plan.md):
 * real-browser tests of the board menu button and menu in the canvas page's header
 * (rules B6, B8 to B10, B16 to B18; "Settled before the tests of 3d were written", points 1 to 7).
 *
 * Every vault test runs against a real `npm run vault` process on its own temporary folder and free
 * port, registered in `OTHER_BOARDS_SPECS` so it runs on all three kinds of folder with
 * `ownBoardsOnly` filtering the recording's two other boards (just as `e2e/boardList.spec.ts` does).
 * The final test uses Playwright's plain development server (`baseURL`) to verify there is no menu
 * without a folder.
 */
import { expect, test } from '@playwright/test'
import type { Dialog, Locator, Page, Route } from '@playwright/test'
import type { BoardList } from '../src/persistence/vaultApi.ts'
import type { TextRecord } from '../src/model/types.ts'
import { isOtherBoardFile } from '../src/persistence/testing/otherBoards.ts'
import { APP_READY_MS, imageFile, sceneToPage, undoButton, waitSaved } from './helpers.ts'
import { headerSaveStatus, listVaultBoardFiles, waitVaultSaved } from './vaultProcess.ts'
import {
  addNoteOnCanvas,
  fetchVaultKey,
  getPageMarker,
  lastBoardStorageKey,
  readonlyBanner,
  retitleBoardInPage,
  setPageMarker,
  tabBoardStorageKey,
  titleInput,
  waitForBoardReady,
  waitForListReady,
  withBoardsVault,
  deleteBoardViaApi,
} from './boardPages.ts'
import {
  allBoardsMenuItem,
  boardsButton,
  boardsMenu,
  boardsMenuItem,
  boardsMenuItems,
  expectMenuClosed,
  newBoardMenuItem,
  OPEN_IN_NEW_TAB_MODIFIER,
  openBoardsMenuByClick,
  openBoardsMenuByKey,
  readBoardOnDisk,
  routeOwnBoardsWhileStopped,
} from './boardMenuPages.ts'

test.describe.configure({ mode: 'default' })

const UNIT = { zoom: 1, panX: 0, panY: 0 }
// Seeded timestamps stay safely in the past so any board saved during a test is strictly newer.
const T_BASE = Date.now() - 86_400_000

const textsOnDisk = (folder: string, fileName: string): string[] => {
  const board = readBoardOnDisk(folder, fileName)
  if (!board) return []
  return board.board.objects.filter((o): o is TextRecord => o.type === 'text').map((t) => t.text)
}

// =================================================================================================
// 1. Button presence, naming, read-only states, and disabled states (B16, B18, points 1 & 2)
// =================================================================================================

test.describe('header button presence, read-only states, and disabled states (B16, B18, points 1 & 2)', () => {
  test('B16, point 1, point 2: saved board has a "Boards" button with menu semantics while the name field still renames the board and updates current', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        const button = boardsButton(page)
        await expect(button).toBeVisible()
        await expect(button).toBeEnabled()
        await expect(button).toHaveAttribute('aria-haspopup', 'menu')
        await expect(button).toHaveAttribute('aria-expanded', 'false')
        await expect(boardsMenu(page)).toHaveCount(0)

        // B16: the name field stays what it is today — the field you rename the board in.
        await retitleBoardInPage(page, 'Album: rev 2?')
        await waitVaultSaved(page, vault.folderName)
        await expect(page).toHaveURL(`${vault.url}/b/Album%20rev%202`)
        await expect(titleInput(page)).toHaveValue('Album: rev 2?')

        // Opening the menu after an in-place rename marks the renamed board as current.
        await openBoardsMenuByClick(page)
        const renamed = boardsMenuItem(page, 'Album: rev 2?')
        await expect(renamed).toHaveAttribute('href', '/b/Album%20rev%202')
        await expect(renamed).toHaveAttribute('aria-current', 'page')
        await expect(boardsMenuItem(page, 'Moodboard')).toHaveCount(0)
        expect(errors).toEqual([])
      },
    )
  })

  test('B16, B18, point 1, point 2: button is present on /new in an empty folder and in a populated folder, and marks the board current after its first save', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      // Empty folder reached at / -> lands on /new with "Untitled board" selected.
      await page.goto(`${vault.url}/`)
      await expect(page).toHaveURL(`${vault.url}/new`)
      await waitForBoardReady(page, 'Untitled board')

      const button = boardsButton(page)
      await expect(button).toBeVisible()
      await expect(button).toBeEnabled()
      await expect(button).toHaveAttribute('aria-haspopup', 'menu')
      await expect(button).toHaveAttribute('aria-expanded', 'false')

      // Opening the menu on an unsaved /new does not write a board file.
      const menu = await openBoardsMenuByClick(page)
      await expect(boardsMenuItems(page)).toHaveCount(2)
      await expect(menu.locator('[aria-current="page"]')).toHaveCount(0)
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      await page.keyboard.press('Escape')
      await expectMenuClosed(page)

      // First save creates Tour posters.board.jsonl and updates the address in place.
      await retitleBoardInPage(page, 'Tour posters')
      await waitVaultSaved(page, vault.folderName)
      await expect(page).toHaveURL(`${vault.url}/b/Tour%20posters`)

      await openBoardsMenuByClick(page)
      const created = boardsMenuItem(page, 'Tour posters')
      await expect(created).toHaveAttribute('href', '/b/Tour%20posters')
      await expect(created).toHaveAttribute('aria-current', 'page')

      // Navigating to /new in a folder that already has a saved board keeps the button present with no current board.
      await page.goto(`${vault.url}/new`)
      await waitForBoardReady(page, 'Untitled board')
      await expect(boardsButton(page)).toBeVisible()
      await expect(boardsButton(page)).toBeEnabled()

      const onNew = await openBoardsMenuByClick(page)
      await expect(boardsMenuItems(page)).toHaveCount(3)
      await expect(boardsMenuItem(page, 'Tour posters')).toHaveAttribute('href', '/b/Tour%20posters')
      await expect(onNew.locator('[aria-current="page"]')).toHaveCount(0)
      expect(errors).toEqual([])
    })
  })

  test('B18, point 2: button stays present and working on a board that went read-only because it changed in another tab or was deleted', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Original', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Sleeves note', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, context, page: tab1, errors }) => {
        await tab1.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(tab1, 'Moodboard')

        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        await tab2.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(tab2, 'Moodboard')

        // Tab 1 edits and saves; tab 2's stale edit turns tab 2 read-only (rule 34).
        await tab1.bringToFront()
        await addNoteOnCanvas(tab1, 'Saved by tab 1', 180, 260)
        await waitVaultSaved(tab1, vault.folderName)

        await tab2.bringToFront()
        await addNoteOnCanvas(tab2, 'Stale edit in tab 2', 360, 260)
        await expect(readonlyBanner(tab2)).toBeVisible({ timeout: APP_READY_MS })
        await expect(readonlyBanner(tab2)).toContainText('This board was changed in another tab')

        await expect(boardsButton(tab2)).toBeVisible()
        await expect(boardsButton(tab2)).toBeEnabled()
        await openBoardsMenuByClick(tab2)
        await expect(boardsMenuItem(tab2, 'Moodboard')).toHaveAttribute('aria-current', 'page')
        await boardsMenuItem(tab2, 'Sleeves').click()
        await expect(tab2).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(tab2, 'Sleeves')

        // Delete Moodboard while tab 1 is on it; tab 1's next edit turns it read-only (B32).
        await deleteBoardViaApi(vault, 'Moodboard.board.jsonl')
        await tab1.bringToFront()
        await addNoteOnCanvas(tab1, 'Edit after delete', 360, 340)
        await expect(readonlyBanner(tab1)).toBeVisible({ timeout: APP_READY_MS })
        await expect(readonlyBanner(tab1)).toContainText('This board was deleted. Restore it from the board list to keep working on it.')

        await expect(boardsButton(tab1)).toBeVisible()
        await expect(boardsButton(tab1)).toBeEnabled()
        const menuAfterDelete = await openBoardsMenuByClick(tab1)
        await expect(boardsMenuItem(tab1, 'Moodboard')).toHaveCount(0)
        await expect(menuAfterDelete.locator('[aria-current="page"]')).toHaveCount(0)
        await boardsMenuItem(tab1, 'Sleeves').click()
        await expect(tab1).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(tab1, 'Sleeves')
        expect(errors).toEqual([])
      },
    )
  })

  test('B18, point 2: button is absent on a tab that opened read-only because Yuriful could not be reached (/api/vault or /api/boards failed)', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE }],
      },
      async ({ vault, page, errors }) => {
        const abortVault = (route: Route) => route.abort('connectionrefused')
        await page.route('**/api/vault', abortVault)
        await page.goto(`${vault.url}/b/Moodboard`)
        await expect(readonlyBanner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(readonlyBanner(page)).toContainText('Can’t reach Yuriful. Reload to try again.')
        await expect(boardsButton(page)).toHaveCount(0)
        await expect(boardsMenu(page)).toHaveCount(0)

        await page.unroute('**/api/vault', abortVault)
        const boardsMatcher = (url: URL) => url.pathname === '/api/boards'
        const abortBoards = (route: Route) => route.abort('connectionrefused')
        await page.route(boardsMatcher, abortBoards)
        await page.goto(`${vault.url}/b/Moodboard`)
        await expect(readonlyBanner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(readonlyBanner(page)).toContainText('Can’t reach Yuriful. Reload to try again.')
        await expect(boardsButton(page)).toHaveCount(0)
        await expect(boardsMenu(page)).toHaveCount(0)
        await page.unroute(boardsMatcher, abortBoards)
        expect(errors).toEqual([])
      },
    )
  })

  test('B18, point 2: button is absent on a tab whose board could not be loaded because Yuriful could not be reached, though the folder answered', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE }],
      },
      async ({ vault, page, errors }) => {
        // /api/vault and /api/boards answer; only the board's own load is refused, so the tab opens read-only as unreachable.
        const loadMatcher = (url: URL) => url.pathname === '/api/boards/Moodboard.board.jsonl'
        await page.route(loadMatcher, (route) => route.abort('connectionrefused'))
        await page.goto(`${vault.url}/b/Moodboard`)
        await expect(readonlyBanner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(readonlyBanner(page)).toContainText('Can’t reach Yuriful. Reload to try again.')
        await expect(boardsButton(page)).toHaveCount(0)
        await expect(boardsMenu(page)).toHaveCount(0)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 2: button is disabled while editing a text box or cropping an image, and re-enables afterwards', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        await expect(boardsButton(page)).toBeEnabled()

        // Editing a text box disables the button.
        const at = await sceneToPage(page, UNIT)
        const pt = at(220, 240)
        await page.keyboard.press('t')
        await page.mouse.click(pt.x, pt.y)
        const textEditor = page.locator('.scene-layer [contenteditable="true"].ProseMirror')
        await expect(textEditor).toBeVisible()
        await expect(boardsButton(page)).toBeVisible()
        await expect(boardsButton(page)).toBeDisabled()
        await expect(boardsMenu(page)).toHaveCount(0)

        await page.keyboard.press('Escape')
        await expect(textEditor).toHaveCount(0)
        await expect(boardsButton(page)).toBeEnabled()
        await openBoardsMenuByClick(page)
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)

        // Cropping an image also disables the button.
        await page.getByTestId('image-input').setInputFiles(imageFile('sample.png', 160, 120, 0))
        const cropBtn = page.getByRole('button', { name: 'Crop image', exact: true })
        await expect(cropBtn).toBeVisible()
        await cropBtn.click()
        await expect(page.getByTestId('crop-help')).toBeVisible()
        await expect(boardsButton(page)).toBeVisible()
        await expect(boardsButton(page)).toBeDisabled()
        await expect(boardsMenu(page)).toHaveCount(0)

        await page.keyboard.press('Escape')
        await expect(page.getByTestId('crop-help')).toHaveCount(0)
        await expect(boardsButton(page)).toBeEnabled()
        await openBoardsMenuByClick(page)
        await expect(boardsMenuItem(page, 'Sleeves')).toBeVisible()
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 2. Menu contents, order, names, addresses, aria-current, shared titles, non-ok states (point 3)
// =================================================================================================

test.describe('menu contents, ordering, shared titles, and row states (B16, B8 to B10, point 3)', () => {
  test('B16, B8, point 3: with one board, shows that board marked current, then New board and All boards', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE }],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')

        await openBoardsMenuByClick(page)
        const items = boardsMenuItems(page)
        await expect(items).toHaveCount(3)

        await expect(items.nth(0)).toHaveAccessibleName('Sleeves')
        await expect(items.nth(0)).toHaveAttribute('href', '/b/Sleeves')
        await expect(items.nth(0)).toHaveAttribute('aria-current', 'page')
        await expect(items.nth(0)).not.toContainText('.board.jsonl')

        await expect(items.nth(1)).toHaveAccessibleName('New board')
        await expect(items.nth(1)).toHaveAttribute('href', '/new')
        await expect(items.nth(1)).not.toHaveAttribute('aria-current', /.+/)

        await expect(items.nth(2)).toHaveAccessibleName('All boards')
        await expect(items.nth(2)).toHaveAttribute('href', '/boards')
        await expect(items.nth(2)).not.toHaveAttribute('aria-current', /.+/)
        expect(errors).toEqual([])
      },
    )
  })

  test('B16, B8, point 3: with nine boards, shows the eight newest with same-moment ties broken by file name, marks current when among the eight, and omits it when ninth', async ({ browser }) => {
    test.setTimeout(90_000)
    const tiedMs = T_BASE + 50_000
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Oldest.board.jsonl', id: 'id-9', title: 'Oldest', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Board 8.board.jsonl', id: 'id-8', title: 'Board 8', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Board 7.board.jsonl', id: 'id-7', title: 'Board 7', mtimeMs: T_BASE + 30_000 },
          { fileName: 'Board 6.board.jsonl', id: 'id-6', title: 'Board 6', mtimeMs: T_BASE + 40_000 },
          // Seed Zebra before Alpha at the exact same timestamp so Alpha preceding Zebra proves tie-breaking.
          { fileName: 'Zebra.board.jsonl', id: 'id-z', title: 'Zebra', mtimeMs: tiedMs },
          { fileName: 'Alpha.board.jsonl', id: 'id-a', title: 'Alpha', mtimeMs: tiedMs },
          { fileName: 'Board 3.board.jsonl', id: 'id-3', title: 'Board 3', mtimeMs: T_BASE + 60_000 },
          { fileName: 'Board 2.board.jsonl', id: 'id-2', title: 'Board 2', mtimeMs: T_BASE + 70_000 },
          { fileName: 'Board 1.board.jsonl', id: 'id-1', title: 'Board 1', mtimeMs: T_BASE + 80_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        const expected = [
          { name: 'Board 1', href: '/b/Board%201' },
          { name: 'Board 2', href: '/b/Board%202' },
          { name: 'Board 3', href: '/b/Board%203' },
          { name: 'Alpha', href: '/b/Alpha' },
          { name: 'Zebra', href: '/b/Zebra' },
          { name: 'Board 6', href: '/b/Board%206' },
          { name: 'Board 7', href: '/b/Board%207' },
          { name: 'Board 8', href: '/b/Board%208' },
          { name: 'New board', href: '/new' },
          { name: 'All boards', href: '/boards' },
        ] as const

        // Open a board in the middle of the eight (Board 3).
        await page.goto(`${vault.url}/b/Board%203`)
        await waitForBoardReady(page, 'Board 3')

        const menu = await openBoardsMenuByClick(page)
        const items = boardsMenuItems(page)
        await expect(items).toHaveCount(expected.length)
        for (const [index, row] of expected.entries()) {
          await expect(items.nth(index), `item ${index} name`).toHaveAccessibleName(row.name)
          await expect(items.nth(index), `item ${index} href`).toHaveAttribute('href', row.href)
        }
        await expect(items.nth(2)).toHaveAttribute('aria-current', 'page')
        await expect(menu.locator('[aria-current="page"]')).toHaveCount(1)
        await expect(boardsMenuItem(page, 'Oldest')).toHaveCount(0)

        // Open the ninth (oldest) board: it is not added as a ninth board row, and nothing carries aria-current.
        await page.goto(`${vault.url}/b/Oldest`)
        await waitForBoardReady(page, 'Oldest')

        const ninthMenu = await openBoardsMenuByClick(page)
        const ninthItems = boardsMenuItems(page)
        await expect(ninthItems).toHaveCount(expected.length)
        for (const [index, row] of expected.entries()) {
          await expect(ninthItems.nth(index), `ninth-open item ${index} name`).toHaveAccessibleName(row.name)
          await expect(ninthItems.nth(index), `ninth-open item ${index} href`).toHaveAttribute('href', row.href)
        }
        await expect(ninthMenu.locator('[aria-current="page"]')).toHaveCount(0)
        await expect(boardsMenuItem(page, 'Oldest')).toHaveCount(0)
        expect(errors).toEqual([])
      },
    )
  })

  test('B16, B9, point 3: shows file names for shared titles inside the eight and when the matching title is outside the eight, and for no other board', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-m1', title: 'Moodboard', mtimeMs: T_BASE + 90_000 },
          { fileName: 'Moodboard 2.board.jsonl', id: 'id-m2', title: 'Moodboard', mtimeMs: T_BASE + 80_000 },
          { fileName: 'Lowercase.board.jsonl', id: 'id-lower', title: 'moodboard', mtimeMs: T_BASE + 70_000 },
          // Sleeves matches Sleeves 2, which sits outside the eight in 9th place.
          { fileName: 'Sleeves.board.jsonl', id: 'id-s1', title: 'Sleeves', mtimeMs: T_BASE + 60_000 },
          { fileName: 'Four.board.jsonl', id: 'id-4', title: 'Four', mtimeMs: T_BASE + 50_000 },
          { fileName: 'Five.board.jsonl', id: 'id-5', title: 'Five', mtimeMs: T_BASE + 40_000 },
          { fileName: 'Six.board.jsonl', id: 'id-6', title: 'Six', mtimeMs: T_BASE + 30_000 },
          { fileName: 'Seven.board.jsonl', id: 'id-7', title: 'Seven', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Sleeves 2.board.jsonl', id: 'id-s2', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard%202`)
        await waitForBoardReady(page, 'Moodboard')

        await openBoardsMenuByClick(page)
        const items = boardsMenuItems(page)
        await expect(items).toHaveCount(10)

        await expect(items.nth(0)).toHaveAccessibleName('Moodboard')
        await expect(items.nth(0)).toHaveAttribute('href', '/b/Moodboard')
        await expect(items.nth(0)).toContainText('Moodboard.board.jsonl')

        await expect(items.nth(1)).toHaveAccessibleName('Moodboard')
        await expect(items.nth(1)).toHaveAttribute('href', '/b/Moodboard%202')
        await expect(items.nth(1)).toHaveAttribute('aria-current', 'page')
        await expect(items.nth(1)).toContainText('Moodboard 2.board.jsonl')
        // Settled while the tests were written, point 1: the file name describes the row and is not part of its name.
        await expect(items.nth(1)).toHaveAccessibleDescription('Moodboard 2.board.jsonl')
        await expect(items.nth(4)).toHaveAccessibleDescription('')

        // Different capitalisation is not a shared title.
        await expect(items.nth(2)).toHaveAccessibleName('moodboard')
        await expect(items.nth(2)).toHaveAttribute('href', '/b/Lowercase')
        await expect(items.nth(2)).not.toContainText('.board.jsonl')

        // Sleeves shares its title with 9th-placed Sleeves 2 (outside the menu), so it still shows its file name.
        await expect(items.nth(3)).toHaveAccessibleName('Sleeves')
        await expect(items.nth(3)).toHaveAttribute('href', '/b/Sleeves')
        await expect(items.nth(3)).toContainText('Sleeves.board.jsonl')

        // Unique titles show no file name.
        for (const index of [4, 5, 6, 7]) {
          await expect(items.nth(index)).not.toContainText('.board.jsonl')
        }
        expect(errors).toEqual([])
      },
    )
  })

  test('B16, B10, point 3: unreadable and newer boards appear under their file names with reasons, open read-only, and keep the menu working there', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Healthy.board.jsonl', id: 'id-healthy', title: 'Healthy', mtimeMs: T_BASE + 20_000 },
          { kind: 'unreadable', fileName: 'Broken.board.jsonl', mtimeMs: T_BASE + 10_000 },
          { kind: 'newer', fileName: 'Future.board.jsonl', id: 'id-future', title: 'Future title', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Healthy`)
        await waitForBoardReady(page, 'Healthy')

        await openBoardsMenuByClick(page)
        const items = boardsMenuItems(page)
        await expect(items).toHaveCount(5)

        await expect(items.nth(0)).toHaveAccessibleName('Healthy')
        await expect(items.nth(0)).toHaveAttribute('href', '/b/Healthy')
        await expect(items.nth(0)).toHaveAttribute('aria-current', 'page')
        await expect(items.nth(0)).not.toContainText('can’t be read')
        await expect(items.nth(0)).not.toContainText('saved by a newer Yuriful')

        await expect(items.nth(1)).toHaveAccessibleName('Broken.board.jsonl')
        await expect(items.nth(1)).toHaveAttribute('href', '/b/Broken')
        await expect(items.nth(1)).toContainText('can’t be read')
        // Settled while the tests were written, points 1 and 2: the reason describes the row, and its file is not shown a second time.
        await expect(items.nth(1)).toHaveAccessibleDescription('can’t be read')
        await expect(items.nth(1)).toHaveText(/^s*Broken.board.jsonls*can’t be reads*$/)

        await expect(items.nth(2)).toHaveAccessibleName('Future.board.jsonl')
        await expect(items.nth(2)).toHaveAttribute('href', '/b/Future')
        await expect(items.nth(2)).toContainText('saved by a newer Yuriful')

        // Following the unreadable row opens it read-only, with the Boards menu still available and marking it current.
        await items.nth(1).click()
        await expect(page).toHaveURL(`${vault.url}/b/Broken`)
        await expect(readonlyBanner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(boardsButton(page)).toBeVisible()
        await expect(boardsButton(page)).toBeEnabled()

        await openBoardsMenuByClick(page)
        await expect(boardsMenuItem(page, 'Broken.board.jsonl')).toHaveAttribute('aria-current', 'page')
        await expect(boardsMenuItem(page, 'Broken.board.jsonl')).toContainText('can’t be read')

        // Following the newer row opens it read-only, with the Boards menu still available and marking it current.
        await boardsMenuItem(page, 'Future.board.jsonl').click()
        await expect(page).toHaveURL(`${vault.url}/b/Future`)
        await expect(readonlyBanner(page)).toBeVisible({ timeout: APP_READY_MS })
        await expect(boardsButton(page)).toBeVisible()
        await expect(boardsButton(page)).toBeEnabled()

        await openBoardsMenuByClick(page)
        await expect(boardsMenuItem(page, 'Future.board.jsonl')).toHaveAttribute('aria-current', 'page')
        await expect(boardsMenuItem(page, 'Future.board.jsonl')).toContainText('saved by a newer Yuriful')
        expect(errors).toEqual([])
      },
    )
  })

  test('B16, B10, point 3: a board row in state "busy" appears under its file name with "open in another program"', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Healthy.board.jsonl', id: 'id-healthy', title: 'Healthy', mtimeMs: T_BASE }],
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
                  { file: 'Held.board.jsonl', id: null, title: null, changed: T_BASE + 10_000, state: 'busy' },
                  ...list.boards.filter((r) => !isOtherBoardFile(r.file)),
                ],
              },
            })
          },
        )

        await page.goto(`${vault.url}/b/Healthy`)
        await waitForBoardReady(page, 'Healthy')

        await openBoardsMenuByClick(page)
        const items = boardsMenuItems(page)
        await expect(items).toHaveCount(4)

        await expect(items.nth(0)).toHaveAccessibleName('Held.board.jsonl')
        await expect(items.nth(0)).toHaveAttribute('href', '/b/Held')
        await expect(items.nth(0)).toContainText('open in another program')

        await expect(items.nth(1)).toHaveAccessibleName('Healthy')
        await expect(items.nth(1)).toHaveAttribute('href', '/b/Healthy')
        await expect(items.nth(1)).toHaveAttribute('aria-current', 'page')
        expect(errors).toEqual([])
      },
    )
  })

  test('B16, point 3: on a new board in an empty folder, the menu shows only New board and All boards', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      await page.goto(`${vault.url}/new`)
      await waitForBoardReady(page, 'Untitled board')

      const menu = await openBoardsMenuByClick(page)
      const items = boardsMenuItems(page)
      await expect(items).toHaveCount(2)
      await expect(items.nth(0)).toHaveAccessibleName('New board')
      await expect(items.nth(0)).toHaveAttribute('href', '/new')
      await expect(items.nth(0)).toBeFocused()
      await expect(items.nth(1)).toHaveAccessibleName('All boards')
      await expect(items.nth(1)).toHaveAttribute('href', '/boards')
      await expect(menu.locator('[aria-current="page"]')).toHaveCount(0)

      await page.keyboard.press('Escape')
      await expectMenuClosed(page)

      // Opening by keyboard alone in an empty folder also focuses "New board".
      await openBoardsMenuByKey(page, 'Enter')
      await expect(newBoardMenuItem(page)).toBeFocused()
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(errors).toEqual([])
    })
  })
})

// =================================================================================================
// 3. Loaded at each opening, fresh across tabs, and Yuriful stopped (B17, point 4)
// =================================================================================================

test.describe('loading the list at each opening and handling Yuriful stopped (B17, point 4)', () => {
  test('B17, point 4: requests GET /api/boards once per opening, none while closed or when closing, and waits for the answer before opening', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE }],
      },
      async ({ vault, page, errors }) => {
        let listRequests = 0
        page.on('request', (req) => {
          if (new URL(req.url()).pathname === '/api/boards') listRequests++
        })

        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        const afterLoad = listRequests

        // Working on the canvas while the menu stays closed sends no list request.
        await addNoteOnCanvas(page, 'Edited with menu closed')
        await waitVaultSaved(page, vault.folderName)
        expect(listRequests).toBe(afterLoad)

        // Hold back the next GET /api/boards response to verify the menu waits for the answer (no loading menu).
        let markArrived!: () => void
        const arrived = new Promise<void>((resolve) => {
          markArrived = resolve
        })
        let releaseList!: () => void
        const gate = new Promise<void>((resolve) => {
          releaseList = resolve
        })
        const boardsMatcher = (url: URL) => url.pathname === '/api/boards'
        const gatedHandler = async (route: Route) => {
          markArrived()
          await gate
          const response = await route.fetch()
          const list = (await response.json()) as BoardList
          await route.fulfill({
            response,
            json: { ...list, boards: list.boards.filter((r) => !isOtherBoardFile(r.file)) },
          })
        }
        await page.route(boardsMatcher, gatedHandler)

        await boardsButton(page).click()
        await arrived
        await expect(boardsMenu(page)).toHaveCount(0)
        await expect(boardsButton(page)).toHaveAttribute('aria-expanded', 'false')

        releaseList()
        await expect(boardsMenu(page)).toBeVisible()
        await expect(boardsButton(page)).toHaveAttribute('aria-expanded', 'true')
        expect(listRequests).toBe(afterLoad + 1)
        await page.unroute(boardsMatcher, gatedHandler)

        // Closing with Escape sends no list request.
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)
        expect(listRequests).toBe(afterLoad + 1)

        // Second opening sends exactly one more list request.
        await openBoardsMenuByKey(page, 'Enter')
        expect(listRequests).toBe(afterLoad + 2)

        // Closing by clicking the button sends no list request.
        await boardsButton(page).click()
        await expectMenuClosed(page)
        expect(listRequests).toBe(afterLoad + 2)
        expect(errors).toEqual([])
      },
    )
  })

  test('B17, point 4: a board saved in another tab between two openings appears at the second opening', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE }],
      },
      async ({ vault, context, page: tab1, errors }) => {
        await tab1.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(tab1, 'Moodboard')

        await openBoardsMenuByClick(tab1)
        await expect(boardsMenuItems(tab1)).toHaveCount(3)
        await expect(boardsMenuItem(tab1, 'Zine covers')).toHaveCount(0)
        await tab1.keyboard.press('Escape')
        await expectMenuClosed(tab1)

        // Save a new board in a second tab.
        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        await tab2.goto(`${vault.url}/new`)
        await waitForBoardReady(tab2, 'Untitled board')
        await retitleBoardInPage(tab2, 'Zine covers')
        await waitVaultSaved(tab2, vault.folderName)

        // Re-opening the menu in tab 1 loads the fresh list with Zine covers at the top.
        await tab1.bringToFront()
        await openBoardsMenuByClick(tab1)
        const items = boardsMenuItems(tab1)
        await expect(items).toHaveCount(4)
        await expect(items.nth(0)).toHaveAccessibleName('Zine covers')
        await expect(items.nth(0)).toHaveAttribute('href', '/b/Zine%20covers')
        await expect(items.nth(1)).toHaveAccessibleName('Moodboard')
        await expect(items.nth(1)).toHaveAttribute('aria-current', 'page')
        expect(errors).toEqual([])
      },
    )
  })

  test('B17, point 4: with Yuriful stopped, the menu shows only "Can’t reach Yuriful." and recovers when Yuriful returns', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE }],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        // Open once while Yuriful is running so we prove nothing cached leaks into the offline opening.
        await openBoardsMenuByClick(page)
        await expect(boardsMenuItem(page, 'Moodboard')).toBeVisible()
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)

        const unrouteStopped = await routeOwnBoardsWhileStopped(page)
        await vault.stop()

        const menu = await openBoardsMenuByClick(page)
        await expect(menu.getByText('Can’t reach Yuriful.', { exact: true })).toBeVisible()
        await expect(boardsMenuItems(page)).toHaveCount(0)
        await expect(menu.getByText('Moodboard')).toHaveCount(0)
        await expect(menu.getByText('New board')).toHaveCount(0)
        await expect(menu.getByText('All boards')).toHaveCount(0)
        // Settled while the tests were written, point 3: with no item, the menu itself has the focus.
        await expect(menu).toBeFocused()

        // Escape still closes the unreachable menu and returns focus to the button.
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)
        await expect(boardsButton(page)).toBeFocused()

        await unrouteStopped()
        await vault.restart()

        // Once Yuriful is back, the next opening loads the boards again.
        const recovered = await openBoardsMenuByClick(page)
        await expect(recovered.getByText('Can’t reach Yuriful.')).toHaveCount(0)
        await expect(boardsMenuItems(page)).toHaveCount(3)
        await expect(boardsMenuItem(page, 'Moodboard')).toHaveAttribute('aria-current', 'page')
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 4. Keys, clicks, navigation, waiting edits, new tab, and self-link (B6, B17, points 5 & 6)
// =================================================================================================

test.describe('keys, clicks, navigation, unsaved edits, new tabs, and self-link (B6, B17, points 5 & 6)', () => {
  test('B17, point 5: click, Enter, and Space open with the first item focused; Down and Up stop at the ends; Escape, click outside, Tab, and button click close it', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Stay clean', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        await expect(undoButton(page)).toBeDisabled()

        // Click opens with the first item focused; clicking the button while open closes it.
        await openBoardsMenuByClick(page)
        const items = boardsMenuItems(page)
        await expect(items).toHaveCount(4)
        await expect(items.nth(0)).toBeFocused()
        await boardsButton(page).click()
        await expectMenuClosed(page)

        // Enter opens with the first item focused; ArrowUp/ArrowDown traverse all items and stop at both ends.
        await openBoardsMenuByKey(page, 'Enter')
        await expect(items.nth(0)).toBeFocused()
        await page.keyboard.press('ArrowUp')
        await expect(items.nth(0)).toBeFocused()

        await page.keyboard.press('ArrowDown')
        await expect(items.nth(1)).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(items.nth(2)).toBeFocused() // New board
        await page.keyboard.press('ArrowDown')
        await expect(items.nth(3)).toBeFocused() // All boards
        await page.keyboard.press('ArrowDown')
        await expect(items.nth(3)).toBeFocused() // stops at end

        await page.keyboard.press('ArrowUp')
        await expect(items.nth(2)).toBeFocused()
        await page.keyboard.press('ArrowUp')
        await expect(items.nth(1)).toBeFocused()
        await page.keyboard.press('ArrowUp')
        await expect(items.nth(0)).toBeFocused()

        // Escape closes the menu and puts focus back on the Boards button.
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)
        await expect(boardsButton(page)).toBeFocused()

        // Space opens with the first item focused; Tab closes the menu.
        await openBoardsMenuByKey(page, 'Space')
        await expect(items.nth(0)).toBeFocused()
        await page.keyboard.press('Tab')
        await expectMenuClosed(page)

        // A click outside closes the menu.
        await openBoardsMenuByClick(page)
        const host = (await page.locator('.canvas-host').boundingBox())!
        await page.mouse.click(host.x + host.width / 2, host.y + host.height / 2)
        await expectMenuClosed(page)

        // Menu keys must not have leaked into the canvas as edits.
        await expect(undoButton(page)).toBeDisabled()
        expect(errors).toEqual([])
      },
    )
  })

  test('B17, point 5, settled while the tests were written: the keys the open menu takes do not reach the canvas', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        // A note left selected: on the canvas, arrows would move it, Delete or Backspace remove it, and Escape deselect it.
        await addNoteOnCanvas(page, 'Stay put', 200, 220)
        await waitVaultSaved(page, vault.folderName)
        const note = page.locator('.scene-layer').getByText('Stay put', { exact: true })
        const duplicate = page.getByRole('button', { name: 'Duplicate', exact: true })
        await expect(duplicate).toBeVisible()
        const before = await note.boundingBox()

        await openBoardsMenuByClick(page)
        for (const key of ['ArrowDown', 'ArrowDown', 'End', 'Home', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Delete', 'Backspace']) await page.keyboard.press(key)
        await expect(boardsMenu(page)).toBeVisible()
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)
        await expect(boardsButton(page)).toBeFocused()

        await expect(note).toBeVisible()
        expect(await note.boundingBox()).toEqual(before)
        await expect(duplicate).toBeVisible() // still selected
        await expect(headerSaveStatus(page)).toContainText(`Saved to ${vault.folderName}`)
        expect(textsOnDisk(vault.folder, 'Moodboard.board.jsonl')).toEqual(['Stay put'])
        expect(errors).toEqual([])
      },
    )
  })

  test('B6, B17, point 5: clicking a board row, New board, and All boards each performs an ordinary page load', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Sleeve content', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Mood content', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        await setPageMarker(page, 'click-to-board')
        await openBoardsMenuByClick(page)
        await boardsMenuItem(page, 'Sleeves').click()
        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')
        await expect(page.locator('.scene-layer')).toContainText('Sleeve content')
        expect(await getPageMarker(page)).toBeUndefined()

        await setPageMarker(page, 'click-to-new')
        await openBoardsMenuByClick(page)
        await newBoardMenuItem(page).click()
        await expect(page).toHaveURL(`${vault.url}/new`)
        await waitForBoardReady(page, 'Untitled board')
        expect(await getPageMarker(page)).toBeUndefined()

        await setPageMarker(page, 'click-to-list')
        await openBoardsMenuByClick(page)
        await allBoardsMenuItem(page).click()
        await expect(page).toHaveURL(`${vault.url}/boards`)
        await waitForListReady(page)
        expect(await getPageMarker(page)).toBeUndefined()
        expect(errors).toEqual([])
      },
    )
  })

  test('B6, B17, point 5: pressing Enter on a board row, New board, and All boards follows each link by keyboard alone', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Keyboard sleeve', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Mood content', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        // Enter on the first item (Sleeves).
        await setPageMarker(page, 'key-to-board')
        await openBoardsMenuByKey(page, 'Enter')
        await expect(boardsMenuItem(page, 'Sleeves')).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')
        await expect(page.locator('.scene-layer')).toContainText('Keyboard sleeve')
        expect(await getPageMarker(page)).toBeUndefined()

        // Space + ArrowDown x2 + Enter on "New board".
        await setPageMarker(page, 'key-to-new')
        await openBoardsMenuByKey(page, 'Space')
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await expect(newBoardMenuItem(page)).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(`${vault.url}/new`)
        await waitForBoardReady(page, 'Untitled board')
        expect(await getPageMarker(page)).toBeUndefined()

        // Enter + ArrowDown x3 + Enter on "All boards".
        await setPageMarker(page, 'key-to-list')
        await openBoardsMenuByKey(page, 'Enter')
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await expect(allBoardsMenuItem(page)).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(`${vault.url}/boards`)
        await waitForListReady(page)
        expect(await getPageMarker(page)).toBeUndefined()
        expect(errors).toEqual([])
      },
    )
  })

  test('B6, B17, point 5 (rule 36): switching through the menu straight after an edit either writes the edit to the folder or raises beforeunload, and delivers it when accepted', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        let sawBeforeUnload = false
        page.on('dialog', (dialog: Dialog) => {
          if (dialog.type() === 'beforeunload') sawBeforeUnload = true
          void dialog.accept()
        })

        // Edit and switch immediately (inside the 500ms autosave debounce).
        await addNoteOnCanvas(page, 'Fast switch edit')
        await openBoardsMenuByClick(page)
        await boardsMenuItem(page, 'Sleeves').click()

        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')

        // Rule 36: the edit either reached the folder or raised beforeunload, and once accepted reaches disk.
        await expect
          .poll(() => textsOnDisk(vault.folder, 'Moodboard.board.jsonl'), { timeout: 5_000 })
          .toContain('Fast switch edit')
        expect(textsOnDisk(vault.folder, 'Moodboard.board.jsonl').includes('Fast switch edit') || sawBeforeUnload).toBe(true)
        expect(errors).toEqual([])
      },
    )
  })

  test('B6, B17, point 5 (rule 36): with a save held in flight, following a menu link raises the leave warning; dismissing stays on the board and accepting leaves and saves', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        const saveMatcher = (url: URL) => url.pathname === '/api/boards/Moodboard.board.jsonl/save'
        let holdNext = true
        let releaseSave!: () => void
        let saveGate = new Promise<void>((resolve) => {
          releaseSave = resolve
        })
        await page.route(saveMatcher, async (route) => {
          if (holdNext) {
            holdNext = false
            await saveGate
          }
          try {
            await route.continue()
          } catch {
            /* original in-flight request cancelled as the page navigated away */
          }
        })

        // Part 1: hold the save so "Saving…" is in flight, follow Sleeves, and dismiss the leave warning to stay.
        await addNoteOnCanvas(page, 'Held save note', 180, 220)
        await expect(headerSaveStatus(page)).toContainText('Saving…')

        let sawStayWarning = false
        const dismissOnce = (dialog: Dialog) => {
          if (dialog.type() === 'beforeunload') sawStayWarning = true
          void dialog.dismiss()
        }
        page.on('dialog', dismissOnce)

        await openBoardsMenuByClick(page)
        await boardsMenuItem(page, 'Sleeves').click()

        await expect.poll(() => sawStayWarning, { timeout: 5_000 }).toBe(true)
        await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)
        await expect(page.locator('.scene-layer')).toContainText('Held save note')
        page.off('dialog', dismissOnce)

        // Settled while the tests were written, point 6: the click closed the menu as it followed the link.
        await expectMenuClosed(page)
        releaseSave()
        await waitVaultSaved(page, vault.folderName)
        expect(textsOnDisk(vault.folder, 'Moodboard.board.jsonl')).toContain('Held save note')

        // Part 2: hold a second save, follow "All boards" with Enter, accept the warning, and confirm the edit reaches disk.
        holdNext = true
        saveGate = new Promise<void>((resolve) => {
          releaseSave = resolve
        })
        // Below the first note: a text box with paper is about 290 px wide, so (420, 220) would land inside it.
        await addNoteOnCanvas(page, 'Left after warning', 420, 420)
        await expect(headerSaveStatus(page)).toContainText('Saving…')

        let sawLeaveWarning = false
        const acceptAndRelease = (dialog: Dialog) => {
          if (dialog.type() === 'beforeunload') sawLeaveWarning = true
          releaseSave()
          void dialog.accept()
        }
        page.on('dialog', acceptAndRelease)

        await openBoardsMenuByKey(page, 'Enter')
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await expect(allBoardsMenuItem(page)).toBeFocused()
        await page.keyboard.press('Enter')

        await expect(page).toHaveURL(`${vault.url}/boards`)
        await waitForListReady(page)
        expect(sawLeaveWarning).toBe(true)
        await expect
          .poll(() => textsOnDisk(vault.folder, 'Moodboard.board.jsonl'), { timeout: 5_000 })
          .toContain('Left after warning')
        expect(errors).toEqual([])
      },
    )
  })

  test('B17, point 5: ControlOrMeta-click and middle-click open a new tab and leave the menu open on the current board', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'New tab sleeve', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, context, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        await setPageMarker(page, 'stay-on-moodboard')

        await openBoardsMenuByClick(page)

        // Ctrl-click (Meta-click on macOS) on a board row opens a new tab and leaves the menu open.
        const [ctrlTab] = await Promise.all([
          context.waitForEvent('page'),
          boardsMenuItem(page, 'Sleeves').click({ modifiers: [OPEN_IN_NEW_TAB_MODIFIER] }),
        ])
        ctrlTab.on('pageerror', (e) => errors.push(e.message))
        await expect(ctrlTab).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(ctrlTab, 'Sleeves')
        await expect(ctrlTab.locator('.scene-layer')).toContainText('New tab sleeve')

        await page.bringToFront()
        await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)
        expect(await getPageMarker(page)).toBe('stay-on-moodboard')
        await expect(boardsMenu(page)).toBeVisible()
        await expect(boardsButton(page)).toHaveAttribute('aria-expanded', 'true')

        // Middle-click on "All boards" also opens a new tab and leaves the menu open.
        const [middleTab] = await Promise.all([
          context.waitForEvent('page'),
          allBoardsMenuItem(page).click({ button: 'middle' }),
        ])
        middleTab.on('pageerror', (e) => errors.push(e.message))
        await expect(middleTab).toHaveURL(`${vault.url}/boards`)
        await waitForListReady(middleTab)

        await page.bringToFront()
        await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)
        expect(await getPageMarker(page)).toBe('stay-on-moodboard')
        await expect(boardsMenu(page)).toBeVisible()
        await expect(boardsButton(page)).toHaveAttribute('aria-expanded', 'true')
        expect(errors).toEqual([])
      },
    )
  })

  test('B6, point 6: following the row of the board you are on reloads the page (by click and by Enter)', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Reloaded self', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        // By click:
        await setPageMarker(page, 'before-self-click')
        await openBoardsMenuByClick(page)
        const currentByClick = boardsMenuItem(page, 'Moodboard')
        await expect(currentByClick).toHaveAttribute('aria-current', 'page')
        await expect(currentByClick).toHaveAttribute('href', '/b/Moodboard')
        await Promise.all([page.waitForEvent('load'), currentByClick.click()])

        await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        await expect(page.locator('.scene-layer')).toContainText('Reloaded self')
        expect(await getPageMarker(page)).toBeUndefined()
        await expectMenuClosed(page)

        // By keyboard alone (Enter on the focused first item, which is Moodboard):
        await setPageMarker(page, 'before-self-enter')
        await openBoardsMenuByKey(page, 'Enter')
        await expect(boardsMenuItem(page, 'Moodboard')).toBeFocused()
        await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')])

        await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        expect(await getPageMarker(page)).toBeUndefined()
        await expectMenuClosed(page)
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 4b. The open board's row while the menu is open (the coordinator's F1 to F3, after the review of 3d)
// =================================================================================================

/** Holds every save of the board until `release` is called; later saves go straight through. */
async function holdSaves(page: Page): Promise<{ release: () => void; held: () => boolean }> {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  await page.route(
    (url) => /^\/api\/boards\/[^/]+\/save$/.test(url.pathname),
    async (route) => {
      held = true
      await gate
      await route.continue()
    },
  )
  return { release, held: () => held }
}

/** N1: the indices of the menu's items whose computed background is the highlight (any colour but none). */
const highlightedItems = (menu: Locator) =>
  menu.getByRole('menuitem').evaluateAll((items) => items.flatMap((el, i) => (getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)' ? [] : [i])))

/** A real pointer move (Playwright's `mouse.move`) to a point inside `target`, `dx` pixels right of its centre. */
const movePointerOnto = async (page: Page, target: Locator, dx = 0) => {
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2)
}

/** Long enough for the browser to settle hover after the menu appears, or the focus moves, under a pointer that does not move. */
const settle = (page: Page) => page.waitForTimeout(250)

test.describe('the pointer moves the focus in the Boards menu (N1 to N4)', () => {
  test('N1 to N4: the pointer moving onto an item focuses it and it alone is highlighted; leaving the menu keeps the focus; the keys go on from it and Enter follows the focused item, not the one under the pointer', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        // Opened with the mouse: the first item, Sleeves, is focused and is the only item highlighted.
        const menu = await openBoardsMenuByClick(page)
        const items = boardsMenuItems(page)
        await expect(items).toHaveCount(4) // Sleeves, Moodboard (the open board), New board, All boards
        await expect(items.nth(0)).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([0])

        // N2: the pointer moving onto New board gives it the focus, and Sleeves is no longer highlighted.
        await movePointerOnto(page, newBoardMenuItem(page))
        await expect(newBoardMenuItem(page)).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([2])

        // N3: the pointer leaving the menu, over the canvas, leaves the focus on New board.
        await movePointerOnto(page, page.locator('.canvas-host'))
        await expect(menu).toBeVisible()
        await settle(page)
        await expect(newBoardMenuItem(page)).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([2])

        // Onto the open board's row, then Down: New board is focused and alone highlighted, though the pointer rests on Moodboard.
        await movePointerOnto(page, boardsMenuItem(page, 'Moodboard'))
        await expect(boardsMenuItem(page, 'Moodboard')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(newBoardMenuItem(page)).toBeFocused()
        await settle(page)
        await expect(newBoardMenuItem(page)).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([2])

        // N2: the pointer moving over the item it rests on, without leaving it, gives that item the focus again.
        await movePointerOnto(page, boardsMenuItem(page, 'Moodboard'), 8)
        await expect(boardsMenuItem(page, 'Moodboard')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([1])

        // N4: the keys go on from the item the pointer focused.
        await page.keyboard.press('Home')
        await expect(items.nth(0)).toBeFocused()
        await page.keyboard.press('End')
        await expect(allBoardsMenuItem(page)).toBeFocused()
        await movePointerOnto(page, boardsMenuItem(page, 'Moodboard'))
        await expect(boardsMenuItem(page, 'Moodboard')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await expect(allBoardsMenuItem(page)).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([3])

        // Enter follows the focused item, All boards, and not the open board's row under the pointer.
        await setPageMarker(page, 'enter-follows-focus')
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(`${vault.url}/boards`)
        await waitForListReady(page)
        expect(await getPageMarker(page)).toBeUndefined()
        expect(errors).toEqual([])
      },
    )
  })

  test('N2: a menu opened by the keyboard under a pointer that does not move keeps its first item focused and alone highlighted, and the keys move the focus away from the item under the pointer', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        // Learn where New board appears, then close the menu.
        await openBoardsMenuByClick(page)
        const newBoardBox = (await newBoardMenuItem(page).boundingBox())!
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)
        await expect(boardsButton(page)).toBeFocused()

        // Rest the pointer where New board will appear, then open by the keyboard without moving it.
        await page.mouse.move(newBoardBox.x + newBoardBox.width / 2, newBoardBox.y + newBoardBox.height / 2)
        const menu = await openBoardsMenuByKey(page, 'Enter')
        const items = boardsMenuItems(page)
        await expect(items).toHaveCount(4)
        await settle(page)
        await expect(items.nth(0)).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([0])

        // The keys move the focus past the item under the pointer, and it stays where they put it.
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await settle(page)
        await expect(allBoardsMenuItem(page)).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([3])

        // Escape still closes with the focus on the Boards button.
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)
        await expect(boardsButton(page)).toBeFocused()
        await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)
        expect(errors).toEqual([])
      },
    )
  })
})

test.describe('the open board’s row while the menu is open (F1 to F3)', () => {
  test('F1, F2: renamed and the menu opened at once, the marked row has the name field’s name, follows the address when the save lands, and opens the board', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Sleeve note', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')
        const save = await holdSaves(page)

        // Typing the new name and pressing the button leaves the field, which keeps the name.
        await titleInput(page).fill('Sleeve edits')
        const menu = await openBoardsMenuByClick(page)
        const marked = menu.locator('[aria-current="page"]')

        // While the save is held, the folder's answer is certainly from before the rename.
        await expect.poll(save.held).toBe(true)
        await expect(headerSaveStatus(page)).toContainText('Saving…')
        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await expect(marked).toHaveCount(1)
        await expect(marked).toHaveAccessibleName('Sleeve edits')
        await expect(marked).toHaveAttribute('href', '/b/Sleeves')
        await expect(boardsMenuItem(page, 'Sleeves')).toHaveCount(0)
        // F2: the other row is as the answer gave it.
        const other = boardsMenuItem(page, 'Moodboard')
        await expect(other).toHaveAttribute('href', '/b/Moodboard')
        await expect(other).not.toHaveAttribute('aria-current', 'page')
        await expect(boardsMenuItems(page)).toHaveCount(4)

        // The save lands and the address follows the file; the menu is still open on the same rows.
        save.release()
        await waitVaultSaved(page, vault.folderName)
        await expect(page).toHaveURL(`${vault.url}/b/Sleeve%20edits`)
        await expect(menu).toBeVisible()
        await expect(boardsMenuItems(page)).toHaveCount(4)
        await expect(marked).toHaveCount(1)
        await expect(marked).toHaveAccessibleName('Sleeve edits')
        await expect(marked).toContainText('✓')
        const ownPath = new URL(page.url()).pathname
        expect(ownPath).toBe('/b/Sleeve%20edits')
        await expect(marked).toHaveAttribute('href', ownPath)
        await expect(other).toHaveAttribute('href', '/b/Moodboard')
        await expect(other).not.toHaveAttribute('aria-current', 'page')

        // Following it opens the board, not the list saying there is no such board.
        await Promise.all([page.waitForEvent('load'), marked.click()])
        await expect(page).toHaveURL(`${vault.url}/b/Sleeve%20edits`)
        await waitForBoardReady(page, 'Sleeve edits')
        await expect(page.locator('.scene-layer')).toContainText('Sleeve note')
        await expect(page.getByText('There is no board named', { exact: false })).toHaveCount(0)
        expect(errors).toEqual([])
      },
    )
  })

  test('F1, F3: on a new board, the menu opened before the first save and again with it held marks no row, also once the address has followed the save', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 }],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/new`)
        await waitForBoardReady(page, 'Untitled board')

        // Before any edit: no row is marked (F3; settled while the tests of 3d were written, point 4).
        const first = await openBoardsMenuByClick(page)
        await expect(boardsMenuItems(page)).toHaveCount(3)
        await expect(first.locator('[aria-current="page"]')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expectMenuClosed(page)

        // The first edit, with its save held, then the menu.
        const save = await holdSaves(page)
        await retitleBoardInPage(page, 'Tour posters')
        await expect.poll(save.held).toBe(true)
        const menu = await openBoardsMenuByClick(page)
        await expect(page).toHaveURL(`${vault.url}/new`)
        await expect(boardsMenuItems(page)).toHaveCount(3)
        await expect(menu.locator('[aria-current="page"]')).toHaveCount(0)
        await expect(boardsMenuItem(page, 'Tour posters')).toHaveCount(0)
        await expect(boardsMenuItem(page, 'Moodboard')).toHaveAttribute('href', '/b/Moodboard')

        // The board was not among the answer's boards, so nothing is marked after the save either (F3), and nothing is asked again (F2).
        save.release()
        await waitVaultSaved(page, vault.folderName)
        await expect(page).toHaveURL(`${vault.url}/b/Tour%20posters`)
        await expect(menu).toBeVisible()
        await expect(boardsMenuItems(page)).toHaveCount(3)
        await expect(menu.locator('[aria-current="page"]')).toHaveCount(0)
        await expect(boardsMenuItem(page, 'Tour posters')).toHaveCount(0)
        await expect(boardsMenuItem(page, 'Moodboard')).toHaveAttribute('href', '/b/Moodboard')
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 5. Nothing else changes & without a folder (B18, point 2, point 7)
// =================================================================================================

test.describe('list page has no menu and opening leaves board state untouched (point 7)', () => {
  test('point 7: the list page and B5 missing-board page have no Boards menu, and opening the menu leaves title, address, and browser memory untouched', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
        ],
      },
      async ({ vault, context, page: tab1, errors }) => {
        const key = await fetchVaultKey(vault)

        // List page (/boards) has no Boards menu button.
        await tab1.goto(`${vault.url}/boards`)
        await waitForListReady(tab1)
        await expect(boardsButton(tab1)).toHaveCount(0)
        await expect(boardsMenu(tab1)).toHaveCount(0)

        // Missing-board list page (B5) also has no Boards menu button.
        await tab1.goto(`${vault.url}/b/Sleves`)
        await waitForListReady(tab1)
        await expect(tab1.getByText('There is no board named “Sleves” in Yuriful.', { exact: true })).toBeVisible()
        await expect(boardsButton(tab1)).toHaveCount(0)
        await expect(boardsMenu(tab1)).toHaveCount(0)

        // Open Moodboard in tab 1, then Sleeves in tab 2 so localStorage's last board is Sleeves.
        const expectedTabMemory = JSON.stringify({ id: 'id-mood', file: 'Moodboard.board.jsonl' })
        await tab1.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(tab1, 'Moodboard')
        await expect
          .poll(() => tab1.evaluate((k) => sessionStorage.getItem(k), tabBoardStorageKey(key)))
          .toBe(expectedTabMemory)

        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        await tab2.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(tab2, 'Sleeves')
        await expect
          .poll(() => tab2.evaluate((k) => localStorage.getItem(k), lastBoardStorageKey(key)))
          .toBe('id-sleeves')

        await tab1.bringToFront()
        const checkUntouched = async () => {
          await expect(tab1).toHaveTitle('Moodboard · yuriful')
          await expect(tab1).toHaveURL(`${vault.url}/b/Moodboard`)
          expect(await tab1.evaluate((k) => localStorage.getItem(k), lastBoardStorageKey(key))).toBe('id-sleeves')
          expect(await tab1.evaluate((k) => sessionStorage.getItem(k), tabBoardStorageKey(key))).toBe(expectedTabMemory)
        }

        await checkUntouched()
        await openBoardsMenuByClick(tab1)
        await tab1.keyboard.press('ArrowDown')
        await checkUntouched()

        await tab1.keyboard.press('Escape')
        await expectMenuClosed(tab1)
        await checkUntouched()
        expect(errors).toEqual([])
      },
    )
  })
})

test.describe('without a folder (plain development server)', () => {
  test('B18, point 2: plain development server has no Boards button and no menu', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    await page.goto('/')
    await waitForBoardReady(page)
    await addNoteOnCanvas(page, 'Browser storage note')
    await waitSaved(page)

    for (const pathname of ['/', '/new', '/b/anything']) {
      await page.goto(pathname)
      await waitForBoardReady(page)
      await expect(headerSaveStatus(page)).toContainText('Saved on this device')
      await expect(boardsButton(page)).toHaveCount(0)
      await expect(boardsMenu(page)).toHaveCount(0)
    }

    expect(errors).toEqual([])
  })
})
