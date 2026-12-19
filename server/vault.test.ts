// @vitest-environment node
/// <reference types="node" />
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { applyOps, diffBoards } from '../src/model/ops.ts'
import type { BoardState } from '../src/model/ops.ts'
import { compactOps } from '../src/model/opsCompact.ts'
import { isOtherReadingFile } from '../src/persistence/readingFiles.testkit.ts'
import { isOtherBoardFile, ownBoardFile } from '../src/persistence/testing/otherBoards.ts'
import { deviceName, VaultError } from './local.ts'
import { EMPTY, board, holdExclusively, loadOwn, note, ownHistory, picture, putOwn, removeDir, saveOwn, sha, tempDir, wholeSave } from './testing.ts'
import { Vault } from './vault.ts'
import type { SaveStep } from './vault.ts'

const dirs: string[] = []
const open: Vault[] = []
afterEach(() => {
  for (const v of open.splice(0)) v.close()
  for (const d of dirs.splice(0)) removeDir(d)
})

const folder = () => {
  const d = tempDir()
  dirs.push(d)
  return d
}

async function openVault(dir: string, opts: Parameters<typeof Vault.open>[1] = {}): Promise<Vault> {
  const v = await Vault.open(dir, { device: 'naky', ...opts })
  open.push(v)
  return v
}

/** A vault whose next save stops after `step` and never goes further, as a process that died there. */
async function dyingVault(dir: string, step: SaveStep): Promise<{ vault: Vault; died: Promise<void> }> {
  let armed: SaveStep | null = step
  let signal!: () => void
  const died = new Promise<void>((resolve) => (signal = resolve))
  const vault = await Vault.open(dir, {
    device: 'naky',
    onStep: (s) => {
      if (s !== armed) return
      armed = null
      vault.abandon()
      signal()
      return new Promise<never>(() => {})
    },
  })
  return { vault, died }
}

/** The test's own board file's text (in the second shape of the recording, not one of the two other boards). */
const boardText = (dir: string) => fs.readFileSync(path.join(dir, 'boards', ownBoardFile(dir)!), 'utf8')
/** Everything in boards/, temporary files included, but the two other boards of the recording (which the end of each test checks). */
// The two other boards and their reading files (Slice 4, step 4c) are the recording's, not the test's.
const boardsListing = (dir: string) => fs.readdirSync(path.join(dir, 'boards')).filter((n) => !isOtherBoardFile(n) && !isOtherReadingFile(n))
const historyOf = (dir: string) => ownHistory(dir, 'naky')
const local = (dir: string, ...rest: string[]) => path.join(dir, '.yuriful', 'local', 'naky', ...rest)

