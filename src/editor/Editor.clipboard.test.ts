import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BlockNode, BoardDoc, FrameRecord, ImageRecord, ObjectRecord, StoredAsset, TextRecord } from '../model/types.ts'
import { resolveShortcut } from '../input/shortcuts.ts'
import { BOARD_CLIPBOARD_TYPE, decodeBoardClipboard, encodeBoardClipboard } from './boardClipboard.ts'
import { BARE_NEW_TEXT_KEY, Editor, MAX_EXTERNAL_PASTE_CHARS, MAX_EXTERNAL_PASTE_LINES } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, press, release, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'
import { editSession, insertText, startEditing } from './testing/editing.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

/**
 * Copy, cut and paste of board objects outside a text edit (rules C1 to C12), on the fake canvas.
 * The real clipboard, real keys and real geometry (rotation, card heights) are proven in the browser
 * (e2e/clipboard.spec.ts).
 */

const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
const F = (id: string, left: number, top: number, name: string, width = 400, height = 300): FrameRecord => ({ id, name, left, top, width, height })
const img = (id: string, left: number, top: number, patch: Partial<ImageRecord> = {}): ImageRecord => ({ type: 'image', id, left, top, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, ...patch })
const txt = (id: string, left: number, top: number, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id, left, top, angle: 0, text, fontSize: 24, width: 200, ...patch })

const REVIEW: BlockNode[] = [
  { type: 'heading', level: 1, content: [{ text: 'LOONA [X X] 리뷰' }] },
  { type: 'paragraph', content: [{ text: 'Best track: ' }, { text: 'Butterfly (나비)', bold: true }, { text: ', ' }, { text: 'soaring', italic: true }] },
  { type: 'orderedList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Butterfly' }] }] }, { blocks: [{ type: 'paragraph', content: [{ text: 'Satellite' }] }] }] },
  { type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: '날개를 펴' }] }] },
]

// LOONA [X X] (L) owns a cover (i1, captioned by c1), a review card (r) and a locked sticker (k).
// UNFORGIVEN (U) owns a plain card (u). n is a loose note.
const FRAMES = [F('L', 0, 0, 'LOONA [X X]'), F('U', 1000, 0, 'UNFORGIVEN')]
const OBJECTS: ObjectRecord[] = [
  img('i1', 20, 20, { frameId: 'L' }),
  txt('c1', 20, 130, 'Cover (커버)', { frameId: 'L', captionOf: 'i1' }),
  txt('r', 180, 60, 'LOONA [X X] 리뷰', { frameId: 'L', blocks: REVIEW }),
  img('k', 300, 200, { frameId: 'L', locked: true }),
  txt('u', 1050, 50, 'Plain card', { frameId: 'U' }),
  txt('n', 600, 600, 'Loose note'),
]

type Clip = Map<string, string>
interface ClipItemLike {
  kind: 'file' | 'string'
  type: string
  getAsFile?: () => File | null
}
function clipEvent(
  type: 'copy' | 'cut' | 'paste',
  data: Clip = new Map(),
  target: EventTarget = document.body,
  extra: { files?: File[]; items?: ClipItemLike[] } = {},
) {
  const clipboardData = {
    getData: (t: string) => data.get(t) ?? '',
    setData: (t: string, v: string) => void data.set(t, v),
    clearData: () => data.clear(),
    files: extra.files ?? [],
    items: extra.items ?? [],
    get types() {
      return [...data.keys()]
    },
  }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  target.dispatchEvent(event)
  return { prevented: event.defaultPrevented, data }
}
const copy = (target?: EventTarget) => clipEvent('copy', new Map(), target)
const cut = () => clipEvent('cut')
const paste = (data: Clip, target?: EventTarget, extra?: { files?: File[]; items?: ClipItemLike[] }) => clipEvent('paste', data, target, extra)
const pngFile = (name = 'screenshot.png', bytes = [137, 80, 78, 71]) => new File([new Uint8Array(bytes)], name, { type: 'image/png' })
const fileItem = (file: File): ClipItemLike => ({ kind: 'file', type: file.type, getAsFile: () => file })
const settleAsync = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => {
      const ch = new MessageChannel()
      ch.port1.onmessage = () => resolve()
      ch.port2.postMessage(null)
    })
  }
}

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

function make(frames: FrameRecord[], objects: ObjectRecord[], opts: { assets?: string[]; editable?: Set<'blocks' | 'height' | 'surface'>; assetCache?: FakeAssets } = {}) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Reviews', frames, objects }
  const assets = new Map((opts.assets ?? ['a1']).map((id) => [id, asset(id)]))
  const store = new SpyStore(frames.length + objects.length > 0 ? { doc, assets } : null)
  const assetCache = opts.assetCache ?? new FakeAssets()
  const editor = new Editor(host, store, assetCache, undefined, { measurer: new FakeCardMeasurer(), ...(opts.editable && { editableRichFields: opts.editable }) })
  editors.push(editor)
  return { editor, store, canvas: canvasOf(editor), assetCache }
}

async function board(frames = FRAMES, objects = OBJECTS, opts: Parameters<typeof make>[2] = {}) {
  const made = make(frames, objects, opts)
  made.store.holdLoad = false
  await made.editor.init()
  const { editor, store, canvas } = made
  const obj = (id: string): FakeObject => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`no object ${id}`)
    return found
  }
  const doc = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
    editor.getState() // (the editor reads the selection from the canvas)
  }
  const selected = () => canvas.getActiveObjects().map((o) => idOf(o as never) ?? '')
  const pointAt = (clientX: number, clientY: number, target: Element = host) =>
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX, clientY }))
  return { editor, store, canvas, obj, doc, select, selected, pointAt }
}

/** The box around a set of records as the fake draws them (images 200 × 100, a text line 1.25 font sizes tall). */
function boxOf(b: Awaited<ReturnType<typeof board>>, ids: string[]) {
  const rects = ids.map((id) => b.obj(id).getBoundingRect())
  const left = Math.min(...rects.map((r) => r.left))
  const top = Math.min(...rects.map((r) => r.top))
  const right = Math.max(...rects.map((r) => r.left + r.width))
  const bottom = Math.max(...rects.map((r) => r.top + r.height))
  return { cx: (left + right) / 2, cy: (top + bottom) / 2 }
}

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

