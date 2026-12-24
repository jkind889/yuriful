import fs from 'node:fs'
import http from 'node:http'
import { once } from 'node:events'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { newId } from '../src/model/id.ts'
import type { InboxItem } from '../src/model/inbox.ts'
import type { AddVideoItem, Proposal } from '../src/model/proposals/index.ts'
import { findImageFile, imageFileName } from '../src/model/vaultNames.ts'
import { companionPath } from './imageCompanion.ts'
import { NO_BROWSER } from './previewBrowser.ts'
import { noProposalPass, proposalChangesFingerprint, sha256Hex } from './previewGate.ts'
import { previewVideos, stillAssets } from './previewVideos.ts'
import { confirmVideos, ProposalStore } from './proposals.ts'
import {
  apiRequest, getProposals, makePng, postDraft, postOutcomes, sendHttp, startProposalServer,
  stubPreviewRenderer, type ProposalServer, type StartServerOptions,
} from './proposals.testkit.ts'
import { callTool } from './readingTools.ts'
import { settleUploads } from './rejectedImages.ts'
import { sendVideo } from './videoCapture.ts'
import { mp4, videoBoard, webm } from './video.testkit.ts'

let s: ProposalServer
const route = '/api/preview/video'
const headers = { 'Content-Type': 'video/mp4', 'X-Yuriful-Name': 'Short%20film.mp4' }
const stage = (bytes = mp4) => apiRequest(s, 'POST', route, bytes, headers)
const preview = (body: object) => apiRequest(s, 'POST', '/api/boards/' + encodeURIComponent(s.boardFile) + '/preview-proposal', body)
const local = () => path.join(s.dir, '.yuriful', 'local', s.vault.device)
const assets = () => path.join(s.dir, 'assets')
const temps = () => fs.readdirSync(path.join(local(), 'preview-videos'))
const receipts = () => fs.readdirSync(path.join(local(), 'proposal-uploads'))
async function start(options: StartServerOptions = {}) {
  const renderer = stubPreviewRenderer()
  s = await startProposalServer({ previewGate: true, previewRenderer: renderer, ...options })
  return { renderer, extract: vi.spyOn(renderer, 'extractVideo'), draw: vi.spyOn(renderer, 'renderProposal') }
}
afterEach(async () => {
  vi.useRealTimers()
  await s.close()
})

it('checks authorization, type and size, supports seeking and drops a failed decode without granting a pass', async () => {
  const { extract } = await start({ limits: { save: 32768, image: 32768, video: mp4.length } })
  expect((await sendHttp(s.port, 'POST', route, headers, mp4)).status).toBe(401)
  expect((await stage(Buffer.concat([mp4, webm]))).status).toBe(413)
  expect((await stage(webm)).status).toBe(400)
  expect(temps()).toEqual([])
  const staged = await stage()
  expect(staged).toMatchObject({ status: 200, json: { ok: true, hash: sha256Hex(mp4) + ':Short film.mp4', name: 'Short film.mp4', type: 'video/mp4' } })
  const id = staged.json!.id
  const url = route + '/' + id
  expect((await sendHttp(s.port, 'GET', url)).status).toBe(401)
  expect(await apiRequest(s, 'HEAD', url)).toMatchObject({ status: 200, headers: { 'accept-ranges': 'bytes', 'content-length': String(mp4.length) } })
  expect(await apiRequest(s, 'GET', url, undefined, { Range: 'bytes=4-7' })).toMatchObject({
    status: 206, text: 'ftyp', headers: { 'content-range': 'bytes 4-7/' + mp4.length },
  })
  expect((await apiRequest(s, 'GET', url, undefined, { Range: 'bytes=99999-' })).status).toBe(416)
  expect((await preview({})).status).toBe(200)
  extract.mockResolvedValueOnce({ ok: false, error: 'Unsupported codec' })
  const changes = [{ kind: 'add-video', file: 'film' }]
  const body = { changes, videos: [{ file: 'film', previewVideoId: id }] }
  expect(await preview(body)).toMatchObject({ status: 422, json: { error: 'invalid-draft', refusals: ['Short film.mp4: Unsupported codec'] } })
  expect(extract).toHaveBeenCalledWith({ url, name: 'Short film.mp4' })
  expect(temps()).toEqual([])
  expect((await apiRequest(s, 'GET', url)).status).toBe(404)
  expect((await preview(body)).status).toBe(422)
  const fingerprint = proposalChangesFingerprint(changes, new Map([['film', String(staged.json!.hash)]]))
  expect((await apiRequest(s, 'POST', '/api/preview/check', { board: s.boardFile, fingerprint })).json).toEqual(noProposalPass)
})

