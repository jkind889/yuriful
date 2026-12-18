import { describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from './boardFile.ts'
import { createEmptyDoc, isLoadableDoc, parseDoc, parseObject, referencedAssetIds, serializeDoc, valuesEqual } from './doc.ts'
import { applyOps, diffBoards, invertOps } from './ops.ts'
import type { BoardState } from './ops.ts'
import { boardToMarkdown, readingItems } from './reading/boardToMarkdown.ts'
import { idOf } from './reading/readingViews.ts'
import { readingOrderOf } from './reading/order.ts'
import { boxOf } from './sizes.ts'
import { isVideoMime, MAX_VIDEO_KEYFRAMES, VIDEO_IDB_MAX_BYTES, VIDEO_MIME_TYPES, VIDEO_REMOTE_MAX_BYTES, VIDEO_VAULT_MAX_BYTES } from './types.ts'
import type { BoardDoc, FrameRecord, ObjectRecord, TextRecord, VideoRecord } from './types.ts'
import { imageFileName, imageNameOfFile, imageTypeOfFileName } from './vaultNames.ts'
import { wikiBoard } from './wikiIndex.ts'
import { cardNameOf } from './wires.ts'

const video = (patch: Partial<VideoRecord> = {}): VideoRecord => ({ type: 'video', id: 'v1', left: 10, top: 20, angle: 0, assetId: 'vid-1', scaleX: 0.5, scaleY: 0.5, ...patch })
const text = (patch: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id: 't1', left: 0, top: 0, angle: 0, text: 'Words', fontSize: 20, width: 200, ...patch })
const frame = (patch: Partial<FrameRecord> = {}): FrameRecord => ({ id: 'f1', name: 'Frame', left: 0, top: 0, width: 800, height: 600, ...patch })
const docOf = (objects: ObjectRecord[], extra: Partial<BoardDoc> = {}): BoardDoc => ({ ...createEmptyDoc(), title: 'Clips', objects, ...extra })
/** A video record read from raw stored fields (as a load reads it). */
const read = (raw: Record<string, unknown>) => parseObject({ type: 'video', id: 'v1', left: 0, top: 0, angle: 0, assetId: 'vid-1', scaleX: 1, scaleY: 1, ...raw })
const stateOf = (doc: BoardDoc): BoardState => ({ title: doc.title, frames: doc.frames, objects: doc.objects, ...(doc.wires && { wires: doc.wires }) })

describe('video constants and types', () => {
  it('has the agreed limits and types', () => {
    expect(VIDEO_MIME_TYPES).toEqual(['video/mp4', 'video/webm'])
    expect(VIDEO_VAULT_MAX_BYTES).toBe(250 * 1024 * 1024)
    expect(VIDEO_REMOTE_MAX_BYTES).toBe(100 * 1024 * 1024)
    expect(VIDEO_IDB_MAX_BYTES).toBe(50 * 1024 * 1024)
    expect(MAX_VIDEO_KEYFRAMES).toBe(8)
  })

  it.each([
    ['video/mp4', true],
    ['video/webm', true],
    ['VIDEO/MP4', true],
    [' video/webm ; codecs="vp9"', true],
    ['video/mp4;codecs=avc1', true],
    ['video/quicktime', false],
    ['video/ogg', false],
    ['image/png', false],
    ['', false],
    ['mp4', false],
  ])('isVideoMime(%j) is %s', (type, expected) => {
    expect(isVideoMime(type)).toBe(expected)
  })

  it('names video files by their type and reads their type back from the extension', () => {
    expect(imageFileName({ id: 'ab-12', name: 'Clip.mp4', type: 'video/mp4' })).toBe('Clip-ab12.mp4')
    expect(imageFileName({ id: 'ab-12', name: 'Clip', type: 'video/webm' })).toBe('Clip-ab12.webm')
    expect(imageFileName({ id: 'ab-12', name: 'Clip.mov', type: 'video/mp4; codecs=avc1' })).toBe('Clip-ab12.mp4')
    expect(imageTypeOfFileName('Clip-ab12.mp4')).toBe('video/mp4')
    expect(imageTypeOfFileName('Clip-ab12.WEBM')).toBe('video/webm')
    expect(imageNameOfFile('Clip-ab12.mp4')).toBe('Clip.mp4')
    // Images are unchanged.
    expect(imageTypeOfFileName('a-1.png')).toBe('image/png')
    expect(imageTypeOfFileName('a-1.mov')).toBe('')
  })
})