describe('the clipboard keys stay the browser’s (C1)', () => {
  it('resolveShortcut never claims Ctrl/Cmd+C, X or V, and plain v still picks the Select tool', () => {
    for (const k of ['c', 'x', 'v', 'C', 'X', 'V'])
      for (const mod of [{ ctrlKey: true }, { metaKey: true }, { ctrlKey: true, shiftKey: true }])
        for (const hasSelection of [true, false])
          expect(resolveShortcut({ key: k, code: `Key${k.toUpperCase()}`, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: document.body, isComposing: false, ...mod }, { editingText: false, hasSelection, textSelected: true })).toBeNull()
    expect(resolveShortcut({ key: 'v', code: 'KeyV', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: document.body, isComposing: false }, { editingText: false })).toBe('tool-select')
  })
})

describe('copy (C2, C3)', () => {
  it('copies what Duplicate would: a frame with every member (the locked one too) and captions, changing nothing on the board', async () => {
    const b = await board()
    b.select('L')
    const before = b.doc()
    const { prevented, data } = copy()
    expect(prevented).toBe(true)
    const read = decodeBoardClipboard(data.get(BOARD_CLIPBOARD_TYPE)!)!
    expect(read.scene.frames.map((f) => f.id)).toEqual(['L'])
    expect(read.scene.objects.map((o) => o.id)).toEqual(['i1', 'c1', 'r', 'k'])
    expect([...read.selected]).toEqual(['L'])
    expect(b.doc()).toEqual(before)
    expect(b.selected()).toEqual(['L'])
    expect(b.editor.getState().canUndo).toBe(false)
    await flush()
    expect(b.store.attempts).toHaveLength(0)
  })

  it('takes the attached caption of a copied image even when only the image is selected', async () => {
    const b = await board()
    b.select('i1')
    const read = decodeBoardClipboard(copy().data.get(BOARD_CLIPBOARD_TYPE)!)!
    expect(read.scene.objects.map((o) => o.id)).toEqual(['i1', 'c1'])
    expect([...read.selected]).toEqual(['i1'])
  })

  it('puts the words of the copied texts on the clipboard in reading order, one line per line', async () => {
    const b = await board()
    b.select('n', 'u', 'r')
    const { data } = copy()
    // u (top 50), r (top 60), n (top 600)
    expect(data.get('text/plain')).toBe('Plain card\nLOONA [X X] 리뷰\nBest track: Butterfly (나비), soaring\nButterfly\nSatellite\n날개를 펴\nLoose note')
    const html = data.get('text/html')!
    expect(html).toContain('data-yuriful')
    expect(html.indexOf('Plain card')).toBeLessThan(html.indexOf('리뷰'))
    expect(html).toContain('<ol')
    expect(html).toContain('<blockquote')
  })

  it('for one card, puts exactly the HTML and words that Select all and copy inside that card give', async () => {
    const b = await board()
    startEditing(b.editor, b.obj('r'))
    const s = editSession(b.editor)
    s.select(0, s.content().text.length)
    const inCard = s.view!.serializeForClipboard(s.view!.state.selection.content())
    b.editor.setTool('select') // leaves the edit
    b.select('r')
    const { data } = copy()
    expect(data.get('text/html')).toBe(inCard.dom.innerHTML)
    expect(data.get('text/plain')).toBe(inCard.text)
  })

  it('puts no words on the clipboard for images alone', async () => {
    const c = await board([], [img('solo', 0, 0)])
    c.select('solo')
    const { data } = copy()
    expect(data.has(BOARD_CLIPBOARD_TYPE)).toBe(true)
    expect(data.has('text/plain')).toBe(false)
    expect(data.has('text/html')).toBe(false)
  })

  it('leaves the event alone with nothing selected or a locked selection', async () => {
    const b = await board()
    expect(copy()).toMatchObject({ prevented: false })
    expect(copy().data.size).toBe(0)
    b.editor.selectLayer('k')
    expect(copy()).toMatchObject({ prevented: false })
    expect(copy().data.size).toBe(0)
    expect(cut()).toMatchObject({ prevented: false })
    expect(b.doc().objects).toHaveLength(OBJECTS.length)
  })
})