it('removes abandoned originals on expiry and startup, keeping unrelated files', async () => {
  await start()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const url = route + '/' + (await stage()).json!.id
  await vi.advanceTimersByTimeAsync(300_000)
  vi.useRealTimers()
  expect((await apiRequest(s, 'GET', url)).status).toBe(404)
  await expect.poll(temps).toEqual([])
  await stage()
  fs.writeFileSync(path.join(local(), 'preview-videos', 'notes.txt'), 'keep')
  previewVideos(local())
  await expect.poll(temps).toEqual(['notes.txt'])
})

it('releases claimed handles even when the request exceeds the proposal limit or lacks a first look', async () => {
  await start()
  const row = async () => ({ file: 'film', previewVideoId: (await stage()).json!.id })
  const changes = [{ kind: 'add-video', file: 'film' }]
  expect((await preview({ changes, videos: Array(21).fill(await row()) })).status).toBe(400)
  expect(temps()).toEqual([])
  expect((await preview({ changes, videos: [await row()] })).status).toBe(409)
  expect(temps()).toEqual([])
})

it('clears partial uploads on disconnect and enforces the limit without Content-Length', async () => {
  await start({ limits: { save: 32768, image: 32768, video: mp4.length } })
  for (const abort of [true, false]) {
    const req = http.request({ hostname: '127.0.0.1', port: s.port, method: 'POST', path: route,
      headers: { ...headers, authorization: 'Bearer ' + s.vault.token } })
    req.on('error', () => {})
    req.write(mp4)
    await expect.poll(() => fs.existsSync(path.join(local(), 'preview-videos')) && temps().length).toBe(1)
    if (abort) req.destroy()
    else {
      req.end('overflow')
      const [response] = await once(req, 'response')
      response.resume()
      expect(response.statusCode).toBe(413)
    }
    await expect.poll(temps).toEqual([])
  }
})

it('checks the stored container, each image, dimensions and optional timing', async () => {
  await start()
  videoBoard(s.dir)
  const video = { asset: 'ocean', posterAsset: 'poster', keyframeAssets: ['first'], width: 640, height: 360, posterTimeSec: 0 }
  const confirm = (patch = {}) => confirmVideos(s.dir, { clip: { ...video, ...patch } }).get('clip')
  expect(confirm()).toEqual(video)
  for (const patch of [{ asset: 'poster' }, { posterAsset: 'ocean' }, { keyframeAssets: ['absent'] }, { keyframeAssets: Array(9).fill('first') },
    { durationSec: 0 }, { height: NaN }, { width: Infinity }, { posterTimeSec: -1 }]) expect(confirm(patch)).toHaveProperty('refusal')
  fs.writeFileSync(path.join(assets(), 'Waves-ocean.mp4'), webm)
  expect(confirm()).toHaveProperty('refusal')
})

it('protects a Stash proposal even if every file has a receipt, then cleans an unrelated rejection', async () => {
  await start()
  const row: AddVideoItem = { kind: 'add-video', n: 1, asset: newId(), posterAsset: newId(), keyframeAssets: [newId()],
    sourceWidth: 640, sourceHeight: 360, outcome: { state: 'rejected', at: 1 } }
  const original = fs.readdirSync(assets())
  for (const id of [row.asset, row.posterAsset, ...row.keyframeAssets!]) {
    const video = id === row.asset
    const saved = await s.vault.putImage({ id, name: 'Film', proposalUpload: true, type: video ? 'video/mp4' : 'image/png',
      bytes: video ? mp4 : makePng(20, 10) }, { base: null, ids: [id] }, 'new')
    expect(saved.ok).toBe(true)
  }
  expect(receipts()).toHaveLength(3)
  const stash = { inbox: newId(), items: [row] } as Proposal
  settleUploads(s.dir, local(), [row], [stash], () => [])
  expect(receipts()).toHaveLength(3)
  expect(fs.readdirSync(assets())).toHaveLength(original.length + 5)
  settleUploads(s.dir, local(), [row], [], () => [])
  expect(receipts()).toEqual([])
  expect(fs.readdirSync(assets())).toEqual(original)
})

it('checks the actual upload and cleans it when there is no matching pass', async () => {
  await start()
  const original = fs.readdirSync(assets())
  const asset = newId()
  const line = JSON.stringify({ base: null, ids: [asset], name: 'Film.mp4', type: 'video/mp4' })
  expect((await apiRequest(s, 'PUT', '/api/assets/' + asset + '?board=new&proposal=1', Buffer.concat([Buffer.from(line + '\n'), mp4]))).status).toBe(200)
  expect(receipts()).toHaveLength(1)
  const draft = { reason: 'Try it', changes: [{ kind: 'add-video', file: 'film' }], videos: { film: { asset } } }
  expect((await postDraft(s, s.boardFile, draft)).json).toEqual(noProposalPass)
  expect(fs.readdirSync(assets())).toEqual(original)
  expect(receipts()).toEqual([])
})

