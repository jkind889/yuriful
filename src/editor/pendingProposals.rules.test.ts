import { expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import * as resolution from '../model/proposals/resolve.ts'
import type { Proposal } from '../model/proposals/index.ts'
import type { StoredAsset } from '../model/types.ts'
import { HttpBoardStore } from '../persistence/httpBoardStore.ts'
import { createProposalsApi, ProposalRequestError } from '../persistence/proposalsClient.ts'
import { PendingProposals } from './pendingProposals.ts'
import { deferred } from './testing/fakes.ts'

const font = `font-${'a'.repeat(64)}` as const

const clipFile = 'Cut #1-clip.webm'
const clipUrl = '/api/assets/Cut%20%231-clip.webm'

it('probes through the authenticated store with HEAD and saves without re-uploading the clip or stills', async () => {
  const store = new HttpBoardStore({ board: null, token: 'test', vault: { key: 'studio', folder: 'Studio' } })
  const response = new Response(null, { headers: { 'Content-Type': 'video/webm' } })
  const read = vi.spyOn(response, 'arrayBuffer')
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)
  try {
    const asset = await store.proposals.video('clip', clipFile)
    expect(fetch).toHaveBeenCalledExactlyOnceWith(clipUrl, {
      method: 'HEAD', headers: { Authorization: 'Bearer test', 'X-Yuriful-Vault': 'studio' },
    })
    expect(read).not.toHaveBeenCalled()
    expect(asset).toEqual({ id: 'clip', name: 'Cut #1.webm', type: 'video/webm', bytes: new ArrayBuffer(0), url: clipUrl })
    fetch.mockResolvedValueOnce(new Response('poster')).mockResolvedValueOnce(new Response('frame'))
      .mockResolvedValueOnce(Response.json({ vault: 'studio', device: 'desk' }))
      .mockResolvedValueOnce(Response.json({ ok: true, file: 'Studio.board.jsonl', rev: 'saved' }))
    await store.proposals.image('cover', 'cut-cover.webp')
    await store.proposals.image('frame', 'cut-frame.webp')
    const bytes = vi.fn()
    await store.save({
      ...createEmptyDoc(), objects: [{
        type: 'video', id: 'v', assetId: 'clip', posterAssetId: 'cover', keyframeAssetIds: ['frame'],
        left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 640, sourceHeight: 360,
      }],
    }, { kind: 'absent' }, bytes)
    expect(bytes).not.toHaveBeenCalled()
    expect(fetch.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['HEAD', 'GET', 'GET', 'GET', 'POST'])
  } finally {
    fetch.mockRestore()
  }
})

it('holds only successful video probes and distinguishes a missing or invalid clip from a server error', async () => {
  const held = vi.fn()
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Type': 'image/png' } }))
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response())
  const api = createProposalsApi(request, { held })
  expect(await api.video('gone', 'cut-gone.mp4')).toBeNull()
  expect(await api.video('wrong', 'cut-wrong.mp4')).toBeNull()
  expect(await api.video('still', 'cut-still.png')).toBeNull()
  await expect(api.video('offline', 'cut-offline.mp4')).rejects.toBeInstanceOf(ProposalRequestError)
  expect(await api.video('ok', 'cut-ok.mp4')).toMatchObject({ type: 'video/mp4', url: '/api/assets/cut-ok.mp4' })
  expect(held).toHaveBeenCalledExactlyOnceWith('ok')
})

