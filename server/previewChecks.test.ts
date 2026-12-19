import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_HEADER } from '../src/persistence/vaultApi.ts'
import { noBoardPass, noProposalPass } from './previewGate.ts'
import { proposalsDir } from './proposals.ts'
import {
  apiRequest, makePng, postDraft, postOutcomes, readStoredProposals, sendHttp,
  saveUpdatedBoard, startProposalServer, stubPreviewRenderer, type ProposalServer,
} from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'

const running: ProposalServer[] = []
afterEach(async () => {
  for (const s of running.splice(0)) await s.close()
})

const warnings = ['The caption overlaps a card.']
const refusals = ['The title is clipped.']
const changes = [{ kind: 'add-text', words: 'New idea' }]
const draft = { reason: 'Explain the concept', changes }
const png = (width: number) => ({ mimeType: 'image/png' as const, width, height: 2, dataBase64: makePng(width, 2).toString('base64') })
const overview = png(4)
const close = png(3)

async function fixture() {
  const renderer = stubPreviewRenderer()
  const checks = { refusals: [...refusals], warnings }
  vi.spyOn(renderer, 'renderDraft').mockImplementation(async () => ({ ok: true, ...overview, boxes: [], checks }))
  const draw = vi.spyOn(renderer, 'renderProposal').mockImplementation(async () => ({ ok: true, overview, close, boxes: [], checks }))
  const s = await startProposalServer({ previewGate: true, previewRenderer: renderer })
  running.push(s)
  const board = s.boardFile
  const tool = (name: string, input: object) => callTool(s.dir, name, input, { agent: 'A' })
  const stored = () => readStoredProposals(s.dir, s.boardId)
  const dir = proposalsDir(s.dir, s.boardId)!
  const base = `/api/boards/${encodeURIComponent(board)}`
  const preview = () => apiRequest(s, 'POST', base + '/preview-proposal', { changes }, { [AGENT_HEADER]: 'A' })
  const submit = () => postDraft(s, board, draft, { agent: 'A' })
  return { s, board, tool, stored, dir, checks, draw, base, preview, submit }
}

it('shows the refused board PNG and blocks creation until a warning-only preview passes', async () => {
  const { tool, checks } = await fixture()
  const outline = '## Study\nA card'
  const preview = () => tool('preview_board', { outline })
  const create = () => tool('create_board', { title: 'Study', request: 'Make a study', outline })
  const image = { data: overview.dataBase64, mimeType: 'image/png' }
  const refused = await preview()
  expect(refused).toMatchObject({ isError: true, image })
  expect(refused.text).toContain(`Refused:\n- ${refusals[0]}`)
  expect(refused.text).toContain(`Warned:\n- ${warnings[0]}`)
  expect((await create()).text).toContain(noBoardPass.detail)
  checks.refusals = []
  expect(await preview()).toMatchObject({ isError: false, image, text: expect.stringContaining(`Warned:\n- ${warnings[0]}`) })
  expect((await create()).isError).toBe(false)
})

it('keeps a look separate from checks, returns both refusal pictures and stores only the passing preview', async () => {
  const { board, tool, stored, dir, checks, preview, submit } = await fixture()
  expect((await tool('preview_proposal', { board })).isError).toBe(false)
  expect(await preview()).toMatchObject({ status: 422, json: { ok: false, error: 'check-failed', warnings, refusals, overview, close } })
  const refused = await tool('preview_proposal', { board, changes })
  expect(refused).toMatchObject({ isError: true, stills: [
    { label: 'Overview', data: overview.dataBase64, mimeType: 'image/png' },
    { label: 'Close view', data: close.dataBase64, mimeType: 'image/png' },
  ] })
  expect(refused.text).toContain(`Refused:\n- ${refusals[0]}`)
  expect(refused.text).toContain(`Warned:\n- ${warnings[0]}`)
  expect((await submit()).json).toEqual(noProposalPass)
  checks.refusals = []
  expect(await tool('preview_proposal', { board, changes })).toMatchObject({ isError: false, text: expect.stringContaining(`Warned:\n- ${warnings[0]}`) })
  expect(fs.existsSync(dir)).toBe(false)
  expect((await submit()).status).toBe(201)
  expect(stored()).toMatchObject([{ warnings, preview: { overview: true, close: true } }])
  const id = stored()[0]!.id
  expect(fs.readFileSync(path.join(dir, id + '.overview.png'))).toEqual(makePng(4, 2))
  expect(fs.readFileSync(path.join(dir, id + '.close.png'))).toEqual(makePng(3, 2))
  expect((await submit()).json).toEqual(noProposalPass)
})

