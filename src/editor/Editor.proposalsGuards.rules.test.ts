/**
 * Fix round of Step 7c: what Accept does when the board changes while it waits for a picture or a note
 * (T33, A22), and the resend of a kept outcome on the list a reconnect of the live link asks for (T30, T35).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardDoc } from '../model/types.ts'
import { BoardConflictError, VaultUnreachableError } from '../persistence/boardStore.ts'
import { RETRY_MS, startLiveLink } from '../persistence/liveClient.ts'
import type { LivePage, LiveTab } from '../persistence/liveClient.ts'
import type { Editor } from './Editor.ts'
import { BOARD_FILE, BOARD_ID, INSERT_ASSET, LINER_NOTE, LINER_NOTE_WORDS, buildProposal, makeMoodboardDoc, setupProposalEditor } from './Editor.proposals.testkit.ts'
import { dragBy, press, release, tick } from './testing/drive.ts'
import { stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

let host: HTMLDivElement
const editors: Editor[] = []
let restoreLayout = () => {}

beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function open(opts: Parameters<typeof setupProposalEditor>[1] = {}) {
  const env = await setupProposalEditor(host, opts)
  editors.push(env.editor)
  return env
}

type Env = Awaited<ReturnType<typeof open>>

/** A proposal adding a card for a note the tab has not read, its read held: Accept waits on it (T42). */
async function waitingOnNote(env: Env, doc: BoardDoc) {
  const p = buildProposal(doc, [{ kind: 'add-text', note: LINER_NOTE, place: { in: 'f-notes' } }], { id: 'p-wait' })
  const gate = env.fakeNotes.holdRead(LINER_NOTE)
  env.fakeProposals.proposals = [p]
  env.editor.proposalsChanged(BOARD_FILE)
  await tick()
  return () => gate.resolve({ ok: true, path: LINER_NOTE, content: LINER_NOTE_WORDS, revision: 'r-liner', size: LINER_NOTE_WORDS.length, modifiedAt: 1000 })
}

/** A proposal adding a picture whose download is held: Accept waits on it (T39). */
async function waitingOnPicture(env: Env, doc: BoardDoc) {
  const p = buildProposal(doc, [{ kind: 'add-image', file: 'insert.png' }], {
    id: 'p-wait',
    images: new Map([['insert.png', { asset: INSERT_ASSET.id, width: 400, height: 300 }]]),
  })
  const gate = env.fakeProposals.enqueueImageDeferred()
  env.fakeProposals.proposals = [p]
  env.editor.proposalsChanged(BOARD_FILE)
  await tick()
  expect(env.fakeProposals.imageCalls).toHaveLength(1)
  return () => gate.resolve(INSERT_ASSET)
}

/** What must not change when Accept gives up: the board as history holds it, and the undo depth. */
function snapshot(env: Env) {
  return { scene: env.inner.history.current, canUndo: env.inner.history.canUndo, canRedo: env.inner.history.canRedo }
}

