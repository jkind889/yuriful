/**
 * Slice 3c-2 ("managing boards from the list", docs/agent-canvas-slice-3-plan.md):
 * real-browser tests of row actions (Rename, Duplicate, Delete), Deleted boards & Restore,
 * one-thing-at-a-time locking, foot notices and refusals, the B32 "board list" link, and
 * two-tab interactions (rules B10, B11, B14, B15, B19, B20, B22, B23, B27 to B36, and
 * "Settled before the tests of 3c-2 were written", points 1 to 12).
 *
 * Every vault test starts its own vault server on a temporary folder and free port,
 * runs in all three recording shapes (`OTHER_BOARDS_SPECS`), and checks both the page (by roles
 * and accessible names) and the folder on disk (`boards/`, `assets/`, and `.yuriful/local/<device>/bin/`).
 */
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { normalizeTitle } from '../src/model/doc.ts'
import type { BoardList } from '../src/persistence/vaultApi.ts'
import { isOtherBoardFile } from '../src/persistence/testing/otherBoards.ts'
import { pngBuffer, waitSaved } from './helpers.ts'
import { headerSaveStatus, listVaultAssets, listVaultBoardFiles, waitVaultSaved } from './vaultProcess.ts'
import {
  actionMenuItem,
  actionsMenu,
  addNoteOnCanvas,
  boardRows,
  boardsHeading,
  boardsList,
  deleteBoardViaApi,
  deletedBoardRestoreButton,
  deletedBoardsButton,
  deletedBoardsList,
  dispatchTabReturn,
  expectedDayWords,
  getPageMarker,
  holdFileLikeAnotherProgram,
  listAlert,
  listNotice,
  listNoticeRestoreButton,
  listVaultBinBoardFiles,
  makeDirUnwritable,
  newBoardLink,
  readBinBoardOnDisk,
  readBoardOnDisk,
  readonlyBanner,
  readonlyBoardListLink,
  renameBoardViaApi,
  renameInput,
  restoreBoardViaApi,
  retitleBoardInPage,
  rowActionsButton,
  seedBinEntry,
  setPageMarker,
  titleInput,
  waitForBoardReady,
  waitForListReady,
  withBoardsVault,
  writeSeedBoard,
  writeSeedBoardWithImage,
} from './boardPages.ts'
import { searchBox } from './boardSearchPages.ts'

const OTHER_TAB_CONFLICT_MESSAGE =
  'This board was changed in another tab, so this tab stopped saving. Reload to continue from the saved board; changes made here since its last save are not saved.'
const BOARD_DELETED_MESSAGE =
  'This board was deleted. Restore it from the board list to keep working on it.'

const T_BASE = new Date(2026, 11, 6, 12, 0, 0, 0).getTime()

// =================================================================================================
// 1. Row actions by state and menu keyboard / mouse behaviour (B10, B11, points 1 and 2)
// =================================================================================================

test.describe('row actions and menu (B10, B11, points 1 and 2)', () => {
  test('B10, point 1, point 2: each row state (ok, busy, unreadable, newer) exposes only its allowed Actions button and menu items in exact order', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { kind: 'unreadable', fileName: 'Broken.board.jsonl', mtimeMs: T_BASE + 10_000 },
          { kind: 'newer', fileName: 'Future.board.jsonl', id: 'id-future', title: 'Future title', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        // Augment the real list response with a `busy` row so all four states are tested identically on every OS.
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
                  { file: 'Held.board.jsonl', id: null, title: null, changed: T_BASE + 30_000, state: 'busy' },
                  ...list.boards.filter((r) => !isOtherBoardFile(r.file)),
                ],
              },
            })
          },
        )

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await setPageMarker(page, 'menu-stays-on-list')

        const rows = boardRows(page)
        await expect(rows).toHaveCount(4)

        // Row 0: busy -> Duplicate, Delete (no Rename).
        const busyBtn = rowActionsButton(rows.nth(0), 'Held.board.jsonl')
        await expect(busyBtn).toBeVisible()
        await expect(busyBtn).toHaveAttribute('aria-haspopup', 'menu')
        await expect(busyBtn).toHaveAttribute('aria-expanded', 'false')

        await busyBtn.click()
        await expect(busyBtn).toHaveAttribute('aria-expanded', 'true')
        await expect(actionsMenu(page)).toHaveCount(1)
        const busyItems = actionsMenu(page).getByRole('menuitem')
        await expect(busyItems).toHaveCount(2)
        await expect(busyItems.nth(0)).toHaveText('Duplicate')
        await expect(busyItems.nth(1)).toHaveText('Delete')
        await expect(busyItems.nth(0)).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(actionsMenu(page)).toHaveCount(0)

        // Row 1: ok -> Rename, Duplicate, Delete.
        const okBtn = rowActionsButton(rows.nth(1), 'Sleeves')
        await expect(okBtn).toHaveAttribute('aria-haspopup', 'menu')
        await expect(okBtn).toHaveAttribute('aria-expanded', 'false')
        await okBtn.click()
        await expect(okBtn).toHaveAttribute('aria-expanded', 'true')
        const okItems = actionsMenu(page).getByRole('menuitem')
        await expect(okItems).toHaveCount(3)
        await expect(okItems.nth(0)).toHaveText('Rename')
        await expect(okItems.nth(1)).toHaveText('Duplicate')
        await expect(okItems.nth(2)).toHaveText('Delete')
        await expect(okItems.nth(0)).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(actionsMenu(page)).toHaveCount(0)

        // Row 2: unreadable -> Delete only.
        const unreadableBtn = rowActionsButton(rows.nth(2), 'Broken.board.jsonl')
        await expect(unreadableBtn).toHaveAttribute('aria-haspopup', 'menu')
        await unreadableBtn.click()
        const unreadableItems = actionsMenu(page).getByRole('menuitem')
        await expect(unreadableItems).toHaveCount(1)
        await expect(unreadableItems.nth(0)).toHaveText('Delete')
        await expect(unreadableItems.nth(0)).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(actionsMenu(page)).toHaveCount(0)

        // Row 3: newer -> no Actions button at all.
        await expect(rows.nth(3).getByRole('button')).toHaveCount(0)

        // Opening and closing menus never opened any board.
        await expect(page).toHaveURL(`${vault.url}/boards`)
        expect(await getPageMarker(page)).toBe('menu-stays-on-list')
        expect(errors).toEqual([])
      },
    )
  })

  test('B11, point 2: menu opens by click, Enter, and Space; ArrowDown and ArrowUp stop at ends; Escape returns focus; click outside and Tab close; only one menu opens at a time', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await setPageMarker(page, 'menu-keys-stay')

        const sleevesBtn = rowActionsButton(page, 'Sleeves')
        const moodBtn = rowActionsButton(page, 'Moodboard')

        // Open with Enter: first menuitem focused; Down and Up move and stop at ends (no wrap).
        await sleevesBtn.focus()
        await expect(sleevesBtn).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(actionsMenu(page)).toHaveCount(1)
        await expect(sleevesBtn).toHaveAttribute('aria-expanded', 'true')
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()

        await page.keyboard.press('ArrowUp')
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()

        await page.keyboard.press('ArrowDown')
        await expect(actionMenuItem(page, 'Duplicate')).toBeFocused()

        await page.keyboard.press('ArrowDown')
        await expect(actionMenuItem(page, 'Delete')).toBeFocused()

        await page.keyboard.press('ArrowDown')
        await expect(actionMenuItem(page, 'Delete')).toBeFocused()

        await page.keyboard.press('ArrowUp')
        await expect(actionMenuItem(page, 'Duplicate')).toBeFocused()

        await page.keyboard.press('ArrowUp')
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()

        // Escape closes menu and returns focus to the row's Actions button.
        await page.keyboard.press('Escape')
        await expect(actionsMenu(page)).toHaveCount(0)
        await expect(sleevesBtn).toHaveAttribute('aria-expanded', 'false')
        await expect(sleevesBtn).toBeFocused()

        // Open with Space, close with Tab.
        await page.keyboard.press('Space')
        await expect(actionsMenu(page)).toHaveCount(1)
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(actionsMenu(page)).toHaveCount(0)
        await expect(sleevesBtn).toHaveAttribute('aria-expanded', 'false')

        // Open by click, close by clicking outside (on the heading).
        await sleevesBtn.click()
        await expect(actionsMenu(page)).toHaveCount(1)
        await boardsHeading(page).click()
        await expect(actionsMenu(page)).toHaveCount(0)
        await expect(sleevesBtn).toHaveAttribute('aria-expanded', 'false')

        // One menu open at a time: open the bottom row's menu first (so its dropdown does not cover
        // the top row's button), then click the top row's Actions button.
        await moodBtn.click()
        await expect(moodBtn).toHaveAttribute('aria-expanded', 'true')
        await expect(sleevesBtn).toHaveAttribute('aria-expanded', 'false')
        await sleevesBtn.click()
        await expect(actionsMenu(page)).toHaveCount(1)
        await expect(moodBtn).toHaveAttribute('aria-expanded', 'false')
        await expect(sleevesBtn).toHaveAttribute('aria-expanded', 'true')
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()

        // Never navigated away from the list.
        await expect(page).toHaveURL(`${vault.url}/boards`)
        expect(await getPageMarker(page)).toBe('menu-keys-stay')
        expect(errors).toEqual([])
      },
    )
  })
})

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

