import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { InboxItem } from '../src/model/inbox.ts'
import type { RequestCard } from '../src/model/requests.ts'
import { TOKEN_COOKIE } from '../src/persistence/vaultApi.ts'
import { saveVideo } from './inbox.ts'
import { macEditor } from './macEditor.ts'
import { apiRequest, connectTab, makePng, postDraft, postOutcomes, sendHttp, startProposalServer } from './proposals.testkit.ts'
import { snapshotFolderWithMtimes as snapshot } from './readingCommand.testkit.ts'
import { mp4 } from './video.testkit.ts'

it('reads pending proposals, open questions, agent boards and answers across boards without writing', async () => {
  const s = await startProposalServer({ withSecondBoard: true })
  try {
    const tab = await connectTab(s, s.secondFile!)
    const agent = 'Studio assistant'
    const headers = { 'X-Yuriful-Agent': agent }
    const inbox = '/api/agent-inbox'
    const read = async () => {
      const before = snapshot(s.dir)
      const reply = await apiRequest(s, 'GET', inbox)
      expect(reply.status).toBe(200)
      expect(snapshot(s.dir)).toEqual(before)
      return reply.json
    }
    expect((await sendHttp(s.port, 'GET', inbox, {})).status).toBe(401)
    expect(await apiRequest(s, 'POST', inbox, {})).toMatchObject({ status: 405, headers: { allow: 'GET' } })
    expect(await read()).toEqual({ ok: true, proposals: [], questions: [], boards: [], completed: [] })

    const changed = async () => expect(await tab.next(m => m.type === 'agent-inbox')).toEqual({ type: 'agent-inbox' })
    const studio = { boardId: s.boardId, boardFile: s.boardFile, boardTitle: 'Studio' }
    const second = { boardId: s.secondId, boardFile: s.secondFile, boardTitle: 'Second board' }
    const reason = 'Add labels'
    const changes = ['Matte', 'Gloss'].map(words => ({ kind: 'add-text', words }))
    const first = await postDraft(s, s.boardFile, { reason, changes }, { agent })
    expect(first.status).toBe(201)
    await changed()
    const proposal = first.json!.proposal as { id: string; at: number }
    const reject = (n: number) => postOutcomes(s, s.boardFile, proposal.id, [{ n, state: 'rejected' }])
    expect((await reject(1)).status).toBe(200)
    await changed()
    const at = s.advanceClock(1000)
    const next = await postDraft(s, s.secondFile!, { reason, changes }, { agent })
    expect(next.status).toBe(201)
    await changed()

    const route = '/api/boards/' + encodeURIComponent(s.boardFile) + '/requests?id=' + s.boardId
    const owner = (body: object) => sendHttp(s.port, 'POST', route, { Cookie: TOKEN_COOKIE + '=' + s.vault.token, 'Content-Type': 'application/json' }, JSON.stringify(body))
    const words = 'Which finish?'
    const choices = ['Matte', 'Gloss']
    const ask = await apiRequest(s, 'POST', route, { action: 'ask', items: ['im-cover', 'tx-front'], words, choices }, headers)
    expect(ask.status).toBe(200)
    await changed()
    const question = ask.json!.card as RequestCard
    const created = await owner({ action: 'create', x: 4, y: 5, target: { ids: ['tx-front'] }, words: 'What is missing?' })
    expect(created.status).toBe(200)
    await changed()
    const request = created.json!.card as RequestCard
    const reply = await apiRequest(s, 'POST', route, { action: 'answer', id: request.id, words: 'Labels', proposal: proposal.id }, headers)
    expect(reply.status).toBe(200)
    await changed()
    const answered = reply.json!.card as RequestCard

    const board = { title: 'Print', request: 'Compare finishes', outline: '## Matte\nSoft light', run: 'study', images: {} }
    const made = await apiRequest(s, 'POST', '/api/agent-boards', board, headers)
    expect(made.status).toBe(201)
    await changed()
    const row = (await s.vault.list()).boards.find(b => b.file === made.json!.file)!
    expect(await read()).toEqual({
      ok: true,
      proposals: [
        { ...second, agent, reason, proposalId: (next.json!.proposal as { id: string }).id, waiting: 2, at },
        { ...studio, agent, reason, proposalId: proposal.id, waiting: 1, at: proposal.at },
      ],
      questions: [{ ...studio, agent, words, choices, requestId: question.id, targetId: 'im-cover', at: question.at }],
      boards: [{ boardId: row.id, boardFile: row.file, boardTitle: board.title, agent, request: board.request, at }],
      completed: [{ ...studio, agent, requestId: request.id, targetId: 'tx-front', question: request.words, answer: 'Labels', at: answered.answer!.at, hasProposal: true }],
    })
    expect((await owner({ action: 'choose', id: question.id, version: question.version, choice: 'Matte' })).status).toBe(200)
    await changed()
    expect((await reject(2)).status).toBe(200)
    await changed()
    expect((await owner({ action: 'delete', id: request.id, version: answered.version })).status).toBe(200)
    await changed()
    expect(await read()).toMatchObject({ proposals: [second], questions: [], completed: [] })
    fs.writeFileSync(path.join(s.dir, 'boards', s.secondFile!), 'broken')
    expect((await read())?.proposals).toEqual([])
  } finally { await s.close() }
})

