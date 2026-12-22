/**
 * The Editor's viewer mode, which the phone view draws a board with ("Phone view" in
 * docs/expected-behavior.md): V7 nothing is written, V8 live changes, D2 to D4 accepting and rejecting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Proposal } from '../model/proposals/index.ts'
import type { BoardDoc, StoredAsset, TextRecord } from '../model/types.ts'
import { ALREADY_DECIDED, BEING_EDITED, BoardConflictError, VaultUnreachableError } from '../persistence/boardStore.ts'
import type { BoardStore, LoadedBoard } from '../persistence/boardStore.ts'
import type { ProposalAcceptance } from '../persistence/vaultApi.ts'
import { CHANGED_MEANWHILE, Editor, NOT_REACHED } from './Editor.ts'
import {
  BACK_ASSET,
  COVER_ASSET,
  FakeNoteApi,
  FakeProposalsApi,
  INSERT_ASSET,
  LINER_NOTE,
  PRESSING_NOTE,
  VaultSpyStore,
  buildProposal,
  makeMoodboardDoc,
} from './Editor.proposals.testkit.ts'
import { canvasOf, tick } from './testing/drive.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, stubTextLayout } from './testing/fakes.ts'
import { NOTE_CHANGES, NOTE_GOES } from './noteOnComputer.ts'
import { idOf } from './objects.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

/** A folder's store with every optional method a write could go through, and the board `next` waiting in the folder. */
class FolderStore extends VaultSpyStore {
  next: LoadedBoard | null = null
  unreachable = false
  /** The decision each save carried, once taken: the folder records it with the board. */
  readonly accepts: Array<ProposalAcceptance | undefined> = []
  onAccept: (accept: ProposalAcceptance) => void = () => {}
  override async save(...args: Parameters<BoardStore['save']>) {
    const token = await super.save(args[0], args[1], args[2], args[3])
    const accept = args[4]
    this.accepts.push(accept)
    if (accept) this.onAccept(accept)
    return token
  }
  saveView() {}
  setNewBoardId() {}
  async saveFramePreview() {}
  sendClosing() {
    return true
  }
  async followNoteRename() {
    return null
  }
  async followLinkRename() {
    return null
  }
  async setDirectEdits() {
    return true
  }
  isBoard(id: string) {
    return id === 'board-studio'
  }
  currentRev() {
    return 'stored'
  }
  async reloadExternal(_file?: string, prepare?: (loaded: LoadedBoard) => Promise<boolean>) {
    if (this.unreachable) throw new VaultUnreachableError()
    const next = this.next
    return next && (!prepare || (await prepare(next))) ? next : null
  }
}

const READS = ['load', 'boardFile', 'isBoard', 'currentRev', 'reloadExternal']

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
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const assetsOf = () => new Map<string, StoredAsset>([[COVER_ASSET.id, COVER_ASSET], [BACK_ASSET.id, BACK_ASSET]])

async function open(opts: { doc?: BoardDoc; proposals?: Proposal[]; editor?: true; notes?: Record<string, string> } = {}) {
  const doc = opts.doc ?? makeMoodboardDoc()
  const proposals = new FakeProposalsApi()
  if (opts.proposals) proposals.proposals = structuredClone(opts.proposals)
  const notes = new FakeNoteApi(opts.notes)
  const store = new FolderStore({ doc, assets: assetsOf() }, { proposals: proposals.api, notes: notes.api })
  store.holdLoad = false
  store.onAccept = (accept) => proposals.applyOutcomes(accept.proposal, accept.outcomes)
  /** Every method of the store that was called, by name. */
  const called: string[] = []
  const watched = new Proxy(store, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        called.push(String(key))
        return (value as (...a: unknown[]) => unknown).apply(target, args)
      }
    },
  })
  const assets = new FakeAssets()
  const editor = new Editor(host, watched, assets, undefined, { measurer: new FakeCardMeasurer(), place: 'Studio', ...(!opts.editor && { viewer: true }) })
  editors.push(editor)
  await editor.init()
  await vi.advanceTimersByTimeAsync(50)
  const canvas = canvasOf(editor)
  const obj = (id: string) => canvas.objects.find((o) => idOf(o as never) === id) as FakeObject
  const inner = editor as unknown as { getDoc(): BoardDoc; history: { canUndo: boolean } }
  /** Whether the promise settles while time passes, and to what. */
  const settle = async <T>(p: Promise<T>): Promise<T> => {
    await vi.advanceTimersByTimeAsync(10_000)
    return p
  }
  const writes = () => ({ store: called.filter((m) => !READS.includes(m)), notes: notes.calls.map((c) => c.op).filter((op) => op !== 'list' && op !== 'read'), decided: proposals.decideCalls.length })
  const marks = () => [...host.querySelectorAll<HTMLElement>('.pending-layer [data-proposal]')].map((m) => m.dataset.proposal)
  return { doc, editor, store, called, writes, proposals, notes, assets, canvas, obj, settle, marks, getDoc: () => inner.getDoc(), inner }
}

