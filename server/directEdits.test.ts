import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { renameAgentBoard } from './agentBoards.ts'
import { DirectEditsStore } from './directEdits.ts'
import { apiRequest, connectTab, EXISTING_NOTE_FILE, EXISTING_NOTE_WORDS, makeSecondDoc, postDraft, startProposalServer } from './proposals.testkit.ts'
import type { ProposalServer, TabSocket } from './proposals.testkit.ts'
import { run } from './readingCommand.ts'
import { runInProcess } from './readingCommand.testkit.ts'
import { callTool } from './readingTools.ts'
import { removeDir, sha, tempDir } from './testing.ts'
import { Vault } from './vault.ts'

const who = { agent: 'Studio assistant', run: 'study-1' }
const addition = { reason: 'New idea', changes: [{ kind: 'add-text' as const, words: 'Foil' }] }
const running: ProposalServer[] = []
afterEach(async () => {
  for (const server of running.splice(0)) await server.close()
})

async function fixture() {
  const server = await startProposalServer()
  running.push(server)
  const { vault } = server
  const saved = await vault.createAgentBoard({ ...server.boardDoc, title: 'Study' }, who.agent, 'Try a new layout', who.run)
  if (!saved.ok) throw Error(saved.error)
  const file = saved.file
  const read = async () => {
    const loaded = await vault.load(file)
    if (loaded.state !== 'ok') throw Error(loaded.state)
    const parsed = readBoardFile(loaded.text)
    if (!parsed.ok) throw Error(parsed.detail)
    return { ...parsed, rev: loaded.rev }
  }
  const id = (await read()).meta.id
  const toggle = (enabled: boolean) => apiRequest(server, 'POST', `/api/boards/${encodeURIComponent(file)}/direct-edits`, { id, enabled })
  return { server, vault, id, file, read, toggle }
}

// A pong arrives after the preceding message was handled, even for a rejected context.
async function report(tab: TabSocket, boardFile: string, boardId: string, busy?: unknown) {
  tab.send({ type: 'context', boardFile, boardId, busy, selectedIds: [], visibleIds: [], active: true, at: 1,
    viewport: { zoom: 1, panX: 0, panY: 0 }, canvasSize: { width: 800, height: 600 } })
  const pong = once(tab.ws, 'pong')
  tab.ws.ping()
  await pong
}

it('persists opt-in by id, rejects personal and stale targets, and fails closed for damaged permissions', async () => {
  const { server, vault, id, file, toggle } = await fixture()
  const target = path.join(server.dir, '.yuriful', 'direct-edits.json')
  const row = async () => (await vault.list()).boards.find(b => b.id === id)
  expect(await row()).not.toHaveProperty('directEdits')
  expect(await vault.load(file)).not.toHaveProperty('directEdits')
  const route = `/api/boards/${encodeURIComponent(server.boardFile)}/direct-edits`
  for (const body of [{ enabled: true }, { id: null, enabled: 1 }, { id: server.boardId, enabled: 'true' }]) {
    expect((await apiRequest(server, 'POST', route, body)).status).toBe(400)
  }
  expect((await apiRequest(server, 'POST', route, { id, enabled: true })).status).toBe(409)
  expect((await apiRequest(server, 'POST', route, { id: server.boardId, enabled: true })).json).toEqual({
    ok: false, error: 'bad-request', detail: 'Only agent-created boards can allow direct edits.',
  })
  expect(fs.existsSync(target)).toBe(false)
  const observer = await connectTab(server, server.boardFile)
  expect((await toggle(true)).json).toEqual({ ok: true, directEdits: true })
  expect(await observer.next(m => m.type === 'board-changed')).toEqual({ type: 'board-changed', boardId: id, boardFile: file, directEdits: true })
  expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({ version: 1, boards: [id] })
  const store = new DirectEditsStore(server.dir)
  expect(store.has(id)).toBe(true)
  expect(await row()).toMatchObject({ directEdits: true })
  expect(await vault.load(file)).toMatchObject({ directEdits: true })
  store.set(server.boardId, true)
  expect(await vault.load(server.boardFile)).not.toHaveProperty('directEdits')
  expect((await postDraft(server, server.boardFile, addition)).status).toBe(201)
  expect(await vault.load(server.boardFile)).toMatchObject({ rev: server.boardRev })
  expect((await toggle(false)).json).toEqual({ ok: true, directEdits: false })
  expect(store.has(server.boardId)).toBe(true)
  expect(store.has(id)).toBe(false)
  for (const bad of ['{', JSON.stringify({ version: 2, boards: [id] }), JSON.stringify({ version: 1, boards: [id, 1] })]) {
    fs.writeFileSync(target, bad)
    expect(await row()).not.toHaveProperty('directEdits')
  }
  fs.unlinkSync(target)
  fs.mkdirSync(target)
  expect((await toggle(true)).json).toMatchObject({ ok: false, error: 'cannot-write' })
  expect(store.has(id)).toBe(false)
})

