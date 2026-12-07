/// <reference types="node" />
/**
 * Setup of the second shape of step 3-0 (see `otherBoardsShape.ts`): every vault this test process
 * starts, through the harness or by `Vault.open` itself, gets the two other boards of `otherBoards.ts`
 * as soon as its folder holds a board of the test's own, and every test ends by checking they were
 * left alone. Nothing here changes what the server does: it only watches which folders it opens and
 * writes the two boards beside the test's own, between requests.
 */
import fs from 'node:fs'
import { afterEach, beforeEach, expect } from 'vitest'
import { Vault } from '../../../server/vault.ts'
import { checkBeforeRemoving, finishTest, otherBoardsPlace, seedAfterWrite, seedWhenOwnBoardExists, watchFolder, withoutPhotoInThisTest } from './otherBoards.ts'

const place = otherBoardsPlace()
if (place === null) throw new Error('otherBoards.setup.ts runs only in the second shape (YURIFUL_OTHER_BOARDS=after or before).')

/**
 * Tests that start a vault in a file of the second shape but stay in the first, each with why. Matched
 * against the file (from the repository root, with forward slashes) and the test's own name.
 */
const ADOPTS_ANOTHER =
  'It takes the test’s own board file out of boards/; in a folder holding two other boards, today’s code then opens the first of those (rule 22g) and records it as its board, so the test is about a folder that held exactly one board.'
const LISTS_BOARDS = 'It lists every file in boards/ and expects only the test’s own board (and its temporary file), so its meaning depends on the folder holding exactly one board file.'
const FIRST_COPY = 'The first copy or "Copy it here too" (rules 30 to 33a, O1 to O10), which is about a folder with no board; a folder holding two other boards is not empty.'

export const SINGLE_BOARD_TESTS: ReadonlyArray<{ file: string; test: RegExp; why: string }> = [
  { file: 'server/boardGone.test.ts', test: /^a save made against a board whose file was moved out of boards\//, why: ADOPTS_ANOTHER },
  { file: 'server/boardGone.test.ts', test: /^an image sent against a board that is gone/, why: ADOPTS_ANOTHER },
  { file: 'server/boardGone.test.ts', test: /^a save expecting no board where there is none is not refused/, why: LISTS_BOARDS },
  { file: 'src/persistence/vaultOwnSaves.test.ts', test: /^the board file moved out of boards\/ while the tab is open/, why: ADOPTS_ANOTHER },
  { file: 'server/vault.test.ts', test: /^row 2: a stray temporary board file is removed at the next start/, why: LISTS_BOARDS },
  { file: 'server/vault.test.ts', test: /^rule 17: a board file held by another program fails as busy once the wait is over/, why: LISTS_BOARDS },
  { file: 'server/vault.test.ts', test: /^a new board is not placed when a board file appeared after the check/, why: LISTS_BOARDS },
  { file: 'server/vault.test.ts', test: /^a load and an info answer busy, a save answers busy writing nothing/, why: LISTS_BOARDS },
  { file: 'src/persistence/vaultHistory.rules.test.ts', test: /^row 2 \(stops after writing the temporary board file\)/, why: LISTS_BOARDS },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W1, W2 \(\w+ -> \w+\): creating missing boards\/ or assets\/ refused reports place/, why: LISTS_BOARDS },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W1, W2, W4: HttpBoardStore reports the vault folder name alone/, why: LISTS_BOARDS },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W6: (firstCopy|offerCopy) failing on /, why: FIRST_COPY },
  { file: 'src/persistence/vaultStore.contract.test.ts', test: /^rules 12, 15, 16: a normal save stores exact image bytes/, why: LISTS_BOARDS },
]

/**
 * Tests that run in the second shape with the two other boards but without board A's photo, matched
 * as above. Why: `WITHOUT_PHOTO_WHY`. They are the tests of saving an image, which step 3a changes.
 */
export const WITHOUT_PHOTO_TESTS: ReadonlyArray<{ file: string; test: RegExp }> = [
  { file: 'server/vault.test.ts', test: /^row 1: an image written and nothing else/ },
  { file: 'server/vault.test.ts', test: /^rule 15: an image sent against a board that has changed is refused/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^rule 17: a held board file fails as busy, naming the file, after the image went first/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^adding blue\.png beside red\.png/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^adding red\.png beside blue\.png/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^a tab that knows none of the images sends them all/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^three images sharing eight characters/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^the first of the pair taken off the board before the second is added/ },
  { file: 'src/persistence/httpBoardStore.test.ts', test: /^the same picture added twice under two ids/ },
  { file: 'src/persistence/vaultCannotWrite.rules.test.ts', test: /^W1, W2, W4 \(\w+ -> \w+\): HttpBoardStore rejects with StorageBusyError/ },
  { file: 'src/persistence/vaultStore.contract.test.ts', test: /^rule 12 \((rule 5|rules 1, 2|rules 2, 22g, 24)[),]/ },
]

// ----- seeding: when the vault opens, and after each request ---------------------------------------

const open = Vault.open.bind(Vault)
Vault.open = async function openWatched(folder, opts) {
  watchFolder(folder)
  seedWhenOwnBoardExists(folder, place)
  const vault = await open(folder, opts)
  seedWhenOwnBoardExists(folder, place)
  return vault
}

type Method = 'info' | 'load' | 'save' | 'putImage' | 'history'
for (const name of ['info', 'load', 'save', 'putImage', 'history'] as const satisfies readonly Method[]) {
  const proto = Vault.prototype as unknown as Record<Method, (this: Vault, ...args: unknown[]) => Promise<unknown>>
  const real = proto[name]
  proto[name] = function seedingAfter(this: Vault, ...args: unknown[]): Promise<unknown> {
    // The request's own promise, so the two boards are written before the next queued request starts.
    return real.apply(this, args).then(
      (answer) => {
        seedWhenOwnBoardExists(this.folder, place)
        return answer
      },
      (e: unknown) => {
        seedWhenOwnBoardExists(this.folder, place)
        throw e
      },
    )
  }
}

// A board file the test writes itself, into a folder a vault was started on.
const writeFileSync = fs.writeFileSync
fs.writeFileSync = function writeFileSyncSeeding(file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions): void {
  writeFileSync(file, data, options)
  if (typeof file === 'string' || file instanceof URL || Buffer.isBuffer(file)) seedAfterWrite(file.toString())
}
const copyFileSync = fs.copyFileSync
fs.copyFileSync = function copyFileSyncSeeding(src: fs.PathLike, dest: fs.PathLike, mode?: number): void {
  copyFileSync(src, dest, mode)
  seedAfterWrite(dest.toString())
}
const renameSync = fs.renameSync
fs.renameSync = function renameSyncSeeding(from: fs.PathLike, to: fs.PathLike): void {
  renameSync(from, to)
  seedAfterWrite(to.toString())
}

// ----- checking: before a folder is removed, and at the end of each test ----------------------------

const rmSync = fs.rmSync
fs.rmSync = function rmSyncCheckingFirst(target: fs.PathLike, options?: fs.RmOptions): void {
  checkBeforeRemoving(typeof target === 'string' ? target : target.toString())
  return rmSync(target, options)
}

beforeEach((ctx) => {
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
