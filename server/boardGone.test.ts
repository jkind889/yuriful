// @vitest-environment node
/// <reference types="node" />
/**
 * S5 (rules 34 and 35, second review of step 2c): a save that expects a board where there is none
 * any more is refused as a change made outside Yuriful, with nothing written.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ownBoardFiles } from '../src/persistence/testing/otherBoards.ts'
import { board, note, removeDir, saveOwn, tempDir, wholeSave } from './testing.ts'
import { Vault } from './vault.ts'

const dirs: string[] = []
const open: Vault[] = []
afterEach(() => {
  for (const v of open.splice(0)) v.close()
  for (const d of dirs.splice(0)) removeDir(d)
})

async function openVault(): Promise<{ dir: string; v: Vault }> {
  const dir = tempDir('yuriful-gone-')
  dirs.push(dir)
  const v = await Vault.open(dir, { device: 'naky' })
  open.push(v)
  return { dir, v }
}

/** The test's own board files: in the second shape of the recording, every board file but the two other boards. */
const boardFiles = (dir: string) => ownBoardFiles(dir)

describe('S5: a board file that is gone (rules 34 and 35)', () => {
  it('a save made against a board whose file was moved out of boards/ is an outside change, and nothing is written', async () => {
    const { dir, v } = await openVault()
    const first = wholeSave(board('A'), null, 'naky')
    expect(await saveOwn(v, first)).toMatchObject({ ok: true })
    fs.renameSync(path.join(dir, 'boards', 'A.board.jsonl'), path.join(dir, 'A.board.jsonl'))
    const linesBefore = (await v.history('A.board.jsonl')).length

    // The tab still names the file it loaded (Slice 3 plan, group 5: a board changed outside).
    expect(await v.save('A.board.jsonl', wholeSave(board('A', [note('n', 'after')]), first.rev, 'naky'))).toEqual({ ok: false, error: 'conflict', outside: true })
    expect(boardFiles(dir)).toEqual([])
    expect((await v.history('A.board.jsonl')).length).toBe(linesBefore)
  })

  it('an image sent against a board that is gone is refused the same way, and not written', async () => {
    const { dir, v } = await openVault()
    const first = wholeSave(board('A'), null, 'naky')
    await saveOwn(v, first)
    fs.rmSync(path.join(dir, 'boards', 'A.board.jsonl'))
    const answer = await v.putImage({ id: 'imageid1', name: 'a.png', type: 'image/png', bytes: new Uint8Array([1]) }, { base: first.rev, ids: ['imageid1'] }, 'A.board.jsonl')
    expect(answer).toEqual({ ok: false, error: 'conflict', outside: true })
    expect(fs.readdirSync(path.join(dir, 'assets'))).toEqual([])
  })

  it('a save expecting no board where there is none is not refused, as before', async () => {
    const { dir, v } = await openVault()
    expect(await saveOwn(v, wholeSave(board('A'), null, 'naky'))).toMatchObject({ ok: true })
    expect(boardFiles(dir)).toEqual(['A.board.jsonl'])
  })

  it('a save expecting no board where this Yuriful wrote one is refused as before: in another tab', async () => {
    const { v } = await openVault()
    await saveOwn(v, wholeSave(board('A'), null, 'naky'))
    expect(await saveOwn(v, wholeSave(board('B'), null, 'naky'))).toEqual({ ok: false, error: 'conflict', outside: false })
  })
})
