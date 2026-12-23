// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PictureSource } from '../editor/renderFrameBitmap.ts'
import { DEFAULT_BOARD_STYLE } from '../model/appearance.ts'
import { boxOf } from '../model/sizes.ts'
import {
  DOC_VERSION, type BoardDoc, type FrameRecord, type ImageRecord, type ObjectRecord, type TextRecord, type VideoRecord,
} from '../model/types.ts'
import { checkPreview, type ProposalScope } from './previewChecks.ts'
import type { MeasuredBox } from './protocol.ts'

const frame: FrameRecord = { id: 'f', name: 'Hero', left: 0, top: 0, width: 400, height: 200 }
const detail: FrameRecord = { ...frame, id: 'g', name: 'Detail', top: 300 }
const text: TextRecord = {
  id: 't', type: 'text', text: 'Opening', left: 20, top: 20, angle: 0, fontSize: 16, width: 160, drawnHeight: 40,
}
const other: TextRecord = { ...text, id: 'u', text: 'Closing', top: 100 }
const photo: ImageRecord = {
  id: 'i', type: 'image', assetId: 'file', agentDescription: 'Flowers', left: 20, top: 20, angle: 0,
  sourceWidth: 160, sourceHeight: 40, scaleX: 1, scaleY: 1,
}
const video: VideoRecord = { ...photo, type: 'video', id: 'v', agentDescription: 'Water', posterAssetId: 'poster' }
const clear = { refusals: [], warnings: [] }
const scope = (...ids: string[]) => ({ ids: new Set(ids) })
function board(objects: ObjectRecord[] = [], frames: FrameRecord[] = [], background = DEFAULT_BOARD_STYLE.background): BoardDoc {
  return {
    version: DOC_VERSION, title: 'Test', viewport: { zoom: 1, panX: 0, panY: 0 },
    appearance: { style: { ...DEFAULT_BOARD_STYLE, background } }, objects, frames,
  }
}

async function check(doc: BoardDoc, changes?: ProposalScope, failed: string[] = [], images = new Map<string, PictureSource>()) {
  const boxes: MeasuredBox[] = [
    ...doc.frames.map(f => ({ id: f.id, kind: 'frame' as const, ...boxOf(f, doc) })),
    ...doc.objects.map(o => ({ id: o.id, kind: o.type, frameId: o.frameId, ...boxOf(o, doc) })),
  ]
  const result = await checkPreview(doc, boxes, images, new Set(failed), changes)
  for (const warning of result.warnings) expect(warning).toMatch(/“.+”.*(\d|fill \S+).*Fine if intended\.$/)
  return result
}

afterEach(() => vi.restoreAllMocks())

