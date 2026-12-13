/// <reference types="node" />
/**
 * Setup of the second shape of step 3-0 (see `otherBoardsShape.ts`): every vault this test process
 * starts, through the harness or by `Vault.open` itself, gets the two other boards of `otherBoards.ts`
 * as soon as it has opened its folder, before the test's first request (step 3a), and every test ends
 * by checking they were left alone. Nothing here changes what the server does: it only watches which
 * folders it opens and writes the two boards into them before anything is asked of it.
 */
import fs from 'node:fs'
import { afterEach, beforeEach, expect } from 'vitest'
import { Vault } from '../../../server/vault.ts'
import { checkBeforeRemoving, finishTest, otherBoardsPlace, seedFromTheStart, watchFolder, withoutPhotoInThisTest } from './otherBoards.ts'

const place = otherBoardsPlace()
if (place === null) throw new Error('otherBoards.setup.ts runs only in the second shape (YURIFUL_OTHER_BOARDS=after or before).')

/**
 * Tests that start a vault in a file of the second shape but stay in the first, each with why. Matched
 * against the file (from the repository root, with forward slashes) and the test's own name.
 */
const TAKES_FOLDERS =
  'It removes boards/ and assets/ from the folder to see them refused when made again (rules W1, W2), which cannot be done while boards/ holds the two other boards: the test is about a folder with no board.'
const FIRST_COPY = 'The first copy or "Copy it here too" (rules 30 to 33a, O1 to O10), which is about a folder with no board; a folder holding two other boards is not empty.'

export const SINGLE_BOARD_TESTS: ReadonlyArray<{ file: string; test: RegExp; why: string }> = [
  { file: 'src/persistence/boardActions.rules.test.ts', test: /^B40: after deleting the only board into the bin/, why: FIRST_COPY },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W1, W2 \(\w+ -> \w+\): creating missing boards\/ or assets\/ refused reports place/, why: TAKES_FOLDERS },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W1, W2, W4: HttpBoardStore reports the vault folder name alone/, why: TAKES_FOLDERS },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W6: (firstCopy|offerCopy) failing on /, why: FIRST_COPY },
]

/**
 * Tests that run in the second shape with the two other boards but without board A's photo, matched
 * as above. Why: `WITHOUT_PHOTO_WHY`. They are the tests of saving an image, which step 3a changes.
 */
export const WITHOUT_PHOTO_TESTS: ReadonlyArray<{ file: string; test: RegExp }> = [
  { file: 'server/boardGone.test.ts', test: /^an image sent against a board that is gone/ },
  { file: 'server/handler.test.ts', test:/^PUT \/api\/assets\/<id>\?board= and GET/ },
  { file: 'server/vault.test.ts', test: /^row 1: an image written and nothing else/ },
  { file: 'server/vault.test.ts', test: /^rule 15 and rule 12 \(rule 5\): an image whose file is already there is not written again/ },
  { file: 'server/vault.test.ts', test: /^rule 12 \(rule 6\): an image that cannot have a file of its own is refused/ },
  { file: 'server/vault.test.ts', test: /^a load and a list answer busy, a save answers busy writing nothing/ },
  { file: 'server/vault.test.ts', test: /^rule 15: an image sent against a board that has changed is refused/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^rule 17: a held board file fails as busy, naming the file, after the image went first/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^adding blue\.png beside red\.png/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^adding red\.png beside blue\.png/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^a tab that knows none of the images sends them all/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^three images sharing eight characters/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^the first of the pair taken off the board before the second is added/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^the same picture added twice under two ids/ },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W1, W2, W4 \(\w+ -> \w+\): HttpBoardStore rejects with StorageBusyError/ },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W1, W2 \(\w+ -> \w+\): image file in assets\/ refused on PUT/ },
  { file: 'src/persistence/vaultStore.contract.test.ts', test: /^rule 12 \((rule 5|rules 1, 2|rules 2, 22g, 24)[),]/ },
]

// ----- seeding: as the vault opens, before its first request ---------------------------------------

// After the vault has opened the folder: a folder it refuses (one of other files, say) is left as it was.
const open = Vault.open.bind(Vault)
Vault.open = async function openWatched(folder, opts) {
  watchFolder(folder)
  const vault = await open(folder, opts)
  seedFromTheStart(folder, place)
  return vault
}

// ----- checking: before a folder is removed, and at the end of each test ----------------------------

const rmSync = fs.rmSync
fs.rmSync = function rmSyncCheckingFirst(target: fs.PathLike, options?: fs.RmOptions): void {
  checkBeforeRemoving(typeof target === 'string' ? target : target.toString())
  return rmSync(target, options)
}

beforeEach((ctx) => {
  // Pure helpers, browser stores and failed starts never get the two other boards.
  if (ctx.task.tags?.includes('base-only')) ctx.skip()
  const file = ctx.task.file.name.replace(/\\/g, '/')
  if (SINGLE_BOARD_TESTS.some((t) => file === t.file && t.test.test(ctx.task.name))) ctx.skip()
  if (WITHOUT_PHOTO_TESTS.some((t) => file === t.file && t.test.test(ctx.task.name))) withoutPhotoInThisTest()
})

afterEach((ctx) => {
  const { problems, seeded } = finishTest()
  // YURIFUL_OTHER_BOARDS_TALLY=<file> writes a line per test: how many of its folders got the two other
  // boards (0 for a test that never made a board of its own), and what touched them.
  const tally = process.env.YURIFUL_OTHER_BOARDS_TALLY
  if (tally) fs.appendFileSync(tally, `${JSON.stringify({ file: ctx.task.file.name, test: ctx.task.name, seeded, problems })}\n`)
  expect(problems, 'the two other boards in the folder were touched').toEqual([])
})
