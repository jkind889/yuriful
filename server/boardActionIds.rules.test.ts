// @vitest-environment node
/// <reference types="node" />
/**
 * The board list's rename, duplicate and delete carry the id of the row acted on, and the server
 * refuses when the named file now holds another board (the hardening of step 3c-2, rules K1 to K5).
 *
 * K4's target, `boardActionIds.today.json`, is what the three routes answered before the change, for
 * each state of the named file, recorded with a request whose id was the file's (equal) and with one
 * whose id was null: the two gave the same answers and left the same files. A case refused before
 * the change is held to leave the folder exactly as it was; a kept one to leave the files it left.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeSampleBoard, seedBoardFile } from '../src/persistence/manyBoards.testkit.ts'
import type { Action, Answer, Bench, FileState, IdKind } from './boardActionIds.testkit.ts'
import { ACTIONS, CLOCK, FILE, FILE_ID, FILE_STATES, ID_KINDS, OTHER_ID, actionPath, bodyOf, hold, openBench, prepare, snapshotFolder } from './boardActionIds.testkit.ts'
import today from './boardActionIds.today.json'
import { wholeSave, board, note } from './testing.ts'

interface Recorded {
  status: number
  json: Record<string, unknown>
  changed: boolean
  files: string[]
}
const TODAY = today as Record<Action, Record<FileState, Recorded>>

/** K2's sentences, in the style of rename's before. */
const BAD_BODY: Record<Action, string> = {
  rename: 'A rename is JSON with the board’s id and the new title: { "id": "…", "title": "…" }.',
  duplicate: 'A duplicate is JSON with the board’s id: { "id": "…" }.',
  delete: 'A delete is JSON with the board’s id: { "id": "…" }.',
}

const OTHER_BOARD = { ok: false, error: 'other-board' }

/** The files of the folder now, as the recording lists them (a new board's id made the same in every run). */
const filesOf = (dir: string): string[] =>
  (JSON.parse(snapshotFolder(dir)) as Array<[string]>)
    .map(([rel]) => rel)
    .filter((rel) => !rel.endsWith('/'))
    .map((rel) => rel.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, '<new id>'))

let bench: Bench
beforeEach(async () => {
  bench = await openBench()
})
afterEach(async () => {
  await bench.stop()
})

/** One request of `action` with an id of `kind` to the file in `state`; the folder before (bytes and times) and the answer. */
async function run(action: Action, state: FileState, kind: IdKind): Promise<{ before: string; answer: Answer }> {
  prepare(bench.dir, state)
  const before = snapshotFolder(bench.dir)
  const release = hold(bench.dir, state)
  try {
    return { before, answer: await bench.post(actionPath(action), bodyOf(action, kind)) }
  } finally {
    await release()
  }
}

describe('K1 to K4: each action × the request’s id × the state of the named file', () => {
  for (const action of ACTIONS) {
    for (const state of FILE_STATES) {
      for (const kind of ID_KINDS) {
        const bad = kind === 'missing' || kind === 'number' || kind === 'not-json'
        const refusedAsOther = kind === 'different' && state === 'ok'
        const expected = bad ? `400 bad-request` : refusedAsOther ? '409 other-board' : `as before (${TODAY[action][state].status})`
        it(`${action}, id ${kind}, file ${state}: ${expected}`, async () => {
          const { before, answer } = await run(action, state, kind)
          if (bad) {
            // K2: refused before anything is looked at, whatever the file.
            expect(answer).toEqual({ status: 400, json: { ok: false, error: 'bad-request', detail: BAD_BODY[action] } })
            expect(snapshotFolder(bench.dir)).toBe(before)
          } else if (refusedAsOther) {
            // K3: nothing in the folder changes, byte for byte and time for time.
            expect(answer).toEqual({ status: 409, json: OTHER_BOARD })
            expect(snapshotFolder(bench.dir)).toBe(before)
          } else {
            // K4: exactly what the action did before, with the answer it gave.
            const was = TODAY[action][state]
            expect(answer).toEqual({ status: was.status, json: was.json })
            if (was.changed) expect(filesOf(bench.dir)).toEqual(was.files)
            else expect(snapshotFolder(bench.dir)).toBe(before)
          }
        })
      }
    }
  }
})