describe('measured geometry', () => {
  it.each([text, photo, video])('checks $type edges both for changed cards and for a shrinking frame', async card => {
    const inside = { ...card, frameId: frame.id, left: 241 }
    const before = board([inside], [frame])
    expect(await check(before)).toEqual(clear)
    const moved = board([{ ...inside, left: 241.01 }], [frame])
    const shrunk = board([inside], [{ ...frame, width: 399 }])
    const refusal = [expect.stringContaining('extends past frame “Hero”')]
    expect((await check(moved, scope(card.id))).refusals).toEqual(refusal)
    expect((await check(shrunk, { ...scope(frame.id), before })).refusals).toEqual(refusal)
    expect((await check(moved, scope(frame.id))).refusals).toEqual(refusal)
  })

  it('uses membership for overflow, not geometric intersection with an unrelated frame', async () => {
    expect(await check(board([{ ...photo, left: -50 }], [frame]))).toEqual(clear)
    expect((await check(board([{ ...text, frameId: 'f', top: 161.1 }], [frame]))).refusals).toHaveLength(1)
  })

  it('requires more than one pixel on both axes for text collisions, including across scopes', async () => {
    const pair = (left: number, top: number) => board([text, { ...other, frameId: 'f', left, top }], [frame])
    expect(await check(pair(179, 20))).toEqual(clear)
    expect(await check(pair(20, 59))).toEqual(clear)
    expect((await check(pair(178.9, 58.9), scope(other.id))).refusals).toEqual(['Text “Closing” overlaps text “Opening”.'])
    expect((await check(pair(20, 20))).refusals).toHaveLength(1)
  })

  it.each([
    [198, 0, 'overlaps'], [199, 0, 'for its name'], [235.99, 398, 'for its name'],
    [236, 0, ''], [200, 399, ''], [20, 399, ''],
  ] as const)('checks lower title clearance at top %d and left %d in either paint order', async (top, left, problem) => {
    const lower = { ...detail, top, left }
    for (const frames of [[frame, lower], [lower, frame]]) {
      const result = await check(board([], frames), scope(frame.id))
      expect(result.refusals).toEqual(problem ? [expect.stringContaining(problem)] : [])
    }
  })

  it('names failed pictures and posters once per failed asset, even if a submission has no remaining card', async () => {
    const result = await check(board([photo, video]), undefined, ['file', 'poster', 'removed'])
    expect(result.refusals).toEqual([
      'Picture “Flowers” did not load.', 'Picture “Water” did not load.', 'Picture “removed” did not load.',
    ])
  })

  it('leaves empty frame space, ragged rows and unusual readable colours alone', async () => {
    const objects = [photo, { ...video, left: 205, sourceHeight: 75 }].map(o => ({ ...o, frameId: frame.id }))
    expect(await check(board(objects, [frame]))).toEqual(clear)
    expect(await check(board([{ ...text, color: '#501042' }], [{ ...frame, fill: '#ddff00' }]))).toEqual(clear)
  })

  it('does not refuse or warn about pre-existing overlap or edge offset on a color-only restyle', async () => {
    const a = { ...text, id: 'a', text: 'First', left: 20, top: 20 }
    const b = { ...other, id: 'b', text: 'Second', left: 30, top: 24 }
    const before = board([a, b], [frame])
    const after = board([{ ...a, color: '#112233' }, b], [frame])
    const res = await check(after, { ids: new Set(['a']), before, restyled: new Set(['a']) })
    expect(res.refusals).toEqual([])
    expect(res.warnings.some(w => w.includes('edge is'))).toBe(false)
  })

  it('refuses when moving a loose card into a smaller frame leaves it crossing the frame edge', async () => {
    const small: FrameRecord = { id: 'small', name: 'Small', left: 0, top: 0, width: 150, height: 150 }
    const loose: TextRecord = { ...text, id: 'wide', text: 'Wide card', left: 300, top: 20, width: 350 }
    const before = board([loose], [small])
    const after = board([{ ...loose, frameId: 'small', left: 20, top: 20 }], [small])
    const res = await check(after, { ids: new Set(['wide']), before })
    expect(res.refusals).toEqual(['Text “Wide card” extends past frame “Small”.'])
  })

  it('refuses when deleting a dark picture leaves white bare text unreadable against a light board', async () => {
    const white = { ...text, id: 'w', text: 'Caption over dark', color: '#ffffff' }
    const before = board([photo, white], [], '#ffffff')
    const after = board([white], [], '#ffffff')
    const read = vi.fn(() => ({ data: new Uint8ClampedArray(96 * 96 * 4).fill(0) }))
    const ctx = {
      setTransform: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(),
      drawImage: vi.fn(), scale: vi.fn(), getImageData: read,
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    const image = new Image()
    Object.defineProperties(image, { naturalWidth: { value: 160 }, naturalHeight: { value: 40 } })
    const res = await check(after, { ids: new Set(), before }, [], new Map([['file', image]]))
    expect(res.refusals).toEqual(['Text “Caption over dark” has contrast 1.0:1. It needs 4.5:1.'])
  })
})

describe('contrast', () => {
  it('uses the exact board, frame and paper colours, including dark paper and caption overrides', async () => {
    for (const doc of [
      board([{ ...text, color: '#f1f3f8' }]),
      board([{ ...text, color: '#ffffff' }], [frame], '#000000'),
      board([{ ...text, color: '#fffdf8', surface: 'card' }], [], '#000000'),
      board([{ ...text, captionBackground: '#1d2230' }]),
      board([{ ...text, surface: 'card', captionBackground: '#1d2230' }]),
      board([text], [{ ...frame, fill: 'transparent' }], '#1d2230'),
      board([text], [{ ...frame, fill: '#1d2230' }]),
    ]) {
      expect((await check(doc)).refusals).toEqual(['Text “Opening” has contrast 1.0:1. It needs 4.5:1.'])
    }
    expect(await check(board([{ ...text, color: '#ffffff', surface: 'card' }]))).toEqual(clear)
    expect(await check(board([{ ...text, color: '#ffffff' }], [{ ...frame, fill: 'transparent' }], '#000000'))).toEqual(clear)
  })

  it('uses the smallest rendered type including Rows scale, compact headings and nested blocks', async () => {
    const gray = { ...text, color: '#888888' }
    const test = (changes: Partial<TextRecord>) => check(board([{ ...gray, ...changes }], [frame]))
    expect((await test({ fontSize: 23.99 })).refusals).toEqual(['Text “Opening” has contrast 3.5:1. It needs 4.5:1.'])
    expect((await test({ color: '#777777' })).refusals).toEqual(['Text “Opening” has contrast 4.48:1. It needs 4.5:1.'])
    expect(await test({ fontSize: 24 })).toEqual(clear)
    expect(await test({ scale: 1.5 })).toEqual(clear)
    expect(await test({ headings: [2] })).toEqual(clear)
    expect((await test({ headings: [3] })).refusals).toHaveLength(1)
    expect((await test({ headings: [1], text: 'Title\nBody' })).refusals).toHaveLength(1)
    const heading = { type: 'heading', level: 1, content: [{ text: 'Opening' }] } as const
    const title = { ...heading, content: [...heading.content] }
    expect(await test({ blocks: [{ type: 'blockquote', blocks: [title] }] })).toEqual(clear)
    expect((await test({ text: 'Opening\nBody', blocks: [title, { type: 'paragraph', content: [{ text: 'Body' }] }] })).refusals).toHaveLength(1)
    expect((await test({ fontSize: 24, color: '#ffffff' })).refusals).toEqual(['Text “Opening” has contrast 1.0:1. It needs 3:1.'])
  })

  it('samples only pictures under bare text and uses median luminance, never treating pictures as text collisions', async () => {
    const read = vi.fn(() => ({ data: new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255]) }))
    const ctx = {
      setTransform: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(),
      drawImage: vi.fn(), scale: vi.fn(), getImageData: read,
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    const image = new Image()
    Object.defineProperties(image, { naturalWidth: { value: 160 }, naturalHeight: { value: 40 } })
    const images = new Map([['file', image]])
    const above = { ...photo, id: 'above' }
    const white = { ...text, color: '#ffffff' }
    expect(await check(board([photo, white, above]), undefined, [], images)).toEqual(clear)
    expect(ctx.drawImage).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith(0, 0, 64, 16)
    expect((await check(board([photo, { ...text, color: '#000000' }]), undefined, [], images)).refusals).toHaveLength(1)
    expect(await check(board([text, photo]))).toEqual(clear)
    expect(await check(board([photo, { ...text, captionBackground: '#ffffff' }]))).toEqual(clear)
    expect(await check(board([photo, { ...text, surface: 'card' }]))).toEqual(clear)
    expect(read).toHaveBeenCalledTimes(2)
    Reflect.deleteProperty(ctx, 'getImageData')
    expect(await check(board([photo, text]))).toEqual(clear)
  })
})

