/**
 * Rules of the live link's proposal announcements (Step 7c, Slice 7 plan: A29, T30):
 * `LiveTab.onProposals` is called for `{ type: 'proposals', boardFile }`, never for other or
 * malformed messages, once each time the link comes back after a break (with the open board's
 * file), and never while the tab has no board yet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RETRY_MS, startLiveLink } from './liveClient.ts'
import type { LivePage, LiveTab, LiveView } from './liveClient.ts'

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
  receiveRaw(data: string) {
    this.onmessage?.({ data })
  }
  drop() {
    this.readyState = 3
    this.onclose?.()
  }
}

const VIEW: LiveView = {
  selectedIds: [],
  visibleIds: ['f-sleeves'],
  viewport: { zoom: 1, panX: 0, panY: 0 },
  canvasSize: { width: 1024, height: 768 },
}

function harness(opts: { board?: { file: string; id: string } | null; withOnProposals?: boolean } = {}) {
  let board = opts.board === undefined ? { file: 'Sleeves.board.jsonl', id: 'b-sleeves' } : opts.board
  const listeners = new Set<() => void>()
  const onProposals = vi.fn<(boardFile: string) => void>()
  const onNote = vi.fn()
  const onInbox = vi.fn()
  const onAgentInbox = vi.fn()
  const onBack = vi.fn<NonNullable<LiveTab['onBack']>>()
  const tab: LiveTab = {
    board: () => board,
    view: () => VIEW,
    render: vi.fn<LiveTab['render']>(),
    subscribe: (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    onNote,
    onInbox,
    onAgentInbox,
    onBack,
    ...(opts.withOnProposals !== false && { onProposals }),
  }
  const page: LivePage = {
    host: '127.0.0.1:5173',
    secure: false,
    active: () => true,
    onActivity: () => () => {},
  }
  const link = startLiveLink({
    tab,
    page,
    vault: 'vault-key-1',
    socket: (url) => new FakeSocket(url) as unknown as WebSocket,
    now: () => 1000,
  })
  return {
    link,
    onProposals,
    onNote,
    onInbox,
    onAgentInbox,
    onBack,
    socket: () => FakeSocket.all[FakeSocket.all.length - 1]!,
    setBoard: (b: typeof board) => {
      board = b
    },
    notifyTab: () => {
      for (const l of [...listeners]) l()
    },
  }
}

beforeEach(() => {
  FakeSocket.all = []
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('refreshes Stash and Inbox separately on a folder-wide notification and after reconnecting', async () => {
  const h = harness()
  h.socket().open()
  h.socket().receive({ type: 'proposals', boardFile: 'Other.board.jsonl' })
  expect(h.onInbox).not.toHaveBeenCalled()
  h.socket().receive({ type: 'agent-inbox' })
  expect(h.onAgentInbox).toHaveBeenCalledTimes(1)
  expect(h.onInbox).not.toHaveBeenCalled()
  h.socket().receive({ type: 'inbox' })
  expect(h.onAgentInbox).toHaveBeenCalledTimes(1)
  expect(h.onInbox).toHaveBeenCalledTimes(1)
  h.socket().drop()
  await vi.advanceTimersByTimeAsync(RETRY_MS.first)
  h.socket().open()
  expect(h.onInbox).toHaveBeenCalledTimes(2)
  expect(h.onAgentInbox).toHaveBeenCalledTimes(2)
  h.link.close()
})

describe('A29, T30: LiveTab.onProposals on live link messages', () => {
  it('A29, T30: calls onProposals with boardFile for { type: "proposals", boardFile } (for this board or another)', () => {
    const h = harness()
    h.socket().open()
    expect(h.onProposals).not.toHaveBeenCalled()

    h.socket().receive({ type: 'proposals', boardFile: 'Sleeves.board.jsonl' })
    h.socket().receive({ type: 'proposals', boardFile: 'Other board.board.jsonl' })

    expect(h.onProposals.mock.calls).toEqual([['Sleeves.board.jsonl'], ['Other board.board.jsonl']])
    h.link.close()
  })

  it('A29: does not call onProposals for other valid messages', () => {
    const h = harness()
    h.socket().open()

    h.socket().receive({ type: 'agents', agents: [{ id: 'a1', name: 'Codex' }] })
    h.socket().receive({ type: 'pulse', agent: 'Codex', what: 'context', at: 1001 })
    h.socket().receive({ type: 'note-changed', path: 'Pressing notes.md', revision: 'r2', content: 'Updated', mtimeMs: 1002 })
    h.socket().receive({ type: 'note-deleted', path: 'Pressing notes.md' })
    h.socket().receive({ type: 'note-renamed', from: 'Pressing notes.md', to: 'Notes.md' })
    h.socket().receive({ type: 'unknown-kind', boardFile: 'Sleeves.board.jsonl' })

    expect(h.onProposals).not.toHaveBeenCalled()
    expect(h.onNote).toHaveBeenCalledTimes(3)
    h.link.close()
  })

  it('A29: ignores malformed proposal messages and invalid JSON without calling onProposals', () => {
    const h = harness()
    h.socket().open()

    h.socket().receiveRaw('{not valid json')
    h.socket().receive(null)
    h.socket().receive('proposals')
    h.socket().receive({ type: 'proposals' })
    h.socket().receive({ type: 'proposals', boardFile: null })
    h.socket().receive({ type: 'proposals', boardFile: 42 })
    h.socket().receive({ type: 'proposals', boardFile: ['Sleeves.board.jsonl'] })
    h.socket().receive({ type: 'proposals', boardFile: '' })

    expect(h.onProposals).not.toHaveBeenCalled()
    h.link.close()
  })

  it('A29: works cleanly when LiveTab omits optional onProposals', () => {
    const h = harness({ withOnProposals: false })
    h.socket().open()
    expect(() => h.socket().receive({ type: 'proposals', boardFile: 'Sleeves.board.jsonl' })).not.toThrow()
    h.socket().drop()
    vi.advanceTimersByTime(RETRY_MS.first)
    expect(() => h.socket().open()).not.toThrow()
    h.link.close()
  })
})

describe('T30: LiveTab.onProposals after a break and before a board opens', () => {
  it('T30: calls onProposals once when the link comes back after a break, with the open board file', () => {
    const h = harness()
    // Initial open: not a reconnect after a break.
    h.socket().open()
    expect(h.onProposals).not.toHaveBeenCalled()
    expect(h.onBack).not.toHaveBeenCalled()

    // Break and reconnect: called once with the open board's file.
    h.socket().drop()
    vi.advanceTimersByTime(RETRY_MS.first)
    expect(h.onProposals).not.toHaveBeenCalled()
    h.socket().open()
    expect(h.onProposals.mock.calls).toEqual([['Sleeves.board.jsonl']])

    // Multiple failed tries before coming back: still called once when it finally opens, using the current file.
    h.socket().drop()
    vi.advanceTimersByTime(RETRY_MS.first)
    h.socket().drop() // failed reconnect attempt
    vi.advanceTimersByTime(RETRY_MS.first * 2)
    h.setBoard({ file: 'Sleeves renamed.board.jsonl', id: 'b-sleeves' })
    h.socket().open()
    expect(h.onProposals.mock.calls).toEqual([['Sleeves.board.jsonl'], ['Sleeves renamed.board.jsonl']])
    expect(h.onBack).toHaveBeenCalledTimes(2)

    h.link.close()
  })

  it('T30: never calls onProposals when the tab has no board yet, nor on the first open once a board appears', () => {
    const h = harness({ board: null })
    expect(FakeSocket.all).toHaveLength(0)
    h.notifyTab()
    vi.advanceTimersByTime(30_000)
    expect(FakeSocket.all).toHaveLength(0)
    expect(h.onProposals).not.toHaveBeenCalled()

    // Once the board is known, the first connection opens: still not after a break.
    h.setBoard({ file: 'Sleeves.board.jsonl', id: 'b-sleeves' })
    h.notifyTab()
    expect(FakeSocket.all).toHaveLength(1)
    h.socket().open()
    expect(h.onProposals).not.toHaveBeenCalled()

    // Only after a subsequent break and reconnect does it fire.
    h.socket().drop()
    vi.advanceTimersByTime(RETRY_MS.first)
    h.socket().open()
    expect(h.onProposals.mock.calls).toEqual([['Sleeves.board.jsonl']])

    // If the board is gone when a break happens, no reconnect happens and onProposals is not called.
    h.socket().drop()
    h.setBoard(null)
    vi.advanceTimersByTime(RETRY_MS.first)
    expect(h.onProposals).toHaveBeenCalledTimes(1)

    h.link.close()
  })

  it('T30: if the very first connection fails before ever opening, opening after that break notifies onProposals once', () => {
    const h = harness()
    // First attempt drops before ever reaching open.
    h.socket().drop()
    expect(h.onProposals).not.toHaveBeenCalled()

    vi.advanceTimersByTime(RETRY_MS.first)
    h.socket().open()
    expect(h.onProposals.mock.calls).toEqual([['Sleeves.board.jsonl']])
    h.link.close()
  })
})

describe('D3: LiveTab.onBack, which looks for what was missed during a break', () => {
  const back = async (h: ReturnType<typeof harness>) => {
    h.socket().drop()
    await vi.advanceTimersByTimeAsync(RETRY_MS.first)
    h.socket().open()
    await vi.advanceTimersByTimeAsync(0)
  }

  it('is asked again after the link’s own waits until it has found out', async () => {
    const h = harness()
    h.socket().open()
    h.onBack.mockResolvedValue(false)
    await back(h)
    let asked = 1
    for (const wait of [1000, 2000, 4000, 8000, 15_000, 15_000]) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(h.onBack, `before ${wait} ms`).toHaveBeenCalledTimes(asked)
      await vi.advanceTimersByTimeAsync(1)
      expect(h.onBack, `after ${wait} ms`).toHaveBeenCalledTimes(++asked)
    }
    h.onBack.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.onBack).toHaveBeenCalledTimes(asked + 1)
    expect(h.onProposals).toHaveBeenCalledTimes(1)
    h.link.close()
  })

  it('starts over when the link drops again, and ends with the tab', async () => {
    const h = harness()
    h.socket().open()
    h.onBack.mockResolvedValue(false)
    await back(h)
    await vi.advanceTimersByTimeAsync(3000)
    expect(h.onBack).toHaveBeenCalledTimes(3)
    h.socket().drop()
    await vi.advanceTimersByTimeAsync(20_000) // the next link is still opening
    expect(h.onBack).toHaveBeenCalledTimes(3)
    h.socket().open()
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.onBack).toHaveBeenCalledTimes(5) // at once, and a second later
    h.link.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.onBack).toHaveBeenCalledTimes(5)
  })
})
