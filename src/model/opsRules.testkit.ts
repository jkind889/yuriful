import { boardAppearance, BUILTIN_APPEARANCES } from './appearance.ts'
import type { BoardAppearance } from './appearance.ts'
import { DEFAULT_VIEWPORT, parseDoc, round, sceneEqual, serializeDoc, valuesEqual } from './doc.ts'
import type { BoardState } from './ops.ts'
import { canonicalTextContent, keepLinks, linkTargets, plainTextOf } from './textDoc.ts'
import { DEFAULT_TITLE, DOC_VERSION } from './types.ts'
import type { BlockNode, BoardDoc, CaptionSide, FontId, FrameEdge, FrameRecord, FrameWireRecord, ImageRecord, ObjectRecord, TextRecord, Viewport } from './types.ts'
import { FRAME_EDGES, sameWireEndpoints } from './wires.ts'

export const APPEARANCE_WARM: BoardAppearance = { style: { ...BUILTIN_APPEARANCES[1]!.style } }
export const APPEARANCE_BLUE: BoardAppearance = { style: { ...BUILTIN_APPEARANCES[2]!.style } }
export const APPEARANCE_WITH_PRESETS: BoardAppearance = {
  style: { ...BUILTIN_APPEARANCES[1]!.style },
  presets: [{ name: 'Studio', style: { background: '#efe8dc', pattern: 'grid', patternColor: '#cfc3ae' } }],
}

export const ALL_EDIT_KINDS = [
  'create', 'deleteSingle', 'deleteImageWithCaption', 'deleteFrameCascade',
  'geometry', 'moveFrameWithMembers', 'restack', 'editTextContent',
  'toggleFlags', 'membership', 'captionOp', 'frameNameOrWire',
  'duplicateOrPaste', 'boardMeta',
] as const

export type EditKind = (typeof ALL_EDIT_KINDS)[number]
/** `kind` is the first edit of the step; `kinds` lists every edit, one for most steps and two to four for the rest. */
export interface SeededStep { kind: EditKind; kinds: EditKind[]; before: BoardState; after: BoardState }
export interface SeededSequence { seed: number; steps: SeededStep[] }
export interface FrozenPair { label: string; a: BoardState; b: BoardState }

export const clone = <T>(value: T): T => structuredClone(value)
export const boardStateEqual = (a: BoardState, b: BoardState): boolean =>
  sceneEqual(a, b) && a.title === b.title && valuesEqual(a.appearance ?? null, b.appearance ?? null)

export const toBoardDoc = (state: BoardState, viewport: Viewport = DEFAULT_VIEWPORT): BoardDoc => ({
  version: DOC_VERSION, title: state.title, frames: state.frames, objects: state.objects,
  ...(state.wires && state.wires.length > 0 && { wires: state.wires }),
  viewport: { ...viewport },
  ...(state.appearance && { appearance: state.appearance }),
})

export function assertValidBoard(state: BoardState, context = 'board'): void {
  const doc = toBoardDoc(state)
  const direct = parseDoc(doc), stored = parseDoc(serializeDoc(doc))
  if (!direct || !boardStateEqual(direct, state)) throw new Error(`${context}: failed direct parseDoc round-trip`)
  if (!stored || !boardStateEqual(stored, state)) throw new Error(`${context}: failed serializeDoc/parseDoc round-trip`)
}