async function pendingVideo() {
  const board = createEmptyDoc()
  const proposal: Proposal = {
    v: 1, id: 'p', board: 'board', base: 'rev', run: 'run', at: 1,
    author: { kind: 'agent', name: 'A' }, reason: 'Add a clip and credits',
    items: [
      { n: 1, kind: 'add-video', name: 'shot', asset: 'clip', posterAsset: 'cover', keyframeAssets: ['frame'], sourceWidth: 640, sourceHeight: 360 },
      { n: 2, kind: 'add-text', words: 'Credits', place: { below: '#shot' } },
    ],
  }
  const head = deferred<Response>()
  const poster = deferred<Response>()
  const keyframe = deferred<Response>()
  const request = vi.fn((path: string) => {
    if (path === clipUrl) return head.promise
    if (path === '/api/assets/cover.webp') return poster.promise
    if (path === '/api/assets/frame.webp') return keyframe.promise
    throw Error(path)
  })
  const images = new Set<string>(), videos = new Set<string>()
  const takeImage = vi.fn(async (asset: StoredAsset) => images.add(asset.id))
  const takeVideo = vi.fn(async (asset: StoredAsset) => videos.add(asset.id))
  const keyframes = new Set<string>()
  const takeKeyframe = vi.fn((asset: StoredAsset) => { keyframes.add(asset.id) })
  const redraw = vi.fn()
  const videosOnDisk: Array<[string, string | null]> = [['clip', clipFile]]
  const pending = new PendingProposals({
    notes: null,
    api: {
      ...createProposalsApi(request),
      list: async () => ({ ok: true, proposals: [proposal], images: [['cover', 'cover.webp'], ['frame', 'frame.webp']], videos: videosOnDisk }),
    },
    boardFile: () => 'studio.board.jsonl', ready: () => true, quiet: () => true,
    board: () => ({ key: board, board }), sizer: { textHeight: () => 40 },
    noteWords: () => undefined, imageFiles: () => new Map(), hasImage: id => images.has(id), hasVideo: id => videos.has(id),
    takeImage, takeVideo, takeKeyframe, hasKeyframe: id => keyframes.has(id), changed: vi.fn(), redraw,
  })
  let id = 0
  const plan = (rows?: number[]) => pending.planAccept('p', rows, board, () => `made-${++id}`)
  pending.ask()
  await Promise.resolve()
  return { pending, head, poster, keyframe, request, takeImage, takeVideo, takeKeyframe, redraw, plan, videosOnDisk }
}

it('redraws on poster decode, keeps keyframes undecoded, and waits for the probe and stills before Accept', async () => {
  const { pending, head, poster, keyframe, request, takeImage, takeVideo, takeKeyframe, redraw } = await pendingVideo()
  pending.ask()
  await Promise.resolve()
  expect(request).toHaveBeenCalledTimes(3)
  expect(request).toHaveBeenCalledWith(clipUrl, { method: 'HEAD' })
  const done = vi.fn()
  const settled = pending.settled('p').then(done)
  poster.resolve(new Response('cover'))
  await vi.waitFor(() => expect(redraw).toHaveBeenCalledOnce())
  expect(takeImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'cover' }))
  expect(done).not.toHaveBeenCalled()
  head.resolve(new Response())
  await vi.waitFor(() => expect(takeVideo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: clipUrl })))
  expect(done).not.toHaveBeenCalled()
  keyframe.resolve(new Response('frame'))
  await settled
  expect(takeKeyframe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'frame' }))
  expect(new TextDecoder().decode(takeKeyframe.mock.calls[0]![0].bytes)).toBe('frame')
  expect(takeImage).toHaveBeenCalledOnce()
  expect(redraw).toHaveBeenCalledOnce()
  const callsBeforeSecondAsk = request.mock.calls.length
  pending.ask()
  await Promise.resolve()
  expect(request).toHaveBeenCalledTimes(callsBeforeSecondAsk)
})

it('runs a fresh live HEAD after a held initial HEAD resolves and catches a deletion that happened mid-flight', async () => {
  const { pending, head, poster, keyframe, request, plan } = await pendingVideo()
  // The initial HEAD is already in flight (held via `head`); replace mock so the fresh HEAD inside settled() sees 404!
  request.mockImplementation((p: string) => {
    if (p === clipUrl) return Promise.resolve(new Response(null, { status: 404 }))
    if (p === '/api/assets/cover.webp') return Promise.resolve(new Response(null, { status: 200 }))
    if (p === '/api/assets/frame.webp') return Promise.resolve(new Response(null, { status: 200 }))
    throw Error(p)
  })
  const settling = pending.settled('p')
  head.resolve(new Response(null, { status: 200 }))
  poster.resolve(new Response('cover'))
  keyframe.resolve(new Response('frame'))
  await settling
  const refusal = { n: 1, why: 'The video’s file is gone.' }
  expect(plan([1])).toMatchObject({ result: null, notApplied: [refusal] })
  expect(plan()).toMatchObject({ result: { applied: [2] }, notApplied: [refusal] })
})

it('honours a deletion reported by a later list even when a previous HEAD succeeds afterwards', async () => {
  const { pending, head, poster, keyframe, plan, videosOnDisk } = await pendingVideo()
  videosOnDisk[0] = ['clip', null]
  pending.ask()
  await Promise.resolve()
  head.resolve(new Response())
  poster.resolve(new Response('cover'))
  keyframe.resolve(new Response('frame'))
  await pending.settled('p')
  expect(plan([1])).toMatchObject({ result: null, notApplied: [{ n: 1, why: 'The video’s file is gone.' }] })
})