describe('K3: the board the row showed was renamed away and a new board took its file name', () => {
  const B1 = 'board-one-id'
  const B2 = 'board-two-id'

  /** Board 1 "Sleeves" renamed through the list's route to "Sleeves old"; board 2 made as "Sleeves", which takes `Sleeves.board.jsonl`. */
  async function staleRow(): Promise<void> {
    const v = bench.vault
    const one = await v.save('new', wholeSave(board('Sleeves', [note('n1', 'first board')]), null, 'naky', B1))
    expect(one).toMatchObject({ ok: true, file: 'Sleeves.board.jsonl' })
    expect(await bench.post(actionPath('rename'), JSON.stringify({ id: B1, title: 'Sleeves old' }))).toEqual({ status: 200, json: { ok: true, file: 'Sleeves old.board.jsonl' } })
    const two = await v.save('new', wholeSave(board('Sleeves', [note('n2', 'second board')]), null, 'naky', B2))
    expect(two).toMatchObject({ ok: true, file: 'Sleeves.board.jsonl' })
  }

  it('each action with board 1’s id is refused, and nothing in the folder changes', async () => {
    await staleRow()
    const before = snapshotFolder(bench.dir)
    for (const action of ACTIONS) {
      const body = JSON.stringify({ id: B1, ...(action === 'rename' && { title: 'Renamed from a stale row' }) })
      expect(await bench.post(actionPath(action), body), action).toEqual({ status: 409, json: OTHER_BOARD })
      expect(snapshotFolder(bench.dir), action).toBe(before)
    }
  })

  it('with board 2’s id each action goes through on board 2, and board 1 is untouched', async () => {
    await staleRow()
    const oneBefore = (JSON.parse(snapshotFolder(bench.dir)) as Array<[string, string, number]>).find(([rel]) => rel === 'boards/Sleeves old.board.jsonl')
    expect(await bench.post(actionPath('duplicate'), JSON.stringify({ id: B2 }))).toEqual({ status: 200, json: { ok: true, file: 'Sleeves copy.board.jsonl' } })
    expect(await bench.post(actionPath('rename'), JSON.stringify({ id: B2, title: 'Sleeves new' }))).toEqual({ status: 200, json: { ok: true, file: 'Sleeves new.board.jsonl' } })
    expect(await bench.post(actionPath('delete', 'Sleeves new.board.jsonl'), JSON.stringify({ id: B2 }))).toEqual({ status: 200, json: { ok: true, file: '2026-12-08T10-00-00Z Sleeves new.board.jsonl' } })
    const oneAfter = (JSON.parse(snapshotFolder(bench.dir)) as Array<[string, string, number]>).find(([rel]) => rel === 'boards/Sleeves old.board.jsonl')
    expect(oneAfter).toEqual(oneBefore)
    expect((await bench.vault.list()).boards.map((r) => [r.file, r.id])).toEqual(
      expect.arrayContaining([
        ['Sleeves old.board.jsonl', B1],
        ['Sleeves copy.board.jsonl', expect.any(String)],
      ]),
    )
  })

  it('with null, as a busy or unreadable row sends, each action does what it did before: here, on board 2', async () => {
    await staleRow()
    expect(await bench.post(actionPath('duplicate'), JSON.stringify({ id: null }))).toEqual({ status: 200, json: { ok: true, file: 'Sleeves copy.board.jsonl' } })
    expect(await bench.post(actionPath('delete'), JSON.stringify({ id: null }))).toEqual({ status: 200, json: { ok: true, file: '2026-12-08T10-00-00Z Sleeves.board.jsonl' } })
  })
})

describe('K3: a board the server has already read, whose file another board took while the server ran', () => {
  it('refuses with the old id once the file holds the other board, and acts with the new one', async () => {
    // Read first, so that the server holds the board as last read; then the file is replaced outside Yuriful.
    seedBoardFile(bench.dir, FILE, makeSampleBoard('Sleeves', 'Cover art'), { id: FILE_ID, savedBy: 'naky' }, CLOCK - 60_000)
    expect(await bench.vault.load(FILE)).toMatchObject({ state: 'ok' })
    seedBoardFile(bench.dir, FILE, makeSampleBoard('Sleeves', 'Someone else’s board'), { id: OTHER_ID, savedBy: 'yoru' }, CLOCK - 30_000)
    const before = snapshotFolder(bench.dir)
    for (const action of ACTIONS) {
      expect(await bench.post(actionPath(action), bodyOf(action, 'equal')), action).toEqual({ status: 409, json: OTHER_BOARD })
      expect(snapshotFolder(bench.dir), action).toBe(before)
    }
    expect(await bench.post(actionPath('delete'), JSON.stringify({ id: OTHER_ID }))).toEqual({ status: 200, json: { ok: true, file: `2026-12-08T10-00-00Z ${FILE}` } })
  })
})
