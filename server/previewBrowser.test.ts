import fs from 'node:fs'
import path from 'node:path'
import type { Browser } from 'playwright-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../src/model/doc.ts'
import type { RenderDraftRequest, RenderTargetRequest } from '../src/render/protocol.ts'
import { previewAgentBoard } from './agentBoards.ts'
import { tokenCookie } from './handler.ts'
import { BROWSER_FAILED, createPreviewBrowser, findPreviewBrowser, NO_BROWSER, previewBrowserCandidates } from './previewBrowser.ts'
import {
  apiRequest, makePng, startProposalServer, STUDIO_COVER_ASSET_ID, stubPreviewRenderer,
  type ProposalServer, type StartServerOptions,
} from './proposals.testkit.ts'
import { snapshotFolderWithMtimes, writeVaultBoard } from './readingCommand.testkit.ts'
import { callTool } from './readingTools.ts'

const draft: RenderDraftRequest = { doc: createEmptyDoc(), assets: [], fonts: [] }
const target: RenderTargetRequest = { doc: draft.doc, target: 'board', width: 512, labels: true, assetUrls: {}, fontIds: [] }
const pageUrl = () => 'http://127.0.0.1:5050/render.html'

// Exercise the actual page callbacks against a fake bridge, without starting a browser.
function browserHarness() {
  vi.useFakeTimers()
  vi.stubEnv('YURIFUL_PREVIEW_BROWSER', process.execPath)
  const bridge = stubPreviewRenderer()
  vi.stubGlobal('window', { __yurifulPreview: bridge })
  const page = {
    goto: vi.fn(), route: vi.fn(), on: vi.fn(), isClosed: () => false, waitForFunction: vi.fn(),
    evaluate: vi.fn((fn, arg) => fn(arg)),
  }
  const browser = {
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => {}),
    isConnected: vi.fn(() => true),
  }
  const launch = vi.fn(async () => browser as unknown as Browser)
  const renderer = createPreviewBrowser({ pageUrl, token: 'vault-token', launch, idleMs: 100 })
  return { renderer, launch, browser, page, bridge }
}

const servers: ProposalServer[] = []
async function start(opts: StartServerOptions = {}) {
  const server = await startProposalServer(opts)
  servers.push(server)
  return server
}

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  for (const server of servers.splice(0)) await server.close()
})

