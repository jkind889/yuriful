// @vitest-environment node
/// <reference types="node" />
/**
 * Step 3-0 of the Slice 3 plan: the recording of today's single board. These tests keep the recording
 * honest: every test file that starts a vault runs in the second shape or says why not, the two other
 * boards are real boards, and the check at the end of each test notices when one of them is touched.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import { referencedAssetIds } from '../model/doc.ts'
import { findImageFiles } from '../model/vaultNames.ts'
import { finishTest, OTHER_BOARD_IDS, otherBoardFiles, otherBoardsProblems, seedWhenOwnBoardExists, watchFolder } from './testing/otherBoards.ts'
import { OTHER_BOARDS_FILES, OTHER_BOARDS_PLACES, otherBoardsPlaces, SINGLE_BOARD_FILES } from './testing/otherBoardsShape.ts'
import type { OtherBoardsPlace } from './testing/otherBoardsShape.ts'

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const SELF = 'src/persistence/otherBoards.shape.test.ts'
/** What a test file does when it starts Yuriful on a folder: through the harness, the vault itself, or the command. */
const STARTS_A_VAULT = /\bstartVault\(|\bwithVault\(|\bwith(?:Named)?PreparedVault\(|\bVault\.open\(|\b(?:launchVault|runVaultCommandToExit)\(|server\/vault\.mjs/

function testFiles(dir: string, rel: string, out: string[]): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const childRel = `${rel}/${e.name}`
    if (e.isDirectory()) testFiles(path.join(dir, e.name), childRel, out)
    else if (/\.test\.tsx?$/.test(e.name)) out.push(childRel.slice(1))
  }
  return out
}

describe('step 3-0: which test files run on a folder holding two other boards', () => {
  const all = [...testFiles(path.join(ROOT, 'src'), '/src', []), ...testFiles(path.join(ROOT, 'server'), '/server', [])].filter((f) => f !== SELF)
  const starting = all.filter((f) => STARTS_A_VAULT.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))).sort()

  it('every test file that starts a vault is in the second shape, or in the first only with a reason', () => {
    const accounted = new Set([...OTHER_BOARDS_FILES, ...Object.keys(SINGLE_BOARD_FILES)])
    expect(starting.filter((f) => !accounted.has(f))).toEqual([])
  })

  it('every file listed exists, starts a vault, and is listed once', () => {
    const listed = [...OTHER_BOARDS_FILES, ...Object.keys(SINGLE_BOARD_FILES)]
    expect(listed.filter((f) => !starting.includes(f))).toEqual([])
    expect(new Set(listed).size).toBe(listed.length)
  })

  it('the places to run come from the switch, and YURIFUL_OTHER_BOARDS_PLACES overrides it for one run', () => {
    expect(otherBoardsPlaces({})).toEqual([...OTHER_BOARDS_PLACES])
    expect(otherBoardsPlaces({ YURIFUL_OTHER_BOARDS_PLACES: '' })).toEqual([...OTHER_BOARDS_PLACES])
    expect(otherBoardsPlaces({ YURIFUL_OTHER_BOARDS_PLACES: 'after,before' })).toEqual(['after', 'before'])
    expect(otherBoardsPlaces({ YURIFUL_OTHER_BOARDS_PLACES: 'none' })).toEqual([])
    expect(() => otherBoardsPlaces({ YURIFUL_OTHER_BOARDS_PLACES: 'middle' })).toThrow()
  })
})

/** Board file names the tests of the vault give their own boards, some of them in other scripts. */
const TEST_BOARD_NAMES = [
  'A.board.jsonl',
  'Moodboard.board.jsonl',
  'Moodboard 2.board.jsonl',
  'moodboard.board.jsonl',
  'Untitled board.board.jsonl',
  'Board.board.jsonl',
  'board.board.jsonl',
  'Theirs.board.jsonl',
  'Synced from naky.board.jsonl',
  'Album review Blonde.board.jsonl',
  'ΟΣ1.board.jsonl',
  'οσ1 2.board.jsonl',
  'эскиз 2.board.jsonl',
  'Café 2.board.jsonl',
  'straße 2.board.jsonl',
  '0 first.board.jsonl',
]
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

describe('step 3-0: the two other boards', () => {
  for (const place of ['after', 'before'] as const satisfies readonly OtherBoardsPlace[]) {
    it(`${place}: two boards the loader accepts, with a few items each, one naming an image that is beside them in assets/`, () => {
      const files = otherBoardFiles(place)
      const boards = files.filter((f) => f.rel.startsWith('boards/'))
      const assets = files.filter((f) => f.rel.startsWith('assets/')).map((f) => f.rel.slice('assets/'.length))
      expect(boards).toHaveLength(2)
      const read = boards.map((b) => readBoardFile(b.bytes.toString('utf8')))
      for (const r of read) {
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.board.objects.length).toBeGreaterThanOrEqual(2)
      }
      expect(read.map((r) => (r.ok ? r.meta.id : null))).toEqual([...OTHER_BOARD_IDS])
      const named = read.flatMap((r) => (r.ok ? [...referencedAssetIds(r.board.objects)] : []))
      expect(named).toHaveLength(1)
      expect([...findImageFiles(named, assets).values()]).toEqual(assets)
    })

    it(`${place}, without the photo (for the tests that list assets/): the same two boards, board A with its photo taken off, naming no image, and nothing in assets/`, () => {
      const withPhoto = otherBoardFiles(place)
      const files = otherBoardFiles(place, { photo: false })
      expect(files.map((f) => f.rel)).toEqual(withPhoto.filter((f) => f.rel.startsWith('boards/')).map((f) => f.rel))
      const read = files.map((f) => readBoardFile(f.bytes.toString('utf8')))
      expect(read.map((r) => (r.ok ? r.meta.id : null))).toEqual([...OTHER_BOARD_IDS])
      expect(read.flatMap((r) => (r.ok ? [...referencedAssetIds(r.board.objects)] : []))).toEqual([])
      const [a] = read
      if (!a?.ok) throw new Error('board A would not load')
      expect(a.board.frames).toHaveLength(1)
      expect(a.board.objects.map((o) => o.type)).toEqual(['text'])
      expect(files[1]!.bytes.equals(withPhoto[1]!.bytes)).toBe(true) // board B is the same
    })

    it(`${place}: their files sort ${place} every board name the vault tests use`, () => {
      const theirs = otherBoardFiles(place)
        .filter((f) => f.rel.startsWith('boards/'))
        .map((f) => f.rel.slice('boards/'.length))
      const sorted = [...TEST_BOARD_NAMES, ...theirs].sort(byName)
      expect(place === 'after' ? sorted.slice(-2) : sorted.slice(0, 2)).toEqual(theirs)
    })
  }
})