it('allows Mac editors to read agent activity and save to Stash, but refuses agent inbox writes', async () => {
  const s = await startProposalServer()
  const host = 'studio.example.ts.net'
  const login = 'owner@example.org'
  const ip = '100.64.1.2'
  const editor = macEditor(s.dir, { host, login, roleOf: async addr => addr === ip ? 'editor' : undefined }, new Map())
  try {
    editor.listen(0, '127.0.0.1')
    await once(editor, 'listening')
    const address = editor.address()
    if (!address || typeof address === 'string') throw Error('Missing editor port')
    const headers = { host, 'tailscale-user-login': login, 'x-forwarded-for': ip, 'x-forwarded-proto': 'https' }
    const write = { ...headers, origin: 'https://' + host, 'x-yuriful-vault': s.key, 'content-type': 'application/json' }
    const get = (route: string) => sendHttp(address.port, 'GET', route, headers)
    expect((await get('/api/agent-inbox')).json).toEqual({ ok: true, proposals: [], questions: [], boards: [], completed: [] })
    expect((await sendHttp(address.port, 'POST', '/api/agent-inbox', write, '{}')).status).toBe(404)
    const image = { name: 'Card.png', base64: makePng(16, 18).toString('base64') }
    const saved = await sendHttp(address.port, 'POST', '/api/stash', write, JSON.stringify({ action: 'capture', image }))
    expect(saved.status).toBe(200)
    const item = saved.json!.item as InboxItem
    expect((await get('/api/stash')).json?.items).toEqual([item])
    expect((await get('/api/stash/image/' + item.id)).status).toBe(200)
  } finally {
    editor.close()
    await s.close()
  }
})

it('lists an absent stash without creating folders, then migrates legacy drops and preserves stored sources', async () => {
  const s = await startProposalServer()
  try {
    const stash = path.join(s.dir, 'stash')
    const legacy = path.join(s.dir, 'inbox')
    fs.rmdirSync(stash)
    const before = snapshot(s.dir)
    for (const route of ['/api/stash', '/api/inbox']) {
      expect((await apiRequest(s, 'GET', route)).json).toEqual({ ok: true, items: [], warnings: [] })
    }
    expect(snapshot(s.dir)).toEqual(before)
    fs.mkdirSync(path.join(legacy, '.captures'), { recursive: true })
    const old = { id: '1'.repeat(32), group: '', created: 123, text: 'Original', source: 'inbox/old.txt' }
    fs.writeFileSync(path.join(legacy, '.captures', old.id + '.json'), JSON.stringify(old))
    fs.writeFileSync(path.join(legacy, 'new.txt'), 'New')
    const reply = await apiRequest(s, 'GET', '/api/stash')
    expect(reply.json?.items).toEqual([expect.objectContaining({ source: 'stash/new.txt', text: 'New' }), old])
    expect(fs.existsSync(legacy)).toBe(false)
    expect(fs.readFileSync(path.join(stash, 'new.txt'), 'utf8')).toBe('New')
    fs.mkdirSync(legacy)
    fs.writeFileSync(path.join(legacy, 'separate.txt'), 'Leave alone')
    expect((await apiRequest(s, 'GET', '/api/inbox')).json).toEqual(reply.json)
    expect(fs.readdirSync(legacy)).toEqual(['separate.txt'])
  } finally { await s.close() }
})

it('keeps using the legacy folder while a rename is blocked and retries on picture access', async () => {
  const s = await startProposalServer()
  try {
    const stash = path.join(s.dir, 'stash')
    const legacy = path.join(s.dir, 'inbox')
    fs.renameSync(stash, legacy)
    const rename = fs.renameSync
    const held = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (from === legacy) throw Object.assign(Error('Busy'), { code: 'EBUSY' })
      rename(from, to)
    })
    const picture = makePng(14, 15)
    let item: InboxItem
    try {
      const image = { name: 'cover.png', base64: picture.toString('base64') }
      const saved = await apiRequest(s, 'POST', '/api/inbox', { action: 'capture', image })
      expect(saved.status).toBe(200)
      item = saved.json!.item as InboxItem
      expect((await apiRequest(s, 'GET', '/api/stash')).json?.items).toEqual([item])
      expect(fs.existsSync(stash)).toBe(false)
      expect(fs.existsSync(path.join(legacy, '.captures', item.id + '.json'))).toBe(true)
    } finally { held.mockRestore() }
    for (const route of ['/api/stash', '/api/inbox']) {
      expect((await apiRequest(s, 'GET', route + '/image/' + item.id)).status).toBe(200)
    }
    expect(fs.existsSync(legacy)).toBe(false)
    expect((await apiRequest(s, 'GET', '/api/stash')).json?.items).toEqual([item])
  } finally { await s.close() }
})

it('does not move the fallback folder out from under a video upload when another tab polls', async () => {
  const s = await startProposalServer()
  try {
    const legacy = path.join(s.dir, 'inbox')
    fs.renameSync(path.join(s.dir, 'stash'), legacy)
    const held = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw Error('Busy') })
    async function* upload() {
      yield mp4
      expect((await apiRequest(s, 'GET', '/api/stash')).status).toBe(200)
    }
    const video = await saveVideo(s.vault, upload(), 'Film.mp4', 'video/mp4', mp4.length, 'Phone').finally(() => held.mockRestore())
    expect((await apiRequest(s, 'HEAD', '/api/stash/video/' + video.id)).status).toBe(200)
    expect(fs.existsSync(legacy)).toBe(false)
  } finally { await s.close() }
})