export const makeBoard = (p: Partial<BoardState> = {}): BoardState => ({
  title: p.title ?? DEFAULT_TITLE,
  frames: p.frames ? clone(p.frames) : [],
  objects: p.objects ? clone(p.objects) : [],
  ...(p.wires && p.wires.length > 0 && { wires: clone(p.wires) }),
  ...(p.appearance && { appearance: clone(p.appearance) }),
})
export const makeFrame = (id: string, o: Partial<FrameRecord> = {}): FrameRecord => ({ id, name: `Frame ${id}`, left: 40, top: 40, width: 420, height: 320, ...o })
export const makeImage = (id: string, o: Partial<ImageRecord> = {}): ImageRecord => ({ type: 'image', id, left: 80, top: 80, angle: 0, assetId: `asset-${id}`, scaleX: 1, scaleY: 1, ...o })
export const makeCompactText = (id: string, o: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id, left: 100, top: 180, angle: 0, text: `Note ${id}`, fontSize: 20, width: 240, ...o })
export const makeCaption = (id: string, imageId: string, o: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id, left: 80, top: 260, angle: 0, text: `Caption ${id}`, fontSize: 14, width: 180, captionOf: imageId, ...o })
export const makeWire = (id: string, fromFrameId: string, toFrameId: string, o: Partial<FrameWireRecord> = {}): FrameWireRecord => ({ id, fromFrameId, fromEdge: 'right', toFrameId, toEdge: 'left', ...o })

const DEFAULT_BLOCKS: BlockNode[] = [{
  type: 'bulletList',
  items: [
    { blocks: [{ type: 'paragraph', content: [{ text: 'First point' }] }] },
    { blocks: [{ type: 'paragraph', content: [{ text: 'Second ', bold: true }, { text: 'item', code: true }] }] },
  ],
}]
export function makeBlocksText(id: string, blocks: BlockNode[] = DEFAULT_BLOCKS, o: Partial<TextRecord> = {}): TextRecord {
  const b = clone(blocks)
  return { type: 'text', id, left: 220, top: 160, angle: 0, text: plainTextOf(b), fontSize: 18, width: 280, blocks: b, ...o }
}

export function makeFullBoard(): BoardState {
  const f1 = makeFrame('f1', { name: 'Cover', left: 0, top: 0, width: 500, height: 400 })
  const f2 = makeFrame('f2', { name: 'Notes', left: 600, top: 0, width: 480, height: 380, locked: true })
  const f3 = makeFrame('f3', { name: 'Back', left: 0, top: 480, width: 460, height: 320 })
  const i1 = makeImage('i1', { frameId: 'f1', crop: { x: 10, y: 12, width: 120, height: 90 } })
  const i2 = makeImage('i2', { left: 640, top: 40, scaleX: 0.75, scaleY: 0.75, angle: 12, locked: true })
  const t1 = makeCompactText('t1', { frameId: 'f1', text: 'Title line\nGo to notes', font: 'serif', align: 'center', color: '#2f5d8a', headings: [2], spans: [{ start: 11, end: 22, italic: true, link: 'f2' }], surface: 'card' })
  const b1 = makeBlocksText('b1', [
    { type: 'taskList', items: [{ checked: false, blocks: [{ type: 'paragraph', content: [{ text: 'Check ' }, { text: 'Cover', link: 'f1' }] }] }, { checked: true, blocks: [{ type: 'paragraph', content: [{ text: 'Done', code: true }] }] }] },
    { type: 'divider' },
  ], { frameId: 'f2', height: 180 })
  const c1 = makeCaption('c1', 'i1', { frameId: 'f1', captionSide: 'top', captionPosition: 0.5, captionBackground: '#f4e6d8' })
  const board = makeBoard({
    title: 'Studio Spread', frames: [f1, f2, f3], objects: [i1, i2, t1, b1, c1],
    wires: [makeWire('w1', 'f1', 'f2', { arrow: true }), makeWire('w2', 'f2', 'f3', { fromEdge: 'bottom', toEdge: 'top' })],
    appearance: APPEARANCE_WARM,
  })
  assertValidBoard(board, 'makeFullBoard')
  return board
}

// ---- Deterministic PRNG (Mulberry32, no Math.random) ---------------------------------------

export interface Rng { next(): number; int(min: number, max: number): number; pick<T>(items: readonly T[]): T; chance(p: number): boolean }
export function createRng(seed: number): Rng {
  let s = seed >>> 0
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (min, max) => min + Math.floor(next() * (max - min + 1)), pick: <T>(a: readonly T[]) => a[Math.floor(next() * a.length)]!, chance: (p) => next() < p }
}