it('serves only authenticated, plain proposal pictures and keeps them after a decision', async () => {
  const { s, board, tool, stored, dir, checks, base, preview, submit } = await fixture()
  checks.refusals = []
  await tool('preview_proposal', { board })
  await preview()
  expect((await submit()).status).toBe(201)
  const id = stored()[0]!.id
  expect((await postOutcomes(s, board, id, [{ n: 1, state: 'rejected' }])).status).toBe(200)
  expect(stored()[0]).toMatchObject({ warnings, preview: { overview: true, close: true } })
  const url = (view: string, key = id) => `${base}/proposals/${key}/preview/${view}`
  for (const [view, width] of [['overview', 4], ['close', 3]] as const) {
    expect((await sendHttp(s.port, 'GET', url(view))).status).toBe(401)
    const response = await fetch(`http://127.0.0.1:${s.port}${url(view)}`, { headers: { Authorization: 'Bearer ' + s.vault.token } })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    const bytes = makePng(width, 2)
    expect(response.headers.get('content-length')).toBe(String(bytes.length))
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
  }
  expect(await apiRequest(s, 'POST', url('close'))).toMatchObject({ status: 405, headers: { allow: 'GET' } })
  for (const target of [url('other'), url('close', '..%2Ffile'), url('close', '%zz'), url('close').replace(base, '/api/boards/bad%2Ffile')]) {
    expect((await apiRequest(s, 'GET', target)).status).toBe(400)
  }
  expect((await apiRequest(s, 'GET', url('overview', 'missing'))).status).toBe(404)
  fs.unlinkSync(path.join(dir, id + '.close.png'))
  expect((await apiRequest(s, 'GET', url('close'))).status).toBe(404)
  const elsewhere = dir + '-moved'
  fs.renameSync(dir, elsewhere)
  fs.symlinkSync(elsewhere, dir, 'junction')
  expect((await apiRequest(s, 'GET', url('overview'))).status).toBe(404)
})

it('revokes an earlier pass if the same draft now fails, even with only an overview', async () => {
  const { board, tool, draw, checks, preview, submit } = await fixture()
  checks.refusals = []
  await tool('preview_proposal', { board })
  expect((await preview()).status).toBe(200)
  draw.mockResolvedValueOnce({ ok: true, overview, boxes: [], checks: { refusals, warnings: [] } })
  expect(await tool('preview_proposal', { board, changes })).toMatchObject({
    isError: true, text: expect.stringContaining(refusals[0]!), stills: [{ label: 'Overview', data: overview.dataBase64 }],
  })
  expect((await submit()).json).toEqual(noProposalPass)
})

it('leaves no partial proposal or stray pictures when the close view cannot be written', async () => {
  const { board, tool, dir, checks, preview, submit } = await fixture()
  checks.refusals = []
  await tool('preview_proposal', { board })
  expect((await preview()).status).toBe(200)
  const link = fs.linkSync
  const fail = vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
    if (String(to).endsWith('.close.png')) throw Object.assign(Error('Disk full'), { code: 'ENOSPC', syscall: 'link' })
    link(from, to)
  })
  try {
    expect(await submit()).toMatchObject({ status: 507, json: { error: 'cannot-write' } })
    expect(fs.readdirSync(dir)).toEqual([])
  } finally {
    fail.mockRestore()
  }
})

