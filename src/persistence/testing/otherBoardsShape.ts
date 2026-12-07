/**
 * Step 3-0 of the Slice 3 plan (docs/agent-canvas-slice-3-plan.md): the recording of today's single
 * board. Every test that starts Yuriful on a folder runs in two shapes: once on a folder holding only
 * its own board, and once more for each place below, on a folder that also holds two other boards the
 * test never touches (see `otherBoards.ts`). Read by `vite.config.ts` and `playwright.config.ts`, so
 * it imports nothing.
 *
 * THE SWITCH FOR STEP 3a: where the two other boards sort beside the test's own board. Today's code
 * opens the first board file in name order (rule 22g), so only 'after' passes on it. Step 3a makes it
 * `['after', 'before']`. A one-off run of another set: `YURIFUL_OTHER_BOARDS_PLACES=before npm test`.
 */
export const OTHER_BOARDS_PLACES: readonly OtherBoardsPlace[] = ['after']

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
  'src/persistence/httpBoardStore.test.ts',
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
  'server/handler.test.ts',
  'server/otherVault.test.ts',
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
    'The command (rules 1 to 5, 22, 22b): it starts missing, empty or unrelated folders to see what the command does with them, and runs the server as a child process loaded through Vite, which the in-process seeding cannot reach.',
}

/** The browser specs that start Yuriful on a folder through `e2e/vaultProcess.ts` and run in the second shape. */
export const OTHER_BOARDS_SPECS: readonly string[] = ['vault.spec.ts', 'vaultView.spec.ts', 'vaultViewNotAChange.spec.ts', 'vaultCannotWrite.spec.ts', 'leaveSettles.spec.ts']

/** Browser specs that start a vault and stay in the first shape only, each with why. */
export const SINGLE_BOARD_SPECS: Readonly<Record<string, string>> = {
  'firstCopy.spec.ts': 'The first copy (rules 30 to 33a): about a folder with no board, and a folder holding two other boards is not empty.',
  'copyOffer.spec.ts': '"Copy it here too" (O1 to O10): about a folder with no board, and a folder holding two other boards is not empty.',
  'vaultFolders.spec.ts': 'Starts the server itself rather than through e2e/vaultProcess.ts, to see how it names the folder it is given; it never makes a board of its own.',
}

const LISTS_BOARDS = 'It lists every file in boards/ and expects only the test’s own board, so its meaning depends on the folder holding exactly one board file.'
const LISTS_ASSETS = 'It lists every file in assets/ and expects only the test’s own images, so the image the other boards name is counted.'
const FIRST_COPY = 'The first copy or "Copy it here too" (rules 30 to 33a, O1 to O10), about a folder with no board; a folder holding two other boards is not empty.'

/** Browser tests of the specs above that stay in the first shape only, by title, each with why. */
export const SINGLE_BOARD_SPEC_TESTS: ReadonlyArray<{ title: RegExp; why: string }> = [
  { title: /rules 6, 7, 11, 25 and Words on screen: empty vault opens empty/, why: LISTS_BOARDS },
  { title: /rule N2: a dropped "Train window\.png" is listed in Layers/, why: LISTS_ASSETS },
  { title: /rules W1, W2, W4: edit into an unwritable boards\//, why: LISTS_BOARDS },
  { title: /rule W4: leaving the tab while it shows "Couldn’t save" for an unwritable folder/, why: LISTS_BOARDS },
  { title: /rules W1, W2, W4: dropping an image into an unwritable assets\//, why: LISTS_ASSETS },
  { title: /rule W6 \(first copy\)/, why: FIRST_COPY },
  { title: /rule W6 \(Copy it here too\)/, why: FIRST_COPY },
  { title: /rule V5: a new folder stays "Not saved yet" through panning and zooming/, why: LISTS_BOARDS },
]
