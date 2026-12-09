/**
 * Step 3-0 of the Slice 3 plan (docs/agent-canvas-slice-3-plan.md): the recording of today's single
 * board. Every test that starts Yuriful on a folder runs in two shapes: once on a folder holding only
 * its own board, and once more for each place below, on a folder that also holds two other boards the
 * test never touches (see `otherBoards.ts`). Read by `vite.config.ts` and `playwright.config.ts`, so
 * it imports nothing.
 *
 * THE SWITCH FOR STEP 3a: where the two other boards sort beside the test's own board. Step 3-0's code
 * opened the first board file in name order (rule 22g), so only 'after' passed on it; since step 3a the
 * server holds every board on its own and both places run. A one-off run of another set:
 * `YURIFUL_OTHER_BOARDS_PLACES=before npm test`.
 */
export const OTHER_BOARDS_PLACES: readonly OtherBoardsPlace[] = ['after', 'before']

export type OtherBoardsPlace = 'after' | 'before'

/** The variable that tells a test process which shape it runs in: unset for the single board, or a place. */
export const OTHER_BOARDS_ENV = 'YURIFUL_OTHER_BOARDS'

/** The places to run, from `YURIFUL_OTHER_BOARDS_PLACES` (comma separated, `none` for none) when set, else the switch. */
export function otherBoardsPlaces(env: Record<string, string | undefined>): OtherBoardsPlace[] {
  const given = env.YURIFUL_OTHER_BOARDS_PLACES
  if (given === undefined || given.trim() === '') return [...OTHER_BOARDS_PLACES]
  const places = given.split(',').map((p) => p.trim()).filter((p) => p !== '' && p !== 'none')
  for (const p of places) if (p !== 'after' && p !== 'before') throw new Error(`YURIFUL_OTHER_BOARDS_PLACES: "${p}" is neither after nor before.`)
  return places as OtherBoardsPlace[]
}

/**
 * The Vitest files that start Yuriful on a folder and run in the second shape. A guard test
 * (`otherBoards.shape.test.ts`) fails when a test file starts a vault and is in neither this list nor
 * `SINGLE_BOARD_FILES`, so a new vault test cannot leave the recording by accident.
 */
export const OTHER_BOARDS_FILES: readonly string[] = [
  'src/persistence/boardActions.rules.test.ts',
  'src/persistence/boardMemory.rules.test.ts',
  'src/persistence/httpBoardStore.test.ts',
  'src/persistence/readingFiles.rules.test.ts',
  'src/persistence/vaultCannotWrite.rules.test.ts',
  'src/persistence/vaultHistory.rules.test.ts',
  'src/persistence/vaultLoadedNames.test.ts',
  'src/persistence/vaultOwnSaves.test.ts',
  'src/persistence/vaultRequests.rules.test.ts',
  'src/persistence/vaultSaveView.rules.test.ts',
  'src/persistence/vaultStore.contract.test.ts',
  'src/persistence/vaultTab.test.ts',
  'src/persistence/vaultTwoComputers.rules.test.ts',
  'server/boardGone.test.ts',
  'server/findRoute.rules.test.ts',
  'server/handler.test.ts',
  'server/notesRoutes.rules.test.ts',
  'server/otherVault.test.ts',
  'server/previews.rules.test.ts',
  'server/vault.test.ts',
  'server/vaultKey.test.ts',
  'server/vaultLoadTogether.test.ts',
]

/** Whole files that start a vault and stay in the first shape only, each with why. */
export const SINGLE_BOARD_FILES: Readonly<Record<string, string>> = {
  'src/persistence/firstCopy.test.ts':
    'The first copy (rules 30 to 33a): every vault test in it is about a folder with no board, and a folder holding two other boards is not empty.',
  'src/persistence/copyOffer.rules.test.ts':
    '"Copy it here too" (O1 to O10): every vault test in it is about a folder with no board, and a folder holding two other boards is not empty.',
  'server/vaultCommand.rules.test.ts':
    'The command (rules 1 to 5, 22, 22b): it starts missing, empty or unrelated folders to see what the command does with them, and runs the server as a child process loaded through Vite, which the in-process seeding cannot reach. Two of its device tests do save a board; those saves are not recorded here.',
  'src/persistence/manyBoards.rules.test.ts':
    'The tests of the many-boards rules of step 3a (B8 to B10, B24, B25, B37 to B40): each puts the boards it is about in its folder, other boards included, and lists boards/ expecting exactly those.',
  'server/readingCommand.rules.test.ts':
    'The reading command (Slice 4, R20 to R30): it writes its own boards straight into folders and opens a vault in one test only, to read beside a running Yuriful; that test lists every board in the folder and expects exactly the one it saved.',
  'server/liveHub.rules.test.ts':
    'The live link (Slice 6, L8 to L11): it is about sockets, the running mark and pictures handed over by a stand-in tab; it reads or writes no board of the folder but the one it writes itself to name a picture.',
  'server/guideFile.rules.test.ts':
    'The guide file (Slice 4, R38, R39): it starts missing, empty or unrelated folders to check AGENTS.md at the top of the folder, and runs the vault command as a child process loaded through Vite for --init, which the in-process seeding cannot reach. Its one test of saving and renaming without AGENTS.md is not recorded here.',
}

