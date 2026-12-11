/**
 * Cancelling a gesture undoes the gesture alone (review of note cards, 2026-12-11): a note changed
 * outside Yuriful while a drag, scale or crop is open keeps its new words when the gesture is put back,
 * as it does through Undo and Redo (noteSync S4). Before the fix, Esc put back the words the card had
 * when the press began, and the next saved change wrote them over the file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, Scene, StoredAsset, TextRecord } from '../model/types.ts'
import { Editor } from './Editor.ts'
import { FakeNoteApi, VaultSpyStore } from './Editor.proposals.testkit.ts'
import { idOf, textDataOf } from './objects.ts'
import { canvasOf, dragBy, press, release, scaleBy, tick } from './testing/drive.ts'
import { replaceText, startEditing, textAdapterOf } from './testing/editing.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const NOTE = 'Pressing notes.md'
const OUTSIDE = 'Short\n\nAn outside paragraph\n'

const asset: StoredAsset = { id: 'a1', name: 'a1.png', type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer }
const text = (id: string, words: string, patch: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id, left: 0, top: 0, angle: 0, text: words, fontSize: 20, width: 240, ...patch })

const doc = (extra: TextRecord[] = []): BoardDoc => ({
  ...createEmptyDoc(),
  title: 'Notes',
  objects: [
    text('note', 'Short', { left: 40, top: 40, noteFile: NOTE }),
    text('loose', 'A loose card', { left: 400, top: 40 }),
    { type: 'image', id: 'img-1', left: 40, top: 300, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1 },
    ...extra,
  ],
})

const key = (k: string) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
/** Esc in the edited text, as a person ends an edit. */
const endEdit = (editor: Editor) => textAdapterOf(editor).editedRoot()!.dispatchEvent(key('Escape'))

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function setup(extra: TextRecord[] = []) {
  const notes = new FakeNoteApi({ [NOTE]: 'Short\n' })
  const store = new VaultSpyStore({ doc: doc(extra), assets: new Map([['a1', asset]]) }, { notes: notes.api })
  store.holdLoad = false
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  await editor.init()
  await tick()
  await flush() // the note is read once (S1)
  const canvas = canvasOf(editor)
  const obj = (id: string) => canvas.objects.find((o) => idOf(o as never) === id) as FakeObject
  const words = (id: string) => textDataOf(obj(id) as never)?.text ?? ''
  const inner = editor as unknown as { getDoc(): BoardDoc; history: { current: Scene }; enterReadOnly(message: string): void; startCrop(): void; cancelCrop(): void }
  const savedNote = () => store.saves.at(-1)?.doc.objects.find((o) => o.id === 'note') as TextRecord | undefined
  /** The file is changed outside Yuriful and the live link tells the tab. */
  const changeOutside = async (content = OUTSIDE) => {
    notes.put(NOTE, content)
    editor.noteEvent({ type: 'note-changed', path: NOTE, revision: `r${notes.files.get(NOTE)!.rev}`, content, mtimeMs: 0 })
    await tick()
    await tick()
  }
  /** An ordinary saved change elsewhere: the loose card is deleted. */
  const laterChange = async () => {
    canvas.setActiveObject(obj('loose'))
    editor.getState()
    editor.deleteSelection()
    await flush()
  }
  return { editor, store, notes, canvas, obj, words, inner, savedNote, changeOutside, laterChange }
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
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('a note changed outside during a gesture keeps its new words when the gesture is cancelled', () => {
  it('Esc on a drag of another card: the drag goes back, the note keeps its file’s words, and a later change never writes the old ones', async () => {
    const env = await setup()
    expect(env.words('note')).toBe('Short')
    const t = press(env.canvas, env.obj('loose'))
    dragBy(env.canvas, t, 80, 40)
    await env.changeOutside()
    expect(env.words('note')).toContain('An outside paragraph')

    env.editor.handleKeyDown(key('Escape'))
    release(env.canvas, t)
    await tick()
    expect(env.obj('loose')).toMatchObject({ left: 400, top: 40 }) // the drag alone is undone
    expect(env.words('note')).toContain('An outside paragraph')
    expect(env.editor.getState().canUndo).toBe(false)

    await env.laterChange()
    expect(env.notes.words(NOTE)).toBe(OUTSIDE)
    expect(env.notes.calls.filter((c) => c.op === 'save')).toEqual([])
    expect(env.savedNote()?.text).toContain('An outside paragraph')
  })

  it('a window blur during a scale of the note card itself: its size goes back, its words stay the file’s', async () => {
    const env = await setup()
    const before = { left: env.obj('note').left, top: env.obj('note').top, scaleX: env.obj('note').scaleX, scaleY: env.obj('note').scaleY }
    const t = press(env.canvas, env.obj('note'), { action: 'scale', corner: 'br' })
    scaleBy(env.canvas, t, 2)
    await env.changeOutside()
    window.dispatchEvent(new Event('blur'))
    release(env.canvas, t)
    await tick()
    expect(env.obj('note')).toMatchObject(before)
    expect((textDataOf(env.obj('note') as never) as TextRecord).fontSize).toBe(20)
    expect(env.words('note')).toContain('An outside paragraph')

    await env.laterChange()
    expect(env.notes.words(NOTE)).toBe(OUTSIDE)
    expect(env.notes.calls.filter((c) => c.op === 'save')).toEqual([])
  })

  it('the board going read-only during a drag: the note keeps its file’s words', async () => {
    const env = await setup()
    const t = press(env.canvas, env.obj('loose'))
    dragBy(env.canvas, t, 80, 40)
    await env.changeOutside()
    env.inner.enterReadOnly('Read-only for the test')
    release(env.canvas, t)
    await tick()
    expect(env.obj('loose')).toMatchObject({ left: 400, top: 40 })
    expect(env.words('note')).toContain('An outside paragraph')
    await flush()
    expect(env.notes.words(NOTE)).toBe(OUTSIDE)
  })

  it('a save while the drag is held stores the note’s new words as the card’s last known ones (rule 69)', async () => {
    const env = await setup()
    const t = press(env.canvas, env.obj('loose'))
    dragBy(env.canvas, t, 80, 40)
    await env.changeOutside()
    await flush()
    expect(env.savedNote()?.text).toContain('An outside paragraph')
    expect(env.store.saves.at(-1)?.doc.objects.find((o) => o.id === 'loose')).toMatchObject({ left: 400, top: 40 }) // not the half-dragged place
    env.editor.handleKeyDown(key('Escape'))
    release(env.canvas, t)
    await tick()
  })

  it('a note renamed outside during a drag: Esc keeps the card on the new name', async () => {
    const env = await setup()
    const t = press(env.canvas, env.obj('loose'))
    dragBy(env.canvas, t, 80, 40)
    env.editor.noteEvent({ type: 'note-renamed', from: NOTE, to: 'Renamed.md', updatedBoards: [] })
    await tick()
    await tick()
    expect(textDataOf(env.obj('note') as never)?.noteFile).toBe('Renamed.md')
    env.editor.handleKeyDown(key('Escape'))
    release(env.canvas, t)
    await tick()
    expect(textDataOf(env.obj('note') as never)?.noteFile).toBe('Renamed.md')
  })

  it('an open crop: a save stores the note’s new words, and Cancel keeps them', async () => {
    const env = await setup()
    env.canvas.setActiveObject(env.obj('img-1'))
    env.editor.getState()
    env.inner.startCrop()
    expect(env.editor.getState().cropping).toBe(true)
    await env.changeOutside()
    await flush()
    expect(env.savedNote()?.text).toContain('An outside paragraph')
    env.inner.cancelCrop()
    expect(env.words('note')).toContain('An outside paragraph')
    await env.laterChange()
    expect(env.notes.words(NOTE)).toBe(OUTSIDE)
    expect(env.notes.calls.filter((c) => c.op === 'save')).toEqual([])
  })

  it('Undo after the cancelled drag still keeps the new words (the history took them as before)', async () => {
    const env = await setup()
    const t = press(env.canvas, env.obj('loose'))
    dragBy(env.canvas, t, 80, 40)
    await env.changeOutside()
    env.editor.handleKeyDown(key('Escape'))
    release(env.canvas, t)
    await tick()
    await env.laterChange()
    env.editor.undo()
    await flush()
    expect(env.obj('loose')).toBeDefined()
    expect(env.words('note')).toContain('An outside paragraph')
    expect(env.notes.words(NOTE)).toBe(OUTSIDE)
    expect(env.notes.calls.filter((c) => c.op === 'save')).toEqual([]) // never written over, not even for a moment
  })
})

/** Two cards of one note: one card's edit reaches the other in the step it makes (N3.1), which every kept scene then holds. */
describe('an edit of one card of a note reaches its other cards in the kept scenes', () => {
  const twin = () => text('twin', 'Short', { left: 400, top: 200, noteFile: NOTE })
  const sceneWords = (scene: Scene, id: string) => (scene.objects.find((o) => o.id === id) as TextRecord | undefined)?.text
  /** Card `note` is typed into, the edit ends, and its save answers. */
  const editAndSave = async (env: Awaited<ReturnType<typeof setup>>) => {
    env.canvas.setActiveObject(env.obj('note'))
    env.editor.getState()
    startEditing(env.editor, env.obj('note'), 'end')
    replaceText(env.editor, 'Typed words')
    endEdit(env.editor) // one step
    await flush()
    expect(env.notes.words(NOTE)).toBe('Typed words\n')
    expect(env.words('note')).toBe('Typed words')
    expect(env.words('twin')).toBe('Typed words')
  }

  it('the step the edit made carries the saved words on the other card; Undo takes both back, Redo brings both forward', async () => {
    const env = await setup([twin()])
    await editAndSave(env)
    expect(sceneWords(env.inner.history.current, 'twin')).toBe('Typed words')

    env.editor.undo()
    await flush()
    expect([env.words('note'), env.words('twin')]).toEqual(['Short', 'Short'])
    expect(env.notes.words(NOTE)).toBe('Short\n')

    env.editor.redo()
    await flush()
    expect([env.words('note'), env.words('twin')]).toEqual(['Typed words', 'Typed words'])
    expect(env.notes.words(NOTE)).toBe('Typed words\n')
  })

  it('Esc on a later drag keeps both cards and the file on the saved words', async () => {
    const env = await setup([twin()])
    await editAndSave(env)
    const t = press(env.canvas, env.obj('loose'))
    dragBy(env.canvas, t, 80, 40)
    env.editor.handleKeyDown(key('Escape'))
    release(env.canvas, t)
    await tick()
    await flush()
    expect([env.words('note'), env.words('twin')]).toEqual(['Typed words', 'Typed words'])
    expect(env.notes.words(NOTE)).toBe('Typed words\n')
  })

  it('a save that answers while a drag is held reaches the scene the drag began from', async () => {
    const env = await setup([twin()])
    env.canvas.setActiveObject(env.obj('note'))
    env.editor.getState()
    startEditing(env.editor, env.obj('note'), 'end')
    replaceText(env.editor, 'Typed words')
    endEdit(env.editor)
    // The save is out when the drag begins, and answers while it is held.
    const t = press(env.canvas, env.obj('loose'))
    dragBy(env.canvas, t, 80, 40)
    await flush()
    expect(env.notes.words(NOTE)).toBe('Typed words\n')
    env.editor.handleKeyDown(key('Escape'))
    release(env.canvas, t)
    await tick()
    await flush()
    expect([env.words('note'), env.words('twin')]).toEqual(['Typed words', 'Typed words'])
    expect(env.notes.words(NOTE)).toBe('Typed words\n')
  })
})