describe('who owns a clipboard event (C1)', () => {
  it('T66: inside a panel marked data-clipboard="selection" (the Proposals panel), Copy and Cut are the board’s unless words inside it are selected; Paste is always the board’s', async () => {
    const b = await board()
    const payload = new Map([[BOARD_CLIPBOARD_TYPE, encodeBoardClipboard({ frames: [], objects: [txt('x', 0, 0, 'x')] }, ['x'])]])
    const panel = document.createElement('aside')
    panel.setAttribute('data-clipboard', 'selection')
    const words = document.createElement('pre')
    words.textContent = 'Proposed words'
    const tickBox = document.createElement('input')
    tickBox.type = 'checkbox'
    panel.append(words, tickBox)
    const outside = document.createElement('p')
    outside.textContent = 'Outside words'
    document.body.append(panel, outside)
    const sel = document.getSelection()!
    try {
      b.select('n')
      const n = b.canvas.objects.length
      // A selection collapsed in the panel (a row or a tick box pressed): the board copies the card.
      sel.collapse(words.firstChild!, 3)
      const fromWords = copy(words)
      expect(fromWords.prevented).toBe(true)
      expect(decodeBoardClipboard(fromWords.data.get(BOARD_CLIPBOARD_TYPE)!)!.scene.objects.map((o) => o.id)).toEqual(['n'])
      expect(copy(tickBox).prevented).toBe(true)
      // Words selected in the panel: Copy and Cut are the panel's, and the cut removes nothing.
      sel.selectAllChildren(words)
      expect(copy(words)).toMatchObject({ prevented: false })
      expect(clipEvent('cut', new Map(), words)).toMatchObject({ prevented: false })
      expect(b.canvas.objects.length).toBe(n)
      // A selection reaching outside the panel is not the panel's.
      const range = document.createRange()
      range.setStart(words.firstChild!, 0)
      range.setEnd(outside.firstChild!, 3)
      sel.removeAllRanges()
      sel.addRange(range)
      expect(copy(words).prevented).toBe(true)
      // Paste is the board's, words selected in the panel or not.
      sel.selectAllChildren(words)
      expect(paste(new Map(payload), words).prevented).toBe(true)
      await tick()
      expect(b.canvas.objects.length).toBe(n + 1)
    } finally {
      sel.removeAllRanges()
      panel.remove()
      outside.remove()
    }
  })

  it('is never the board while a text is edited, in a field, inside a panel that keeps its own clipboard, before load, read-only, mid-gesture or while cropping', async () => {
    const b = await board()
    const payload = new Map([[BOARD_CLIPBOARD_TYPE, encodeBoardClipboard({ frames: [], objects: [txt('x', 0, 0, 'x')] }, ['x'])]])
    const count = () => b.canvas.objects.length
    const n = count()

    // a text being edited: copy, cut and paste (internal or external plain text) are the text's
    b.select('n')
    startEditing(b.editor, b.obj('n'))
    expect(b.editor.getState().editingText).toBe(true)
    expect(copy()).toMatchObject({ prevented: false })
    expect(cut()).toMatchObject({ prevented: false })
    expect(paste(new Map(payload))).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/plain', 'External text']]))).toMatchObject({ prevented: false })
    expect(count()).toBe(n)
    b.editor.setTool('select')

    // a field
    b.select('n')
    const input = document.createElement('input')
    document.body.appendChild(input)
    expect(copy(input)).toMatchObject({ prevented: false })
    expect(paste(new Map(payload), input)).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/plain', 'External text']]), input)).toMatchObject({ prevented: false })
    // a panel that keeps its own clipboard (the Frame tour, an open Jump, Board map or inline frame link picker)
    const panel = document.createElement('div')
    panel.setAttribute('data-clipboard', 'own')
    const button = document.createElement('button')
    panel.appendChild(button)
    document.body.appendChild(panel)
    expect(copy(button)).toMatchObject({ prevented: false })
    expect(paste(new Map(payload), button)).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/plain', 'External text']]), button)).toMatchObject({ prevented: false })
    expect(count()).toBe(n)

    // mid-gesture
    const transform = press(b.canvas, b.obj('n'))
    expect(copy()).toMatchObject({ prevented: false })
    expect(cut()).toMatchObject({ prevented: false })
    expect(paste(new Map(payload))).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/plain', 'External text']]))).toMatchObject({ prevented: false })
    release(b.canvas, transform)
    await tick()
    expect(count()).toBe(n)

    // cropping
    b.select('i1')
    b.editor.startCrop()
    expect(b.editor.getState().cropping).toBe(true)
    expect(copy()).toMatchObject({ prevented: false })
    expect(paste(new Map(payload))).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/plain', 'External text']]))).toMatchObject({ prevented: false })
    expect(b.editor.getState().cropping).toBe(true)
    b.editor.cancelCrop()
    expect(count()).toBe(n)
  })

  it('does nothing before the board has loaded or on a read-only board', async () => {
    const payload = () => new Map([[BOARD_CLIPBOARD_TYPE, encodeBoardClipboard({ frames: [], objects: [txt('x', 0, 0, 'x')] }, ['x'])]])
    const made = make(FRAMES, OBJECTS)
    const init = made.editor.init()
    expect(paste(payload())).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/plain', 'Before load']]))).toMatchObject({ prevented: false })
    made.store.releaseLoad()
    await init
    expect(made.canvas.objects).toHaveLength(FRAMES.length + OBJECTS.length)
    editors.splice(0).forEach((e) => e.dispose())

    const ro = await board(FRAMES, [txt('p', 0, 0, 'Paper', { surface: 'card' })], { editable: new Set(['blocks', 'height']) })
    expect(ro.editor.getState().readOnly).not.toBeNull()
    const shown = ro.canvas.objects.length
    expect(paste(payload())).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/plain', 'Read only']]))).toMatchObject({ prevented: false })
    expect(ro.canvas.objects).toHaveLength(shown)
    await flush()
    expect(ro.store.attempts).toHaveLength(0)
  })
})