it('requires a browser to generate missing stills for a Stash video', async () => {
  await start({ previewRenderer: null })
  const item = (await apiRequest(s, 'POST', '/api/stash/video', mp4, headers)).json!.item as InboxItem
  const result = await callTool(s.dir, 'propose_capture', { board: s.boardFile, id: item.id })
  expect(result.text).toContain(NO_BROWSER)
})

it('extracts a Stash poster once even after refusal, previews the actual bytes and preserves every file on rejection', async () => {
  const { extract, draw } = await start()
  const item = (await apiRequest(s, 'POST', '/api/stash/video', mp4, headers)).json!.item as InboxItem
  const place = () => callTool(s.dir, 'propose_capture', { board: s.boardFile, id: item.id })
  const png = { mimeType: 'image/png' as const, dataBase64: makePng(3, 2).toString('base64'), width: 3, height: 2 }
  const checks = { refusals: ['Overlaps a card.'], warnings: ['Check this edge.'] }
  draw.mockImplementation(async () => ({ ok: true, overview: png, close: png, boxes: [], checks }))
  const refused = await place()
  expect(extract).toHaveBeenCalledWith({ url: '/api/stash/video/' + item.id, name: item.video!.name })
  const saved = ((await apiRequest(s, 'GET', '/api/stash')).json!.items as InboxItem[])[0]!.video!
  expect(saved).toMatchObject({ width: 320, height: 180, durationSec: 3, keyframeAssets: [expect.any(String)] })
  const files = fs.readdirSync(assets())
  expect(refused, refused.text).toMatchObject({ isError: true, stills: [{ label: 'Overview' }, { label: 'Close view' }] })
  expect(draw.mock.calls[0]![0].assets).toEqual([{ id: saved.posterAsset, mimeType: 'image/png', dataBase64: makePng(32, 18).toString('base64') }])
  checks.refusals = []
  expect((await place()).isError).toBe(false)
  expect(extract).toHaveBeenCalledOnce()
  const [proposal] = (await getProposals(s, s.boardFile)).json!.proposals as Proposal[]
  expect(proposal).toMatchObject({ inbox: item.id, warnings: checks.warnings, preview: { overview: true, close: true },
    items: [{ kind: 'add-video', asset: item.id, posterAsset: saved.posterAsset, keyframeAssets: saved.keyframeAssets }] })
  expect((await postOutcomes(s, s.boardFile, proposal!.id, [{ n: 1, state: 'rejected' }])).status).toBe(200)
  expect(fs.readdirSync(assets())).toEqual(files)
  expect(fs.existsSync(path.join(local(), 'proposal-uploads'))).toBe(false)
})

it('removes all fresh files if proposal storage refuses after the pass supplied its stills', async () => {
  const { extract } = await start()
  const file = path.join(s.dir, 'Film.mp4')
  fs.writeFileSync(file, mp4)
  const board = s.boardFile
  const changes = [{ kind: 'add-video', file }]
  const before = fs.readdirSync(assets())
  await callTool(s.dir, 'preview_proposal', { board })
  const previewed = await callTool(s.dir, 'preview_proposal', { board, changes })
  expect(previewed.isError, previewed.text).toBe(false)
  const create = vi.spyOn(ProposalStore.prototype, 'publish').mockImplementationOnce(async () => {
    expect(receipts()).toHaveLength(3)
    return { ok: false, error: 'bad-request', detail: 'Could not store the proposal.' }
  })
  const result = await callTool(s.dir, 'propose_changes', { board, changes, reason: 'Study' })
  expect(result.text).toContain('Could not store the proposal.')
  expect(create).toHaveBeenCalledOnce()
  expect(extract).toHaveBeenCalledOnce()
  expect(fs.readdirSync(assets())).toEqual(before)
  expect(receipts()).toEqual([])
})

