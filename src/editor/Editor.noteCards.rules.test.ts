/**
 * Rules for several cards of one note on one board (docs/agent-canvas-slice-8-plan.md, rule N3.1 to
 * N3.8): every card of a note carries the same words in every undo step, updated when an edit or
 * word-changing step ends rather than when a file save answers.
 *
 * Driven through the editor's public methods and the test harness (`testing/editing.ts`,
 * `Editor.proposals.testkit.ts`), with a holdable wrapper around `FakeNoteApi.api.save` so "at once"
 * assertions never rely on a save answering.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { LAYOUT_GAP } from '../model/frameLayout.ts'
import type { BoardDoc, FrameRecord, ObjectRecord, StoredAsset, TextRecord } from '../model/types.ts'
import type { NoteApi } from '../persistence/noteApi.ts'
import { Editor } from './Editor.ts'
import { NOTE_SAVE_DELAY_MS } from './noteSync.ts'
import { FakeNoteApi, FakeProposalsApi, VaultSpyStore, buildProposal } from './Editor.proposals.testkit.ts'
import { idOf, textDataOf } from './objects.ts'
import { canvasOf, tick } from './testing/drive.ts'
import { insertText, pressKey, replaceText, selectText, startEditing, textAdapterOf } from './testing/editing.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, deferred, stubTextLayout } from './testing/fakes.ts'
import type { Deferred } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const NOTE = 'Pressing notes.md'
const ASSET: StoredAsset = { id: 'a1', name: 'a1.png', type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer }

// Copied from src/editor/Editor.noteCancel.test.ts (private to that file).
const text = (id: string, words: string, patch: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left: 0,
  top: 0,
  angle: 0,
  text: words,
  fontSize: 20,
  width: 240,
  ...patch,
})

// Copied from src/editor/Editor.noteCancel.test.ts (private to that file).
const key = (k: string) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
const endEdit = (editor: Editor) => textAdapterOf(editor).editedRoot()!.dispatchEvent(key('Escape'))
const flush = () => vi.advanceTimersByTimeAsync(10_000)

interface SaveRequest {
  path: string
  content: string
  baseRevision: string
}

interface HeldSave extends SaveRequest {
  release: () => void
}

/**
 * Wraps `FakeNoteApi.api` so a test can hold back `save` answers on demand (either every save, or
 * only the next one) and inspect every save payload sent.
 */
function wrapNoteApi(notes: FakeNoteApi) {
  let holdAll = false
  let holdRemaining = 0
  const requests: SaveRequest[] = []
  const held: HeldSave[] = []
  let waiter: Deferred<HeldSave> | null = null

  const api: NoteApi = {
    ...notes.api,
    save: async (path, content, baseRevision) => {
      const req: SaveRequest = { path, content, baseRevision }
      requests.push(req)
      const shouldHold = holdAll || holdRemaining > 0
      if (!holdAll && holdRemaining > 0) holdRemaining--
      if (shouldHold) {
        const gate = deferred<void>()
        const entry: HeldSave = { ...req, release: () => gate.resolve() }
        held.push(entry)
        if (waiter) {
          const w = waiter
          waiter = null
          w.resolve(entry)
        }
        await gate.promise
      }
      return notes.api.save(path, content, baseRevision)
    },
  }

  return {
    api,
    requests,
    held,
    holdAllSaves: (on: boolean) => {
      holdAll = on
    },
    holdNextSaves: (count = 1) => {
      holdRemaining += count
    },
    waitForHeldSave: (): Promise<HeldSave> => {
      const first = held[0]
      if (first) return Promise.resolve(first)
      waiter ??= deferred<HeldSave>()
      return waiter.promise
    },
    releaseAll: () => {
      holdAll = false
      holdRemaining = 0
      while (held.length > 0) held.shift()!.release()
    },
  }
}

let host: HTMLDivElement
const editors: Editor[] = []
const releasables: Array<() => void> = []

interface SetupOpts {
  initial?: string
  frames?: FrameRecord[]
  objects?: ObjectRecord[]
  proposals?: FakeProposalsApi
}

