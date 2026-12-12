/**
 * Rule tests for Step 8d: stored Rows layout fields (docs/agent-canvas-slice-8-plan.md,
 * rules R2, R5, Z1). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from './boardFile.ts'
import { createEmptyDoc, isLoadableDoc, parseDoc, sceneEqual, serializeDoc } from './doc.ts'
import type { FrameLayout } from './frameLayout.ts'
import { applyOps, diffBoards, invertOps } from './ops.ts'
import type { BoardState } from './ops.ts'
import type { BoardDoc, FrameRecord, ImageRecord, TextRecord } from './types.ts'

// Local type extensions until Step 8d adds `rowSize` to FrameRecord and `scale` to TextRecord.
type RowSize = 'small' | 'large'
type RowsFrameRec = FrameRecord & { rowSize?: RowSize }
type ScaledTextRec = TextRecord & { scale?: number }
type RowsObjectRec = ImageRecord | ScaledTextRec

const baseFrame = (patch: Record<string, unknown> = {}): RowsFrameRec =>
  ({ id: 'f1', name: 'Wall', left: 10, top: 20, width: 640, height: 480, ...patch }) as RowsFrameRec

const baseImage = (patch: Record<string, unknown> = {}): ImageRecord =>
  ({ type: 'image', id: 'i1', left: 20, top: 30, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, ...patch }) as ImageRecord

const baseText = (patch: Record<string, unknown> = {}): ScaledTextRec =>
  ({ type: 'text', id: 't1', left: 20, top: 180, angle: 0, text: 'Sleeve notes', fontSize: 16, width: 200, ...patch }) as ScaledTextRec

const baseRichText = (patch: Record<string, unknown> = {}): ScaledTextRec =>
  ({
    type: 'text',
    id: 'rt1',
    left: 20,
    top: 260,
    angle: 0,
    text: 'Track 1',
    fontSize: 18,
    width: 220,
    height: 120,
    surface: 'card' as const,
    blocks: [{ type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Track 1' }] }] }] }],
    ...patch,
  }) as ScaledTextRec

const wire = (doc: BoardDoc): Record<string, unknown> => JSON.parse(JSON.stringify(serializeDoc(doc))) as Record<string, unknown>

const framedDoc = (frames: RowsFrameRec[], objects: RowsObjectRec[]): BoardDoc => ({
  ...createEmptyDoc(),
  title: 'Rows board',
  frames,
  objects,
})

const boardStateOf = (doc: BoardDoc): BoardState => ({
  title: doc.title,
  frames: doc.frames,
  objects: doc.objects,
  ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
  ...(doc.appearance && { appearance: doc.appearance }),
})

// ---- R2, Z1: FrameRecord.rowSize ------------------------------------------------------------

describe('R2, Z1: frame rowSize field in parseDoc, serializeDoc, boardFile and ops', () => {
  it('R2, Z1: "small" and "large" round-trip across wire versions 2, 3 and 4, with any layout or freeform', () => {
    for (const rowSize of ['small', 'large'] as const) {
      for (const layout of [undefined, 'column', 'grid', 'masonry', 'rows'] as Array<FrameLayout | undefined>) {
        const f = baseFrame({ ...(layout !== undefined && { layout }), rowSize })

        // Wire version 2
        const docV2 = framedDoc([f], [baseImage({ frameId: 'f1' })])
        const rawV2 = wire(docV2)
        expect(rawV2.version, `v2 ${String(layout)}/${rowSize}`).toBe(2)
        const parsedV2 = parseDoc(rawV2)
        expect(parsedV2, `parse v2 ${String(layout)}/${rowSize}`).not.toBeNull()
        expect(isLoadableDoc(rawV2)).toBe(true)
        expect((parsedV2!.frames[0] as RowsFrameRec).rowSize, `v2 ${String(layout)}/${rowSize}`).toBe(rowSize)

        // Wire version 3 (rich text fence)
        const docV3 = framedDoc([f], [baseRichText({ frameId: 'f1' })])
        const rawV3 = wire(docV3)
        expect(rawV3.version, `v3 ${String(layout)}/${rowSize}`).toBe(3)
        const parsedV3 = parseDoc(rawV3)
        expect((parsedV3?.frames[0] as RowsFrameRec)?.rowSize, `v3 ${String(layout)}/${rowSize}`).toBe(rowSize)

        // Wire version 4 (frame wires)
        const f2 = baseFrame({ id: 'f2', name: 'Other', left: 720 })
        const docV4: BoardDoc = {
          ...framedDoc([f, f2], [baseImage({ frameId: 'f1' })]),
          wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left' }],
        }
        const rawV4 = wire(docV4)
        expect(rawV4.version, `v4 ${String(layout)}/${rowSize}`).toBe(4)
        const parsedV4 = parseDoc(rawV4)
        expect((parsedV4?.frames[0] as RowsFrameRec)?.rowSize, `v4 ${String(layout)}/${rowSize}`).toBe(rowSize)
        expect(Object.prototype.hasOwnProperty.call(parsedV4!.frames[1], 'rowSize')).toBe(false)
      }
    }
  })

  it('R2, Z1: "medium", numbers, wrong casings and other invalid rowSize values are dropped on load without refusing the board', () => {
    const invalid: unknown[] = ['medium', 'MEDIUM', 'SMALL', 'Large', 'xl', '', ' ', 120, 180, 240, 0, -1, Number.NaN, true, false, null, {}, ['small']]
    for (const bad of invalid) {
      const raw = {
        version: 2,
        title: 'Bad rowSize',
        frames: [{ ...baseFrame({ layout: 'rows' }), rowSize: bad }],
        objects: [],
        viewport: { zoom: 1, panX: 0, panY: 0 },
      }
      expect(isLoadableDoc(raw), `loadable rowSize=${String(bad)}`).toBe(true)
      const parsed = parseDoc(raw)
      expect(parsed, `parsed rowSize=${String(bad)}`).not.toBeNull()
      const frame = parsed!.frames[0] as RowsFrameRec
      expect(Object.prototype.hasOwnProperty.call(frame, 'rowSize'), `dropped rowSize=${String(bad)}`).toBe(false)
      expect(frame.layout, `layout kept when rowSize=${String(bad)} dropped`).toBe('rows')
    }
  })

  it('R2, Z1: absent rowSize stays absent; serializeDoc omits explicit undefined and strips invalid rowSize', () => {
    const doc = framedDoc(
      [
        baseFrame({ id: 'f-med', layout: 'rows' }),
        baseFrame({ id: 'f-undef', layout: 'rows', rowSize: undefined }),
        baseFrame({ id: 'f-bad', layout: 'rows', rowSize: 'medium' }),
        baseFrame({ id: 'f-good', layout: 'rows', rowSize: 'small' }),
      ],
      [],
    )
    const stored = serializeDoc(doc)
    expect('frames' in stored).toBe(true)
    if (!('frames' in stored)) return
    expect(Object.prototype.hasOwnProperty.call(stored.frames[0], 'rowSize')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.frames[1], 'rowSize')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.frames[2], 'rowSize')).toBe(false)
    expect((stored.frames[3] as RowsFrameRec).rowSize).toBe('small')
    const reparsed = parseDoc(JSON.parse(JSON.stringify(stored)))!
    expect(Object.prototype.hasOwnProperty.call(reparsed.frames[0], 'rowSize')).toBe(false)
    expect((reparsed.frames[3] as RowsFrameRec).rowSize).toBe('small')
  })

  it('R2, Z1: sceneEqual, boardFile and ops preserve rowSize', () => {
    const a = { frames: [baseFrame({ layout: 'rows' })], objects: [] }
    expect(sceneEqual(a, { frames: [baseFrame({ layout: 'rows', rowSize: undefined })], objects: [] })).toBe(true)
    expect(sceneEqual(a, { frames: [baseFrame({ layout: 'rows', rowSize: 'small' })], objects: [] })).toBe(false)

    const before = boardStateOf(framedDoc([baseFrame({ layout: 'rows' })], []))
    const after = boardStateOf(framedDoc([baseFrame({ layout: 'rows', rowSize: 'large' })], []))

    const text = writeBoardFile(after, { id: 'b-row-size', savedBy: 'desk' })
    expect(text).not.toBeNull()
    const read = readBoardFile(text!)
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect((read.board.frames[0] as RowsFrameRec).rowSize).toBe('large')
      // Round-trip writes what was loaded.
      expect(writeBoardFile(read.board, { id: 'b-row-size', savedBy: 'desk' })).toBe(text)
    }

    const ops = diffBoards(before, after)
    expect(ops.length).toBeGreaterThan(0)
    const applied = applyOps(before, ops)
    expect((applied.frames[0] as RowsFrameRec).rowSize).toBe('large')
    expect(sceneEqual(applyOps(applied, invertOps(ops)), before)).toBe(true)
  })
})

// ---- R5: TextRecord.scale -------------------------------------------------------------------

describe('R5: text scale field in parseDoc, serializeDoc, boardFile and ops', () => {
  it('R5: positive finite scale round-trips on compact text, rich text and caption of a picture in a Rows frame', () => {
    for (const scale of [0.25, 0.5, 1.5, 2.75]) {
      const f = baseFrame({ id: 'f-rows', layout: 'rows', rowSize: 'small' })
      const t = baseText({ id: 't1', frameId: 'f-rows', scale })
      const pic = baseImage({ id: 'p1', frameId: 'f-rows' })
      const cap = baseText({ id: 'c1', frameId: 'f-rows', captionOf: 'p1', scale })

      // Wire v2 (compact text + caption of a picture in Rows frame)
      const docV2 = framedDoc([f], [t, pic, cap])
      const rawV2 = wire(docV2)
      expect(rawV2.version).toBe(2)
      expect(isLoadableDoc(rawV2)).toBe(true)
      const parsedV2 = parseDoc(rawV2)!
      expect((parsedV2.objects[0] as ScaledTextRec).scale, `v2 text scale=${scale}`).toBe(scale)
      expect((parsedV2.objects[2] as ScaledTextRec).scale, `v2 caption scale=${scale}`).toBe(scale)
      // Round-trip writes what was loaded.
      expect(wire(parsedV2)).toEqual(rawV2)

      // Wire v3 (rich text with blocks, fixed height, paper)
      const rich = baseRichText({ id: 'rt1', frameId: 'f-rows', scale })
      const docV3 = framedDoc([f], [rich, pic, cap])
      const rawV3 = wire(docV3)
      expect(rawV3.version).toBe(3)
      expect(isLoadableDoc(rawV3)).toBe(true)
      const parsedV3 = parseDoc(rawV3)!
      expect((parsedV3.objects[0] as ScaledTextRec).scale, `v3 rich scale=${scale}`).toBe(scale)
      expect((parsedV3.objects[2] as ScaledTextRec).scale, `v3 caption scale=${scale}`).toBe(scale)
      expect(wire(parsedV3)).toEqual(rawV3)
    }
  })

  it('R5: caption whose picture belongs to a Rows frame keeps scale even when the caption appears before its picture in objects', () => {
    const raw = {
      version: 2,
      title: 'Caption before picture',
      frames: [baseFrame({ id: 'f-rows', layout: 'rows' })],
      objects: [
        baseText({ id: 'c1', frameId: 'f-rows', captionOf: 'p1', scale: 1.4 }),
        baseImage({ id: 'p1', frameId: 'f-rows' }),
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    const parsed = parseDoc(raw)
    expect(parsed).not.toBeNull()
    expect((parsed!.objects[0] as ScaledTextRec).scale).toBe(1.4)
  })

  it('R5: zero, negative, non-finite and non-number scale values are dropped on load without refusing the board', () => {
    const invalid: unknown[] = [0, -0, -1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1.5', '1', '', true, false, null, {}, [1.5]]
    for (const bad of invalid) {
      const raw = {
        version: 3,
        title: 'Bad scale',
        frames: [baseFrame({ id: 'f-rows', layout: 'rows' })],
        objects: [
          { ...baseText({ id: 't1', frameId: 'f-rows' }), scale: bad },
          { ...baseRichText({ id: 'rt1', frameId: 'f-rows' }), scale: bad },
          { ...baseImage({ id: 'p1', frameId: 'f-rows' }), scale: bad },
          { ...baseText({ id: 'c1', frameId: 'f-rows', captionOf: 'p1' }), scale: bad },
        ],
        viewport: { zoom: 1, panX: 0, panY: 0 },
      }
      expect(isLoadableDoc(raw), `loadable scale=${String(bad)}`).toBe(true)
      const parsed = parseDoc(raw)
      expect(parsed, `parsed scale=${String(bad)}`).not.toBeNull()
      for (const o of parsed!.objects) {
        expect(Object.prototype.hasOwnProperty.call(o, 'scale'), `${o.id} scale=${String(bad)}`).toBe(false)
      }
    }
  })

  it('R5: a positive scale on load is dropped on any text that is in no Rows frame (loose, freeform, Column, Grid, Masonry, dangling frame, or caption of a non-Rows picture)', () => {
    const raw = {
      version: 3,
      title: 'Stray scale',
      frames: [
        baseFrame({ id: 'f-free' }),
        baseFrame({ id: 'f-col', layout: 'column' }),
        baseFrame({ id: 'f-grid', layout: 'grid', columns: 3 }),
        baseFrame({ id: 'f-mas', layout: 'masonry', columns: 3 }),
        baseFrame({ id: 'f-rows', layout: 'rows' }),
      ],
      objects: [
        // Loose texts (plain and rich)
        baseText({ id: 't-loose', scale: 1.5 }),
        baseRichText({ id: 'rt-loose', scale: 0.75 }),
        // Dangling frameId
        baseText({ id: 't-dangling', frameId: 'no-such-frame', scale: 1.8 }),
        // Non-Rows frames
        baseText({ id: 't-free', frameId: 'f-free', scale: 1.5 }),
        baseText({ id: 't-col', frameId: 'f-col', scale: 1.5 }),
        baseText({ id: 't-grid', frameId: 'f-grid', scale: 1.5 }),
        baseText({ id: 't-mas', frameId: 'f-mas', scale: 1.5 }),
        // Caption whose picture is loose
        baseImage({ id: 'p-loose' }),
        baseText({ id: 'c-loose', captionOf: 'p-loose', scale: 1.5 }),
        // Caption whose picture is in a Column frame
        baseImage({ id: 'p-col', frameId: 'f-col' }),
        baseText({ id: 'c-col', frameId: 'f-col', captionOf: 'p-col', scale: 1.5 }),
        // Caption whose picture is loose even if the caption itself carries a Rows frameId
        baseImage({ id: 'p-loose-2' }),
        baseText({ id: 'c-mismatch', frameId: 'f-rows', captionOf: 'p-loose-2', scale: 1.5 }),
        // Valid Rows text (control: must stay!)
        baseText({ id: 't-rows-ok', frameId: 'f-rows', scale: 1.6 }),
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    expect(isLoadableDoc(raw)).toBe(true)
    const parsed = parseDoc(raw)
    expect(parsed).not.toBeNull()
    const byId = new Map(parsed!.objects.map((o) => [o.id, o]))

    for (const droppedId of ['t-loose', 'rt-loose', 't-dangling', 't-free', 't-col', 't-grid', 't-mas', 'c-loose', 'c-col', 'c-mismatch']) {
      expect(Object.prototype.hasOwnProperty.call(byId.get(droppedId), 'scale'), `${droppedId} must drop scale`).toBe(false)
    }
    expect((byId.get('t-rows-ok') as ScaledTextRec).scale).toBe(1.6)
  })

  it('R5: wire v1 (no frames) drops scale on every text without refusing the board', () => {
    const raw = {
      version: 1,
      title: 'V1 stray scale',
      objects: [baseText({ id: 't1', scale: 1.4 })],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    expect(isLoadableDoc(raw)).toBe(true)
    const parsed = parseDoc(raw)
    expect(parsed).not.toBeNull()
    expect(Object.prototype.hasOwnProperty.call(parsed!.objects[0], 'scale')).toBe(false)
  })

  it('R5: serializeDoc omits explicit undefined scale and strips invalid scale; sceneEqual, boardFile and ops preserve valid scale', () => {
    const f = baseFrame({ id: 'f-rows', layout: 'rows' })
    const doc = framedDoc(
      [f],
      [
        baseText({ id: 't-undef', frameId: 'f-rows', scale: undefined }),
        baseText({ id: 't-bad', frameId: 'f-rows', scale: -2 }),
        baseText({ id: 't-good', frameId: 'f-rows', scale: 1.75 }),
      ],
    )
    const stored = serializeDoc(doc)
    expect(Object.prototype.hasOwnProperty.call(stored.objects[0], 'scale')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.objects[1], 'scale')).toBe(false)
    expect((stored.objects[2] as ScaledTextRec).scale).toBe(1.75)

    // sceneEqual detects scale changes and equates absent with undefined.
    const s1 = { frames: [f], objects: [baseText({ id: 't1', frameId: 'f-rows' })] }
    expect(sceneEqual(s1, { frames: [f], objects: [baseText({ id: 't1', frameId: 'f-rows', scale: undefined })] })).toBe(true)
    expect(sceneEqual(s1, { frames: [f], objects: [baseText({ id: 't1', frameId: 'f-rows', scale: 1.5 })] })).toBe(false)

    // boardFile round-trip writes what was loaded.
    const before = boardStateOf(framedDoc([f], [baseText({ id: 't1', frameId: 'f-rows' })]))
    const after = boardStateOf(
      framedDoc(
        [f],
        [
          baseText({ id: 't1', frameId: 'f-rows', scale: 1.25 }),
          baseImage({ id: 'p1', frameId: 'f-rows' }),
          baseText({ id: 'c1', frameId: 'f-rows', captionOf: 'p1', scale: 0.85 }),
        ],
      ),
    )
    const fileText = writeBoardFile(after, { id: 'b-scale', savedBy: 'desk' })
    expect(fileText).not.toBeNull()
    const read = readBoardFile(fileText!)
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect((read.board.objects[0] as ScaledTextRec).scale).toBe(1.25)
      expect((read.board.objects[2] as ScaledTextRec).scale).toBe(0.85)
      expect(writeBoardFile(read.board, { id: 'b-scale', savedBy: 'desk' })).toBe(fileText)
    }

    // ops forward and inverse.
    const ops = diffBoards(before, after)
    expect(ops.length).toBeGreaterThan(0)
    const applied = applyOps(before, ops)
    expect((applied.objects[0] as ScaledTextRec).scale).toBe(1.25)
    const reverted = applyOps(applied, invertOps(ops))
    expect(sceneEqual(reverted, before)).toBe(true)
  })
})