describe('preview browser', () => {
  it('extracts stills through the authenticated page bridge', async () => {
    const { renderer, bridge } = browserHarness()
    const extract = vi.spyOn(bridge, 'extractVideo')
    const input = { url: '/api/preview/video/abc', name: 'Surf.mp4' }
    expect(await renderer.extractVideo(input)).toMatchObject({ ok: true, sourceWidth: 320 })
    expect(extract).toHaveBeenCalledWith(input)
    await renderer.close()
  })

  it('probes Chrome, Edge and the bundled Chromium in order, honoring explicit overrides', () => {
    vi.stubEnv('YURIFUL_PREVIEW_BROWSER', undefined)
    const bundled = vi.fn(() => 'bundled')
    expect(findPreviewBrowser(() => true, bundled)).toMatch(/chrome/i)
    expect(findPreviewBrowser(file => !/chrome/i.test(file), bundled)).toMatch(/edge/i)
    expect(bundled).not.toHaveBeenCalled()
    expect(findPreviewBrowser(file => file === 'bundled', bundled)).toBe('bundled')
    expect(findPreviewBrowser(() => false, bundled)).toBeNull()
    vi.stubEnv('YURIFUL_PREVIEW_BROWSER', 'chosen')
    expect(findPreviewBrowser(() => true, bundled)).toBe('chosen')
    expect(findPreviewBrowser(file => file !== 'chosen', bundled)).toBeNull()
    vi.stubEnv('YURIFUL_PREVIEW_BROWSER', 'none')
    expect(findPreviewBrowser(() => true, bundled)).toBeNull()
  })

  it('refuses missing browsers and failed launches without substituting a drawing, and falls back to the next installed browser on launch failure', async () => {
    const { renderer, launch, browser } = browserHarness()
    vi.stubEnv('YURIFUL_PREVIEW_BROWSER', 'none')
    expect(await renderer.renderDraft(draft)).toEqual({ ok: false, error: NO_BROWSER })
    expect(launch).not.toHaveBeenCalled()
    vi.stubEnv('YURIFUL_PREVIEW_BROWSER', process.execPath)
    launch.mockRejectedValueOnce(Error('launch failed'))
    expect(await renderer.renderTarget(target)).toEqual({ ok: false, error: NO_BROWSER })
    await renderer.close()

    // With Chrome + Edge + bundled candidates, a launch failure on Chrome falls through to Edge.
    vi.stubEnv('YURIFUL_PREVIEW_BROWSER', undefined)
    const candidates = [...previewBrowserCandidates(() => true, () => 'bundled')]
    expect(candidates.length).toBeGreaterThanOrEqual(2)
    expect(candidates[0]).toMatch(/chrome/i)
    expect(candidates.some(c => /edge/i.test(c))).toBe(true)
    const fallbackLaunch = vi.fn()
      .mockRejectedValueOnce(Error('chrome broken'))
      .mockResolvedValueOnce(browser as unknown as Browser)
    const fallbackRenderer = createPreviewBrowser({
      pageUrl, token: 'vault-token', launch: fallbackLaunch, idleMs: 100,
      candidates: () => ['C:/chrome.exe', 'C:/msedge.exe'],
    })
    expect(await fallbackRenderer.renderDraft(draft)).toMatchObject({ ok: true, mimeType: 'image/png' })
    expect(fallbackLaunch.mock.calls.map(c => c[0])).toEqual(['C:/chrome.exe', 'C:/msedge.exe'])
    await fallbackRenderer.close()
  })

  it('starts lazily, serializes the three render methods on one authenticated page and resets idle shutdown', async () => {
    const { renderer, launch, page, browser, bridge } = browserHarness()
    const first = vi.spyOn(bridge, 'renderDraft')
    const second = vi.spyOn(bridge, 'renderTarget')
    let finish!: () => void
    first.mockImplementationOnce(async req => {
      await new Promise<void>(resolve => { finish = resolve })
      return stubPreviewRenderer().renderDraft(req)
    })
    expect(launch).not.toHaveBeenCalled()
    const a = renderer.renderDraft(draft)
    const b = renderer.renderTarget(target)
    const third = vi.spyOn(bridge, 'renderProposal')
    const c = renderer.renderProposal({ doc: draft.doc, assets: [], assetUrls: {}, fontIds: [], highlights: [{ n: 1, ids: ['a'] }] })
    await vi.advanceTimersByTimeAsync(200)
    expect(first).toHaveBeenCalledWith(draft)
    expect(second).not.toHaveBeenCalled()
    expect(third).not.toHaveBeenCalled()
    expect(browser.close).not.toHaveBeenCalled()
    finish()
    expect(await a).toMatchObject({ ok: true, mimeType: 'image/png' })
    expect(await b).toMatchObject({ ok: true, mimeType: 'image/webp' })
    expect(second).toHaveBeenCalledWith(target)
    expect(await c).toMatchObject({ ok: true, close: { mimeType: 'image/png' } })
    expect(third).toHaveBeenCalledOnce()
    expect(browser.newPage).toHaveBeenCalledWith(expect.objectContaining({ extraHTTPHeaders: { Authorization: 'Bearer vault-token' } }))
    expect(page.goto).toHaveBeenCalledWith(pageUrl())
    await vi.advanceTimersByTimeAsync(90)
    await renderer.renderDraft(draft)
    await vi.advanceTimersByTimeAsync(90)
    expect(browser.close).not.toHaveBeenCalled()
    expect(launch).toHaveBeenCalledTimes(1)
    expect(page.goto).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10)
    expect(browser.close).toHaveBeenCalledTimes(1)
    await renderer.renderTarget(target)
    expect(launch).toHaveBeenCalledTimes(2)
    await renderer.close()
    await vi.advanceTimersByTimeAsync(100)
    expect(browser.close).toHaveBeenCalledTimes(2)
    expect((await renderer.renderDraft(draft)).ok).toBe(false)
    expect(launch).toHaveBeenCalledTimes(2)
  })

  it('recovers after a crash during drawing or a disconnect between requests', async () => {
    const { renderer, launch, page, browser } = browserHarness()
    page.evaluate.mockRejectedValueOnce(Error('Page crashed'))
    expect(await renderer.renderDraft(draft)).toEqual({ ok: false, error: BROWSER_FAILED })
    expect(browser.close).toHaveBeenCalledOnce()
    expect((await renderer.renderTarget(target)).ok).toBe(true)
    browser.isConnected.mockReturnValueOnce(false)
    expect((await renderer.renderDraft(draft)).ok).toBe(true)
    expect(launch).toHaveBeenCalledTimes(3)
    await renderer.close()
  })

  it('releases a stalled page so the next queued request can finish', async () => {
    const { renderer, launch, page, browser } = browserHarness()
    page.evaluate.mockImplementationOnce(() => new Promise(() => {}))
    const first = renderer.renderDraft(draft)
    const next = renderer.renderTarget(target)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await first).toEqual({ ok: false, error: BROWSER_FAILED })
    expect((await next).ok).toBe(true)
    expect(browser.close).toHaveBeenCalledOnce()
    expect(launch).toHaveBeenCalledTimes(2)
    await renderer.close()
  })

  it('closes a browser that finishes launching after shutdown begins and cancels queued work', async () => {
    const { renderer, launch, page, browser } = browserHarness()
    let finish!: () => void
    launch.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(browser as unknown as Browser)
    }))
    const first = renderer.renderDraft(draft)
    const next = renderer.renderTarget(target)
    await vi.advanceTimersByTimeAsync(1)
    const closing = renderer.close()
    finish()
    await closing
    expect((await first).ok).toBe(false)
    expect((await next).ok).toBe(false)
    expect(launch).toHaveBeenCalledOnce()
    expect(page.evaluate).not.toHaveBeenCalled()
    expect(browser.close).toHaveBeenCalledOnce()
  })
})

