/**
 * Unit tests for rule 12a ("A pasted image's name") through the existing `Editor` and
 * `BoardStore` interfaces (docs/agent-canvas-slice-2-plan.md, rule 12a and "Worked examples:
 * file names"). No new interfaces are assumed or invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, FrameRecord, ImageRecord } from '../model/types.ts'
import { pastedImageName } from '../model/vaultNames.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, dragBy, press, release } from './testing/drive.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

interface ClipItemLike {
  kind: 'file' | 'string'
  type: string
  getAsFile: () => File | null
}

function pasteFiles(files: File[], target: EventTarget = document.body): boolean {
  const items: ClipItemLike[] = files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file }))
  const clipboardData = {
    getData: () => '',
    setData: () => {},
    clearData: () => {},
    files,
    items,
    types: ['Files'],
  }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

const imageFile = (name: string, type = 'image/png', seed = 1) =>
  new File([new Uint8Array([137, 80, 78, 71, seed])], name, { type })

const settleAsync = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => {
      const ch = new MessageChannel()
      ch.port1.onmessage = () => resolve()
      ch.port2.postMessage(null)
    })
  }
}

const F = (id: string, left: number, top: number, name: string, width = 400, height = 300): FrameRecord => ({
  id,
  name,
  left,
  top,
  width,
  height,
})

let host: HTMLDivElement
const editors: Editor[] = []
let restoreLayout = () => {}

beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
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

async function makeEditor(title: string, frames: FrameRecord[] = []) {
  const doc: BoardDoc = { ...createEmptyDoc(), title, frames, objects: [] }
  const store = new SpyStore({ doc, assets: new Map() })
  store.holdLoad = false
  const assetCache = new FakeAssets()
  const editor = new Editor(host, store, assetCache, undefined, { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  await editor.init()

  const canvas = canvasOf(editor)
  const getDoc = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
  const obj = (id: string): FakeObject => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`no object ${id}`)
    return found
  }
  const pointAt = (clientX: number, clientY: number) =>
    host.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX, clientY }))
  const lastImage = (): ImageRecord => {
    const images = getDoc().objects.filter((o): o is ImageRecord => o.type === 'image')
    const last = images.at(-1)
    if (!last) throw new Error('expected at least one image on the board')
    return last
  }

  return { editor, store, assetCache, canvas, getDoc, obj, pointAt, lastImage }
}

describe('pasted image names (rule 12a)', () => {
  it('rule 12a: pasting image.png outside any frame names it pastedImageName(boardTitle, null) + .png', async () => {
    const cases: ReadonlyArray<[boardTitle: string, expected: string]> = [
      ['Moodboard', 'moodboard.png'],
      ['Untitled board', 'untitled-board.png'],
      ['ジャケット案', 'ジャケット案.png'],
    ]

    for (const [boardTitle, expected] of cases) {
      const b = await makeEditor(boardTitle, [F('H', 100, 100, 'Hero')])
      b.pointAt(800, 500) // outside frame H
      expect(pasteFiles([imageFile('image.png')])).toBe(true)
      await settleAsync()

      const img = b.lastImage()
      expect(img.frameId).toBeUndefined()
      expect(b.assetCache.bytes(img.assetId)?.name).toBe(expected)
      expect(expected).toBe(`${pastedImageName(boardTitle, null)}.png`)
    }
  })

  it('rule 12a: pasting image.png into a named frame names it pastedImageName(boardTitle, frameName) + .png', async () => {
    const cases: ReadonlyArray<[boardTitle: string, frameName: string, expected: string]> = [
      ['Moodboard', 'Hero', 'moodboard-hero.png'],
      ['Album review: Blonde', 'Type & colour', 'album-review-blonde-type-colour.png'],
      ['Moodboard', 'Frame 3', 'moodboard-frame-3.png'],
    ]

    for (const [boardTitle, frameName, expected] of cases) {
      const b = await makeEditor(boardTitle, [F('F1', 100, 100, frameName, 400, 300)])
      b.pointAt(300, 250) // squarely inside F1
      expect(pasteFiles([imageFile('image.png')])).toBe(true)
      await settleAsync()

      const img = b.lastImage()
      expect(img.frameId).toBe('F1')
      expect(b.assetCache.bytes(img.assetId)?.name).toBe(expected)
      expect(expected).toBe(`${pastedImageName(boardTitle, frameName)}.png`)
    }
  })

  it('rule 12a: the pasted image name is given once at paste time and does not change when the board or frame is renamed or the image moves', async () => {
    const b = await makeEditor('Moodboard', [
      F('H', 100, 100, 'Hero', 400, 300),
      F('O', 700, 100, 'Other', 400, 300),
    ])
    b.pointAt(300, 250)
    expect(pasteFiles([imageFile('image.png')])).toBe(true)
    await settleAsync()

    const img = b.lastImage()
    expect(img.frameId).toBe('H')
    expect(b.assetCache.bytes(img.assetId)?.name).toBe('moodboard-hero.png')

    // Rename the board and the frame, and drag the image into the other frame.
    b.editor.setTitle('Renamed Board')
    b.canvas.setActiveObject(b.obj('H'))
    expect(b.editor.renameFrame('Renamed Frame')).toBe('Renamed Frame')

    const imgObj = b.obj(img.id)
    b.canvas.setActiveObject(imgObj)
    const tx = press(b.canvas, imgObj)
    dragBy(b.canvas, tx, 600, 0)
    release(b.canvas, tx)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(b.store.saves.length).toBeGreaterThan(0)
    expect(b.getDoc().objects.find((o) => o.id === img.id)?.frameId).toBe('O')
    expect(b.assetCache.bytes(img.assetId)?.name).toBe('moodboard-hero.png')
  })

  it('rule 12a: a pasted file arriving with any name other than exact image.png keeps its own name', async () => {
    const b = await makeEditor('Moodboard', [F('H', 100, 100, 'Hero', 400, 300)])
    const cases: ReadonlyArray<[name: string, type: string]> = [
      ['IMG_2041.JPG', 'image/jpeg'],
      ['screenshot.png', 'image/png'],
      ['Image.png', 'image/png'],
    ]

    for (const [index, [name, type]] of cases.entries()) {
      b.pointAt(300, 250)
      expect(pasteFiles([imageFile(name, type, index + 2)])).toBe(true)
      await settleAsync()
      const img = b.lastImage()
      expect(b.assetCache.bytes(img.assetId)?.name).toBe(name)
    }
  })

  it('rule 12a: a dropped or chosen file named image.png keeps its name (only pasted image.png is renamed)', async () => {
    const b = await makeEditor('Moodboard', [F('H', 100, 100, 'Hero', 400, 300)])

    // Dropped onto frame H (fromPaste is false/omitted).
    await b.editor.addImageFiles([imageFile('image.png', 'image/png', 10)], { clientX: 300, clientY: 250 })
    const dropped = b.lastImage()
    expect(b.assetCache.bytes(dropped.assetId)?.name).toBe('image.png')

    // Chosen via file picker (no drop point, fromPaste omitted).
    await b.editor.addImageFiles([imageFile('image.png', 'image/png', 11)])
    const chosen = b.lastImage()
    expect(b.assetCache.bytes(chosen.assetId)?.name).toBe('image.png')
  })
})
