import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, FrameRecord, ObjectRecord, TextRecord } from '../model/types.ts'
import { BOARD_CLIPBOARD_TYPE, encodeBoardClipboard } from './boardClipboard.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, dragBy, press, release, tick } from './testing/drive.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'
import { editSession, startEditing } from './testing/editing.ts'
import { keyEvent } from './testing/textHarness.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

/** Links to frames on the board (rules L7 to L12, L15, L16) on the fake canvas. The panel, the picker and what is drawn are proven in e2e/links.spec.ts. */

const F = (id: string, left: number, top: number, name: string): FrameRecord => ({ id, name, left, top, width: 400, height: 300 })
const txt = (id: string, left: number, top: number, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id, left, top, angle: 0, text, fontSize: 20, width: 300, ...patch })

const FRAMES = [F('L', 0, 0, 'LOONA [X X]'), F('U', 2000, 0, 'UNFORGIVEN')]
const NOTES = '리뷰 track-by-track notes'
const OBJECTS: ObjectRecord[] = [
  txt('r', 20, 20, NOTES, { frameId: 'L' }),
  txt('c', 20, 400, 'Side A\nSide B', { spans: [{ start: 0, end: 6, link: 'L' }, { start: 7, end: 13, link: 'U' }] }),
]

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function board(frames = FRAMES, objects = OBJECTS, opts: { editable?: Set<'blocks' | 'height' | 'surface'> } = {}) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Links', frames, objects }
  const store = new SpyStore({ doc, assets: new Map() })
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer(), ...(opts.editable && { editableRichFields: opts.editable }) })
  editors.push(editor)
  store.holdLoad = false
  await editor.init()
  const canvas = canvasOf(editor)
  const obj = (id: string): FakeObject => canvas.objects.find((o) => idOf(o as never) === id)!
  const doc_ = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
  const rec = (id: string) => doc_().objects.find((o) => o.id === id) as TextRecord
  const select = (id: string) => canvas.setActiveObject(obj(id))
  return { editor, store, canvas, obj, doc: doc_, rec, select }
}

