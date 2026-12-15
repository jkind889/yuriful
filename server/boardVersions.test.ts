// @vitest-environment node
/// <reference types="node" />
/** Slice 15, Versions: reading a board's saved history checks the board and writes nothing. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readBoardFile } from '../src/model/boardFile.ts'
import { savedTimeline } from '../src/model/savedVersions.ts'
import { ownBoardFile } from '../src/persistence/testing/otherBoards.ts'
import { boardVersions } from './boardVersions.ts'
import { board, note, picture, putOwn, removeDir, saveOwn, sha, tempDir, wholeSave } from './testing.ts'
import { historyKey, Vault } from './vault.ts'

const dirs: string[] = []
const open: Vault[] = []
afterEach(() => {
  for (const v of open.splice(0)) v.close()
  for (const d of dirs.splice(0)) removeDir(d)
})

/** Every file and folder under `dir` with its bytes and time of last writing. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) {
    const full = path.join(dir, name)
    const st = fs.statSync(full)
    out[name] = st.isDirectory() ? `dir ${st.mtimeMs}` : `${sha(fs.readFileSync(full))} ${st.mtimeMs}`
  }
  return out
}

/** A board with three saves: a note and a picture, the note's words changed, the picture removed. */
async function threeSaves() {
  const dir = tempDir('yuriful-versions-')
  dirs.push(dir)
  const v = await Vault.open(dir, { device: 'naky' })
  open.push(v)
  const states = [board('A', [note('n', 'first words'), picture('p', 'imageid1')]), board('A', [note('n', 'second words'), picture('p', 'imageid1')]), board('A', [note('n', 'second words')])]
  let base: string | null = null
  for (const [i, s] of states.entries()) {
    const req = wholeSave(s, base, 'naky')
    if (i === 0) expect(await putOwn(v, { id: 'imageid1', name: 'cover.png', type: 'image/png', bytes: new Uint8Array([1, 2, 3]) }, { base: null, ids: ['imageid1'] })).toMatchObject({ ok: true })
    expect(await saveOwn(v, req)).toMatchObject({ ok: true })
    base = req.rev
  }
  const file = ownBoardFile(dir)!
  return { dir, v, file, states, history: path.join(dir, '.yuriful', 'local', 'naky', 'history', `${historyKey('board-1')}.jsonl`) }
}

describe('boardVersions', () => {
  it('answers every save oldest first, replays each exactly, and names a picture the board no longer has', async () => {
    const { dir, v, file, states } = await threeSaves()
    const before = snapshot(dir)
    const got = await boardVersions(v, file, 'board-1')
    expect(got.entries.map((e) => e.author)).toEqual([0, 1, 2].map(() => ({ kind: 'person', device: 'naky' })))
    expect(got.images).toEqual([['imageid1', fs.readdirSync(path.join(dir, 'assets')).find((f) => f.includes('imageid1'))]])
    const at = savedTimeline(got.entries)
    for (const i of [2, 0, 1, 2]) expect(at(i)).toEqual(states[i])
    expect(snapshot(dir)).toEqual(before)
  })

  it('writes nothing when the board was changed outside Yuriful since its last save', async () => {
    const { dir, v, file, states } = await threeSaves()
    const changed = wholeSave(board('A', [note('n', 'edited in another program')]), null, 'naky')
    fs.writeFileSync(path.join(dir, 'boards', file), changed.text)
    const before = snapshot(dir)
    expect((await boardVersions(v, file, 'board-1')).entries).toHaveLength(states.length)
    expect(snapshot(dir)).toEqual(before)
  })

  it('refuses another board, a file that is gone, an unreadable board and a broken history, writing nothing', async () => {
    const { dir, v, file, history } = await threeSaves()
    const before = snapshot(dir)
    await expect(boardVersions(v, file, 'board-2')).rejects.toMatchObject({ reason: 'other', message: 'This file now holds a different board. Open the board again to see its versions.' })
    for (const name of ['Missing.board.jsonl', `../${file}`, 'notes.md']) await expect(boardVersions(v, name, 'board-1')).rejects.toMatchObject({ reason: 'gone' })
    expect(snapshot(dir)).toEqual(before)

    fs.appendFileSync(history, '{"v":1,"at":5,"author":{"kind":"unrecorded"},"base":"x","rev":"y","ops":[{"op":"remove","stack":"object","id":"gone"}]}\n')
    const broken = snapshot(dir)
    await expect(boardVersions(v, file, 'board-1')).rejects.toMatchObject({ reason: 'broken', message: expect.stringContaining('history of this board is damaged') })
    expect(snapshot(dir)).toEqual(broken) // not set aside or repaired

    fs.writeFileSync(path.join(dir, 'boards', file), 'not a board\n')
    expect(readBoardFile('not a board\n').ok).toBe(false)
    await expect(boardVersions(v, file, 'board-1')).rejects.toMatchObject({ reason: 'unreadable' })
  })

  it('answers an empty list for a board this computer has no history of', async () => {
    const { dir, v, file, history } = await threeSaves()
    fs.rmSync(history)
    expect(await boardVersions(v, file, 'board-1')).toEqual({ entries: [], images: [] })
    expect(fs.existsSync(path.join(dir, '.yuriful', 'local', 'naky', 'history', path.basename(history)))).toBe(false)
  })
})