describe('step 3-0: the check at the end of each test notices a touched board', () => {
  const dirs: string[] = []
  afterEach(() => {
    finishTest()
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  function folderWithOwnBoard(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-other-boards-'))
    dirs.push(dir)
    watchFolder(dir)
    expect(seedWhenOwnBoardExists(dir, 'after')).toBe(false) // empty: nothing yet
    fs.mkdirSync(path.join(dir, 'boards'))
    fs.writeFileSync(path.join(dir, 'boards', 'Mine.board.jsonl'), 'mine\n')
    expect(seedWhenOwnBoardExists(dir, 'after')).toBe(true)
    expect(seedWhenOwnBoardExists(dir, 'after')).toBe(false) // once
    return dir
  }
  const first = (dir: string) => path.join(dir, ...otherBoardFiles('after')[0]!.rel.split('/'))

  it('left alone: nothing to report, while the test’s own board and its history change freely', () => {
    const dir = folderWithOwnBoard()
    fs.writeFileSync(path.join(dir, 'boards', 'Mine.board.jsonl'), 'mine, changed\n')
    fs.mkdirSync(path.join(dir, '.yuriful', 'local', 'naky', 'history'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.yuriful', 'local', 'naky', 'history', 'Mine.jsonl'), '{}\n')
    expect(otherBoardsProblems(dir)).toEqual([])
  })

  it('one byte changed, or a board removed', () => {
    const dir = folderWithOwnBoard()
    fs.appendFileSync(first(dir), ' ')
    fs.rmSync(path.join(dir, ...otherBoardFiles('after')[1]!.rel.split('/')))
    expect(otherBoardsProblems(dir)).toEqual([expect.stringMatching(/Other board A\.board\.jsonl was changed\.$/), expect.stringMatching(/Other board B\.board\.jsonl is gone\.$/)])
  })

  it('written again with the same bytes, as a save that moves a temporary file over it would', () => {
    const dir = folderWithOwnBoard()
    const temp = path.join(dir, 'boards', 'rewrite.tmp')
    fs.writeFileSync(temp, fs.readFileSync(first(dir)))
    fs.utimesSync(temp, new Date(2001, 0, 1), new Date(2001, 0, 1)) // a time it cannot already have
    fs.renameSync(temp, first(dir))
    expect(otherBoardsProblems(dir)).toEqual([expect.stringMatching(/Other board A\.board\.jsonl was written again, with the same bytes\.$/)])
  })

  it('a history or a copy of one of them under .yuriful/local/', () => {
    const dir = folderWithOwnBoard()
    const local = path.join(dir, '.yuriful', 'local', 'naky')
    fs.mkdirSync(path.join(local, 'history'), { recursive: true })
    fs.writeFileSync(path.join(local, 'history', '～ Other board B.jsonl'), '{}\n')
    expect(otherBoardsProblems(dir)).toEqual([expect.stringContaining('named after the other board')])
  })

  it('a history named by the id of one of them, holding nothing of it, as history kept by board id (B24) would be', () => {
    const dir = folderWithOwnBoard()
    const history = path.join(dir, '.yuriful', 'local', 'naky', 'history')
    fs.mkdirSync(history, { recursive: true })
    const line = { v: 1, at: 1764806400000, author: { kind: 'unrecorded' }, base: null, rev: 'f'.repeat(64), ops: [] }
    fs.writeFileSync(path.join(history, `${OTHER_BOARD_IDS[1]}.jsonl`), `${JSON.stringify(line)}\n`)
    expect(otherBoardsProblems(dir)).toEqual([expect.stringMatching(new RegExp(`history/${OTHER_BOARD_IDS[1]}\\.jsonl appeared, named by the id of the other board ${OTHER_BOARD_IDS[1]}\\.$`))])
  })

  it('a folder named by the id of one of them, even an empty one', () => {
    const dir = folderWithOwnBoard()
    fs.mkdirSync(path.join(dir, '.yuriful', 'local', 'naky', 'boards', OTHER_BOARD_IDS[0]), { recursive: true })
    expect(otherBoardsProblems(dir)).toEqual([expect.stringContaining(`boards/${OTHER_BOARD_IDS[0]} appeared, named by the id of the other board ${OTHER_BOARD_IDS[0]}.`)])
  })

  it('without the photo: the two board files are checked, and the test’s own images in assets/ are not the other boards’', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-other-boards-'))
    dirs.push(dir)
    watchFolder(dir)
    fs.mkdirSync(path.join(dir, 'boards'))
    fs.writeFileSync(path.join(dir, 'boards', 'Mine.board.jsonl'), 'mine\n')
    expect(seedWhenOwnBoardExists(dir, 'after', false)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'assets'))).toBe(false)
    fs.mkdirSync(path.join(dir, 'assets'))
    fs.writeFileSync(path.join(dir, 'assets', 'red-0123abcd.png'), 'own image')
    expect(otherBoardsProblems(dir)).toEqual([])
    fs.appendFileSync(path.join(dir, ...otherBoardFiles('after', { photo: false })[0]!.rel.split('/')), ' ')
    expect(otherBoardsProblems(dir)).toEqual([expect.stringMatching(/Other board A\.board\.jsonl was changed\.$/)])
  })

  it('a temporary file holding one of them, whatever its name', () => {
    const dir = folderWithOwnBoard()
    fs.writeFileSync(path.join(dir, 'boards', '.yuriful-tmp-naky-0123456789ab.tmp'), fs.readFileSync(first(dir)))
    expect(otherBoardsProblems(dir)).toEqual([expect.stringContaining(`holds the id of the other board ${OTHER_BOARD_IDS[0]}`)])
  })
})
