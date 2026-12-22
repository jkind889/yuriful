/**
 * A newer board in the folder that an open tab was not told of, or could not take yet: after the live link
 * was broken, and while a note's words are still on their way to its file (D3 and V8 in docs/expected-behavior.md).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, TextRecord } from '../model/types.ts'
import { BoardConflictError, VaultUnreachableError } from '../persistence/boardStore.ts'
import type { BoardStore, LoadedBoard, RevisionToken } from '../persistence/boardStore.ts'
import { Editor } from './Editor.ts'
import { FakeNoteApi } from './Editor.proposals.testkit.ts'
import { idOf } from './objects.ts'
import { canvasOf, press, release } from './testing/drive.ts'
import { replaceText, startEditing, textAdapterOf } from './testing/editing.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const NOTE = 'Tides.md'
const text = (id: string, words = id, patch: Partial<TextRecord> = {}): TextRecord => ({ id, type: 'text', text: words, left: 10, top: 20, angle: 0, width: 100, fontSize: 16, ...patch })

/** A folder that checks revisions, as Yuriful does. `rev` and `doc` are what it holds now. */
class Folder implements BoardStore {
  rev = 'r1'
  doc: BoardDoc = { ...createEmptyDoc(), title: 'Study', objects: [text('keep'), text('note', 'High at nine', { top: 200, noteFile: NOTE })] }
  saves = 0
  reads = 0
  /** How many of the next reads of the board don't reach the folder. */
  failing = 0
  readonly api = new FakeNoteApi({ [NOTE]: 'High at nine\n' })
  readonly notes = this.api.api
  private known = 'r1'
  private loaded = (): LoadedBoard => ({ doc: structuredClone(this.doc), token: { kind: 'rev', rev: this.rev }, assets: new Map() })
  load = async () => this.loaded()
  boardFile = () => 'Study.board.jsonl'
  isBoard = (id: string) => id === 'a'
  currentRev = () => this.known
  saveView = () => {}
  pruneAssets = async () => {}
  async save(doc: BoardDoc, expected: RevisionToken): Promise<RevisionToken> {
    if (expected.kind !== 'rev' || expected.rev !== this.rev) throw new BoardConflictError()
    this.doc = structuredClone(doc)
    this.known = this.rev = `mine-${++this.saves}`
    return { kind: 'rev', rev: this.rev }
  }
  async reloadExternal(_file?: string, prepare?: (b: LoadedBoard) => Promise<boolean>, expected?: string) {
    this.reads++
    if (this.failing > 0) return this.failing--, null
    const next = this.loaded()
    if ((expected !== undefined && expected !== this.rev) || (prepare && !(await prepare(next)))) return null
    this.known = this.rev
    return next
  }
  /** A save made elsewhere: a card more. */
  elsewhere(id = 'credit') {
    const base = this.rev
    this.doc = { ...structuredClone(this.doc), objects: [...this.doc.objects, text(id)] }
    this.rev = `theirs-${id}`
    return { type: 'board-changed' as const, boardId: 'a', boardFile: 'Study.board.jsonl', base, rev: this.rev }
  }
}

let folder: Folder
let editor: Editor
let restore = () => {}
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const ids = () => canvasOf(editor).objects.map((o) => idOf(o as never))
const card = (id: string) => canvasOf(editor).objects.find((o) => idOf(o as never) === id) as FakeObject
const busy = () => editor.liveView()!.busy

