import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { probeAndExtractVideo, type ProbedVideo } from '../editor/videoMedia.ts'
import type { InboxItem } from '../model/inbox.ts'
import { VAULT_HEADER } from '../persistence/vaultApi.ts'
import { Inbox, INBOX_POLL_MS, type InboxProps } from './Inbox.tsx'

vi.mock('../editor/videoMedia.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../editor/videoMedia.ts')>(),
  probeAndExtractVideo: vi.fn(),
}))

const clip: InboxItem = {
  id: 'clip', source: 'Phone', text: 'Rain.mov.mp4', created: 1000, group: '',
  video: { asset: 'clip', name: 'Rain.mov.mp4', type: 'video/mp4', size: 2097152 },
}
const frame = (id: string) => ({ id, name: 'Rain.mov-' + id + '.webp', type: 'image/webp', bytes: new Uint8Array([0, 255, 10]).buffer })
const probe: ProbedVideo = {
  poster: frame('poster'), keyframes: ['kf1', 'kf2', 'kf3'].map(frame), posterTimeSec: 0.5,
  durationSec: 5.25, sourceWidth: 1280, sourceHeight: 720,
}
const meta = { width: 1280, height: 720, durationSec: 5.25, posterAsset: 'poster', keyframeAssets: ['kf1', 'kf2', 'kf3'] }
const ready = { ...clip, video: { ...clip.video!, ...meta } }
const json = (body: object) => new Response(JSON.stringify({ ok: true, ...body }))
const ask = vi.fn<typeof fetch>()
let items: InboxItem[]
let host: HTMLElement
let root: Root
const place = vi.fn<InboxProps['place']>()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', ask)
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:preview' }
    static revokeObjectURL() {}
  })
  items = []
  ask.mockImplementation(async (url, init) => {
    if (init?.method === 'PUT') return json({ file: 'still.webp' })
    if (url === '/api/stash/video') {
      items = [clip]
      return json({ item: clip })
    }
    if (url === '/api/stash' && init?.method === 'POST') {
      items = [ready]
      return json({ item: ready })
    }
    if (url === '/api/stash?board=board' || url === '/api/stash') return json({ items })
    if (url === '/api/stash/video/clip' || String(url).startsWith('/api/assets/')) return new Response('media')
    throw Error(String(url))
  })
  vi.mocked(probeAndExtractVideo).mockResolvedValue(probe)
  place.mockImplementation(async (_item, _client, prepare) => {
    await prepare!()
    return null
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.resetAllMocks()
})

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function show(open = true, inboxSignal = 0) {
  await act(() => root.render(createElement(Inbox, { vault: 'folder', board: 'board', open, inboxSignal, onClose: vi.fn(), canPlace: true, place })))
  await tick()
}

it('processes a phone capture on board open, uploads binary frames before metadata and reuses saved stills for Place', async () => {
  items = [clip]
  await show(false)
  expect(host.childElementCount).toBe(0)
  expect(probeAndExtractVideo).toHaveBeenCalledTimes(1)
  const ids = ['poster', 'kf1', 'kf2', 'kf3']
  expect(ask.mock.calls.map(([url]) => url)).toEqual([
    '/api/stash?board=board', '/api/stash/video/clip', ...ids.map(id => '/api/assets/' + id + '?board=new'), '/api/stash',
  ])
  for (const [, init] of ask.mock.calls) expect(init?.headers).toMatchObject({ [VAULT_HEADER]: 'folder' })
  const upload = ask.mock.calls[2]![1]!
  expect(upload).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' } })
  const bytes = new Uint8Array(await (upload.body as Blob).arrayBuffer())
  const newline = bytes.indexOf(10)
  expect(JSON.parse(new TextDecoder().decode(bytes.slice(0, newline)))).toEqual({ name: 'Rain.mov-poster.webp', type: 'image/webp', base: null, ids })
  expect([...bytes.slice(newline + 1)]).toEqual([0, 255, 10])
  expect(JSON.parse(String(ask.mock.calls.at(-1)![1]?.body))).toEqual({ action: 'video-meta', id: 'clip', ...meta })
  await show()
  expect(host.querySelector('.inbox-video img')?.getAttribute('src')).toBe('blob:preview')
  await act(() => host.querySelector<HTMLButtonElement>('.inbox-switch')!.click())
  expect(host.querySelector('.inbox-board .inbox-video-badge')?.textContent).toBe('0:05')
  await act(() => host.querySelector<HTMLButtonElement>('.inbox-place')!.click())
  expect(place).toHaveBeenCalledOnce()
  expect(ask.mock.calls.map(([url]) => url).slice(-4)).toEqual(ids.map(id => '/api/assets/Rain.mov-' + id + '-' + id + '.webp'))
  expect(probeAndExtractVideo).toHaveBeenCalledOnce()
})