test.describe('the pointer moves the focus in a row’s menu (N1 to N4)', () => {
  test('N1 to N4: the pointer moving onto an item focuses it and it alone is highlighted; leaving the menu keeps the focus; the keys go on from it and Enter acts on the focused item, not the one under the pointer', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // Opened with the mouse: Rename is focused and is the only item highlighted.
        await rowActionsButton(page, 'Sleeves').click()
        const menu = actionsMenu(page)
        await expect(menu.getByRole('menuitem')).toHaveCount(3)
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([0])

        // N2: the pointer moving onto Delete gives it the focus, and Rename is no longer highlighted.
        await movePointerOnto(page, actionMenuItem(page, 'Delete'))
        await expect(actionMenuItem(page, 'Delete')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([2])

        // N3: the pointer leaving the menu leaves the focus on Delete.
        await movePointerOnto(page, boardsHeading(page))
        await expect(menu).toBeVisible()
        await settle(page)
        await expect(actionMenuItem(page, 'Delete')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([2])

        // Back onto Rename, then Down: Duplicate is focused and alone highlighted, though the pointer rests on Rename.
        await movePointerOnto(page, actionMenuItem(page, 'Rename'))
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(actionMenuItem(page, 'Duplicate')).toBeFocused()
        await settle(page)
        await expect(actionMenuItem(page, 'Duplicate')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([1])

        // N2: the pointer moving over the item it rests on, without leaving it, gives that item the focus again.
        await movePointerOnto(page, actionMenuItem(page, 'Rename'), 6)
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([0])

        // N4: the keys go on from the item the pointer focused.
        await page.keyboard.press('End')
        await expect(actionMenuItem(page, 'Delete')).toBeFocused()
        await page.keyboard.press('Home')
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(actionMenuItem(page, 'Duplicate')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([1])

        // Enter acts on the focused item, Duplicate, and not on Rename under the pointer.
        await page.keyboard.press('Enter')
        await expect(menu).toHaveCount(0)
        const copyLink = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves copy', exact: true })
        await expect(copyLink).toBeVisible()
        await expect(copyLink).toBeFocused()
        await expect(renameInput(page)).toHaveCount(0)
        expect(readBoardOnDisk(vault.folder, 'Sleeves copy.board.jsonl').parsed.board.title).toBe('Sleeves copy')
        expect(readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl').parsed.meta.id).toBe('id-sleeves')
        expect(listVaultBinBoardFiles(vault.folder)).toEqual([])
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
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        const sleevesBtn = rowActionsButton(page, 'Sleeves')

        // Learn where Duplicate appears, then close the menu.
        await sleevesBtn.click()
        const duplicateBox = (await actionMenuItem(page, 'Duplicate').boundingBox())!
        await page.keyboard.press('Escape')
        await expect(actionsMenu(page)).toHaveCount(0)
        await expect(sleevesBtn).toBeFocused()

        // Rest the pointer where Duplicate will appear, then open by the keyboard without moving it.
        await page.mouse.move(duplicateBox.x + duplicateBox.width / 2, duplicateBox.y + duplicateBox.height / 2)
        await page.keyboard.press('Enter')
        const menu = actionsMenu(page)
        await expect(menu.getByRole('menuitem')).toHaveCount(3)
        await settle(page)
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([0])

        // The keys move the focus past the item under the pointer, and it stays where they put it.
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await settle(page)
        await expect(actionMenuItem(page, 'Delete')).toBeFocused()
        await expect.poll(() => highlightedItems(menu)).toEqual([2])

        // Escape still closes with the focus on the row's Actions button.
        await page.keyboard.press('Escape')
        await expect(actionsMenu(page)).toHaveCount(0)
        await expect(sleevesBtn).toBeFocused()
        await expect(page).toHaveURL(`${vault.url}/boards`)
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 2. Rename in place (B9, B19, B20, B22, B23, point 4)
// =================================================================================================

test.describe('rename in place (B9, B19, B20, B22, B23, point 4)', () => {
  test('B23, B19, B20, point 4: rename by mouse and keyboard selects title, shows hint, sends one request, renames file with same id, moves row first, and focuses its link', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Keep me', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        const renameBodies: Array<{ pathname: string; title: string }> = []
        page.on('request', (req) => {
          const pathname = new URL(req.url()).pathname
          if (req.method() === 'POST' && pathname.endsWith('/rename')) {
            const parsed = JSON.parse(req.postData() ?? '{}') as { title?: string }
            renameBodies.push({ pathname, title: parsed.title ?? '' })
          }
        })

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // Mouse rename on the older second row ("Moodboard") to a title with characters a file cannot hold.
        const secondRow = boardRows(page).nth(1)
        await rowActionsButton(secondRow, 'Moodboard').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(actionsMenu(page)).toHaveCount(0)

        // Link is replaced by the "Board title" field, focused with all text selected, and hint stands beneath it.
        await expect(secondRow.getByRole('link')).toHaveCount(0)
        const field = renameInput(secondRow)
        await expect(field).toBeVisible()
        await expect(field).toBeFocused()
        await expect
          .poll(() =>
            field.evaluate((el) => {
              const input = el as HTMLInputElement
              return { value: input.value, start: input.selectionStart, end: input.selectionEnd }
            }),
          )
          .toEqual({ value: 'Moodboard', start: 0, end: 'Moodboard'.length })
        await expect(secondRow).toContainText('Enter to keep · Esc to cancel')

        // Type directly over the selected title and press Enter -> exactly one POST.
        await page.keyboard.type('Album: rev 2?')
        await page.keyboard.press('Enter')

        const firstRow = boardRows(page).nth(0)
        const renamedLink = firstRow.getByRole('link', { name: 'Album: rev 2?', exact: true })
        await expect(renamedLink).toBeVisible()
        await expect(renamedLink).toHaveAttribute('href', '/b/Album%20rev%202')
        await expect(renamedLink).toBeFocused()
        await expect(renameInput(page)).toHaveCount(0)
        await expect(listNotice(page)).toHaveCount(0)
        await expect(listAlert(page)).toHaveCount(0)

        expect(renameBodies).toHaveLength(1)
        expect(renameBodies[0]).toEqual({ pathname: '/api/boards/Moodboard.board.jsonl/rename', title: 'Album: rev 2?' })

        // Disk check: file renamed to `Album rev 2.board.jsonl`, keeping original board id and note.
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Album rev 2.board.jsonl', 'Sleeves.board.jsonl'])
        const renamedDisk = readBoardOnDisk(vault.folder, 'Album rev 2.board.jsonl')
        expect(renamedDisk.parsed.board.title).toBe('Album: rev 2?')
        expect(renamedDisk.parsed.meta.id).toBe('id-mood')
        expect(renamedDisk.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Keep me')).toBe(true)

        // Keyboard-only rename on "Sleeves" to characters that all drop ("???" -> Board.board.jsonl).
        const sleevesBtn = rowActionsButton(page, 'Sleeves')
        await sleevesBtn.focus()
        await page.keyboard.press('Space')
        await expect(actionMenuItem(page, 'Rename')).toBeFocused()
        await page.keyboard.press('Enter')

        const kbField = renameInput(page)
        await expect(kbField).toBeFocused()
        await page.keyboard.type('???')
        await page.keyboard.press('Enter')

        const newFirstLink = boardRows(page).nth(0).getByRole('link', { name: '???', exact: true })
        await expect(newFirstLink).toBeVisible()
        await expect(newFirstLink).toHaveAttribute('href', '/b/Board')
        await expect(newFirstLink).toBeFocused()
        expect(renameBodies).toHaveLength(2)
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Album rev 2.board.jsonl', 'Board.board.jsonl'])
        const boardDisk = readBoardOnDisk(vault.folder, 'Board.board.jsonl')
        expect(boardDisk.parsed.board.title).toBe('???')
        expect(boardDisk.parsed.meta.id).toBe('id-sleeves')

        expect(errors).toEqual([])
      },
    )
  })

  test('B22, B23, point 4: Escape cancels rename with zero requests; leaving the field keeps with one request and updates disk', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        let renameRequests = 0
        page.on('request', (req) => {
          const pathname = new URL(req.url()).pathname
          if (req.method() === 'POST' && pathname.endsWith('/rename')) renameRequests++
        })

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        const moodBeforeBytes = readBoardOnDisk(vault.folder, 'Moodboard.board.jsonl').bytes

        // Escape cancels: nothing sent, original title and row order stay, disk untouched.
        await rowActionsButton(page, 'Moodboard').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.type('Discarded title')
        await page.keyboard.press('Escape')

        await expect(renameInput(page)).toHaveCount(0)
        // Point 9 of "Settled while the tests…": Escape puts the focus on the row's Actions button.
        await expect(rowActionsButton(page, 'Moodboard')).toBeFocused()
        await expect(boardRows(page).nth(1).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()
        expect(renameRequests).toBe(0)
        expect(readBoardOnDisk(vault.folder, 'Moodboard.board.jsonl').bytes.equals(moodBeforeBytes)).toBe(true)

        // Leaving the field (clicking outside on the heading) keeps with exactly one request.
        await rowActionsButton(page, 'Moodboard').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.type('Kept on blur')
        await boardsHeading(page).click()

        const keptLink = boardRows(page).nth(0).getByRole('link', { name: 'Kept on blur', exact: true })
        await expect(keptLink).toBeVisible()
        await expect(keptLink).toHaveAttribute('href', '/b/Kept%20on%20blur')
        await expect(keptLink).toBeFocused()
        expect(renameRequests).toBe(1)
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Kept on blur.board.jsonl', 'Sleeves.board.jsonl'])
        expect(readBoardOnDisk(vault.folder, 'Kept on blur.board.jsonl').parsed.meta.id).toBe('id-mood')

        expect(errors).toEqual([])
      },
    )
  })

  test('B23, B9, point 4: unchanged or whitespace-equivalent title sends nothing; spaces-only becomes "Untitled board"; taken title numbers file and shows both file names', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Tour posters.board.jsonl', id: 'id-tour', title: 'Tour posters', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        const renameBodies: string[] = []
        page.on('request', (req) => {
          const pathname = new URL(req.url()).pathname
          if (req.method() === 'POST' && pathname.endsWith('/rename')) {
            const parsed = JSON.parse(req.postData() ?? '{}') as { title?: string }
            renameBodies.push(parsed.title ?? '')
          }
        })

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // 1. Unchanged title -> 0 requests, row stays second.
        await rowActionsButton(page, 'Tour posters').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(renameInput(page)).toHaveCount(0)
        await expect(boardRows(page).nth(1).getByRole('link', { name: 'Tour posters', exact: true })).toBeVisible()
        // Point 9 of "Settled while the tests…": Enter on an unchanged title puts the focus on the row's Actions button.
        await expect(rowActionsButton(page, 'Tour posters')).toBeFocused()
        expect(renameBodies).toHaveLength(0)

        // 2. Extra spaces that normalizeTitle collapses to the same title -> 0 requests.
        await rowActionsButton(page, 'Tour posters').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.type('  Tour   posters  ')
        await page.keyboard.press('Enter')
        await expect(renameInput(page)).toHaveCount(0)
        await expect(boardRows(page).nth(1).getByRole('link', { name: 'Tour posters', exact: true })).toBeVisible()
        await expect(rowActionsButton(page, 'Tour posters')).toBeFocused()
        expect(renameBodies).toHaveLength(0)

        // 3. Only spaces on a named board ("Sleeves") -> normalizes to "Untitled board" (1 request).
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.type('   ')
        await page.keyboard.press('Enter')

        const untitledLink = boardRows(page).nth(0).getByRole('link', { name: 'Untitled board', exact: true })
        await expect(untitledLink).toBeVisible()
        await expect(untitledLink).toHaveAttribute('href', '/b/Untitled%20board')
        await expect(untitledLink).toBeFocused()
        expect(renameBodies).toHaveLength(1)
        expect(normalizeTitle(renameBodies[0]!)).toBe('Untitled board')
        expect(fs.existsSync(path.join(vault.folder, 'boards', 'Untitled board.board.jsonl'))).toBe(true)

        // 4. Only spaces on a board ALREADY titled "Untitled board" -> 0 additional requests.
        await rowActionsButton(page, 'Untitled board').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.type('   ')
        await page.keyboard.press('Enter')
        await expect(renameInput(page)).toHaveCount(0)
        expect(renameBodies).toHaveLength(1)

        // 5. Rename "Tour posters" to "Moodboard" (already taken) -> Moodboard 2.board.jsonl, both show file names (B9).
        await rowActionsButton(page, 'Tour posters').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.type('Moodboard')
        await page.keyboard.press('Enter')

        const rows = boardRows(page)
        const renamedRow = rows.nth(0)
        const renamedLink = renamedRow.getByRole('link', { name: 'Moodboard', exact: true })
        await expect(renamedLink).toHaveAttribute('href', '/b/Moodboard%202')
        await expect(renamedLink).toBeFocused()
        await expect(renamedRow).toContainText('Moodboard 2.board.jsonl')

        // The original "Moodboard" row also shows its file name now, while "Untitled board" does not.
        const originalMoodRow = rows.filter({ hasText: 'Moodboard.board.jsonl' })
        await expect(originalMoodRow).toHaveCount(1)
        await expect(originalMoodRow.getByRole('link', { name: 'Moodboard', exact: true })).toHaveAttribute('href', '/b/Moodboard')

        const untitledRow = rows.filter({ hasText: 'Untitled board' })
        await expect(untitledRow).not.toContainText('.board.jsonl')

        expect(renameBodies).toHaveLength(2)
        expect(listVaultBoardFiles(vault.folder)).toEqual([
          'Moodboard 2.board.jsonl',
          'Moodboard.board.jsonl',
          'Untitled board.board.jsonl',
        ])
        expect(readBoardOnDisk(vault.folder, 'Moodboard 2.board.jsonl').parsed.meta.id).toBe('id-tour')
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 3. Duplicate (B35, B36, point 5)
// =================================================================================================

test.describe('duplicate (B35, B36, point 5)', () => {
  test('B35, B36, point 5: duplicate by mouse and keyboard puts numbered copy first without opening it, focuses its link, keeps item ids with new board id, and copies no image in assets/', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 }],
      },
      async ({ vault, page, errors }) => {
        const photoBytes = pngBuffer(120, 80, 2)
        const seeded = writeSeedBoardWithImage(vault.folder, {
          fileName: 'Sleeves.board.jsonl',
          id: 'id-sleeves',
          title: 'Sleeves',
          note: 'Sleeve note',
          image: { id: 'asset-sleeve-1', name: 'cover.png', bytes: photoBytes },
          mtimeMs: T_BASE,
        })
        const origBefore = readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl')
        const assetsBefore = listVaultAssets(vault.folder)

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await setPageMarker(page, 'duplicate-stays-on-list')

        // Duplicate by mouse click.
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(actionsMenu(page)).toHaveCount(0)

        const copy1Link = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves copy', exact: true })
        await expect(copy1Link).toBeVisible()
        await expect(copy1Link).toHaveAttribute('href', '/b/Sleeves%20copy')
        await expect(copy1Link).toBeFocused()
        await expect(listNotice(page)).toHaveCount(0)
        await expect(listAlert(page)).toHaveCount(0)
        await expect(page).toHaveURL(`${vault.url}/boards`)
        expect(await getPageMarker(page)).toBe('duplicate-stays-on-list')

        // Disk checks: original untouched, copy has new board id, same item ids, no new files in assets/.
        expect(readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl').bytes.equals(origBefore.bytes)).toBe(true)
        const copy1Disk = readBoardOnDisk(vault.folder, 'Sleeves copy.board.jsonl')
        expect(copy1Disk.parsed.board.title).toBe('Sleeves copy')
        expect(copy1Disk.parsed.meta.id).not.toBe('id-sleeves')
        expect(copy1Disk.parsed.board.objects.map((o) => o.id)).toEqual([seeded.imageObjectId, seeded.noteObjectId])
        expect(listVaultAssets(vault.folder)).toEqual(assetsBefore)
        expect(fs.readFileSync(seeded.assetPath).equals(photoBytes)).toBe(true)

        // Second duplicate by keyboard alone -> "Sleeves copy 2" first and focused.
        const sleevesBtn = rowActionsButton(page, 'Sleeves')
        await sleevesBtn.focus()
        await page.keyboard.press('Enter')
        await page.keyboard.press('ArrowDown')
        await expect(actionMenuItem(page, 'Duplicate')).toBeFocused()
        await page.keyboard.press('Enter')

        const copy2Link = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves copy 2', exact: true })
        await expect(copy2Link).toBeVisible()
        await expect(copy2Link).toHaveAttribute('href', '/b/Sleeves%20copy%202')
        await expect(copy2Link).toBeFocused()

        const copy2Disk = readBoardOnDisk(vault.folder, 'Sleeves copy 2.board.jsonl')
        expect(copy2Disk.parsed.board.title).toBe('Sleeves copy 2')
        expect(copy2Disk.parsed.meta.id).not.toBe('id-sleeves')
        expect(copy2Disk.parsed.meta.id).not.toBe(copy1Disk.parsed.meta.id)
        expect(listVaultAssets(vault.folder)).toEqual(assetsBefore)
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 4. Delete, foot notice, Deleted boards, and Restore (B27 to B30, points 6, 7, 8)
// =================================================================================================

test.describe('delete, Deleted boards, and restore (B27 to B30, points 6, 7, 8)', () => {
  test('B27, B28, B29, B30, points 6, 7, 8: delete asks nothing, moves board to bin keeping images in assets/, focuses notice Restore, and Enter restores it first with focus', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 }],
      },
      async ({ vault, page, errors }) => {
        const photoBytes = pngBuffer(100, 100, 4)
        const seeded = writeSeedBoardWithImage(vault.folder, {
          fileName: 'Sleeves.board.jsonl',
          id: 'id-sleeves',
          title: 'Sleeves',
          note: 'Keep after restore',
          image: { id: 'asset-del-1', name: 'sleeve.png', bytes: photoBytes },
          mtimeMs: T_BASE,
        })
        const assetsBefore = listVaultAssets(vault.folder)

        const dialogs: string[] = []
        page.on('dialog', (d) => {
          dialogs.push(`${d.type()}:${d.message()}`)
          void d.dismiss()
        })

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // Empty bin -> no "Deleted boards" button.
        await expect(deletedBoardsButton(page)).toHaveCount(0)

        // Delete "Sleeves" via mouse.
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Delete').click()

        // No confirmation dialog asked; row gone; foot notice shows exact sentence with focused Restore.
        expect(dialogs).toEqual([])
        await expect(boardRows(page)).toHaveCount(1)
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves' })).toHaveCount(0)
        await expect(listNotice(page)).toBeVisible()
        await expect(listNotice(page)).toContainText('“Sleeves” was moved to Deleted boards.')
        const restoreBtn = listNoticeRestoreButton(page)
        await expect(restoreBtn).toBeVisible()
        await expect(restoreBtn).toBeFocused()

        // Deleted boards button appeared, closed by default.
        await expect(deletedBoardsButton(page)).toBeVisible()
        await expect(deletedBoardsButton(page)).toHaveAttribute('aria-expanded', 'false')

        // Disk checks: removed from boards/, present in bin/, images untouched in assets/ (B28).
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Moodboard.board.jsonl'])
        const binFiles = listVaultBinBoardFiles(vault.folder)
        expect(binFiles).toHaveLength(1)
        expect(binFiles[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z Sleeves\.board\.jsonl$/)
        expect(readBinBoardOnDisk(vault.folder, binFiles[0]!).parsed.meta.id).toBe('id-sleeves')
        expect(listVaultAssets(vault.folder)).toEqual(assetsBefore)
        expect(fs.readFileSync(seeded.assetPath).equals(photoBytes)).toBe(true)

        // Press Enter right away on the focused notice Restore button -> restores Sleeves first with focus.
        await page.keyboard.press('Enter')

        const restoredLink = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves', exact: true })
        await expect(restoredLink).toBeVisible()
        await expect(restoredLink).toHaveAttribute('href', '/b/Sleeves')
        await expect(restoredLink).toBeFocused()
        await expect(listNotice(page)).toHaveCount(0)
        await expect(listAlert(page)).toHaveCount(0)
        await expect(deletedBoardsButton(page)).toHaveCount(0)

        expect(listVaultBoardFiles(vault.folder)).toEqual(['Moodboard.board.jsonl', 'Sleeves.board.jsonl'])
        expect(listVaultBinBoardFiles(vault.folder)).toEqual([])
        const restoredDisk = readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl')
        expect(restoredDisk.parsed.meta.id).toBe('id-sleeves')
        expect(restoredDisk.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Keep after restore')).toBe(true)
        expect(errors).toEqual([])
      },
    )
  })

  test('B27, B29, B30, points 6, 7, 8: Deleted boards starts closed, lists newest first with dayOf words and 30-day note, keeps open/closed across list reloads, resets on page reload, restores by mouse and keyboard, and works when no boards remain', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Sleeves body', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        // Seed a bin entry 10 days ago at 12:00 UTC: always < 30 days (never purged by B31) and strictly before today.
        const now = new Date()
        const tenDaysAgoMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 10, 12, 0, 0)
        seedBinEntry(vault.folder, {
          binTimeMs: tenDaysAgoMs,
          fileName: 'Tour posters.board.jsonl',
          id: 'id-tour',
          title: 'Tour posters',
          note: 'Tour note',
        })
        const expectedOlderDay = expectedDayWords(tenDaysAgoMs, now)

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // Closed at page load.
        const toggle = deletedBoardsButton(page)
        await expect(toggle).toBeVisible()
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(deletedBoardsList(page)).toHaveCount(0)

        // Open Deleted boards via keyboard (Enter).
        await toggle.focus()
        await page.keyboard.press('Enter')
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        await expect(deletedBoardsList(page)).toBeVisible()
        await expect(deletedBoardsList(page).getByRole('listitem')).toHaveCount(1)
        await expect(deletedBoardsList(page).getByRole('listitem').nth(0)).toContainText('Tour posters')
        await expect(deletedBoardsList(page).getByRole('listitem').nth(0)).toContainText(expectedOlderDay)
        await expect(deletedBoardRestoreButton(page, 'Tour posters')).toBeVisible()
        await expect(page.getByText('Kept for 30 days after deleting.', { exact: true })).toBeVisible()

        // Delete "Sleeves" by keyboard alone -> Deleted boards stays open and puts Sleeves first with "today".
        const sleevesBtn = rowActionsButton(page, 'Sleeves')
        await sleevesBtn.focus()
        await page.keyboard.press('Space')
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await expect(actionMenuItem(page, 'Delete')).toBeFocused()
        await page.keyboard.press('Enter')

        await expect(listNotice(page)).toContainText('“Sleeves” was moved to Deleted boards.')
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        const deletedItems = deletedBoardsList(page).getByRole('listitem')
        await expect(deletedItems).toHaveCount(2)
        // Safe to expect "today": deletion and list reload occur within milliseconds on the same local clock.
        await expect(deletedItems.nth(0)).toContainText('Sleeves')
        await expect(deletedItems.nth(0)).toContainText('today')
        await expect(deletedBoardRestoreButton(deletedItems.nth(0), 'Sleeves')).toBeVisible()
        await expect(deletedItems.nth(1)).toContainText('Tour posters')
        await expect(deletedItems.nth(1)).toContainText(expectedOlderDay)

        // List reload via tab return keeps both the delete notice and Deleted boards' open state.
        await dispatchTabReturn(page)
        await expect(listNotice(page)).toContainText('“Sleeves” was moved to Deleted boards.')
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        await expect(deletedItems).toHaveCount(2)

        // Delete the last remaining board ("Moodboard") -> "No boards yet." followed by Deleted boards.
        await rowActionsButton(page, 'Moodboard').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(page.getByText('No boards yet.', { exact: true })).toBeVisible()
        await expect(boardsList(page)).toHaveCount(0)
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        await expect(deletedItems).toHaveCount(3)
        await expect(deletedItems.nth(0)).toContainText('Moodboard')
        await expect(listNotice(page)).toContainText('“Moodboard” was moved to Deleted boards.')

        // Full page reload: foot notice is gone, Deleted boards resets to closed, "No boards yet." stays.
        await page.reload()
        await waitForListReady(page)
        await expect(page.getByText('No boards yet.', { exact: true })).toBeVisible()
        await expect(listNotice(page)).toHaveCount(0)
        await expect(deletedBoardsButton(page)).toHaveAttribute('aria-expanded', 'false')
        await expect(deletedBoardsList(page)).toHaveCount(0)

        // Open Deleted boards by mouse and restore "Sleeves" by mouse click.
        await deletedBoardsButton(page).click()
        await expect(deletedBoardsButton(page)).toHaveAttribute('aria-expanded', 'true')
        await deletedBoardRestoreButton(page, 'Sleeves').click()

        const sleevesLink = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves', exact: true })
        await expect(sleevesLink).toBeVisible()
        await expect(sleevesLink).toBeFocused()
        await expect(listNotice(page)).toHaveCount(0)
        await expect(deletedBoardsButton(page)).toHaveAttribute('aria-expanded', 'true')
        await expect(deletedBoardsList(page).getByRole('listitem')).toHaveCount(2)

        // Restore "Tour posters" by keyboard alone (Enter).
        const restoreTourBtn = deletedBoardRestoreButton(page, 'Tour posters')
        await restoreTourBtn.focus()
        await page.keyboard.press('Enter')

        const tourLink = boardRows(page).nth(0).getByRole('link', { name: 'Tour posters', exact: true })
        await expect(tourLink).toBeVisible()
        await expect(tourLink).toHaveAttribute('href', '/b/Tour%20posters')
        await expect(tourLink).toBeFocused()
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Sleeves.board.jsonl', 'Tour posters.board.jsonl'])
        expect(listVaultBinBoardFiles(vault.folder)).toHaveLength(1)

        // Closing Deleted boards stays closed across a list reload.
        await deletedBoardsButton(page).click()
        await expect(deletedBoardsButton(page)).toHaveAttribute('aria-expanded', 'false')
        // A new row proves the reload completed before we check the toggle and close the tab.
        writeSeedBoard(vault.folder, { fileName: 'Prints.board.jsonl', id: 'id-prints', title: 'Prints' })
        await dispatchTabReturn(page)
        await expect(page.getByRole('link', { name: 'Prints', exact: true })).toBeVisible()
        await expect(deletedBoardsButton(page)).toHaveAttribute('aria-expanded', 'false')
        expect(errors).toEqual([])
      },
    )
  })

  test('B10, B27, B30, points 6, 7, 8: deleting an unreadable board moves it to Deleted boards by file stem and restores it under its file name', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
          { kind: 'unreadable', fileName: 'Broken.board.jsonl', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        await rowActionsButton(page, 'Broken.board.jsonl').click()
        await expect(actionsMenu(page).getByRole('menuitem')).toHaveCount(1)
        await actionMenuItem(page, 'Delete').click()

        await expect(listNotice(page)).toContainText('“Broken.board.jsonl” was moved to Deleted boards.')
        await expect(listNoticeRestoreButton(page)).toBeFocused()
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Moodboard.board.jsonl'])
        expect(listVaultBinBoardFiles(vault.folder)).toHaveLength(1)

        // Deleted boards lists an unreadable board under its file name without `.board.jsonl`.
        await deletedBoardsButton(page).click()
        await expect(deletedBoardsList(page).getByRole('listitem').nth(0)).toContainText('Broken')
        await deletedBoardRestoreButton(page, 'Broken').click()

        const restoredRow = boardRows(page).nth(0)
        const restoredLink = restoredRow.getByRole('link', { name: 'Broken.board.jsonl', exact: true })
        await expect(restoredLink).toBeVisible()
        await expect(restoredLink).toBeFocused()
        await expect(restoredRow).toContainText('can’t be read')
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Broken.board.jsonl', 'Moodboard.board.jsonl'])
        expect(listVaultBinBoardFiles(vault.folder)).toEqual([])
        expect(errors).toEqual([])
      },
    )
  })

  test('B30, B9, point 8, point 11: restoring a deleted board onto a taken name numbers its file and shows both file names', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves-old', title: 'Sleeves', note: 'Original sleeves', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // Delete Sleeves, then create a new board also named Sleeves.
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listNotice(page)).toContainText('“Sleeves” was moved to Deleted boards.')

        writeSeedBoard(vault.folder, {
          fileName: 'Sleeves.board.jsonl',
          id: 'id-sleeves-new',
          title: 'Sleeves',
          note: 'Replacement sleeves',
          mtimeMs: T_BASE + 20_000,
        })

        await deletedBoardsButton(page).click()
        await deletedBoardRestoreButton(page, 'Sleeves').click()

        const rows = boardRows(page)
        await expect(rows).toHaveCount(3)

        // Restored board is first under `Sleeves 2.board.jsonl` with focus on its link; both "Sleeves" rows show file names (B9).
        const restoredRow = rows.nth(0)
        const restoredLink = restoredRow.getByRole('link', { name: 'Sleeves', exact: true })
        await expect(restoredLink).toHaveAttribute('href', '/b/Sleeves%202')
        await expect(restoredLink).toBeFocused()
        await expect(restoredRow).toContainText('Sleeves 2.board.jsonl')

        const replacementRow = rows.filter({ hasText: 'Sleeves.board.jsonl' })
        await expect(replacementRow).toHaveCount(1)
        await expect(replacementRow.getByRole('link', { name: 'Sleeves', exact: true })).toHaveAttribute('href', '/b/Sleeves')
        await expect(deletedBoardsButton(page)).toHaveCount(0)

        expect(listVaultBoardFiles(vault.folder)).toEqual([
          'Moodboard.board.jsonl',
          'Sleeves 2.board.jsonl',
          'Sleeves.board.jsonl',
        ])
        const restoredDisk = readBoardOnDisk(vault.folder, 'Sleeves 2.board.jsonl')
        expect(restoredDisk.parsed.meta.id).toBe('id-sleeves-old')
        expect(restoredDisk.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Original sleeves')).toBe(true)
        expect(readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl').parsed.meta.id).toBe('id-sleeves-new')
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 5. Foot holds one thing at a time & one thing at a time while waiting (B14, points 3 and 6)
// =================================================================================================

test.describe('foot exclusivity and one thing at a time (B14, points 3 and 6)', () => {
  test('point 6, point 9: the foot holds one thing at a time — delete replaces delete, refusal replaces notice, delete replaces refusal, and kept actions clear the foot', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Studio Vault',
        boards: [
          { fileName: 'Alpha.board.jsonl', id: 'id-alpha', title: 'Alpha', mtimeMs: T_BASE + 40_000 },
          { fileName: 'Beta.board.jsonl', id: 'id-beta', title: 'Beta', mtimeMs: T_BASE + 30_000 },
          { fileName: 'Gamma.board.jsonl', id: 'id-gamma', title: 'Gamma', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Delta.board.jsonl', id: 'id-delta', title: 'Delta', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Epsilon.board.jsonl', id: 'id-epsilon', title: 'Epsilon', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // 1. Delete Alpha -> notice for Alpha.
        await rowActionsButton(page, 'Alpha').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listNotice(page)).toHaveCount(1)
        await expect(listNotice(page)).toContainText('“Alpha” was moved to Deleted boards.')

        // 2. Delete Beta -> replaces Alpha's notice.
        await rowActionsButton(page, 'Beta').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listNotice(page)).toHaveCount(1)
        await expect(listNotice(page)).toContainText('“Beta” was moved to Deleted boards.')
        await expect(listNotice(page)).not.toContainText('Alpha')

        // 3. Remove Gamma on disk and click Duplicate -> refusal alert replaces delete notice.
        fs.unlinkSync(path.join(vault.folder, 'boards', 'Gamma.board.jsonl'))
        await rowActionsButton(page, 'Gamma').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(listNotice(page)).toHaveCount(0)
        await expect(listAlert(page)).toHaveCount(1)
        await expect(listAlert(page)).toHaveText('“Gamma” is no longer in Studio Vault.')

        // 4. Delete Delta -> delete notice replaces refusal alert.
        await rowActionsButton(page, 'Delta').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listAlert(page)).toHaveCount(0)
        await expect(listNotice(page)).toHaveCount(1)
        await expect(listNotice(page)).toContainText('“Delta” was moved to Deleted boards.')

        // 5. Kept Duplicate clears the delete notice.
        await rowActionsButton(page, 'Epsilon').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(boardRows(page).nth(0).getByRole('link', { name: 'Epsilon copy', exact: true })).toBeVisible()
        await expect(listNotice(page)).toHaveCount(0)
        await expect(listAlert(page)).toHaveCount(0)

        // 6. Delete "Epsilon copy", then kept Rename clears the delete notice.
        await rowActionsButton(page, 'Epsilon copy').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listNotice(page)).toContainText('“Epsilon copy” was moved to Deleted boards.')

        await rowActionsButton(page, 'Epsilon').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.type('Epsilon renamed')
        await page.keyboard.press('Enter')
        await expect(boardRows(page).nth(0).getByRole('link', { name: 'Epsilon renamed', exact: true })).toBeVisible()
        await expect(listNotice(page)).toHaveCount(0)
        await expect(listAlert(page)).toHaveCount(0)

        // 7. Refusal alert is cleared by a kept Restore from Deleted boards.
        fs.unlinkSync(path.join(vault.folder, 'boards', 'Epsilon renamed.board.jsonl'))
        await rowActionsButton(page, 'Epsilon renamed').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listAlert(page)).toHaveText('“Epsilon renamed” is no longer in Studio Vault.')

        await deletedBoardsButton(page).click()
        await deletedBoardRestoreButton(page, 'Alpha').click()
        await expect(boardRows(page).nth(0).getByRole('link', { name: 'Alpha', exact: true })).toBeVisible()
        await expect(listAlert(page)).toHaveCount(0)
        await expect(listNotice(page)).toHaveCount(0)

        expect(errors).toEqual([])
      },
    )
  })

  test('B14, point 3, point 4: editing a title or waiting on an action suppresses B14 tab-return reloads until done, and waiting disables every Actions button, Restore button, and rename field', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Archive.board.jsonl', id: 'id-archive', title: 'Archive', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await deleteBoardViaApi(vault, 'Archive.board.jsonl')

        let listRequests = 0
        page.on('request', (req) => {
          if (req.method() === 'GET' && new URL(req.url()).pathname === '/api/boards') listRequests++
        })

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await deletedBoardsButton(page).click()
        await expect(deletedBoardRestoreButton(page, 'Archive')).toBeVisible()

        // Part A: while editing a title, a return to the tab does NOT reload the list; ending the edit loads it.
        const countBeforeEdit = listRequests
        writeSeedBoard(vault.folder, {
          fileName: 'Outside.board.jsonl',
          id: 'id-outside',
          title: 'Outside',
          mtimeMs: T_BASE + 30_000,
        })

        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()

        await dispatchTabReturn(page)
        await expect(renameInput(page)).toBeVisible()
        await expect(boardsList(page).getByRole('link', { name: 'Outside' })).toHaveCount(0)
        expect(listRequests).toBe(countBeforeEdit)

        await page.keyboard.press('Escape')
        await expect(renameInput(page)).toHaveCount(0)
        await expect(boardsList(page).getByRole('link', { name: 'Outside', exact: true })).toBeVisible()
        expect(listRequests).toBeGreaterThan(countBeforeEdit)

        // Part B: delete Moodboard so a foot Restore button also exists alongside Deleted boards' Restore buttons.
        await rowActionsButton(page, 'Moodboard').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listNoticeRestoreButton(page)).toBeVisible()
        await expect(deletedBoardRestoreButton(page, 'Moodboard')).toBeVisible()
        await expect(deletedBoardRestoreButton(page, 'Archive')).toBeVisible()

        // Hold the rename POST answer back with a gate.
        let markRenameHeld!: () => void
        let releaseRename!: () => void
        const renameHeld = new Promise<void>((resolve) => {
          markRenameHeld = resolve
        })
        const renameGate = new Promise<void>((resolve) => {
          releaseRename = resolve
        })
        const renameMatcher = (url: URL) => url.pathname === '/api/boards/Sleeves.board.jsonl/rename'
        await page.route(renameMatcher, async (route) => {
          markRenameHeld()
          await renameGate
          await route.continue()
        })

        try {
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Rename').click()
          await expect(renameInput(page)).toBeFocused()
          const countBeforePost = listRequests
          await page.keyboard.type('Sleeves revised')
          await page.keyboard.press('Enter')
          await renameHeld

          // While waiting: rename field, every Actions button, notice Restore, and every Deleted boards Restore are disabled.
          await expect(renameInput(page)).toBeDisabled()
          await expect(rowActionsButton(page, 'Outside')).toBeDisabled()
          await expect(listNoticeRestoreButton(page)).toBeDisabled()
          await expect(deletedBoardRestoreButton(page, 'Moodboard')).toBeDisabled()
          await expect(deletedBoardRestoreButton(page, 'Archive')).toBeDisabled()

          // Tab return while waiting must NOT send GET /api/boards.
          await dispatchTabReturn(page)
          await expect(renameInput(page)).toBeDisabled()
          expect(listRequests).toBe(countBeforePost)

          // Release the held answer -> rename completes, list reloads, controls re-enable, focus lands on renamed link.
          releaseRename()
          const revisedLink = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves revised', exact: true })
          await expect(revisedLink).toBeVisible()
          await expect(revisedLink).toBeFocused()
          await expect(rowActionsButton(page, 'Outside')).toBeEnabled()
          await expect(deletedBoardRestoreButton(page, 'Moodboard')).toBeEnabled()
          await expect(deletedBoardRestoreButton(page, 'Archive')).toBeEnabled()
          await expect(listNotice(page)).toHaveCount(0)
          expect(listRequests).toBeGreaterThan(countBeforePost)
        } finally {
          releaseRename()
          await page.unroute(renameMatcher)
        }

        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 5b. Focus the person has put somewhere stays there when an answer comes (G1 to G3)
