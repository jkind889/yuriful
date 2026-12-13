/**
 * Slice 3c-1 ("seeing and opening boards", docs/agent-canvas-slice-3-plan.md):
 * real-browser tests of board addresses, landing, last board, /new, missing & unknown addresses,
 * reload following by id, in-place address updates on retitle, full-page load on switch, and tab
 * titles (rules B1 to B7, B20, and points 2 to 6).
 *
 * Every test runs against a separate vault server on its own temporary folder and free port,
 * and filters the recording's two other boards via `ownBoardsOnly` so every test holds in all three
 * recording shapes.
 */
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { APP_READY_MS, AUTOSAVE_QUIET_MS, imageFile, seedRaw } from './helpers.ts'
import { completeBoard, openBlankAt, writeRawCopiedMark } from './firstCopyHelpers.ts'
import { headerSaveStatus, listVaultBoardFiles, waitVaultSaved } from './vaultProcess.ts'
import {
  addNoteOnCanvas,
  boardsHeading,
  boardsList,
  deleteBoardViaApi,
  fetchVaultKey,
  getPageMarker,
  lastBoardStorageKey,
  newBoardLink,
  newVaultContext,
  openBeforeSentinel,
  renameBoardViaApi,
  retitleBoardInPage,
  setPageMarker,
  startBoardsVault,
  tabBoardStorageKey,
  titleInput,
  waitForBoardReady,
  waitForListReady,
  withBoardsVault,
  writeSeedBoard,
} from './boardPages.ts'

const T_OLDER = new Date(2026, 11, 5, 10, 0, 0, 0).getTime()
const T_NEWER = new Date(2026, 11, 6, 14, 0, 0, 0).getTime()