it('checks a Stash picture in one call with live notes and the original bytes, saving nothing on either failure', async () => {
  const { s, board, tool, stored, dir, checks, draw } = await fixture()
  const bytes = makePng(30, 20)
  fs.writeFileSync(path.join(s.dir, 'stash', 'idea.png'), bytes)
  const items = (await apiRequest(s, 'GET', '/api/stash')).json?.items as { id: string; image: { asset: string } }[]
  const { id, image } = items[0]!
  const place = () => tool('propose_capture', { board, id })
  draw.mockResolvedValueOnce({ ok: false, error: 'Rendering failed.' })
  expect(await place()).toMatchObject({ isError: true, text: expect.stringContaining('Rendering failed.') })
  const refusedStash = await place()
  expect(refusedStash).toMatchObject({
    isError: true,
    text: expect.stringContaining(refusals[0]!),
    stills: [
      { label: 'Overview', data: overview.dataBase64, mimeType: 'image/png' },
      { label: 'Close view', data: close.dataBase64, mimeType: 'image/png' },
    ],
  })
  expect(stored()).toEqual([])
  expect(fs.existsSync(dir)).toBe(false)
  checks.refusals = []
  expect((await place()).isError).toBe(false)
  const request = draw.mock.calls[2]![0]
  expect(request.proposal).toMatchObject({ inbox: id, items: [{ kind: 'add-image', asset: image.asset }] })
  expect(request.assets).toEqual([{ id: image.asset, dataBase64: bytes.toString('base64'), mimeType: 'image/png' }])
  expect(request.assetUrls.assetcover01).toContain('/api/assets/')
  expect(request.doc.objects.find(o => o.id === 'nt-pressing')).toMatchObject({ text: expect.stringContaining('Warm grain on side B') })
  expect(stored()).toMatchObject([{ inbox: id, warnings, preview: { overview: true, close: true } }])
  const pid = stored()[0]!.id
  expect(fs.readFileSync(path.join(dir, pid + '.overview.png'))).toEqual(makePng(4, 2))
  expect(fs.readFileSync(path.join(dir, pid + '.close.png'))).toEqual(makePng(3, 2))
})

it('refuses to attach a Stash preview to a different board revision', async () => {
  const { s, board, tool, stored, draw } = await fixture()
  fs.writeFileSync(path.join(s.dir, 'stash', 'idea.txt'), 'Literal text')
  const items = (await apiRequest(s, 'GET', '/api/stash')).json?.items as { id: string }[]
  draw.mockImplementationOnce(async () => {
    await saveUpdatedBoard(s, { ...s.boardDoc, objects: [] }, s.boardRev)
    return { ok: true, overview, close, boxes: [] }
  })
  expect(await tool('propose_capture', { board, id: items[0]!.id })).toMatchObject({
    isError: true, text: expect.stringContaining('board changed'),
  })
  expect(stored()).toEqual([])
})

it('keeps literal Stash placement available without a renderer and omits preview metadata', async () => {
  const s = await startProposalServer({ previewGate: true, previewRenderer: null })
  running.push(s)
  fs.writeFileSync(path.join(s.dir, 'stash', 'idea.txt'), '  Literal text\n\n  Second line')
  const items = (await apiRequest(s, 'GET', '/api/stash')).json?.items as { id: string }[]
  const placed = await callTool(s.dir, 'propose_capture', { board: s.boardFile, id: items[0]!.id }, { agent: 'A' })
  expect(placed.isError, placed.text).toBe(false)
  const [stored] = readStoredProposals(s.dir, s.boardId)
  expect(stored).toMatchObject({ literalCapture: true, inbox: items[0]!.id })
  expect(stored).not.toHaveProperty('warnings')
  expect(stored).not.toHaveProperty('preview')
})

it('stores more than 100 warnings without blocking submission and serves previews by board id after rename', async () => {
  const { s, board, tool, stored, checks, base, preview, submit } = await fixture()
  checks.refusals = []
  checks.warnings = Array.from({ length: 120 }, (_, i) => `Warning ${i + 1}. Fine if intended.`)
  await tool('preview_proposal', { board })
  expect((await preview()).status).toBe(200)
  expect((await submit()).status).toBe(201)
  const saved = stored()[0]!
  expect(saved.warnings).toHaveLength(100)
  expect(saved.warnings![99]).toBe('…and 21 more warnings. Fine if intended.')

  // Rename board through vault, then reuse its old filename for another board -> stale ?id=<boardId> URL still serves the original preview.
  const renamed = await s.vault.rename(board, 'Renamed Studio', s.boardId)
  expect(renamed.ok).toBe(true)
  const reuse = await s.vault.createAgentBoard({ ...s.boardDoc, title: s.boardDoc.title }, 'A', 'Reuse old name', 'run-reuse')
  expect(reuse.ok).toBe(true)
  const oldUrl = `${base}/proposals/${saved.id}/preview/overview?id=${encodeURIComponent(s.boardId)}`
  const res = await fetch(`http://127.0.0.1:${s.port}${oldUrl}`, { headers: { Authorization: 'Bearer ' + s.vault.token } })
  expect(res.status).toBe(200)
  expect(Buffer.from(await res.arrayBuffer())).toEqual(makePng(4, 2))
})