describe('POST /api/preview/board', () => {
  const url = '/api/preview/board'

  it('checks authentication, request size and payload before drawing', async () => {
    const renderer = stubPreviewRenderer()
    const draw = vi.spyOn(renderer, 'renderDraft')
    const srv = await start({ previewRenderer: renderer, limits: { save: 1000, image: 1000, draft: 512 } })
    const post = (body: unknown, headers?: Record<string, string>) => apiRequest(srv, 'POST', url, body, headers)
    expect((await post(draft, { Authorization: '' })).status).toBe(401)
    expect((await post(draft, { Origin: 'https://example.org' })).status).toBe(403)
    expect((await apiRequest(srv, 'GET', url)).status).toBe(405)
    expect((await post('x'.repeat(513))).status).toBe(413)
    for (const bad of ['{', { doc: {} }, { assets: {} }, { assets: [{ id: 'a', dataBase64: '!!' }] }, { fonts: [{ id: 'bad', dataBase64: 'YQ==' }] }]) {
      expect((await post(typeof bad === 'string' ? bad : { ...draft, ...bad })).status).toBe(400)
    }
    expect(draw).not.toHaveBeenCalled()
    expect(await post(draft, { Authorization: '', Cookie: tokenCookie(srv.vault.token) })).toMatchObject({
      status: 200, json: { ok: true, mimeType: 'image/png', boxes: [], width: 2, height: 1 },
    })
    draw.mockResolvedValueOnce({ ok: false, error: 'Cannot draw this picture.' })
    expect(await post(draft)).toMatchObject({ status: 422, json: { ok: false, detail: 'Cannot draw this picture.' } })
  })

  it('refuses a missing renderer or browser and reports the reason to the tool', async () => {
    vi.stubEnv('YURIFUL_PREVIEW_BROWSER', 'none')
    for (const previewRenderer of [null, createPreviewBrowser({ pageUrl, token: 'unused' })]) {
      const srv = await start({ previewRenderer })
      expect(await apiRequest(srv, 'POST', url, draft)).toMatchObject({ status: 503, json: { ok: false, detail: NO_BROWSER } })
      expect(await callTool(srv.dir, 'preview_board', { outline: '## Frame\nWords' })).toMatchObject({ isError: true, text: expect.stringContaining(NO_BROWSER) })
    }
  })

  it('validates outlines and remote paths before the offline refusal', async () => {
    const { dir } = await start({ announce: false })
    const given = { title: 'Draft', request: 'Draw', outline: '## Frame\nWords' }
    expect(await previewAgentBoard({ ...given, outline: '## Frame\n![A](file.png)' }, { remote: true }, dir)).toMatchObject({ ok: false, sentence: expect.stringContaining('Remote outlines') })
    expect(await previewAgentBoard(given, {}, dir)).toEqual({ ok: false, sentence: 'Start Yuriful on this folder to preview a board.' })
  })
})

