import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_HEADER } from '../src/persistence/vaultApi.ts'
import { newId } from '../src/model/id.ts'
import {
  PASS_TTL_MS, boardDraftFingerprint, canonicalJson, createPreviewGate, noBoardPass, noProposalPass,
  proposalChangesFingerprint, sha256Hex,
  waitingChanged,
} from './previewGate.ts'
import {
  apiRequest, makePng, postDraft, saveUpdatedBoard, startProposalServer, stubPreviewRenderer,
  type ProposalServer, type StartServerOptions,
} from './proposals.testkit.ts'
import { snapshotFolderWithMtimes } from './readingCommand.testkit.ts'
import { callTool } from './readingTools.ts'

const running: ProposalServer[] = []
afterEach(async () => {
  for (const s of running.splice(0)) await s.close()
})
const addition = [{ kind: 'add-text', words: 'New idea' }]
const draft = { reason: 'Explain the concept', changes: addition }

async function fixture(opts: StartServerOptions = {}) {
  const s = await startProposalServer({ ...opts, previewGate: true })
  running.push(s)
  const board = s.boardFile
  const preview = (changes?: unknown[], agent = 'A', file = board) =>
    apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(file)}/preview-proposal`, { changes }, { [AGENT_HEADER]: agent })
  const submit = (agent = 'A', body: unknown = draft) => postDraft(s, board, body, { agent })
  const tool = (name: string, args: object, agent = 'A') => callTool(s.dir, name, args, { agent })
  return { s, board, preview, submit, tool }
}

it('canonicalizes object keys at every depth, preserves array order and matches pictures by bytes and stored name', () => {
  expect(canonicalJson([{ b: 1, a: { z: undefined, d: 2, c: 1 } }])).toBe('[{"a":{"c":1,"d":2},"b":1}]')
  const hash = sha256Hex(Buffer.from('abc'))
  expect(hash).toBe(sha256Hex('abc'))
  const pic = (file: string) => ({ kind: 'add-image', file })
  const local = proposalChangesFingerprint([pic('local'), ...addition], new Map([['local', `${hash}:photo.png`]]))
  expect(proposalChangesFingerprint([pic('mac-1'), ...addition], new Map([['mac-1', `${hash}:photo.png`]]))).toBe(local)
  expect(proposalChangesFingerprint([pic('other.png'), ...addition], new Map([['other.png', `${hash}:other.png`]]))).not.toBe(local)
  expect(proposalChangesFingerprint([...addition, pic('local')], new Map([['local', `${hash}:photo.png`]]))).not.toBe(local)
  const images = new Map([['b', hash], ['a', hash]])
  expect(boardDraftFingerprint('## A', undefined, images)).toBe(boardDraftFingerprint('## A', null, new Map([...images].reverse())))
})

it('forgets looks and both kinds of pass on restart or exactly 30 minutes after each grant', () => {
  let t = 0
  const gate = createPreviewGate({ now: () => t })
  gate.recordLook('a', 'b', 'r')
  gate.grantProposalPass('a', 'b', 'r', 'p')
  gate.grantBoardPass('a', 'c')
  const checkExpired = (g: typeof gate) => {
    expect(g.hasLooked('a', 'b', 'r')).toBe(false)
    expect(g.consumeBoardPass('a', 'c')).toBe(false)
    expect(g.consumeProposalPass('a', 'b', 'r', 'p')).toBe(false)
  }
  checkExpired(createPreviewGate({ now: () => t }))
  t = 30 * 60_000 - 1
  expect(gate.hasLooked('a', 'b', 'r')).toBe(true)
  expect(gate.hasProposalPass('a', 'b', 'r', 'p')).toBe(true)
  expect(gate.hasBoardPass('a', 'c')).toBe(true)
  expect(gate.consumeProposalPass('a', 'other', 'r', 'p')).toBe(false)
  t++
  checkExpired(gate)
})

it('retains pictures, warnings and measurements only for the lifetime of their exact pass', () => {
  let t = 0
  const gate = createPreviewGate({ now: () => t })
  const key = ['a', 'b', 'r', 'p'] as const
  const artifacts = {
    warnings: ['Tight spacing'], overviewPng: makePng(3, 2), closePng: makePng(2, 1), layout: { before: {}, byKey: {} },
    extractedVideos: new Map([['hash', {
      hash: 'hash', name: 'Clip.webm', type: 'video/webm' as const, sourceWidth: 30, sourceHeight: 20, posterTimeSec: 0,
      poster: { mimeType: 'image/png', bytes: makePng(3, 2) }, keyframes: [{ mimeType: 'image/png', bytes: makePng(2, 1) }],
    }]]),
  }
  const read = () => gate.proposalPassArtifacts(...key)
  gate.grantProposalPass(...key, artifacts)
  expect(read()).toEqual(artifacts)
  expect(gate.proposalPassArtifacts('other', 'b', 'r', 'p')).toBeUndefined()
  expect(createPreviewGate().proposalPassArtifacts(...key)).toBeUndefined()
  expect(gate.consumeProposalPass(...key)).toBe(true)
  expect(read()).toBeUndefined()
  gate.grantProposalPass(...key, artifacts)
  gate.invalidateBoard('b')
  expect(read()).toBeUndefined()
  gate.grantProposalPass(...key, artifacts)
  t += PASS_TTL_MS
  expect(read()).toBeUndefined()
})

it('keeps a named pass for the submission that gives its name', () => {
  const gate = createPreviewGate()
  const key = ['a', 'b', 'r', 'p'] as const
  const [mine, shared] = [{ warnings: ['Mine'] }, { warnings: ['Shared'] }]
  gate.grantProposalPass(...key, mine, 'one')
  expect(gate.hasProposalPass(...key)).toBe(false)
  gate.grantProposalPass(...key, shared)
  expect(gate.hasProposalPass(...key, '')).toBe(true)
  expect(gate.proposalPassArtifacts(...key, 'one')).toBe(mine)
  expect(gate.proposalPassArtifacts(...key)).toBe(shared)
  expect(gate.consumeProposalPass(...key, 'two')).toBe(false)
  expect(gate.consumeProposalPass(...key, 'one')).toBe(true)
  expect(gate.consumeProposalPass(...key, 'one')).toBe(false)
  expect(gate.hasProposalPass(...key)).toBe(true)
  gate.grantProposalPass(...key, mine, 'two')
  gate.invalidateBoard('b')
  expect(gate.hasProposalPass(...key, 'two')).toBe(false)
  expect(gate.hasProposalPass(...key)).toBe(false)
})

it('takes the name of a pass on the preview, the check and the submission, and never stores it', async () => {
  const { s, board, preview, submit } = await fixture()
  const headers = { [AGENT_HEADER]: 'A' }
  const named = (passId: unknown) => apiRequest(s, 'POST', `/api/boards/${encodeURIComponent(board)}/preview-proposal`, { changes: addition, passId }, headers)
  const check = (passId?: unknown) => apiRequest(s, 'POST', '/api/preview/check', { board, fingerprint: proposalChangesFingerprint(addition, new Map()), passId }, headers)
  expect(await preview()).toMatchObject({ status: 200, json: { boardId: s.boardId, rev: s.boardRev } })
  for (const passId of ['', 'two words', 'x'.repeat(129), 7]) {
    expect((await named(passId)).status).toBe(400)
    expect((await check(passId)).status).toBe(400)
    expect((await submit('A', { ...draft, passId })).status).toBe(400)
  }
  for (const passId of ['one', 'two']) expect(await named(passId)).toMatchObject({ status: 200, json: { boardId: s.boardId, rev: s.boardRev } })
  expect((await check()).json).toEqual(noProposalPass)
  expect((await check('one')).status).toBe(200)
  expect((await submit()).json).toEqual(noProposalPass)
  expect((await submit('A', { ...draft, passId: 'three' })).json).toEqual(noProposalPass)
  const stored = await submit('A', { ...draft, passId: 'one' })
  expect(stored.status).toBe(201)
  expect(stored.text).not.toContain('passId')
  // The second was drawn before the first waited. Once refused, its pass is spent.
  expect((await check('two')).status).toBe(200)
  expect((await submit('A', { ...draft, passId: 'two' })).json).toEqual(waitingChanged)
  expect((await check('two')).json).toEqual(noProposalPass)
})

it('requires authenticated successful renders, validates drafts and enforces the draft limit', async () => {
  const renderer = stubPreviewRenderer()
  const draw = vi.spyOn(renderer, 'renderProposal')
  const { s, board, preview, submit } = await fixture({ previewRenderer: renderer, limits: { draft: 512, save: 1024, image: 1024 } })
  const route = `/api/boards/${encodeURIComponent(board)}/preview-proposal`
  expect((await apiRequest(s, 'POST', route, {}, { Authorization: '' })).status).toBe(401)
  expect((await apiRequest(s, 'GET', route)).status).toBe(405)
  expect((await apiRequest(s, 'POST', route, 'x'.repeat(513))).status).toBe(413)
  expect(await preview(addition)).toMatchObject({ status: 409, json: { error: 'look-first' } })
  expect(draw).not.toHaveBeenCalled()
  draw.mockResolvedValueOnce({ ok: false, error: 'Failed' })
  expect((await preview()).status).toBe(422)
  expect((await preview(addition)).status).toBe(409)
  expect(await preview([])).toMatchObject({ status: 200, json: { mode: 'look', rev: s.boardRev, boardFile: board } })
  expect(await preview([{ kind: 'delete', item: 'missing' }])).toMatchObject({ status: 422, json: { error: 'invalid-draft' } })
  draw.mockResolvedValueOnce({ ok: false, error: 'Failed' })
  expect((await preview(addition)).status).toBe(422)
  expect(await submit()).toMatchObject({ status: 409, json: noProposalPass })
})

it('renders hydrated notes, new pictures and numbered changes entirely in memory', async () => {
  const renderer = stubPreviewRenderer()
  const draw = vi.spyOn(renderer, 'renderProposal')
  const { s, tool, board } = await fixture({ previewRenderer: renderer })
  const file = path.join(s.dir, 'photo.png')
  fs.writeFileSync(file, makePng(50, 75))
  const before = snapshotFolderWithMtimes(s.dir)
  expect(await tool('preview_proposal', { board })).toMatchObject({ isError: false, image: { mimeType: 'image/png' } })
  const look = draw.mock.calls[0]![0]
  expect(look.highlights).toEqual([])
  expect(look.assetUrls.assetcover01).toContain('/api/assets/')
  expect(look.doc.objects.find(o => o.id === 'nt-pressing')).toMatchObject({ text: expect.stringContaining('Warm grain on side B') })
  const changes = [
    { kind: 'add-image', file, caption: 'Shade' },
    { kind: 'delete', item: 'T6' },
    { kind: 'add-wire', from: 'F3', to: 'N4' },
    { kind: 'style', item: 'F3', style: { fill: '#222222' } },
  ]
  const preview = await tool('preview_proposal', { board, changes })
  expect(preview.isError, preview.text).toBe(false)
  expect(preview.stills?.map(s => s.label)).toEqual(['Overview', 'Close view'])
  const after = draw.mock.calls[1]![0]
  expect(after.assets).toHaveLength(1)
  expect(after.proposal?.items).toMatchObject([
    { n: 1, kind: 'add-image', asset: after.assets[0]!.id, sourceWidth: 50, caption: 'Shade' },
    { n: 2, kind: 'delete', item: 'tx-front' },
    { n: 3, kind: 'add-wire', from: 'f-sleeves', to: 'f-notes' },
    { n: 4, kind: 'style', item: 'f-sleeves', style: { fill: '#222222' } },
  ])
  expect(snapshotFolderWithMtimes(s.dir)).toEqual(before)
})

it('binds the exact changes to the agent, board and revision, once even with concurrent submissions', async () => {
  const { s, preview, submit } = await fixture({ withSecondBoard: true })
  expect((await preview()).status).toBe(200)
  expect((await preview(addition, 'B')).status).toBe(409)
  expect((await preview(addition, 'A', s.secondFile)).status).toBe(409)
  expect(await preview(addition)).toMatchObject({ status: 200, json: { mode: 'changes', close: { mimeType: 'image/png' } } })
  expect((await submit('B')).json).toEqual(noProposalPass)
  expect((await submit('A', { ...draft, reason: '' })).status).toBe(400)
  expect((await submit('A', { ...draft, changes: [{ kind: 'delete', item: 'missing' }] })).status).toBe(422)
  expect((await submit('A', { ...draft, changes: [{ ...addition[0], name: 'changed' }] })).json).toEqual(noProposalPass)
  const replies = await Promise.all(['Because', 'Another reason'].map(reason => submit('A', { reason, changes: [{ words: 'New idea', kind: 'add-text' }] })))
  expect(replies.map(r => r.status).sort()).toEqual([201, 409])
  expect((await submit()).json).toEqual(noProposalPass)
  expect((await preview(addition)).status).toBe(200)
  s.advanceClock(PASS_TTL_MS)
  expect((await submit()).json).toEqual(noProposalPass)
})

it('asks an agent to preview again once another proposal waits, invalidates look and pass on a save', async () => {
  const { s, preview, submit } = await fixture()
  for (const agent of ['A', 'B']) {
    await preview(undefined, agent)
    expect((await preview(addition, agent)).status).toBe(200)
    if (agent === 'B') expect((await preview([...addition, ...addition], agent)).status).toBe(200)
  }
  expect((await submit()).status).toBe(201)
  // A's text now waits where B's preview put its own.
  expect((await submit('B')).json).toEqual(waitingChanged)
  expect((await preview(addition, 'B')).status).toBe(200)
  expect((await submit('B')).status).toBe(201)
  await saveUpdatedBoard(s, { ...s.boardDoc, title: 'Updated studio' }, s.boardRev)
  const current = (await s.vault.list()).boards.find(b => b.id === s.boardId)!
  expect((await postDraft(s, current.file, { ...draft, changes: [...addition, ...addition] }, { agent: 'B' })).json).toEqual(noProposalPass)
  expect((await preview(addition, 'B', current.file)).json?.error).toBe('look-first')
})

it.each([['follow_up', false], ['follow_up', true], ['propose_changes', true]] as const)('gates direct %s with Allow direct edits %s', async (name, enabled) => {
  const { s, tool } = await fixture()
  const saved = await s.vault.createAgentBoard({ ...s.boardDoc, title: 'Study' }, 'A', 'Test', 'initial')
  if (!saved.ok) throw Error(saved.error)
  const board = saved.file
  const row = (await s.vault.list()).boards.find(r => r.file === board)!
  if (enabled) expect((await s.vault.setDirectEdits(board, row.id!, true)).ok).toBe(true)
  expect(await tool(name, { board, ...draft })).toMatchObject({ isError: true, text: expect.stringContaining(noProposalPass.detail) })
  expect((await tool('preview_proposal', { board })).isError).toBe(false)
  expect((await tool('preview_proposal', { board, changes: addition })).isError).toBe(false)
  const result = await tool(name, { board, ...draft, reason: 'Changed reason' })
  expect(result.text).toContain('applied')
  expect(await s.vault.load(board)).not.toMatchObject({ rev: saved.rev })
  const list = await s.vault.proposals(board, 'all')
  if (!list.ok) throw Error(list.error)
  expect(list.proposals).toMatchObject([{ preview: { overview: true, close: true } }])
  expect(await s.vault.proposalPreview(board, list.proposals[0]!.id, 'overview')).toEqual(makePng(2, 1))
  expect((await tool(name, { board, ...draft })).isError).toBe(true)
})

it('checks picture bytes before upload and again on disk and cleans only rejected uploads', async () => {
  const { s, tool, board, submit } = await fixture()
  const file = path.join(s.dir, 'sun.png')
  const original = makePng(32, 48)
  const changed = makePng(32, 48, 1)
  fs.writeFileSync(file, original)
  const changes = [{ kind: 'add-image', file }]
  const names = () => fs.readdirSync(path.join(s.dir, 'assets'))
  const before = names()
  await tool('preview_proposal', { board })
  expect((await tool('preview_proposal', { board, changes })).isError).toBe(false)
  fs.writeFileSync(file, changed)
  expect((await tool('propose_changes', { board, ...draft, changes })).text).toContain(noProposalPass.detail)
  expect(names()).toEqual(before)
  const id = newId()
  const body = Buffer.concat([Buffer.from(JSON.stringify({ name: 'sun.png', type: 'image/png', base: null, ids: [id] }) + '\n'), changed])
  expect((await apiRequest(s, 'PUT', `/api/assets/${id}?board=new&proposal=1`, body, { [AGENT_HEADER]: 'A' })).status).toBe(200)
  expect(names()).not.toEqual(before)
  expect((await submit('A', { ...draft, changes, images: { [file]: { asset: id } } })).json).toEqual(noProposalPass)
  expect(names()).toEqual(before)
  fs.writeFileSync(file, original)
  expect((await tool('propose_changes', { board, ...draft, changes })).isError).toBe(false)
})

it('requires the exact outline, style and picture bytes once, independent of title and request', async () => {
  const { s, tool } = await fixture()
  const file = path.join(s.dir, 'sun.png').replaceAll('\\', '/')
  fs.writeFileSync(file, makePng(32, 48))
  const input = { outline: `## Day\n![Sun](<${file}>)`, style: { background: '#abcdef' } }
  const create = { ...input, title: 'Golden hour', request: 'Describe the light' }
  const denied = (args: object, agent?: string) => expect(tool('create_board', args, agent)).resolves.toMatchObject({ isError: true, text: expect.stringContaining(noBoardPass.detail) })
  await denied(create)
  expect((await tool('preview_board', input)).isError).toBe(false)
  await denied(create, 'B')
  await denied({ ...create, outline: input.outline + '\n\nMore' })
  await denied({ ...create, style: { background: '#abcdee' } })
  const names = () => fs.readdirSync(path.join(s.dir, 'assets'))
  const before = names()
  fs.writeFileSync(file, makePng(32, 48, 1))
  await denied(create)
  expect(names()).toEqual(before)
  fs.writeFileSync(file, makePng(32, 48))
  const made = await tool('create_board', create)
  expect(made.isError, made.text).toBe(false)
  const companion = names().find(n => n.startsWith('sun-') && n.endsWith('.md'))!
  expect(fs.readFileSync(path.join(s.dir, 'assets', companion), 'utf8')).toContain('## Agent description\n\nSun')
  await denied(create)
  expect((await s.vault.list()).boards.filter(b => b.title === create.title)).toHaveLength(1)
})