const NOTHING = { store: [], notes: [], decided: 0 }
const loadedOf = (doc: BoardDoc, rev: string): LoadedBoard => ({ doc, assets: assetsOf(), token: { kind: 'rev', rev } }) as LoadedBoard
const text = (doc: BoardDoc, id: string) => (doc.objects.find((o) => o.id === id) as TextRecord).text

function leave() {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('blur'))
  window.dispatchEvent(new Event('pagehide'))
  delete (document as { visibilityState?: unknown }).visibilityState
}

/** A board with what makes the editor write on its own: a wire from before the fence, two cards of one note, a note changed since. */
const busyDoc = () => {
  const doc = makeMoodboardDoc()
  const note = doc.objects.find((o) => o.id === 'nt-pressing') as TextRecord
  return { ...doc, objects: [...doc.objects, { ...note, id: 'nt-copy', code: 'N9', top: 330, text: 'Other words' }] } as BoardDoc
}
const CHANGED = { [PRESSING_NOTE]: '# Pressing notes\n\nMoved to 2 April\n', [LINER_NOTE]: 'Side A opens softly.\n' }

describe('V7: a board that is only looked at', () => {
  it('writes nothing by opening, moving the view, waiting, hiding the page and leaving', async () => {
    const { editor, writes, settle } = await open({ doc: busyDoc(), notes: CHANGED })
    editor.phone.setView({ zoom: 0.4, panX: 30, panY: -20 })
    editor.phone.setView(editor.phone.wholeView({ top: 60, right: 12, bottom: 12, left: 12 }))
    editor.zoomBy(1.2)
    await settle(tick())
    leave()
    await settle(tick())
    editor.dispose()
    leave()
    await settle(tick())
    expect(writes()).toEqual(NOTHING)
  })

  it('is watched by a spy that sees what the editor itself writes for the same board', async () => {
    const { editor, writes, settle } = await open({ doc: busyDoc(), notes: CHANGED, editor: true })
    editor.zoomBy(1.2)
    await settle(tick())
    leave()
    await settle(tick())
    expect(writes().store).toEqual(expect.arrayContaining(['pruneAssets', 'saveView', 'save']))
  })

  it('shows a note card with the words its file has now', async () => {
    const { getDoc, writes } = await open({ doc: busyDoc(), notes: CHANGED })
    expect(text(getDoc(), 'nt-pressing')).toContain('Moved to 2 April')
    expect(writes()).toEqual(NOTHING)
  })

  it('follows a note changed while the board is open, and writes nothing for it', async () => {
    const { editor, notes, getDoc, writes, settle } = await open()
    notes.put(PRESSING_NOTE, '# Pressing notes\n\nCancelled\n')
    editor.noteEvent({ type: 'note-changed', path: PRESSING_NOTE, revision: 'r3', content: '# Pressing notes\n\nCancelled\n', mtimeMs: 2000 })
    await settle(tick())
    expect(text(getDoc(), 'nt-pressing')).toContain('Cancelled')
    expect(writes()).toEqual(NOTHING)
  })

  it('takes no mouse, key, paste, drop or wheel, and no command changes it', async () => {
    const { editor, canvas, obj, getDoc, writes, settle, inner } = await open()
    const before = structuredClone(getDoc())
    const view = editor.phone.view()
    const wrapper = canvas.wrapperEl as unknown as HTMLElement
    expect(wrapper.style.pointerEvents).toBe('none')
    canvas.setActiveObject(obj('tx-loose'))
    for (const key of ['Delete', 'ArrowRight', 'n', 'f']) document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    for (const key of ['z', 'v', 'd', 'x', 'a']) document.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }))
    document.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }))
    document.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    wrapper.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
    wrapper.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }))
    editor.deleteSelection()
    editor.addText()
    editor.setTitle('Changed')
    editor.undo()
    await settle(tick())
    expect(getDoc()).toEqual({ ...before, viewport: getDoc().viewport })
    expect(editor.phone.view()).toEqual(view)
    expect(inner.history.canUndo).toBe(false)
    expect(writes()).toEqual(NOTHING)
  })
})