async function setup(opts: SetupOpts = {}) {
  const initial = opts.initial ?? 'Start\n'
  const firstWords = initial.trimEnd()
  const notes = new FakeNoteApi({ [NOTE]: initial })
  const saveGate = wrapNoteApi(notes)
  releasables.push(() => saveGate.releaseAll())

  const objects: ObjectRecord[] = opts.objects ?? [
    text('a', firstWords, { left: 40, top: 40, noteFile: NOTE }),
    text('b', firstWords, { left: 400, top: 40, noteFile: NOTE }),
  ]
  const doc: BoardDoc = {
    ...createEmptyDoc(),
    title: 'Notes',
    frames: opts.frames ?? [],
    objects,
    viewport: { zoom: 1, panX: 0, panY: 0 },
  }
  const store = new VaultSpyStore(
    { doc, assets: new Map([['a1', ASSET]]) },
    { notes: saveGate.api, ...(opts.proposals && { proposals: opts.proposals.api }) },
  )
  store.holdLoad = false
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer(), place: 'Studio' })
  editors.push(editor)
  await editor.init()
  await tick()
  await flush() // initial note read (S1)
  // Ignore any setup traffic before the test acts.
  saveGate.requests.length = 0

  const canvas = canvasOf(editor)
  const obj = (id: string) => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`missing object ${id}`)
    return found as FakeObject
  }
  const words = (id: string) => textDataOf(obj(id) as never)?.text ?? ''
  const data = (id: string) => textDataOf(obj(id) as never)!
  const select = (id: string) => {
    canvas.setActiveObject(obj(id))
    editor.getState()
  }
  const editCard = (id: string, nextWords: string) => {
    select(id)
    startEditing(editor, obj(id), 'end')
    replaceText(editor, nextWords)
    endEdit(editor)
  }
  const changeOutside = async (content: string) => {
    notes.put(NOTE, content)
    editor.noteEvent({ type: 'note-changed', path: NOTE, revision: `r${notes.files.get(NOTE)!.rev}`, content, mtimeMs: 0 })
    await tick()
    await tick()
  }

  return { editor, store, notes, saveGate, canvas, obj, words, data, select, editCard, changeOutside, doc }
}