it('removes only the new, unused upload when a board pass expires during upload', async () => {
  const { s, tool } = await fixture()
  const file = path.join(s.dir, 'sun.png').replaceAll('\\', '/')
  fs.writeFileSync(file, makePng(40, 30))
  const outline = `## Night\n![Sun](<${file}>)`
  expect((await tool('preview_board', { outline })).isError).toBe(false)
  const names = () => fs.readdirSync(path.join(s.dir, 'assets'))
  const before = names()
  const put = s.vault.putImage.bind(s.vault)
  vi.spyOn(s.vault, 'putImage').mockImplementationOnce(async (...args) => {
    const result = await put(...args)
    expect(names()).not.toEqual(before)
    s.advanceClock(PASS_TTL_MS)
    return result
  })
  const result = await tool('create_board', { outline, title: 'Night', request: 'Make a study' })
  expect(result.text).toContain(noBoardPass.detail)
  expect(names()).toEqual(before)
})

it('checks board creation atomically even when there are no pictures to upload', async () => {
  const { tool } = await fixture()
  const outline = '## Study\nA card'
  const create = () => tool('create_board', { outline, title: 'Study', request: 'Make a study' })
  expect((await create()).text).toContain(noBoardPass.detail)
  expect((await tool('preview_board', { outline })).isError).toBe(false)
  expect((await Promise.all([create(), create()])).map(r => r.isError).sort()).toEqual([false, true])
})