test.describe('board addresses (B1 to B7, B20, points 2 to 6)', () => {
  test('B1, point 8: /b/<name>, /boards, /new, and / each load the app, including encoded spaces and dots', { tag: '@vault-process' }, async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Mood note', mtimeMs: T_OLDER },
          { fileName: 'Tour posters.board.jsonl', id: 'id-tour', title: 'Tour posters', note: 'Poster note', mtimeMs: T_NEWER },
          { fileName: 'v1.2.board.jsonl', id: 'id-dot', title: 'v1.2', note: 'Dot note', mtimeMs: T_OLDER - 60_000 },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)

        await page.goto(`${vault.url}/b/Tour%20posters`)
        await waitForBoardReady(page, 'Tour posters')
        await expect(page).toHaveURL(`${vault.url}/b/Tour%20posters`)

        // Board name containing a dot must still load the app's page rather than 404.
        await page.goto(`${vault.url}/b/v1.2`)
        await waitForBoardReady(page, 'v1.2')
        await expect(page).toHaveURL(`${vault.url}/b/v1.2`)

        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await expect(boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()

        await page.goto(`${vault.url}/new`)
        await waitForBoardReady(page, 'Untitled board')
        await expect(page).toHaveURL(`${vault.url}/new`)

        // Plain / loads the app (and lands on the last board opened in this context, v1.2).
        await page.goto(`${vault.url}/`)
        await expect(page).toHaveURL(`${vault.url}/b/v1.2`)
        await waitForBoardReady(page, 'v1.2')

        expect(errors).toEqual([])
      },
    )
  })

  // ---- Worked example table: "Where an address takes you" (each row as one test) ---------------

  test('B2 (table row 1): / with Moodboard and Sleeves lands on last board /b/Sleeves and replaces history', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Mood note', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Sleeve note', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, context, page, errors }) => {
        // Open Sleeves once in this context so it becomes this browser's last board.
        await page.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')

        // In a new tab of the same context, visit a sentinel first so Back proves `/` was replaced.
        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        const beforeUrl = await openBeforeSentinel(tab2, vault.url)
        await tab2.goto(`${vault.url}/`)
        await expect(tab2).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(tab2, 'Sleeves')

        await tab2.goBack()
        await expect(tab2).toHaveURL(beforeUrl)
        expect(errors).toEqual([])
      },
    )
  })

  test('B2 (table row 2): / with Moodboard and Sleeves and no last board lands on /boards and replaces history', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, page, errors }) => {
        const beforeUrl = await openBeforeSentinel(page, vault.url)
        await page.goto(`${vault.url}/`)
        await expect(page).toHaveURL(`${vault.url}/boards`)
        await waitForListReady(page)
        await expect(boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()

        await page.goBack()
        await expect(page).toHaveURL(beforeUrl)
        expect(errors).toEqual([])
      },
    )
  })

  test('B2 (table row 3): / when this browser’s last board has since been deleted lands on /boards and replaces history', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_NEWER },
          { fileName: 'Old board.board.jsonl', id: 'id-old', title: 'Old board', mtimeMs: T_OLDER - 60_000 },
        ],
      },
      async ({ vault, context, page, errors }) => {
        // Open Old board so this browser remembers its id, then delete it into the bin.
        await page.goto(`${vault.url}/b/Old%20board`)
        await waitForBoardReady(page, 'Old board')
        await deleteBoardViaApi(vault, 'Old board.board.jsonl')

        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        const beforeUrl = await openBeforeSentinel(tab2, vault.url)
        await tab2.goto(`${vault.url}/`)
        await expect(tab2).toHaveURL(`${vault.url}/boards`)
        await waitForListReady(tab2)
        await expect(boardsList(tab2).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()
        await expect(boardsList(tab2).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()
        await expect(boardsList(tab2).getByRole('link', { name: 'Old board' })).toHaveCount(0)

        await tab2.goBack()
        await expect(tab2).toHaveURL(beforeUrl)
        expect(errors).toEqual([])
      },
    )
  })

  test('B2 (table row 4): / in a folder holding no boards lands on /new with an empty Untitled board and replaces history', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      const beforeUrl = await openBeforeSentinel(page, vault.url)
      await page.goto(`${vault.url}/`)
      await expect(page).toHaveURL(`${vault.url}/new`)
      await waitForBoardReady(page, 'Untitled board')
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      await page.goBack()
      await expect(page).toHaveURL(beforeUrl)
      expect(errors).toEqual([])
    })
  })

  test('B2 (table row 5): opening /b/Sleeves while Moodboard was last shows Sleeves and updates the last board to Sleeves', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, context, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')

        await page.goto(`${vault.url}/b/Sleeves`)
        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')

        // Opening / in a new tab now lands on Sleeves.
        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        await tab2.goto(`${vault.url}/`)
        await expect(tab2).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(tab2, 'Sleeves')
        expect(errors).toEqual([])
      },
    )
  })

  test('B2 (table row 6), B5, point 3: a typo /b/Sleves shows the list with the missing-board sentence, keeps the URL, and creates no file', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        const filesBefore = listVaultBoardFiles(vault.folder)

        await page.goto(`${vault.url}/b/Sleves`)
        await waitForListReady(page)
        await expect(page.getByText('There is no board named “Sleves” in Yuriful.', { exact: true })).toBeVisible()
        await expect(page).toHaveURL(`${vault.url}/b/Sleves`)
        await expect(page).toHaveTitle('Boards · yuriful')
        await expect(boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()
        await expect(boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()
        expect(listVaultBoardFiles(vault.folder)).toEqual(filesBefore)
        expect(errors).toEqual([])
      },
    )
  })

  test('B2 (table row 7), B5, point 3: an old bookmark /b/Moodboard opened in a new tab after a rename shows B5 with the list and creates no file', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, context, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        await retitleBoardInPage(page, 'Album: rev 2?')
        await waitVaultSaved(page, vault.folderName)
        await expect(page).toHaveURL(`${vault.url}/b/Album%20rev%202`)
        const filesAfterRename = listVaultBoardFiles(vault.folder)

        // A new tab does not remember Moodboard's id, so the old bookmark lands on B5.
        const bookmarkTab = await context.newPage()
        bookmarkTab.on('pageerror', (e) => errors.push(e.message))
        await bookmarkTab.goto(`${vault.url}/b/Moodboard`)
        await waitForListReady(bookmarkTab)
        await expect(bookmarkTab.getByText('There is no board named “Moodboard” in Yuriful.', { exact: true })).toBeVisible()
        await expect(bookmarkTab).toHaveURL(`${vault.url}/b/Moodboard`)
        await expect(bookmarkTab).toHaveTitle('Boards · yuriful')
        await expect(boardsList(bookmarkTab).getByRole('link', { name: 'Album: rev 2?', exact: true })).toBeVisible()
        expect(listVaultBoardFiles(vault.folder)).toEqual(filesAfterRename)
        expect(fs.existsSync(path.join(vault.folder, 'boards', 'Moodboard.board.jsonl'))).toBe(false)
        expect(errors).toEqual([])
      },
    )
  })

  test('B2 (table row 8), B4, point 4, point 6: /new focuses and selects Untitled board, writes nothing until first edit, then saves to /b/Tour%20posters in place without reload', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER }],
      },
      async ({ vault, page, errors }) => {
        const key = await fetchVaultKey(vault)
        const filesBefore = listVaultBoardFiles(vault.folder)

        await page.goto(`${vault.url}/new`)
        await waitForBoardReady(page, 'Untitled board')
        await expect(page).toHaveURL(`${vault.url}/new`)
        await expect(headerSaveStatus(page)).toContainText('Not saved yet')

        // Name field is focused with "Untitled board" selected and ready to type over.
        const field = titleInput(page)
        await expect(field).toBeFocused()
        await expect
          .poll(() =>
            field.evaluate((el) => {
              const input = el as HTMLInputElement
              return { start: input.selectionStart, end: input.selectionEnd, value: input.value }
            }),
          )
          .toEqual({ start: 0, end: 'Untitled board'.length, value: 'Untitled board' })

        // Nothing is written in boards/ for /new until the first edit.
        await page.waitForTimeout(AUTOSAVE_QUIET_MS)
        expect(listVaultBoardFiles(vault.folder)).toEqual(filesBefore)

        // Set a marker on window to verify the first save changes the address in place without a reload.
        await setPageMarker(page, 'stay-on-new-board')

        // Type directly into the already-focused, already-selected title field and add a photo.
        await page.keyboard.type('Tour posters')
        await page.keyboard.press('Enter')
        await page.getByTestId('image-input').setInputFiles(imageFile('poster.png', 160, 120, 0))
        await waitVaultSaved(page, vault.folderName)

        await expect(page).toHaveURL(`${vault.url}/b/Tour%20posters`)
        expect(await getPageMarker(page)).toBe('stay-on-new-board')
        expect(fs.existsSync(path.join(vault.folder, 'boards', 'Tour posters.board.jsonl'))).toBe(true)

        // Point 4: both last board (localStorage) and tab board (sessionStorage) are recorded on first save.
        const savedLast = await page.evaluate((k) => localStorage.getItem(k), lastBoardStorageKey(key))
        expect(typeof savedLast).toBe('string')
        expect(savedLast!.length).toBeGreaterThan(0)
        const savedTab = await page.evaluate((k) => sessionStorage.getItem(k), tabBoardStorageKey(key))
        expect(savedTab).not.toBeNull()
        expect(JSON.parse(savedTab!)).toEqual({ id: savedLast, file: 'Tour posters.board.jsonl' })

        expect(errors).toEqual([])
      },
    )
  })

  // ---- B3: last board remembered by id, and localStorage refusal --------------------------------

  test('B3, point 4: last board is stored by id under yuriful.last.v1.<vault key> and survives an in-page retitle', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Vinyl sleeves', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, context, page, errors }) => {
        const key = await fetchVaultKey(vault)

        await page.goto(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')

        await expect
          .poll(() => page.evaluate((k) => localStorage.getItem(k), lastBoardStorageKey(key)))
          .toBe('id-sleeves')

        // Retitle Sleeves in the page: the file follows (B20), and the stored last value remains the board's id.
        await retitleBoardInPage(page, 'Vinyl sleeves')
        await waitVaultSaved(page, vault.folderName)
        await expect(page).toHaveURL(`${vault.url}/b/Vinyl%20sleeves`)
        expect(await page.evaluate((k) => localStorage.getItem(k), lastBoardStorageKey(key))).toBe('id-sleeves')

        // Opening / in a new tab of the same context follows the id to the new address.
        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        await tab2.goto(`${vault.url}/`)
        await expect(tab2).toHaveURL(`${vault.url}/b/Vinyl%20sleeves`)
        await waitForBoardReady(tab2, 'Vinyl sleeves')
        expect(errors).toEqual([])
      },
    )
  })

  test('B3, point 4, M1: a rename in an older tab does not change the board / opens; / opens the board opened last, and the renamed tab reloads onto its own board', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Margins.board.jsonl', id: 'id-margins', title: 'Margins', note: 'Margin note', mtimeMs: T_OLDER },
          { fileName: 'Record jackets.board.jsonl', id: 'id-jackets', title: 'Record jackets', note: 'Jacket note', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, context, page, errors }) => {
        const key = await fetchVaultKey(vault)
        await page.goto(`${vault.url}/b/Margins`)
        await waitForBoardReady(page, 'Margins')

        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        await tab2.goto(`${vault.url}/b/Record%20jackets`)
        await waitForBoardReady(tab2, 'Record jackets')
        await expect.poll(() => tab2.evaluate((k) => localStorage.getItem(k), lastBoardStorageKey(key))).toBe('id-jackets')

        // Back in the first tab, the board is retitled: its address follows (B20), the board opened last does not.
        await page.bringToFront()
        await retitleBoardInPage(page, 'Margin studies')
        await waitVaultSaved(page, vault.folderName)
        await expect(page).toHaveURL(`${vault.url}/b/Margin%20studies`)
        expect(JSON.parse((await page.evaluate((k) => sessionStorage.getItem(k), tabBoardStorageKey(key)))!)).toEqual({ id: 'id-margins', file: 'Margin studies.board.jsonl' })
        expect(await page.evaluate((k) => localStorage.getItem(k), lastBoardStorageKey(key))).toBe('id-jackets')

        const tab3 = await context.newPage()
        tab3.on('pageerror', (e) => errors.push(e.message))
        await tab3.goto(`${vault.url}/`)
        await expect(tab3).toHaveURL(`${vault.url}/b/Record%20jackets`)
        await waitForBoardReady(tab3, 'Record jackets')

        // The renamed tab reloads onto its own board, which then is the board opened last (a load, M1).
        await page.reload()
        await expect(page).toHaveURL(`${vault.url}/b/Margin%20studies`)
        await waitForBoardReady(page, 'Margin studies')
        await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), lastBoardStorageKey(key))).toBe('id-margins')
        expect(errors).toEqual([])
      },
    )
  })

  test('B3, point 4: a browser context whose localStorage throws opens a board without error and lands on /boards at /', async ({ browser }) => {
    test.setTimeout(90_000)
    const vault = await startBoardsVault({
      folderName: 'Yuriful',
      boards: [
        { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER },
        { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_NEWER },
      ],
    })
    const context = await newVaultContext(browser, () => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          throw new DOMException('Storage disabled', 'SecurityError')
        },
      })
    })
    const errors: string[] = []
    try {
      const page = await context.newPage()
      page.on('pageerror', (e) => errors.push(e.message))

      // Opening a board must succeed even when writing the last board to localStorage throws.
      await page.goto(`${vault.url}/b/Sleeves`)
      await waitForBoardReady(page, 'Sleeves')

      // Opening / without working localStorage lands on the list.
      await page.goto(`${vault.url}/`)
      await expect(page).toHaveURL(`${vault.url}/boards`)
      await waitForListReady(page)
      await expect(boardsList(page).getByRole('link', { name: 'Sleeves', exact: true })).toBeVisible()
      expect(errors).toEqual([])
    } finally {
      try {
        await context.close()
      } finally {
        await vault.cleanup()
      }
    }
  })

  // ---- B5, point 2, point 3: case-sensitive board addresses & unknown addresses -----------------

  test('B5, point 2, point 3: /b/moodboard beside Moodboard.board.jsonl (and encoded missing names) show B5 with exact typed spelling, keep URL, and create no file', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Studio Vault',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER }],
      },
      async ({ vault, page, errors }) => {
        const filesBefore = listVaultBoardFiles(vault.folder)

        await page.goto(`${vault.url}/b/moodboard`)
        await waitForListReady(page)
        await expect(page.getByText('There is no board named “moodboard” in Studio Vault.', { exact: true })).toBeVisible()
        await expect(page).toHaveURL(`${vault.url}/b/moodboard`)
        await expect(page).toHaveTitle('Boards · yuriful')
        await expect(boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()
        expect(listVaultBoardFiles(vault.folder)).toEqual(filesBefore)

        // Encoded spaces in the missing board's name appear decoded in the sentence.
        await page.goto(`${vault.url}/b/Missing%20board`)
        await waitForListReady(page)
        await expect(page.getByText('There is no board named “Missing board” in Studio Vault.', { exact: true })).toBeVisible()
        await expect(page).toHaveURL(`${vault.url}/b/Missing%20board`)
        await expect(page).toHaveTitle('Boards · yuriful')
        expect(listVaultBoardFiles(vault.folder)).toEqual(filesBefore)

        expect(errors).toEqual([])
      },
    )
  })

  test('point 3: unknown addresses (/x, /b/a/b, /b/%E0%A4%A) replace the address with /boards and show the list without a B5 sentence', { tag: '@vault-process' }, async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER }],
      },
      async ({ vault, page, errors }) => {
        for (const unknownPath of ['/x', '/b/a/b', '/b/%E0%A4%A']) {
          const beforeUrl = await openBeforeSentinel(page, vault.url)
          await page.goto(`${vault.url}${unknownPath}`)
          await expect(page, `unknown path ${unknownPath} must land on /boards`).toHaveURL(`${vault.url}/boards`)
          await waitForListReady(page)
          await expect(page).toHaveTitle('Boards · yuriful')
          await expect(page.getByText(/There is no board named/)).toHaveCount(0)
          await expect(boardsList(page).getByRole('link', { name: 'Moodboard', exact: true })).toBeVisible()

          await page.goBack()
          await expect(page, `Back after ${unknownPath} must skip the replaced unknown address`).toHaveURL(beforeUrl)
        }
        expect(errors).toEqual([])
      },
    )
  })

  // ---- Point 4 & Point 5: tab sessionStorage & reload following by id ---------------------------

  test('point 4, point 5: reload in a tab whose board was renamed outside follows by id to /b/Album, updates sessionStorage, while a new tab at /b/Moodboard sees B5', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Original moodboard note', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, context, page: tab1, errors }) => {
        const key = await fetchVaultKey(vault)

        await tab1.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(tab1, 'Moodboard')

        // Point 4: sessionStorage records { id, file } under yuriful.tab.v1.<vault key>.
        await expect
          .poll(() => tab1.evaluate((k) => sessionStorage.getItem(k), tabBoardStorageKey(key)))
          .not.toBeNull()
        const beforeTab = await tab1.evaluate((k) => sessionStorage.getItem(k), tabBoardStorageKey(key))
        expect(JSON.parse(beforeTab!)).toEqual({ id: 'id-mood', file: 'Moodboard.board.jsonl' })

        // Rename through the server's rename route so tab 1 does not know.
        const newFile = await renameBoardViaApi(vault, 'Moodboard.board.jsonl', 'Album')
        expect(newFile).toBe('Album.board.jsonl')

        // Reloading tab 1 at /b/Moodboard follows the remembered id to /b/Album.
        await tab1.reload()
        await expect(tab1).toHaveURL(`${vault.url}/b/Album`)
        await waitForBoardReady(tab1, 'Album')
        await expect(tab1.locator('.scene-layer')).toContainText('Original moodboard note')
        const afterTab = await tab1.evaluate((k) => sessionStorage.getItem(k), tabBoardStorageKey(key))
        expect(JSON.parse(afterTab!)).toEqual({ id: 'id-mood', file: 'Album.board.jsonl' })

        // A new tab in the same context does NOT remember Moodboard in its sessionStorage -> B5.
        const tab2 = await context.newPage()
        tab2.on('pageerror', (e) => errors.push(e.message))
        await tab2.goto(`${vault.url}/b/Moodboard`)
        await waitForListReady(tab2)
        await expect(tab2.getByText('There is no board named “Moodboard” in Yuriful.', { exact: true })).toBeVisible()
        await expect(tab2).toHaveURL(`${vault.url}/b/Moodboard`)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 5: does not follow when navigating by hand to another missing name, when the remembered id is gone, or when the address name is listed', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'First moodboard', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Sleeves note', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, page: tab1, errors }) => {
        // Case 1: tab 1 remembers Moodboard, then navigates by hand to /b/Sleves -> B5, NOT Moodboard.
        await tab1.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(tab1, 'Moodboard')
        await tab1.goto(`${vault.url}/b/Sleves`)
        await waitForListReady(tab1)
        await expect(tab1.getByText('There is no board named “Sleves” in Yuriful.', { exact: true })).toBeVisible()
        await expect(tab1).toHaveURL(`${vault.url}/b/Sleves`)

        // Case 2: a listed name always opens the board of that name, even when the tab remembers another id for that file.
        await tab1.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(tab1, 'Moodboard')
        await renameBoardViaApi(vault, 'Moodboard.board.jsonl', 'Album')
        writeSeedBoard(vault.folder, {
          fileName: 'Moodboard.board.jsonl',
          id: 'id-replacement',
          title: 'Moodboard',
          note: 'Replacement moodboard',
          mtimeMs: T_NEWER + 60_000,
        })
        await tab1.reload()
        await expect(tab1).toHaveURL(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(tab1, 'Moodboard')
        await expect(tab1.locator('.scene-layer')).toContainText('Replacement moodboard')
        await expect(tab1.locator('.scene-layer')).not.toContainText('First moodboard')

        // Case 3: remembered id is no longer in the folder (deleted into the bin) -> B5 on reload.
        await deleteBoardViaApi(vault, 'Moodboard.board.jsonl')
        await tab1.reload()
        await waitForListReady(tab1)
        await expect(tab1.getByText('There is no board named “Moodboard” in Yuriful.', { exact: true })).toBeVisible()
        await expect(tab1).toHaveURL(`${vault.url}/b/Moodboard`)
        expect(errors).toEqual([])
      },
    )
  })

  test('point 4, point 5: a browser context whose sessionStorage throws opens boards without error and does not follow a rename on reload', async ({ browser }) => {
    test.setTimeout(90_000)
    const vault = await startBoardsVault({
      folderName: 'Yuriful',
      boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER }],
    })
    const context = await newVaultContext(browser, () => {
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        get() {
          throw new DOMException('Session storage disabled', 'SecurityError')
        },
      })
    })
    const errors: string[] = []
    try {
      const page = await context.newPage()
      page.on('pageerror', (e) => errors.push(e.message))

      await page.goto(`${vault.url}/b/Moodboard`)
      await waitForBoardReady(page, 'Moodboard')

      await renameBoardViaApi(vault, 'Moodboard.board.jsonl', 'Album')
      await page.reload()
      await waitForListReady(page)
      await expect(page.getByText('There is no board named “Moodboard” in Yuriful.', { exact: true })).toBeVisible()
      await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)
      expect(errors).toEqual([])
    } finally {
      try {
        await context.close()
      } finally {
        await vault.cleanup()
      }
    }
  })

  // ---- B20 / point 6, B6, B7 --------------------------------------------------------------------

  test('B20, point 4, point 6: retitling a board in the page updates the address in place with no page load, and reload stays on the renamed board', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', note: 'Keep through retitle', mtimeMs: T_OLDER },
        ],
      },
      async ({ vault, page, errors }) => {
        const key = await fetchVaultKey(vault)

        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        await setPageMarker(page, 'retitle-same-page')

        await retitleBoardInPage(page, 'Album: rev 2?')
        await waitVaultSaved(page, vault.folderName)

        await expect(page).toHaveURL(`${vault.url}/b/Album%20rev%202`)
        expect(await getPageMarker(page)).toBe('retitle-same-page')
        expect(fs.existsSync(path.join(vault.folder, 'boards', 'Album rev 2.board.jsonl'))).toBe(true)
        expect(fs.existsSync(path.join(vault.folder, 'boards', 'Moodboard.board.jsonl'))).toBe(false)

        const tabStored = await page.evaluate((k) => sessionStorage.getItem(k), tabBoardStorageKey(key))
        expect(JSON.parse(tabStored!)).toEqual({ id: 'id-mood', file: 'Album rev 2.board.jsonl' })

        // Reload stays on the renamed board and shows its saved content.
        await page.reload()
        await expect(page).toHaveURL(`${vault.url}/b/Album%20rev%202`)
        await waitForBoardReady(page, 'Album: rev 2?')
        await expect(page.locator('.scene-layer')).toContainText('Keep through retitle')
        expect(errors).toEqual([])
      },
    )
  })

  test('B6: clicking a board row in the list opens it with an ordinary page load (window marker is gone)', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [
          { fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER },
          { fileName: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', note: 'Sleeves content', mtimeMs: T_NEWER },
        ],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await setPageMarker(page, 'from-list-page')

        await boardsList(page).getByRole('link', { name: 'Sleeves', exact: true }).click()
        await expect(page).toHaveURL(`${vault.url}/b/Sleeves`)
        await waitForBoardReady(page, 'Sleeves')
        await expect(page.locator('.scene-layer')).toContainText('Sleeves content')
        expect(await getPageMarker(page)).toBeUndefined()
        expect(errors).toEqual([])
      },
    )
  })

  test('B7: the tab title is "<board> · yuriful" on a board and "Boards · yuriful" on the list', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      {
        folderName: 'Yuriful',
        boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER }],
      },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await expect(boardsHeading(page)).toBeVisible()
        await expect(page).toHaveTitle('Boards · yuriful')

        await page.goto(`${vault.url}/b/Moodboard`)
        await waitForBoardReady(page, 'Moodboard')
        await expect(page).toHaveTitle('Moodboard · yuriful')

        await retitleBoardInPage(page, 'Spring issue')
        await expect(page).toHaveTitle('Spring issue · yuriful')

        await page.goto(`${vault.url}/new`)
        await waitForBoardReady(page, 'Untitled board')
        await expect(page).toHaveTitle('Untitled board · yuriful')
        expect(errors).toEqual([])
      },
    )
  })
})