/** The browser specs that start Yuriful on a folder through `e2e/vaultProcess.ts` and run in the second shape. */
export const OTHER_BOARDS_SPECS: readonly string[] = ['vault.spec.ts', 'vaultView.spec.ts', 'vaultViewNotAChange.spec.ts', 'vaultCannotWrite.spec.ts', 'leaveSettles.spec.ts', 'vaultSizes.spec.ts', 'boardAddresses.spec.ts', 'boardList.spec.ts', 'boardListActions.spec.ts', 'boardMenu.spec.ts', 'boardSearch.spec.ts']

/**
 * Browser specs in the first shape only except for the tests named here by title, which run in the
 * second shape too. `why` is the reason the rest of the spec stays in the first shape only.
 */
export const OTHER_BOARDS_SPEC_TESTS: ReadonlyArray<{ spec: string; titles: readonly RegExp[]; why: string }> = [
  {
    spec: 'firstCopy.spec.ts',
    // A folder that already has a board (rule 33): step 3a changes how the tab learns that it has one.
    titles: [/^vault already has a board, browser holds nothing \(rule 33/, /^vault already has a board, browser holds a complete different board \(rule 33/, /^vault already has a board, browser holds an unreadable board \(rule 33/, /^vault already has an unreadable board, browser holds a complete board \(rule 33/],
    why: 'The rest of the first copy (rules 30 to 33a) is about a folder with no board, and a folder holding two other boards is not empty.',
  },
  {
    spec: 'copyOffer.spec.ts',
    // Row 9: a folder that has its board shows it with no strip (rule O10).
    titles: [/^table row 9 \(rule O10\)/],
    why: 'The rest of "Copy it here too" (O1 to O10) is about a folder with no board, and a folder holding two other boards is not empty.',
  },
]

/** Browser specs that start a vault and stay in the first shape only, each with why. */
export const SINGLE_BOARD_SPECS: Readonly<Record<string, string>> = {
  'vaultFolders.spec.ts':
    'Starts the server itself rather than through e2e/vaultProcess.ts, to see how it names the folder it is given, so the seeding cannot reach it. It saves a board in its "morning" folder; that save is not recorded here.',
}

const FIRST_COPY = 'The first copy or "Copy it here too" (rules 30 to 33a, O1 to O10), about a folder with no board; a folder holding two other boards is not empty.'

/** Browser tests of the specs above that stay in the first shape only, by title, each with why. */
export const SINGLE_BOARD_SPEC_TESTS: ReadonlyArray<{ title: RegExp; why: string }> = [
  { title: /rule W6 \(first copy\)/, why: FIRST_COPY },
  { title: /rule W6 \(Copy it here too\)/, why: FIRST_COPY },
]

/**
 * Why some tests of the second shape get the two other boards without board A's photo: they list
 * every file in assets/ and expect only their own images. Board A is then made with its photo taken
 * off it, so it names no image and stays a board today's code opens without complaint (a board naming
 * an image whose file is missing would not), and no photo file is put in assets/.
 */
export const WITHOUT_PHOTO_WHY = 'It lists every file in assets/ and expects only the test’s own images.'

/** Browser tests of the specs above that run in the second shape without board A's photo, by title (see `WITHOUT_PHOTO_WHY`). */
export const WITHOUT_PHOTO_SPEC_TESTS: readonly RegExp[] = [/rule N2: a dropped "Train window\.png" is listed in Layers/, /rules W1, W2, W4: dropping an image into an unwritable assets\//]