it('redraws the poster and omits a lost optional keyframe only from the plan sent to the model', async () => {
  const { pending, head, poster, keyframe, plan, redraw } = await pendingVideo()
  head.resolve(new Response())
  poster.resolve(new Response('cover'))
  keyframe.resolve(new Response(null, { status: 404 }))
  await pending.settled('p')
  expect(redraw).toHaveBeenCalledOnce()
  const resolve = vi.spyOn(resolution, 'resolveRows')
  try {
    plan([1])
    const item = resolve.mock.calls[0]![0][0]
    expect(item).toMatchObject({ kind: 'add-video', asset: 'clip', posterAsset: 'cover' })
    expect(item).not.toHaveProperty('keyframeAssets')
    expect(pending.proposals()[0]!.proposal.items[0]).toMatchObject({ keyframeAssets: ['frame'] })
  } finally {
    resolve.mockRestore()
  }
})

it.each(['clip', 'cover'])('refuses a missing %s and places a dependent row without the video', async missing => {
  const { pending, head, poster, keyframe, plan } = await pendingVideo()
  head.resolve(new Response(null, { status: missing === 'clip' ? 404 : 200 }))
  poster.resolve(new Response('cover', { status: missing === 'cover' ? 404 : 200 }))
  keyframe.resolve(new Response('frame'))
  await pending.settled('p')
  const refusal = { n: 1, why: 'The video’s file is gone.' }
  expect(plan([1])).toMatchObject({ result: null, notApplied: [refusal] })
  expect(plan()).toMatchObject({ result: { applied: [2] }, notApplied: [refusal] })
  expect(plan([2]).result?.board.objects).toMatchObject([{ type: 'text', text: 'Credits' }])
})

it.each(['clip', 'cover'] as const)('re-verifies %s on disk in settled() and refuses Accept if deleted after caching', async deleted => {
  const { pending, head, poster, keyframe, request, plan } = await pendingVideo()
  head.resolve(new Response())
  poster.resolve(new Response('cover'))
  keyframe.resolve(new Response('frame'))
  await pending.settled('p')
  expect(plan([1]).result?.applied).toEqual([1])

  // Simulate deleting the video or poster on disk after the tab cached its URL / image bytes.
  request.mockImplementation(async (p: string) => {
    if (deleted === 'clip' && p === clipUrl) return new Response(null, { status: 404 })
    if (deleted === 'cover' && p === '/api/assets/cover.webp') return new Response(null, { status: 404 })
    return new Response(null, { status: 200 })
  })
  await pending.settled('p')
  const refusal = { n: 1, why: 'The video’s file is gone.' }
  expect(plan([1])).toMatchObject({ result: null, notApplied: [refusal] })
  expect(plan()).toMatchObject({ result: { applied: [2] }, notApplied: [refusal] })
  expect(plan([2]).result?.board.objects).toMatchObject([{ type: 'text', text: 'Credits' }])
})

it('omits an optional keyframe deleted on disk after caching rather than recreating it', async () => {
  const { pending, head, poster, keyframe, request, plan } = await pendingVideo()
  head.resolve(new Response())
  poster.resolve(new Response('cover'))
  keyframe.resolve(new Response('frame'))
  await pending.settled('p')

  request.mockImplementation(async (p: string) => {
    if (p === '/api/assets/frame.webp') return new Response(null, { status: 404 })
    return new Response(null, { status: 200 })
  })
  await pending.settled('p')
  const accepted = plan([1])
  expect(accepted.result?.applied).toEqual([1])
  const vid = accepted.result?.board.objects.find(o => o.type === 'video')
  expect(vid && vid.type === 'video' ? vid.keyframeAssetIds : 'missing').toBeUndefined()
})