// ---- S1 to S5: the name of a new board is selected in an empty folder too ---------------------
// Slice 3 plan, "The owner's answer (8 December 2026)". Held elsewhere and not written twice: `/new`
// in a folder with a board selecting the name, then typed over and saved in place (B2 table row 8
// above); `/` in an empty folder landing on `/new` and replacing the address (B2 table row 4 above).

const UNTITLED = 'Untitled board'

/** Whether the board's name has the focus, and what of it is selected. */
function nameSelection(page: Page): Promise<{ focused: boolean; start: number | null; end: number | null; value: string }> {
  return titleInput(page).evaluate((el) => {
    const input = el as HTMLInputElement
    return { focused: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd, value: input.value }
  })
}

/** S1: the name "Untitled board" has the focus and is selected whole, ready to type over. */
async function expectNameSelected(page: Page): Promise<void> {
  await expect.poll(() => nameSelection(page), { timeout: APP_READY_MS }).toEqual({ focused: true, start: 0, end: UNTITLED.length, value: UNTITLED })
}

/** S2, S4: once the board has opened and settled, the name does not have the focus. */
async function expectNameLeftAlone(page: Page, title: string): Promise<void> {
  await waitForBoardReady(page, title)
  await expect(headerSaveStatus(page)).not.toContainText('Loading')
  await page.waitForTimeout(400)
  await expect(titleInput(page)).not.toBeFocused()
}