it('allows a single Stash placement with no look or pass', async () => {
  const { s, board, tool } = await fixture()
  fs.writeFileSync(path.join(s.dir, 'stash', 'idea.txt'), 'A new idea')
  const items = (await apiRequest(s, 'GET', '/api/stash')).json?.items as { id: string }[]
  expect((await tool('propose_capture', { board, id: items[0]!.id })).isError).toBe(false)
})

it('invalidates looks and passes even when a board returns to identical bytes via A -> B -> A', async () => {
  const { s, preview, submit } = await fixture()
  expect((await preview()).status).toBe(200)
  expect((await preview(addition)).status).toBe(200)
  const renamedB = await s.vault.rename(s.boardFile, 'Temporary Name', s.boardId)
  if (!renamedB.ok) throw Error('rename B failed')
  const renamedA = await s.vault.rename(renamedB.file, s.boardDoc.title, s.boardId)
  if (!renamedA.ok) throw Error('rename A failed')
  expect((await postDraft(s, renamedA.file, draft, { agent: 'A' })).json).toEqual(noProposalPass)
  expect((await preview(addition, 'A', renamedA.file)).json?.error).toBe('look-first')
  expect((await submit()).json).toEqual(noProposalPass)
})

it('refuses a pass when add-image changes filename even with identical picture bytes', async () => {
  const { s, tool, board } = await fixture()
  const bytes = makePng(32, 48)
  const fileA = path.join(s.dir, 'alpha.png')
  const fileB = path.join(s.dir, 'beta.png')
  fs.writeFileSync(fileA, bytes)
  fs.writeFileSync(fileB, bytes)
  expect((await tool('preview_proposal', { board })).isError).toBe(false)
  expect((await tool('preview_proposal', { board, changes: [{ kind: 'add-image', file: fileA }] })).isError).toBe(false)
  const renamedSubmit = await tool('propose_changes', { board, reason: 'Try rename', changes: [{ kind: 'add-image', file: fileB }] })
  expect(renamedSubmit.isError).toBe(true)
  expect(renamedSubmit.text).toContain(noProposalPass.detail)
})