describe('paste (C5 to C7, C9 to C12)', () => {
  it('adds copies by Duplicate’s rules: fresh ids, unlocked, the frame’s copy named and owning its contents, the caption attached, the selected things selected, one undo step, saved', async () => {
    const b = await board()
    b.select('L')
    const { data } = copy()
    const before = b.doc()
    expect(paste(data)).toMatchObject({ prevented: true })
    const after = b.doc()
    expect(after.frames).toHaveLength(3)
    const frame = after.frames[2]!
    expect(frame).toMatchObject({ name: 'LOONA [X X] copy', width: 400, height: 300 })
    expect(frame.locked).toBeUndefined()
    const added = after.objects.slice(OBJECTS.length)
    expect(added.map((o) => o.type)).toEqual(['image', 'text', 'text', 'image'])
    for (const o of added) {
      expect(o.frameId).toBe(frame.id)
      expect(o.locked).toBeUndefined()
      expect(OBJECTS.some((x) => x.id === o.id)).toBe(false)
    }
    const [image, caption, review] = added as [ImageRecord, TextRecord, TextRecord]
    expect(image.assetId).toBe('a1')
    expect(caption.captionOf).toBe(image.id)
    expect(review.blocks).toEqual(REVIEW)
    expect(b.selected()).toEqual([frame.id])
    // arrangement kept: every copy moved by the same amount
    const dx = frame.left - 0
    const dy = frame.top - 0
    expect(image.left - 20).toBeCloseTo(dx, 2)
    expect(review.top - 60).toBeCloseTo(dy, 2)
    await flush()
    expect(b.store.attempts.length).toBeGreaterThan(0)
    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
    b.editor.redo()
    expect(b.doc()).toEqual(after)
  })

  it('centres the box around the copies on the pointer when it is over the board, else on the view’s centre (C6)', async () => {
    const b = await board()
    b.select('r', 'n')
    const { data } = copy()
    b.pointAt(300, 900)
    paste(new Map(data))
    const pasted = b.selected()
    expect(pasted).toHaveLength(2)
    const box = boxOf(b, pasted)
    expect(box.cx).toBeCloseTo(300, 1)
    expect(box.cy).toBeCloseTo(900, 1)

    // the pointer last moved over a panel: the centre of the view
    const panel = document.createElement('div')
    document.body.appendChild(panel)
    b.pointAt(10, 10, panel)
    paste(new Map(data))
    const centre = boxOf(b, b.selected())
    const vp = b.editor.getViewport()
    const canvas = b.canvas as unknown as { getWidth(): number; getHeight(): number }
    expect(centre.cx).toBeCloseTo((canvas.getWidth() / 2 - vp.panX) / vp.zoom, 1)
    expect(centre.cy).toBeCloseTo((canvas.getHeight() / 2 - vp.panY) / vp.zoom, 1)
  })

  it('staggers a paste that would sit exactly on something of its kind, reading only the scene (C6)', async () => {
    const b = await board()
    b.select('n')
    const { data } = copy()
    b.pointAt(300, 900)
    paste(new Map(data))
    const first = b.doc().objects.at(-1)!
    paste(new Map(data))
    const second = b.doc().objects.at(-1)!
    paste(new Map(data))
    const third = b.doc().objects.at(-1)!
    expect(second.left - first.left).toBeCloseTo(24, 2)
    expect(second.top - first.top).toBeCloseTo(24, 2)
    expect(third.left - first.left).toBeCloseTo(48, 2)
    // with the first one gone, a paste takes its place again
    b.select(first.id)
    b.editor.deleteSelection()
    paste(new Map(data))
    expect(b.doc().objects.at(-1)).toMatchObject({ left: first.left, top: first.top })
    // zoomed in, the offset is 24 / zoom
    b.editor.zoomBy(2)
    paste(new Map(data))
    paste(new Map(data))
    const [p, q] = b.doc().objects.slice(-2)
    expect(Math.abs(q!.left - p!.left)).toBeCloseTo(24 / b.editor.getViewport().zoom, 2)
  })

  it('gives a pasted card to the front-most frame its centre lands in; a pasted frame adopts nothing (C7)', async () => {
    const b = await board()
    b.select('n')
    const { data } = copy()
    b.pointAt(1200, 150) // over UNFORGIVEN
    paste(new Map(data))
    expect(b.doc().objects.at(-1)).toMatchObject({ text: 'Loose note', frameId: 'U' })
    b.pointAt(800, 900) // empty board
    paste(new Map(data))
    expect(b.doc().objects.at(-1)!.frameId).toBeUndefined()

    // a frame pasted over the loose note does not take it
    b.select('U')
    const frame = copy().data
    const note = b.obj('n').getBoundingRect()
    b.pointAt(note.left + note.width / 2, note.top + note.height / 2)
    paste(frame)
    expect(b.doc().objects.find((o) => o.id === 'n')!.frameId).toBeUndefined()
    // the frame's own card came along and belongs to the frame's copy
    const copyOfU = b.doc().frames.at(-1)!
    expect(b.doc().objects.filter((o) => o.frameId === copyOfU.id).map((o) => o.type === 'text' && o.text)).toEqual(['Plain card', 'Loose note'])
  })

  it('pastes the same clipboard again and again, each its own undo step with fresh ids (C12)', async () => {
    const b = await board()
    b.select('u')
    const { data } = copy()
    paste(new Map(data))
    paste(new Map(data))
    const ids = b.doc().objects.slice(OBJECTS.length).map((o) => o.id)
    expect(new Set(ids).size).toBe(2)
    b.editor.undo()
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
    b.editor.undo()
    expect(b.doc().objects).toHaveLength(OBJECTS.length)
  })

  it('still pastes after the originals are deleted, and on a reloaded board while the picture is on it (C12)', async () => {
    const b = await board()
    b.select('L')
    const { data } = copy()
    b.editor.deleteSelection() // the frame goes; its contents stay, loose
    b.select('i1')
    b.editor.deleteSelection() // the cover and its caption go
    paste(new Map(data))
    expect(b.doc().objects.filter((o) => o.type === 'image' && o.assetId === 'a1').length).toBe(3) // k, and the two pasted images
    const raw = data.get(BOARD_CLIPBOARD_TYPE)!
    editors.splice(0).forEach((e) => e.dispose())

    const reloaded = await board([], [img('other', 0, 0)]) // a1 still on the board
    paste(new Map([[BOARD_CLIPBOARD_TYPE, raw]]))
    expect(reloaded.doc().frames.map((f) => f.name)).toEqual(['LOONA [X X]']) // no frame here has the name: it is kept
    expect(reloaded.doc().objects).toHaveLength(5)
    paste(new Map([[BOARD_CLIPBOARD_TYPE, raw]]))
    expect(reloaded.doc().frames.map((f) => f.name)).toEqual(['LOONA [X X]', 'LOONA [X X] copy'])
  })

  it('leaves out an image whose picture is not in this session: its caption arrives as ordinary text; nothing left, nothing happens (C9)', async () => {
    const b = await board([], [txt('t', 0, 0, 'Alone')], { assets: [] })
    const raw = encodeBoardClipboard({ frames: [], objects: [img('gone', 0, 0, { assetId: 'missing' }), txt('cap', 0, 110, 'Cover', { captionOf: 'gone' })] }, ['gone'])
    paste(new Map([[BOARD_CLIPBOARD_TYPE, raw]]))
    const added = b.doc().objects.slice(1)
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ type: 'text', text: 'Cover' })
    expect((added[0] as TextRecord).captionOf).toBeUndefined()
    expect(b.editor.getState().notice?.message).toBe('An image was not pasted: it is no longer on this board.')
    const onlyImage = encodeBoardClipboard({ frames: [], objects: [img('gone', 0, 0, { assetId: 'missing' })] }, ['gone'])
    b.editor.undo()
    expect(paste(new Map([[BOARD_CLIPBOARD_TYPE, onlyImage]]))).toMatchObject({ prevented: true })
    expect(b.doc().objects).toHaveLength(1)
    expect(b.editor.getState().canUndo).toBe(false)
  })

  it('does nothing at all with unreadable, malformed or oversized internal data, even with text/plain beside it, and never throws (C9)', async () => {
    const b = await board()
    const tooDeep = (n: number): BlockNode => (n === 0 ? { type: 'paragraph', content: [{ text: 'x' }] } : { type: 'blockquote', blocks: [tooDeep(n - 1)] })
    const bad = [
      '',
      '{',
      'null',
      '[]',
      JSON.stringify({ yuriful: 'something else' }),
      JSON.stringify({ yuriful: 1, board: { version: 9, frames: [], objects: [] }, selected: [] }),
      encodeBoardClipboard({ frames: [], objects: [{ ...txt('x', 0, 0, 'x'), fontSize: -1 }] }, ['x']),
      encodeBoardClipboard({ frames: [], objects: [txt('d', 0, 0, 'x', { blocks: [tooDeep(8)] })] }, ['d']),
      encodeBoardClipboard({ frames: [], objects: [txt('a', 0, 0, 'x'), txt('a', 0, 0, 'y')] }, ['a']),
    ]
    for (const raw of bad) {
      expect(() => paste(new Map([[BOARD_CLIPBOARD_TYPE, raw], ['text/plain', 'Should not fall back']]))).not.toThrow()
    }
    expect(b.canvas.objects).toHaveLength(FRAMES.length + OBJECTS.length)
    expect(b.editor.getState().canUndo).toBe(false)
  })

  it('pastes external text/plain as one ordinary selected text box without autoediting, preserving newlines and Unicode with no HTML or Markdown parsing', async () => {
    const b = await board()
    const before = b.doc()
    b.pointAt(1200, 150) // inside UNFORGIVEN
    const raw = '# Heading\r\n- **Butterfly** (나비) 🎶\rhttps://example.com/cover.png'
    expect(paste(new Map([['text/plain', raw], ['text/html', '<h1>Ignored</h1><p><b>HTML</b></p>']]))).toMatchObject({ prevented: true })
    const after = b.doc()
    expect(after.objects).toHaveLength(OBJECTS.length + 1)
    const added = after.objects.at(-1) as TextRecord
    expect(added).toMatchObject({
      type: 'text',
      text: '# Heading\n- **Butterfly** (나비) 🎶\nhttps://example.com/cover.png',
      fontSize: 24,
      angle: 0,
      frameId: 'U',
    })
    expect(added.blocks).toBeUndefined()
    expect(added.spans).toBeUndefined()
    expect(added.headings).toBeUndefined()
    expect(added.locked).toBeUndefined()
    expect(b.selected()).toEqual([added.id])
    expect(b.editor.getState().editingText).toBe(false)
    expect(boxOf(b, [added.id]).cx).toBeCloseTo(1200, 1)
    expect(boxOf(b, [added.id]).cy).toBeCloseTo(150, 1)

    await flush()
    expect(b.store.attempts.length).toBeGreaterThan(0)
    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
    b.editor.redo()
    expect(b.doc()).toEqual(after)
  })

  it('centres external text on the view when the pointer is outside the board, staggers repeats, keeps image URLs as text, and uses paper when enabled', async () => {
    const prevBare = localStorage.getItem(BARE_NEW_TEXT_KEY)
    localStorage.removeItem(BARE_NEW_TEXT_KEY)
    try {
      const b = await board()
      const panel = document.createElement('div')
      document.body.appendChild(panel)
      b.pointAt(10, 10, panel)
      const url = 'https://example.com/images/album-cover.png'
      expect(paste(new Map([['text/plain', url]]))).toMatchObject({ prevented: true })
      const first = b.doc().objects.at(-1) as TextRecord
      expect(first).toMatchObject({ type: 'text', text: url, surface: 'card' })
      const vp = b.editor.getViewport()
      const canvas = b.canvas as unknown as { getWidth(): number; getHeight(): number }
      const box = boxOf(b, [first.id])
      expect(box.cx).toBeCloseTo((canvas.getWidth() / 2 - vp.panX) / vp.zoom, 1)
      expect(box.cy).toBeCloseTo((canvas.getHeight() / 2 - vp.panY) / vp.zoom, 1)

      expect(paste(new Map([['text/plain', url]]))).toMatchObject({ prevented: true })
      const second = b.doc().objects.at(-1) as TextRecord
      expect(second.left - first.left).toBeCloseTo(24, 2)
      expect(second.top - first.top).toBeCloseTo(24, 2)

      // Over empty canvas: loose (no frameId).
      b.pointAt(800, 900)
      expect(paste(new Map([['text/plain', 'Loose external']]))).toMatchObject({ prevented: true })
      expect((b.doc().objects.at(-1) as TextRecord).frameId).toBeUndefined()
    } finally {
      if (prevBare !== null) localStorage.setItem(BARE_NEW_TEXT_KEY, prevBare)
    }
  })

  it('ignores blank, HTML-only, and image-only clipboards, and refuses oversized external text with a notice before scene mutation', async () => {
    const b = await board()
    b.select('n')
    const before = b.doc()
    expect(paste(new Map([['text/plain', '']]))).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/plain', '   \n\t\r\n  ']]))).toMatchObject({ prevented: false })
    expect(paste(new Map([['text/html', '<p>Only HTML</p>']]))).toMatchObject({ prevented: false })
    expect(paste(new Map([['image/png', 'binary']]))).toMatchObject({ prevented: false })
    expect(b.editor.getState().notice).toBeNull()

    // Stress payload below board-wide 500k limit, char bound + 1, and line bound + 1 are all refused with a notice.
    for (const oversized of ['x '.repeat(150_000), 'x'.repeat(MAX_EXTERNAL_PASTE_CHARS + 1), 'a\n'.repeat(MAX_EXTERNAL_PASTE_LINES) + 'a']) {
      expect(paste(new Map([['text/plain', oversized]]))).toMatchObject({ prevented: true })
      expect(b.editor.getState().notice?.message).toBe('Text was not pasted: it is too long for a single card.')
      expect(b.doc()).toEqual(before)
      expect(b.selected()).toEqual(['n'])
      expect(b.canvas.objects).toHaveLength(FRAMES.length + OBJECTS.length)
      expect(b.editor.getState().canUndo).toBe(false)
    }
    await flush()
    expect(b.store.attempts).toHaveLength(0)

    // Exactly at MAX_EXTERNAL_PASTE_CHARS and MAX_EXTERNAL_PASTE_LINES is accepted.
    expect(paste(new Map([['text/plain', 'x'.repeat(MAX_EXTERNAL_PASTE_CHARS)]]))).toMatchObject({ prevented: true })
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
    expect((b.doc().objects.at(-1) as TextRecord).text).toHaveLength(MAX_EXTERNAL_PASTE_CHARS)
    const exactLines = Array(MAX_EXTERNAL_PASTE_LINES).fill('a').join('\n')
    expect(paste(new Map([['text/plain', exactLines]]))).toMatchObject({ prevented: true })
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 2)
  })

  it('pastes supported external image files from files/items without duplicating, prefers image over URL/text, supports pointer/view center, frames, batch undo, sequential pastes, and persistence', async () => {
    const b = await board()
    const before = b.doc()
    const shot = pngFile('screenshot.png')
    b.pointAt(1200, 150) // inside UNFORGIVEN
    // Both files and items expose the same image, and a URL/HTML are also present: paste ONE image only.
    expect(
      paste(
        new Map([['text/plain', 'https://example.com/screenshot.png'], ['text/html', '<img src="https://example.com/screenshot.png">']]),
        document.body,
        { files: [shot], items: [fileItem(shot)] },
      ),
    ).toMatchObject({ prevented: true })
    await settleAsync()
    const afterOne = b.doc()
    expect(afterOne.objects).toHaveLength(OBJECTS.length + 1)
    const firstImg = afterOne.objects.at(-1) as ImageRecord
    expect(firstImg).toMatchObject({ type: 'image', frameId: 'U', angle: 0 })
    expect(boxOf(b, [firstImg.id]).cx).toBeCloseTo(1200, 1)
    expect(boxOf(b, [firstImg.id]).cy).toBeCloseTo(150, 1)
    expect(b.selected()).toEqual([firstImg.id])
    await flush()
    expect(b.store.attempts.at(-1)?.doc.objects).toHaveLength(OBJECTS.length + 1)

    // Image from items alone (files empty) with pointer over panel -> view center.
    const panel = document.createElement('div')
    document.body.appendChild(panel)
    b.pointAt(10, 10, panel)
    const ref2 = pngFile('ref2.png', [137, 80, 78, 71, 2])
    expect(paste(new Map(), document.body, { files: [], items: [fileItem(ref2)] })).toMatchObject({ prevented: true })
    await settleAsync()
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 2)
    const secondImg = b.doc().objects.at(-1) as ImageRecord
    expect(secondImg.type).toBe('image')
    const vp = b.editor.getViewport()
    const canvas = b.canvas as unknown as { getWidth(): number; getHeight(): number }
    expect(boxOf(b, [secondImg.id]).cx).toBeCloseTo((canvas.getWidth() / 2 - vp.panX) / vp.zoom, 1)
    expect(boxOf(b, [secondImg.id]).cy).toBeCloseTo((canvas.getHeight() / 2 - vp.panY) / vp.zoom, 1)

    // Subsequent plain text paste still works normally.
    b.pointAt(800, 900)
    expect(paste(new Map([['text/plain', 'Follow-up note']]))).toMatchObject({ prevented: true })
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 3)
    expect((b.doc().objects.at(-1) as TextRecord).text).toBe('Follow-up note')

    // Undo/redo across text and sequential images.
    b.editor.undo()
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 2)
    b.editor.undo()
    expect(b.doc()).toEqual(afterOne)
    b.editor.undo()
    expect(b.doc()).toEqual(before)
    b.editor.redo()
    expect(b.doc()).toEqual(afterOne)

    // Batch of two images in one paste event is one undo step.
    const batch1 = pngFile('batch1.png', [137, 80, 78, 71, 3])
    const batch2 = pngFile('batch2.png', [137, 80, 78, 71, 4])
    expect(paste(new Map(), document.body, { files: [batch1, batch2] })).toMatchObject({ prevented: true })
    await settleAsync()
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 3)
    b.editor.undo()
    expect(b.doc()).toEqual(afterOne)
  })

  it('keeps internal payload precedence and malformed no-op over image files, respects focus guards and key repeat, and surfaces corrupt image errors', async () => {
    const assetCache = new FakeAssets()
    const b = await board(FRAMES, OBJECTS, { assetCache })
    const before = b.doc()
    const shot = pngFile('shot.png')

    // Malformed internal payload with an image file beside it stays a no-op.
    expect(paste(new Map([[BOARD_CLIPBOARD_TYPE, '{bad']]), document.body, { files: [shot] })).toMatchObject({ prevented: true })
    await settleAsync()
    expect(b.doc()).toEqual(before)

    // Valid internal payload with an image file beside it pastes the internal object only.
    b.select('u')
    const { data } = copy()
    expect(paste(new Map(data), document.body, { files: [shot] })).toMatchObject({ prevented: true })
    await settleAsync()
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
    expect(b.doc().objects.at(-1)?.type).toBe('text')
    b.editor.undo()

    // Focus guards (editing text, input, data-clipboard="own") and held-key repeat block image paste.
    b.select('n')
    startEditing(b.editor, b.obj('n'))
    expect(paste(new Map(), document.body, { files: [shot] })).toMatchObject({ prevented: false })
    b.editor.setTool('select')
    const input = document.createElement('input')
    document.body.appendChild(input)
    expect(paste(new Map(), input, { files: [shot] })).toMatchObject({ prevented: false })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true, repeat: true }))
    expect(paste(new Map(), document.body, { files: [shot] })).toMatchObject({ prevented: true })
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'v', code: 'KeyV' }))
    await settleAsync()
    expect(b.doc()).toEqual(before)

    // Non-image file only is ignored.
    const pdf = new File([new Uint8Array([1, 2, 3])], 'notes.pdf', { type: 'application/pdf' })
    expect(paste(new Map(), document.body, { files: [pdf], items: [fileItem(pdf)] })).toMatchObject({ prevented: false })
    await settleAsync()
    expect(b.doc()).toEqual(before)

    // Corrupt image file reports importer error notice with no object, no undo, and no save.
    await flush()
    const savesBefore = b.store.attempts.length
    assetCache.load = () => Promise.reject(new Error('corrupt'))
    const corrupt = pngFile('corrupt.png', [0, 1, 2])
    expect(paste(new Map([['text/plain', 'https://example.com/corrupt.png']]), document.body, { files: [corrupt] })).toMatchObject({ prevented: true })
    await settleAsync()
    expect(b.editor.getState().notice?.message).toBe('Could not read corrupt.png.')
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
    await flush()
    expect(b.store.attempts).toHaveLength(savesBefore)
  })

  it('queues a delayed clipboard image paste while a newer text edit or crop is open, preserves a newer selection, and keeps undo steps independent', async () => {
    const deferLoads = (cache: FakeAssets) => {
      const origLoad = cache.load.bind(cache)
      const pending: Array<() => void> = []
      cache.load = (a) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          pending.push(() => {
            void origLoad(a).then(resolve, reject)
          })
        })
      return async () => {
        for (const fn of pending.splice(0)) fn()
        await settleAsync()
      }
    }

    // 1. Delayed paste + user starts editing a text box: edit stays open, paste queues until edit finishes, independent undo steps.
    {
      const cache = new FakeAssets()
      const b = await board(FRAMES, OBJECTS, { assetCache: cache })
      const releaseAll = deferLoads(cache)
      b.pointAt(1200, 150) // inside UNFORGIVEN
      expect(paste(new Map(), document.body, { files: [pngFile('delayed-edit.png')] })).toMatchObject({ prevented: true })
      await settleAsync() // file.arrayBuffer() finishes, waiting on asset decode
      b.select('u')
      startEditing(b.editor, b.obj('u'), 'end')
      insertText(b.editor, ' edited')
      await releaseAll()
      expect(b.editor.getState().editingText).toBe(true)
      expect(b.doc().objects).toHaveLength(OBJECTS.length) // still queued while editing
      b.editor.setTool('select') // explicitly end text edit
      await settleAsync()
      expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
      const pasted = b.doc().objects.at(-1) as ImageRecord
      expect(pasted).toMatchObject({ type: 'image', frameId: 'U' })
      expect(boxOf(b, [pasted.id]).cx).toBeCloseTo(1200, 1)
      expect(boxOf(b, [pasted.id]).cy).toBeCloseTo(150, 1)
      expect(b.selected()).toEqual(['u']) // newer selection preserved
      expect((b.doc().objects.find((o) => o.id === 'u') as TextRecord).text).toBe('Plain card edited')
      // Independent undo steps: undo #1 removes paste, undo #2 reverts text edit.
      b.editor.undo()
      expect(b.doc().objects).toHaveLength(OBJECTS.length)
      expect((b.doc().objects.find((o) => o.id === 'u') as TextRecord).text).toBe('Plain card edited')
      b.editor.undo()
      expect((b.doc().objects.find((o) => o.id === 'u') as TextRecord).text).toBe('Plain card')
    }

    // 2. Delayed paste + user selects a different item: paste inserts at paste-time coords without hijacking selection, so Delete removes the user's item.
    {
      const cache = new FakeAssets()
      const b = await board(FRAMES, OBJECTS, { assetCache: cache })
      const releaseAll = deferLoads(cache)
      b.pointAt(800, 900)
      expect(paste(new Map(), document.body, { files: [pngFile('delayed-sel.png')] })).toMatchObject({ prevented: true })
      await settleAsync()
      b.select('u')
      await releaseAll()
      expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
      const pasted = b.doc().objects.at(-1) as ImageRecord
      expect(pasted.type).toBe('image')
      expect(b.selected()).toEqual(['u'])
      b.editor.deleteSelection()
      expect(b.doc().objects.some((o) => o.id === 'u')).toBe(false)
      expect(b.doc().objects.some((o) => o.id === pasted.id)).toBe(true)
    }

    // 3. Delayed paste + user starts/adjusts a crop: crop stays open until explicitly applied/cancelled, and undo steps stay independent.
    {
      const cache = new FakeAssets()
      const b = await board(FRAMES, OBJECTS, { assetCache: cache })
      const releaseAll = deferLoads(cache)
      b.pointAt(800, 900)
      expect(paste(new Map(), document.body, { files: [pngFile('delayed-crop.png')] })).toMatchObject({ prevented: true })
      await settleAsync()
      b.select('i1')
      b.editor.startCrop()
      expect(b.editor.getState().cropping).toBe(true)
      await releaseAll()
      expect(b.editor.getState().cropping).toBe(true)
      expect(b.doc().objects).toHaveLength(OBJECTS.length) // still queued during crop
      b.editor.cancelCrop()
      await settleAsync()
      expect(b.editor.getState().cropping).toBe(false)
      expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
      expect(b.selected()).toEqual(['i1'])
    }

    // 4. Delayed paste + user focuses an editable UI field (or data-clipboard="own" panel) while the same object stays selected: preserves selection and focus.
    {
      const cache = new FakeAssets()
      const b = await board(FRAMES, OBJECTS, { assetCache: cache })
      const releaseAll = deferLoads(cache)
      b.select('u')
      b.pointAt(800, 900)
      expect(paste(new Map(), document.body, { files: [pngFile('delayed-field.png')] })).toMatchObject({ prevented: true })
      await settleAsync()
      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()
      expect(document.activeElement).toBe(input)
      await releaseAll()
      expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
      expect(b.selected()).toEqual(['u'])
      expect(document.activeElement).toBe(input)
      input.blur()
      input.remove()
    }
  })

  it('rolls back cleanly without leaving a partial card, undo step, or save if placement throws during paste', async () => {
    const b = await board()
    b.select('n')
    const before = b.doc()
    const origAdd = b.canvas.add.bind(b.canvas)
    let failOnce = true
    b.canvas.add = (...objs: FakeObject[]) => {
      origAdd(...objs)
      if (failOnce) {
        failOnce = false
        throw new RangeError('Maximum call stack size exceeded')
      }
      return b.canvas.objects.length
    }
    expect(() => paste(new Map([['text/plain', 'Will fail to add']]))).not.toThrow()
    expect(b.editor.getState().notice?.message).toBe('Text was not pasted: it could not be added to the board.')
    expect(b.canvas.objects).toHaveLength(FRAMES.length + OBJECTS.length)
    expect(b.doc()).toEqual(before)
    expect(b.selected()).toEqual(['n'])
    expect(b.editor.getState().canUndo).toBe(false)
    await flush()
    expect(b.store.attempts).toHaveLength(0)

    // A subsequent short paste succeeds and saves only the good board plus the short note.
    expect(paste(new Map([['text/plain', 'Short note']]))).toMatchObject({ prevented: true })
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
    expect((b.doc().objects.at(-1) as TextRecord).text).toBe('Short note')
    await flush()
    expect(b.store.attempts.length).toBeGreaterThan(0)
    expect(b.store.attempts.at(-1)?.doc.objects).toHaveLength(OBJECTS.length + 1)
  })

  it('preserves internal object paste precedence over text/plain on the same clipboard', async () => {
    const b = await board()
    b.select('r')
    const { data } = copy()
    expect(data.has(BOARD_CLIPBOARD_TYPE)).toBe(true)
    expect(data.has('text/plain')).toBe(true)
    b.pointAt(800, 900)
    expect(paste(new Map(data))).toMatchObject({ prevented: true })
    const added = b.doc().objects.at(-1) as TextRecord
    expect(added.blocks).toEqual(REVIEW)
    expect(added.fontSize).toBe(24)
  })

  it('pastes once per press: an auto-repeating Ctrl/Cmd+V adds nothing more for internal or external paste (C11)', async () => {
    const b = await board()
    b.select('n')
    const { data } = copy()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true }))
    paste(new Map(data))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true, repeat: true }))
    paste(new Map(data))
    paste(new Map([['text/plain', 'Repeated external']]))
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'v', code: 'KeyV' }))
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 1)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true }))
    paste(new Map([['text/plain', 'Single external']]))
    expect(b.doc().objects).toHaveLength(OBJECTS.length + 2)
  })
})