// ---- Seeded random edit generator covering all 14 grid rows --------------------------------

const TITLES = ['Untitled board', 'Mood Board', 'Issue 04', 'Color Study', 'Vinyl Sleeves']
const FRAME_NAMES = ['Cover', 'Spread A', 'Refs', 'Typography', 'Drafts', 'Details']
const WORDS = ['Warm grain', 'Paper stock', 'First line\nSecond line', 'Sleeve note', 'Track list\nSide B']
const NON_DEFAULT_FONTS: readonly FontId[] = ['serif', 'mono', 'hand', 'display']
const COLORS = ['#2f5d8a', '#8c3b2b', '#2b6b4f', '#6b4c8a']
const CAP_BG = ['#f4e6d8', '#dde8f0', '#e8ead8']
const CAP_SIDES: readonly CaptionSide[] = ['top', 'left', 'right']

function setCanonicalText(rec: TextRecord, raw: Record<string, unknown>): void {
  const content = canonicalTextContent(raw)
  if (!content) throw new Error('generator produced invalid text content')
  delete rec.font; delete rec.align; delete rec.color; delete rec.spans; delete rec.headings; delete rec.blocks
  Object.assign(rec, content)
}

function makeRichBlocks(rng: Rng, frameIds: readonly string[]): BlockNode[] {
  const link = frameIds.length > 0 && rng.chance(0.45) ? rng.pick(frameIds) : undefined, c = rng.int(0, 3)
  if (c === 0) return [{ type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Alpha', ...(link && { link }) }] }] }, { blocks: [{ type: 'paragraph', content: [{ text: `Beta ${rng.int(1, 9)}`, italic: true }] }] }] }]
  if (c === 1) return [{ type: 'taskList', items: [{ checked: rng.chance(0.5), blocks: [{ type: 'paragraph', content: [{ text: 'Task item', ...(link && { link }) }] }] }] }, { type: 'divider' }]
  if (c === 2) return [{ type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: `Quote ${rng.int(1, 9)}`, code: true }] }] }]
  return [{ type: 'codeBlock', text: `const n = ${rng.int(1, 99)}` }]
}

function makeCompactRaw(rng: Rng, frameIds: readonly string[]): Record<string, unknown> {
  const text = rng.pick(WORDS), link = frameIds.length > 0 && rng.chance(0.4) ? rng.pick(frameIds) : undefined, end = Math.min(text.length, 4)
  return {
    text, font: rng.chance(0.4) ? rng.pick(NON_DEFAULT_FONTS) : undefined,
    align: rng.chance(0.3) ? rng.pick(['center', 'right'] as const) : undefined,
    color: rng.chance(0.3) ? rng.pick(COLORS) : undefined,
    headings: text.includes('\n') && rng.chance(0.45) ? [rng.int(1, 3)] : undefined,
    spans: end > 0 && (link || rng.chance(0.5)) ? [{ start: 0, end, ...(rng.chance(0.5) && { italic: true }), ...(rng.chance(0.4) && { bold: true }), ...(link && { link }) }] : undefined,
  }
}

function unclaimedImages(board: BoardState): ImageRecord[] {
  const claimed = new Set(board.objects.flatMap((o) => (o.type === 'text' && o.captionOf ? [o.captionOf] : [])))
  return board.objects.filter((o): o is ImageRecord => o.type === 'image' && !claimed.has(o.id))
}

function freeWirePair(board: BoardState, rng: Rng): { fromFrameId: string; fromEdge: FrameEdge; toFrameId: string; toEdge: FrameEdge } | null {
  if (board.frames.length < 2) return null
  const existing = board.wires ?? []
  for (let tries = 0; tries < 12; tries++) {
    const a = rng.pick(board.frames), b = rng.pick(board.frames)
    if (a.id === b.id) continue
    const cand = { fromFrameId: a.id, fromEdge: rng.pick(FRAME_EDGES), toFrameId: b.id, toEdge: rng.pick(FRAME_EDGES) }
    if (!existing.some((w) => sameWireEndpoints(w, cand))) return cand
  }
  return null
}