it('cleans up uploaded images when submission fails for non-pass reasons (404 after rename or failed create_board)', async () => {
  const { s, tool, board } = await fixture()
  const file = path.join(s.dir, 'orphan.png')
  const bytes = makePng(32, 48)
  fs.writeFileSync(file, bytes)
  const names = () => fs.readdirSync(path.join(s.dir, 'assets'))
  const before = names()

  // 1. Proposal upload followed by board rename -> POST to old filename returns 404 and removes the upload.
  expect((await tool('preview_proposal', { board })).isError).toBe(false)
  expect((await tool('preview_proposal', { board, changes: [{ kind: 'add-image', file }] })).isError).toBe(false)
  const id1 = newId()
  const body1 = Buffer.concat([Buffer.from(JSON.stringify({ name: 'orphan.png', type: 'image/png', base: null, ids: [id1] }) + '\n'), bytes])
  expect((await apiRequest(s, 'PUT', `/api/assets/${id1}?board=new&proposal=1`, body1, { [AGENT_HEADER]: 'A' })).status).toBe(200)
  expect(names()).not.toEqual(before)
  const renamed = await s.vault.rename(board, 'Renamed Studio', s.boardId)
  if (!renamed.ok) throw Error('rename failed')
  const stalePost = await postDraft(s, board, { reason: 'Stale target', changes: [{ kind: 'add-image', file }], images: { [file]: { asset: id1 } } }, { agent: 'A' })
  expect(stalePost.status).toBe(404)
  expect(names()).toEqual(before)

  // 2. create_board upload followed by a non-pass createAgentBoard refusal removes the upload.
  const fileSlash = file.replaceAll('\\', '/')
  const outline = `## Study\n![Orphan](<${fileSlash}>)`
  expect((await tool('preview_board', { outline })).isError).toBe(false)
  vi.spyOn(s.vault, 'createAgentBoard').mockResolvedValueOnce({ ok: false, error: 'cannot-write', reason: 'other', place: 'boards', code: 'EACCES' })
  const failedCreate = await tool('create_board', { title: 'Blocked', request: 'Try create', outline })
  expect(failedCreate.isError).toBe(true)
  expect(names()).toEqual(before)

  // 3. Proposal with empty reason (400 bad-request) cleans up uploaded image + companion.
  const id2 = newId()
  const body2 = Buffer.concat([Buffer.from(JSON.stringify({ name: 'orphan.png', type: 'image/png', base: null, ids: [id2] }) + '\n'), bytes])
  expect((await apiRequest(s, 'PUT', `/api/assets/${id2}?board=new&proposal=1`, body2, { [AGENT_HEADER]: 'A' })).status).toBe(200)
  expect(names()).not.toEqual(before)
  const emptyReason = await postDraft(s, renamed.file, { reason: '', changes: [{ kind: 'add-image', file }], images: { [file]: { asset: id2 } } }, { agent: 'A' })
  expect(emptyReason.status).toBe(400)
  expect(names()).toEqual(before)
})