describe('opening a folder (rules 2, 6, 6a, 22b)', () => {
  it('creates a folder that does not exist, with boards/, assets/, stash/, this computer’s folder and the .gitignore of rule 6a', async () => {
    const dir = path.join(folder(), 'new vault')
    const v = await openVault(dir)
    expect(fs.readdirSync(dir).sort()).toEqual(['.yuriful', 'AGENTS.md', 'assets', 'boards', 'stash'])
    expect(fs.readFileSync(path.join(dir, '.yuriful', 'local', '.gitignore'), 'utf8')).toBe('*\n')
    expect(JSON.parse(fs.readFileSync(local(dir, 'state.json'), 'utf8'))).toEqual({ format: 1, device: 'naky' })
    expect(fs.readFileSync(local(dir, 'token'), 'utf8').trim()).toBe(v.token)
    expect(v.token).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.parse(fs.readFileSync(local(dir, 'running.json'), 'utf8'))).toMatchObject({ pid: process.pid })
  })

  it('does not create a new stash over a legacy capture folder on startup', async () => {
    const dir = folder()
    fs.mkdirSync(path.join(dir, 'boards'))
    fs.mkdirSync(path.join(dir, 'inbox'))
    await openVault(dir)
    expect(fs.existsSync(path.join(dir, 'stash'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'inbox'))).toBe(true)
  })

  it('refuses a folder that holds other files, writing nothing, and opens it with init', async () => {
    const dir = folder()
    fs.writeFileSync(path.join(dir, 'notes.md'), 'mine')
    await expect(Vault.open(dir, { device: 'naky' })).rejects.toMatchObject({ code: 'not-a-vault' })
    expect(fs.readdirSync(dir)).toEqual(['notes.md'])
    await openVault(dir, { init: true })
    expect(fs.existsSync(path.join(dir, 'boards'))).toBe(true)
  })

  it('opens a folder that holds only boards/ (a vault synced from another computer)', async () => {
    const dir = folder()
    fs.mkdirSync(path.join(dir, 'boards'))
    fs.writeFileSync(path.join(dir, 'boards', 'stray.txt'), 'x')
    await openVault(dir)
  })

  it('keeps one token per computer across starts, and another for another device', async () => {
    const dir = folder()
    const first = await openVault(dir)
    first.close()
    const again = await openVault(dir)
    expect(again.token).toBe(first.token)
    const yoru = await openVault(dir, { device: 'yoru' })
    expect(yoru.token).not.toBe(first.token)
  })

  it('refuses this computer’s files written by a newer Yuriful', { tags: ['base-only'] }, async () => {
    const dir = folder()
    fs.mkdirSync(local(dir), { recursive: true })
    fs.writeFileSync(local(dir, 'state.json'), JSON.stringify({ format: 2, device: 'naky' }))
    await expect(Vault.open(dir, { device: 'naky' })).rejects.toMatchObject({ code: 'newer-local' })
  })

  it('names the device in lower case without .local, as a name every file system takes (rule 22)', { tags: ['base-only'] }, () => {
    expect(deviceName('Yoru.local')).toBe('yoru')
    expect(deviceName('NAKY')).toBe('naky')
    expect(deviceName('Mars’s PC: 2')).toBe('mars-s-pc-2')
    expect(deviceName('...')).toBe('this-computer')
  })
})

describe('one Yuriful per vault per computer (rule 5)', () => {
  it('refuses a second start naming the first, and starts once the first has stopped', async () => {
    const dir = folder()
    const first = await openVault(dir)
    first.announce(4321)
    const refused = await Vault.open(dir, { device: 'naky' }).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(VaultError)
    expect((refused as VaultError).message).toContain('http://127.0.0.1:4321')
    first.close()
    expect(fs.existsSync(local(dir, 'running.json'))).toBe(false)
    await openVault(dir)
  })

  it('is not blocked by a mark left by a server that died in this process', async () => {
    const dir = folder()
    const first = await openVault(dir)
    first.abandon()
    expect(fs.existsSync(local(dir, 'running.json'))).toBe(true)
    await openVault(dir)
  })

  it('is not blocked by a mark of a process that has ended, or one written on another computer', async () => {
    const dir = folder()
    await openVault(dir).then((v) => v.close())
    const ended = spawnSync(process.execPath, ['-e', '0'])
    fs.writeFileSync(local(dir, 'running.json'), JSON.stringify({ pid: ended.pid, host: os.hostname(), instance: 'x' }))
    ;(await openVault(dir)).close()
    fs.writeFileSync(local(dir, 'running.json'), JSON.stringify({ pid: process.pid, host: 'another-computer', instance: 'x' }))
    await openVault(dir)
  })

  it('counts a live process’s mark only while something answers on its port', async () => {
    const dir = folder()
    await openVault(dir).then((v) => v.close())
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'])
    const listener = net.createServer()
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
    const port = (listener.address() as net.AddressInfo).port
    try {
      fs.writeFileSync(local(dir, 'running.json'), JSON.stringify({ pid: child.pid, host: os.hostname(), instance: 'x', port }))
      await expect(Vault.open(dir, { device: 'naky' })).rejects.toMatchObject({ code: 'running' })
      await new Promise<void>((resolve) => listener.close(() => resolve()))
      await openVault(dir)
    } finally {
      child.kill()
      listener.close()
    }
  })
})

