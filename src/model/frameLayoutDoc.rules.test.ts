/**
 * Rule tests for Step 8b: stored frame layout fields (docs/agent-canvas-slice-8-plan.md,
 * rules Y1, Y2, Y4, Z1, M3; spec section 9 rules 56, 57 and section 9.1 rules F7, F8, F11).
 * Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from './boardFile.ts'
import { createEmptyDoc, isLoadableDoc, parseDoc, sceneEqual, serializeDoc } from './doc.ts'
import type { FrameLayout } from './frameLayout.ts'
import { applyOps, diffBoards, invertOps } from './ops.ts'
import type { BoardState } from './ops.ts'
import { createRng } from './opsRules.testkit.ts'
import { generateSeededBoard } from './reading/reading.testkit.ts'
import type { BoardDoc, FrameRecord, ImageRecord, TextRecord } from './types.ts'

type LayoutFrameRec = FrameRecord & { layout?: FrameLayout; columns?: number }
type LayoutImageRec = ImageRecord & { span?: 2; column?: number }
type LayoutTextRec = TextRecord & { span?: 2; column?: number }
type LayoutObjectRec = LayoutImageRec | LayoutTextRec

const VALID_LAYOUTS: readonly FrameLayout[] = ['column', 'grid', 'masonry', 'rows']
const VALID_COLUMNS = [1, 2, 3, 4, 5, 6, 7, 8] as const

const baseFrame = (patch: Record<string, unknown> = {}): LayoutFrameRec =>
  ({ id: 'f1', name: 'Spread', left: 10, top: 20, width: 640, height: 480, ...patch }) as LayoutFrameRec

const baseImage = (patch: Record<string, unknown> = {}): LayoutImageRec =>
  ({ type: 'image', id: 'i1', left: 20, top: 30, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, ...patch }) as LayoutImageRec

const baseText = (patch: Record<string, unknown> = {}): LayoutTextRec =>
  ({ type: 'text', id: 't1', left: 20, top: 180, angle: 0, text: 'Sleeve notes', fontSize: 20, width: 220, ...patch }) as LayoutTextRec

const baseRichText = (patch: Record<string, unknown> = {}): LayoutTextRec =>
  ({
    type: 'text',
    id: 'rt1',
    left: 20,
    top: 260,
    angle: 0,
    text: 'Track 1',
    fontSize: 18,
    width: 240,
    height: 120,
    surface: 'card' as const,
    blocks: [{ type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Track 1' }] }] }] }],
    ...patch,
  }) as LayoutTextRec

const wire = (doc: BoardDoc): Record<string, unknown> => JSON.parse(JSON.stringify(serializeDoc(doc))) as Record<string, unknown>

const framedDoc = (frames: LayoutFrameRec[] = [baseFrame()], objects: LayoutObjectRec[] = [baseImage({ frameId: 'f1' }), baseText({ frameId: 'f1' })]): BoardDoc => ({
  ...createEmptyDoc(),
  title: 'Layout board',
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

// ---- Y1: FrameRecord.layout ----------------------------------------------------------------

describe('Y1: frame layout field in parseDoc and serializeDoc', () => {
  it('Y1: every valid layout value round-trips across wire versions 2, 3 and 4', () => {
    for (const layout of VALID_LAYOUTS) {
      const f = baseFrame({ layout })

      // Wire version 2 (plain framed board)
      const docV2 = framedDoc([f], [baseImage({ frameId: 'f1' })])
      const rawV2 = wire(docV2)
      expect(rawV2.version, `v2 ${layout}`).toBe(2)
      const parsedV2 = parseDoc(rawV2)
      expect(parsedV2, `parse v2 ${layout}`).not.toBeNull()
      expect(isLoadableDoc(rawV2), `loadable v2 ${layout}`).toBe(true)
      expect((parsedV2!.frames[0] as LayoutFrameRec).layout, `v2 ${layout}`).toBe(layout)

      // Wire version 3 (rich text fence)
      const docV3 = framedDoc([f], [baseRichText({ frameId: 'f1' })])
      const rawV3 = wire(docV3)
      expect(rawV3.version, `v3 ${layout}`).toBe(3)
      const parsedV3 = parseDoc(rawV3)
      expect((parsedV3?.frames[0] as LayoutFrameRec)?.layout, `v3 ${layout}`).toBe(layout)

      // Wire version 4 (frame wires)
      const f2 = baseFrame({ id: 'f2', name: 'Other', left: 720 })
      const docV4: BoardDoc = {
        ...framedDoc([f, f2], [baseImage({ frameId: 'f1' })]),
        wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left' }],
      }
      const rawV4 = wire(docV4)
      expect(rawV4.version, `v4 ${layout}`).toBe(4)
      const parsedV4 = parseDoc(rawV4)
      expect((parsedV4?.frames[0] as LayoutFrameRec)?.layout, `v4 ${layout}`).toBe(layout)
      expect(Object.prototype.hasOwnProperty.call(parsedV4!.frames[1], 'layout')).toBe(false)
    }
  })

  it('Y1: unknown or non-string layout values are dropped on load and never refuse the board', () => {
    const invalid: unknown[] = ['freeform', 'COLUMN', 'Masonry', 'flex', 'stack', '', ' ', null, true, false, 0, 1, 2, {}, ['column']]
    for (const bad of invalid) {
      const raw = {
        version: 2,
        title: 'Bad layout',
        frames: [{ ...baseFrame(), layout: bad }],
        objects: [baseImage({ frameId: 'f1' })],
        viewport: { zoom: 1, panX: 0, panY: 0 },
      }
      expect(isLoadableDoc(raw), `loadable layout=${JSON.stringify(bad)}`).toBe(true)
      const parsed = parseDoc(raw)
      expect(parsed, `parsed layout=${JSON.stringify(bad)}`).not.toBeNull()
      expect(Object.prototype.hasOwnProperty.call(parsed!.frames[0], 'layout'), `dropped layout=${JSON.stringify(bad)}`).toBe(false)
    }
  })

  it('Y1: absent layout stays absent through parseDoc and serializeDoc', () => {
    const doc = framedDoc([baseFrame()], [])
    const stored = serializeDoc(doc)
    expect('frames' in stored && Object.prototype.hasOwnProperty.call(stored.frames[0], 'layout')).toBe(false)
    const parsed = parseDoc(JSON.parse(JSON.stringify(stored)))
    expect(parsed).not.toBeNull()
    expect(Object.prototype.hasOwnProperty.call(parsed!.frames[0], 'layout')).toBe(false)
  })
})

// ---- Z1: FrameRecord.columns ---------------------------------------------------------------

describe('Z1: frame columns field in parseDoc and serializeDoc', () => {
  it('Z1: every whole number 1 to 8 round-trips, with or without layout set', () => {
    for (const columns of VALID_COLUMNS) {
      for (const layout of [undefined, 'masonry', 'column', 'grid', 'rows'] as const) {
        const f = baseFrame({ ...(layout !== undefined && { layout }), columns })
        const doc = framedDoc([f], [])
        const raw = wire(doc)
        const parsed = parseDoc(raw)
        expect(parsed, `layout=${String(layout)} columns=${columns}`).not.toBeNull()
        const out = parsed!.frames[0] as LayoutFrameRec
        expect(out.columns, `columns=${columns} layout=${String(layout)}`).toBe(columns)
        if (layout === undefined) expect(Object.prototype.hasOwnProperty.call(out, 'layout')).toBe(false)
        else expect(out.layout).toBe(layout)
      }
    }
  })

  it('Z1: columns outside 1 to 8, non-whole, non-finite or wrong types are dropped without refusing the board', () => {
    const invalid: unknown[] = [0, -1, -3, 9, 10, 64, 1.5, 2.999, 3.001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '3', '1', true, false, null, {}, [3]]
    for (const bad of invalid) {
      const raw = {
        version: 2,
        title: 'Bad columns',
        frames: [{ ...baseFrame(), layout: 'masonry', columns: bad }],
        objects: [],
        viewport: { zoom: 1, panX: 0, panY: 0 },
      }
      expect(isLoadableDoc(raw), `loadable columns=${String(bad)}`).toBe(true)
      const parsed = parseDoc(raw)
      expect(parsed, `parsed columns=${String(bad)}`).not.toBeNull()
      const frame = parsed!.frames[0] as LayoutFrameRec
      expect(Object.prototype.hasOwnProperty.call(frame, 'columns'), `dropped columns=${String(bad)}`).toBe(false)
      expect(frame.layout, `layout kept when columns=${String(bad)} dropped`).toBe('masonry')
    }
  })

  it('Z1: absent columns stays absent through parseDoc and serializeDoc', () => {
    const doc = framedDoc([baseFrame({ layout: 'masonry' })], [])
    const stored = serializeDoc(doc)
    expect('frames' in stored && Object.prototype.hasOwnProperty.call(stored.frames[0], 'columns')).toBe(false)
    const parsed = parseDoc(JSON.parse(JSON.stringify(stored)))
    expect(Object.prototype.hasOwnProperty.call(parsed!.frames[0], 'columns')).toBe(false)
  })
})

// ---- Y2: ObjectRecord.span -----------------------------------------------------------------

describe('Y2: item span field in parseDoc and serializeDoc', () => {
  it('Y2: span: 2 round-trips on images, compact texts and rich blocks texts across wire versions', () => {
    const img = baseImage({ frameId: 'f1', span: 2 })
    const txt = baseText({ frameId: 'f1', span: 2 })
    const rich = baseRichText({ frameId: 'f1', span: 2 })

    // Wire version 2 (image + compact text in frame)
    const docV2 = framedDoc([baseFrame({ layout: 'masonry' })], [img, txt])
    const rawV2 = wire(docV2)
    expect(rawV2.version).toBe(2)
    const parsedV2 = parseDoc(rawV2)!
    expect((parsedV2.objects[0] as LayoutImageRec).span).toBe(2)
    expect((parsedV2.objects[1] as LayoutTextRec).span).toBe(2)

    // Wire version 3 (rich blocks/height/surface text goes through writable -> parseObject)
    const docV3 = framedDoc([baseFrame({ layout: 'masonry' })], [img, rich])
    const rawV3 = wire(docV3)
    expect(rawV3.version).toBe(3)
    const parsedV3 = parseDoc(rawV3)!
    expect((parsedV3.objects[0] as LayoutImageRec).span).toBe(2)
    expect((parsedV3.objects[1] as LayoutTextRec).span).toBe(2)

    // Wire version 1 (frameless board: span alone never bumps wire version, like locked)
    const docV1: BoardDoc = { ...createEmptyDoc(), objects: [baseImage({ span: 2 }), baseText({ span: 2 })] }
    const rawV1 = wire(docV1)
    expect(rawV1.version).toBe(1)
    const parsedV1 = parseDoc(rawV1)!
    expect((parsedV1.objects[0] as LayoutImageRec).span).toBe(2)
    expect((parsedV1.objects[1] as LayoutTextRec).span).toBe(2)
  })

  it('Y2: any span other than 2 is dropped on load without refusing the board', () => {
    const invalid: unknown[] = [1, 0, -2, 3, 4, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '2', true, false, null, {}, [2]]
    for (const bad of invalid) {
      const raw = {
        version: 3,
        title: 'Bad span',
        frames: [baseFrame({ layout: 'masonry' })],
        objects: [
          { ...baseImage({ frameId: 'f1' }), span: bad },
          { ...baseText({ frameId: 'f1' }), span: bad },
          { ...baseRichText({ frameId: 'f1' }), span: bad },
        ],
        viewport: { zoom: 1, panX: 0, panY: 0 },
      }
      expect(isLoadableDoc(raw), `loadable span=${String(bad)}`).toBe(true)
      const parsed = parseDoc(raw)
      expect(parsed, `parsed span=${String(bad)}`).not.toBeNull()
      for (const o of parsed!.objects) {
        expect(Object.prototype.hasOwnProperty.call(o, 'span'), `${o.id} span=${String(bad)}`).toBe(false)
      }
    }
  })

  it('Y2: absent span stays absent', () => {
    const doc = framedDoc([baseFrame({ layout: 'masonry' })], [baseImage({ frameId: 'f1' }), baseText({ frameId: 'f1' }), baseRichText({ frameId: 'f1' })])
    const stored = serializeDoc(doc)
    for (const o of stored.objects) expect(Object.prototype.hasOwnProperty.call(o, 'span')).toBe(false)
    const parsed = parseDoc(JSON.parse(JSON.stringify(stored)))!
    for (const o of parsed.objects) expect(Object.prototype.hasOwnProperty.call(o, 'span')).toBe(false)
  })
})

// ---- M3: ObjectRecord.column ---------------------------------------------------------------

describe('M3: item column field in parseDoc and serializeDoc', () => {
  it('M3: whole numbers from 0 (including 0 itself) round-trip on images, compact texts and rich texts', () => {
    for (const column of [0, 1, 2, 7, 12]) {
      const doc = framedDoc(
        [baseFrame({ layout: 'masonry', columns: 4 })],
        [
          baseImage({ id: 'i1', frameId: 'f1', column }),
          baseText({ id: 't1', frameId: 'f1', column }),
          baseRichText({ id: 'rt1', frameId: 'f1', column }),
        ],
      )
      const raw = wire(doc)
      const parsed = parseDoc(raw)
      expect(parsed, `column=${column}`).not.toBeNull()
      for (const o of parsed!.objects) {
        expect((o as LayoutObjectRec).column, `${o.id} column=${column}`).toBe(column)
      }
    }
  })

  it('M3: column that is negative, non-whole, non-finite or wrong type is dropped without refusing the board', () => {
    const invalid: unknown[] = [-1, -2, -0.5, 0.5, 1.1, 2.9, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '0', '2', true, false, null, {}, [0]]
    for (const bad of invalid) {
      const raw = {
        version: 3,
        title: 'Bad column',
        frames: [baseFrame({ layout: 'masonry' })],
        objects: [
          { ...baseImage({ frameId: 'f1' }), column: bad },
          { ...baseText({ frameId: 'f1' }), column: bad },
          { ...baseRichText({ frameId: 'f1' }), column: bad },
        ],
        viewport: { zoom: 1, panX: 0, panY: 0 },
      }
      expect(isLoadableDoc(raw), `loadable column=${String(bad)}`).toBe(true)
      const parsed = parseDoc(raw)
      expect(parsed, `parsed column=${String(bad)}`).not.toBeNull()
      for (const o of parsed!.objects) {
        expect(Object.prototype.hasOwnProperty.call(o, 'column'), `${o.id} column=${String(bad)}`).toBe(false)
      }
    }
  })

  it('M3: absent column stays absent', () => {
    const doc = framedDoc([baseFrame({ layout: 'masonry' })], [baseImage({ frameId: 'f1' }), baseText({ frameId: 'f1' })])
    const stored = serializeDoc(doc)
    for (const o of stored.objects) expect(Object.prototype.hasOwnProperty.call(o, 'column')).toBe(false)
    const parsed = parseDoc(JSON.parse(JSON.stringify(stored)))!
    for (const o of parsed.objects) expect(Object.prototype.hasOwnProperty.call(o, 'column')).toBe(false)
  })
})

// ---- Y4: storable, sceneEqual, boardFile and ops -------------------------------------------

describe('Y4: layout, columns, span and column follow locked through storable, sceneEqual, boardFile and ops', () => {
  it('Y4: serializeDoc omits explicit undefined and strips invalid layout/columns/span/column like locked', () => {
    const doc = framedDoc(
      [
        baseFrame({ id: 'f-undef', layout: undefined, columns: undefined }),
        baseFrame({ id: 'f-bad', layout: 'bogus', columns: 9 }),
        baseFrame({ id: 'f-good', layout: 'masonry', columns: 4 }),
      ],
      [
        baseImage({ id: 'i-undef', frameId: 'f-good', span: undefined, column: undefined }),
        baseImage({ id: 'i-bad', frameId: 'f-good', span: 1, column: -1 }),
        baseText({ id: 't-good', frameId: 'f-good', span: 2, column: 0 }),
      ],
    )
    const stored = serializeDoc(doc)
    expect('frames' in stored).toBe(true)
    if (!('frames' in stored)) return

    expect(Object.prototype.hasOwnProperty.call(stored.frames[0], 'layout')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.frames[0], 'columns')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.frames[1], 'layout')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.frames[1], 'columns')).toBe(false)
    expect(stored.frames[2]).toMatchObject({ layout: 'masonry', columns: 4 })

    expect(Object.prototype.hasOwnProperty.call(stored.objects[0], 'span')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.objects[0], 'column')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.objects[1], 'span')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(stored.objects[1], 'column')).toBe(false)
    expect(stored.objects[2]).toMatchObject({ span: 2, column: 0 })
  })

  it('Y4: sceneEqual detects changes to layout, columns, span and column, and equates absent with undefined', () => {
    const a = { frames: [baseFrame()], objects: [baseImage({ frameId: 'f1' })] }
    expect(sceneEqual(a, { frames: [baseFrame({ layout: undefined, columns: undefined })], objects: [baseImage({ frameId: 'f1', span: undefined, column: undefined })] })).toBe(true)
    expect(sceneEqual(a, { frames: [baseFrame({ layout: 'column' })], objects: a.objects })).toBe(false)
    expect(sceneEqual(a, { frames: [baseFrame({ columns: 4 })], objects: a.objects })).toBe(false)
    expect(sceneEqual(a, { frames: a.frames, objects: [baseImage({ frameId: 'f1', span: 2 })] })).toBe(false)
    expect(sceneEqual(a, { frames: a.frames, objects: [baseImage({ frameId: 'f1', column: 0 })] })).toBe(false)
  })

  it('Y4: boardFile (writeBoardFile / readBoardFile) and ops (diffBoards / applyOps / invertOps) preserve all four fields', () => {
    const before = boardStateOf(framedDoc([baseFrame()], [baseImage({ frameId: 'f1' }), baseText({ frameId: 'f1' })]))
    const after = boardStateOf(
      framedDoc(
        [baseFrame({ layout: 'masonry', columns: 4 })],
        [baseImage({ frameId: 'f1', span: 2, column: 0 }), baseText({ frameId: 'f1', column: 2 })],
      ),
    )

    // Board file round-trip
    const text = writeBoardFile(after, { id: 'b1', savedBy: 'desk' })
    expect(text).not.toBeNull()
    const read = readBoardFile(text!)
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.board.frames[0]).toMatchObject({ layout: 'masonry', columns: 4 })
      expect(read.board.objects[0]).toMatchObject({ span: 2, column: 0 })
      expect(read.board.objects[1]).toMatchObject({ column: 2 })
    }

    // Operations round-trip (forward and inverse)
    const ops = diffBoards(before, after)
    expect(ops.length).toBeGreaterThan(0)
    const applied = applyOps(before, ops)
    expect(applied.frames[0]).toMatchObject({ layout: 'masonry', columns: 4 })
    expect(applied.objects[0]).toMatchObject({ span: 2, column: 0 })
    expect(applied.objects[1]).toMatchObject({ column: 2 })
    const reverted = applyOps(applied, invertOps(ops))
    expect(sceneEqual(reverted, before)).toBe(true)
  })
})

// ---- Seeded sweep across 200 generated boards ----------------------------------------------

describe('Y1, Y2, Z1, M3, Y4: seeded 200-board round-trip and invalid-field sweep', () => {
  const BAD_LAYOUTS: readonly unknown[] = ['freeform', 'COLUMN', '', 42, null, true, {}]
  const BAD_COLUMNS: readonly unknown[] = [0, -1, 9, 2.5, '3', null, true]
  const BAD_SPANS: readonly unknown[] = [1, 0, 3, -2, 2.5, '2', true, null]
  const BAD_ITEM_COLS: readonly unknown[] = [-1, 0.5, 2.1, '0', false, null, {}]

  it('Y1, Y2, Z1, M3, Y4: valid fields survive parseDoc/serializeDoc/boardFile/ops and invalid fields are dropped across 200 seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { doc } = generateSeededBoard(seed)
      const rng = createRng(seed * 7919 + 17)

      const validFrames: LayoutFrameRec[] = []
      const dirtyFrames: Record<string, unknown>[] = []
      for (const f of doc.frames) {
        const expected: LayoutFrameRec = { ...f }
        const raw: Record<string, unknown> = { ...f }

        const layoutRoll = rng.next()
        if (layoutRoll < 0.55) {
          const layout = rng.pick(VALID_LAYOUTS)
          expected.layout = layout
          raw.layout = layout
        } else if (layoutRoll < 0.8) {
          raw.layout = rng.pick(BAD_LAYOUTS)
        }

        const colRoll = rng.next()
        if (colRoll < 0.5) {
          const columns = rng.pick(VALID_COLUMNS)
          expected.columns = columns
          raw.columns = columns
        } else if (colRoll < 0.75) {
          raw.columns = rng.pick(BAD_COLUMNS)
        }

        validFrames.push(expected)
        dirtyFrames.push(raw)
      }

      const validObjects: LayoutObjectRec[] = []
      const dirtyObjects: Record<string, unknown>[] = []
      for (const o of doc.objects) {
        const expected = { ...o } as LayoutObjectRec
        const raw: Record<string, unknown> = { ...o }

        const spanRoll = rng.next()
        if (spanRoll < 0.35) {
          expected.span = 2
          raw.span = 2
        } else if (spanRoll < 0.65) {
          raw.span = rng.pick(BAD_SPANS)
        }

        const colRoll = rng.next()
        if (colRoll < 0.45) {
          const column = rng.int(0, 9)
          expected.column = column
          raw.column = column
        } else if (colRoll < 0.75) {
          raw.column = rng.pick(BAD_ITEM_COLS)
        }

        validObjects.push(expected)
        dirtyObjects.push(raw)
      }

      // 1. Dirty raw JSON: never refused, invalid fields dropped, valid fields kept.
      const dirtyRaw = {
        version: doc.wires && doc.wires.length > 0 ? 4 : 3,
        title: doc.title,
        frames: dirtyFrames,
        objects: dirtyObjects,
        ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
        viewport: doc.viewport,
      }
      expect(isLoadableDoc(dirtyRaw), `seed=${seed}: isLoadableDoc`).toBe(true)
      const cleaned = parseDoc(dirtyRaw)
      expect(cleaned, `seed=${seed}: parseDoc(dirty)`).not.toBeNull()
      expect(cleaned!.frames, `seed=${seed}: cleaned frames`).toEqual(validFrames)
      expect(cleaned!.objects, `seed=${seed}: cleaned objects`).toEqual(validObjects)

      // 2. Round-trip through serializeDoc -> JSON -> parseDoc.
      const expectedDoc: BoardDoc = { ...doc, frames: validFrames, objects: validObjects }
      const roundTripped = parseDoc(JSON.parse(JSON.stringify(serializeDoc(expectedDoc))))
      expect(roundTripped, `seed=${seed}: serialize/parse`).toEqual(expectedDoc)

      // 3. Board file round-trip on every 5th seed (keeps test fast while sweeping 40 varied boards).
      if (seed % 5 === 0) {
        const state = boardStateOf(expectedDoc)
        const fileText = writeBoardFile(state, { id: `b-${seed}`, savedBy: 'desk' })
        expect(fileText, `seed=${seed}: writeBoardFile`).not.toBeNull()
        const readBack = readBoardFile(fileText!)
        expect(readBack.ok, `seed=${seed}: readBoardFile`).toBe(true)
        if (readBack.ok) {
          expect(readBack.board.frames, `seed=${seed}: boardFile frames`).toEqual(validFrames)
          expect(readBack.board.objects, `seed=${seed}: boardFile objects`).toEqual(validObjects)
        }
        const ops = diffBoards(boardStateOf(doc), state)
        expect(sceneEqual(applyOps(boardStateOf(doc), ops), state), `seed=${seed}: applyOps`).toBe(true)
      }
    }
  })
})