describe('read_picture without an open tab', () => {
  const url = '/api/live/picture'

  it('draws the sole readable board, items and frames from disk with current assets and fonts', async () => {
    const renderer = stubPreviewRenderer()
    const draw = vi.spyOn(renderer, 'renderTarget')
    const srv = await start({ previewRenderer: renderer })
    const { dir, boardDoc, boardFile } = srv
    fs.writeFileSync(path.join(dir, 'boards', 'Broken.board.jsonl'), 'bad')
    const font = `font-${'a'.repeat(64)}` as const
    const text = boardDoc.objects.find(card => card.type === 'text')!
    text.font = font
    writeVaultBoard(dir, boardFile, boardDoc, { id: srv.boardId })
    const before = snapshotFolderWithMtimes(dir)
    const asset = fs.readdirSync(path.join(dir, 'assets')).find(name => name.endsWith('.png'))!
    expect(await apiRequest(srv, 'POST', url, { target: 'board' })).toMatchObject({
      status: 200, json: { ok: true, source: 'browser', boardFile, width: 1024, height: 100, legend: [] },
    })
    expect(draw).toHaveBeenCalledWith(expect.objectContaining({
      target: 'board', labels: true, width: 1024, fontIds: [font],
      assetUrls: { [STUDIO_COVER_ASSET_ID]: '/api/assets/' + encodeURIComponent(asset) },
    }))
    const items = await callTool(dir, 'read_picture', { target: 'K4,T6', labels: false, width: 512, board: 'Studio' })
    expect(items.text).toContain('drawn now by Yuriful from the saved board')
    expect(items.text).toContain('No labels')
    expect(draw.mock.lastCall![0]).toMatchObject({ target: 'K4,T6', labels: false, width: 512 })
    draw.mockResolvedValueOnce({
      ok: true, mimeType: 'image/webp', dataBase64: 'YQ==', width: 1024, height: 900,
      legend: [{ id: 'f-sleeves', kind: 'frame', code: 'F3' }],
    })
    const frame = await callTool(dir, 'read_picture', { target: 'Sleeves' })
    expect(frame.text).toContain('F3: frame “Sleeves”')
    expect(frame.image).toEqual({ data: 'YQ==', mimeType: 'image/webp' })
    expect(snapshotFolderWithMtimes(dir)).toBe(before)
  })

  it('never guesses a board, view or selection and passes through target refusals', async () => {
    const renderer = stubPreviewRenderer()
    const draw = vi.spyOn(renderer, 'renderTarget')
    const srv = await start({ previewRenderer: renderer, withSecondBoard: true })
    for (const target of ['viewport', ' Selection ']) {
      expect((await apiRequest(srv, 'POST', url, { target, boardFile: srv.boardFile })).json).toMatchObject({ ok: false, reason: 'no-tab' })
    }
    expect((await apiRequest(srv, 'POST', url, { target: 'board' })).json).toMatchObject({ ok: false, reason: 'target' })
    expect(draw).not.toHaveBeenCalled()
    draw.mockResolvedValueOnce({ ok: false, error: 'No such card.' })
    expect((await apiRequest(srv, 'POST', url, { target: 'Z1', boardFile: srv.secondFile })).json).toEqual({
      ok: false, reason: 'target', message: 'No such card.',
    })
    expect(draw.mock.lastCall![0].doc.title).not.toBe(srv.boardDoc.title)
  })

  it('uses a saved frame only offline, even if the running server has no browser', async () => {
    vi.stubEnv('YURIFUL_PREVIEW_BROWSER', 'none')
    const srv = await start({ announce: false, previewRenderer: createPreviewBrowser({ pageUrl, token: 'unused' }) })
    const bytes = makePng(3, 2)
    expect(await srv.vault.putPreview(srv.boardFile, srv.boardId, 'f-sleeves', bytes, srv.boardRev)).toMatchObject({ ok: true })
    const ask = { target: 'F3', board: 'Studio' }
    const saved = await callTool(srv.dir, 'read_picture', ask)
    expect(saved.text).toContain('Saved picture')
    expect(saved.image?.data).toBe(bytes.toString('base64'))
    srv.vault.announce(srv.port)
    expect((await apiRequest(srv, 'POST', url, { target: 'F3' })).json).toEqual({ ok: false, reason: 'unavailable', message: NO_BROWSER })
    const refused = await callTool(srv.dir, 'read_picture', ask)
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining(NO_BROWSER) })
    expect(refused.image).toBeUndefined()
  })
})
