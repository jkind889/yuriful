/**
 * Rules of the open tab's live link (agent canvas, Slice 6 plan, rules L8, L9 and L11): what it tells
 * the server and when, how it draws a picture it is asked for, how it keeps the connected agents for
 * the header, and how it links again after a drop without ever reloading the page. And which part of
 * the board a picture's target means (`pictureRegion`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Rect } from '../model/viewport.ts'
import { PICTURE_MARGIN, PULSE_MS, RETRY_MS, VIEW_THROTTLE_MS, pictureRegion, startLiveLink } from './liveClient.ts'
import type { LivePage, LiveTab, LiveView, RegionItem } from './liveClient.ts'

class FakeSocket {
  static all: FakeSocket[] = []
  readyState = 0
  sent: Array<Record<string, unknown>> = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.all.push(this)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }
  close() {
    this.drop()
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  receive(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) })
  }
  drop() {
    this.readyState = 3
    this.onclose?.()
  }
}

const VIEW: LiveView = { selectedIds: [], visibleIds: ['f1'], viewport: { zoom: 1, panX: 0, panY: 0 }, canvasSize: { width: 800, height: 600 } }

function harness(opts: { board?: { file: string; id: string } | null } = {}) {
  let board = opts.board === undefined ? { file: 'A.board.jsonl', id: 'b-a' } : opts.board
  let view: LiveView = structuredClone(VIEW)
  const listeners = new Set<() => void>()
  const activity = new Set<() => void>()
  let active = true
  const render = vi.fn<LiveTab['render']>()
  const tab: LiveTab = {
    onBoard: vi.fn(),
    board: () => board,
    view: () => view,
    render,
    subscribe: (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
  const page: LivePage = {
    host: '127.0.0.1:5173',
    secure: false,
    active: () => active,
    onActivity: (l) => {
      activity.add(l)
      return () => activity.delete(l)
    },
  }
  const link = startLiveLink({ tab, page, vault: 'key-1', socket: (url) => new FakeSocket(url) as unknown as WebSocket, now: () => 1000 })
  return {
    link,
    onBoard: tab.onBoard!,
    render,
    socket: () => FakeSocket.all[FakeSocket.all.length - 1]!,
    setBoard: (b: typeof board) => (board = b),
    change: (patch: Partial<LiveView>) => {
      view = { ...view, ...patch }
      for (const l of [...listeners]) l()
    },
    setActive: (a: boolean) => {
      active = a
      for (const l of [...activity]) l()
    },
    listeners,
  }
}

const contexts = (s: FakeSocket) => s.sent.filter((m) => m.type === 'context')

beforeEach(() => {
  FakeSocket.all = []
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('L8: the tab tells the server what it shows', () => {
  it('immediately reports either busy transition even during a pan, and forwards only identified board changes', () => {
    const h = harness()
    const socket = h.socket()
    socket.open()
    h.change({ viewport: { zoom: 1, panX: 30, panY: 0 } })
    h.change({ busy: true })
    h.change({ busy: false })
    expect(contexts(socket).slice(1).map(m => m.busy)).toEqual([true, false])
    vi.advanceTimersByTime(VIEW_THROTTLE_MS)
    expect(contexts(socket)).toHaveLength(3)
    const change = { type: 'board-changed', boardFile: 'B.board.jsonl', boardId: 'b-a', rev: 'next' }
    socket.receive({ ...change, boardId: null })
    socket.receive({ ...change, boardFile: 42 })
    socket.receive(change)
    expect(h.onBoard).toHaveBeenCalledExactlyOnceWith(change)
    h.link.close()
  })

  it('links as a tab of its board with this folder’s key, once it has a board, and tells its context as the link opens', () => {
    const h = harness({ board: null })
    expect(FakeSocket.all).toHaveLength(0)
    h.setBoard({ file: 'Sleeve notes.board.jsonl', id: 'b-1' })
    h.change({})
    expect(FakeSocket.all).toHaveLength(1)
    const url = new URL(h.socket().url)
    expect(url.origin + url.pathname).toBe('ws://127.0.0.1:5173/api/live')
    expect(url.searchParams.get('role')).toBe('tab')
    expect(url.searchParams.get('board')).toBe('Sleeve notes.board.jsonl')
    expect(url.searchParams.get('vault')).toBe('key-1')
    expect(url.searchParams.get('tabId')).toMatch(/.+/)
    h.socket().open()
    expect(contexts(h.socket())).toEqual([{ type: 'context', boardFile: 'Sleeve notes.board.jsonl', boardId: 'b-1', ...VIEW, active: true, at: 1000 }])
    h.link.close()
  })

  it('a new selection goes at once; a moving view goes at most every 150 ms with where it came to rest; nothing new sends nothing', () => {
    const h = harness()
    h.socket().open()
    h.change({ selectedIds: ['t1'] })
    expect(contexts(h.socket())).toHaveLength(2)
    expect(contexts(h.socket())[1]).toMatchObject({ selectedIds: ['t1'] })

    h.change({ viewport: { zoom: 1, panX: 10, panY: 0 } })
    h.change({ viewport: { zoom: 1, panX: 20, panY: 0 } })
    h.change({ viewport: { zoom: 1.5, panX: 30, panY: 5 }, visibleIds: [] })
    expect(contexts(h.socket())).toHaveLength(2)
    vi.advanceTimersByTime(VIEW_THROTTLE_MS - 1)
    expect(contexts(h.socket())).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(contexts(h.socket())).toHaveLength(3)
    expect(contexts(h.socket())[2]).toMatchObject({ viewport: { zoom: 1.5, panX: 30, panY: 5 }, visibleIds: [] })

    h.change({})
    vi.advanceTimersByTime(1000)
    expect(contexts(h.socket())).toHaveLength(3)

    // A selection made while the view moves goes at once, with the view as it is.
    h.change({ viewport: { zoom: 1.5, panX: 40, panY: 5 } })
    h.change({ selectedIds: ['t2'] })
    expect(contexts(h.socket())).toHaveLength(4)
    expect(contexts(h.socket())[3]).toMatchObject({ selectedIds: ['t2'], viewport: { panX: 40 } })
    vi.advanceTimersByTime(1000)
    expect(contexts(h.socket())).toHaveLength(4)
    h.link.close()
  })

  it('the window gaining or losing the focus is told at once', () => {
    const h = harness()
    h.socket().open()
    h.setActive(false)
    expect(contexts(h.socket()).at(-1)).toMatchObject({ active: false })
    h.setActive(true)
    expect(contexts(h.socket()).at(-1)).toMatchObject({ active: true })
    expect(contexts(h.socket())).toHaveLength(3)
    h.link.close()
  })
})

describe('L8: it links again quietly after a drop', () => {
  it('waits 1, 2, 4, 8, then 15 seconds between tries, and starts again from 1 once a link opens', () => {
    const h = harness()
    h.socket().drop()
    const tries: number[] = []
    for (const expected of [1000, 2000, 4000, 8000, 15_000, 15_000]) {
      const before = FakeSocket.all.length
      vi.advanceTimersByTime(expected - 1)
      expect(FakeSocket.all.length, `before ${expected} ms`).toBe(before)
      vi.advanceTimersByTime(1)
      expect(FakeSocket.all.length, `at ${expected} ms`).toBe(before + 1)
      tries.push(expected)
      h.socket().drop()
    }
    expect(tries).toEqual([1000, 2000, 4000, 8000, RETRY_MS.most, RETRY_MS.most])
    vi.advanceTimersByTime(RETRY_MS.most)
    h.socket().open()
    expect(contexts(h.socket())).toHaveLength(1) // told afresh on the new link
    h.socket().drop()
    const before = FakeSocket.all.length
    vi.advanceTimersByTime(RETRY_MS.first)
    expect(FakeSocket.all.length).toBe(before + 1)
    h.link.close()
  })

  it('once closed it never tries again, and changes send nothing', () => {
    const h = harness()
    h.socket().open()
    h.link.close()
    expect(h.socket().readyState).toBe(3)
    const count = FakeSocket.all.length
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.all.length).toBe(count)
    expect(h.listeners.size).toBe(0)
  })
})

describe('V1: the connected agents and their pulses, for the header', () => {
  it('keeps the agents the server tells, counts each pulse, and forgets the agents when the link drops', () => {
    const h = harness()
    h.socket().open()
    const seen = vi.fn()
    h.link.agents.subscribe(seen)
    expect(h.link.agents.get()).toEqual({ agents: [], pulsing: false, pulses: 0 })
    h.socket().receive({ type: 'agents', agents: [{ id: 'a1', name: 'Codex' }] })
    expect(h.link.agents.get().agents).toEqual([{ id: 'a1', name: 'Codex' }])
    h.socket().receive({ type: 'pulse', agent: 'Codex', what: 'context', at: 5 })
    h.socket().receive({ type: 'pulse', agent: 'Codex', what: 'picture', at: 6 })
    expect(h.link.agents.get()).toMatchObject({ pulses: 2, pulsing: true })
    // Each pulse lasts 1.2 s from the last read.
    vi.advanceTimersByTime(PULSE_MS - 1)
    expect(h.link.agents.get().pulsing).toBe(true)
    vi.advanceTimersByTime(1)
    expect(h.link.agents.get().pulsing).toBe(false)
    h.socket().drop()
    expect(h.link.agents.get().agents).toEqual([])
    expect(seen).toHaveBeenCalledTimes(5)
    h.link.close()
  })
})

describe('L8, L11: it draws the pictures it is asked for', () => {
  it('hands the target, labels and width to the editor and answers with the picture as base64, its size and legend', async () => {
    vi.useRealTimers()
    const h = harness()
    h.socket().open()
    h.render.mockResolvedValue({ blob: new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }), width: 512, height: 256, legend: [{ code: 'K4', id: 'f1', kind: 'frame' }] })
    h.socket().receive({ type: 'render-request', requestId: 'r1', target: 'K4', labels: false, width: 512 })
    await vi.waitFor(() => expect(h.socket().sent.some((m) => m.type === 'render-response')).toBe(true))
    expect(h.render).toHaveBeenCalledWith('K4', false, 512)
    expect(h.socket().sent.find((m) => m.type === 'render-response')).toEqual({
      type: 'render-response', requestId: 'r1', ok: true, mimeType: 'image/webp', dataBase64: 'UklGRg==', width: 512, height: 256, legend: [{ code: 'K4', id: 'f1', kind: 'frame' }],
    })
    h.link.close()
  })

  it('a picture the editor cannot draw is answered with its sentence', async () => {
    vi.useRealTimers()
    const h = harness()
    h.socket().open()
    h.render.mockRejectedValue(new Error('Nothing is selected in the open tab.'))
    h.socket().receive({ type: 'render-request', requestId: 'r2', target: 'selection', labels: true, width: 1024 })
    await vi.waitFor(() => expect(h.socket().sent.some((m) => m.type === 'render-response')).toBe(true))
    expect(h.socket().sent.find((m) => m.type === 'render-response')).toEqual({ type: 'render-response', requestId: 'r2', ok: false, error: 'Nothing is selected in the open tab.' })
    h.link.close()
  })
})

describe('L11: which part of the board a picture is of', () => {
  const box = (left: number, top: number, right: number, bottom: number): Rect => ({ left, top, right, bottom })
  const items: RegionItem[] = [
    { id: 'f-sleeves', kind: 'frame', box: box(0, 0, 400, 300), code: 'K4', name: 'Sleeves' },
    { id: 'f-comma', kind: 'frame', box: box(500, 0, 900, 300), code: 'C8', name: 'Red, Blue' },
    { id: 'f-notes', kind: 'frame', box: box(0, 500, 400, 800), code: 'P3', name: 'Notes' },
    { id: 'f-dup1', kind: 'frame', box: box(1000, 0, 1100, 100), name: 'Twin' },
    { id: 'f-dup2', kind: 'frame', box: box(1200, 0, 1300, 100), name: 'twin' },
    { id: 'f-cdup1', kind: 'frame', box: box(1400, 0, 1500, 100), name: 'Warm, Cool' },
    { id: 'f-cdup2', kind: 'frame', box: box(1600, 0, 1700, 100), name: 'warm, cool' },
    { id: 'im.cover', kind: 'image', box: box(20, 20, 220, 220), code: 'B2' },
    { id: 'tx-1', kind: 'text', box: box(50, 600, 250, 640), code: 'Q7' },
  ]
  const view = box(-100, -50, 700, 550)
  const m = PICTURE_MARGIN
  const region = (target: string, selectedIds: string[] = []) => pictureRegion(target, { items, selectedIds, view })

  it('viewport is the view, whatever the case and spaces', () => {
    expect(region('viewport')).toEqual({ region: view })
    expect(region('  Viewport ')).toEqual({ region: view })
  })

  it('selection is the box round what is selected, with a margin; nothing selected is refused', () => {
    expect(region('selection', ['im.cover', 'tx-1'])).toEqual({ region: box(20 - m, 20 - m, 250 + m, 640 + m) })
    expect(region('SELECTION', ['f-notes'])).toEqual({ region: box(-m, 500 - m, 400 + m, 800 + m) })
    expect(region('selection')).toEqual({ error: 'Nothing is selected in the open tab.' })
    expect(region('selection', ['gone'])).toEqual({ error: 'Nothing is selected in the open tab.' })
  })

  it('a frame by its id, anchor, code or name is exactly the frame', () => {
    for (const t of ['f-sleeves', '^f-sleeves', 'K4', 'k4', 'Sleeves', 'SLEEVES']) expect(region(t), t).toEqual({ region: box(0, 0, 400, 300) })
    expect(region('Red, Blue')).toEqual({ region: box(500, 0, 900, 300) })
    expect(region('red, blue')).toEqual({ region: box(500, 0, 900, 300) })
  })

  it('cards and frames by ids and codes separated by commas are the box round them, with a margin', () => {
    expect(region('B2, Q7')).toEqual({ region: box(20 - m, 20 - m, 250 + m, 640 + m) })
    expect(region('B2')).toEqual({ region: box(20 - m, 20 - m, 220 + m, 220 + m) })
    expect(region('imcover')).toEqual({ region: box(20 - m, 20 - m, 220 + m, 220 + m) }) // the id as an anchor writes it
    expect(region('K4,P3')).toEqual({ region: box(-m, -m, 400 + m, 800 + m) })
  })

  it('what matches nothing, and a name two frames share, are refused naming the words', () => {
    expect(region('Z9')).toEqual({ error: 'Nothing on this board has the id, label code or frame name “Z9”.' })
    expect(region('K4, Z9, ^K4')).toEqual({ error: 'Nothing on this board has the id, label code or frame name “Z9” or “^K4”.' })
    expect(region('Twin')).toEqual({ error: 'More than one frame on this board is named “Twin”. Name it by its label code or id.' })
    expect(region('Warm, Cool')).toEqual({ error: 'More than one frame on this board is named “Warm, Cool”. Name it by its label code or id.' })
    expect(region(' , ')).toEqual({ error: 'Name what the picture is of: viewport, selection, a frame, or ids and label codes separated by commas.' })
  })
})