let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  releasables.splice(0).forEach((fn) => fn())
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('rule N3: every card of a note carries the same words in every undo step', () => {
  // Holds N3.1: ending an edit updates the note's other card at once, and Undo/Redo move both straight away.
  it('N3.1: two cards — ending an edit updates B at once; Undo and Redo move both straight away and after saves answer', async () => {
    const env = await setup({ initial: 'First words\n' })

    env.saveGate.holdAllSaves(true)
    env.editCard('a', 'Updated words')
    // Straight away, before any save has answered.
    expect([env.words('a'), env.words('b')]).toEqual(['Updated words', 'Updated words'])

    env.saveGate.releaseAll()
    await flush()
    expect(env.notes.words(NOTE)).toBe('Updated words\n')

    env.saveGate.holdAllSaves(true)
    env.editor.undo()
    // Straight away after Undo, with the save held back.
    expect([env.words('a'), env.words('b')]).toEqual(['First words', 'First words'])

    env.saveGate.releaseAll()
    await flush()
    expect(env.notes.words(NOTE)).toBe('First words\n')
    expect([env.words('a'), env.words('b')]).toEqual(['First words', 'First words'])

    env.saveGate.holdAllSaves(true)
    env.editor.redo()
    // Straight away after Redo, with the save held back.
    expect([env.words('a'), env.words('b')]).toEqual(['Updated words', 'Updated words'])

    env.saveGate.releaseAll()
    await flush()
    expect(env.notes.words(NOTE)).toBe('Updated words\n')
    expect([env.words('a'), env.words('b')]).toEqual(['Updated words', 'Updated words'])
  })

  // Holds N3.1: three cards of one note agree at once on edit, Undo and Redo even with every save held back the whole time.
  it('N3.1: three cards agree at once on edit, Undo and Redo with every save held back the whole time', async () => {
    const env = await setup({
      initial: 'First words\n',
      objects: [
        text('a', 'First words', { left: 40, top: 40, noteFile: NOTE }),
        text('b', 'First words', { left: 320, top: 40, noteFile: NOTE }),
        text('c', 'First words', { left: 600, top: 40, noteFile: NOTE }),
      ],
    })

    env.saveGate.holdAllSaves(true)
    env.editCard('a', 'Three together')
    expect([env.words('a'), env.words('b'), env.words('c')]).toEqual(['Three together', 'Three together', 'Three together'])

    env.editor.undo()
    expect([env.words('a'), env.words('b'), env.words('c')]).toEqual(['First words', 'First words', 'First words'])

    env.editor.redo()
    expect([env.words('a'), env.words('b'), env.words('c')]).toEqual(['Three together', 'Three together', 'Three together'])
  })

  // Holds N3.2: B in a column frame grows and moves cards below it in the same undo step when A's edit ends.
  it('N3.2: B in a column frame and A outside — ending A’s edit grows B and moves the card below in one undo step', async () => {
    const frame: FrameRecord = { id: 'f-col', name: 'Column', left: 40, top: 40, width: 320, height: 300, layout: 'column' }
    const env = await setup({
      initial: 'Short\n',
      frames: [frame],
      objects: [
        text('b', 'Short', { frameId: 'f-col', noteFile: NOTE }),
        text('under', 'Below B', { frameId: 'f-col' }),
        text('a', 'Short', { left: 460, top: 40, noteFile: NOTE }),
      ],
    })

    const bHeightBefore = env.obj('b').height
    const underTopBefore = env.obj('under').top

    env.saveGate.holdAllSaves(true)
    const tall = 'Line one\nLine two\nLine three\nLine four\nLine five'
    env.editCard('a', tall)

    // Straight away (with save held): B grew and `under` moved down to one gap below B.
    expect(env.words('b')).toBe(tall)
    expect(env.obj('b').height).toBeGreaterThan(bHeightBefore)
    expect(Math.round(env.obj('under').top - (env.obj('b').top + env.obj('b').height))).toBe(LAYOUT_GAP)
    expect(env.obj('under').top).toBeGreaterThan(underTopBefore)

    // One Undo restores both words and layout places together.
    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['Short', 'Short'])
    expect(env.obj('b').height).toBe(bHeightBefore)
    expect(env.obj('under').top).toBe(underTopBefore)
    expect(env.editor.getState().canUndo).toBe(false)

    // Redo restores both words and places together.
    env.editor.redo()
    expect([env.words('a'), env.words('b')]).toEqual([tall, tall])
    expect(env.obj('b').height).toBeGreaterThan(bHeightBefore)
    expect(Math.round(env.obj('under').top - (env.obj('b').top + env.obj('b').height))).toBe(LAYOUT_GAP)
  })

  // Holds N3.2: B in a masonry frame grows and pushes the card under it in its column in the same undo step.
  it('N3.2: B in a masonry frame and A outside — ending A’s edit grows B and moves the card under B in its column in one undo step', async () => {
    const frame: FrameRecord = { id: 'f-mas', name: 'Masonry', left: 40, top: 40, width: 420, height: 320, layout: 'masonry', columns: 2 }
    const env = await setup({
      initial: 'Short\n',
      frames: [frame],
      objects: [
        text('b', 'Short', { frameId: 'f-mas', column: 0, noteFile: NOTE }),
        text('side', 'Other column', { frameId: 'f-mas', column: 1 }),
        text('under', 'Under B', { frameId: 'f-mas', column: 0 }),
        text('a', 'Short', { left: 540, top: 40, noteFile: NOTE }),
      ],
    })

    const bHeightBefore = env.obj('b').height
    const underTopBefore = env.obj('under').top
    const sideTopBefore = env.obj('side').top

    env.saveGate.holdAllSaves(true)
    const tall = 'Line one\nLine two\nLine three\nLine four\nLine five'
    env.editCard('a', tall)

    expect(env.words('b')).toBe(tall)
    expect(env.obj('b').height).toBeGreaterThan(bHeightBefore)
    expect(Math.round(env.obj('under').top - (env.obj('b').top + env.obj('b').height))).toBe(LAYOUT_GAP)
    expect(env.obj('under').top).toBeGreaterThan(underTopBefore)
    expect(env.obj('side').top).toBe(sideTopBefore)

    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['Short', 'Short'])
    expect(env.obj('b').height).toBe(bHeightBefore)
    expect(env.obj('under').top).toBe(underTopBefore)
    expect(env.editor.getState().canUndo).toBe(false)
  })

  // Holds N3.3: accepting a proposal that changes a note card's words updates every card of that note in that step.
  it('N3.3: accepting a proposal that changes a note card’s words updates all cards of the note in one undo step', async () => {
    const initial = 'Original note\n'
    const fakeProposals = new FakeProposalsApi()
    const seedObjects: ObjectRecord[] = [
      text('a', 'Original note', { left: 40, top: 40, code: 'N3', noteFile: NOTE }),
      text('b', 'Original note', { left: 400, top: 40, code: 'N4', noteFile: NOTE }),
    ]
    const seedDoc: BoardDoc = { ...createEmptyDoc(), title: 'Notes', objects: seedObjects }
    const draftNotes = new FakeNoteApi({ [NOTE]: initial })
    const prop = buildProposal(seedDoc, [{ kind: 'words', item: 'a', words: 'Proposed words' }], { id: 'p-note-words', notes: draftNotes })
    fakeProposals.proposals = [prop]

    const env = await setup({ initial, objects: seedObjects, proposals: fakeProposals })

    env.saveGate.holdAllSaves(true)
    const decided = await env.editor.acceptProposal(prop.id)
    expect(decided).toEqual({ applied: [1], notApplied: [] })

    // Straight away, while the note save is still held back.
    expect([env.words('a'), env.words('b')]).toEqual(['Proposed words', 'Proposed words'])

    // One Undo takes every card of the note back together straight away.
    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['Original note', 'Original note'])
    expect(env.editor.getState().canUndo).toBe(false)

    // Redo brings them forward together straight away and saves to the file once released.
    env.editor.redo()
    expect([env.words('a'), env.words('b')]).toEqual(['Proposed words', 'Proposed words'])

    env.saveGate.releaseAll()
    await flush()
    expect(env.notes.words(NOTE)).toBe('Proposed words\n')
  })

  // Holds N3.3: whole-box formatting that changes a note's Markdown updates the other card in the same undo step.
  it('N3.3: whole-box heading change on one note card updates the other card in the same undo step', async () => {
    const env = await setup({ initial: 'Plain heading\n' })

    env.saveGate.holdAllSaves(true)
    env.select('a')
    env.editor.setHeading(1)

    expect(env.data('a').headings).toEqual([1])
    expect(env.data('b').headings).toEqual([1])

    env.editor.undo()
    expect(env.data('a').headings).toBeUndefined()
    expect(env.data('b').headings).toBeUndefined()
    expect(env.editor.getState().canUndo).toBe(false)

    env.editor.redo()
    expect(env.data('a').headings).toEqual([1])
    expect(env.data('b').headings).toEqual([1])

    env.saveGate.releaseAll()
    await flush()
    expect(env.notes.words(NOTE)).toBe('# Plain heading\n')
  })

  // Holds N3.4: while A is open and typed into, B keeps the old words even after the pause save writes the file.
  it('N3.4: while A is open and typed into, B keeps the old words even after the pause save; ending A’s edit updates B', async () => {
    const env = await setup({ initial: 'Before typing\n' })

    env.select('a')
    startEditing(env.editor, env.obj('a'), 'end')
    replaceText(env.editor, 'Typed while open')

    // Pause long enough for the note's autosave to write the file.
    await vi.advanceTimersByTimeAsync(NOTE_SAVE_DELAY_MS + 200)
    await tick()

    expect(env.notes.words(NOTE)).toBe('Typed while open\n')
    expect(env.words('a')).toBe('Typed while open')
    expect(env.words('b')).toBe('Before typing')

    // Ending the edit updates B at once, with no further save to wait for.
    env.saveGate.holdAllSaves(true)
    endEdit(env.editor)
    expect(env.words('b')).toBe('Typed while open')

    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['Before typing', 'Before typing'])
  })

  // Holds N3.4 (added by the implementer): a long pause while A stays open writes A's typing once and never B's old words over it.
  it('N3.4: a long pause while A is open writes only A’s typing; B’s old words are never saved over it', async () => {
    const env = await setup({ initial: 'Before typing\n' })

    env.select('a')
    startEditing(env.editor, env.obj('a'), 'end')
    replaceText(env.editor, 'Typed while open')

    // Several save delays pass with A still open.
    await vi.advanceTimersByTimeAsync(NOTE_SAVE_DELAY_MS * 10)
    await tick()

    expect(env.notes.words(NOTE)).toBe('Typed while open\n')
    expect(env.saveGate.requests.map((r) => r.content)).toEqual(['Typed while open\n'])
    expect(env.words('b')).toBe('Before typing')
    expect(textAdapterOf(env.editor).editedTarget()).toBe(env.obj('a'))
  })

  // Holds the first point settled by the tests of N3: a change from outside while A is open reaches B at once.
  it('N3.4, N3.8: a change of the file from outside while A is open reaches B at once, without waiting for A’s edit to end', async () => {
    const env = await setup({ initial: 'First line\n\nSecond line\n' })

    env.select('a')
    startEditing(env.editor, env.obj('a'), 'end')
    await env.changeOutside('First line\n\nSecond line\n\nThird line\n')

    expect(textAdapterOf(env.editor).editedTarget()).toBe(env.obj('a'))
    expect(env.words('a')).toBe('First line\nSecond line\nThird line')
    expect(env.words('b')).toBe('First line\nSecond line\nThird line')
  })

  // Holds N3.5: after saves answer, no undo step has been rewritten — checked straight after Undo without waiting for a save.
  it('N3.5: after saves answer, Undo and Redo step through every saved version on both cards straight away (rewriting every step must fail)', async () => {
    const env = await setup({ initial: 'zero\n' })

    env.editCard('a', 'one')
    await flush()
    expect(env.notes.words(NOTE)).toBe('one\n')

    env.editCard('a', 'two')
    await flush()
    expect(env.notes.words(NOTE)).toBe('two\n')

    // Hold saves so Undo/Redo cannot rely on a save answering to mask a rewritten history step.
    env.saveGate.holdAllSaves(true)

    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['one', 'one'])

    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['zero', 'zero'])

    env.editor.redo()
    expect([env.words('a'), env.words('b')]).toEqual(['one', 'one'])

    env.editor.redo()
    expect([env.words('a'), env.words('b')]).toEqual(['two', 'two'])
  })

  // Holds N3.5: back-to-back edits before the first save answers still keep every undo step consistent on both cards once saves settle.
  it('N3.5: back-to-back edits ("one", then "two") before saves settle still give "one" and "zero" on both cards straight after Undo', async () => {
    const env = await setup({ initial: 'zero\n' })

    env.editCard('a', 'one')
    env.editCard('a', 'two')
    await flush()
    expect(env.notes.words(NOTE)).toBe('two\n')

    env.saveGate.holdAllSaves(true)
    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['one', 'one'])

    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['zero', 'zero'])

    env.editor.redo()
    env.editor.redo()
    expect([env.words('a'), env.words('b')]).toEqual(['two', 'two'])
  })

  // Holds N3.6: going straight from typing in A into B and typing nothing keeps A's words, makes one undo step, and never writes old words.
  it('N3.6: type in A, go straight into B and type nothing, then end B — both and the file keep A’s words, one Undo reverts both, old words never written', async () => {
    const env = await setup({ initial: 'Original words\n' })

    env.select('a')
    startEditing(env.editor, env.obj('a'), 'end')
    replaceText(env.editor, 'Fresh from A')

    // Go straight from editing A into editing B without ending A or waiting for a save.
    env.select('b')
    startEditing(env.editor, env.obj('b'), 'end')

    // B opened holding A's words, not the old ones.
    expect(env.words('b')).toBe('Fresh from A')

    // Type nothing in B and end the edit.
    endEdit(env.editor)
    await flush()

    expect([env.words('a'), env.words('b')]).toEqual(['Fresh from A', 'Fresh from A'])
    expect(env.notes.words(NOTE)).toBe('Fresh from A\n')
    expect(env.saveGate.requests.length).toBeGreaterThan(0)
    expect(env.saveGate.requests.some((r) => r.content === 'Original words\n')).toBe(false)

    // One Undo takes both cards back to before A's edit, straight away.
    env.saveGate.holdAllSaves(true)
    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['Original words', 'Original words'])
    expect(env.editor.getState().canUndo).toBe(false)
  })

  // Holds N3.7: finishing an edit in B while A's save is held leaves B's words on both cards, the file and history, and Undo gives A's words.
  it('N3.7: hold A’s save, end an edit in B while it is held, then let A’s answer through — B’s words win everywhere and Undo gives A’s', async () => {
    const env = await setup({ initial: 'Start\n' })

    env.saveGate.holdNextSaves(1)
    env.editCard('a', 'From A')
    const heldA = await env.saveGate.waitForHeldSave()
    expect(heldA.content).toBe('From A\n')

    // While A's save is still out, edit B to other words and end B's edit.
    env.editCard('b', 'From B')
    expect([env.words('a'), env.words('b')]).toEqual(['From B', 'From B'])

    // Let A's save answer through and let all saves settle.
    heldA.release()
    await flush()

    expect([env.words('a'), env.words('b')]).toEqual(['From B', 'From B'])
    expect(env.notes.words(NOTE)).toBe('From B\n')

    // History holds Start -> From A -> From B on both cards, checked straight away.
    env.saveGate.holdAllSaves(true)
    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['From A', 'From A'])

    env.editor.undo()
    expect([env.words('a'), env.words('b')]).toEqual(['Start', 'Start'])

    env.editor.redo()
    expect([env.words('a'), env.words('b')]).toEqual(['From A', 'From A'])

    env.editor.redo()
    expect([env.words('a'), env.words('b')]).toEqual(['From B', 'From B'])
  })

  // Holds N3.8: an outside file change with no edit open updates both cards and every kept scene.
  it('N3.8: outside file change with no edit open updates both cards and survives Undo of an earlier step', async () => {
    const env = await setup({
      initial: 'Before outside\n',
      objects: [
        text('a', 'Before outside', { left: 40, top: 40, noteFile: NOTE }),
        text('b', 'Before outside', { left: 320, top: 40, noteFile: NOTE }),
        text('loose', 'Loose card', { left: 600, top: 40 }),
      ],
    })

    // One unrelated undo step first.
    env.select('loose')
    env.editor.deleteSelection()
    await flush()

    await env.changeOutside('Written outside\n')
    expect([env.words('a'), env.words('b')]).toEqual(['Written outside', 'Written outside'])

    // Undo restores the loose card and keeps the outside words on both note cards.
    env.editor.undo()
    await flush()
    expect([env.words('a'), env.words('b')]).toEqual(['Written outside', 'Written outside'])
    expect(env.notes.words(NOTE)).toBe('Written outside\n')
    expect(env.saveGate.requests).toEqual([])
  })

  // Holds N3.8: an outside file change while A is open merges into A, and when A's edit ends both cards hold the same merged words.
  it('N3.8: outside file change while A is open merges into A, and when A’s edit ends both cards hold the same words', async () => {
    const env = await setup({ initial: 'First line\n\nSecond line\n' })

    env.select('a')
    startEditing(env.editor, env.obj('a'), 'end')
    // Type at the end of the first line.
    selectText(env.editor, 'First line'.length)
    insertText(env.editor, ' mine')
    await vi.advanceTimersByTimeAsync(NOTE_SAVE_DELAY_MS + 200)
    await tick()
    expect(env.notes.words(NOTE)).toBe('First line mine\n\nSecond line\n')

    // Outside editor appends a third line while A is still open.
    await env.changeOutside('First line mine\n\nSecond line\n\nThird line\n')
    expect(textAdapterOf(env.editor).editedTarget()).toBe(env.obj('a'))
    expect(env.words('a')).toContain('First line mine')
    expect(env.words('a')).toContain('Third line')

    // Type more in A, confirm in-edit Undo takes back the typing and keeps the outside line, then end A's edit.
    selectText(env.editor, 'First line mine'.length)
    insertText(env.editor, ' more')
    expect(env.words('a')).toBe('First line mine more\nSecond line\nThird line')
    env.editor.undo() // in-edit undo: removes the typing, keeps the outside line
    expect(env.words('a')).toBe('First line\nSecond line\nThird line')
    insertText(env.editor, ' again')

    endEdit(env.editor)
    await flush()
    expect(env.words('a')).toBe('First line again\nSecond line\nThird line')
    expect(env.words('b')).toBe(env.words('a'))
    expect(env.notes.words(NOTE)).toBe('First line again\n\nSecond line\n\nThird line\n')
  })

  // Holds N3 (unchanged edit): ending an edit with words unchanged makes no undo step, changes no card, and writes nothing.
  it('N3 (unchanged edit): opening A and leaving with words unchanged makes no undo step and saves nothing', async () => {
    const env = await setup({ initial: 'Steady words\n' })
    const savesBefore = env.store.saves.length

    // Open and leave without typing.
    env.select('a')
    startEditing(env.editor, env.obj('a'), 'end')
    endEdit(env.editor)
    await flush()

    expect(env.editor.getState().canUndo).toBe(false)
    expect([env.words('a'), env.words('b')]).toEqual(['Steady words', 'Steady words'])
    expect(env.saveGate.requests).toEqual([])
    expect(env.store.saves.length).toBe(savesBefore)

    // Open, type a character, delete it back to the original words, and leave.
    env.select('a')
    startEditing(env.editor, env.obj('a'), 'end')
    insertText(env.editor, 'x')
    pressKey(env.editor, 'Backspace')
    endEdit(env.editor)
    await flush()

    expect(env.editor.getState().canUndo).toBe(false)
    expect([env.words('a'), env.words('b')]).toEqual(['Steady words', 'Steady words'])
    expect(env.saveGate.requests).toEqual([])
  })
})