describe('a save cut short, at the vault (the grid, row by row)', () => {
  async function savedOnce(dir: string): Promise<{ rev: string; first: BoardState }> {
    const v = await openVault(dir)
    const first = board('First', [note('n1', 'one')])
    const req = wholeSave(first, null, 'naky')
    expect(await saveOwn(v, req)).toMatchObject({ ok: true })
    v.close()
    return { rev: req.rev, first }
  }

  it('row 1: an image written and nothing else leaves the board and history alone; the next start has nothing to do', async () => {
    const dir = folder()
    const { rev } = await savedOnce(dir)
    const { vault, died } = await dyingVault(dir, 'image')
    void putOwn(vault, { id: 'imageid1234', name: 'cover.png', type: 'image/png', bytes: new Uint8Array([1, 2, 3]) }, { base: rev, ids: [] })
    await died
    expect(fs.readdirSync(path.join(dir, 'assets'))).toEqual(['cover-imageid1234.png'])
    const before = boardText(dir)
    const next = await openVault(dir)
    expect(boardText(dir)).toBe(before)
    expect(historyOf(dir)).toHaveLength(1)
    expect((await loadOwn(next)).state).toBe('ok')
  })

  it('row 2: a stray temporary board file is removed at the next start and the old board kept', async () => {
    const dir = folder()
    const { rev } = await savedOnce(dir)
    const { vault, died } = await dyingVault(dir, 'temp')
    void saveOwn(vault, wholeSave(board('Second'), rev, 'naky'))
    await died
    expect(boardsListing(dir).length).toBe(3) // the board, its reading file and the temporary file
    await openVault(dir)
    expect(boardsListing(dir)).toEqual(['First.board.jsonl', 'First.md'])
    expect(sha(boardText(dir))).toBe(rev)
    expect(historyOf(dir)).toHaveLength(1)
  })

  it('row 3: a board moved into place without its line is recorded at the next start, author not recorded', async () => {
    const dir = folder()
    const { rev, first } = await savedOnce(dir)
    const second = board('First', [note('n1', 'one, then more')])
    const { vault, died } = await dyingVault(dir, 'move')
    void saveOwn(vault, wholeSave(second, rev, 'naky'))
    await died
    expect(historyOf(dir)).toHaveLength(1)
    await openVault(dir)
    const lines = historyOf(dir)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatchObject({ author: { kind: 'unrecorded' }, base: rev, rev: sha(boardText(dir)) })
    expect(diffBoards(applyOps(first, lines[1]!.ops), second)).toEqual([])
  })

  it('row 4: a line written before the copy refreshes the copy at the next start, adding no line', async () => {
    const dir = folder()
    const { rev } = await savedOnce(dir)
    const req = wholeSave(board('First', [note('n1', 'two')]), rev, 'naky')
    const { vault, died } = await dyingVault(dir, 'history')
    void saveOwn(vault, req)
    await died
    expect(sha(fs.readFileSync(local(dir, 'boards', 'board-1.board.jsonl')))).toBe(rev)
    await openVault(dir)
    expect(historyOf(dir)).toHaveLength(2)
    expect(sha(fs.readFileSync(local(dir, 'boards', 'board-1.board.jsonl')))).toBe(req.rev)
  })

  it('row 5: a save complete but unanswered is found by the next save from the same tab (rule 19)', async () => {
    const dir = folder()
    const { rev } = await savedOnce(dir)
    const lost = wholeSave(board('First', [note('n1', 'lost answer')]), rev, 'naky')
    const { vault, died } = await dyingVault(dir, 'answer')
    void saveOwn(vault, lost)
    await died
    const next = await openVault(dir)
    expect(historyOf(dir)).toHaveLength(2)
    const after = wholeSave(board('First', [note('n1', 'carried on')]), rev, 'naky')
    expect(await saveOwn(next, after)).toMatchObject({ ok: false, error: 'conflict' })
    expect(await saveOwn(next, { ...after, mine: [lost.rev] })).toMatchObject({ ok: true, rev: after.rev })
    expect(historyOf(dir).map((l) => l.base)).toEqual([null, rev, lost.rev])
  })

  it('a history line cut short while it was written is removed at the next start, and the board recorded', async () => {
    const dir = folder()
    const { rev } = await savedOnce(dir)
    const historyFile = local(dir, 'history', 'board-1.jsonl')
    fs.appendFileSync(historyFile, '{"v":1,"at":1,"auth')
    fs.writeFileSync(path.join(dir, 'boards', 'First.board.jsonl'), wholeSave(board('First', [note('n1', 'edited')]), rev, 'naky').text)
    await openVault(dir)
    const lines = historyOf(dir)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatchObject({ base: rev, author: { kind: 'unrecorded' } })
    expect(fs.readFileSync(historyFile, 'utf8').endsWith('\n')).toBe(true)
  })

  it('a history that cannot be read is kept beside under another name, and a new one starts from an empty board', async () => {
    const dir = folder()
    await savedOnce(dir)
    const historyFile = local(dir, 'history', 'board-1.jsonl')
    fs.writeFileSync(historyFile, 'not a history line\n')
    await openVault(dir)
    expect(fs.readdirSync(local(dir, 'history')).some((n) => n.startsWith('board-1.jsonl.unreadable-'))).toBe(true)
    const lines = historyOf(dir)
    expect(lines).toHaveLength(1)
    expect(lines[0]!.base).toBeNull()
  })
})