describe('non-blocking warnings', () => {
  it('names only singleton fills and styles, with explicit defaults and case folded', async () => {
    const frames = [{ ...frame, fill: '#223344' }, { ...detail, fill: '#aabbcc' }, { ...detail, id: 'h', top: 600, fill: '#AABBCC' }]
    const objects: TextRecord[] = [
      { ...text, font: 'mono', color: '#001122', surface: 'card', captionBackground: '#FFFFFF' },
      other, { ...other, id: 'third', top: 160, color: '#1D2230', font: 'sans' },
    ]
    const result = await check(board(objects, frames.map(f => ({ ...f, left: 500 }))))
    expect(result).toEqual({ refusals: [], warnings: [
      'Frame “Hero” uses fill #223344, which no other frame on the board uses. Fine if intended.',
      'Text “Opening” uses mono, 16 px, #001122, paper, #ffffff background, unlike any other text box on the board. Fine if intended.',
    ] })
    expect(await check(board([text, other], [frame, detail]))).toEqual(clear)
    expect((await check(board([], [frame, { ...detail, fill: '#223344' }]))).warnings).toHaveLength(2)
  })

  it('measures wrapped body lines, excluding captions, pure headings and short text', async () => {
    const narrow = { ...text, text: 'Opening with a small body of readable text', drawnHeight: 45 }
    const result = await check(board([narrow]))
    expect(result).toEqual({ refusals: [], warnings: [
      'Text “Opening with a small body of readab…” averages 21 characters a line (160 px wide). Fine if intended.',
    ] })
    expect(await check(board([{ ...narrow, captionOf: 'i' }]))).toEqual(clear)
    expect(await check(board([{ ...narrow, headings: [1] }]))).toEqual(clear)
    expect(await check(board([{ ...narrow, text: 'a'.repeat(29) }]))).toEqual(clear)
    expect(await check(board([{ ...narrow, text: 'a'.repeat(60) }]))).toEqual(clear)
    expect(await check(board([{ ...narrow, text: 'a'.repeat(30), minHeight: 200 }]))).toEqual(clear)
    expect(document.querySelector('.scene-text-body')).toBeNull()
  })

  it('counts paragraph lines independently of heading height and fixed card height', async () => {
    vi.spyOn(HTMLParagraphElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 60))
    const css = document.createElement('style')
    css.textContent = '.scene-text-body p { line-height: 20px }'
    document.head.append(css)
    try {
      const mixed = { ...text, headings: [1], text: 'Title\n' + 'a'.repeat(60), height: 300 }
      expect((await check(board([mixed]))).warnings).toEqual([expect.stringContaining('averages 20 characters a line')])
    } finally {
      css.remove()
    }
  })

  it('reports each near edge once per pair within 240 px, excluding exact matches and different owners', async () => {
    const near = { ...detail, left: 6, top: 440, width: 406 }
    expect((await check(board([], [frame, near]))).warnings).toEqual([
      'Frame “Hero” left edge is 6 px from “Detail” (0 vs 6). Fine if intended.',
      'Frame “Hero” right edge is 12 px from “Detail” (400 vs 412). Fine if intended.',
    ])
    expect(await check(board([], [frame, { ...near, top: 440.01 }]))).toEqual(clear)
    expect(await check(board([], [frame, { ...near, left: 0.5, width: 412 }]))).toEqual(clear)
    const sibling = { ...photo, left: 200, top: 20.75, sourceHeight: 39.25 }
    expect((await check(board([sibling, text]), scope(text.id))).warnings).toEqual([
      'Text “Opening” top edge is 0.75 px from “Flowers” (20 vs 20.75). Fine if intended.',
    ])
    expect(await check(board([{ ...sibling, frameId: frame.id }, text], [frame]))).toEqual(clear)
  })
})