it('applies both tools to a human-edited card in a clean tab while notes and inbox placements wait', async () => {
  const { server, vault, id, file, read, toggle } = await fixture()
  const { board, meta, rev } = await read()
  const objects = board.objects.map(o => o.id === 'tx-loose' ? { ...o, left: o.left + 10 } : o)
  const text = writeBoardFile({ ...board, objects }, meta)!
  expect(await vault.save(file, { base: rev, rev: sha(text), text })).toMatchObject({ ok: true })
  const tab = await connectTab(server, file)
  await report(tab, file, id, false)
  const send = (name: string, words: string) => callTool(server.dir, name, {
    board: file, reason: 'Refine',
    changes: [{ kind: 'words', item: 'tx-loose', words }, { kind: 'words', item: 'nt-pressing', words: 'Leave this pending' }],
  }, who)
  expect((await send('propose_changes', 'Without permission')).text).toContain('waits')
  expect((await read()).rev).toBe(sha(text))
  await toggle(true)
  await tab.next(m => m.type === 'board-changed')
  for (const [tool, label] of [['propose_changes', 'Applied'], ['follow_up', 'Follow-up']] as const) {
    const prevRev = (await read()).rev
    const result = await send(tool, label)
    expect(result.isError, result.text).toBe(false)
    expect(result.text).toContain(label + ' ')
    expect(result.text).toContain('1 (applied)')
    expect(result.text).toContain('2 (pending)')
    const saved = await read()
    expect(saved.board.objects.find(o => o.id === 'tx-loose')).toMatchObject({ text: label })
    expect(saved.board.objects.find(o => o.id === 'nt-pressing')).toEqual(board.objects.find(o => o.id === 'nt-pressing'))
    expect(fs.readFileSync(path.join(server.dir, 'notes', EXISTING_NOTE_FILE), 'utf8')).toBe(EXISTING_NOTE_WORDS)
    expect(await tab.next(m => m.type === 'board-changed')).toEqual({ type: 'board-changed', boardId: id, boardFile: file, base: prevRev, rev: saved.rev, agent: who.agent })
    expect(await tab.next(m => m.type === 'proposals')).toMatchObject({ boardFile: file })
  }
  const before = await read()
  const capture = await vault.propose(file, addition, who.agent, { id: 'a'.repeat(32), literal: true })
  expect(capture.ok).toBe(true)
  expect((await read()).rev).toBe(before.rev)
  await toggle(false)
  expect((await send('follow_up', 'No longer allowed')).text).toContain('waits')
  expect((await read()).rev).toBe(before.rev)
})