describe('saving (rules 14 to 22)', () => {
  const big = (moved = -1): BoardState =>
    board(
      'Big',
      Array.from({ length: 500 }, (_, i) => note(`n${i}`, `note ${i}`, i === moved ? 999 : i)),
    )

  it('rule 14a: an ordinary save of one moved item on a 500-item board writes exactly the revision the tab named, and records the tab’s operations', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const first = wholeSave(big(), null, 'naky')
    await saveOwn(v, first)
    const timings: number[] = []
    let base = first.rev
    let before = big()
    for (let i = 0; i < 20; i++) {
      const after = big(i)
      const ops = diffBoards(before, after)
      const rev = sha(writeBoardFile(after, { id: 'board-1', savedBy: 'naky' })!)
      const started = performance.now()
      const answer = await saveOwn(v, { base, rev, ops: compactOps(ops) })
      timings.push(performance.now() - started)
      expect(answer).toEqual({ ok: true, rev, file: 'Big.board.jsonl' })
      base = rev
      before = after
    }
    expect(sha(boardText(dir))).toBe(base)
    const lines = historyOf(dir)
    expect(lines).toHaveLength(21)
    expect(lines[20]!.ops).toEqual(diffBoards(big(18), big(19)))
    timings.sort((a, b) => a - b)
    console.log(`M3: ordinary save of one moved item, 500 items: median ${timings[10]!.toFixed(1)} ms, slowest ${timings[19]!.toFixed(1)} ms (disk flushes included)`)
  })

  it('rule 14a: operations that do not give the named revision ask for the whole board, writing nothing', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const first = wholeSave(board('A', [note('n1', 'x')]), null, 'naky')
    await saveOwn(v, first)
    const before = boardText(dir)
    const target = wholeSave(board('A', [note('n1', 'y')]), first.rev, 'naky')
    const wrong = diffBoards(board('A', [note('n1', 'x')]), board('A', [note('n1', 'z')]))
    expect(await saveOwn(v, { base: first.rev, rev: target.rev, ops: compactOps(wrong) })).toEqual({ ok: false, error: 'need-board' })
    expect(await saveOwn(v, { base: first.rev, rev: target.rev, ops: [{ op: 'nonsense' }] })).toEqual({ ok: false, error: 'need-board' })
    expect(boardText(dir)).toBe(before)
    expect(historyOf(dir)).toHaveLength(1)
  })

  it('rule 21: operations sent with a whole board that would give another board are not recorded; the history still ends on the stored board', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const a = board('A', [note('n1', 'x')])
    const first = wholeSave(a, null, 'naky')
    await saveOwn(v, first)
    const stored = board('A', [note('n1', 'y')])
    // Operations that apply cleanly to the board before, but give a different board from the one sent.
    const elsewhere = diffBoards(a, board('A', [note('n1', 'z'), note('n2', 'extra')]))
    const save = wholeSave(stored, first.rev, 'naky')
    expect(await saveOwn(v, { ...save, ops: compactOps(elsewhere) })).toMatchObject({ ok: true, rev: save.rev })
    const lines = historyOf(dir)
    expect(lines).toHaveLength(2)
    const end = lines.reduce<BoardState>((state, line) => applyOps(state, line.ops), EMPTY)
    const file = readBoardFile(boardText(dir))
    if (!file.ok) throw new Error(file.detail)
    expect(diffBoards(end, file.board)).toEqual([])
    expect(lines[1]!.ops).toEqual(diffBoards(a, stored))
  })

  it('refuses a whole board that is not the revision it names, or not written the way Yuriful writes one', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const req = wholeSave(board('A'), null, 'naky')
    expect(await saveOwn(v, { ...req, rev: sha('other') })).toMatchObject({ ok: false, error: 'bad-request' })
    const spaced = req.text.replace('"title":', '"title": ')
    expect(await saveOwn(v, { base: null, rev: sha(spaced), text: spaced })).toMatchObject({ ok: false, error: 'unstorable' })
    expect(await saveOwn(v, { base: null, rev: 'abc', text: req.text })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(boardsListing(dir)).toEqual([])
  })

  it('rule 15: names every image the vault lacks, writing nothing', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const req = wholeSave(board('A', [picture('p1', 'asset-one'), picture('p2', 'asset-two')]), null, 'naky')
    expect(await saveOwn(v, req)).toEqual({ ok: false, error: 'missing', ids: ['asset-one', 'asset-two'] })
    expect(boardsListing(dir)).toEqual([])
  })

  it('rule 15 and rule 12 (rule 5): an image whose file is already there is not written again, and two ids that share their first eight characters get two files', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const one = { id: '3f2a9c1e-6000', name: 'a.png', type: 'image/png', bytes: new Uint8Array([1]) }
    const two = { id: '3f2a9c1e-7000', name: 'b.png', type: 'image/png', bytes: new Uint8Array([2]) }
    const ids = [one.id, two.id]
    expect(await putOwn(v, one, { base: null, ids })).toEqual({ ok: true, file: 'a-3f2a9c1e6000.png' })
    expect(await putOwn(v, two, { base: null, ids })).toEqual({ ok: true, file: 'b-3f2a9c1e7000.png' })
    expect(await putOwn(v, { ...one, name: 'other.png', bytes: new Uint8Array([9]) }, { base: null, ids })).toEqual({ ok: true, file: 'a-3f2a9c1e6000.png' })
    expect([...fs.readFileSync(path.join(dir, 'assets', 'a-3f2a9c1e6000.png'))]).toEqual([1])
    // A file renamed by hand, its whole id kept, is still the image's file.
    fs.renameSync(path.join(dir, 'assets', 'b-3f2a9c1e7000.png'), path.join(dir, 'assets', 'renamed-3f2a9c1e7000.png'))
    expect(await putOwn(v, two, { base: null, ids })).toEqual({ ok: true, file: 'renamed-3f2a9c1e7000.png' })
    expect(fs.readdirSync(path.join(dir, 'assets')).sort()).toEqual(['a-3f2a9c1e6000.png', 'renamed-3f2a9c1e7000.png'])
    expect(await saveOwn(v, wholeSave(board('A', [picture('p1', one.id), picture('p2', two.id)]), null, 'naky'))).toMatchObject({ ok: true })
    const loaded = await loadOwn(v)
    expect(loaded.state === 'ok' && loaded.images).toEqual([
      [one.id, 'a-3f2a9c1e6000.png'],
      [two.id, 'renamed-3f2a9c1e7000.png'],
    ])
  })

  it('rule 12 (rule 7): a file holding only the beginning of an id is never taken for that image; a file of its own is written beside it', async () => {
    const dir = folder()
    const v = await openVault(dir)
    fs.writeFileSync(path.join(dir, 'assets', 'cover-3f2a9c1e.png'), new Uint8Array([7]))
    const detail = { id: '3f2a9c1e-77bb', name: 'detail.png', type: 'image/png', bytes: new Uint8Array([2]) }
    expect(await putOwn(v, detail, { base: null, ids: [detail.id] })).toEqual({ ok: true, file: 'detail-3f2a9c1e77bb.png' })
    expect([...fs.readFileSync(path.join(dir, 'assets', 'detail-3f2a9c1e77bb.png'))]).toEqual([2])
    await saveOwn(v, wholeSave(board('A', [picture('p2', detail.id)]), null, 'naky'))
    fs.rmSync(path.join(dir, 'assets', 'detail-3f2a9c1e77bb.png')) // not arrived yet on this computer
    const loaded = await loadOwn(v)
    expect(loaded.state === 'ok' && loaded.images).toEqual([[detail.id, null]])
  })

  it('rule 12 (rule 6): an image that cannot have a file of its own is refused with a reason and nothing is written', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const assets = () => fs.readdirSync(path.join(dir, 'assets')).sort()
    const image = (id: string, name = 'a.png') => ({ id, name, type: 'image/png', bytes: new Uint8Array([1]) })
    const refused = { ok: false, error: 'unstorable', detail: expect.any(String) }
    // An id with no letter or digit.
    expect(await putOwn(v, image('---'), { base: null, ids: ['---'] })).toEqual(refused)
    // An id with the letters and digits of another image of the board being saved, whichever comes first.
    expect(await putOwn(v, image('a-1'), { base: null, ids: ['a-1', 'a1'] })).toEqual(refused)
    expect(await putOwn(v, image('a1'), { base: null, ids: ['a-1', 'a1'] })).toEqual(refused)
    expect(assets()).toEqual([])
    // An id two files already hold: neither is the image's file, and no third is written.
    fs.writeFileSync(path.join(dir, 'assets', 'x-b2.png'), new Uint8Array([3]))
    fs.writeFileSync(path.join(dir, 'assets', 'y-b2.png'), new Uint8Array([4]))
    expect(await putOwn(v, image('b2', 'z.png'), { base: null, ids: ['b2'] })).toEqual(refused)
    expect(assets()).toEqual(['x-b2.png', 'y-b2.png'])
    // An id made by hand too long for a file name.
    expect(await putOwn(v, image('c'.repeat(300)), { base: null, ids: ['c'.repeat(300)] })).toEqual(refused)
    expect(assets()).toEqual(['x-b2.png', 'y-b2.png'])
  })

  it('rule 15: an image sent against a board that has changed is refused and not written', async () => {
    const dir = folder()
    const v = await openVault(dir)
    await saveOwn(v, wholeSave(board('A'), null, 'naky'))
    const answer = await putOwn(v, { id: 'imageid1', name: 'a.png', type: 'image/png', bytes: new Uint8Array([1]) }, { base: null, ids: [] })
    expect(answer).toMatchObject({ ok: false, error: 'conflict', outside: false })
    expect(fs.readdirSync(path.join(dir, 'assets'))).toEqual([])
  })

  it('rule 34: a conflict says whether the board there was written by this Yuriful or changed outside it', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const first = wholeSave(board('A'), null, 'naky')
    await saveOwn(v, first)
    const second = wholeSave(board('A', [note('n', 'b')]), first.rev, 'naky')
    await saveOwn(v, second)
    expect(await saveOwn(v, wholeSave(board('C'), first.rev, 'naky'))).toEqual({ ok: false, error: 'conflict', outside: false })
    fs.writeFileSync(path.join(dir, 'boards', 'A.board.jsonl'), wholeSave(board('Outside'), null, 'naky').text)
    expect(await saveOwn(v, wholeSave(board('C'), second.rev, 'naky'))).toEqual({ ok: false, error: 'conflict', outside: true })
  })

  it('rule 22f: after a tool changed only the line endings, saving the same board writes plain line feeds and no line', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const first = wholeSave(board('A', [note('n', 'x')]), null, 'naky')
    await saveOwn(v, first)
    const file = path.join(dir, 'boards', 'A.board.jsonl')
    fs.writeFileSync(file, first.text.replace(/\n/g, '\r\n'))
    const crlf = sha(fs.readFileSync(file))
    expect(await saveOwn(v, { ...first, base: crlf })).toMatchObject({ ok: true, rev: first.rev })
    expect(fs.readFileSync(file, 'utf8')).toBe(first.text)
    expect(historyOf(dir)).toHaveLength(1)
  })

  it('rule 17: a board file held by another program fails as busy once the wait is over, with the board, history and temporary file as they were', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows refuses to replace a file another program holds open')
    const dir = folder()
    const v = await openVault(dir, { busyWaitMs: 300 })
    const first = wholeSave(board('A'), null, 'naky')
    await saveOwn(v, first)
    const reading = fs.readFileSync(path.join(dir, 'boards', 'A.md'))
    const fd = fs.openSync(path.join(dir, 'boards', 'A.board.jsonl'), 'r')
    try {
      const started = Date.now()
      expect(await saveOwn(v, wholeSave(board('B'), first.rev, 'naky'))).toEqual({ ok: false, error: 'busy', file: 'A.board.jsonl' })
      expect(Date.now() - started).toBeGreaterThanOrEqual(300)
    } finally {
      fs.closeSync(fd)
    }
    expect(boardsListing(dir)).toEqual(['A.board.jsonl', 'A.md'])
    expect(fs.readFileSync(path.join(dir, 'boards', 'A.md')).equals(reading)).toBe(true)
    expect(sha(boardText(dir))).toBe(first.rev)
    expect(historyOf(dir)).toHaveLength(1)
  })

  it('rules 21 and 22d: a board file written on another computer is recorded as that device’s, from the end of this history', async () => {
    const dir = folder()
    const v = await openVault(dir)
    const first = wholeSave(board('A'), null, 'naky')
    await saveOwn(v, first)
    const yoru = wholeSave(board('A', [note('n', 'from yoru')]), first.rev, 'yoru')
    fs.writeFileSync(path.join(dir, 'boards', 'A.board.jsonl'), yoru.text)
    expect((await loadOwn(v)).state).toBe('ok')
    const lines = historyOf(dir)
    expect(lines[1]).toMatchObject({ author: { kind: 'person', device: 'yoru' }, base: first.rev, rev: yoru.rev })
    expect(diffBoards(applyOps(applyOps(EMPTY, lines[0]!.ops), lines[1]!.ops), readBoardFile(yoru.text).ok ? board('A', [note('n', 'from yoru')]) : EMPTY)).toEqual([])
  })
})