it('refreshes immediately on a live signal and shares an in-flight extraction with Place across polls', async () => {
  let finish!: (video: ProbedVideo) => void
  vi.mocked(probeAndExtractVideo).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await show()
  items = [clip]
  await show(true, 1)
  expect(host.querySelector('.inbox-tray .inbox-video-badge')?.textContent).toBe('2.0 MB')
  expect(host.querySelector('.inbox-source')?.textContent).toBe('Phone')
  expect(host.querySelector('.inbox-card')?.getAttribute('draggable')).toBe('true')
  await act(() => host.querySelector<HTMLButtonElement>('.inbox-place')!.click())
  await tick(INBOX_POLL_MS * 2)
  expect(host.querySelector('.is-placing')).toBeTruthy()
  await act(async () => finish(probe))
  expect(host.querySelector('.inbox-video-badge')?.textContent).toBe('0:05')
  expect(host.querySelector('.is-placing')).toBeNull()
  expect(probeAndExtractVideo).toHaveBeenCalledOnce()
  expect(ask.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

it('listens for captures in the standalone Stash without reporting a canvas to agents', async () => {
  const send = vi.fn()
  const close = vi.fn()
  let socket!: WebSocket
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1
    readyState = 1
    send = send
    close = close
    constructor() { socket = this as unknown as WebSocket }
  })
  const render = (open: boolean) => act(() => root.render(createElement(Inbox, { open, vault: 'folder', boardOnly: true, onClose: vi.fn(), canPlace: false, place })))
  await render(true)
  await tick()
  items = [ready]
  await act(async () => {
    socket.onopen!(new Event('open'))
    socket.onmessage!(new MessageEvent('message', { data: JSON.stringify({ type: 'inbox' }) }))
  })
  expect(host.querySelector('.inbox-board .inbox-caption')?.textContent).toBe(clip.text)
  expect(send).not.toHaveBeenCalled()
  await render(false)
  expect(close).toHaveBeenCalledOnce()
})

it('can place a clip whose stills use another naming scheme without replacing its Stash metadata', async () => {
  items = [ready]
  const normal = ask.getMockImplementation()!
  ask.mockImplementation((url, init) => String(url).startsWith('/api/assets/')
    ? Promise.resolve(new Response(null, { status: 404 }))
    : normal(url, init))
  await show()
  expect(host.querySelector('.inbox-video video')).toBeTruthy()
  await act(() => host.querySelector<HTMLButtonElement>('.inbox-place')!.click())
  expect(probeAndExtractVideo).toHaveBeenCalledOnce()
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(ask.mock.calls.some(([, init]) => init?.method === 'POST' || init?.method === 'PUT')).toBe(false)
})

it('leaves an unreadable clip visible without retrying when polled or reopened', async () => {
  items = [clip]
  vi.mocked(probeAndExtractVideo).mockRejectedValue(Error('codec'))
  await show()
  await tick(INBOX_POLL_MS * 2)
  await show(false)
  await show()
  expect(probeAndExtractVideo).toHaveBeenCalledOnce()
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(host.querySelector('.inbox-caption')?.textContent).toBe(clip.text)
  expect(ask.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
})

it('allows placement when the browser can extract frames but cannot measure a duration', async () => {
  items = [clip]
  const undated = { ...probe, durationSec: undefined }
  vi.mocked(probeAndExtractVideo).mockResolvedValue(undated)
  await show()
  await tick(INBOX_POLL_MS)
  expect(probeAndExtractVideo).toHaveBeenCalledOnce()
  await act(() => host.querySelector<HTMLButtonElement>('.inbox-place')!.click())
  expect(place).toHaveBeenCalledOnce()
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(ask.mock.calls.some(([, init]) => init?.method === 'POST' || init?.method === 'PUT')).toBe(false)
})

it.each(['change', 'drop', 'paste'])('streams the original File on %s, skips oversize clips and extracts from the local file', async event => {
  await show()
  const picker = host.querySelector<HTMLInputElement>('input[type=file]')!
  expect(picker.accept).toBe('image/*,video/mp4,video/webm')
  const file = new File(['clip'], 'Píer & sky.WEBM', { type: event === 'drop' ? '' : 'video/webm; codecs=vp9' })
  const huge = Object.defineProperty(new File([], 'long.mp4'), 'size', { value: 100 * 1024 ** 2 + 1 })
  const transfer = { files: [huge, file], types: ['Files'] }
  Object.defineProperty(picker, 'files', { value: transfer.files })
  const input = new Event(event, { bubbles: true, cancelable: true })
  Object.assign(input, { dataTransfer: transfer, clipboardData: transfer })
  await act(async () => { picker.dispatchEvent(input) })
  const posts = ask.mock.calls.filter(([url]) => url === '/api/stash/video')
  expect(posts).toHaveLength(1)
  const init = posts[0]![1]!
  expect(init.body).toBe(file)
  expect(init).toMatchObject({ method: 'POST', headers: { [VAULT_HEADER]: 'folder', 'Content-Type': 'video/webm', 'X-Yuriful-Name': encodeURIComponent(file.name) } })
  expect(host.querySelector('[role=alert]')?.textContent).toContain('100 MB')
  expect(probeAndExtractVideo).toHaveBeenCalledOnce()
  expect(vi.mocked(probeAndExtractVideo).mock.calls[0]![0]).toBe(file)
})