it('requires a clean report from every matching tab and still posts pending proposals while busy', async () => {
  const { server, vault, id, file, read, toggle } = await fixture()
  const { hub } = server
  await toggle(true)
  expect(hub.hasBusyBoard(file, id)).toBe(false)
  const tab = await connectTab(server, file)
  await report(tab, file, id, false)
  const second = await connectTab(server, file, 'other')
  expect(hub.hasBusyBoard(file, id)).toBe(true)
  const { rev } = await read()
  const draft = await postDraft(server, file, addition)
  expect(draft.status).toBe(201)
  await report(second, file, id)
  expect(hub.hasBusyBoard(file, id)).toBe(true)
  await report(second, 'invalid.board.jsonl', 'invalid', 'false')
  expect(hub.context()).toMatchObject({ ok: true, context: { boardId: id } })
  expect(hub.hasBusyBoard(file, id)).toBe(true)
  await report(second, file, id, true)
  expect(hub.hasBusyBoard('renamed.board.jsonl', id)).toBe(true)
  const follow = await callTool(server.dir, 'follow_up', { board: file, ...addition }, who)
  expect(follow.text).toContain('waits')
  expect((await read()).rev).toBe(rev)
  expect((await vault.list()).boards.find(b => b.id === id)?.pending).toBe(2)
  await report(second, file, id, false)
  expect(hub.hasBusyBoard(file, id)).toBe(false)
  const applied = await postDraft(server, file, addition)
  expect(Object.keys(applied.json!).sort()).toEqual(['ok', 'proposal'])
  expect((await read()).rev).not.toBe(rev)
})

it('saves a direct edit with only a listener attached as it does with no tab, and tells the listener', async () => {
  const { server, vault, id, file, read, toggle } = await fixture()
  const { hub } = server
  await toggle(true)
  const send = (tool: string, words: string) => callTool(server.dir, tool, { board: file, reason: 'Refine', changes: [{ kind: 'add-text', words }] }, who)
  const plain = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')
  const tools = ['propose_changes', 'follow_up']
  const alone: string[] = []
  for (const tool of tools) alone.push(plain((await send(tool, 'Foil')).text))
  expect(alone[0]).toContain('(applied)')

  const listener = await connectTab(server, file, 'phone', 'viewer')
  for (const [i, tool] of tools.entries()) {
    // Neither silence nor a claim of unsaved work holds the edit back.
    if (i === 1) await report(listener, file, id, true)
    expect([hub.hasBoard(file, id), hub.hasBusyBoard(file, id)]).toEqual([false, false])
    const { rev } = await read()
    expect(plain((await send(tool, 'Foil')).text)).toBe(alone[i])
    const saved = await read()
    expect(saved.rev).not.toBe(rev)
    expect(await listener.next(m => m.type === 'board-changed')).toEqual({ type: 'board-changed', boardId: id, boardFile: file, base: rev, rev: saved.rev, agent: who.agent })
    expect(await listener.next(m => m.type === 'proposals')).toEqual({ type: 'proposals', boardFile: file })
  }
  expect((await vault.list()).boards.find(b => b.id === id)?.pending ?? 0).toBe(0)
})

it('lets only the tab decide whether a direct edit waits when a listener shares the board', async () => {
  const { server, id, file, read, toggle } = await fixture()
  const { hub } = server
  await toggle(true)
  const tab = await connectTab(server, file)
  const listener = await connectTab(server, file, 'phone', 'viewer')
  await report(tab, file, id, false)
  await report(listener, file, id, true)
  const { rev } = await read()
  expect((await postDraft(server, file, addition)).status).toBe(201)
  const applied = await read()
  expect(applied.rev).not.toBe(rev)
  for (const each of [tab, listener]) expect(await each.next(m => m.type === 'board-changed' && m.rev === applied.rev)).toMatchObject({ base: rev })

  await report(tab, file, id, true)
  await report(listener, file, id, false)
  expect(hub.hasBusyBoard(file, id)).toBe(true)
  expect((await callTool(server.dir, 'propose_changes', { board: file, ...addition }, who)).text).toContain('waits')
  expect((await read()).rev).toBe(applied.rev)

  tab.close()
  await expect.poll(() => hub.hasBoard(file, id)).toBe(false)
  expect((await postDraft(server, file, addition)).status).toBe(201)
  expect((await read()).rev).not.toBe(applied.rev)
})