describe('a board that arrives while a save is under way (rule 14, checked again before the move)', () => {
  /** A vault whose next save runs `arrive` once its temporary file is written. */
  async function arrivingVault(dir: string, arrive: () => void | Promise<void>, busyWaitMs = 2000) {
    let armed = false
    const v = await openVault(dir, {
      busyWaitMs,
      onStep: async (s) => {
        if (s !== 'temp' || !armed) return
        armed = false
        await arrive()
      },
    })
    return { v, arm: () => (armed = true) }
  }
  const temps = (dir: string) => fs.readdirSync(path.join(dir, 'boards')).filter((n) => n.startsWith('.yuriful-tmp-'))
  const fromYoru = (state: BoardState) => writeBoardFile(state, { id: 'board-1', savedBy: 'yoru' })!

  it('a board written by another computer after the check is kept byte for byte; the save is a conflict and the arrival is recorded', async () => {
    const dir = folder()
    const arriving = fromYoru(board('A', [note('n1', 'from yoru')]))
    const { v, arm } = await arrivingVault(dir, () => fs.writeFileSync(path.join(dir, 'boards', 'A.board.jsonl'), arriving))
    const first = wholeSave(board('A', [note('n1', 'x')]), null, 'naky')
    await saveOwn(v, first)
    arm()
    expect(await saveOwn(v, wholeSave(board('A', [note('n1', 'mine')]), first.rev, 'naky'))).toEqual({ ok: false, error: 'conflict', outside: true })
    expect(fs.readFileSync(path.join(dir, 'boards', 'A.board.jsonl'), 'utf8')).toBe(arriving)
    expect(temps(dir)).toEqual([])
    expect(await loadOwn(v)).toMatchObject({ state: 'ok', rev: sha(arriving) })
    const lines = historyOf(dir)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatchObject({ base: first.rev, rev: sha(arriving), author: { kind: 'person', device: 'yoru' } })
  })

  it('a new board is not placed when a board file appeared after the check', async () => {
    const dir = folder()
    const arriving = fromYoru(board('Theirs'))
    const { v, arm } = await arrivingVault(dir, () => fs.writeFileSync(path.join(dir, 'boards', 'Theirs.board.jsonl'), arriving))
    arm()
    expect(await saveOwn(v, wholeSave(board('Mine'), null, 'naky'))).toMatchObject({ ok: false, error: 'conflict' })
    expect(boardsListing(dir)).toEqual(['Theirs.board.jsonl'])
    expect(fs.readFileSync(path.join(dir, 'boards', 'Theirs.board.jsonl'), 'utf8')).toBe(arriving)
    expect(await loadOwn(v)).toMatchObject({ state: 'ok', rev: sha(arriving) })
    expect(historyOf(dir).map((l) => l.author)).toEqual([{ kind: 'person', device: 'yoru' }])
  })

  it('a board file held, changed and let go during the wait is kept: a conflict, not a move over it', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows refuses to replace a file another program holds open')
    const dir = folder()
    const arriving = fromYoru(board('A', [note('n1', 'synced in')]))
    const target = path.join(dir, 'boards', 'A.board.jsonl')
    const { v, arm } = await arrivingVault(dir, () => {
      // A sync tool holds the file, writes the version that arrived through its handle, then lets go.
      const fd = fs.openSync(target, 'r+')
      setTimeout(() => {
        fs.ftruncateSync(fd, 0)
        fs.writeSync(fd, arriving, 0)
        fs.closeSync(fd)
      }, 300)
    })
    const first = wholeSave(board('A', [note('n1', 'x')]), null, 'naky')
    await saveOwn(v, first)
    arm()
    expect(await saveOwn(v, wholeSave(board('A', [note('n1', 'mine')]), first.rev, 'naky'))).toMatchObject({ ok: false, error: 'conflict' })
    expect(fs.readFileSync(target, 'utf8')).toBe(arriving)
    expect(temps(dir)).toEqual([])
    await loadOwn(v)
    expect(historyOf(dir).at(-1)).toMatchObject({ rev: sha(arriving), author: { kind: 'person', device: 'yoru' } })
  })
})