async function pendingText() {
  const board = createEmptyDoc()
  const proposal: Proposal = {
    v: 1, id: 'p', board: 'board', base: 'rev', run: 'run', at: 1,
    author: { kind: 'agent', name: 'A' }, reason: 'Add the credits',
    items: [
      { n: 1, kind: 'add-text', words: 'Credits', name: 'title', font, fontName: 'Poster' },
      { n: 2, kind: 'add-text', words: 'Director', font: 'mono', place: { below: '#title' } },
    ],
  }
  const face = deferred<void>()
  let ready = false
  let present = true
  const fonts = {
    snapshot: () => (present && ready ? [{ id: font, name: 'Poster' }] : present ? [] : []),
    refresh: vi.fn(async () => {}),
    load: vi.fn(() => face.promise.then(() => { ready = true })), ready: () => ready,
  }
  const setPresent = (v: boolean) => { present = v }
  const pending = new PendingProposals({
    fonts, notes: null,
    api: { list: async () => ({ ok: true, proposals: [proposal], images: [] }), decide: vi.fn(), image: vi.fn() },
    boardFile: () => 'studio.board.jsonl', ready: () => true, quiet: () => true,
    board: () => ({ key: board, board }), sizer: { textHeight: () => ready ? 80 : 40 },
    noteWords: () => undefined, imageFiles: () => new Map(), hasImage: () => false,
    takeImage: vi.fn(), changed: vi.fn(), redraw: vi.fn(),
  })
  let id = 0
  const plan = (rows?: number[]) => pending.planAccept(proposal.id, rows, board, () => `made-${++id}`)
  pending.ask()
  await Promise.resolve()
  return { pending, fonts, face, plan, setPresent }
}

it('loads an imported face for new text and waits for it before accepting the measured card', async () => {
  const { pending, fonts, face, plan } = await pendingText()
  expect(fonts.refresh).toHaveBeenCalledOnce()
  expect(fonts.load.mock.calls).toEqual([[font]])
  const height = () => {
    const row = pending.proposals()[0]!.rows[0]!.resolved
    if (row?.kind !== 'add-text') throw Error('Expected a pending text card')
    return row.box.bottom - row.box.top
  }
  expect(height()).toBe(40)
  // After refresh reports the font present in the vault, settled loads it and allows Accept.
  fonts.snapshot = () => [{ id: font, name: 'Poster' }]
  const done = vi.fn()
  const settled = pending.settled('p').then(done)
  await Promise.resolve()
  expect(done).not.toHaveBeenCalled()
  face.resolve()
  await settled
  expect(height()).toBe(80)
  expect(plan([1]).result?.applied).toEqual([1])
})

it('refuses a vault font deleted after the ghost already loaded it', async () => {
  const { pending, fonts, face, plan, setPresent } = await pendingText()
  fonts.snapshot = () => [{ id: font, name: 'Poster' }]
  face.resolve()
  await pending.settled('p')
  expect(plan([1]).result?.applied).toEqual([1])

  // Font is removed from disk; refresh clears it from snapshot while installed cache still reports ready().
  setPresent(false)
  fonts.snapshot = () => []
  await pending.settled('p')
  const refusal = { n: 1, why: 'The proposed font is unavailable.' }
  expect(plan([1])).toMatchObject({ result: null, notApplied: [refusal] })
  expect(plan()).toMatchObject({ result: { applied: [2] }, notApplied: [refusal] })
  expect(plan([2]).result?.applied).toEqual([2])
})

it('re-reads a linked note on noteChanged and settled, and never pulls an out-of-date dependency into Accept', async () => {
  const board = createEmptyDoc()
  const proposal: Proposal = {
    v: 1, id: 'p-note', board: 'board', base: 'rev', run: 'run', at: 1,
    author: { kind: 'agent', name: 'A' }, reason: 'Add linked note',
    items: [
      { n: 1, kind: 'add-text', note: 'idea.md', name: 'note1', font: 'mono' },
      { n: 2, kind: 'add-text', words: 'Follow-up', place: { below: '#note1' } },
    ],
  }
  let diskWords = 'Plain note words'
  const notes = {
    read: vi.fn(async () => ({ ok: true as const, path: 'idea.md', content: diskWords, revision: 'r1', size: diskWords.length, modifiedAt: 1 })),
    create: vi.fn(),
    save: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    restore: vi.fn(),
    list: vi.fn(),
  }
  const pending = new PendingProposals({
    notes,
    api: { list: async () => ({ ok: true, proposals: [proposal], images: [] }), decide: vi.fn(), image: vi.fn() },
    boardFile: () => 'studio.board.jsonl', ready: () => true, quiet: () => true,
    board: () => ({ key: board, board }), sizer: { textHeight: () => 40 },
    noteWords: () => undefined, imageFiles: () => new Map(), hasImage: () => false,
    takeImage: vi.fn(), changed: vi.fn(), redraw: vi.fn(),
  })
  pending.ask()
  await new Promise(r => setTimeout(r, 0))
  expect(pending.proposals()[0]!.rows[0]!.status.state).toBe('pending')

  // Disk note gains conflicting inline data-font="mono" span; noteChanged + settled refresh it!
  diskWords = 'Has <span data-font="mono">inline mono</span> now'
  pending.noteChanged('idea.md')
  await pending.settled('p-note')
  expect(pending.proposals()[0]!.rows[0]!.status.state).toBe('out-of-date')

  // Accepting row 2 (which references #note1) must NOT pull out-of-date row 1 in!
  let id = 0
  const plan2 = pending.planAccept('p-note', [2], board, () => `made-${++id}`)
  expect(plan2.result?.applied).toEqual([2])
  expect(plan2.result?.board.objects.some(o => o.type === 'text' && o.noteFile === 'idea.md')).toBe(false)

  // Accept all refuses row 1 and applies only row 2.
  const planAll = pending.planAccept('p-note', undefined, board, () => `made-${++id}`)
  expect(planAll.result?.applied).toEqual([2])
  expect(planAll.notApplied).toHaveLength(1)
  expect(planAll.notApplied[0]!.n).toBe(1)
})