describe('cut (C8)', () => {
  it('copies, then removes the frame and its unlocked contents as one step; a locked member stays, loose, and is not on the clipboard', async () => {
    const b = await board()
    b.select('L')
    const before = b.doc()
    const { prevented, data } = cut()
    expect(prevented).toBe(true)
    const read = decodeBoardClipboard(data.get(BOARD_CLIPBOARD_TYPE)!)!
    expect(read.scene.objects.map((o) => o.id)).toEqual(['i1', 'c1', 'r'])
    const after = b.doc()
    expect(after.frames.map((f) => f.id)).toEqual(['U'])
    expect(after.objects.map((o) => o.id)).toEqual(['k', 'u', 'n'])
    expect(after.objects[0]!.frameId).toBeUndefined()
    b.editor.undo()
    expect(b.doc()).toEqual(before)
    b.editor.redo()
    // cut, then paste: a move, nothing doubled
    paste(data)
    expect(b.doc().frames).toHaveLength(2)
    expect(b.doc().frames.map((f) => f.name)).toContain('LOONA [X X]') // moved, not renamed "… copy"
    expect(b.doc().objects).toHaveLength(OBJECTS.length)
    expect(b.doc().objects.filter((o) => o.type === 'text' && o.text === 'Cover (커버)')).toHaveLength(1)
  })

  it('removes the attached caption of a cut image, but never a locked one', async () => {
    const b = await board([], [img('i', 0, 0), txt('cap', 0, 110, 'Cover', { captionOf: 'i', locked: true }), txt('t', 400, 0, 'Note')])
    b.select('i')
    const read = decodeBoardClipboard(cut().data.get(BOARD_CLIPBOARD_TYPE)!)!
    expect(read.scene.objects.map((o) => o.id)).toEqual(['i'])
    expect(b.doc().objects.map((o) => o.id)).toEqual(['cap', 't'])
    expect((b.doc().objects[0] as TextRecord).captionOf).toBeUndefined()
  })
})

describe('the Font size field’s commit goes to the text it was typed for (F9)', () => {
  it('names the one selected text, and applies a size only while that text is still the one selected and can take it', async () => {
    const b = await board()
    b.select('n')
    const target = b.editor.fontSizeTarget()
    expect(target).toBe('n')
    b.select('u')
    b.editor.setFontSize(40, target)
    expect(b.doc().objects.find((o) => o.id === 'u')).toMatchObject({ fontSize: 24 })
    expect(b.doc().objects.find((o) => o.id === 'n')).toMatchObject({ fontSize: 24 })
    expect(b.editor.getState().canUndo).toBe(false)
    b.select('n')
    b.editor.setFontSize(40, target)
    expect(b.doc().objects.find((o) => o.id === 'n')).toMatchObject({ fontSize: 40 })
    b.select('n', 'u')
    expect(b.editor.fontSizeTarget()).toBeNull()
    b.select('k')
    expect(b.editor.fontSizeTarget()).toBeNull()
  })
})
