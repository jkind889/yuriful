/**
 * Rule tests for step 4a-0: "the board says how big its cards are"
 * (docs/agent-canvas-slice-4-plan.md, rules Z1 to Z11 and "Fixed for the tests").
 */
import { describe, expect, it } from 'vitest'
import { BOARD_FILE_FORMAT, readBoardFile, writeBoardFile } from './boardFile.ts'
import type { BoardFileMeta } from './boardFile.ts'
import { captionImageBounds } from './captions.ts'
import { createEmptyDoc, isLoadableDoc, parseDoc, serializeDoc, valuesEqual } from './doc.ts'
import { applyOpsChecked, diffBoards } from './ops.ts'
import type { BoardState } from './ops.ts'
import { compactOps, expandOps } from './opsCompact.ts'
import { clone, makeBlocksText } from './opsRules.testkit.ts'
import { paperPad } from './paper.ts'
import { boxOf, withSizes } from './sizes.ts'
import {
  DEFAULT_IMAGE_HEIGHT,
  DEFAULT_IMAGE_WIDTH,
  ONE_LINE_MULT,
  captionText,
  croppedImage,
  docWith,
  expectedRotatedBox,
  fixedText,
  frameRec,
  generateSizedPair,
  growingText,
  isPositiveFinite,
  makeMeasure,
  paperText,
  recordChangedIgnoringSizes,
  stripDocSizes,
  stripRecordSizes,
  wholeImage,
} from './sizes.testkit.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, TextRecord } from './types.ts'
import type { Rect } from './viewport.ts'

const META: BoardFileMeta = { id: 'board-sizes-4a0', savedBy: 'naky' }
const RECORD_KEY_PREFIX = [
  'kind', 'id', 'type', 'name', 'frameId', 'assetId', 'captionOf',
  'left', 'top', 'width', 'height', 'angle', 'scaleX', 'scaleY',
] as const
const PREFIX_RANK = new Map<string, number>(RECORD_KEY_PREFIX.map((k, i) => [k, i]))