describe('parseObject: a video', () => {
  it('reads the required fields and nothing else when only they are given', () => {
    expect(read({})).toEqual({ type: 'video', id: 'v1', left: 0, top: 0, angle: 0, assetId: 'vid-1', scaleX: 1, scaleY: 1 })
  })

  it.each([
    ['an empty assetId', { assetId: '' }],
    ['a missing assetId', { assetId: undefined }],
    ['a numeric assetId', { assetId: 3 }],
    ['a zero scaleX', { scaleX: 0 }],
    ['a zero scaleY', { scaleY: 0 }],
    ['a NaN scale', { scaleX: Number.NaN }],
    ['a string scale', { scaleY: '1' }],
  ])('refuses %s', (_what, raw) => {
    expect(read(raw)).toBeNull()
  })

  it('keeps every valid optional field, and the common ones (code, lock, layout)', () => {
    const rec = read({
      code: 'AC', locked: true, span: 2, column: 1,
      posterAssetId: 'poster-1', keyframeAssetIds: ['k1', 'k2'], agentDescription: 'A wave',
      sourceWidth: 1920, sourceHeight: 1080, durationSec: 12.5, posterTimeSec: 0, loop: false, muted: false, trimStartSec: 1, trimEndSec: 9,
    })
    expect(rec).toEqual({
      type: 'video', id: 'v1', code: 'AC', left: 0, top: 0, angle: 0, assetId: 'vid-1', scaleX: 1, scaleY: 1,
      posterAssetId: 'poster-1', keyframeAssetIds: ['k1', 'k2'], agentDescription: 'A wave',
      sourceWidth: 1920, sourceHeight: 1080, durationSec: 12.5, posterTimeSec: 0, loop: false, muted: false, trimStartSec: 1, trimEndSec: 9,
      locked: true, span: 2, column: 1,
    })
  })

  it('never stores what a video would not have: no crop, pins or caption fields', () => {
    const rec = read({ crop: { x: 0, y: 0, width: 10, height: 10 }, pins: [{ id: 'p', region: { x: 0, y: 0, width: 1, height: 1 }, words: 'x' }], captionOf: 'i1', text: 'x' })
    expect(rec).toEqual({ type: 'video', id: 'v1', left: 0, top: 0, angle: 0, assetId: 'vid-1', scaleX: 1, scaleY: 1 })
  })

  it.each<[string, Record<string, unknown>, Partial<VideoRecord>]>([
    ['an empty poster id', { posterAssetId: '' }, {}],
    ['a numeric poster id', { posterAssetId: 4 }, {}],
    ['an empty description', { agentDescription: '' }, {}],
    ['a zero duration', { durationSec: 0 }, {}],
    ['a negative duration', { durationSec: -3 }, {}],
    ['an infinite duration', { durationSec: Number.POSITIVE_INFINITY }, {}],
    ['a string duration', { durationSec: '4' }, {}],
    ['a negative poster time', { posterTimeSec: -0.1 }, {}],
    ['a NaN poster time', { posterTimeSec: Number.NaN }, {}],
    ['a zero poster time (kept)', { posterTimeSec: 0 }, { posterTimeSec: 0 }],
    ['loop: true (the default)', { loop: true }, {}],
    ['loop: "false"', { loop: 'false' }, {}],
    ['loop: false (kept)', { loop: false }, { loop: false }],
    ['muted: true (the default)', { muted: true }, {}],
    ['muted: 0', { muted: 0 }, {}],
    ['muted: false (kept)', { muted: false }, { muted: false }],
    ['a zero-width source', { sourceWidth: 0, sourceHeight: 100 }, { sourceHeight: 100 }],
    ['an empty keyframe list', { keyframeAssetIds: [] }, {}],
    ['keyframes that are not a list', { keyframeAssetIds: 'k1' }, {}],
    ['keyframes with only bad ids', { keyframeAssetIds: ['', 3, null] }, {}],
    ['keyframes with repeats and bad ids', { keyframeAssetIds: ['k1', '', 'k2', 'k1', 7, 'k3', 'k2'] }, { keyframeAssetIds: ['k1', 'k2', 'k3'] }],
    ['more than eight keyframes', { keyframeAssetIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] }, { keyframeAssetIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }],
    ['repeats before the cap', { keyframeAssetIds: ['a', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }, { keyframeAssetIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }],
  ])('drops leniently: %s', (_what, raw, kept) => {
    expect(read(raw)).toEqual({ type: 'video', id: 'v1', left: 0, top: 0, angle: 0, assetId: 'vid-1', scaleX: 1, scaleY: 1, ...kept })
  })

  it.each<[string, Record<string, unknown>, Partial<VideoRecord>]>([
    ['start and end', { trimStartSec: 1, trimEndSec: 4 }, { trimStartSec: 1, trimEndSec: 4 }],
    ['start 0 and end', { trimStartSec: 0, trimEndSec: 4 }, { trimStartSec: 0, trimEndSec: 4 }],
    ['start 0 alone (trims nothing)', { trimStartSec: 0 }, {}],
    ['start alone', { trimStartSec: 2 }, { trimStartSec: 2 }],
    ['end alone', { trimEndSec: 3 }, { trimEndSec: 3 }],
    ['start after end', { trimStartSec: 5, trimEndSec: 3 }, {}],
    ['start equal to end', { trimStartSec: 3, trimEndSec: 3 }, {}],
    ['a negative start with an end', { trimStartSec: -1, trimEndSec: 3 }, { trimEndSec: 3 }],
    ['a zero end with a start', { trimStartSec: 1, trimEndSec: 0 }, { trimStartSec: 1 }],
    ['a zero end with a zero start', { trimStartSec: 0, trimEndSec: 0 }, {}],
    ['a NaN end', { trimEndSec: Number.NaN }, {}],
    ['a string start', { trimStartSec: '1', trimEndSec: 3 }, { trimEndSec: 3 }],
  ])('reads a trim: %s', (_what, raw, kept) => {
    expect(read(raw)).toEqual({ type: 'video', id: 'v1', left: 0, top: 0, angle: 0, assetId: 'vid-1', scaleX: 1, scaleY: 1, ...kept })
  })
})