let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  host.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, toJSON: () => ({}) })
  document.body.appendChild(host)
})
afterEach(() => {
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('linking a card that is not being edited (L7, L8, L9)', () => {
  it('links every character of the card, as one board undo step; Remove link takes every link off', async () => {
    const b = await board()
    b.select('r')
    expect(b.editor.getState().selection?.textLinks).toEqual({ links: [], canLink: true })
    b.editor.setTextLink('U')
    expect(b.rec('r').spans).toEqual([{ start: 0, end: NOTES.length, link: 'U' }])
    expect(b.editor.getState().selection?.textLinks).toEqual({ links: ['U'], canLink: true })
    b.editor.undo()
    expect(b.rec('r').spans).toBeUndefined()
    expect(b.editor.getState().canUndo).toBe(false)
    b.select('c')
    expect(b.editor.getState().selection?.textLinks).toEqual({ links: ['L', 'U'], canLink: true })
    b.editor.removeTextLink()
    expect(b.rec('c').spans).toBeUndefined()
    await flush()
    expect(b.store.saves.at(-1)?.doc.objects.find((o) => o.id === 'c')).not.toHaveProperty('spans')
  })

  it('does nothing for a frame that is not on the board, a locked card, a read-only board or mid-gesture', async () => {
    const b = await board(FRAMES, [OBJECTS[0]!, { ...(OBJECTS[1] as TextRecord), locked: true }])
    b.select('r')
    b.editor.setTextLink('nowhere')
    expect(b.rec('r').spans).toBeUndefined()
    b.editor.selectLayer('c')
    b.editor.removeTextLink()
    b.editor.setTextLink('L')
    expect(b.rec('c').spans).toEqual((OBJECTS[1] as TextRecord).spans)
    b.select('r')
    const t = press(b.canvas, b.obj('r'))
    b.editor.setTextLink('L')
    release(b.canvas, t)
    await tick()
    expect(b.rec('r').spans).toBeUndefined()
    expect(b.editor.getState().canUndo).toBe(false)
  })
})

describe('linking while editing (L7, L9)', () => {
  it('links the range as a change of the edit, saved as it happens; the edit stays open and is one board step when it ends', async () => {
    const b = await board()
    b.select('r')
    startEditing(b.editor, b.obj('r'))
    const s = editSession(b.editor)
    s.select(3, NOTES.length)
    b.editor.setTextLink('U')
    expect(b.editor.getState().editingText).toBe(true)
    expect(s.selection()).toMatchObject({ from: 3, to: NOTES.length })
    expect(b.editor.getState().selection?.textLinks).toEqual({ links: ['U'], canLink: true })
    await flush()
    expect(b.store.saves.at(-1)?.doc.objects.find((o) => o.id === 'r')).toMatchObject({ spans: [{ start: 3, end: NOTES.length, link: 'U' }] })
    b.editor.setTool('select') // leaves the edit
    expect(b.editor.getState().editingText).toBe(false)
    b.editor.undo()
    expect(b.rec('r').spans).toBeUndefined()
  })
})

describe('frames and links (L10, L11, L12)', () => {
  it('deleting a frame takes every link to it off every text in the same undo step; Undo brings both back', async () => {
    const b = await board()
    b.select('U')
    b.editor.deleteSelection()
    expect(b.doc().frames.map((f) => f.id)).toEqual(['L'])
    expect(b.rec('c').spans).toEqual([{ start: 0, end: 6, link: 'L' }])
    b.editor.undo()
    expect(b.doc().frames.map((f) => f.id)).toEqual(['L', 'U'])
    expect(b.rec('c').spans).toEqual((OBJECTS[1] as TextRecord).spans)
    expect(b.editor.getState().canUndo).toBe(false)
    b.editor.redo()
    expect(b.rec('c').spans).toEqual([{ start: 0, end: 6, link: 'L' }])
  })

  it('cutting a frame does the same', async () => {
    const b = await board()
    b.select('L')
    const data = new Map<string, string>()
    const e = new Event('cut', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'clipboardData', { value: { setData: (t: string, v: string) => data.set(t, v), getData: (t: string) => data.get(t) ?? '', clearData: () => data.clear() } })
    document.body.dispatchEvent(e)
    expect(b.doc().frames.map((f) => f.id)).toEqual(['U'])
    expect(b.rec('c').spans).toEqual([{ start: 7, end: 13, link: 'U' }])
  })

  it('renaming a frame changes nothing stored in a text', async () => {
    const b = await board()
    const before = b.doc().objects
    b.select('U')
    b.editor.renameFrame('UNFORGIVEN (2023)')
    expect(b.doc().objects).toEqual(before)
  })

  it('Duplicate keeps the links’ frame ids; a paste drops links to frames that are not on the board', async () => {
    const b = await board()
    b.select('c')
    b.editor.duplicateSelection()
    expect(b.doc().objects.at(-1)).toMatchObject({ spans: (OBJECTS[1] as TextRecord).spans })
    const payload = encodeBoardClipboard({ frames: [], objects: [txt('p', 0, 0, 'ab', { spans: [{ start: 0, end: 1, link: 'U' }, { start: 1, end: 2, link: 'gone' }] })] }, ['p'])
    const e = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'clipboardData', { value: { getData: (t: string) => (t === BOARD_CLIPBOARD_TYPE ? payload : '') } })
    document.body.dispatchEvent(e)
    expect(b.doc().objects.at(-1)).toMatchObject({ text: 'ab', spans: [{ start: 0, end: 1, link: 'U' }] })
  })
})

describe('following a link from the panel (L16)', () => {
  it('jumps to the frame with the shared return point; a text being edited is left first, keeping what was typed', async () => {
    const b = await board()
    b.select('c')
    startEditing(b.editor, b.obj('c'))
    editSession(b.editor).select(13)
    editSession(b.editor).dispatch(editSession(b.editor).state.tr.insertText('!'))
    const start = b.editor.getViewport()
    expect(b.editor.followLink('U')).toBe(true)
    expect(b.editor.getState().editingText).toBe(false)
    expect(b.rec('c').text).toBe('Side A\nSide B!')
    expect(b.editor.getViewport()).not.toEqual(start)
    expect(b.editor.getState().jumpReturns).toBe(true)
    expect(b.editor.returnFromJump()).toBe(true)
    expect(b.editor.getViewport()).toEqual(start)
  })

  it('works for a locked card selected from the layer list; does nothing mid-gesture or for a frame that is gone', async () => {
    const b = await board(FRAMES, [OBJECTS[0]!, { ...(OBJECTS[1] as TextRecord), locked: true }])
    b.editor.selectLayer('c')
    expect(b.editor.getState().selection?.textLinks?.links).toEqual(['L', 'U'])
    expect(b.editor.followLink('U')).toBe(true)
    b.editor.returnFromJump()
    const start = b.editor.getViewport()
    b.select('r')
    const t = press(b.canvas, b.obj('r'))
    expect(b.editor.followLink('U')).toBe(false)
    release(b.canvas, t)
    await tick()
    expect(b.editor.followLink('nowhere')).toBe(false)
    expect(b.editor.getViewport()).toEqual(start)
  })
})

describe('Ctrl/Cmd+K (L15)', () => {
  it('opens the picker for one unlocked selected text, and from the edited text when Link to frame… applies; claimed either way', async () => {
    const b = await board(FRAMES, [...OBJECTS, txt('k', 20, 800, 'locked', { locked: true })])
    const open = vi.fn()
    b.editor.setLinkPicker(open)
    const key = (init: KeyboardEventInit = {}) => {
      const e = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true, ...init })
      window.dispatchEvent(e)
      return e.defaultPrevented
    }
    b.select('r')
    expect(key()).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
    expect(key({ repeat: true })).toBe(true)
    expect(key({ shiftKey: true })).toBe(false)
    expect(open).toHaveBeenCalledTimes(1)
    b.editor.selectLayer('k')
    expect(key()).toBe(true) // claimed, and nothing opens
    expect(open).toHaveBeenCalledTimes(1)

    b.select('r')
    startEditing(b.editor, b.obj('r'))
    const s = editSession(b.editor)
    s.select(2) // a caret outside any link: Link to frame… does not apply
    expect(s.handleKeyDown(keyEvent(s, 'k', { ctrlKey: true }))).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
    s.select(0, 2)
    expect(s.handleKeyDown(keyEvent(s, 'k', { ctrlKey: true }))).toBe(true)
    expect(open).toHaveBeenCalledTimes(2)
    expect(s.handleKeyDown(keyEvent(s, 'k', { ctrlKey: true, altKey: true }))).toBe(false)
  })
})