it.each(['propose_changes', 'follow_up'])('matches mixed media before upload and saves the exact stills once for %s', async tool => {
  const { extract } = await start()
  let board = s.boardFile
  if (tool === 'follow_up') {
    const created = await s.vault.createAgentBoard({ ...s.boardDoc, title: 'Motion' }, 'Agent', 'Motion', 'initial')
    if (!created.ok) throw Error(created.error)
    board = created.file
    const row = (await s.vault.list()).boards.find(b => b.file === board)!
    expect((await s.vault.setDirectEdits(board, row.id!, true)).ok).toBe(true)
  }
  const file = path.join(s.dir, 'Film.mp4')
  const picture = path.join(s.dir, 'Photo.png')
  fs.writeFileSync(file, mp4)
  fs.writeFileSync(picture, makePng(12, 10))
  const changes = [{ kind: 'add-video', file, caption: 'Watch the light.' }, { kind: 'add-image', file: picture }]
  const submit = () => callTool(s.dir, tool, { board, changes, reason: 'Compare light' })
  const before = fs.readdirSync(assets())
  await callTool(s.dir, 'preview_proposal', { board })
  const result = await callTool(s.dir, 'preview_proposal', { board, changes })
  expect(result.isError, result.text).toBe(false)
  expect(temps()).toEqual([])
  fs.appendFileSync(file, 'changed')
  expect((await submit()).text).toContain(noProposalPass.detail)
  fs.writeFileSync(file, mp4)
  fs.appendFileSync(picture, 'changed')
  expect((await submit()).text).toContain(noProposalPass.detail)
  fs.writeFileSync(picture, makePng(12, 10))
  expect(fs.readdirSync(assets())).toEqual(before)
  const submitted = await submit()
  expect(submitted.isError, submitted.text).toBe(false)
  expect(extract).toHaveBeenCalledOnce()
  const list = (await getProposals(s, board, 'all')).json!
  const [proposal] = list.proposals as Proposal[]
  const video = proposal!.items[0] as AddVideoItem
  const names = fs.readdirSync(assets())
  expect(list.videos).toEqual([[video.asset, findImageFile(video.asset, names)]])
  for (const [id, bytes] of [[video.posterAsset, makePng(32, 18)], [video.keyframeAssets![0]!, makePng(16, 9)]] as const) {
    const name = findImageFile(id, names)!
    expect(list.images).toContainEqual([id, name])
    expect(fs.readFileSync(path.join(assets(), name))).toEqual(bytes)
    expect(fs.existsSync(companionPath(s.dir, name))).toBe(true)
  }
  expect((await submit()).isError).toBe(true)
  if (tool === 'follow_up') expect(video.outcome?.state).toBe('accepted')
  else {
    expect(receipts()).toHaveLength(4)
    expect((await postOutcomes(s, board, proposal!.id, [{ n: 1, state: 'rejected' }, { n: 2, state: 'rejected' }])).status).toBe(200)
    expect(fs.readdirSync(assets())).toEqual(before)
  }
  expect(receipts()).toEqual([])
})

it('discards staged preview videos on DELETE and cleans aborted proposal uploads via abort-uploads', async () => {
  await start()
  const staged = await stage(mp4)
  expect(staged.status).toBe(200)
  const id = staged.json!.id as string
  expect(temps()).toEqual([`${id}.tmp`])
  const del = await apiRequest(s, 'DELETE', `/api/preview/video/${encodeURIComponent(id)}`)
  expect(del.status).toBe(200)
  expect(temps()).toEqual([])

  const assetId = newId()
  const put = await sendVideo({ port: s.port, token: s.vault.token }, (async function* () { yield mp4 })(), 'video/mp4', 'abort.mp4', 'AgentA', { asset: assetId })
  expect(put.status).toBe(200)
  expect(findImageFile(assetId, fs.readdirSync(assets()))).toBeTruthy()
  const abort = await apiRequest(s, 'POST', '/api/proposals/abort-uploads', JSON.stringify({ ids: [assetId] }), {
    'Content-Type': 'application/json', 'X-Yuriful-Agent': 'AgentA',
  })
  expect(abort.status).toBe(200)
  expect(findImageFile(assetId, fs.readdirSync(assets()))).toBeNull()
})

it('preserves dotted video stems in still filenames so Stash readStill finds exact poster and kf assets', () => {
  const stills = stillAssets(
    { asset: 'v1', posterAsset: 'p1', keyframeAssets: ['k1', 'k2'], width: 320, height: 180, posterTimeSec: 0 },
    { sourceWidth: 320, sourceHeight: 180, posterTimeSec: 0, poster: { mimeType: 'image/webp', bytes: Buffer.from('p') }, keyframes: [{ mimeType: 'image/webp', bytes: Buffer.from('1') }, { mimeType: 'image/png', bytes: Buffer.from('2') }] },
    'Canonical.v2.webm',
  )
  expect(stills.map(s => imageFileName(s))).toEqual([
    'Canonical.v2-poster-p1.webp',
    'Canonical.v2-kf1-k1.webp',
    'Canonical.v2-kf2-k2.png',
  ])
})