describe('serializeDoc: the version 5 fence', () => {
  it('a board with a video is written as version 5 with frames always present and no empty wires', () => {
    const wire = serializeDoc(docOf([video()]))
    expect(wire.version).toBe(5)
    expect(wire).toHaveProperty('frames', [])
    expect(wire).not.toHaveProperty('wires')
    expect(isLoadableDoc(wire)).toBe(true)
  })

  it('a board with a video and a wire keeps its wires in version 5', () => {
    const doc = docOf([video(), text()], { wires: [{ id: 'w1', fromFrameId: 'v1', fromEdge: 'right', toFrameId: 't1', toEdge: 'left' }] })
    const wire = serializeDoc(doc)
    expect(wire.version).toBe(5)
    expect(wire).toHaveProperty('wires', [{ id: 'w1', fromFrameId: 'v1', fromEdge: 'right', toFrameId: 't1', toEdge: 'left' }])
    expect(parseDoc(wire)!.wires).toEqual(doc.wires)
  })

  it('a board with a video in a frame keeps its owner', () => {
    const doc = docOf([video({ frameId: 'f1' })], { frames: [frame()] })
    const back = parseDoc(serializeDoc(doc))!
    expect(back.objects[0]).toMatchObject({ type: 'video', frameId: 'f1' })
  })

  it('boards without videos are written exactly as before (versions 1 to 4)', () => {
    const plain = docOf([text()])
    expect(serializeDoc(plain).version).toBe(1)
    expect(serializeDoc({ ...plain, frames: [frame()] }).version).toBe(2)
    expect(serializeDoc(docOf([text({ surface: 'card' })])).version).toBe(3)
    const wired = docOf([text(), text({ id: 't2' })], { wires: [{ id: 'w1', fromFrameId: 't1', fromEdge: 'right', toFrameId: 't2', toEdge: 'left' }] })
    expect(serializeDoc(wired).version).toBe(4)
  })

  it('a video makes a board version 5 even when it also has wires or rich text', () => {
    const doc = docOf([video(), text({ surface: 'card' }), text({ id: 't2' })], { wires: [{ id: 'w1', fromFrameId: 't1', fromEdge: 'right', toFrameId: 't2', toEdge: 'left' }] })
    expect(serializeDoc(doc).version).toBe(5)
  })

  it('parseDoc reads version 5 and refuses one without frames or with wires that are not a list', () => {
    expect(parseDoc({ version: 5, title: 'x', frames: [], objects: [video()], viewport: { zoom: 1, panX: 0, panY: 0 } })).not.toBeNull()
    expect(parseDoc({ version: 5, title: 'x', objects: [video()], viewport: { zoom: 1, panX: 0, panY: 0 } })).toBeNull()
    expect(parseDoc({ version: 5, title: 'x', frames: [], objects: [video()], wires: 'no', viewport: { zoom: 1, panX: 0, panY: 0 } })).toBeNull()
    expect(parseDoc({ version: 6, title: 'x', frames: [], objects: [], viewport: { zoom: 1, panX: 0, panY: 0 } })).toBeNull()
  })

  it('writes a live record that is not canonical in the canonical form, the very form a load gives back', () => {
    const live = video({
      keyframeAssetIds: ['k1', 'k1', 'k2'],
      loop: true as unknown as false,
      muted: undefined,
      durationSec: -1,
      posterTimeSec: Number.NaN,
      trimStartSec: 0,
      posterAssetId: '',
      agentDescription: '',
    })
    const wire = serializeDoc(docOf([live]))
    expect(wire.objects[0]).toEqual({ type: 'video', id: 'v1', left: 10, top: 20, angle: 0, assetId: 'vid-1', scaleX: 0.5, scaleY: 0.5, keyframeAssetIds: ['k1', 'k2'] })
    const loaded = parseDoc(wire)!
    expect(valuesEqual(loaded.objects, wire.objects)).toBe(true)
    // And again: a stored board reads and writes back to the very same thing.
    expect(serializeDoc(loaded)).toEqual(wire)
  })

  it('a written video shares no list with the live board', () => {
    const live = video({ keyframeAssetIds: ['k1', 'k2'] })
    const wire = serializeDoc(docOf([live]))
    const written = wire.objects[0] as VideoRecord
    expect(written.keyframeAssetIds).toEqual(['k1', 'k2'])
    expect(written.keyframeAssetIds).not.toBe(live.keyframeAssetIds)
  })

  it('keeps a canonical video unchanged, key order included', () => {
    const live = video({ posterAssetId: 'p', keyframeAssetIds: ['k1'], loop: false, muted: false, durationSec: 3, posterTimeSec: 1, trimStartSec: 0.5, trimEndSec: 2, sourceWidth: 640, sourceHeight: 360 })
    const written = serializeDoc(docOf([live])).objects[0]!
    expect(written).toEqual(live)
    expect(Object.keys(written)).toEqual(Object.keys(live))
  })
})