function expectedRule7KeyOrder(keys: readonly string[]): string[] {
  const prefixed = keys
    .filter((k) => PREFIX_RANK.has(k))
    .sort((a, b) => PREFIX_RANK.get(a)! - PREFIX_RANK.get(b)!)
  const rest = keys.filter((k) => !PREFIX_RANK.has(k)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return [...prefixed, ...rest]
}

function stateOf(doc: BoardDoc): BoardState {
  return {
    title: doc.title,
    frames: doc.frames,
    objects: doc.objects,
    ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
    ...(doc.appearance && { appearance: doc.appearance }),
  }
}

function objById<T extends ObjectRecord = ObjectRecord>(doc: BoardDoc, id: string): T {
  const found = doc.objects.find((o) => o.id === id)
  if (!found) throw new Error(`Expected object "${id}" in board`)
  return found as T
}

function expectRectClose(actual: Rect, expected: Rect, msg: string, digits = 6): void {
  expect(actual.left, `${msg}: left`).toBeCloseTo(expected.left, digits)
  expect(actual.top, `${msg}: top`).toBeCloseTo(expected.top, digits)
  expect(actual.right, `${msg}: right`).toBeCloseTo(expected.right, digits)
  expect(actual.bottom, `${msg}: bottom`).toBeCloseTo(expected.bottom, digits)
}

function assertAllowedDiff(saved: BoardDoc, next: BoardDoc, result: BoardDoc, ctx: string): void {
  const ops = diffBoards(saved, result)
  const applied = applyOpsChecked(saved, ops)
  expect(applied.ok, `${ctx}: applyOpsChecked(saved, diffBoards(saved, result)) must succeed`).toBe(true)

  const savedObjById = new Map(saved.objects.map((o) => [o.id, o]))
  const nextObjById = new Map(next.objects.map((o) => [o.id, o]))
  const sizeKeys = new Set(['drawnHeight', 'sourceWidth', 'sourceHeight'])

  for (const op of ops) {
    if (op.op !== 'set') continue
    if (op.stack === 'frame') {
      for (const k of [...Object.keys(op.set ?? {}), ...(op.unset ?? [])]) {
        expect(sizeKeys.has(k), `${ctx}: frame "${op.id}" must never carry size field "${k}"`).toBe(false)
      }
      continue
    }
    if (op.stack !== 'object') continue
    const prev = savedObjById.get(op.id)
    const curr = nextObjById.get(op.id)
    if (!prev || !curr) continue
    const changedNonSize = recordChangedIgnoringSizes(prev, curr)
    const touched = [...Object.keys(op.set ?? {}), ...(op.unset ?? [])]
    if (!changedNonSize) {
      // Unchanged record: only filling in previously missing sizes is allowed (never changing non-size fields, never rewriting an existing size).
      for (const k of touched) {
        expect(sizeKeys.has(k), `${ctx}: unchanged object "${op.id}" must not change non-size field "${k}"`).toBe(true)
        expect(op.was.unset ?? [], `${ctx}: unchanged object "${op.id}" must only fill missing "${k}"`).toContain(k)
      }
    } else {
      // Changed record: only fields that differed in `next` plus allowed size fields for that kind.
      const prevStripped = stripRecordSizes(prev) as unknown as Record<string, unknown>
      const currStripped = stripRecordSizes(curr) as unknown as Record<string, unknown>
      for (const k of touched) {
        if (sizeKeys.has(k)) {
          if (curr.type === 'text') {
            expect(k, `${ctx}: text "${op.id}" only uses drawnHeight`).toBe('drawnHeight')
            if (curr.height !== undefined) {
              expect(op.set?.drawnHeight, `${ctx}: fixed text "${op.id}" must never set drawnHeight`).toBeUndefined()
            }
          } else {
            expect(k === 'sourceWidth' || k === 'sourceHeight', `${ctx}: image "${op.id}" only uses sourceWidth/sourceHeight`).toBe(true)
          }
        } else {
          expect(valuesEqual(prevStripped[k], currStripped[k]), `${ctx}: field "${k}" on "${op.id}" must come from next`).toBe(false)
        }
      }
    }
  }
}

// ==================================================================================================
// Group 1: withSizes grid & rules Z1–Z7, Z10
// Catches: returning `next` unchanged, writing sizes on fixed texts or frames, rewriting unchanged
// cards' sizes, ignoring text/layout edits, crashing or writing invalid sizes when `measure` fails,
// or mutating inputs in place.
// ==================================================================================================

describe('Z1 to Z7: withSizes grid across record kinds, save kinds, prior sizes, and measurer outcomes', () => {
  type RecordKind = 'growing-text' | 'fixed-text' | 'paper-text' | 'whole-image' | 'cropped-image' | 'caption' | 'frame'
  type SaveKind =
    | 'first-save'
    | 'added'
    | 'changed-words'
    | 'changed-position'
    | 'changed-rotation'
    | 'changed-style-or-shape'
    | 'unchanged'
    | 'removed'

  const RECORD_KINDS: readonly RecordKind[] = [
    'growing-text', 'fixed-text', 'paper-text', 'whole-image', 'cropped-image', 'caption', 'frame',
  ]
  const SAVE_KINDS: readonly SaveKind[] = [
    'first-save', 'added', 'changed-words', 'changed-position', 'changed-rotation', 'changed-style-or-shape', 'unchanged', 'removed',
  ]

  const SAVED_TEXT_H = 54
  const MEASURED_TEXT_H = 96.5
  const SAVED_IMG_W = 320
  const SAVED_IMG_H = 240
  const MEASURED_IMG_W = 800
  const MEASURED_IMG_H = 600

  function buildTarget(kind: RecordKind, withSavedSize: boolean): { frames: FrameRecord[]; objects: ObjectRecord[]; targetId: string } {
    const hostImg = wholeImage('img-host', {
      left: 20,
      top: 20,
      ...(withSavedSize && { sourceWidth: 500, sourceHeight: 400 }),
    })
    switch (kind) {
      case 'growing-text':
        return {
          frames: [],
          objects: [growingText('target', withSavedSize ? { drawnHeight: SAVED_TEXT_H } : {})],
          targetId: 'target',
        }
      case 'fixed-text':
        return {
          frames: [],
          objects: [fixedText('target', { height: 140 })],
          targetId: 'target',
        }
      case 'paper-text':
        return {
          frames: [],
          objects: [paperText('target', withSavedSize ? { drawnHeight: SAVED_TEXT_H } : {})],
          targetId: 'target',
        }
      case 'whole-image':
        return {
          frames: [],
          objects: [wholeImage('target', withSavedSize ? { sourceWidth: SAVED_IMG_W, sourceHeight: SAVED_IMG_H } : {})],
          targetId: 'target',
        }
      case 'cropped-image':
        return {
          frames: [],
          objects: [croppedImage('target', withSavedSize ? { sourceWidth: SAVED_IMG_W, sourceHeight: SAVED_IMG_H } : {})],
          targetId: 'target',
        }
      case 'caption':
        return {
          frames: [],
          objects: [hostImg, captionText('target', 'img-host', withSavedSize ? { drawnHeight: SAVED_TEXT_H } : {})],
          targetId: 'target',
        }
      case 'frame':
        return {
          frames: [frameRec('target', { name: 'Hero' })],
          objects: [],
          targetId: 'target',
        }
    }
  }

  function mutateTarget(doc: BoardDoc, kind: RecordKind, saveKind: SaveKind): boolean {
    if (kind === 'frame') {
      const f = doc.frames.find((x) => x.id === 'target')!
      if (saveKind === 'changed-words') { f.name = 'Hero renamed'; return true }
      if (saveKind === 'changed-position') { f.left += 40; f.top += 20; return true }
      if (saveKind === 'changed-rotation') return false // frames cannot rotate
      if (saveKind === 'changed-style-or-shape') { f.width += 60; f.height += 30; return true }
      return false
    }
    const o = objById(doc, 'target')
    if (saveKind === 'changed-position') { o.left += 35; o.top += 25; return true }
    if (saveKind === 'changed-rotation') { o.angle = 30; return true }
    if (o.type === 'text') {
      if (saveKind === 'changed-words') { o.text = `${o.text} updated`; return true }
      if (saveKind === 'changed-style-or-shape') {
        o.width += 50
        o.font = 'serif'
        o.fontSize = 24
        if (o.surface === 'card') delete o.surface
        else o.surface = 'card'
        return true
      }
      return false
    }
    if (o.type !== 'image') return false
    if (saveKind === 'changed-words') { o.assetId = 'asset-replaced'; return true }
    if (saveKind === 'changed-style-or-shape') {
      o.scaleX = 1.5
      o.scaleY = 1.5
      if (o.crop) o.crop = { x: 20, y: 20, width: 80, height: 60 }
      else o.crop = { x: 5, y: 5, width: 100, height: 80 }
      return true
    }
    return false
  }

  it('Z1, Z2, Z3, Z5, Z6, Z7: satisfies every cell of record kind × save kind × prior sizes × measure answer', () => {
    let checkedCells = 0

    for (const kind of RECORD_KINDS) {
      for (const saveKind of SAVE_KINDS) {
        if (kind === 'frame' && saveKind === 'changed-rotation') continue

        for (const savedHasSizes of [false, true]) {
          // On first save or added record, the target was not in `saved`; still run once per flag to keep the grid uniform.
          for (const measureAnswers of [false, true]) {
            const ctx = `kind=${kind} save=${saveKind} savedHasSizes=${savedHasSizes} measureAnswers=${measureAnswers}`
            const built = buildTarget(kind, savedHasSizes)
            // Keep a bystander card so `removed` and `added` have a real saved board.
            const bystander = growingText('bystander', savedHasSizes ? { drawnHeight: 40 } : {})

            let saved: BoardDoc | null
            let next: BoardDoc

            if (saveKind === 'first-save') {
              saved = null
              next = stripDocSizes(docWith({ frames: built.frames, objects: [...built.objects, bystander] }))
            } else if (saveKind === 'added') {
              const baseObjs = kind === 'caption' ? [built.objects[0]!, bystander] : [bystander]
              saved = docWith({ frames: [], objects: baseObjs })
              next = stripDocSizes(docWith({ frames: built.frames, objects: [...built.objects, bystander] }))
            } else if (saveKind === 'removed') {
              saved = docWith({ frames: built.frames, objects: [...built.objects, bystander] })
              next = stripDocSizes(
                docWith({
                  frames: kind === 'frame' ? [] : built.frames,
                  objects: kind === 'frame' ? [...built.objects, bystander] : [...built.objects.filter((o) => o.id !== 'target'), bystander],
                }),
              )
            } else if (saveKind === 'unchanged') {
              saved = docWith({ title: 'Before', frames: built.frames, objects: [...built.objects, bystander] })
              next = stripDocSizes(docWith({ title: 'After', frames: built.frames, objects: [...built.objects, bystander] }))
            } else {
              saved = docWith({ frames: built.frames, objects: [...built.objects, bystander] })
              next = stripDocSizes(saved)
              const didMutate = mutateTarget(next, kind, saveKind)
              expect(didMutate, `${ctx}: test setup mutated target`).toBe(true)
            }

            // Skip the unstated corner where an image's assetId was replaced AND measure returns null (noted as a plan gap).
            if ((kind === 'whole-image' || kind === 'cropped-image') && saveKind === 'changed-words' && !measureAnswers) {
              continue
            }

            const measure = makeMeasure(
              measureAnswers
                ? {
                    text: { target: MEASURED_TEXT_H, bystander: 111 },
                    image: {
                      'asset-target': { width: MEASURED_IMG_W, height: MEASURED_IMG_H },
                      'asset-replaced': { width: 1024, height: 768 },
                      'asset-img-host': { width: 500, height: 400 },
                    },
                  }
                : { defaultText: null, defaultImage: null },
            )

            const savedSnap = clone(saved)
            const nextSnap = clone(next)
            const result = withSizes(saved, next, measure)

            // Inputs are never mutated and result is always loadable.
            expect(saved, `${ctx}: saved not mutated`).toEqual(savedSnap)
            expect(next, `${ctx}: next not mutated`).toEqual(nextSnap)
            expect(isLoadableDoc(result), `${ctx}: result is loadable`).toBe(true)
            if (saved) assertAllowedDiff(saved, next, result, ctx)

            if (saveKind === 'removed') {
              if (kind === 'frame') expect(result.frames.some((f) => f.id === 'target'), ctx).toBe(false)
              else expect(result.objects.some((o) => o.id === 'target'), ctx).toBe(false)
              checkedCells++
              continue
            }

            if (kind === 'frame') {
              const f = result.frames.find((x) => x.id === 'target') as unknown as Record<string, unknown>
              expect(f, ctx).toBeDefined()
              expect('drawnHeight' in f, `${ctx}: frame has no drawnHeight`).toBe(false)
              expect('sourceWidth' in f, `${ctx}: frame has no sourceWidth`).toBe(false)
              expect('sourceHeight' in f, `${ctx}: frame has no sourceHeight`).toBe(false)
              checkedCells++
              continue
            }

            const rec = objById(result, 'target')
            const wasUnchangedInSaved = saveKind === 'unchanged'

            if (kind === 'fixed-text') {
              expect(rec.type, ctx).toBe('text')
              const t = rec as TextRecord
              expect(t.height, ctx).toBe(140)
              expect('drawnHeight' in t, `${ctx}: fixed text never carries drawnHeight`).toBe(false)
            } else if (kind === 'growing-text' || kind === 'paper-text' || kind === 'caption') {
              const t = rec as TextRecord
              if (wasUnchangedInSaved && savedHasSizes) {
                // Z5: unchanged text with existing size keeps exact stored size.
                expect(t.drawnHeight, `${ctx}: Z5 keeps saved drawnHeight`).toBe(SAVED_TEXT_H)
              } else if (measureAnswers) {
                // Z3 / Z6: added, changed, or previously unsized text gets measured height.
                expect(t.drawnHeight, `${ctx}: Z3/Z6 writes measured drawnHeight`).toBe(MEASURED_TEXT_H)
              } else if (saved !== null && saveKind !== 'added' && savedHasSizes) {
                // Z7: measure returned null -> keeps previous height it had.
                expect(t.drawnHeight, `${ctx}: Z7 keeps previous drawnHeight`).toBe(SAVED_TEXT_H)
              } else {
                // Z7: measure returned null and had no prior height -> none.
                expect('drawnHeight' in t, `${ctx}: Z7 leaves no drawnHeight`).toBe(false)
              }
            } else {
              const img = rec as ImageRecord
              const expectedW = saveKind === 'changed-words' ? 1024 : MEASURED_IMG_W
              const expectedH = saveKind === 'changed-words' ? 768 : MEASURED_IMG_H
              if (wasUnchangedInSaved && savedHasSizes) {
                // Z5: unchanged image with existing sizes keeps exact stored sizes.
                expect(img.sourceWidth, `${ctx}: Z5 keeps sourceWidth`).toBe(SAVED_IMG_W)
                expect(img.sourceHeight, `${ctx}: Z5 keeps sourceHeight`).toBe(SAVED_IMG_H)
              } else if (measureAnswers) {
                // Z2 / Z3: added, changed, or previously unsized image gets measured source size.
                expect(img.sourceWidth, `${ctx}: Z2/Z3 writes sourceWidth`).toBe(expectedW)
                expect(img.sourceHeight, `${ctx}: Z2/Z3 writes sourceHeight`).toBe(expectedH)
              } else if (saved !== null && saveKind !== 'added' && savedHasSizes) {
                // Z7: measure returned null -> keeps previous source size.
                expect(img.sourceWidth, `${ctx}: Z7 keeps sourceWidth`).toBe(SAVED_IMG_W)
                expect(img.sourceHeight, `${ctx}: Z7 keeps sourceHeight`).toBe(SAVED_IMG_H)
              } else {
                // Z7: measure returned null and had no prior size -> none.
                expect('sourceWidth' in img, `${ctx}: Z7 leaves no sourceWidth`).toBe(false)
                expect('sourceHeight' in img, `${ctx}: Z7 leaves no sourceHeight`).toBe(false)
              }
            }
            checkedCells++
          }
        }
      }
    }

    expect(checkedCells).toBeGreaterThanOrEqual(200)
  })
})

describe('Z1: growing texts, fixed-height texts, and captions', () => {
  it('Z1: a growing text gets drawnHeight; becoming fixed loses drawnHeight; becoming growing again regains it', () => {
    const m = makeMeasure({ text: { t1: 88, cap1: 31 }, image: { 'asset-i1': { width: 400, height: 300 } } })
    const initial = docWith({
      objects: [wholeImage('i1'), growingText('t1'), captionText('cap1', 'i1')],
    })
    const first = withSizes(null, initial, m)
    expect(objById<TextRecord>(first, 't1').drawnHeight).toBe(88)
    expect(objById<TextRecord>(first, 'cap1').drawnHeight).toBe(31)

    // Convert t1 and cap1 to fixed height -> both must lose drawnHeight.
    const nextFixed = stripDocSizes(first)
    objById<TextRecord>(nextFixed, 't1').height = 120
    objById<TextRecord>(nextFixed, 'cap1').height = 60
    const afterFixed = withSizes(first, nextFixed, makeMeasure({ text: { t1: 99, cap1: 45 }, image: { 'asset-i1': { width: 400, height: 300 } } }))
    const tFixed = objById<TextRecord>(afterFixed, 't1')
    const cFixed = objById<TextRecord>(afterFixed, 'cap1')
    expect(tFixed.height).toBe(120)
    expect('drawnHeight' in tFixed).toBe(false)
    expect(cFixed.height).toBe(60)
    expect('drawnHeight' in cFixed).toBe(false)
    assertAllowedDiff(first, nextFixed, afterFixed, 'Z1: becoming fixed')

    // Even if `next` itself still carries a stale `drawnHeight` on a fixed-height text, Z1 strips it without mutating `next`.
    const staleFixed = docWith({
      objects: [fixedText('t1', { height: 120, drawnHeight: 88 })],
    })
    const staleSnap = clone(staleFixed)
    const cleaned = withSizes(null, staleFixed, makeMeasure({ text: { t1: 95 } }))
    expect('drawnHeight' in objById<TextRecord>(cleaned, 't1')).toBe(false)
    expect(staleFixed).toEqual(staleSnap)

    // Convert t1 back to auto (growing) height -> regains newly measured drawnHeight.
    const backToAuto = stripDocSizes(afterFixed)
    delete objById<TextRecord>(backToAuto, 't1').height
    const afterAuto = withSizes(afterFixed, backToAuto, makeMeasure({ text: { t1: 104 } }))
    expect(objById<TextRecord>(afterAuto, 't1').drawnHeight).toBe(104)
    expect('height' in objById<TextRecord>(afterAuto, 't1')).toBe(false)
  })
})

describe('Z2, Z3: images, partial missing sizes, and frames', () => {
  it('Z2, Z3: images receive sourceWidth and sourceHeight (whole or cropped); an image missing one side gets both filled; frames get nothing', () => {
    const saved = docWith({
      frames: [frameRec('f1')],
      objects: [
        wholeImage('i-partial', { sourceWidth: 500 }), // missing sourceHeight
        croppedImage('i-unsized'),
      ],
    })
    const next = stripDocSizes(docWith({
      title: 'Title changed',
      frames: [frameRec('f1')],
      objects: [
        wholeImage('i-partial'),
        croppedImage('i-unsized'),
        wholeImage('i-added'),
      ],
    }))
    const res = withSizes(
      saved,
      next,
      makeMeasure({
        image: {
          'asset-i-partial': { width: 640, height: 480 },
          'asset-i-unsized': { width: 1200, height: 800 },
          'asset-i-added': { width: 300, height: 200 },
        },
      }),
    )
    expect(objById<ImageRecord>(res, 'i-partial')).toMatchObject({ sourceWidth: 640, sourceHeight: 480 })
    expect(objById<ImageRecord>(res, 'i-unsized')).toMatchObject({ sourceWidth: 1200, sourceHeight: 800 })
    expect(objById<ImageRecord>(res, 'i-added')).toMatchObject({ sourceWidth: 300, sourceHeight: 200 })
    const f = res.frames[0] as unknown as Record<string, unknown>
    expect('drawnHeight' in f).toBe(false)
    expect('sourceWidth' in f).toBe(false)
    expect('sourceHeight' in f).toBe(false)
    expect(isLoadableDoc(res)).toBe(true)
  })
})

describe('Z5: unchanged cards keep exact stored sizes (20-card board)', () => {
  it('Z5: on a 20-card board where one card moves, only that card’s size may change and only its board-file line differs', () => {
    const frames = [frameRec('f1', { name: 'Main', left: 0, top: 0, width: 1600, height: 1200 })]
    const objects: ObjectRecord[] = []
    for (let i = 0; i < 20; i++) {
      const left = (i % 5) * 280 + 40
      const top = Math.floor(i / 5) * 220 + 40
      if (i % 4 === 0) {
        objects.push(growingText(`card-${i}`, { left, top, frameId: 'f1', drawnHeight: 40 + i + 0.375 }))
      } else if (i % 4 === 1) {
        objects.push(paperText(`card-${i}`, { left, top, frameId: 'f1', drawnHeight: 72 + i + 0.125 }))
      } else if (i % 4 === 2) {
        objects.push(wholeImage(`card-${i}`, { left, top, frameId: 'f1', sourceWidth: 300 + i * 10, sourceHeight: 200 + i * 5 }))
      } else {
        objects.push(fixedText(`card-${i}`, { left, top, frameId: 'f1', height: 120 + i }))
      }
    }
    const saved = docWith({ title: 'Twenty cards', frames, objects })
    const next = stripDocSizes(saved)
    // Move ONLY card-8 (a growing text).
    const moved = objById<TextRecord>(next, 'card-8')
    moved.left += 75
    moved.top += 45

    // Measurer gives completely different numbers for EVERY card (simulating another OS font engine).
    const result = withSizes(saved, next, {
      textHeight: (id) => (id === 'card-8' ? 199.5 : 999.25),
      imageSize: () => ({ width: 7777, height: 5555 }),
    })

    expect(isLoadableDoc(result)).toBe(true)
    assertAllowedDiff(saved, next, result, 'Z5: 20-card move')

    for (let i = 0; i < 20; i++) {
      const id = `card-${i}`
      const before = objById(saved, id)
      const after = objById(result, id)
      if (id === 'card-8') {
        expect((after as TextRecord).drawnHeight, 'moved card gets new measured height').toBe(199.5)
      } else if (before.type === 'text') {
        expect((after as TextRecord).drawnHeight, `unchanged ${id} keeps exact drawnHeight`).toBe(before.drawnHeight)
      } else {
        expect((after as ImageRecord).sourceWidth, `unchanged ${id} keeps exact sourceWidth`).toBe(before.sourceWidth)
        expect((after as ImageRecord).sourceHeight, `unchanged ${id} keeps exact sourceHeight`).toBe(before.sourceHeight)
      }
    }

    // Rule 7 + Z5: in the serialized board file, literally only 1 line differs.
    const beforeLines = (writeBoardFile(stateOf(saved), META) as string).trimEnd().split('\n')
    const afterLines = (writeBoardFile(stateOf(result), META) as string).trimEnd().split('\n')
    expect(afterLines.length).toBe(beforeLines.length)
    const changedIndexes = beforeLines.flatMap((line, i) => (line !== afterLines[i] ? [i] : []))
    expect(changedIndexes).toHaveLength(1)
    expect((JSON.parse(afterLines[changedIndexes[0]!]!) as { id: string }).id).toBe('card-8')
  })
})

describe('Z6: text changes always carry the newly measured height', () => {
  const cases: Array<{ label: string; edit: (t: TextRecord) => void; newHeight: number }> = [
    { label: 'words', edit: (t) => { t.text = 'Line 1\nLine 2\nLine 3' }, newHeight: 110 },
    { label: 'width', edit: (t) => { t.width = 120 }, newHeight: 135 },
    { label: 'font', edit: (t) => { t.font = 'mono' }, newHeight: 84 },
    { label: 'fontSize', edit: (t) => { t.fontSize = 36 }, newHeight: 152 },
    { label: 'paper turned on', edit: (t) => { t.surface = 'card' }, newHeight: 92 },
    { label: 'rich blocks', edit: (t) => {
      const rich = makeBlocksText(t.id)
      t.text = rich.text
      t.blocks = rich.blocks
    }, newHeight: 146 },
  ]

  for (const c of cases) {
    it(`Z6: changing a text’s ${c.label} updates drawnHeight to the newly measured value`, () => {
      const saved = docWith({ objects: [growingText('t1', { drawnHeight: 48 })] })
      const next = stripDocSizes(saved)
      c.edit(objById<TextRecord>(next, 't1'))
      const res = withSizes(saved, next, makeMeasure({ text: { t1: c.newHeight } }))
      expect(objById<TextRecord>(res, 't1').drawnHeight).toBe(c.newHeight)
      assertAllowedDiff(saved, next, res, `Z6: ${c.label}`)
    })
  }

  it('Z6: turning paper off updates drawnHeight to the newly measured bare height', () => {
    const saved = docWith({ objects: [paperText('t1', { drawnHeight: 92 })] })
    const next = stripDocSizes(saved)
    delete objById<TextRecord>(next, 't1').surface
    const res = withSizes(saved, next, makeMeasure({ text: { t1: 56 } }))
    expect(objById<TextRecord>(res, 't1').drawnHeight).toBe(56)
    assertAllowedDiff(saved, next, res, 'Z6: paper off')
  })
})

describe('Z7: unmeasurable or invalid sizes from measure never throw and never corrupt the board', () => {
  const INVALID_VALUES: readonly unknown[] = [null, 0, -1, -0.01, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '48', undefined]

  it('Z7: invalid or null textHeight keeps prior drawnHeight when present, or leaves none when absent', () => {
    for (const bad of INVALID_VALUES) {
      const measure = {
        textHeight: () => bad as number | null,
        imageSize: () => null,
      }

      // Prior size present, card changed -> keeps prior size.
      const savedWith = docWith({ objects: [growingText('t1', { drawnHeight: 62 })] })
      const nextChanged = stripDocSizes(savedWith)
      objById<TextRecord>(nextChanged, 't1').text = 'Edited while unmeasured'
      const kept = withSizes(savedWith, nextChanged, measure)
      expect(objById<TextRecord>(kept, 't1').drawnHeight, `bad=${String(bad)} keeps prior`).toBe(62)
      expect(isLoadableDoc(kept), `bad=${String(bad)} loadable`).toBe(true)

      // No prior size (first save) -> leaves no drawnHeight.
      const fresh = docWith({ objects: [growingText('t2')] })
      const none = withSizes(null, fresh, measure)
      expect('drawnHeight' in objById<TextRecord>(none, 't2'), `bad=${String(bad)} leaves none`).toBe(false)
      expect(isLoadableDoc(none), `bad=${String(bad)} fresh loadable`).toBe(true)
    }
  })

  it('Z7: invalid or null imageSize (including one valid side and one invalid side) keeps prior image size or leaves none', () => {
    const badPairs: Array<unknown> = [
      null,
      { width: 0, height: 300 },
      { width: 400, height: 0 },
      { width: -10, height: 300 },
      { width: 400, height: -5 },
      { width: Number.NaN, height: 300 },
      { width: 400, height: Number.POSITIVE_INFINITY },
      { width: Number.NEGATIVE_INFINITY, height: 200 },
      { width: '400', height: 300 },
    ]

    for (const bad of badPairs) {
      const measure = {
        textHeight: () => null,
        imageSize: () => bad as { width: number; height: number } | null,
      }

      // Prior image size present, image moved -> keeps BOTH prior sourceWidth and sourceHeight (never half-updated).
      const savedWith = docWith({ objects: [wholeImage('i1', { sourceWidth: 640, sourceHeight: 480 })] })
      const nextMoved = stripDocSizes(savedWith)
      objById<ImageRecord>(nextMoved, 'i1').left += 50
      const kept = withSizes(savedWith, nextMoved, measure)
      expect(objById<ImageRecord>(kept, 'i1').sourceWidth, `bad=${JSON.stringify(bad)} keeps width`).toBe(640)
      expect(objById<ImageRecord>(kept, 'i1').sourceHeight, `bad=${JSON.stringify(bad)} keeps height`).toBe(480)

      // No prior image size -> leaves neither sourceWidth nor sourceHeight.
      const fresh = docWith({ objects: [wholeImage('i2')] })
      const none = withSizes(null, fresh, measure)
      const img = objById<ImageRecord>(none, 'i2')
      expect('sourceWidth' in img, `bad=${JSON.stringify(bad)} no sourceWidth`).toBe(false)
      expect('sourceHeight' in img, `bad=${JSON.stringify(bad)} no sourceHeight`).toBe(false)
      expect(isLoadableDoc(none)).toBe(true)
    }
  })
})

describe('Z4 and same-object / immutability contract', () => {
  it('Z4: returns next itself when nothing is to be added or changed, returns a new doc when sizes change, and never mutates next', () => {
    const answering = makeMeasure({ defaultText: 80, defaultImage: { width: 500, height: 400 } })
    const silent = makeMeasure({ defaultText: null, defaultImage: null })

    // 1. Empty board: nothing to add -> same object reference.
    const empty = createEmptyDoc()
    expect(withSizes(null, empty, answering)).toBe(empty)

    // 2. Only frames and fixed-height texts (no drawnHeight): nothing to add -> same object reference.
    const framesAndFixed = docWith({ frames: [frameRec('f1')], objects: [fixedText('tf1', { height: 150 })] })
    expect(withSizes(null, framesAndFixed, answering)).toBe(framesAndFixed)

    // 3. First save where measure returns null for every card: nothing to add -> same object reference.
    const unsizedFirst = docWith({ objects: [growingText('t1'), wholeImage('i1')] })
    expect(withSizes(null, unsizedFirst, silent)).toBe(unsizedFirst)

    // 4. `next` already carries the exact sizes the rules produce: nothing to change -> same object reference.
    const alreadySized = docWith({
      objects: [growingText('t1', { drawnHeight: 80 }), wholeImage('i1', { sourceWidth: 500, sourceHeight: 400 })],
    })
    expect(withSizes(alreadySized, alreadySized, answering)).toBe(alreadySized)

    // 5. Contrast (cannot pass against `(_, next) => next`): adding a measured size returns a NEW doc and leaves `next` untouched.
    const unsizedNext = docWith({ objects: [growingText('t1'), wholeImage('i1')] })
    const unsizedSnap = clone(unsizedNext)
    const measured = withSizes(null, unsizedNext, answering)
    expect(measured).not.toBe(unsizedNext)
    expect(unsizedNext).toEqual(unsizedSnap)
    expect(objById<TextRecord>(measured, 't1').drawnHeight).toBe(80)
    expect(objById<ImageRecord>(measured, 'i1')).toMatchObject({ sourceWidth: 500, sourceHeight: 400 })

    // 6. Carrying saved sizes onto an unsized `next` also returns a NEW doc without mutating `next`.
    const unsizedSameContent = stripDocSizes(alreadySized)
    const sameContentSnap = clone(unsizedSameContent)
    const carried = withSizes(alreadySized, unsizedSameContent, makeMeasure({ defaultText: 999, defaultImage: { width: 999, height: 999 } }))
    expect(carried).not.toBe(unsizedSameContent)
    expect(unsizedSameContent).toEqual(sameContentSnap)
    expect(objById<TextRecord>(carried, 't1').drawnHeight).toBe(80)
    expect(diffBoards(alreadySized, carried)).toEqual([])
  })

  it('Z4: when nothing on the board changed (view-only save on a board lacking sizes), does not backfill sizes and returns next itself', () => {
    // OPEN: Z4 says "Nothing is saved for their sake... They are filled in by the next save that has a change
    // of yours to carry", and "Fixed for the tests" says `withSizes` applies Z3 to Z7 and returns `next` itself
    // when nothing is to be added. Chosen reading: when `saved !== null` and `next` has no board-state change
    // relative to `saved` (only `viewport` changed, or identical), `withSizes` does not backfill missing sizes
    // and returns `next` itself; once any board change is present (e.g. a card moves or title changes), Z3
    // backfills every card lacking a size.
    const savedWithoutSizes = docWith({
      title: 'Legacy board',
      objects: [growingText('t1'), wholeImage('i1')],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    })
    const viewOnlyNext = docWith({
      title: 'Legacy board',
      objects: [growingText('t1'), wholeImage('i1')],
      viewport: { zoom: 2, panX: -120, panY: 80 },
    })
    const measure = makeMeasure({ text: { t1: 64 }, image: { 'asset-i1': { width: 640, height: 480 } } })

    const afterViewOnly = withSizes(savedWithoutSizes, viewOnlyNext, measure)
    expect(afterViewOnly).toBe(viewOnlyNext)
    expect('drawnHeight' in objById<TextRecord>(afterViewOnly, 't1')).toBe(false)
    expect('sourceWidth' in objById<ImageRecord>(afterViewOnly, 'i1')).toBe(false)

    // Contrast: once the save carries a real board change, every unsized card gets its size (Z3 + Z4).
    const withEdit = clone(viewOnlyNext)
    withEdit.title = 'Legacy board edited'
    const afterEdit = withSizes(savedWithoutSizes, withEdit, measure)
    expect(afterEdit).not.toBe(withEdit)
    expect(objById<TextRecord>(afterEdit, 't1').drawnHeight).toBe(64)
    expect(objById<ImageRecord>(afterEdit, 'i1')).toMatchObject({ sourceWidth: 640, sourceHeight: 480 })
  })
})

// ==================================================================================================
// Group 2: 200-seed sweep for withSizes
// Catches: subtle combinations of adds, edits, moves, rotations, removals, mixed sized/unsized cards,
// invalid/null measurements, fixed/growing toggles, and board-file/op round-trips across 200 boards.
// ==================================================================================================

describe('Z1, Z2, Z3, Z5, Z6, Z7, Z10: 200-seed sweep of withSizes', () => {
  it('Z3, Z5, Z7: holds record by record across 200 seeded random board pairs', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { saved, next, measure, textHeights, imageSizes } = generateSizedPair(seed)
      const savedSnap = clone(saved)
      const nextSnap = clone(next)

      const result = withSizes(saved, next, measure)

      expect(saved, `seed=${seed}: saved must not be mutated`).toEqual(savedSnap)
      expect(next, `seed=${seed}: next must not be mutated`).toEqual(nextSnap)
      expect(isLoadableDoc(result), `seed=${seed}: result must be loadable`).toBe(true)

      const fileText = writeBoardFile(stateOf(result), META)
      expect(typeof fileText, `seed=${seed}: writeBoardFile succeeds`).toBe('string')
      const readBack = readBoardFile(fileText as string)
      expect(readBack.ok, `seed=${seed}: readBoardFile succeeds`).toBe(true)
      if (readBack.ok) {
        expect(writeBoardFile(readBack.board, readBack.meta), `seed=${seed}: board file rewrites identically`).toBe(fileText)
      }

      if (saved) assertAllowedDiff(saved, next, result, `seed=${seed}`)

      const savedById = new Map((saved?.objects ?? []).map((o) => [o.id, o]))
      for (const frame of result.frames) {
        const raw = frame as unknown as Record<string, unknown>
        expect('drawnHeight' in raw, `seed=${seed} frame=${frame.id}: no drawnHeight`).toBe(false)
        expect('sourceWidth' in raw, `seed=${seed} frame=${frame.id}: no sourceWidth`).toBe(false)
        expect('sourceHeight' in raw, `seed=${seed} frame=${frame.id}: no sourceHeight`).toBe(false)
        const box = boxOf(frame, result)
        expect(box.right > box.left && box.bottom > box.top, `seed=${seed} frame=${frame.id}: valid boxOf`).toBe(true)
      }

      for (const rec of result.objects) {
        const tag = `seed=${seed} id=${rec.id}`
        const prev = savedById.get(rec.id)
        const changed = saved === null || recordChangedIgnoringSizes(prev, rec)

        if (rec.type === 'text') {
          if (rec.height !== undefined) {
            expect('drawnHeight' in rec, `${tag}: Z1 fixed text has no drawnHeight`).toBe(false)
          } else {
            const prevH = prev?.type === 'text' && prev.height === undefined && isPositiveFinite(prev.drawnHeight) ? prev.drawnHeight : undefined
            const measured = textHeights.get(rec.id) ?? null
            if (!changed && prevH !== undefined) {
              expect(rec.drawnHeight, `${tag}: Z5 unchanged text keeps saved drawnHeight`).toBe(prevH)
            } else if (isPositiveFinite(measured)) {
              expect(rec.drawnHeight, `${tag}: Z3/Z6 gets measured drawnHeight`).toBe(measured)
            } else if (prevH !== undefined) {
              expect(rec.drawnHeight, `${tag}: Z7 keeps previous drawnHeight when unmeasurable`).toBe(prevH)
            } else {
              expect('drawnHeight' in rec, `${tag}: Z7 leaves no drawnHeight when unmeasurable and none prior`).toBe(false)
            }
          }
        } else {
          const prevSize =
            prev?.type === 'image' && isPositiveFinite(prev.sourceWidth) && isPositiveFinite(prev.sourceHeight)
              ? { width: prev.sourceWidth, height: prev.sourceHeight }
              : undefined
          const measured = imageSizes.get(rec.assetId) ?? null
          const validMeasured = measured !== null && isPositiveFinite(measured.width) && isPositiveFinite(measured.height)
          if (!changed && prevSize) {
            expect(rec.sourceWidth, `${tag}: Z5 unchanged image keeps sourceWidth`).toBe(prevSize.width)
            expect(rec.sourceHeight, `${tag}: Z5 unchanged image keeps sourceHeight`).toBe(prevSize.height)
          } else if (validMeasured) {
            expect(rec.sourceWidth, `${tag}: Z2/Z3 gets measured sourceWidth`).toBe(measured.width)
            expect(rec.sourceHeight, `${tag}: Z2/Z3 gets measured sourceHeight`).toBe(measured.height)
          } else if (prevSize) {
            expect(rec.sourceWidth, `${tag}: Z7 keeps previous sourceWidth`).toBe(prevSize.width)
            expect(rec.sourceHeight, `${tag}: Z7 keeps previous sourceHeight`).toBe(prevSize.height)
          } else {
            expect('sourceWidth' in rec, `${tag}: Z7 leaves no sourceWidth`).toBe(false)
            expect('sourceHeight' in rec, `${tag}: Z7 leaves no sourceHeight`).toBe(false)
          }
        }

        const box = boxOf(rec, result)
        expect(Number.isFinite(box.left) && Number.isFinite(box.top), `${tag}: boxOf left/top finite`).toBe(true)
        expect(box.right > box.left && box.bottom > box.top, `${tag}: boxOf positive extent`).toBe(true)
      }
    }
  })
})