const syncWires = (board: BoardState, wires: FrameWireRecord[]): void => { if (wires.length > 0) board.wires = wires; else delete board.wires }
const insertRnd = <T>(arr: T[], rng: Rng, item: T): void => { arr.splice(rng.int(0, arr.length), 0, item) }

export function generateSequence(seed: number, stepCount = 25): SeededSequence {
  const rng = createRng(seed)
  let nextId = 1
  const uid = (p: string) => `${p}${nextId++}`

  let current: BoardState
  if (seed % 10 === 0) current = makeBoard()
  else {
    const f1 = makeFrame(uid('f'), { name: 'Cover', left: 0, top: 0 }), f2 = makeFrame(uid('f'), { name: 'Spread', left: 520, top: 20 })
    const i1 = makeImage(uid('i'), { frameId: f1.id }), i2 = makeImage(uid('i'), { left: 560, top: 80 })
    const t1 = makeCompactText(uid('t'), { frameId: f1.id, spans: [{ start: 0, end: 4, link: f2.id }] })
    const b1 = makeBlocksText(uid('b'), makeRichBlocks(rng, [f1.id, f2.id]), { frameId: f2.id })
    current = makeBoard({ title: rng.pick(TITLES), frames: [f1, f2], objects: [i1, i2, t1, b1, makeCaption(uid('c'), i1.id, { frameId: f1.id })], wires: [makeWire(uid('w'), f1.id, f2.id)] })
  }
  assertValidBoard(current, `seed=${seed} initial`)

  /**
   * Pastes a group under new ids throughout: one frame, or the two frames at the ends of a wire,
   * with their members and the wires between them, plus a captioned image with its caption. A
   * copied image brings its caption; a copied caption whose image stays behind is detached.
   */
  const pasteGroup = (board: BoardState): void => {
    const wires = board.wires ?? []
    const wire = wires.length > 0 && rng.chance(0.7) ? rng.pick(wires) : undefined
    const sourceFrames = new Set(wire ? [wire.fromFrameId, wire.toFrameId] : [rng.pick(board.frames).id])
    const ids = new Map<string, string>()
    for (const f of board.frames) if (sourceFrames.has(f.id)) ids.set(f.id, uid('f'))
    const captionedImages = board.objects.flatMap((o) => (o.type === 'text' && o.captionOf ? [o.captionOf] : []))
    const extraImage = captionedImages.length > 0 ? rng.pick(captionedImages) : undefined
    const picked = new Set(board.objects.filter((o) => (o.frameId !== undefined && sourceFrames.has(o.frameId)) || o.id === extraImage).map((o) => o.id))
    for (const o of board.objects) if (o.type === 'text' && o.captionOf && picked.has(o.captionOf)) picked.add(o.id)
    for (const o of board.objects) if (picked.has(o.id)) ids.set(o.id, uid(o.type === 'image' ? 'i' : o.captionOf ? 'c' : 't'))
    const newId = (id: string) => ids.get(id)!
    const frames = board.frames.filter((f) => ids.has(f.id)).map((f) => ({ ...clone(f), id: newId(f.id), left: round(f.left + 30), top: round(f.top + 30) }))
    const objects = board.objects.filter((o) => picked.has(o.id)).map((o) => {
      const copy = clone(o)
      copy.id = newId(o.id); copy.left = round(o.left + 30); copy.top = round(o.top + 30)
      if (copy.frameId !== undefined && ids.has(copy.frameId)) copy.frameId = newId(copy.frameId)
      if (copy.type === 'text' && copy.captionOf) {
        if (ids.has(copy.captionOf)) copy.captionOf = newId(copy.captionOf)
        else { delete copy.captionOf; delete copy.captionSide; delete copy.captionPosition }
      }
      return copy
    })
    const copiedWires = wires.filter((w) => ids.has(w.fromFrameId) && ids.has(w.toFrameId)).map((w) => ({ ...clone(w), id: uid('w'), fromFrameId: newId(w.fromFrameId), toFrameId: newId(w.toFrameId) }))
    board.frames.push(...frames); board.objects.push(...objects); syncWires(board, [...wires, ...copiedWires])
  }

  const applyEdit = (board: BoardState, kind: EditKind): boolean => {
    const frameIds = board.frames.map((f) => f.id), wires = board.wires ?? []
    const texts = board.objects.filter((o): o is TextRecord => o.type === 'text')
    const images = board.objects.filter((o): o is ImageRecord => o.type === 'image')
    const captions = texts.filter((t) => t.captionOf !== undefined)
    const hasRefs = (fid: string) =>
      board.objects.some((o) => o.frameId === fid || (o.type === 'text' && linkTargets(o).includes(fid))) ||
      wires.some((w) => w.fromFrameId === fid || w.toFrameId === fid)

    switch (kind) {
      case 'create': {
        const sub = rng.int(0, 5)
        if (sub === 0) { insertRnd(board.frames, rng, makeFrame(uid('f'), { name: rng.pick(FRAME_NAMES), left: rng.int(-200, 800), top: rng.int(-200, 600) })); return true }
        if (sub === 1) { insertRnd(board.objects, rng, makeImage(uid('i'), { left: rng.int(0, 600), top: rng.int(0, 500), ...(frameIds.length > 0 && rng.chance(0.5) && { frameId: rng.pick(frameIds) }) })); return true }
        if (sub === 2) { const rec = makeCompactText(uid('t'), { left: rng.int(0, 600), top: rng.int(0, 500) }); setCanonicalText(rec, makeCompactRaw(rng, frameIds)); insertRnd(board.objects, rng, rec); return true }
        if (sub === 3) { insertRnd(board.objects, rng, makeBlocksText(uid('b'), makeRichBlocks(rng, frameIds), { left: rng.int(0, 600), top: rng.int(0, 500) })); return true }
        if (sub === 4) { const free = unclaimedImages(board); if (free.length === 0) return false; insertRnd(board.objects, rng, makeCaption(uid('c'), rng.pick(free).id, rng.chance(0.5) ? { captionSide: rng.pick(CAP_SIDES) } : {})); return true }
        const pair = freeWirePair(board, rng); if (!pair) return false
        const nextWires = [...wires]
        insertRnd(nextWires, rng, makeWire(uid('w'), pair.fromFrameId, pair.toFrameId, { fromEdge: pair.fromEdge, toEdge: pair.toEdge, ...(rng.chance(0.5) && { arrow: true }) }))
        syncWires(board, nextWires); return true
      }
      case 'deleteSingle': {
        const freeFrames = board.frames.filter((f) => !hasRefs(f.id)), freeImgs = unclaimedImages(board), cands: Array<() => void> = []
        if (freeFrames.length > 0) cands.push(() => { const id = rng.pick(freeFrames).id; board.frames = board.frames.filter((x) => x.id !== id) })
        if (freeImgs.length > 0) cands.push(() => { const id = rng.pick(freeImgs).id; board.objects = board.objects.filter((x) => x.id !== id) })
        if (texts.length > 0) cands.push(() => { const id = rng.pick(texts).id; board.objects = board.objects.filter((x) => x.id !== id) })
        if (wires.length > 0) cands.push(() => { const id = rng.pick(wires).id; syncWires(board, wires.filter((x) => x.id !== id)) })
        if (cands.length === 0) return false
        rng.pick(cands)(); return true
      }
      case 'deleteImageWithCaption': {
        if (captions.length === 0) return false
        const cap = rng.pick(captions); board.objects = board.objects.filter((o) => o.id !== cap.captionOf && o.id !== cap.id); return true
      }
      case 'deleteFrameCascade': {
        const rich = board.frames.filter((f) => hasRefs(f.id)); if (rich.length === 0) return false
        const fid = rng.pick(rich).id
        board.frames = board.frames.filter((x) => x.id !== fid)
        syncWires(board, wires.filter((w) => w.fromFrameId !== fid && w.toFrameId !== fid))
        board.objects = board.objects.map((o) => {
          const next = o.frameId === fid ? (() => { const copy = { ...o }; delete copy.frameId; return copy })() : o
          return next.type === 'text' ? keepLinks(next, (id) => id !== fid) : next
        })
        return true
      }
      case 'geometry': {
        if (board.frames.length > 0 && (board.objects.length === 0 || rng.chance(0.3))) {
          const f = rng.pick(board.frames); f.left = round(f.left + rng.int(-40, 40) + 1); f.top = round(f.top + rng.int(-40, 40) + 1)
          if (rng.chance(0.5)) { f.width = round(Math.max(80, f.width + rng.int(-30, 50))); f.height = round(Math.max(80, f.height + rng.int(-30, 50))) }
          return true
        }
        if (board.objects.length === 0) return false
        const o = rng.pick(board.objects), mode = rng.int(0, 2)
        if (mode === 0) { o.left = round(o.left + rng.int(-50, 50) + 2); o.top = round(o.top + rng.int(-50, 50) + 2) }
        else if (mode === 1) { if (o.type === 'image') { o.scaleX = round(0.4 + rng.next() * 1.6); o.scaleY = round(0.4 + rng.next() * 1.6) } else o.width = round(120 + rng.next() * 260) }
        else o.angle = round((o.angle + rng.int(10, 170)) % 360)
        return true
      }
      case 'moveFrameWithMembers': {
        const owners = board.frames.filter((f) => board.objects.some((o) => o.frameId === f.id)); if (owners.length === 0) return false
        const f = rng.pick(owners), dx = rng.int(10, 60), dy = rng.int(-40, 40) || 15
        f.left = round(f.left + dx); f.top = round(f.top + dy)
        for (const o of board.objects) if (o.frameId === f.id) { o.left = round(o.left + dx); o.top = round(o.top + dy) }
        return true
      }
      case 'restack': {
        const mv = <T>(arr: T[]) => { const i = rng.int(0, arr.length - 1); let j = rng.int(0, arr.length - 1); if (j === i) j = (i + 1) % arr.length; arr.splice(j, 0, arr.splice(i, 1)[0]!) }
        const stacks: Array<() => void> = []
        if (board.frames.length >= 2) stacks.push(() => mv(board.frames))
        if (board.objects.length >= 2) stacks.push(() => mv(board.objects))
        if (wires.length >= 2) stacks.push(() => { const next = [...wires]; mv(next); syncWires(board, next) })
        if (stacks.length === 0) return false
        rng.pick(stacks)(); return true
      }
      case 'editTextContent': {
        if (texts.length === 0) return false
        const t = rng.pick(texts), wantRich = t.blocks ? !rng.chance(0.45) : rng.chance(0.4)
        setCanonicalText(t, wantRich ? { text: '', font: t.font, align: t.align, color: t.color, blocks: makeRichBlocks(rng, frameIds) } : makeCompactRaw(rng, frameIds))
        return true
      }
      case 'toggleFlags': {
        const sub = rng.int(0, 3)
        if (sub === 0 && (board.frames.length > 0 || board.objects.length > 0)) {
          const t: FrameRecord | ObjectRecord = board.frames.length > 0 && (board.objects.length === 0 || rng.chance(0.4)) ? rng.pick(board.frames) : rng.pick(board.objects)
          if (t.locked) delete t.locked; else t.locked = true; return true
        }
        if (sub === 1 && images.length > 0) {
          const img = rng.pick(images)
          if (!img.crop) img.crop = { x: 10, y: 12, width: 100, height: 80 }
          else if (rng.chance(0.5)) img.crop = { x: rng.int(0, 30), y: rng.int(0, 30), width: rng.int(40, 140), height: rng.int(40, 140) }
          else delete img.crop
          return true
        }
        if (sub === 2 && texts.length > 0) { const t = rng.pick(texts); if (t.surface === 'card') delete t.surface; else t.surface = 'card'; return true }
        if (texts.length > 0) { const t = rng.pick(texts); if (t.height !== undefined) delete t.height; else t.height = rng.int(80, 260); return true }
        return false
      }
      case 'membership': {
        if (board.objects.length === 0 || board.frames.length === 0) return false
        const o = rng.pick(board.objects); if (o.frameId && rng.chance(0.5)) delete o.frameId; else o.frameId = rng.pick(frameIds); return true
      }
      case 'captionOp': {
        const freeImgs = unclaimedImages(board), uncaptioned = texts.filter((t) => !t.captionOf)
        if (captions.length > 0 && (freeImgs.length === 0 || rng.chance(0.65))) {
          const cap = rng.pick(captions)
          if (rng.chance(0.4)) { delete cap.captionOf; delete cap.captionSide; delete cap.captionPosition }
          else {
            const side = rng.chance(0.3) ? undefined : rng.pick(CAP_SIDES)
            if (side) cap.captionSide = side; else delete cap.captionSide
            cap.captionPosition = round(rng.next())
            if (rng.chance(0.5)) cap.captionBackground = rng.pick(CAP_BG); else delete cap.captionBackground
          }
          return true
        }
        if (freeImgs.length === 0 || uncaptioned.length === 0) return false
        const t = rng.pick(uncaptioned); t.captionOf = rng.pick(freeImgs).id; t.captionSide = rng.pick(CAP_SIDES); t.captionPosition = round(rng.next()); return true
      }
      case 'frameNameOrWire': {
        if (wires.length > 0 && rng.chance(0.6)) {
          const w = rng.pick(wires)
          if (rng.chance(0.5)) { if (w.arrow) delete w.arrow; else w.arrow = true; return true }
          const flipped = { fromFrameId: w.toFrameId, fromEdge: w.toEdge, toFrameId: w.fromFrameId, toEdge: w.fromEdge }
          if (!wires.some((o) => o.id !== w.id && sameWireEndpoints(o, flipped))) { Object.assign(w, flipped); return true }
        }
        if (board.frames.length === 0) return false
        rng.pick(board.frames).name = `${rng.pick(FRAME_NAMES)} ${rng.int(1, 99)}`; return true
      }
      case 'duplicateOrPaste': {
        if (board.frames.length === 0 && board.objects.length === 0) return false
        if (board.frames.length > 0 && rng.chance(0.4)) { pasteGroup(board); return true }
        for (let k = 0; k < rng.int(1, 2); k++) {
          if (board.frames.length > 0 && (board.objects.length === 0 || rng.chance(0.35))) {
            const src = clone(rng.pick(board.frames)); src.id = uid('f'); src.left = round(src.left + 24); src.top = round(src.top + 24); board.frames.push(src)
          } else if (board.objects.length > 0) {
            const src = clone(rng.pick(board.objects)); src.id = uid(src.type === 'image' ? 'i' : 't'); src.left = round(src.left + 20); src.top = round(src.top + 20)
            if (src.type === 'text' && src.captionOf) { delete src.captionOf; delete src.captionSide; delete src.captionPosition }
            board.objects.push(src)
          }
        }
        return true
      }
      case 'boardMeta': {
        const sub = rng.int(0, 2)
        if (sub !== 1) board.title = `${rng.pick(TITLES)} ${rng.int(1, 50)}`
        if (sub !== 0) {
          const pick = rng.pick([undefined, APPEARANCE_WARM, APPEARANCE_BLUE, APPEARANCE_WITH_PRESETS] as const)
          const next = pick ? boardAppearance(pick) : undefined
          if (next) board.appearance = next; else delete board.appearance
        }
        return true
      }
    }
  }

  const steps: SeededStep[] = []
  for (let step = 0; step < stepCount; step++) {
    const before = clone(current)
    // About a third of the steps make two to four edits, so that one list mixes restacks with adds, removes and sets.
    const editCount = rng.chance(0.35) ? rng.int(2, 4) : 1
    const kinds: EditKind[] = []
    let board = clone(current)
    for (let e = 0; e < editCount; e++) {
      let chosen: EditKind = e === 0 ? ALL_EDIT_KINDS[(seed + step) % ALL_EDIT_KINDS.length]! : rng.pick(ALL_EDIT_KINDS)
      let next = clone(board), ok = applyEdit(next, chosen)
      for (let tries = 0; tries < 8 && !ok; tries++) { chosen = rng.pick(ALL_EDIT_KINDS); next = clone(board); ok = applyEdit(next, chosen) }
      if (!ok) { chosen = 'boardMeta'; next = clone(board); applyEdit(next, chosen) }
      kinds.push(chosen)
      assertValidBoard(next, `seed=${seed} step=${step} edit=${e} (${kinds.join(', ')})`)
      board = next
    }
    steps.push({ kind: kinds[0]!, kinds, before, after: board }); current = board
  }
  return { seed, steps }
}

