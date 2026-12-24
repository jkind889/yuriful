/**
 * Extra board orders exercise requests that can read or change the wrong board.
 * Vitest repeats the files below. Playwright repeats cases tagged @board-order.
 * YURIFUL_OTHER_BOARDS_PLACES accepts before, after, both comma-separated, or none.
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
  'src/persistence/fontLibrary.test.ts',
  'src/persistence/boardActions.rules.test.ts',
  'src/persistence/boardActions.more.rules.test.ts',
  'src/persistence/boardMemory.rules.test.ts',
  'src/persistence/httpBoardStore.test.ts',
  'src/persistence/readingFiles.rules.test.ts',
  'src/persistence/vaultHistory.rules.test.ts',
  'src/persistence/vaultLoadedNames.test.ts',
  'src/persistence/vaultOwnSaves.test.ts',
  'src/persistence/vaultRequests.rules.test.ts',
  'src/persistence/vaultTwoComputers.rules.test.ts',
  'server/agentBoards.test.ts',
  'server/directEdits.test.ts',
  'server/videoMcp.test.ts',
  'server/requests.test.ts',
  'server/rejectedImages.test.ts',
  'server/boardGone.test.ts',
  'server/vault.test.ts',
  'server/vaultLoadTogether.test.ts',
  'server/wikiRename.test.ts',
  'server/boardVersions.test.ts',
]

/** Whole files that start a vault and stay in the first shape only, each with why. */
export const SINGLE_BOARD_FILES: Readonly<Record<string, string>> = {
  'src/persistence/vaultCannotWrite.rules.test.ts':
    'Permission failures and retry rules run once. The board actions and HTTP suites exercise held files with siblings.',
  'src/persistence/vaultSaveView.rules.test.ts':
    'Viewport state is local to the tab. The browser checks view restoration with siblings.',
  'src/persistence/vaultStore.contract.test.ts':
    'Store contract tests apply to individual stores. The HTTP store, vault and history suites exercise the real folder with siblings.',
  'src/persistence/vaultTab.test.ts':
    'Tab selection and storage detection use one origin. Multi-board navigation and stale writes run in the browser.',
  'server/handler.test.ts':
    'HTTP transport checks run once. Targeted request tests exercise the handler in both board orders.',
  'server/videoRange.test.ts':
    'HTTP asset streaming, Range, HEAD and video container validation checks are independent of sibling board order.',
  'server/notesRoutes.rules.test.ts':
    'The note routes use file names in the shared notes directory. Their own cross-board note cases exercise shared references.',
  'server/otherVault.test.ts':
    'Folder identity checks already start distinct vaults.',
  'server/previews.rules.test.ts':
    'Preview routes use board and frame IDs. The suite explicitly supplies its own board IDs.',
  'server/vaultKey.test.ts':
    'The key identifies a folder independently of board order.',
  'server/findRoute.rules.test.ts':
    'The search fixtures supply their own result sets. Opening a search result runs in all three browser configurations.',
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
  'server/phoneView.test.ts':
    'The phone view through the private link: it is about who is let through, marked and told. It opens a vault itself in one test only, to start an edit on that board just before the save is moved into place.',
  'server/multiAgentConcurrency.test.ts':
    'Multi-agent concurrency, race, crash-recovery and Stash handoff tests: opens a vault directly to verify reload and lease-clearing restarts, seeds its own second board for cross-board asset protection, and asserts exact vault-wide undescribed image counts.',
  'server/guideFile.rules.test.ts':
    'The guide file (Slice 4, R38, R39): it starts missing, empty or unrelated folders to check AGENTS.md at the top of the folder, and runs the vault command as a child process loaded through Vite for --init, which the in-process seeding cannot reach. Its one test of saving and renaming without AGENTS.md is not recorded here.',
  'src/persistence/vaultHistory.sweep2.rules.test.ts':
    'Single-board shard of the 200-seed history sweep (seeds 51..100). `vaultHistory.rules.test.ts` runs seeds 1..20 and all explicit interruption/rule cases in both sibling board orders.',
  'src/persistence/vaultHistory.sweep3.rules.test.ts':
    'Single-board shard of the 200-seed history sweep (seeds 101..150). `vaultHistory.rules.test.ts` runs seeds 1..20 and all explicit interruption/rule cases in both sibling board orders.',
  'src/persistence/vaultHistory.sweep4.rules.test.ts':
    'Single-board shard of the 200-seed history sweep (seeds 151..200). `vaultHistory.rules.test.ts` runs seeds 1..20 and all explicit interruption/rule cases in both sibling board orders.',
}

/**
 * Why some tests of the second shape get the two other boards without board A's photo: they list
 * every file in assets/ and expect only their own images. Board A is then made with its photo taken
 * off it, so it names no image and stays a board today's code opens without complaint (a board naming
 * an image whose file is missing would not), and no photo file is put in assets/.
 */
export const WITHOUT_PHOTO_WHY = 'It lists every file in assets/ and expects only the test’s own images.'