// ==================================================================================================
// Group 3: boxOf(record, doc)
// Catches: wrong box dimensions for frames/texts/images, forgetting crop or scale, wrong rotation
// pivot or angle sign (clockwise around top-left), double-counting paper padding on drawnHeight,
// or wrong Z11 stand-ins for unsized texts and images.
// ==================================================================================================

describe('Z1, Z2, Z11: boxOf upright bounding boxes', () => {
  it('Z1, Z2: gives exact boxes for frames, fixed texts, growing texts (bare, paper, caption), and whole/cropped images', () => {
    const f = frameRec('f1', { left: 50, top: 80, width: 640, height: 420 })
    const tFixed = fixedText('tf', { left: 100, top: 120, width: 300, height: 180 })
    const tGrow = growingText('tg', { left: 120, top: 340, width: 240, drawnHeight: 74.5 })
    const tPaper = paperText('tp', { left: 400, top: 120, width: 280, drawnHeight: 112 })
    const imgWhole = wholeImage('i1', { left: 700, top: 100, scaleX: 0.5, scaleY: 0.75, sourceWidth: 400, sourceHeight: 200 })
    const imgCrop = croppedImage('i2', {
      left: 700,
      top: 320,
      scaleX: 1.5,
      scaleY: 2,
      crop: { x: 20, y: 10, width: 100, height: 60 },
      sourceWidth: 400,
      sourceHeight: 300,
    })
    const cap = captionText('c1', 'i1', { left: 700, top: 260, width: 200, drawnHeight: 28 })

    const doc = docWith({ frames: [f], objects: [tFixed, tGrow, tPaper, imgWhole, imgCrop, cap] })

    expect(boxOf(f, doc)).toEqual({ left: 50, top: 80, right: 690, bottom: 500 })
    expect(boxOf(tFixed, doc)).toEqual({ left: 100, top: 120, right: 400, bottom: 300 })
    expect(boxOf(tGrow, doc)).toEqual({ left: 120, top: 340, right: 360, bottom: 414.5 })
    // Z1: drawnHeight on a paper text is already the sheet's outer height (no extra padding added).
    expect(boxOf(tPaper, doc)).toEqual({ left: 400, top: 120, right: 680, bottom: 232 })
    expect(boxOf(cap, doc)).toEqual({ left: 700, top: 260, right: 900, bottom: 288 })

    // Images match captionImageBounds with the stored source size.
    expectRectClose(boxOf(imgWhole, doc), { left: 700, top: 100, right: 900, bottom: 250 }, 'whole image')
    expectRectClose(boxOf(imgWhole, doc), captionImageBounds(imgWhole, { width: 400, height: 200 }), 'whole image == captionImageBounds')
    expectRectClose(boxOf(imgCrop, doc), { left: 700, top: 320, right: 850, bottom: 440 }, 'cropped image')
    expectRectClose(boxOf(imgCrop, doc), captionImageBounds(imgCrop, { width: 400, height: 300 }), 'cropped image == captionImageBounds')
  })

  it('Z1, Z2: gives the upright bounding box for rotated texts and images at 0°, 90°, and 45°', () => {
    // Hand-worked geometry for a rectangle of displayed size W = 200, H = 100 at (left = 100, top = 200),
    // rotated clockwise around its top-left origin (100, 200) (y-down board coordinates, matching `sourceToScene`):
    //   Corners are (left, top) + R(angle) * {(0,0), (200,0), (0,100), (200,100)}
    //   where R(θ)(x, y) = (x cos θ - y sin θ, x sin θ + y cos θ).
    //
    //   angle = 0° (cos = 1, sin = 0):
    //     C0 = (100, 200), C1 = (300, 200), C2 = (100, 300), C3 = (300, 300)
    //     -> left = 100, top = 200, right = 300, bottom = 300
    //
    //   angle = 90° (cos = 0, sin = 1):
    //     C0 = (100, 200), C1 = (100, 400), C2 = (0, 200), C3 = (0, 400)
    //     -> left = 0, top = 200, right = 100, bottom = 400
    //
    //   angle = 45° (cos = sin = √2 / 2 ≈ 0.7071067811865476):
    //     200 * √2/2 = 100√2 ≈ 141.4213562373095
    //     100 * √2/2 =  50√2 ≈  70.71067811865476
    //     C0 = (100, 200)
    //     C1 = (100 + 100√2, 200 + 100√2) ≈ (241.421356, 341.421356)
    //     C2 = (100 -  50√2, 200 +  50√2) ≈ ( 29.289322, 270.710678)
    //     C3 = (100 +  50√2, 200 + 150√2) ≈ (170.710678, 412.132034)
    //     -> left   = 100 -  50√2 ≈  29.289321881345245
    //        top    = 200
    //        right  = 100 + 100√2 ≈ 241.4213562373095
    //        bottom = 200 + 150√2 ≈ 412.13203435596427

    const root2 = Math.SQRT2
    const handWorked: ReadonlyArray<{ angle: number; rect: Rect }> = [
      { angle: 0, rect: { left: 100, top: 200, right: 300, bottom: 300 } },
      { angle: 90, rect: { left: 0, top: 200, right: 100, bottom: 400 } },
      {
        angle: 45,
        rect: {
          left: 100 - 50 * root2,
          top: 200,
          right: 100 + 100 * root2,
          bottom: 200 + 150 * root2,
        },
      },
    ]

    for (const { angle, rect } of handWorked) {
      const tGrow = growingText('tg', { left: 100, top: 200, width: 200, drawnHeight: 100, angle })
      const tFix = fixedText('tf', { left: 100, top: 200, width: 200, height: 100, angle })
      const img = wholeImage('im', { left: 100, top: 200, scaleX: 0.5, scaleY: 0.5, sourceWidth: 400, sourceHeight: 200, angle })
      const imgCropped = croppedImage('ic', {
        left: 100,
        top: 200,
        scaleX: 2,
        scaleY: 2,
        crop: { x: 10, y: 10, width: 100, height: 50 },
        sourceWidth: 400,
        sourceHeight: 300,
        angle,
      })
      const doc = docWith({ objects: [tGrow, tFix, img, imgCropped] })

      expectRectClose(boxOf(tGrow, doc), rect, `growing text @ ${angle}°`)
      expectRectClose(boxOf(tFix, doc), rect, `fixed text @ ${angle}°`)
      expectRectClose(boxOf(img, doc), rect, `whole image @ ${angle}°`)
      expectRectClose(boxOf(img, doc), captionImageBounds(img, { width: 400, height: 200 }), `whole image == captionImageBounds @ ${angle}°`)
      expectRectClose(boxOf(imgCropped, doc), rect, `cropped image @ ${angle}°`)
      expectRectClose(boxOf(imgCropped, doc), captionImageBounds(imgCropped, { width: 400, height: 300 }), `cropped image == captionImageBounds @ ${angle}°`)
    }

    // Also verify a negative angle (-45°) matches the corner formula and captionImageBounds.
    const negText = growingText('tn', { left: 100, top: 200, width: 200, drawnHeight: 100, angle: -45 })
    const negImg = wholeImage('in', { left: 100, top: 200, scaleX: 0.5, scaleY: 0.5, sourceWidth: 400, sourceHeight: 200, angle: -45 })
    const negDoc = docWith({ objects: [negText, negImg] })
    const expectedNeg = expectedRotatedBox(100, 200, 200, 100, -45)
    expectRectClose(boxOf(negText, negDoc), expectedNeg, 'text @ -45°')
    expectRectClose(boxOf(negImg, negDoc), captionImageBounds(negImg, { width: 400, height: 200 }), 'image @ -45°')
  })

  it('Z11: uses stand-ins when sizes are absent (one line or minHeight for texts; 400×300 for images)', () => {
    // OPEN: Z11 says "a text is taken as one line tall, or its `minHeight` when it has one; an image as
    // 400 by 300 pixels of original" without naming a numeric multiplier for "one line".
    // Choices grounded in existing code:
    //   1. One line height = `LINE_PITCH * fontSize` (`1.25 * 1.13 * fontSize = 1.4125 * fontSize`, from
    //      `src/editor/sceneLayer.ts:55`, documented as "A line's height in font sizes").
    //   2. On paper (`surface: 'card'`), add `2 * paperPad(rec).y` (`src/model/paper.ts`) so the stand-in
    //      is the outer sheet height (Z1).
    //   3. Take `Math.max(oneLineOuter, rec.minHeight ?? 0)` so a flat-dragged box or caption with
    //      `minHeight: 0` never collapses to a zero-height box (matching `DomCardMeasurer.measureHeight`).
    const bareNoMin = growingText('t1', { left: 10, top: 20, width: 200, fontSize: 20 })
    const bareZeroMin = growingText('t2', { left: 10, top: 20, width: 200, fontSize: 20, minHeight: 0 })
    const bareTallMin = growingText('t3', { left: 10, top: 20, width: 200, fontSize: 20, minHeight: 150 })
    const paperNoMin = paperText('t4', { left: 10, top: 20, width: 240, fontSize: 20 })
    const paperTallMin = paperText('t5', { left: 10, top: 20, width: 240, fontSize: 20, minHeight: 180 })
    const imgNoSize = wholeImage('i1', { left: 50, top: 60, scaleX: 0.5, scaleY: 0.5, angle: 0 })
    const imgNoSizeRot = wholeImage('i2', { left: 100, top: 200, scaleX: 0.5, scaleY: 0.5, angle: 90 })
    const imgCropNoSize = croppedImage('i3', { left: 50, top: 60, scaleX: 1, scaleY: 1, crop: { x: 10, y: 10, width: 80, height: 60 } })
    const imgHalfSize = wholeImage('i4', { left: 50, top: 60, scaleX: 1, scaleY: 1, sourceWidth: 800 })

    const doc = docWith({
      objects: [bareNoMin, bareZeroMin, bareTallMin, paperNoMin, paperTallMin, imgNoSize, imgNoSizeRot, imgCropNoSize, imgHalfSize],
    })

    const oneLineBare = 20 * ONE_LINE_MULT // 28.25
    const oneLinePaper = oneLineBare + 2 * paperPad(paperNoMin).y // 28.25 + 30 = 58.25

    expectRectClose(boxOf(bareNoMin, doc), { left: 10, top: 20, right: 210, bottom: 20 + oneLineBare }, 'bare text without drawnHeight')
    expectRectClose(boxOf(bareZeroMin, doc), { left: 10, top: 20, right: 210, bottom: 20 + oneLineBare }, 'bare text with minHeight: 0')
    expectRectClose(boxOf(bareTallMin, doc), { left: 10, top: 20, right: 210, bottom: 170 }, 'bare text with minHeight: 150')
    expectRectClose(boxOf(paperNoMin, doc), { left: 10, top: 20, right: 250, bottom: 20 + oneLinePaper }, 'paper text without drawnHeight')
    expectRectClose(boxOf(paperTallMin, doc), { left: 10, top: 20, right: 250, bottom: 200 }, 'paper text with minHeight: 180')

    // Images without source sizes use 400 x 300 original pixels.
    expectRectClose(
      boxOf(imgNoSize, doc),
      captionImageBounds(imgNoSize, { width: DEFAULT_IMAGE_WIDTH, height: DEFAULT_IMAGE_HEIGHT }),
      'unsized image uses 400x300',
    )
    expectRectClose(boxOf(imgNoSize, doc), { left: 50, top: 60, right: 250, bottom: 210 }, 'unsized image scaled 0.5x')
    expectRectClose(
      boxOf(imgNoSizeRot, doc),
      captionImageBounds(imgNoSizeRot, { width: DEFAULT_IMAGE_WIDTH, height: DEFAULT_IMAGE_HEIGHT }),
      'unsized rotated image uses 400x300',
    )
    expectRectClose(boxOf(imgCropNoSize, doc), { left: 50, top: 60, right: 130, bottom: 120 }, 'cropped image without source size uses crop')

    // OPEN: An image with only one of `sourceWidth` / `sourceHeight` lacks a complete source size and falls back to 400x300.
    expectRectClose(
      boxOf(imgHalfSize, doc),
      captionImageBounds(imgHalfSize, { width: DEFAULT_IMAGE_WIDTH, height: DEFAULT_IMAGE_HEIGHT }),
      'partial image size falls back to 400x300',
    )
  })
})