describe('referencedAssetIds', () => {
  it('names a video, its poster and every keyframe, alongside images', () => {
    const ids = referencedAssetIds([
      video({ posterAssetId: 'poster-1', keyframeAssetIds: ['k1', 'k2'] }),
      video({ id: 'v2', assetId: 'vid-2' }),
      { type: 'image', id: 'i1', left: 0, top: 0, angle: 0, assetId: 'img-1', scaleX: 1, scaleY: 1 },
      text(),
    ])
    expect([...ids].sort()).toEqual(['img-1', 'k1', 'k2', 'poster-1', 'vid-1', 'vid-2'])
  })
})

describe('captions on a video', () => {
  it('a caption attaches to a video and keeps its side and position', () => {
    const doc = docOf([video(), text({ id: 'c1', captionOf: 'v1', captionSide: 'right', captionPosition: 0.25 })])
    const back = parseDoc(serializeDoc(doc))!
    expect(back.objects[1]).toMatchObject({ captionOf: 'v1', captionSide: 'right', captionPosition: 0.25 })
  })

  it('only the first caption of a video claims it, as with an image', () => {
    const doc = docOf([video(), text({ id: 'c1', captionOf: 'v1' }), text({ id: 'c2', captionOf: 'v1' })])
    const back = parseDoc(serializeDoc(doc))!
    expect(back.objects[1]).toHaveProperty('captionOf', 'v1')
    expect(back.objects[2]).not.toHaveProperty('captionOf')
  })

  it('a caption of a video in a Rows frame keeps its scale', () => {
    const doc = docOf([video({ frameId: 'f1' }), text({ id: 'c1', captionOf: 'v1', scale: 2 })], { frames: [frame({ layout: 'rows' })] })
    const back = parseDoc(serializeDoc(doc))!
    expect(back.objects[1]).toHaveProperty('scale', 2)
  })
})