it('ignores a stale in-flight note read that resolves after a live noteChanged event', async () => {
  const board = createEmptyDoc()
  const proposal: Proposal = {
    v: 1, id: 'p-race', board: 'board', base: 'rev', run: 'run', at: 1,
    author: { kind: 'agent', name: 'A' }, reason: 'Add linked note',
    items: [{ n: 1, kind: 'add-text', note: 'idea.md', font: 'mono' }],
  }
  const firstRead = deferred<{ ok: true; path: string; content: string; revision: string; size: number; modifiedAt: number }>()
  let calls = 0
  const notes = {
    read: vi.fn(() => {
      calls++
      if (calls === 1) return firstRead.promise
      const content = 'Now <span data-font="mono">conflicting</span>'
      return Promise.resolve({ ok: true as const, path: 'idea.md', content, revision: 'r2', size: content.length, modifiedAt: 2 })
    }),
    create: vi.fn(), save: vi.fn(), rename: vi.fn(), remove: vi.fn(), restore: vi.fn(), list: vi.fn(),
  }
  const pending = new PendingProposals({
    notes,
    api: { list: async () => ({ ok: true, proposals: [proposal], images: [] }), decide: vi.fn(), image: vi.fn() },
    boardFile: () => 'studio.board.jsonl', ready: () => true, quiet: () => true,
    board: () => ({ key: board, board }), sizer: { textHeight: () => 40 },
    noteWords: () => undefined, imageFiles: () => new Map(), hasImage: () => false,
    takeImage: vi.fn(), changed: vi.fn(), redraw: vi.fn(),
  })
  pending.ask()
  await Promise.resolve()
  // Live noteChanged arrives BEFORE the first read settles!
  pending.noteChanged('idea.md')
  firstRead.resolve({ ok: true, path: 'idea.md', content: 'Old plain text', revision: 'r1', size: 14, modifiedAt: 1 })
  await pending.settled('p-race')
  expect(pending.proposals()[0]!.rows[0]!.status.state).toBe('out-of-date')
  expect(pending.planAccept('p-race', undefined, board, () => 'id-1').result).toBeNull()
})

it('refuses a library font when catalog refresh fails instead of trusting stale cached entries', async () => {
  const { pending, fonts, face, plan } = await pendingText()
  fonts.snapshot = () => [{ id: font, name: 'Poster' }]
  face.resolve()
  await pending.settled('p')
  expect(plan([1]).result?.applied).toEqual([1])

  // Catalog refresh fails (e.g. 503): must NOT trust the cached snapshot.
  fonts.refresh = vi.fn(async () => { throw Error('503') })
  await pending.settled('p')
  expect(plan([1])).toMatchObject({ result: null, notApplied: [{ n: 1, why: 'The proposed font is unavailable.' }] })
})

it('keeps text with a failed font pending, including when another row refers to it', async () => {
  const { pending, face, plan } = await pendingText()
  const settled = pending.settled('p')
  face.reject(Error('Missing font'))
  await settled
  const refusal = { n: 1, why: 'The proposed font is unavailable.' }
  expect(plan([1])).toMatchObject({ result: null, notApplied: [refusal] })
  expect(plan()).toMatchObject({ result: { applied: [2] }, notApplied: [refusal] })
  expect(plan([2]).result?.applied).toEqual([2])
})