// ---- Frozen reference scene loader ---------------------------------------------------------

interface NodeFs { existsSync(p: string): boolean; readdirSync(p: string, o: { withFileTypes: true }): Array<{ name: string; isDirectory(): boolean }>; readFileSync(p: string, enc: 'utf8'): string }
interface NodePath { join(...parts: string[]): string }
const node = <T>(name: string): Promise<T> => import(/* @vite-ignore */ `node:${name}`) as Promise<T>
const TAG_VALS: Record<string, unknown> = { undefined, NaN, Infinity, '-Infinity': -Infinity, '-0': -0 }

function decodeTagged(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decodeTagged)
  if (v && typeof v === 'object') {
    const tag = (v as { $?: unknown }).$
    if (Object.keys(v).length === 1 && typeof tag === 'string' && tag in TAG_VALS) return TAG_VALS[tag]
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodeTagged(x)]))
  }
  return v
}

function collectScenes(v: unknown, out: BoardState[]): void {
  if (!v || typeof v !== 'object') return
  if (Array.isArray(v)) { for (const x of v) collectScenes(x, out); return }
  const r = v as Record<string, unknown>
  if (Array.isArray(r.frames) && Array.isArray(r.objects)) {
    const p = parseDoc({ version: DOC_VERSION, title: typeof r.title === 'string' && r.title.trim() !== '' ? r.title : DEFAULT_TITLE, frames: r.frames, objects: r.objects, ...(r.wires !== undefined && { wires: r.wires }), ...(r.appearance !== undefined && { appearance: r.appearance }), viewport: DEFAULT_VIEWPORT })
    if (p) out.push(makeBoard({ title: p.title, frames: p.frames, objects: p.objects, ...(p.wires && { wires: p.wires }), ...(p.appearance && { appearance: p.appearance }) }))
    return
  }
  for (const k of Object.keys(r)) collectScenes(r[k], out)
}

export async function loadFrozenReferencePairs(): Promise<FrozenPair[]> {
  const fs = await node<NodeFs>('fs'), path = await node<NodePath>('path')
  const walk = (d: string): string[] => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => { const f = path.join(d, e.name); return e.isDirectory() ? walk(f) : e.name.endsWith('.json') ? [f] : [] }) : []
  const pairs: FrozenPair[] = []
  for (const root of ['e2e/fabric-reference', 'src/editor/testing/fabric-reference']) {
    for (const file of walk(root)) {
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries?: Record<string, { value: unknown }> }
      for (const [k, entry] of Object.entries(json.entries ?? {})) {
        const scenes: BoardState[] = []
        collectScenes(decodeTagged(entry.value), scenes)
        for (let i = 0; i + 1 < scenes.length; i++) pairs.push({ label: `${file} :: ${k} [${i}->${i + 1}]`, a: scenes[i]!, b: scenes[i + 1]! })
      }
    }
  }
  return pairs
}