it('refuses to mint a pass if the board mutates A -> B -> A while a preview render is in flight', async () => {
  const renderer = stubPreviewRenderer()
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  let renderStarted!: () => void
  const started = new Promise<void>(resolve => { renderStarted = resolve })
  const baseRender = renderer.renderProposal.bind(renderer)
  let count = 0
  vi.spyOn(renderer, 'renderProposal').mockImplementation(async req => {
    count++
    if (count === 2) {
      renderStarted()
      await paused
    }
    return baseRender(req)
  })
  const { s, preview, submit } = await fixture({ previewRenderer: renderer })
  expect((await preview()).status).toBe(200)
  const inflight = preview(addition)
  await started
  const renamedB = await s.vault.rename(s.boardFile, 'Mid-render', s.boardId)
  if (!renamedB.ok) throw Error('rename B failed')
  const renamedA = await s.vault.rename(renamedB.file, s.boardDoc.title, s.boardId)
  if (!renamedA.ok) throw Error('rename A failed')
  release()
  expect((await inflight).status).toBe(409)
  expect((await submit()).json).toEqual(noProposalPass)
})

it('keeps pending picture upload receipt when another row applies directly, and applies measuredLayout on direct edits', async () => {
  const renderer = stubPreviewRenderer()
  const baseRender = renderer.renderProposal.bind(renderer)
  vi.spyOn(renderer, 'renderProposal').mockImplementation(async req => {
    const res = await baseRender(req)
    if (res.ok && req.proposal) {
      return {
        ...res,
        measuredLayout: {
          before: { 'tx-front': { width: 160, height: 900 } },
          byKey: {},
        },
      }
    }
    return res
  })
  const { s, tool } = await fixture({ previewRenderer: renderer })
  const saved = await s.vault.createAgentBoard({
    ...s.boardDoc,
    title: 'DirectStudy',
    frames: s.boardDoc.frames.map(f => f.id === 'f-notes' ? { ...f, layout: 'column' as const } : f),
  }, 'A', 'Test', 'initial')
  if (!saved.ok) throw Error(saved.error)
  const board = saved.file
  const row = (await s.vault.list()).boards.find(r => r.file === board)!
  expect((await s.vault.setDirectEdits(board, row.id!, true)).ok).toBe(true)

  // 1. Direct edit places a card below a wrapped text card using the pass's measuredLayout height.
  const placeChanges = [{ kind: 'add-text', words: 'Below tall card', place: { below: 'tx-front' } }]
  expect((await tool('preview_proposal', { board })).isError).toBe(false)
  expect((await tool('preview_proposal', { board, changes: placeChanges })).isError).toBe(false)
  const applied = await tool('propose_changes', { board, reason: 'Place below tall', changes: placeChanges })
  expect(applied.isError, applied.text).toBe(false)
  const loaded = await s.vault.proposalBoard(board)
  expect('ok' in loaded).toBe(false)
  if (!('ok' in loaded)) {
    const added = loaded.doc.objects.find(o => o.type === 'text' && o.text === 'Below tall card')
    expect(added?.top).toBe(320 + 900 + 24)
  }

  // 2. Mixed direct-edit + pending picture (blocked by linked note in column frame): rejecting the picture deletes its PNG & companion.
  const file = path.join(s.dir, 'mixed.png')
  fs.writeFileSync(file, makePng(40, 30))
  const names = () => fs.readdirSync(path.join(s.dir, 'assets'))
  const before = names()
  const mixed = [
    { kind: 'add-text', words: 'Applies directly', place: { in: 'f-sleeves' } },
    { kind: 'add-image', file, place: { in: 'f-notes' } },
  ]
  expect((await tool('preview_proposal', { board })).isError).toBe(false)
  const mixedPreview = await tool('preview_proposal', { board, changes: mixed })
  expect(mixedPreview.isError, mixedPreview.text).toBe(false)
  const mixedRes = await tool('propose_changes', { board, reason: 'Mixed direct and pending', changes: mixed })
  expect(mixedRes.isError, mixedRes.text).toBe(false)
  expect(mixedRes.text).toContain('applied')
  expect(mixedRes.text).toContain('pending')
  expect(names().length).toBeGreaterThan(before.length)

  const list = await s.vault.proposals(board, 'pending')
  expect(list.ok && list.proposals.length).toBe(1)
  const pid = list.ok ? list.proposals[0]!.id : ''
  const decided = await s.vault.decideProposal(board, pid, [{ n: 2, state: 'rejected' }])
  expect(decided.ok).toBe(true)
  expect(names()).toEqual(before)
})