it('stops a staged rename and falls back to a pending proposal when a tab starts editing before replacement', async () => {
  const dir = tempDir()
  let busy = false
  const vault = await Vault.open(dir, { onStep(step) { if (step === 'temp') busy = true } })
  const brieflyBusy = () => {
    const editing = busy
    busy = false
    return editing
  }
  try {
    const saved = await vault.createAgentBoard(makeSecondDoc(), who.agent, 'Try', who.run)
    if (!saved.ok) throw Error(saved.error)
    const { file, rev } = saved
    const id = (await vault.list()).boards.find(b => b.file === file)!.id
    await vault.setDirectEdits(file, id, true)
    busy = false
    expect(await vault.rename(file, 'Another', id, { isBusy: brieflyBusy })).toMatchObject({ ok: false, detail: expect.stringContaining('unsaved') })
    const pending = await vault.propose(file, addition, who.agent, undefined, brieflyBusy)
    expect(pending).toMatchObject({ ok: true })
    expect(await vault.load(file)).toMatchObject({ rev })
    expect((await vault.list()).boards.find(b => b.id === id)?.pending).toBe(1)
  } finally {
    vault.close()
    removeDir(dir)
  }
})

it('renames personal and agent boards, attributes history and broadcasts only actual changes', async () => {
  const { server, vault, file, id, toggle } = await fixture()
  const { dir, boardFile, boardId } = server
  const tab = await connectTab(server, boardFile)
  const rename = (title: string) => callTool(dir, 'rename_board', { board: boardFile, title }, who)
  for (const title of ['   ', 'x'.repeat(121)]) expect((await rename(title)).text).toContain('up to 120 characters')
  expect(await rename('New name')).toMatchObject({ isError: true, text: expect.stringContaining('unsaved edits') })
  expect(await vault.load(boardFile)).toMatchObject({ rev: server.boardRev })
  await report(tab, boardFile, boardId, false)
  const history = await vault.history(boardFile)
  expect((await rename('  Studio  ')).text).toContain('“Studio” already has that title.')
  expect(await vault.history(boardFile)).toEqual(history)
  const renamed = await rename('  Cover    art ')
  const row = (await vault.list()).boards.find(b => b.id === boardId)!
  expect(row.file).not.toBe(boardFile)
  expect(renamed.text).toContain('Renamed “Studio” to “Cover art” (`' + row.file + '`).')
  const last = (await vault.history(row.file)).at(-1)!
  expect(last.author).toEqual({ kind: 'agent', name: who.agent, run: who.run })
  expect(await tab.next(m => m.type === 'board-changed')).toEqual({
    type: 'board-changed', boardId, boardFile: row.file, base: server.boardRev, rev: last.rev, title: 'Cover art', agent: who.agent,
  })
  await toggle(true)
  expect(await runInProcess(run, [dir, 'rename-board', file, '--title', 'Fresh study'])).toMatchObject({ code: 0, out: expect.stringContaining('Renamed “Study”') })
  const study = (await vault.list()).boards.find(b => b.id === id)!
  expect(study).toMatchObject({ title: 'Fresh study', directEdits: true })
  expect((await vault.history(study.file)).at(-1)?.author).toMatchObject({ kind: 'agent', name: 'Command line' })
  expect(await runInProcess(run, [dir, 'rename-board', study.file])).toMatchObject({ code: 1, err: expect.stringContaining('--title') })
  expect(await renameAgentBoard(dir, { board: 'Unknown board', title: 'New' })).toMatchObject({ ok: false })
})

it('keeps UI rename responses small and does not broadcast live board-changed for human renames', async () => {
  const { server, file, id } = await fixture()
  const observer = await connectTab(server, server.boardFile)
  const rename = (title: string) => apiRequest(server, 'POST', `/api/boards/${encodeURIComponent(file)}/rename`, { id, title })
  expect((await rename('Study')).json).toEqual({ ok: true, file })
  const changed = await rename('New study')
  const row = (await server.vault.list()).boards.find(b => b.id === id)!
  expect(changed.json).toEqual({ ok: true, file: row.file })
  await expect(observer.next(m => m.type === 'board-changed', 150)).rejects.toThrow(/no matching live message/)
})