describe('V8: changes made elsewhere', () => {
  const changedDoc = () => {
    const doc = makeMoodboardDoc()
    return { ...doc, objects: doc.objects.map((o) => (o.id === 'tx-loose' ? { ...o, text: 'Uncoated stock' } : o)) } as BoardDoc
  }

  it('shows a newer board where the view was, also when messages were missed', async () => {
    const { editor, store, getDoc, writes, settle } = await open()
    editor.phone.setView({ zoom: 0.37, panX: 11, panY: -22 })
    store.next = loadedOf(changedDoc(), 'r9')
    editor.externalBoardChanged({ type: 'board-changed', boardId: 'board-studio', boardFile: 'Studio sleeves.board.jsonl', base: 'r8', rev: 'r9' })
    await settle(tick())
    expect(text(getDoc(), 'tx-loose')).toBe('Uncoated stock')
    expect(editor.phone.view()).toEqual({ zoom: 0.37, panX: 11, panY: -22 })
    expect(writes()).toEqual(NOTHING)
  })

  it('catches up when nothing told it, and says whether it has', async () => {
    const { editor, store, getDoc, settle } = await open()
    store.unreachable = true
    expect(await settle(editor.catchUp())).toBe(false)
    expect(editor.getState().readOnly).toBeNull()
    store.unreachable = false
    store.next = loadedOf(changedDoc(), 'r9')
    expect(await settle(editor.catchUp())).toBe(true)
    expect(text(getDoc(), 'tx-loose')).toBe('Uncoated stock')
    expect(await settle(editor.catchUp())).toBe(true) // the same board again
  })

  it('has no view for a frame that was deleted, and drops it from the order', async () => {
    const { editor, store, settle } = await open()
    const insets = { top: 0, right: 0, bottom: 0, left: 0 }
    expect(editor.phone.frameOrder()).toEqual(['f-sleeves', 'f-notes'])
    const doc = makeMoodboardDoc()
    store.next = loadedOf({ ...doc, frames: doc.frames.slice(0, 1), objects: doc.objects.filter((o) => o.frameId !== 'f-notes'), wires: [] }, 'r9')
    await settle(editor.catchUp())
    expect(editor.phone.frameOrder()).toEqual(['f-sleeves'])
    expect(editor.phone.frameView('f-notes', insets)).toBeNull()
  })
})

describe('D2: the marks of what waits', () => {
  it('draws only the open decision’s, and none before one is open', async () => {
    const doc = makeMoodboardDoc()
    const a = buildProposal(doc, [{ kind: 'add-text', words: 'One', place: { below: 'tx-loose' } }], { id: 'p-a' })
    const b = buildProposal(doc, [{ kind: 'add-text', words: 'Two', place: { below: 'tx-loose' } }], { id: 'p-b' })
    const { editor, marks } = await open({ doc, proposals: [a, b] })
    expect(editor.pendingProposals()).toHaveLength(2)
    expect(marks()).toEqual([])
    editor.showDecision('p-b')
    expect([...new Set(marks())]).toEqual(['p-b'])
    expect(editor.decisionBox('p-b')).not.toBeNull()
    editor.showDecision(null)
    expect(marks()).toEqual([])
  })
})