// =================================================================================================

/** Holds back the next request `matches` takes until `release` is called. */
async function holdNextAnswer(page: Page, matches: (url: URL) => boolean) {
  let markHeld!: () => void
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    markHeld = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const handler = async (route: Route) => {
    markHeld()
    await gate
    await route.continue()
  }
  await page.route(matches, handler, { times: 1 })
  return {
    held,
    release,
    stop: async () => {
      release()
      await page.unroute(matches, handler)
    },
  }
}

test.describe('focus the person moved stays when the answer comes (G1 to G3)', () => {
  test('G1: a rename kept by Tab leaves the focus on what Tab reached, the next row’s link, when the answer comes', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        let renameRequests = 0
        page.on('request', (req) => {
          if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/rename')) renameRequests++
        })
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Rename').click()
        await expect(renameInput(page)).toBeFocused()
        await page.keyboard.type('Sleeves revised')
        // The renamed row has no Actions button while its field is open, so Tab reaches the next row's link.
        await page.keyboard.press('Tab')
        const moodLink = boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })
        await expect(moodLink).toBeFocused()

        const renamedLink = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves revised', exact: true })
        await expect(renamedLink).toBeVisible()
        await expect(moodLink).toBeFocused()
        await expect(renamedLink).not.toBeFocused()
        expect(renameRequests).toBe(1)
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Moodboard.board.jsonl', 'Sleeves revised.board.jsonl'])
        expect(errors).toEqual([])
      },
    )
  })

  test('G1, G2: a delete answered while the person waits goes to the notice’s Restore, and one during whose wait they click the search field leaves the focus there', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Archive.board.jsonl', id: 'id-archive', title: 'Archive', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        const deletes = (url: URL) => url.pathname.startsWith('/api/boards/') && url.pathname.endsWith('/delete')

        // Without a click while waiting: the focus goes to the notice's Restore, as always.
        let hold = await holdNextAnswer(page, deletes)
        try {
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Delete').click()
          await hold.held
          hold.release()
          await expect(listNotice(page)).toContainText('“Sleeves” was moved to Deleted boards.')
          await expect(listNoticeRestoreButton(page)).toBeFocused()
        } finally {
          await hold.stop()
        }

        // With a click in the search field while waiting: the focus stays there.
        hold = await holdNextAnswer(page, deletes)
        try {
          await rowActionsButton(page, 'Moodboard').click()
          await actionMenuItem(page, 'Delete').click()
          await hold.held
          await searchBox(page).click()
          await expect(searchBox(page)).toBeFocused()
          hold.release()
          await expect(listNotice(page)).toContainText('“Moodboard” was moved to Deleted boards.')
          await expect(boardsList(page).getByRole('link', { name: 'Moodboard' })).toHaveCount(0)
          await expect(searchBox(page)).toBeFocused()
          await expect(listNoticeRestoreButton(page)).not.toBeFocused()
        } finally {
          await hold.stop()
        }
        expect(listVaultBoardFiles(vault.folder)).toEqual(['Archive.board.jsonl'])
        expect(errors).toEqual([])
      },
    )
  })

  test('G1, G2: a duplicate answered while the person waits goes to the copy’s link, and one during whose wait they click the search field leaves the focus there', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        const duplicates = (url: URL) => url.pathname === '/api/boards/Sleeves.board.jsonl/duplicate'

        let hold = await holdNextAnswer(page, duplicates)
        try {
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Duplicate').click()
          await hold.held
          hold.release()
          const copyLink = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves copy', exact: true })
          await expect(copyLink).toBeVisible()
          await expect(copyLink).toBeFocused()
        } finally {
          await hold.stop()
        }

        hold = await holdNextAnswer(page, duplicates)
        try {
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Duplicate').click()
          await hold.held
          await searchBox(page).click()
          await expect(searchBox(page)).toBeFocused()
          hold.release()
          const copy2Link = boardRows(page).nth(0).getByRole('link', { name: 'Sleeves copy 2', exact: true })
          await expect(copy2Link).toBeVisible()
          await expect(searchBox(page)).toBeFocused()
          await expect(copy2Link).not.toBeFocused()
        } finally {
          await hold.stop()
        }
        expect(errors).toEqual([])
      },
    )
  })

  test('G1, G2: a restore from Deleted boards answered while the person waits goes to the board’s link, and one during whose wait they click the search field leaves the focus there', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Archive.board.jsonl', id: 'id-archive', title: 'Archive', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Drafts.board.jsonl', id: 'id-drafts', title: 'Drafts', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await deleteBoardViaApi(vault, 'Archive.board.jsonl')
        await deleteBoardViaApi(vault, 'Drafts.board.jsonl')
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await deletedBoardsButton(page).click()
        const restores = (url: URL) => url.pathname.startsWith('/api/bin/') && url.pathname.endsWith('/restore')

        let hold = await holdNextAnswer(page, restores)
        try {
          await deletedBoardRestoreButton(page, 'Archive').click()
          await hold.held
          hold.release()
          const archiveLink = boardRows(page).nth(0).getByRole('link', { name: 'Archive', exact: true })
          await expect(archiveLink).toBeVisible()
          await expect(archiveLink).toBeFocused()
        } finally {
          await hold.stop()
        }

        hold = await holdNextAnswer(page, restores)
        try {
          await deletedBoardRestoreButton(page, 'Drafts').click()
          await hold.held
          await searchBox(page).click()
          await expect(searchBox(page)).toBeFocused()
          hold.release()
          const draftsLink = boardRows(page).nth(0).getByRole('link', { name: 'Drafts', exact: true })
          await expect(draftsLink).toBeVisible()
          await expect(searchBox(page)).toBeFocused()
          await expect(draftsLink).not.toBeFocused()
        } finally {
          await hold.stop()
        }
        expect(listVaultBinBoardFiles(vault.folder)).toEqual([])
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 6. Refusals at the foot (B34, B15, point 9)
// =================================================================================================

test.describe('refusals at the foot (B34, B15, point 9)', () => {
  test('B34, point 9 (Windows, real held file): deleting or renaming a held board shows the busy alert, leaves disk untouched, focuses Actions, and succeeds once released', async ({ browser }) => {
    test.skip(process.platform !== 'win32', 'Windows-only: POSIX allows renaming over an open file (rule 17)')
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
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        const sleevesBefore = readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl')
        // Held as another program holds it: Node's own handle (`holdFile`) shares deleting, so Delete would move it.
        let release: (() => Promise<void>) | undefined = await holdFileLikeAnotherProgram(sleevesBefore.filePath)
        try {
          // Real busy refusal on Delete (server retries 2s, then answers 503 busy).
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Delete').click()

          await expect(listAlert(page)).toHaveText(
            'Sleeves.board.jsonl is open in another program. Close it there, then try again.',
            { timeout: 15_000 },
          )
          await expect(listNotice(page)).toHaveCount(0)
          await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
          expect(readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl').bytes.equals(sleevesBefore.bytes)).toBe(true)
          expect(listVaultBinBoardFiles(vault.folder)).toEqual([])

          // Real busy refusal on Rename: closes rename field, keeps original title, returns focus to Actions.
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Rename').click()
          await expect(renameInput(page)).toBeFocused()
          await page.keyboard.type('Held rename')
          await page.keyboard.press('Enter')

          await expect(listAlert(page)).toHaveText(
            'Sleeves.board.jsonl is open in another program. Close it there, then try again.',
            { timeout: 15_000 },
          )
          await expect(renameInput(page)).toHaveCount(0)
          await expect(boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()
          await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
          expect(readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl').bytes.equals(sleevesBefore.bytes)).toBe(true)

          // Release hold -> Delete succeeds and clears the alert.
          await release()
          release = undefined
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Delete').click()
          await expect(listAlert(page)).toHaveCount(0)
          await expect(listNotice(page)).toContainText('“Sleeves” was moved to Deleted boards.')
          expect(listVaultBoardFiles(vault.folder)).toEqual(['Moodboard.board.jsonl'])
        } finally {
          if (release) await release()
        }

        expect(errors).toEqual([])
      },
    )
  })

  test('B34, point 9 (real unwritable folder): duplicating or renaming into an unwritable boards/ shows the permission alert, leaves disk untouched, focuses Actions, and succeeds once writable', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Morning references',
        boards: [{ fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE }],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        const sleevesBefore = readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl')
        const boardsDir = path.join(vault.folder, 'boards')
        let restore: (() => void) | null = makeDirUnwritable(boardsDir)
        try {
          // Real cannot-write (permission) on Duplicate.
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Duplicate').click()

          await expect(listAlert(page)).toHaveText(
            'Yuriful isn’t allowed to write to Morning references/boards. Check the folder’s permissions, then try again.',
            { timeout: 15_000 },
          )
          await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
          expect(listVaultBoardFiles(vault.folder)).toEqual(['Sleeves.board.jsonl'])
          expect(readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl').bytes.equals(sleevesBefore.bytes)).toBe(true)

          // Real cannot-write (permission) on Rename.
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Rename').click()
          await expect(renameInput(page)).toBeFocused()
          await page.keyboard.type('Blocked title')
          await page.keyboard.press('Enter')

          await expect(listAlert(page)).toHaveText(
            'Yuriful isn’t allowed to write to Morning references/boards. Check the folder’s permissions, then try again.',
            { timeout: 15_000 },
          )
          await expect(renameInput(page)).toHaveCount(0)
          await expect(boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()
          await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
          expect(listVaultBoardFiles(vault.folder)).toEqual(['Sleeves.board.jsonl'])

          // Restore write permissions -> Duplicate now succeeds and clears the alert.
          restore()
          restore = null
          await rowActionsButton(page, 'Sleeves').click()
          await actionMenuItem(page, 'Duplicate').click()

          await expect(boardRows(page).nth(0).getByRole('link', { name: 'Sleeves copy', exact: true })).toBeVisible()
          await expect(listAlert(page)).toHaveCount(0)
          expect(listVaultBoardFiles(vault.folder)).toEqual(['Sleeves copy.board.jsonl', 'Sleeves.board.jsonl'])
        } finally {
          restore?.()
        }

        expect(errors).toEqual([])
      },
    )
  })

  test('point 9, point 3 (real deleted, removed, gone-bin, and newer boards): each shows its exact alert, reloads the list, and returns focus to Deleted boards when still there', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Morning references',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 30_000 },
          { fileName: 'Alpha.board.jsonl', id: 'id-alpha', title: 'Alpha', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Beta.board.jsonl', id: 'id-beta', title: 'Beta', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Archive.board.jsonl', id: 'id-archive', title: 'Archive', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        await deleteBoardViaApi(vault, 'Archive.board.jsonl')

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        // 1. Deleted through the API between list load and click -> 410 deleted -> alert & list reloads.
        const sleevesBin = await deleteBoardViaApi(vault, 'Sleeves.board.jsonl')
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(listAlert(page)).toHaveText('“Sleeves” is no longer in Morning references.')
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves' })).toHaveCount(0)

        // 2. Board file removed on disk between load and click -> 409 conflict -> alert & list reloads.
        fs.unlinkSync(path.join(vault.folder, 'boards', 'Alpha.board.jsonl'))
        await rowActionsButton(page, 'Alpha').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listAlert(page)).toHaveText('“Alpha” is no longer in Morning references.')
        await expect(boardsList(page).getByRole('link', { name: 'Alpha' })).toHaveCount(0)

        // 3. Bin entry restored behind the list's back while another deleted board remains -> 409 conflict on restore -> focus on "Deleted boards".
        await deletedBoardsButton(page).click()
        await expect(deletedBoardRestoreButton(page, 'Sleeves')).toBeVisible()
        await expect(deletedBoardRestoreButton(page, 'Archive')).toBeVisible()
        await restoreBoardViaApi(vault, sleevesBin)

        await deletedBoardRestoreButton(page, 'Sleeves').click()
        await expect(listAlert(page)).toHaveText('“Sleeves” is no longer in Deleted boards.')
        await expect(deletedBoardsButton(page)).toBeFocused()
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()
        await expect(deletedBoardRestoreButton(page, 'Sleeves')).toHaveCount(0)
        await expect(deletedBoardRestoreButton(page, 'Archive')).toBeVisible()

        // 4. Board overwritten with a newer-format file between load and click -> 409 newer -> alert & list reloads (Beta now newer with no Actions button).
        writeSeedBoard(vault.folder, { kind: 'newer', fileName: 'Beta.board.jsonl', mtimeMs: T_BASE + 50_000 })
        await rowActionsButton(page, 'Beta').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(listAlert(page)).toHaveText('Beta.board.jsonl was saved by a newer Yuriful.')
        const betaRow = boardRows(page).filter({ hasText: 'Beta.board.jsonl' })
        await expect(betaRow).toContainText('saved by a newer Yuriful')
        await expect(betaRow.getByRole('button')).toHaveCount(0)

        expect(errors).toEqual([])
      },
    )
  })

  test('point 9, B15 (real stopped Yuriful): an action when Yuriful is stopped shows "Can’t reach Yuriful. Reload to try again." at the foot and keeps the rows on screen', { tag: '@vault-process' }, async ({ browser }) => {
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
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        await vault.stop()

        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Duplicate').click()

        await expect(listAlert(page)).toHaveText('Can’t reach Yuriful. Reload to try again.', { timeout: 15_000 })
        // Point 9: "The rows stay as they were."
        await expect(boardRows(page)).toHaveCount(2)
        await expect(boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()
        await expect(newBoardLink(page)).toBeVisible()
        await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()

        // Once Yuriful is running again, reload recovers and actions work.
        await vault.restart()
        await page.reload()
        await waitForListReady(page)
        await expect(listAlert(page)).toHaveCount(0)
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(boardRows(page).nth(0).getByRole('link', { name: 'Sleeves copy', exact: true })).toBeVisible()
        expect(errors).toEqual([])
      },
    )
  })

  test('point 9 (route-intercepted refusals not arrangeable cross-platform): busy (503), cannot-write full (507), cannot-write other (507), unstorable (422), and bad-request (400) show exact alerts and return focus', async ({ browser }) => {
    test.setTimeout(90_000)

    // Route interception with the exact HTTP statuses and JSON bodies from `server/handler.ts` / `vaultApi.ts`,
    // covering refusals that cannot be produced reliably from a real folder on every OS (disk full, EIO,
    // cross-platform held file on delete and restore, unstorable, bad-request).
    await withBoardsVault(
      browser,
      {
        folderName: 'Morning references',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Archive.board.jsonl', id: 'id-archive', title: 'Archive', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        const archiveBin = await deleteBoardViaApi(vault, 'Archive.board.jsonl')

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await deletedBoardsButton(page).click()
        await expect(deletedBoardRestoreButton(page, 'Archive')).toBeVisible()

        // 1. Intercepted 503 busy on Delete (cross-platform counterpart to the Windows holdFile test).
        const deleteUrl = (url: URL) => url.pathname === '/api/boards/Sleeves.board.jsonl/delete'
        await page.route(deleteUrl, (route) =>
          route.fulfill({
            status: 503,
            contentType: 'application/json',
            json: { ok: false, error: 'busy', file: 'Sleeves.board.jsonl' },
          }),
        )
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listAlert(page)).toHaveText(
          'Sleeves.board.jsonl is open in another program. Close it there, then try again.',
        )
        await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
        await page.unroute(deleteUrl)

        // 2. Intercepted 507 cannot-write (full) on Duplicate.
        const dupUrl = (url: URL) => url.pathname === '/api/boards/Sleeves.board.jsonl/duplicate'
        await page.route(dupUrl, (route) =>
          route.fulfill({
            status: 507,
            contentType: 'application/json',
            json: {
              ok: false,
              error: 'cannot-write',
              reason: 'full',
              place: 'Morning references/boards',
              code: 'ENOSPC',
            },
          }),
        )
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(listAlert(page)).toHaveText(
          'The disk holding Morning references is full. Free some space, then try again.',
        )
        await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
        await page.unroute(dupUrl)

        // 3. Intercepted 507 cannot-write (other) on Rename.
        const renameUrl = (url: URL) => url.pathname === '/api/boards/Sleeves.board.jsonl/rename'
        await page.route(renameUrl, (route) =>
          route.fulfill({
            status: 507,
            contentType: 'application/json',
            json: {
              ok: false,
              error: 'cannot-write',
              reason: 'other',
              place: 'Morning references/boards',
              code: 'EIO',
            },
          }),
        )
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Rename').click()
        await page.keyboard.type('Cannot write other')
        await page.keyboard.press('Enter')
        await expect(listAlert(page)).toHaveText('Yuriful couldn’t write to Morning references/boards (EIO).')
        await expect(renameInput(page)).toHaveCount(0)
        await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
        await page.unroute(renameUrl)

        // 4. Intercepted 422 unstorable on Rename.
        await page.route(renameUrl, (route) =>
          route.fulfill({
            status: 422,
            contentType: 'application/json',
            json: { ok: false, error: 'unstorable', detail: 'An image on this board is not in assets.' },
          }),
        )
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Rename').click()
        await page.keyboard.type('Missing image board')
        await page.keyboard.press('Enter')
        // Point 2 of "Settled while the tests…": the answer's own words, as a refused save shows them.
        await expect(listAlert(page)).toHaveText('An image on this board is not in assets.')
        await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
        await page.unroute(renameUrl)

        // 5. Intercepted 400 bad-request on Duplicate.
        await page.route(dupUrl, (route) =>
          route.fulfill({
            status: 400,
            contentType: 'application/json',
            json: { ok: false, error: 'bad-request', detail: 'Not a plain board file name.' },
          }),
        )
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(listAlert(page)).toHaveText('That couldn’t be done.')
        await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
        await page.unroute(dupUrl)

        // 6. Intercepted 503 busy on Restore -> focus returns to "Deleted boards".
        const restoreUrl = (url: URL) => url.pathname === `/api/bin/${encodeURIComponent(archiveBin)}/restore`
        await page.route(restoreUrl, (route) =>
          route.fulfill({
            status: 503,
            contentType: 'application/json',
            json: { ok: false, error: 'busy', file: archiveBin },
          }),
        )
        await deletedBoardRestoreButton(page, 'Archive').click()
        await expect(listAlert(page)).toHaveText(
          `${archiveBin} is open in another program. Close it there, then try again.`,
        )
        await expect(deletedBoardsButton(page)).toBeFocused()
        await page.unroute(restoreUrl)

        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 6b. Each action carries the row's id (the hardening of step 3c-2, K1, K3, K6)
// =================================================================================================

test.describe('each action carries the row’s id (K1, K3, K6)', () => {
  /** The JSON bodies of the rename, duplicate and delete requests the page sends, in order. */
  function recordActionBodies(page: Page): Array<{ action: string; body: unknown }> {
    const sent: Array<{ action: string; body: unknown }> = []
    page.on('request', (req) => {
      const m = /^\/api\/boards\/[^/]+\/(rename|duplicate|delete)$/.exec(new URL(req.url()).pathname)
      if (req.method() === 'POST' && m) sent.push({ action: m[1]!, body: req.postDataJSON() as unknown })
    })
    return sent
  }

  test('K3, K6: a row whose file another board has taken since the list loaded refuses Delete, Rename and Duplicate with the sentence, reloads the rows, and leaves the other board untouched; the ordinary path then works', async ({ browser }) => {
    test.setTimeout(120_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Morning references',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 50_000 },
          { fileName: 'Archive.board.jsonl', id: 'id-archive', title: 'Archive', mtimeMs: T_BASE + 40_000 },
          { fileName: 'Covers.board.jsonl', id: 'id-covers', title: 'Covers', mtimeMs: T_BASE + 30_000 },
          { fileName: 'Drafts.board.jsonl', id: 'id-drafts', title: 'Drafts', mtimeMs: T_BASE + 20_000 },
          { fileName: 'Posters.board.jsonl', id: 'id-posters', title: 'Posters', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Liner notes.board.jsonl', id: 'id-liner', title: 'Liner notes', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        const sent = recordActionBodies(page)
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await expect(boardRows(page)).toHaveCount(6)

        /**
         * Behind the open list, through the API: the board `name` is renamed to "<name> old", and the board
         * `taker` is renamed to `name`, so that it takes `<name>.board.jsonl`. The row still shows `name`.
         */
        const takeName = async (name: string, takerFile: string, takerId: string) => {
          expect(await renameBoardViaApi(vault, `${name}.board.jsonl`, `${name} old`)).toBe(`${name} old.board.jsonl`)
          expect(await renameBoardViaApi(vault, takerFile, name)).toBe(`${name}.board.jsonl`)
          expect(readBoardOnDisk(vault.folder, `${name}.board.jsonl`).parsed.meta.id).toBe(takerId)
          return readBoardOnDisk(vault.folder, `${name}.board.jsonl`).bytes
        }
        const binBefore = listVaultBinBoardFiles(vault.folder)

        // 1. Delete on the stale "Sleeves" row, whose file Archive now holds.
        const sleevesBytes = await takeName('Sleeves', 'Archive.board.jsonl', 'id-archive')
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listAlert(page)).toHaveText('“Sleeves” is a different board now. Nothing was changed.')
        await expect(listNotice(page)).toHaveCount(0)
        // The rows as the folder holds them now: "Sleeves old" is listed, "Archive" is not, and the focus is on the Actions of the row of that file.
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves old', exact: true })).toBeVisible()
        await expect(boardsList(page).getByRole('link', { name: 'Archive', exact: true })).toHaveCount(0)
        await expect(rowActionsButton(page, 'Sleeves')).toBeFocused()
        expect(readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl').bytes.equals(sleevesBytes)).toBe(true)
        expect(listVaultBinBoardFiles(vault.folder)).toEqual(binBefore)
        expect(sent.at(-1)).toEqual({ action: 'delete', body: { id: 'id-sleeves' } })

        // 2. Rename on the stale "Covers" row, whose file Drafts now holds: the field closes.
        const coversBytes = await takeName('Covers', 'Drafts.board.jsonl', 'id-drafts')
        await rowActionsButton(page, 'Covers').click()
        await actionMenuItem(page, 'Rename').click()
        await page.keyboard.type('Covers from a stale row')
        await page.keyboard.press('Enter')
        await expect(listAlert(page)).toHaveText('“Covers” is a different board now. Nothing was changed.')
        await expect(renameInput(page)).toHaveCount(0)
        await expect(boardsList(page).getByRole('link', { name: 'Covers old', exact: true })).toBeVisible()
        await expect(boardsList(page).getByRole('link', { name: 'Drafts', exact: true })).toHaveCount(0)
        await expect(rowActionsButton(page, 'Covers')).toBeFocused()
        expect(readBoardOnDisk(vault.folder, 'Covers.board.jsonl').bytes.equals(coversBytes)).toBe(true)
        expect(listVaultBoardFiles(vault.folder)).not.toContain('Covers from a stale row.board.jsonl')
        expect(sent.at(-1)).toEqual({ action: 'rename', body: { id: 'id-covers', title: 'Covers from a stale row' } })

        // 3. Duplicate on the stale "Posters" row, whose file Liner notes now holds.
        const postersBytes = await takeName('Posters', 'Liner notes.board.jsonl', 'id-liner')
        await rowActionsButton(page, 'Posters').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(listAlert(page)).toHaveText('“Posters” is a different board now. Nothing was changed.')
        await expect(boardsList(page).getByRole('link', { name: 'Posters old', exact: true })).toBeVisible()
        await expect(boardsList(page).getByRole('link', { name: 'Liner notes', exact: true })).toHaveCount(0)
        await expect(rowActionsButton(page, 'Posters')).toBeFocused()
        expect(readBoardOnDisk(vault.folder, 'Posters.board.jsonl').bytes.equals(postersBytes)).toBe(true)
        expect(listVaultBoardFiles(vault.folder)).not.toContain('Posters copy.board.jsonl')
        expect(sent.at(-1)).toEqual({ action: 'duplicate', body: { id: 'id-posters' } })

        // The ordinary path, now that the rows are true: each action goes to the board its row shows.
        await rowActionsButton(page, 'Posters').click()
        await actionMenuItem(page, 'Duplicate').click()
        await expect(boardsList(page).getByRole('link', { name: 'Posters copy', exact: true })).toBeFocused()
        await expect(listAlert(page)).toHaveCount(0)
        expect(sent.at(-1)).toEqual({ action: 'duplicate', body: { id: 'id-liner' } })

        await rowActionsButton(page, 'Covers').click()
        await actionMenuItem(page, 'Rename').click()
        await page.keyboard.type('Covers kept')
        await page.keyboard.press('Enter')
        await expect(boardsList(page).getByRole('link', { name: 'Covers kept', exact: true })).toBeFocused()
        expect(readBoardOnDisk(vault.folder, 'Covers kept.board.jsonl').parsed.meta.id).toBe('id-drafts')
        expect(sent.at(-1)).toEqual({ action: 'rename', body: { id: 'id-drafts', title: 'Covers kept' } })

        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listNotice(page)).toContainText('“Sleeves” was moved to Deleted boards.')
        const binned = listVaultBinBoardFiles(vault.folder).filter((f) => !binBefore.includes(f))
        expect(binned).toHaveLength(1)
        expect(readBinBoardOnDisk(vault.folder, binned[0]!).parsed.meta.id).toBe('id-archive')
        expect(readBoardOnDisk(vault.folder, 'Sleeves old.board.jsonl').parsed.meta.id).toBe('id-sleeves')
        expect(sent.at(-1)).toEqual({ action: 'delete', body: { id: 'id-archive' } })

        expect(errors).toEqual([])
      },
    )
  })

  test('K1, K4: a busy row’s Delete and an unreadable row’s Delete send a null id and still go through', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Morning references',
        boards: [
          { fileName: 'Held.board.jsonl', id: 'id-held', title: 'Held', mtimeMs: T_BASE + 20_000 },
          { kind: 'unreadable', fileName: 'Broken.board.jsonl', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        // While the page loads, "Held" is held by another program as the list reads it (a busy row has no id); it is let go before Delete. On every system.
        let held = true
        await page.route(
          (url) => url.pathname === '/api/boards',
          async (route) => {
            const response = await route.fetch()
            const list = (await response.json()) as BoardList
            const boards = held ? list.boards.map((r) => (r.file === 'Held.board.jsonl' ? { ...r, id: null, title: null, state: 'busy' as const } : r)) : list.boards
            await route.fulfill({ response, json: { ...list, boards } })
          },
        )
        const sent = recordActionBodies(page)
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)

        await expect(rowActionsButton(page, 'Held.board.jsonl')).toBeVisible()
        held = false
        await rowActionsButton(page, 'Held.board.jsonl').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listNotice(page)).toContainText('“Held.board.jsonl” was moved to Deleted boards.')
        expect(sent.at(-1)).toEqual({ action: 'delete', body: { id: null } })

        await rowActionsButton(page, 'Broken.board.jsonl').click()
        await actionMenuItem(page, 'Delete').click()
        await expect(listNotice(page)).toContainText('“Broken.board.jsonl” was moved to Deleted boards.')
        expect(sent.at(-1)).toEqual({ action: 'delete', body: { id: null } })

        expect(listVaultBoardFiles(vault.folder).filter((f) => !isOtherBoardFile(f))).toEqual(['Sleeves.board.jsonl'])
        const bin = listVaultBinBoardFiles(vault.folder)
        expect(bin.filter((f) => f.endsWith(' Held.board.jsonl'))).toHaveLength(1)
        expect(bin.filter((f) => f.endsWith(' Broken.board.jsonl'))).toHaveLength(1)
        expect(errors).toEqual([])
      },
    )
  })

  test('K6: a rename kept by following another row’s link carries the row’s id and still arrives', { tag: '@smoke' }, async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Morning references',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_BASE + 10_000 },
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, page, errors }) => {
        const sent = recordActionBodies(page)
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await rowActionsButton(page, 'Sleeves').click()
        await actionMenuItem(page, 'Rename').click()
        await page.keyboard.type('Sleeves as I left')
        // The click leaves the field (which keeps) and opens Moodboard: the page goes as the rename is sent.
        await boardsList(page).getByRole('link', { name: 'Moodboard', exact: true }).click()
        await expect(page).toHaveURL(/\/b\/Moodboard$/)
        await waitForBoardReady(page, 'Moodboard')
        await expect.poll(() => listVaultBoardFiles(vault.folder).filter((f) => !isOtherBoardFile(f))).toEqual(['Moodboard.board.jsonl', 'Sleeves as I left.board.jsonl'])
        expect(readBoardOnDisk(vault.folder, 'Sleeves as I left.board.jsonl').parsed.meta.id).toBe('id-sleeves')
        expect(sent).toEqual([{ action: 'rename', body: { id: 'id-sleeves', title: 'Sleeves as I left' } }])
        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 7. Two tabs and B32's "board list" link (B23, B32, B36, points 10 and 11)
// =================================================================================================

test.describe('two tabs and B32 board list link (B23, B32, B36, points 10 and 11)', () => {
  test('B23, rule 34, point 11: board renamed in the list while open in another tab with an edit waiting refuses that tab’s save as changed in another tab, and Reload opens it under its new name', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Saved note', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, context, page: boardTab, errors }) => {
        await boardTab.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(boardTab, 'Moodboard')
        await waitVaultSaved(boardTab, vault.folderName)

        // Hold boardTab's next save so its edit is literally waiting when the list renames the board.
        let markSaveHeld!: () => void
        let releaseSave!: () => void
        const saveHeld = new Promise<void>((resolve) => {
          markSaveHeld = resolve
        })
        const saveGate = new Promise<void>((resolve) => {
          releaseSave = resolve
        })
        const saveMatcher = (url: URL) => url.pathname.startsWith('/api/boards/') && url.pathname.endsWith('/save')
        await boardTab.route(saveMatcher, async (route) => {
          markSaveHeld()
          await saveGate
          await route.continue()
        })

        const listTab = await context.newPage()
        listTab.on('pageerror', (e) => errors.push(e.message))
        try {
          await addNoteOnCanvas(boardTab, 'Waiting tab edit', 260, 260)
          await saveHeld

          await listTab.goto(`${vault.url}/boards`)
          await waitForListReady(listTab)
          await rowActionsButton(listTab, 'Moodboard').click()
          await actionMenuItem(listTab, 'Rename').click()
          await expect(renameInput(listTab)).toBeFocused()
          await listTab.keyboard.type('Album: rev 2?')
          await listTab.keyboard.press('Enter')
          await expect(boardRows(listTab).nth(0).getByRole('link', { name: 'Album: rev 2?', exact: true })).toBeVisible()

          // Release boardTab's waiting save -> server refuses as changed in another tab (rule 34, B23).
          releaseSave()
          await boardTab.bringToFront()
          await expect(readonlyBanner(boardTab)).toBeVisible({ timeout: 15_000 })
          await expect(readonlyBanner(boardTab)).toContainText('Read-only')
          await expect(readonlyBanner(boardTab)).toContainText(OTHER_TAB_CONFLICT_MESSAGE)
          await expect(readonlyBanner(boardTab)).not.toContainText('outside Yuriful')
          await expect(headerSaveStatus(boardTab)).toContainText('Not saving')

          // Disk holds the renamed board without boardTab's unsaved edit.
          const onDisk = readBoardOnDisk(vault.folder, 'Album rev 2.board.jsonl')
          expect(onDisk.parsed.board.title).toBe('Album: rev 2?')
          expect(onDisk.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Waiting tab edit')).toBe(false)

          // Reload in boardTab follows the board by id to its new address and title.
          await readonlyBanner(boardTab).getByRole('button', { name: 'Reload', exact: true }).click()
          await expect(boardTab).toHaveURL(`${vault.url}/b/Album%20rev%202`)
          await waitForBoardReady(boardTab, 'Album: rev 2?')
          await expect(readonlyBanner(boardTab)).toHaveCount(0)
          await expect(boardTab.locator('.scene-layer')).toContainText('Saved note')
          await expect(boardTab.locator('.scene-layer')).not.toContainText('Waiting tab edit')
        } finally {
          releaseSave()
          await boardTab.unroute(saveMatcher)
        }

        expect(errors).toEqual([])
      },
    )
  })

  test('B32, point 10, point 11: deleting an open board from the list turns the other tab read-only with B32’s exact sentence and a "board list" link to /boards that leaves with no warning', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Saved before delete', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, context, page: boardTab, errors }) => {
        await boardTab.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(boardTab, 'Sleeves')
        await waitVaultSaved(boardTab, vault.folderName)

        const listTab = await context.newPage()
        listTab.on('pageerror', (e) => errors.push(e.message))
        await listTab.goto(`${vault.url}/boards`)
        await waitForListReady(listTab)
        await rowActionsButton(listTab, 'Sleeves').click()
        await actionMenuItem(listTab, 'Delete').click()
        await expect(listNotice(listTab)).toContainText('“Sleeves” was moved to Deleted boards.')

        // Next edit in boardTab is refused (410 deleted) and turns the tab read-only with B32's sentence and link.
        await boardTab.bringToFront()
        await addNoteOnCanvas(boardTab, 'Edit after delete', 260, 260)

        await expect(readonlyBanner(boardTab)).toBeVisible({ timeout: 15_000 })
        await expect(readonlyBanner(boardTab)).toContainText('Read-only')
        await expect(readonlyBanner(boardTab)).toContainText(BOARD_DELETED_MESSAGE)
        await expect(headerSaveStatus(boardTab)).toContainText('Not saving')

        const link = readonlyBoardListLink(boardTab)
        await expect(link).toBeVisible()
        await expect(link).toHaveAttribute('href', '/boards')

        // Nothing written back to boards/, and the bin copy does not contain the edit made after delete.
        expect(listVaultBoardFiles(vault.folder)).toEqual([])
        const binFiles = listVaultBinBoardFiles(vault.folder)
        expect(binFiles).toHaveLength(1)
        const binBoard = readBinBoardOnDisk(vault.folder, binFiles[0]!)
        expect(binBoard.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Saved before delete')).toBe(true)
        expect(binBoard.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Edit after delete')).toBe(false)

        // Following the "board list" link opens /boards cleanly with no browser leave warning.
        let sawBeforeUnload = false
        boardTab.on('dialog', (d) => {
          if (d.type() === 'beforeunload') sawBeforeUnload = true
          void d.accept()
        })
        await link.click()
        await expect(boardTab).toHaveURL(`${vault.url}/boards`)
        await waitForListReady(boardTab)
        expect(sawBeforeUnload).toBe(false)
        await expect(deletedBoardsButton(boardTab)).toBeVisible()
        expect(errors).toEqual([])
      },
    )
  })

  test('B32, B5, B30, point 11: reloading a tab whose board was deleted shows B5, and after Restore in the list reloading it again opens the board without the unsaved edit', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Original note', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, context, page: boardTab, errors }) => {
        await boardTab.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(boardTab, 'Sleeves')
        await waitVaultSaved(boardTab, vault.folderName)

        const listTab = await context.newPage()
        listTab.on('pageerror', (e) => errors.push(e.message))
        await listTab.goto(`${vault.url}/boards`)
        await waitForListReady(listTab)
        await rowActionsButton(listTab, 'Sleeves').click()
        await actionMenuItem(listTab, 'Delete').click()
        await expect(listNotice(listTab)).toContainText('“Sleeves” was moved to Deleted boards.')

        // Edit in boardTab -> read-only with B32.
        await boardTab.bringToFront()
        await addNoteOnCanvas(boardTab, 'Unsaved after delete', 260, 260)
        await expect(readonlyBanner(boardTab)).toContainText(BOARD_DELETED_MESSAGE, { timeout: 15_000 })

        // Reload while deleted -> B5 on /b/Sleeves.
        await boardTab.reload()
        await waitForListReady(boardTab)
        await expect(boardTab).toHaveURL(`${vault.url}/b/Sleeves`)
        await expect(boardTab.getByText('There is no board named “Sleeves” in Yuriful.', { exact: true })).toBeVisible()

        // Restore in the list tab.
        await listTab.bringToFront()
        await listNoticeRestoreButton(listTab).click()
        await expect(boardRows(listTab).nth(0).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()

        // Reload boardTab at /b/Sleeves -> opens the restored board editable, without the unsaved edit.
        await boardTab.bringToFront()
        await boardTab.reload()
        await expect(boardTab).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(boardTab, 'Sleeves')
        await expect(readonlyBanner(boardTab)).toHaveCount(0)
        await expect(boardTab.locator('.scene-layer')).toContainText('Original note')
        await expect(boardTab.locator('.scene-layer')).not.toContainText('Unsaved after delete')
        expect(errors).toEqual([])
      },
    )
  })

  test('B36, point 11: duplicating a board while the original has an edit waiting in another tab does not include that waiting edit in the copy', async ({ browser }) => {
    test.setTimeout(90_000)

    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Saved note', mtimeMs: T_BASE },
        ],
      },
      async ({ vault, context, page: boardTab, errors }) => {
        await boardTab.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(boardTab, 'Sleeves')
        await waitVaultSaved(boardTab, vault.folderName)

        let markSaveHeld!: () => void
        let releaseSave!: () => void
        const saveHeld = new Promise<void>((resolve) => {
          markSaveHeld = resolve
        })
        const saveGate = new Promise<void>((resolve) => {
          releaseSave = resolve
        })
        const saveMatcher = (url: URL) => url.pathname.startsWith('/api/boards/') && url.pathname.endsWith('/save')
        await boardTab.route(saveMatcher, async (route) => {
          markSaveHeld()
          await saveGate
          await route.continue()
        })

        const listTab = await context.newPage()
        listTab.on('pageerror', (e) => errors.push(e.message))
        try {
          // Make an edit in boardTab and hold its save so it is waiting when listTab duplicates.
          await addNoteOnCanvas(boardTab, 'Waiting edit not in copy', 260, 260)
          await saveHeld

          await listTab.goto(`${vault.url}/boards`)
          await waitForListReady(listTab)
          await rowActionsButton(listTab, 'Sleeves').click()
          await actionMenuItem(listTab, 'Duplicate').click()

          const copyLink = boardRows(listTab).nth(0).getByRole('link', { name: 'Sleeves copy', exact: true })
          await expect(copyLink).toBeVisible()
          await expect(copyLink).toBeFocused()

          // Disk check: copy holds only the saved note, not the waiting edit.
          const copyDisk = readBoardOnDisk(vault.folder, 'Sleeves copy.board.jsonl')
          expect(copyDisk.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Saved note')).toBe(true)
          expect(
            copyDisk.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Waiting edit not in copy'),
          ).toBe(false)

          // Release boardTab's save so original persists its waiting edit; opening the copy still has only the saved note.
          releaseSave()
          await boardTab.bringToFront()
          await waitVaultSaved(boardTab, vault.folderName)
          const origDisk = readBoardOnDisk(vault.folder, 'Sleeves.board.jsonl')
          expect(
            origDisk.parsed.board.objects.some((o) => o.type === 'text' && o.text === 'Waiting edit not in copy'),
          ).toBe(true)

          await listTab.bringToFront()
          await copyLink.click()
          await expect(listTab).toHaveURL(`${vault.url}/b/Sleeves%20copy`)
          await waitForBoardReady(listTab, 'Sleeves copy')
          await expect(listTab.locator('.scene-layer')).toContainText('Saved note')
          await expect(listTab.locator('.scene-layer')).not.toContainText('Waiting edit not in copy')
        } finally {
          releaseSave()
          await boardTab.unroute(saveMatcher)
        }

        expect(errors).toEqual([])
      },
    )
  })
})

// =================================================================================================
// 8. Without a folder (point 12)
// =================================================================================================

test.describe('without a folder (point 12)', () => {
  test('point 12: plain development server has no list, no Actions buttons, and no Deleted boards', { tag: '@base-only' }, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    await page.goto('/')
    await waitForBoardReady(page)
    await retitleBoardInPage(page, 'Browser only')
    await addNoteOnCanvas(page, 'Kept in browser')
    await waitSaved(page)

    await page.goto('/boards')
    await waitForBoardReady(page, 'Browser only')
    await expect(titleInput(page)).toHaveValue('Browser only')
    await expect(boardsHeading(page)).toHaveCount(0)
    await expect(boardsList(page)).toHaveCount(0)
    await expect(deletedBoardsButton(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Actions for / })).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