describe('the board file (.board.jsonl)', () => {
  const meta = { id: 'board-1', savedBy: 'naky' }

  it('writes a video on its own line and reads it back exactly', () => {
    const v = video({ code: 'AC', posterAssetId: 'p1', keyframeAssetIds: ['k1', 'k2'], durationSec: 4, loop: false, trimStartSec: 0.5, trimEndSec: 3, sourceWidth: 1280, sourceHeight: 720 })
    const board: BoardState = { title: 'Clips', frames: [frame()], objects: [{ ...v, frameId: 'f1' }, text({ id: 'c1', captionOf: 'v1', frameId: 'f1' })] }
    const file = writeBoardFile(board, meta)!
    expect(file).not.toBeNull()
    const lines = file.trimEnd().split('\n')
    expect(lines[2]).toBe(
      '{"kind":"object","id":"v1","code":"AC","type":"video","frameId":"f1","assetId":"vid-1","left":10,"top":20,"angle":0,"scaleX":0.5,"scaleY":0.5,' +
        '"durationSec":4,"keyframeAssetIds":["k1","k2"],"loop":false,"posterAssetId":"p1","sourceHeight":720,"sourceWidth":1280,"trimEndSec":3,"trimStartSec":0.5}',
    )
    const back = readBoardFile(file)
    expect(back.ok).toBe(true)
    if (!back.ok) return
    expect(back.board.objects).toEqual(board.objects)
    expect(writeBoardFile(back.board, meta)).toBe(file)
  })

  it('a file whose video line cannot be loaded is unreadable and says which line', () => {
    const file = writeBoardFile({ title: 'Clips', frames: [], objects: [video()] }, meta)!
    const broken = file.replace('"assetId":"vid-1"', '"assetId":""')
    const back = readBoardFile(broken)
    expect(back).toEqual({ ok: false, reason: 'unreadable', detail: 'line 2: this item cannot be loaded' })
  })
})