test.describe('S1 to S5: a new board’s name is selected in an empty folder too', () => {
  test('S1, S5: / in an empty folder lands on /new with the name selected; typing a name and Enter saves it as the board’s file and address, and a note follows', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      await page.goto(`${vault.url}/`)
      await expect(page).toHaveURL(`${vault.url}/new`)
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')

      // S5: nothing is written until the first edit.
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      await page.keyboard.type('Tour posters')
      await page.keyboard.press('Enter')
      await waitVaultSaved(page, vault.folderName)
      await expect(page).toHaveURL(`${vault.url}/b/Tour%20posters`)
      expect(listVaultBoardFiles(vault.folder)).toEqual(['Tour posters.board.jsonl'])

      await addNoteOnCanvas(page, 'Riso inks')
      await waitVaultSaved(page, vault.folderName)
      expect(fs.readFileSync(path.join(vault.folder, 'boards', 'Tour posters.board.jsonl'), 'utf8')).toContain('Riso inks')
      expect(errors).toEqual([])
    })
  })

  test('S1: New board on the list opens /new with the name selected', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      { folderName: 'Yuriful', boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER }] },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/boards`)
        await waitForListReady(page)
        await newBoardLink(page).click()
        await expect(page).toHaveURL(`${vault.url}/new`)
        await waitForBoardReady(page, UNTITLED)
        await expectNameSelected(page)
        expect(errors).toEqual([])
      },
    )
  })

  test('S3: a reload of /new before anything was written selects the name again, whether the page came from / or was opened at /new', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      await page.goto(`${vault.url}/`)
      await expect(page).toHaveURL(`${vault.url}/new`)
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)

      await page.reload()
      await expect(page).toHaveURL(`${vault.url}/new`)
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)

      await page.goto(`${vault.url}/new`)
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)
      await page.reload()
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)

      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(errors).toEqual([])
    })
  })

  test('S5: a click on the canvas and Escape each leave the selected name unchanged and write nothing; after Escape, T picks the text tool', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      await page.goto(`${vault.url}/`)
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)

      // A click on the empty canvas leaves the name as it was.
      const host = (await page.locator('.canvas-host').boundingBox())!
      await page.mouse.click(host.x + host.width / 2, host.y + host.height / 2)
      await expect(titleInput(page)).not.toBeFocused()
      await expect(titleInput(page)).toHaveValue(UNTITLED)
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')

      // Nothing was written, so a reload is a new board again (S3), and Escape leaves the name too.
      await page.reload()
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)
      await page.keyboard.press('Escape')
      await expect(titleInput(page)).not.toBeFocused()
      await expect(titleInput(page)).toHaveValue(UNTITLED)
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      // The name left, T is the text tool again: the note is the first edit.
      await addNoteOnCanvas(page, 'First idea')
      await waitVaultSaved(page, vault.folderName)
      expect(listVaultBoardFiles(vault.folder)).toEqual(['Untitled board.board.jsonl'])
      await expect(titleInput(page)).toHaveValue(UNTITLED)
      expect(errors).toEqual([])
    })
  })

  test('S5: in a fresh folder the first key goes into the name: the T key types "t", nothing is written until the name is left, then the changed name is an edit', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      await page.goto(`${vault.url}/`)
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)

      await page.keyboard.press('t')
      await expect(titleInput(page)).toBeFocused()
      await expect(titleInput(page)).toHaveValue('t')
      await expect(page.locator('.scene-layer [contenteditable="true"]')).toHaveCount(0)
      await page.waitForTimeout(AUTOSAVE_QUIET_MS)
      expect(listVaultBoardFiles(vault.folder)).toEqual([])

      // A click on the canvas leaves the name, keeping what was typed: that is the first edit.
      const host = (await page.locator('.canvas-host').boundingBox())!
      await page.mouse.click(host.x + host.width / 2, host.y + host.height / 2)
      await waitVaultSaved(page, vault.folderName)
      await expect(page).toHaveURL(`${vault.url}/b/t`)
      expect(listVaultBoardFiles(vault.folder)).toEqual(['t.board.jsonl'])
      expect(errors).toEqual([])
    })
  })

  test('S2: an empty folder where the browser holds a board: the first copy brings it, with its own title, saved, and the name is not selected', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      const { doc, assets } = completeBoard('Album review')
      await openBlankAt(page, vault.url)
      await seedRaw(page, 4, doc, assets)

      await page.goto(`${vault.url}/`)
      await waitVaultSaved(page, vault.folderName)
      await expectNameLeftAlone(page, 'Album review')
      expect(listVaultBoardFiles(vault.folder)).toEqual(['Album review.board.jsonl'])
      await expect(page).toHaveURL(`${vault.url}/b/Album%20review`)
      expect(errors).toEqual([])
    })
  })

  test('S2: an empty folder where "Copy it here too" is offered: the board on the page is new and its name is selected; after the copy it is not', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Album-review' }, async ({ vault, page, errors }) => {
      const { doc, assets } = completeBoard('Moodboard')
      await openBlankAt(page, vault.url)
      await seedRaw(page, 4, doc, assets)
      await writeRawCopiedMark(page, JSON.stringify({ folder: 'Yuriful', at: T_OLDER }))

      await page.goto(`${vault.url}/`)
      await expect(page).toHaveURL(`${vault.url}/new`)
      await expect(page.getByTestId('copy-offer')).toBeVisible({ timeout: APP_READY_MS })
      await waitForBoardReady(page, UNTITLED)
      await expectNameSelected(page)
      await expect(headerSaveStatus(page)).toContainText('Not saved yet')

      await page.getByTestId('copy-offer').getByRole('button', { name: 'Copy it here too', exact: true }).click()
      await waitVaultSaved(page, vault.folderName)
      await expectNameLeftAlone(page, 'Moodboard')
      expect(listVaultBoardFiles(vault.folder)).toEqual(['Moodboard.board.jsonl'])
      expect(errors).toEqual([])
    })
  })

  test('S4: a board opened at its address, or reached at / as the board opened last, does not have its name selected', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(
      browser,
      { folderName: 'Yuriful', boards: [{ fileName: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', mtimeMs: T_OLDER }] },
      async ({ vault, page, errors }) => {
        await page.goto(`${vault.url}/b/Moodboard`)
        await expectNameLeftAlone(page, 'Moodboard')

        await page.goto(`${vault.url}/`)
        await expect(page).toHaveURL(`${vault.url}/b/Moodboard`)
        await expectNameLeftAlone(page, 'Moodboard')
        expect(errors).toEqual([])
      },
    )
  })

  test('S4: an empty folder whose page opens a board that cannot be edited (the browser’s unreadable board, not copied) does not select the name', async ({ browser }) => {
    test.setTimeout(90_000)
    await withBoardsVault(browser, { folderName: 'Yuriful' }, async ({ vault, page, errors }) => {
      await openBlankAt(page, vault.url)
      await seedRaw(page, 1, { version: 99, junk: true })

      await page.goto(`${vault.url}/`)
      await expect(page.getByTestId('readonly-banner')).toBeVisible({ timeout: APP_READY_MS })
      await expect(headerSaveStatus(page)).toContainText('Not saving')
      await page.waitForTimeout(400)
      await expect(titleInput(page)).not.toBeFocused()
      expect(listVaultBoardFiles(vault.folder)).toEqual([])
      expect(errors).toEqual([])
    })
  })

  test('S4: the plain development server keeps the browser’s own board at / and /new, with the name not selected', { tag: '@base-only' }, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    for (const pathname of ['/', '/new']) {
      await page.goto(pathname)
      await waitForBoardReady(page)
      await expect(headerSaveStatus(page)).not.toContainText('Loading')
      await page.waitForTimeout(400)
      await expect(titleInput(page)).not.toBeFocused()
    }
    expect(errors).toEqual([])
  })
})