describe('proposal scope', () => {
  it('ignores untouched overflow, collisions, low contrast, odd styles and narrow paragraphs', async () => {
    const before = board([
      { ...text, frameId: 'f', left: -5, text: 'Already very long words in a narrow space', color: '#ffffff' },
      { ...other, top: 25 },
    ], [frame, { ...detail, top: 5, fill: '#eeeeee' }])
    const added = { ...photo, left: 1000, top: 1000 }
    const after = { ...before, objects: [...before.objects, added] }
    expect((await check(before)).refusals.length).toBeGreaterThanOrEqual(4)
    expect(await check(after, { ...scope(added.id), before })).toEqual(clear)
    expect(await check(before, scope())).toEqual(clear)
  })

  it('warns about added and restyled items only, comparing against all existing styles', async () => {
    const before = board([text, other], [frame, detail])
    const moved = { ...text, top: 40, color: '#001122' }
    const dark = { ...detail, fill: '#223344' }
    const after = board([moved, other], [frame, dark])
    const changes = { ...scope(moved.id, dark.id), before }
    expect(await check(after, scope(moved.id, dark.id))).toEqual(clear)
    expect(await check(after, changes)).toEqual(clear)
    const styled = await check(after, { ...changes, restyled: changes.ids })
    expect(styled.warnings).toEqual([expect.stringContaining('“Detail”'), expect.stringContaining('“Opening”')])
    expect((await check(after, { ...changes, before: board([other], [frame]) })).warnings).toEqual(styled.warnings)
    expect(await check(after, { ...changes, before: after, restyled: changes.ids })).toEqual(clear)
  })

  it('checks new contrast failures on existing text after a changed fill without reviving old failures', async () => {
    const before = board([text, { ...other, color: '#999999' }], [frame])
    const after = board(before.objects, [{ ...frame, fill: '#666666' }])
    const result = await check(after, { ...scope(frame.id), before, restyled: new Set([frame.id]) })
    expect(result.refusals).toEqual([expect.stringContaining('“Opening”')])
  })

  it('detects a collision after a frame carries its member into an existing card', async () => {
    const member = { ...text, frameId: frame.id }
    const before = board([member, { ...other, top: 300 }], [frame])
    const after = board([{ ...member, top: 300 }, before.objects[1]!], [{ ...frame, top: 280 }])
    expect((await check(after, { ...scope(frame.id), before })).refusals).toEqual(['Text “Opening” overlaps text “Closing”.'])
  })
})