// ==================================================================================================
// Group 4: Loader (parseDoc), serialization (serializeDoc), board file (Z9), and history ops (Z10)
// Catches: parseDoc dropping valid size fields or refusing boards with bad size fields, bumping wire
// or board-file format version, breaking Rule 7 key order, or failing op/history round-trips.
// ==================================================================================================

describe('Z9, Z10: parseDoc, serializeDoc, board file round-trip, key order, and ops', () => {
  it('Z9: parseDoc keeps valid drawnHeight, sourceWidth, and sourceHeight across wire versions 1 to 4', () => {
    const baseText = growingText('t1', { drawnHeight: 68.25 })
    const baseImg = wholeImage('i1', { sourceWidth: 1024, sourceHeight: 768 })
    const pText = paperText('tp', { drawnHeight: 94.5 })
    const richText = makeBlocksText('tb', undefined, { drawnHeight: 142 })
    const f1 = frameRec('f1')
    const f2 = frameRec('f2', { left: 600 })

    // Wire v1 (no frames, no rich fields)
    const v1 = parseDoc({ version: 1, title: 'V1', objects: [baseText, baseImg], viewport: { zoom: 1, panX: 0, panY: 0 } })
    expect(v1).not.toBeNull()
    expect(objById<TextRecord>(v1!, 't1').drawnHeight).toBe(68.25)
    expect(objById<ImageRecord>(v1!, 'i1')).toMatchObject({ sourceWidth: 1024, sourceHeight: 768 })

    // Wire v2 (frames)
    const v2 = parseDoc({ version: 2, title: 'V2', frames: [f1], objects: [baseText, baseImg], viewport: { zoom: 1, panX: 0, panY: 0 } })
    expect(v2).not.toBeNull()
    expect(objById<TextRecord>(v2!, 't1').drawnHeight).toBe(68.25)
    expect(objById<ImageRecord>(v2!, 'i1')).toMatchObject({ sourceWidth: 1024, sourceHeight: 768 })

    // Wire v3 (rich text + paper)
    const v3 = parseDoc({ version: 3, title: 'V3', frames: [f1], objects: [pText, richText, baseImg], viewport: { zoom: 1, panX: 0, panY: 0 } })
    expect(v3).not.toBeNull()
    expect(objById<TextRecord>(v3!, 'tp').drawnHeight).toBe(94.5)
    expect(objById<TextRecord>(v3!, 'tb').drawnHeight).toBe(142)

    // Wire v4 (wires)
    const v4 = parseDoc({
      version: 4,
      title: 'V4',
      frames: [f1, f2],
      objects: [baseText, baseImg],
      wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left' }],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    })
    expect(v4).not.toBeNull()
    expect(objById<TextRecord>(v4!, 't1').drawnHeight).toBe(68.25)
    expect(objById<ImageRecord>(v4!, 'i1')).toMatchObject({ sourceWidth: 1024, sourceHeight: 768 })
  })

  it('Z9: parseDoc drops zero, negative, non-finite, or non-number size fields and still loads the board', () => {
    const badValues: readonly unknown[] = [0, -0, -1, -0.001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '120', null, true, false, {}, []]

    for (const bad of badValues) {
      const raw = {
        version: 3,
        title: 'Lenient sizes',
        frames: [],
        objects: [
          { ...growingText('t1'), drawnHeight: bad },
          { ...paperText('tp'), drawnHeight: bad },
          { ...wholeImage('i1'), sourceWidth: bad, sourceHeight: bad },
        ],
        viewport: { zoom: 1, panX: 0, panY: 0 },
      }
      const parsed = parseDoc(raw)
      expect(parsed, `bad=${String(bad)}: board still loads`).not.toBeNull()
      expect('drawnHeight' in objById<TextRecord>(parsed!, 't1'), `bad=${String(bad)}: drops text drawnHeight`).toBe(false)
      expect('drawnHeight' in objById<TextRecord>(parsed!, 'tp'), `bad=${String(bad)}: drops paper drawnHeight`).toBe(false)
      expect('sourceWidth' in objById<ImageRecord>(parsed!, 'i1'), `bad=${String(bad)}: drops sourceWidth`).toBe(false)
      expect('sourceHeight' in objById<ImageRecord>(parsed!, 'i1'), `bad=${String(bad)}: drops sourceHeight`).toBe(false)
    }

    // OPEN: Z1 says a text with a fixed height never carries `drawnHeight`, and Z9 says `parseDoc` drops
    // invalid size fields one by one without refusing the board. Chosen reading:
    //   - `parseDoc` drops `drawnHeight` when `height` is set on a text;
    //   - `parseDoc` checks `sourceWidth` and `sourceHeight` independently, dropping only the bad one.
    const mixed = parseDoc({
      version: 3,
      title: 'Mixed valid/invalid',
      frames: [],
      objects: [
        { ...fixedText('tf', { height: 140 }), drawnHeight: 200 },
        { ...wholeImage('i-one-bad'), sourceWidth: 800, sourceHeight: -5 },
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    })
    expect(mixed).not.toBeNull()
    expect(objById<TextRecord>(mixed!, 'tf').height).toBe(140)
    expect('drawnHeight' in objById<TextRecord>(mixed!, 'tf')).toBe(false)
    expect(objById<ImageRecord>(mixed!, 'i-one-bad').sourceWidth).toBe(800)
    expect('sourceHeight' in objById<ImageRecord>(mixed!, 'i-one-bad')).toBe(false)
  })

  it('Z9: format numbers do not change, keys follow rule 7 order, board file round-trips identically, and unsized vs sized differ only in those fields on those lines', () => {
    // Plain board with sizes stays wire version 1 in serializeDoc.
    const plainSized = docWith({
      objects: [
        growingText('t1', { drawnHeight: 52.5 }),
        wholeImage('i1', { sourceWidth: 640, sourceHeight: 480 }),
      ],
    })
    expect(serializeDoc(plainSized).version).toBe(1)

    // Full board with frames, growing text, paper text, rich text, fixed text, caption, whole & cropped images.
    const f1 = frameRec('f1', { name: 'Cover' })
    const f2 = frameRec('f2', { name: 'Notes', left: 600 })
    const unsized = docWith({
      title: 'Round-trip sizes',
      frames: [f1, f2],
      objects: [
        wholeImage('i1', { frameId: 'f1' }),
        croppedImage('i2', { frameId: 'f2' }),
        growingText('t1', { frameId: 'f1' }),
        paperText('tp', { frameId: 'f1' }),
        makeBlocksText('tb', undefined, { frameId: 'f2' }),
        fixedText('tf', { frameId: 'f2', height: 150 }),
        captionText('c1', 'i1', { frameId: 'f1' }),
      ],
    })
    unsized.wires = [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left' }]

    const sized = withSizes(
      null,
      unsized,
      makeMeasure({
        text: { t1: 48.25, tp: 86, tb: 132.5, tf: 200, c1: 24 },
        image: { 'asset-i1': { width: 800, height: 600 }, 'asset-i2': { width: 1200, height: 900 } },
      }),
    )

    const unsizedFile = writeBoardFile(stateOf(unsized), META)
    const sizedFile = writeBoardFile(stateOf(sized), META)
    expect(typeof unsizedFile).toBe('string')
    expect(typeof sizedFile).toBe('string')

    // Board file format number stays 1.
    const sizedLines = (sizedFile as string).trimEnd().split('\n')
    const unsizedLines = (unsizedFile as string).trimEnd().split('\n')
    expect((JSON.parse(sizedLines[0]!) as { format: number }).format).toBe(BOARD_FILE_FORMAT)
    expect(sizedLines.length).toBe(unsizedLines.length)

    // Round-trip: readBoardFile returns all three fields and writing again produces the exact same bytes.
    const read = readBoardFile(sizedFile as string)
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.board).toEqual(stateOf(sized))
      expect(writeBoardFile(read.board, read.meta)).toBe(sizedFile)
    }

    // Rule 7 fixed key order on every record line, and diff vs unsized file is ONLY the size fields on those lines.
    expect(sizedLines[0]).toBe(unsizedLines[0]) // header line byte-identical
    for (let i = 1; i < sizedLines.length; i++) {
      const sObj = JSON.parse(sizedLines[i]!) as Record<string, unknown>
      const uObj = JSON.parse(unsizedLines[i]!) as Record<string, unknown>
      expect(Object.keys(sObj), `line ${i + 1}: rule 7 key order`).toEqual(expectedRule7KeyOrder(Object.keys(sObj)))

      if (sObj.kind !== 'object' || sObj.id === 'tf') {
        expect(sizedLines[i], `line ${i + 1} (${String(sObj.id)}): byte-identical when no size field applies`).toBe(unsizedLines[i])
      } else {
        expect(sizedLines[i], `line ${i + 1} (${String(sObj.id)}): carries new size field`).not.toBe(unsizedLines[i])
        const stripped = { ...sObj }
        delete stripped.drawnHeight
        delete stripped.sourceWidth
        delete stripped.sourceHeight
        expect(stripped, `line ${i + 1} (${String(sObj.id)}): removing size fields matches unsized line`).toEqual(uObj)
      }
    }
  })

  it('Z10: sizes travel through diffBoards, compactOps, expandOps, and applyOpsChecked like any other field', () => {
    const before = docWith({
      objects: [
        growingText('t1', { drawnHeight: 48 }),
        wholeImage('i1'),
      ],
    })
    const next = stripDocSizes(before)
    objById<TextRecord>(next, 't1').text = 'Updated text\nSecond line'
    const after = withSizes(
      before,
      next,
      makeMeasure({ text: { t1: 84 }, image: { 'asset-i1': { width: 640, height: 480 } } }),
    )

    const ops = diffBoards(before, after)
    expect(ops.length).toBeGreaterThan(0)
    const roundTrippedOps = expandOps(compactOps(ops), before)
    expect(roundTrippedOps).toEqual(ops)

    const applied = applyOpsChecked(before, roundTrippedOps)
    expect(applied.ok).toBe(true)
    if (applied.ok) {
      expect(applied.board).toEqual(stateOf(after))
    }
  })
})