describe('following by Ctrl/Cmd+click (K1, K4, K5; the hit test itself only in the browser)', () => {
  /** A primary press on `id` and its release with `init` (Fabric's release event), the hit test answering `link`. */
  async function click(b: Awaited<ReturnType<typeof board>>, id: string, init: MouseEventInit, opts: { link?: string | null; move?: boolean } = {}) {
    ;(b.editor as unknown as { text: { linkAt: () => string | null } }).text.linkAt = () => opts.link === undefined ? 'U' : opts.link
    const target = b.obj(id)
    if (id !== 'k') b.canvas.setActiveObject(target) // (Fabric selects on the press; the fake does not, and never a locked card)
    const transform = press(b.canvas, target)
    if (opts.move) dragBy(b.canvas, transform, 5, 0)
    if (transform.actionPerformed) b.canvas.fire('object:modified', { e: new MouseEvent('mouseup'), target, transform, action: 'drag' })
    // Released over the card itself (the fake takes clientX/clientY as scene coordinates): a follow needs the card to be the front-most thing there.
    const [, , , , x = 0, y = 0] = (target as unknown as { calcTransformMatrix(): number[] }).calcTransformMatrix()
    b.canvas.fire('mouse:up', { e: new MouseEvent('mouseup', { button: 0, clientX: x, clientY: y, ...init }), isClick: !transform.actionPerformed, target, transform })
    b.canvas._currentTransform = null
    await tick()
    await tick()
  }

  it('a Ctrl or Cmd click on linked words jumps, selects the card and records nothing; with Shift or Alt, without the key or off the words it is an ordinary click', async () => {
    const b = await board()
    const start = b.editor.getViewport()
    await click(b, 'c', { ctrlKey: true, shiftKey: true })
    await click(b, 'c', { ctrlKey: true, altKey: true })
    await click(b, 'c', { ctrlKey: true }, { link: null })
    expect(b.editor.getViewport()).toEqual(start)
    await click(b, 'c', { metaKey: true })
    expect(b.editor.getViewport()).not.toEqual(start)
    expect(b.editor.getState().jumpReturns).toBe(true)
    expect(b.canvas.getActiveObject()).toBe(b.obj('c'))
    expect(b.editor.getState().canUndo).toBe(false)
    expect(b.editor.getState().editingText).toBe(false) // a click on the selected card that follows starts no edit
  })

  it('a Ctrl press that moves is a drag and follows nothing', async () => {
    const b = await board()
    const start = b.editor.getViewport()
    await click(b, 'c', { ctrlKey: true }, { move: true })
    expect(b.editor.getViewport()).toEqual(start)
    expect(b.editor.getState().canUndo).toBe(true)
  })

  it('follows nothing with the Hand or Text tool, while cropping, on a read-only board or through a locked card', async () => {
    const b = await board(FRAMES, [...OBJECTS, txt('k', 800, 20, 'locked', { locked: true, spans: [{ start: 0, end: 6, link: 'U' }] })])
    const start = b.editor.getViewport()
    b.editor.setTool('text')
    await click(b, 'c', { ctrlKey: true })
    b.editor.setTool('select')
    await click(b, 'k', { ctrlKey: true })
    expect(b.editor.getViewport()).toEqual(start)
    // (A read-only board shows nothing that a press could reach; the guard itself:)
    const ro = await board(FRAMES, [OBJECTS[1]!, txt('p', 0, 0, 'Paper', { surface: 'card' })], { editable: new Set(['blocks', 'height']) })
    expect((ro.editor as unknown as { followsLinkClick: (o: unknown) => boolean }).followsLinkClick({ e: new MouseEvent('mouseup', { ctrlKey: true }), isClick: true })).toBe(false)
  })

  it('follows nothing through something locked lying over the words; unlocked text beside it still follows', async () => {
    // A locked text whose box covers the middle of the contents card: the press goes through it to the card, the link is hidden.
    const b = await board(FRAMES, [...OBJECTS, txt('lid', 0, 380, 'Locked cover over the contents', { locked: true, width: 400, height: 200 })])
    const start = b.editor.getViewport()
    await click(b, 'c', { ctrlKey: true })
    expect(b.editor.getViewport()).toEqual(start)
    expect(b.canvas.getActiveObject()).toBe(b.obj('c')) // the click itself went through
    await click(b, 'r', { ctrlKey: true })
    expect(b.editor.getViewport()).not.toEqual(start)
  })

  it('the double-click a follow begins does nothing: its second press and its dblclick are swallowed; the next press is ordinary', async () => {
    const b = await board()
    await click(b, 'c', { ctrlKey: true })
    const second = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 })
    host.dispatchEvent(second)
    expect(second.defaultPrevented).toBe(true)
    const dbl = new MouseEvent('dblclick', { bubbles: true, cancelable: true })
    host.dispatchEvent(dbl)
    expect(dbl.defaultPrevented).toBe(true)
    const next = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 })
    host.dispatchEvent(next)
    expect(next.defaultPrevented).toBe(false)
  })

  it('Ctrl/Cmd+click on a saved web link on an idle card opens it in a new tab with noopener,noreferrer', async () => {
    const webCard = txt('w', 20, 600, 'Visit site', {
      blocks: [{ type: 'paragraph', content: [{ text: 'Visit site', url: 'https://example.com/notes' }] }],
    })
    const b = await board(FRAMES, [...OBJECTS, webCard])
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const textAdapter = (b.editor as unknown as { text: { linkAt: () => string | null; webLinkAt: () => string | null } }).text
    textAdapter.linkAt = () => null
    textAdapter.webLinkAt = () => 'https://example.com/notes'

    const target = b.obj('w')
    b.canvas.setActiveObject(target)
    const transform = press(b.canvas, target)
    const [, , , , x = 0, y = 0] = (target as unknown as { calcTransformMatrix(): number[] }).calcTransformMatrix()
    b.canvas.fire('mouse:up', { e: new MouseEvent('mouseup', { button: 0, clientX: x, clientY: y, ctrlKey: true }), isClick: true, target, transform })
    b.canvas._currentTransform = null
    await tick()
    await tick()

    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).toHaveBeenCalledWith('https://example.com/notes', '_blank', 'noopener,noreferrer')
    expect(b.editor.getState().editingText).toBe(false)

    // Dragging or holding Shift does not open the web link.
    const t2 = press(b.canvas, target)
    dragBy(b.canvas, t2, 10, 0)
    b.canvas.fire('mouse:up', { e: new MouseEvent('mouseup', { button: 0, clientX: x + 10, clientY: y, ctrlKey: true }), isClick: false, target, transform: t2 })
    b.canvas._currentTransform = null
    await tick()
    expect(openSpy).toHaveBeenCalledTimes(1)
    openSpy.mockRestore()
  })
})