describe('T33, A22: Accept checks again after waiting for a picture or a note', () => {
  it('T33: a gesture that starts while Accept waits for a note: nothing decided, nothing changed, nothing sent', async () => {
    const doc = makeMoodboardDoc()
    const env = await open({ doc, proposals: [] })
    const answer = await waitingOnNote(env, doc)

    const accepting = env.editor.acceptProposal('p-wait')
    await tick()
    const t = press(env.canvas, env.obj('tx-loose'))
    dragBy(env.canvas, t, 30, 10)
    const before = snapshot(env)
    answer()
    expect(await accepting).toEqual({ applied: [], notApplied: [] })
    expect(snapshot(env)).toEqual(before)
    expect(env.inner.history.current).toBe(before.scene)
    expect(env.fakeProposals.decideCalls).toHaveLength(0)

    // Once the drag ends the row is still there to accept.
    release(env.canvas, t)
    await tick()
    expect(env.editor.pendingProposals()[0]?.rows.map((r) => r.n)).toEqual([1])
    expect(env.getDoc().objects.some((o) => o.type === 'text' && o.noteFile === LINER_NOTE)).toBe(false)
  })

  it('T33, A22: a board that becomes read-only while Accept waits for a picture: nothing decided, nothing changed, nothing sent', async () => {
    const doc = makeMoodboardDoc()
    const env = await open({ doc, proposals: [] })
    const answer = await waitingOnPicture(env, doc)

    const accepting = env.editor.acceptProposal('p-wait')
    await tick()
    env.store.saveError = new BoardConflictError()
    env.editor.setTitle('Read-only conflict')
    await env.flushTimers()
    expect(env.editor.getState().readOnly).not.toBeNull()
    const before = snapshot(env)
    answer()
    expect(await accepting).toEqual({ applied: [], notApplied: [] })
    expect(env.inner.history.current).toBe(before.scene)
    expect(snapshot(env)).toEqual(before)
    expect(env.getDoc().objects.some((o) => o.type === 'image' && o.assetId === INSERT_ASSET.id)).toBe(false)
    expect(env.fakeProposals.decideCalls).toHaveLength(0)
  })

  it('T33: an editor disposed while Accept waits for a note: nothing decided, nothing changed, nothing sent', async () => {
    const doc = makeMoodboardDoc()
    const env = await open({ doc, proposals: [] })
    const answer = await waitingOnNote(env, doc)

    const accepting = env.editor.acceptProposal('p-wait')
    await tick()
    const before = snapshot(env)
    const saves = env.store.saves.length
    env.editor.dispose()
    answer()
    expect(await accepting).toEqual({ applied: [], notApplied: [] })
    expect(env.inner.history.current).toBe(before.scene)
    expect(snapshot(env)).toEqual(before)
    await env.flushTimers()
    expect(env.store.saves).toHaveLength(saves)
    expect(env.fakeProposals.decideCalls).toHaveLength(0)
  })
})

class FakeSocket {
  static all: FakeSocket[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.all.push(this)
  }
  send() {}
  close() {
    this.drop()
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  drop() {
    this.readyState = 3
    this.onclose?.()
  }
}

describe('T30, T35: a kept outcome goes again on the list a reconnect asks for', () => {
  it('T35: after the live link breaks and comes back, the tab asks for the list and sends the outcome Yuriful never took', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'add-text', words: 'Sent again after the break' }], { id: 'p-reconnect' })
    const env = await open({ doc, proposals: [p] })
    FakeSocket.all = []
    // Wired as App.tsx wires it.
    const editor = env.editor
    const tab: LiveTab = {
      board: () => ({ file: BOARD_FILE, id: BOARD_ID }),
      view: () => editor.liveView(),
      render: vi.fn<LiveTab['render']>(),
      subscribe: editor.subscribe,
      onNote: (message) => editor.noteEvent(message),
      onProposals: (boardFile) => editor.proposalsChanged(boardFile),
    }
    const page: LivePage = { host: '127.0.0.1:5173', secure: false, active: () => true, onActivity: () => () => {} }
    const link = startLiveLink({ tab, page, vault: 'vault-key-1', socket: (url) => new FakeSocket(url) as unknown as WebSocket, now: () => 1000 })
    const socket = () => FakeSocket.all[FakeSocket.all.length - 1]!
    try {
      socket().open()

      // Yuriful cannot be reached when the tab decides: the outcome is kept.
      env.fakeProposals.enqueueDecide(() => Promise.reject(new VaultUnreachableError()))
      expect(await env.editor.acceptProposal('p-reconnect')).toEqual({ applied: [1], notApplied: [] })
      await tick()
      expect(env.fakeProposals.decideCalls).toHaveLength(1)
      const outcomes = env.fakeProposals.decideCalls[0]!.outcomes
      const asks = env.fakeProposals.listCalls.length

      // The link breaks and comes back: one list is asked, and the kept outcome goes with it.
      socket().drop()
      vi.advanceTimersByTime(RETRY_MS.first)
      await tick()
      expect(env.fakeProposals.decideCalls).toHaveLength(1)
      socket().open()
      expect(env.fakeProposals.listCalls).toHaveLength(asks + 1)
      await tick()
      // Taken this time (and the tab asks for the list again, as after any decision Yuriful takes).
      expect(env.fakeProposals.decideCalls).toHaveLength(2)
      expect(env.fakeProposals.decideCalls[1]!.outcomes).toEqual(outcomes)
      expect(env.editor.pendingProposals()).toEqual([])
      expect(env.fakeProposals.proposals[0]!.items[0]!.outcome?.state).toBe('accepted')
    } finally {
      link.close()
    }
  })
})
