/**
 * Rule tests for Step 8b: Y4 in the editor layer (docs/agent-canvas-slice-8-plan.md,
 * rules Y1, Y2, Y4, Z1, M3, M9): frame and content proxies, clipboard encode/decode,
 * preview signatures, and duplicate/paste on the fake canvas.
 * Written before the implementation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { FrameLayout } from '../model/frameLayout.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, Scene, StoredAsset, TextRecord } from '../model/types.ts'
import { decodeBoardClipboard, encodeBoardClipboard } from './boardClipboard.ts'
import { Editor } from './Editor.ts'
import { createFrameProxy, createProxy, idOf, setFrameName, setLocked, toFrameRecord, toRecord } from './objects.ts'
import { frameSignature } from './previewCapture.ts'
import { canvasOf } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

type LayoutFrameRec = FrameRecord & { layout?: FrameLayout; columns?: number }
type LayoutImageRec = ImageRecord & { span?: 2; column?: number }
type LayoutTextRec = TextRecord & { span?: 2; column?: number }
type LayoutObjectRec = LayoutImageRec | LayoutTextRec

const imgEl = { naturalWidth: 200, naturalHeight: 100 } as HTMLImageElement
const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })

const frameRec = (patch: Record<string, unknown> = {}): LayoutFrameRec =>
  ({ id: 'f1', name: 'Spread', left: 20, top: 30, width: 600, height: 400, ...patch }) as LayoutFrameRec
const imageRec = (patch: Record<string, unknown> = {}): LayoutImageRec =>
  ({ type: 'image', id: 'i1', left: 40, top: 50, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, ...patch }) as LayoutImageRec
const textRec = (patch: Record<string, unknown> = {}): LayoutTextRec =>
  ({ type: 'text', id: 't1', left: 40, top: 180, angle: 0, text: 'Notes', fontSize: 20, width: 200, ...patch }) as LayoutTextRec

// ---- Y4: proxies (createFrameProxy/toFrameRecord, createProxy/toRecord) --------------------

describe('Y4: layout, columns, span and column round-trip through canvas proxies', () => {
  it('Y4: frame proxy keeps layout and columns through toFrameRecord, setLocked and setFrameName', () => {
    for (const layout of ['column', 'grid', 'masonry', 'rows'] as const) {
      const rec = frameRec({ layout, columns: 4 })
      const proxy = createFrameProxy(rec)
      expect(toFrameRecord(proxy)).toEqual(rec)

      setFrameName(proxy, 'Renamed')
      expect(toFrameRecord(proxy)).toEqual({ ...rec, name: 'Renamed' })

      setLocked(proxy, true)
      expect(toFrameRecord(proxy)).toEqual({ ...rec, name: 'Renamed', locked: true })

      setLocked(proxy, false)
      expect(toFrameRecord(proxy)).toEqual({ ...rec, name: 'Renamed' })
    }
  })

  it('Y4: a freeform frame proxy has no layout or columns keys in toFrameRecord', () => {
    const proxy = createFrameProxy(frameRec())
    const out = toFrameRecord(proxy)!
    expect(Object.prototype.hasOwnProperty.call(out, 'layout')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(out, 'columns')).toBe(false)
  })

  it('Y4: image and text proxies keep span and column (including column: 0) through toRecord and setLocked', () => {
    const richBlocks = [{ type: 'bulletList' as const, items: [{ blocks: [{ type: 'paragraph' as const, content: [{ text: 'One' }] }] }] }]
    const records: LayoutObjectRec[] = [
      imageRec({ frameId: 'f1', span: 2, column: 0 }),
      imageRec({ id: 'i2', frameId: 'f1', column: 2 }),
      textRec({ frameId: 'f1', span: 2, column: 0 }),
      textRec({ id: 't2', frameId: 'f1', text: 'One', blocks: richBlocks, height: 120, surface: 'card', column: 1 }),
    ]

    for (const rec of records) {
      const proxy = createProxy(rec, () => imgEl)!
      expect(toRecord(proxy), `initial ${rec.id}`).toEqual(rec)

      setLocked(proxy, true)
      expect(toRecord(proxy), `locked ${rec.id}`).toEqual({ ...rec, locked: true })

      setLocked(proxy, false)
      expect(toRecord(proxy), `unlocked ${rec.id}`).toEqual(rec)
    }
  })

  it('Y4: proxies without span or column emit neither key in toRecord', () => {
    for (const rec of [imageRec(), textRec()]) {
      const out = toRecord(createProxy(rec, () => imgEl)!)!
      expect(Object.prototype.hasOwnProperty.call(out, 'span')).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(out, 'column')).toBe(false)
    }
  })
})

// ---- Y4: board clipboard encoding/decoding -------------------------------------------------

describe('Y4: layout, columns, span and column survive board clipboard encode/decode', () => {
  it('Y4: encodeBoardClipboard and decodeBoardClipboard preserve valid layout, columns, span and column', () => {
    const scene: Scene = {
      frames: [frameRec({ layout: 'masonry', columns: 5 })],
      objects: [
        imageRec({ frameId: 'f1', span: 2, column: 0 }),
        textRec({ frameId: 'f1', column: 3 }),
      ],
    }
    const raw = encodeBoardClipboard(scene, ['f1'])
    const decoded = decodeBoardClipboard(raw)
    expect(decoded).not.toBeNull()
    expect(decoded!.scene.frames[0]).toEqual(scene.frames[0])
    expect(decoded!.scene.objects).toEqual(scene.objects)
  })
})

// ---- Y4: frame preview signature includes layout -------------------------------------------

describe('Y4: frameSignature includes frame layout', () => {
  it('Y4: changing a frame layout changes frameSignature even with no items moved', () => {
    const base = frameRec()
    const col = frameRec({ layout: 'column' })
    const masonry = frameRec({ layout: 'masonry', columns: 3 })
    const s = (f: FrameRecord): Scene => ({ frames: [f], objects: [] })

    const sigFree = frameSignature(s(base), base)
    const sigCol = frameSignature(s(col), col)
    const sigMasonry = frameSignature(s(masonry), masonry)

    expect(sigCol).not.toBe(sigFree)
    expect(sigMasonry).not.toBe(sigFree)
    expect(sigMasonry).not.toBe(sigCol)
  })
})

// ---- Y4, M9: duplicate and paste through the editor ----------------------------------------

describe('Y4: duplicate and paste preserve layout, columns, span and column', () => {
  let host: HTMLDivElement
  let restoreLayout = () => {}
  const editors: Editor[] = []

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
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  async function openBoard(frames: FrameRecord[], objects: ObjectRecord[]) {
    const doc: BoardDoc = { ...createEmptyDoc(), title: 'Layout copy', frames, objects }
    const store = new SpyStore({ doc, assets: new Map([['a1', asset('a1')]]) })
    store.holdLoad = false
    const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
    editors.push(editor)
    await editor.init()
    const canvas = canvasOf(editor)
    const getDoc = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
    const obj = (id: string): FakeObject => {
      const found = canvas.objects.find((o) => idOf(o as never) === id)
      if (!found) throw new Error(`no object ${id}`)
      return found
    }
    const select = (...ids: string[]) => {
      const objs = ids.map(obj)
      canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
      editor.getState()
    }
    return { editor, canvas, getDoc, select }
  }

  it('Y4: duplicating a masonry frame copies its layout, columns, and members span and column', async () => {
    const b = await openBoard(
      [frameRec({ id: 'f1', layout: 'masonry', columns: 4, width: 640, height: 420 })],
      [
        imageRec({ id: 'i1', frameId: 'f1', span: 2, column: 0 }),
        textRec({ id: 't1', frameId: 'f1', column: 2 }),
      ],
    )
    b.select('f1')
    b.editor.duplicateSelection()

    const doc = b.getDoc()
    expect(doc.frames).toHaveLength(2)
    const copyFrame = doc.frames[1] as LayoutFrameRec
    expect(copyFrame.layout).toBe('masonry')
    expect(copyFrame.columns).toBe(4)

    const copiedMembers = doc.objects.filter((o) => o.frameId === copyFrame.id) as LayoutObjectRec[]
    expect(copiedMembers).toHaveLength(2)
    const copiedImg = copiedMembers.find((o) => o.type === 'image')!
    const copiedTxt = copiedMembers.find((o) => o.type === 'text')!
    expect(copiedImg.span).toBe(2)
    expect(copiedImg.column).toBe(0)
    expect(copiedTxt.column).toBe(2)
  })

  it('Y4: copy and paste of a masonry frame keeps its layout, columns, and members span and column', async () => {
    const b = await openBoard(
      [frameRec({ id: 'f1', layout: 'masonry', columns: 4, width: 640, height: 420 })],
      [
        imageRec({ id: 'i1', frameId: 'f1', span: 2, column: 0 }),
        textRec({ id: 't1', frameId: 'f1', column: 2 }),
      ],
    )
    b.select('f1')

    const clip = new Map<string, string>()
    const dispatchClip = (type: 'copy' | 'paste') => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: {
          getData: (t: string) => clip.get(t) ?? '',
          setData: (t: string, v: string) => void clip.set(t, v),
          clearData: () => clip.clear(),
          files: [],
          items: [],
          get types() { return [...clip.keys()] },
        },
      })
      document.body.dispatchEvent(event)
    }

    dispatchClip('copy')
    dispatchClip('paste')

    const doc = b.getDoc()
    expect(doc.frames).toHaveLength(2)
    const pastedFrame = doc.frames[1] as LayoutFrameRec
    expect(pastedFrame.layout).toBe('masonry')
    expect(pastedFrame.columns).toBe(4)

    const pastedMembers = doc.objects.filter((o) => o.frameId === pastedFrame.id) as LayoutObjectRec[]
    expect(pastedMembers).toHaveLength(2)
    expect(pastedMembers.find((o) => o.type === 'image')!.span).toBe(2)
    expect(pastedMembers.find((o) => o.type === 'image')!.column).toBe(0)
    expect(pastedMembers.find((o) => o.type === 'text')!.column).toBe(2)
  })
})