describe('D3, D4: accepting and rejecting', () => {
  const addCredit = (doc: BoardDoc) => buildProposal(doc, [{ kind: 'add-text', words: 'A new credit' }, { kind: 'add-image', file: 'insert.png' }], { id: 'p-add' })

  it('saves once, with the decision in the same request, and writes no upload, view or note', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, called, proposals, settle, getDoc } = await open({ doc, proposals: [addCredit(doc)] })
    expect(await settle(editor.acceptProposal('p-add'))).toEqual({ applied: [1, 2], notApplied: [] })
    expect(called.filter((m) => !READS.includes(m))).toEqual(['save'])
    expect(store.saves[0]!.doc.objects.map((o) => (o.type === 'text' ? o.text : o.id))).toContain('A new credit')
    const made = store.saves[0]!.doc.objects.slice(-2).map((o) => o.id)
    expect(store.accepts).toEqual([{ proposal: 'p-add', outcomes: [{ n: 1, state: 'accepted', made: made[0] }, { n: 2, state: 'accepted', made: made[1] }] }])
    expect(proposals.decideCalls).toEqual([])
    expect(editor.decisionsUnsent()).toBe(false)
    expect(editor.pendingProposals()).toEqual([])
    expect(getDoc().objects.length).toBe(doc.objects.length + 2)
  })

  it('says nothing before the folder has it', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, proposals } = await open({ doc, proposals: [addCredit(doc)] })
    let release = () => {}
    store.saveGate = { promise: new Promise<void>((done) => (release = done)) } as never
    let answered = false
    const done = editor.acceptProposal('p-add').then((d) => ((answered = true), d))
    await vi.advanceTimersByTimeAsync(5000)
    expect(answered).toBe(false)
    expect(proposals.decideCalls).toEqual([])
    release()
    await vi.advanceTimersByTimeAsync(50)
    expect((await done).applied).toEqual([1, 2])
  })

  it('leaves everything else on the board exactly as it was stored', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, settle } = await open({ doc, proposals: [addCredit(doc)] })
    await settle(editor.acceptProposal('p-add'))
    const saved = new Map([...store.saves[0]!.doc.frames, ...store.saves[0]!.doc.objects].map((r) => [r.id, r]))
    for (const r of [...doc.frames, ...doc.objects].filter((r) => !('noteFile' in r))) expect(saved.get(r.id)).toMatchObject({ left: r.left, top: r.top })
  })

  it('puts the board back and says so when the computer can’t be reached, then finds out whether it was saved', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, proposals, getDoc, settle } = await open({ doc, proposals: [addCredit(doc)] })
    store.saveError = new VaultUnreachableError()
    expect(await settle(editor.acceptProposal('p-add'))).toEqual({ applied: [], notApplied: [{ n: 1, why: NOT_REACHED }, { n: 2, why: NOT_REACHED }] })
    expect(getDoc().objects).toHaveLength(doc.objects.length)
    expect(editor.pendingProposals()).toHaveLength(1)
    expect(proposals.decideCalls).toEqual([])
    // No later try of its own.
    const tries = store.attempts.length
    store.saveError = null
    await settle(tick())
    expect(store.attempts).toHaveLength(tries)
    expect((await settle(editor.acceptProposal('p-add'))).applied).toEqual([1, 2])
    expect(store.saves).toHaveLength(1)
  })

  it('does not apply it twice when the lost save had reached the folder', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, proposals, getDoc, settle } = await open({ doc, proposals: [addCredit(doc)] })
    store.saveError = new VaultUnreachableError()
    await settle(editor.acceptProposal('p-add'))
    const tries = store.attempts.length
    const written = store.attempts[0]!.doc
    store.saveError = null
    store.load = async () => ({ ...loadedOf(written, 'r-landed'), assets: assetsOf().set(INSERT_ASSET.id, INSERT_ASSET) })
    proposals.applyOutcomes('p-add', [{ n: 1, state: 'accepted' }, { n: 2, state: 'accepted' }])
    expect((await settle(editor.acceptProposal('p-add'))).applied).toEqual([1, 2])
    expect(store.attempts).toHaveLength(tries)
    expect(getDoc().objects).toHaveLength(doc.objects.length + 2)
    expect(editor.pendingProposals()).toEqual([])
    expect(proposals.decideCalls).toEqual([])
  })

  it('says so when it was rejected elsewhere after its own answer was lost', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, proposals, settle } = await open({ doc, proposals: [addCredit(doc)] })
    store.saveError = new VaultUnreachableError()
    await settle(editor.acceptProposal('p-add'))
    store.saveError = null
    proposals.applyOutcomes('p-add', [{ n: 1, state: 'rejected' }, { n: 2, state: 'rejected' }])
    expect(await settle(editor.acceptProposal('p-add'))).toMatchObject({ applied: [], notApplied: [{ why: ALREADY_DECIDED }] })
    expect(store.saves).toEqual([])
  })

  it('puts the board back, says so and stops showing it when it was decided meanwhile', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, proposals, getDoc, settle } = await open({ doc, proposals: [addCredit(doc)] })
    const theirs = { ...doc, objects: doc.objects.map((o) => (o.id === 'tx-loose' ? { ...o, text: 'With their credit' } : o)) } as BoardDoc
    store.next = loadedOf(theirs, 'r9')
    store.saveError = new Error(ALREADY_DECIDED)
    proposals.applyOutcomes('p-add', [{ n: 1, state: 'accepted' }, { n: 2, state: 'accepted' }])
    const accepting = editor.acceptProposal('p-add').then((d) => [d, editor.pendingProposals().length] as const)
    const [refused, waiting] = await settle(accepting)
    expect(refused).toEqual({ applied: [], notApplied: [{ n: 1, why: ALREADY_DECIDED }, { n: 2, why: ALREADY_DECIDED }] })
    expect(waiting).toBe(0) // by the time it says so, the phone knows
    expect(store.attempts).toHaveLength(1)
    expect(text(getDoc(), 'tx-loose')).toBe('With their credit')
  })

  it('reads the whole board when an earlier lost answer keeps it from the newest one, and can accept on it', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, getDoc, settle } = await open({ doc, proposals: [addCredit(doc)] })
    const theirs = { ...doc, objects: doc.objects.map((o) => (o.id === 'tx-loose' ? { ...o, text: 'Their words' } : o)) } as BoardDoc
    store.next = null // the store reads nothing newer while an answer of its own is missing
    store.load = async () => loadedOf(theirs, 'r9')
    store.saveError = new BoardConflictError()
    expect((await settle(editor.acceptProposal('p-add'))).notApplied[0]!.why).toBe(CHANGED_MEANWHILE)
    expect(text(getDoc(), 'tx-loose')).toBe('Their words')
    store.saveError = null
    store.checkEntries = false // the fake never held the revision `r9`
    expect((await settle(editor.acceptProposal('p-add'))).applied).toEqual([1, 2])
    expect(store.saves[0]!.expected).toEqual({ kind: 'rev', rev: 'r9' })
  })

  it('keeps what the screen leaves out: an empty text card, its wire and the order', async () => {
    const doc = makeMoodboardDoc()
    const at = doc.objects.findIndex((o) => o.id === 'tx-loose')
    const blank = { ...(doc.objects[at] as TextRecord), id: 'tx-blank', code: 'Z8', text: '' }
    const wire = { id: 'w-blank', fromFrameId: 'tx-blank', fromEdge: 'right' as const, toFrameId: 'tx-loose', toEdge: 'left' as const }
    const stored = { ...doc, objects: doc.objects.toSpliced(at, 0, blank), wires: [...(doc.wires ?? []), wire] } as BoardDoc
    const { editor, store, settle, getDoc } = await open({ doc: stored, proposals: [addCredit(doc)] })
    expect(getDoc().objects.some((o) => o.id === 'tx-blank')).toBe(false)
    expect((await settle(editor.acceptProposal('p-add'))).applied).toEqual([1, 2])
    const saved = store.saves[0]!.doc
    expect(saved.objects.slice(0, -2).map((o) => o.id)).toEqual(stored.objects.map((o) => o.id))
    expect(saved.wires).toEqual(stored.wires)
  })

  it('overwrites nothing when the board changed meanwhile, shows the change and lets it be accepted again', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, proposals, getDoc, settle } = await open({ doc, proposals: [addCredit(doc)] })
    const theirs = { ...doc, objects: doc.objects.map((o) => (o.id === 'tx-loose' ? { ...o, text: 'Their words' } : o)) } as BoardDoc
    store.next = loadedOf(theirs, 'r9')
    store.saveError = new BoardConflictError()
    const refused = await settle(editor.acceptProposal('p-add'))
    expect(refused.applied).toEqual([])
    expect(refused.notApplied[0]!.why).toBe(CHANGED_MEANWHILE)
    expect(proposals.decideCalls).toEqual([])
    expect(text(getDoc(), 'tx-loose')).toBe('Their words')
    expect(editor.pendingProposals()).toHaveLength(1)
    store.saveError = null
    store.checkEntries = false // the fake never held the revision `r9`
    expect((await settle(editor.acceptProposal('p-add'))).applied).toEqual([1, 2])
    expect(text(store.saves[0]!.doc, 'tx-loose')).toBe('Their words')
    expect(store.saves[0]!.expected).toEqual({ kind: 'rev', rev: 'r9' })
  })

  it('waits a little for a board being edited on the computer, then puts everything back and says so', async () => {
    const doc = makeMoodboardDoc()
    const { editor, store, proposals, getDoc, settle } = await open({ doc, proposals: [addCredit(doc)] })
    store.saveError = new Error(BEING_EDITED)
    const refused = await settle(editor.acceptProposal('p-add'))
    expect(refused).toEqual({ applied: [], notApplied: [{ n: 1, why: BEING_EDITED }, { n: 2, why: BEING_EDITED }] })
    expect(getDoc().objects).toHaveLength(doc.objects.length)
    expect(editor.pendingProposals()).toHaveLength(1)
    expect(proposals.decideCalls).toEqual([])
    const tries = store.attempts.length
    await settle(tick())
    expect(store.attempts).toHaveLength(tries) // no later try of its own

    // A tab that was only taking the save before is done by the next try.
    const accepting = editor.acceptProposal('p-add')
    await vi.advanceTimersByTimeAsync(100)
    store.saveError = null
    expect((await settle(accepting)).applied).toEqual([1, 2])
    expect(store.saves).toHaveLength(1)
  })

  it.each(['before', 'after'] as const)('does not read or draw the board again for the message of its own save, heard %s the answer', async (when) => {
    const doc = makeMoodboardDoc()
    const { editor, store, called, getDoc, settle } = await open({ doc, proposals: [addCredit(doc)] })
    editor.phone.setView({ zoom: 0.37, panX: 11, panY: -22 })
    const hear = () => editor.externalBoardChanged({ type: 'board-changed', boardId: 'board-studio', boardFile: 'Studio sleeves.board.jsonl', base: 'stored', rev: 'spy-1' })
    let release = () => {}
    store.saveGate = { promise: new Promise<void>((done) => (release = done)) } as never
    const accepting = editor.acceptProposal('p-add')
    await vi.advanceTimersByTimeAsync(50)
    if (when === 'before') hear()
    release()
    expect((await settle(accepting)).applied).toEqual([1, 2])
    if (when === 'after') hear()
    const drawn = getDoc().objects
    await settle(tick())
    expect(called).not.toContain('reloadExternal')
    expect(getDoc().objects).toEqual(drawn)
    expect(editor.phone.view()).toEqual({ zoom: 0.37, panX: 11, panY: -22 })
  })

  it('is still rejected when it could not be told, and tells it later', async () => {
    const doc = makeMoodboardDoc()
    const { editor, proposals, settle } = await open({ doc, proposals: [addCredit(doc)] })
    proposals.enqueueDecide(() => Promise.reject(new VaultUnreachableError()))
    expect((await settle(editor.rejectProposal('p-add'))).applied).toEqual([1, 2])
    expect(editor.decisionsUnsent()).toBe(true)
    expect(editor.pendingProposals()).toEqual([])
    editor.proposalsChanged('Studio sleeves.board.jsonl')
    await settle(tick())
    expect(editor.decisionsUnsent()).toBe(false)
  })

  it.each([
    ['changes the words of a note', { kind: 'words', item: 'N3', words: '# Pressing notes\n\nNew date' }, NOTE_CHANGES],
    ['deletes this board’s last card for a note', { kind: 'delete', item: 'N3' }, NOTE_GOES],
  ] as const)('leaves one that %s to the computer, and rejects it here', async (_, change, why) => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'add-text', words: 'And a credit' }, change], { id: 'p-note' })
    const { editor, store, notes, proposals, settle } = await open({ doc, proposals: [p] })
    expect(editor.acceptBlocked('p-note')).toBe(why)
    expect((await settle(editor.acceptProposal('p-note'))).notApplied[0]!.why).toBe(why)
    expect(store.attempts).toEqual([])
    expect((await settle(editor.rejectProposal('p-note'))).applied).toEqual([1, 2])
    expect(proposals.decideCalls).toHaveLength(1)
    expect(store.attempts).toEqual([])
    expect(notes.calls.filter((c) => c.op !== 'read' && c.op !== 'list')).toEqual([])
  })

  it('deletes one of two cards for the same note, and leaves the file alone', async () => {
    const one = makeMoodboardDoc()
    const note = one.objects.find((o) => o.id === 'nt-pressing') as TextRecord
    const doc: BoardDoc = { ...one, objects: [...one.objects, { ...note, id: 'nt-copy', code: 'N9', top: 330 }] }
    const p = buildProposal(doc, [{ kind: 'delete', item: 'nt-copy' }], { id: 'p-one' })
    const { editor, store, notes, settle } = await open({ doc, proposals: [p] })
    expect(editor.acceptBlocked('p-one')).toBeNull()
    expect((await settle(editor.acceptProposal('p-one'))).applied).toEqual([1])
    const left = store.saves[0]!.doc.objects.flatMap((o) => (o.type === 'text' && o.noteFile === PRESSING_NOTE ? [o.id] : []))
    expect(left).toEqual(['nt-pressing'])
    expect(notes.calls.filter((c) => c.op !== 'read' && c.op !== 'list')).toEqual([])
  })

  it.each([
    ['moves', { kind: 'move', items: ['N3'], place: { below: 'tx-loose' } }],
    ['restyles', { kind: 'style', item: 'N3', style: { align: 'center' } }],
  ] as const)('%s a note card, which leaves its words alone', async (_, change) => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [change as never], { id: 'p-style' })
    const { editor, notes, settle } = await open({ doc, proposals: [p] })
    expect(editor.acceptBlocked('p-style')).toBeNull()
    expect((await settle(editor.acceptProposal('p-style'))).applied).toEqual([1])
    expect(notes.calls.filter((c) => c.op !== 'read' && c.op !== 'list')).toEqual([])
  })

  it('takes the board as looked at again afterwards', async () => {
    const doc = makeMoodboardDoc()
    const { editor, called, settle } = await open({ doc, proposals: [addCredit(doc)] })
    await settle(editor.acceptProposal('p-add'))
    called.length = 0
    editor.setTitle('Changed')
    leave()
    await settle(tick())
    expect(called.filter((m) => !READS.includes(m))).toEqual([])
    expect(editor.getState().save.kind).toBe('saved')
  })
})