beforeEach(async () => {
  restore = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const host = document.createElement('div')
  document.body.append(host)
  folder = new Folder()
  editor = new Editor(host, folder, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
  await editor.init()
  await pass(3000)
})
afterEach(() => {
  editor.dispose()
  restore()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('takes a save it missed once the link is back, as one Undo step, and saves on over it', async () => {
  folder.elsewhere()
  editor.lookForNewerBoard()
  await pass()
  expect(ids()).toEqual(['keep', 'note', 'credit'])
  expect(folder.saves).toBe(0)
  editor.setTitle('Mine')
  await pass(1500)
  expect(folder.doc).toMatchObject({ title: 'Mine', objects: [{ id: 'keep' }, { id: 'note' }, { id: 'credit' }] })
  editor.undo()
  await pass(1500)
  expect(ids()).toEqual(['keep', 'note'])
  expect(editor.getState().readOnly).toBeNull()
})

it('does nothing when the folder still holds its board: no lock, no Undo step', async () => {
  const locked: boolean[] = []
  editor.subscribe(() => locked.push(editor.getState().syncingExternal))
  editor.lookForNewerBoard()
  await pass(1500)
  expect(folder.reads).toBe(1)
  expect(locked).not.toContain(true)
  expect(editor.getState().canUndo).toBe(false)
  expect(folder.saves).toBe(0)
})

it('waits for a drag to end before it takes what it missed', async () => {
  folder.elsewhere()
  const drag = press(canvasOf(editor), card('keep'))
  editor.lookForNewerBoard()
  await pass()
  expect(folder.reads).toBe(0)
  release(canvasOf(editor), drag)
  await pass()
  expect(ids()).toContain('credit')
})

it('keeps unsaved work and stops saving with the reason, as when it hears of a change then', async () => {
  folder.elsewhere()
  editor.setTitle('Mine')
  editor.lookForNewerBoard()
  await pass(1500)
  expect(editor.getState()).toMatchObject({ title: 'Mine', readOnly: expect.any(String) })
  expect(folder.doc.title).toBe('Study')
})

it('says that it could not look when the read fails, and takes the board at the next look', async () => {
  folder.elsewhere()
  folder.failing = 1
  expect(await editor.lookForNewerBoard()).toBe(false)
  expect(ids()).not.toContain('credit')
  expect(editor.getState()).toMatchObject({ syncingExternal: false, readOnly: null })
  expect(await editor.lookForNewerBoard()).toBe(true)
  expect(ids()).toContain('credit')
})

it('goes on when a picture of the newer board could not be fetched, rather than stopping for good', async () => {
  folder.elsewhere()
  const reload = folder.reloadExternal
  folder.reloadExternal = async () => {
    throw new VaultUnreachableError()
  }
  expect(await editor.lookForNewerBoard()).toBe(false)
  expect(editor.getState().readOnly).toBeNull()
  folder.reloadExternal = reload
  expect(await editor.lookForNewerBoard()).toBe(true)
  expect(ids()).toContain('credit')
})

it('can be edited and saves while it has not managed to look, when nothing was missed', async () => {
  folder.failing = 1
  expect(await editor.lookForNewerBoard()).toBe(false)
  editor.setTitle('Mine')
  expect(await editor.lookForNewerBoard()).toBe(false) // its own change goes first
  await pass(1500)
  expect(folder.doc.title).toBe('Mine')
  expect(await editor.lookForNewerBoard()).toBe(true)
  expect(editor.getState()).toMatchObject({ title: 'Mine', readOnly: null })
})

it('has nothing more to look for once it has stopped saving', async () => {
  folder.elsewhere()
  editor.setTitle('Mine')
  await pass(1500)
  expect(editor.getState().readOnly).not.toBeNull()
  expect(await editor.lookForNewerBoard()).toBe(true)
  expect(folder.reads).toBe(0)
})

const shown = () => JSON.stringify(folder.doc.objects.find((o) => o.id === 'note'))

it('reads its notes again too, so an edit elsewhere on the board does not save their old words', async () => {
  folder.api.put(NOTE, 'High at ten\n')
  folder.elsewhere()
  folder.doc.objects = folder.doc.objects.map((o) => (o.id === 'note' ? { ...o, text: 'High at ten' } : o)) as BoardDoc['objects']
  expect(await editor.lookForNewerBoard()).toBe(true)
  editor.setTitle('Mine')
  await pass(1500)
  expect(folder.doc.title).toBe('Mine')
  expect(shown()).toContain('High at ten')
  expect(folder.api.words(NOTE)).toBe('High at ten\n')
  editor.undo() // no step brings the old words back
  await pass(1500)
  expect(shown()).toContain('High at ten')
  expect(editor.getState().readOnly).toBeNull()
})

it('looks again when a note could not be read, and only once the board is the newest', async () => {
  folder.api.put(NOTE, 'High at ten\n')
  folder.elsewhere()
  const reads = () => folder.api.calls.filter((c) => c.op === 'read').length
  const before = reads()
  folder.failing = 1
  expect(await editor.lookForNewerBoard()).toBe(false)
  expect(reads()).toBe(before)
  const read = folder.notes.read
  folder.notes.read = async () => ({ ok: false, error: 'busy', path: NOTE })
  expect(await editor.lookForNewerBoard()).toBe(false)
  expect(ids()).toContain('credit')
  folder.notes.read = read
  expect(await editor.lookForNewerBoard()).toBe(true)
  await pass(1500)
  expect(shown()).toContain('High at ten')
})

it('keeps words of its own that are still on their way to a note’s file', async () => {
  let release = () => {}
  const save = folder.notes.save
  folder.notes.save = async (...args) => {
    await new Promise<void>((done) => (release = done))
    return save(...args)
  }
  await writeNote('High at ten')
  const looked = editor.lookForNewerBoard()
  await pass()
  release()
  await pass()
  expect(await looked).toBe(false) // it waited for them
  expect(await editor.lookForNewerBoard()).toBe(true)
  await pass(1500)
  expect(folder.api.words(NOTE)).toBe('High at ten\n')
  expect(shown()).toContain('High at ten')
})

/** Types over the note's words and ends the edit, as a person does. */
async function writeNote(words: string) {
  startEditing(editor, card('note'))
  replaceText(editor, words)
  textAdapterOf(editor).editedRoot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await pass(1500) // the board itself is saved by then
}

it('is being edited until the note’s file has the words, then takes the update that came meanwhile', async () => {
  let release = () => {}
  const save = folder.notes.save
  folder.notes.save = async (...args) => {
    await new Promise<void>((done) => (release = done))
    return save(...args)
  }
  const said: Array<boolean | undefined> = []
  editor.subscribe(() => said.push(busy()))
  await writeNote('High at ten')
  expect(folder.saves).toBeGreaterThan(0)
  expect(editor.getState().save.kind).toBe('saved')
  expect(busy()).toBe(true)
  expect(said.at(-1)).toBe(true)

  editor.externalBoardChanged(folder.elsewhere())
  await pass()
  expect(ids()).not.toContain('credit')
  release()
  await pass()
  expect(said.at(-1)).toBe(false)
  expect(ids()).toContain('credit')
  expect(folder.api.words(NOTE)).toBe('High at ten\n')
  expect(editor.getState().readOnly).toBeNull()
})

it('is not being edited for ever by a note that can’t be written, and keeps its words through an update', async () => {
  const save = folder.notes.save
  folder.notes.save = async () => ({ ok: false, error: 'busy', path: NOTE })
  await writeNote('High at ten')
  expect(busy()).toBe(true)
  await pass(10_000)
  expect(busy()).toBe(false)
  editor.externalBoardChanged(folder.elsewhere())
  await pass()
  expect(ids()).toContain('credit')
  folder.notes.save = save
  await pass(3000)
  expect(folder.api.words(NOTE)).toBe('High at ten\n')
})

/** Whether closing the tab now asks first. */
function asksBeforeLeaving() {
  const leaving = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(leaving)
  return leaving.defaultPrevented
}

it('asks before the tab closes until the note’s file has the words, and not otherwise', async () => {
  expect(asksBeforeLeaving()).toBe(false)
  let release = () => {}
  const save = folder.notes.save
  folder.notes.save = async (...args) => {
    await new Promise<void>((done) => (release = done))
    return save(...args)
  }
  await writeNote('High at ten')
  expect(editor.getState().save.kind).toBe('saved')
  expect(asksBeforeLeaving()).toBe(true)
  release()
  await pass()
  expect(folder.api.words(NOTE)).toBe('High at ten\n')
  expect(asksBeforeLeaving()).toBe(false)
})

it('goes on asking about a note it has given up waiting for, until an Undo, and about new words after that', async () => {
  const save = folder.notes.save
  folder.notes.save = async () => ({ ok: false, error: 'busy', path: NOTE })
  await writeNote('High at ten')
  await pass(10_000)
  expect(busy()).toBe(false)
  expect(asksBeforeLeaving()).toBe(true)
  editor.undo()
  await pass(3000)
  expect(asksBeforeLeaving()).toBe(false)
  await writeNote('High at noon')
  expect([busy(), asksBeforeLeaving()]).toEqual([false, true])
  folder.notes.save = save
  await pass(3000)
  expect(folder.api.words(NOTE)).toBe('High at noon\n')
  expect(asksBeforeLeaving()).toBe(false)
})

it('does not ask about a note on a board that has become read-only', async () => {
  folder.notes.save = async () => ({ ok: false, error: 'busy', path: NOTE })
  await writeNote('High at ten')
  await pass(10_000)
  expect(asksBeforeLeaving()).toBe(true)
  folder.elsewhere()
  editor.setTitle('Mine') // refused: the folder has a newer board
  await pass(1500)
  expect(editor.getState().readOnly).not.toBeNull()
  expect(asksBeforeLeaving()).toBe(false)
})

it('writes a note’s words while the read after a break is slow, and doesn’t ask once they are written', async () => {
  const slow = folder.api.holdRead(NOTE)
  const looked = editor.lookForNewerBoard()
  await pass()
  await writeNote('High at ten')
  expect(folder.api.words(NOTE)).toBe('High at ten\n')
  expect(asksBeforeLeaving()).toBe(false)
  slow.resolve({ ok: true, path: NOTE, content: 'High at nine\n', revision: 'r1', size: 13, modifiedAt: 1000 })
  expect(await looked).toBe(true)
  await pass(1500)
  expect(folder.api.words(NOTE)).toBe('High at ten\n')
  expect(shown()).toContain('High at ten')
})