describe('a board file another program holds so that it cannot even be read (rule 24)', () => {
  it('a load and a list answer busy, a save answers busy writing nothing, and all go on once it is let go', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows lets a program hold a file so that nothing else can read it')
    const dir = folder()
    const v = await openVault(dir, { busyWaitMs: 300 })
    const first = wholeSave(board('A', [note('n1', 'x')]), null, 'naky')
    await saveOwn(v, first)
    const reading = fs.readFileSync(path.join(dir, 'boards', 'A.md'))
    const release = await holdExclusively(path.join(dir, 'boards', 'A.board.jsonl'))
    try {
      expect(await loadOwn(v)).toEqual({ state: 'busy', device: 'naky', file: 'A.board.jsonl' })
      expect((await v.list()).boards.find((r) => r.file === 'A.board.jsonl')).toEqual({ file: 'A.board.jsonl', id: null, title: null, changed: expect.any(Number), state: 'busy', pending: 0 })
      expect(await saveOwn(v, wholeSave(board('A', [note('n1', 'y')]), first.rev, 'naky'))).toEqual({ ok: false, error: 'busy', file: 'A.board.jsonl' })
      expect(await putOwn(v, { id: 'imageone1', name: 'a.png', type: 'image/png', bytes: new Uint8Array([1]) }, { base: first.rev, ids: [] })).toEqual({ ok: false, error: 'busy', file: 'A.board.jsonl' })
    } finally {
      await release()
    }
    expect(boardsListing(dir)).toEqual(['A.board.jsonl', 'A.md'])
    expect(fs.readFileSync(path.join(dir, 'boards', 'A.md')).equals(reading)).toBe(true)
    expect(fs.readdirSync(path.join(dir, 'assets'))).toEqual([])
    expect(sha(boardText(dir))).toBe(first.rev)
    expect(await loadOwn(v)).toMatchObject({ state: 'ok', rev: first.rev })
    expect(historyOf(dir)).toHaveLength(1)
  }, 15_000)

  it('starting on the folder succeeds while it is held, and what changed is settled at the first request that can read it', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows lets a program hold a file so that nothing else can read it')
    const dir = folder()
    const v = await openVault(dir, { busyWaitMs: 300 })
    const first = wholeSave(board('A', [note('n1', 'x')]), null, 'naky')
    await saveOwn(v, first)
    v.close()
    open.splice(open.indexOf(v), 1)
    const arriving = writeBoardFile(board('A', [note('n1', 'while stopped')]), { id: 'board-1', savedBy: 'yoru' })!
    fs.writeFileSync(path.join(dir, 'boards', 'A.board.jsonl'), arriving)
    const release = await holdExclusively(path.join(dir, 'boards', 'A.board.jsonl'))
    let again: Vault
    try {
      again = await openVault(dir, { busyWaitMs: 300 })
      expect(historyOf(dir)).toHaveLength(1)
    } finally {
      await release()
    }
    expect(await loadOwn(again)).toMatchObject({ state: 'ok', rev: sha(arriving) })
    expect(historyOf(dir).at(-1)).toMatchObject({ rev: sha(arriving), author: { kind: 'person', device: 'yoru' } })
  }, 15_000)
})