describe('operations on videos', () => {
  const before = docOf([video({ posterAssetId: 'p1', keyframeAssetIds: ['k1'] }), text()])
  const changes: Array<[string, (v: VideoRecord) => void]> = [
    ['trim set', (v) => Object.assign(v, { trimStartSec: 1, trimEndSec: 3 })],
    ['loop off', (v) => Object.assign(v, { loop: false })],
    ['muted off', (v) => Object.assign(v, { muted: false })],
    ['poster replaced', (v) => Object.assign(v, { posterAssetId: 'p2', posterTimeSec: 2.5 })],
    ['keyframes replaced', (v) => Object.assign(v, { keyframeAssetIds: ['k2', 'k3'] })],
    ['keyframes removed', (v) => delete v.keyframeAssetIds],
    ['moved and scaled', (v) => Object.assign(v, { left: 300, top: 40, scaleX: 1, scaleY: 1, angle: 15 })],
    ['described', (v) => Object.assign(v, { agentDescription: 'Waves at dusk' })],
  ]

  it.each(changes)('diffBoards, applyOps and invertOps round-trip a change: %s', (_what, change) => {
    const after: BoardDoc = structuredClone(before)
    change(after.objects[0] as VideoRecord)
    const a = stateOf(parseDoc(serializeDoc(before))!)
    const b = stateOf(parseDoc(serializeDoc(after))!)
    const ops = diffBoards(a, b)
    expect(ops.length).toBeGreaterThan(0)
    expect(valuesEqual(applyOps(a, ops).objects, b.objects)).toBe(true)
    expect(valuesEqual(applyOps(b, invertOps(ops)).objects, a.objects)).toBe(true)
  })

  it('adding and removing a video round-trips', () => {
    const a = stateOf(docOf([text()]))
    const b = stateOf(docOf([text(), video({ keyframeAssetIds: ['k1'], loop: false })]))
    const ops = diffBoards(a, b)
    expect(valuesEqual(applyOps(a, ops), b)).toBe(true)
    expect(valuesEqual(applyOps(b, invertOps(ops)), a)).toBe(true)
  })

  it('a video replaced by an image of the same id is a replacement, not a field change', () => {
    const a = stateOf(docOf([video()]))
    const b = stateOf(docOf([{ type: 'image', id: 'v1', left: 10, top: 20, angle: 0, assetId: 'vid-1', scaleX: 0.5, scaleY: 0.5 }]))
    const ops = diffBoards(a, b)
    expect(valuesEqual(applyOps(a, ops), b)).toBe(true)
    expect(valuesEqual(applyOps(b, invertOps(ops)), a)).toBe(true)
  })
})

describe('reading a board with a video', () => {
  const doc = docOf([video({ code: 'VV', durationSec: 12.34, sourceWidth: 400, sourceHeight: 200 }), text({ id: 'c1', captionOf: 'v1', top: 120 })])

  it('the reading form writes the video with its file and length, then its caption', () => {
    const md = boardToMarkdown(doc, { file: 'Clips.board.jsonl', imageFiles: new Map([['vid-1', 'Waves-vid1.mp4']]), order: readingOrderOf(doc) })
    expect(md).toContain('Video: [Waves.mp4](<../assets/Waves-vid1.mp4>)\nLength: 12.3 s\n[VV] ^v1')
    expect(md).toContain('*Caption:*')
  })

  it('a video whose file is missing says so', () => {
    const md = boardToMarkdown(doc, { file: 'Clips.board.jsonl', imageFiles: new Map([['vid-1', null]]), order: readingOrderOf(doc) })
    expect(md).toContain('*(video: file missing)*\n[VV] ^v1')
  })

  it('the reading items name the video by its id, with its caption after it', () => {
    const items = readingItems(doc, readingOrderOf(doc))
    expect(items.map((i) => i.kind)).toEqual(['video', 'caption'])
    expect(idOf(items[0]!)).toBe('v1')
  })

  it('a video is named "Video" at the end of a wire and in the wiki index when nothing else names it', () => {
    expect(cardNameOf(video())).toBe('Video')
    expect(cardNameOf(video({ agentDescription: 'Waves' }))).toBe('Waves')
    expect(wikiBoard('b', 'Clips.board.jsonl', 'Clips', { frames: [], objects: [video({ code: 'VV' })] }).cards[0]!.label).toBe('Video VV')
  })

  it('its box is its source size times its scale, like an uncropped image', () => {
    expect(boxOf(doc.objects[0]!, doc)).toEqual({ left: 10, top: 20, right: 210, bottom: 120 })
  })
})
