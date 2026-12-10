import { captionGap, captionImageBounds, captionPlacement } from '../captions.ts'
import { DEFAULT_VIEWPORT, MAX_FONT_SIZE, MIN_FONT_SIZE, clamp, normalizeFrameName, round, roundPositive } from '../doc.ts'
import { DEFAULT_FRAME_SCREEN, MIN_FRAME_SIZE, ownerAfterManipulation } from '../frames.ts'
import { noteDocToBlocks, readNoteMarkdown } from '../notes/index.ts'
import type { BoardState } from '../ops.ts'
import { paperPad } from '../paper.ts'
import { STAND_IN_IMAGE, boxOf, oneLineHeight } from '../sizes.ts'
import { withBlocks } from '../textDoc.ts'
import { DOC_VERSION } from '../types.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, TextRecord } from '../types.ts'
import type { Point, Rect, Size } from '../viewport.ts'
import { fitImageScale } from '../viewport.ts'
import { PLACE_GAP, placeAnywhere, placeBelow, placeBeside, placeInFrame, wireEdges } from './placement.ts'
import type { Sizer } from './placement.ts'
import { NEW_TEXT_FONT_SIZE, additionName, additionNamed, captionOfImage, newCaption, findRecord, isFrameRecord, labelOf, nameOf, placeTarget, referencesOf } from './shared.ts'
import type { Addition } from './shared.ts'
import type {
  Place,
  Proposal,
  ProposalItem,
  ResizePatch,
  ResolvedAddFrame,
  ResolvedAddImage,
  ResolvedAddText,
  ResolvedAddWire,
  ResolvedCaption,
  ResolvedItem,
  ResolvedMove,
  ResolvedMoveTarget,
  ResolvedResize,
} from './types.ts'

/**
 * Proposed items resolved against the live board: sizes, positions, owners, wire edges, fallbacks and
 * `#name` dependencies (agent canvas Slice 7, rules A9, A11 to A18, A26, P3 to P8, T3, T5, T6, T9,
 * T10). Pure: no DOM, Fabric, Node or server; nothing given is changed.
 */

/** A new text wraps at ten font sizes (`Editor.addTextAt`), a new note card at sixteen (`Editor.addNote`). */
const NEW_TEXT_EMS = 10
const NEW_NOTE_EMS = 16
/** An image is scaled as an imported one is at 100% zoom: its longest side at most this (A12). */
const IMPORT_LONGEST_SIDE = 480

const centreOf = (r: Rect): Point => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })
const rectAt = (x: number, y: number, size: Size): Rect => ({ left: x, top: y, right: x + size.width, bottom: y + size.height })
const sizeOf = (r: Rect): Size => ({ width: r.right - r.left, height: r.bottom - r.top })
const shift = (r: Rect, dx: number, dy: number): Rect => ({ left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy })
const union = (a: Rect, b: Rect): Rect => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) })

const docOf = (board: BoardState): BoardDoc => ({ version: DOC_VERSION, title: board.title, frames: board.frames, objects: board.objects, viewport: { ...DEFAULT_VIEWPORT } })

/** The board as resolving goes along: every frame and card where it is after the items resolved so far (P8). */
class Working {
  readonly frames: FrameRecord[]
  readonly objects: Map<string, ObjectRecord>
  readonly boxes = new Map<string, Rect>()
  /** Cards and frames that are on their way somewhere in the current move: left out of what is in the way (A14). */
  readonly moving = new Set<string>()
  private readonly doc: BoardDoc

  constructor(board: BoardState) {
    this.doc = docOf(board)
    this.frames = board.frames.map((f) => ({ ...f }))
    this.objects = new Map(board.objects.map((o) => [o.id, o]))
    for (const f of board.frames) this.boxes.set(f.id, boxOf(f, this.doc))
    for (const o of board.objects) this.boxes.set(o.id, boxOf(o, this.doc))
  }

  record(id: string): FrameRecord | ObjectRecord | undefined {
    return this.frames.find((f) => f.id === id) ?? this.objects.get(id)
  }

  /** What a placed item keeps clear of (T9): images and texts, and frames too when `withFrames`. */
  obstacles(withFrames: boolean): Rect[] {
    const out: Rect[] = []
    if (withFrames) for (const f of this.frames) if (!this.moving.has(f.id)) out.push(this.boxes.get(f.id)!)
    for (const o of this.objects.values()) if (!this.moving.has(o.id)) out.push(this.boxes.get(o.id)!)
    return out
  }

  addObject(rec: ObjectRecord, box: Rect): void {
    this.objects.set(rec.id, rec)
    this.boxes.set(rec.id, box)
  }

  addFrame(rec: FrameRecord, box: Rect): void {
    this.frames.push(rec)
    this.boxes.set(rec.id, box)
  }

  /** Moves a card or a frame by (`dx`, `dy`) in this working copy. */
  moveBy(id: string, dx: number, dy: number): void {
    const box = this.boxes.get(id)
    if (box) this.boxes.set(id, shift(box, dx, dy))
    const frame = this.frames.findIndex((f) => f.id === id)
    if (frame >= 0) this.frames[frame] = { ...this.frames[frame]!, left: this.frames[frame]!.left + dx, top: this.frames[frame]!.top + dy }
    const obj = this.objects.get(id)
    if (obj) this.objects.set(id, { ...obj, left: obj.left + dx, top: obj.top + dy })
  }

  setOwner(id: string, frameId: string | undefined): void {
    const obj = this.objects.get(id)
    if (!obj) return
    const next = { ...obj }
    if (frameId === undefined) delete next.frameId
    else next.frameId = frameId
    this.objects.set(id, next)
  }

  boxOfRecord(rec: FrameRecord | ObjectRecord): Rect {
    return boxOf(rec, this.doc)
  }
}

/** What a reference of an item stands for while resolving. */
type Target =
  | { kind: 'live'; id: string; box: Rect; frameId?: string; isFrame: boolean }
  | { kind: 'fallback'; name: string }
  | { kind: 'unavailable' }

/** A text's height as the tab measures it, or one line of its size when the measure is not a size (A12). */
function measure(sizer: Sizer, rec: TextRecord): number {
  try {
    const h = sizer.textHeight(rec)
    if (typeof h === 'number' && Number.isFinite(h) && h > 0) return h
  } catch {
    /* fall through to the stand-in */
  }
  return oneLineHeight(rec)
}

/** A new text box on paper, as the Text tool makes one (A24), with `blocks` as its words. */
function newText(id: string, width: number, blocks: Parameters<typeof withBlocks>[1], extra: Partial<TextRecord> = {}): TextRecord {
  const base: TextRecord = { id, type: 'text', text: '', fontSize: NEW_TEXT_FONT_SIZE, width: roundPositive(width), angle: 0, left: 0, top: 0, surface: 'card', ...extra }
  return withBlocks(base, blocks)
}

/** The smallest width a new text is given: one font size of words between its paper's sides. */
const minTextWidth = () => NEW_TEXT_FONT_SIZE + 2 * paperPad({ fontSize: NEW_TEXT_FONT_SIZE, surface: 'card' }).x

interface Context {
  proposal: Proposal
  board: BoardState
  work: Working
  sizer: Sizer
  newId: () => string
  noteWords?: (file: string) => string | null
  /** Each pending addition resolved so far, by `#name`. */
  made: Map<string, { id: string; isFrame: boolean }>
}

/** A reference (stored id or `#name`) on the working board (A9, A26, T3). */
function target(ctx: Context, item: ProposalItem, ref: string): Target {
  const { work, proposal } = ctx
  const live = (id: string): Target => {
    const rec = work.record(id)
    if (!rec) return { kind: 'unavailable' }
    return { kind: 'live', id, box: work.boxes.get(id)!, isFrame: isFrameRecord(rec), ...(!isFrameRecord(rec) && rec.frameId !== undefined && { frameId: rec.frameId }) }
  }
  if (ref.startsWith('#')) {
    const added = additionNamed(proposal, ref)
    if (!added) return { kind: 'unavailable' }
    const resolved = ctx.made.get(ref)
    if (resolved) return live(resolved.id)
    if (added.outcome?.state === 'accepted' && added.outcome.made !== undefined && work.record(added.outcome.made)) return live(added.outcome.made)
    if (added.outcome) return { kind: 'fallback', name: additionName(added) }
    return { kind: 'unavailable' }
  }
  if (work.record(ref)) return live(ref)
  const label = labelOf(item, ref)
  const rec = findRecord(ctx.board, ref)
  return { kind: 'fallback', name: label ?? (rec ? nameOf(rec, ctx.board) : ref) }
}

/**
 * Where a footprint of `size` goes for `place` (A13, A9, T5, T9), or null when its place cannot be used and
 * it must not fall back. `owner` is the frame a card placed "in" a live frame belongs to, wherever its centre
 * lands (A18): naming the frame says whose it is.
 */
function position(ctx: Context, item: ProposalItem, place: Place | undefined, size: Size, opts: { isFrame: boolean; fallBack: boolean }): { at: Point; note?: string; owner?: string } | null {
  const { work } = ctx
  const everything = () => work.obstacles(true)
  const anywhere = () => placeAnywhere(size, everything())
  if (!place) return { at: anywhere() }
  const t = placeTarget(place)
  const where = target(ctx, item, t.ref)
  if (where.kind !== 'live') {
    if (!opts.fallBack) return null
    const note = where.kind === 'fallback' ? `${where.name} is gone, so this goes beside everything else.` : undefined
    return { at: anywhere(), ...(note !== undefined && { note }) }
  }
  const others = work.obstacles(opts.isFrame)
  if (t.how === 'below') return { at: placeBelow(where.box, size, others) }
  if (t.how === 'beside') return { at: placeBeside(where.box, size, others) }
  if (!where.isFrame) return opts.fallBack ? { at: anywhere() } : null
  if (t.after !== undefined) {
    // T5: below the card it is to follow while that card is still in this frame; else plainly in the frame.
    const after = target(ctx, item, t.after)
    if (after.kind === 'live' && !after.isFrame && after.frameId === where.id) return { at: placeBelow(after.box, size, others), owner: where.id }
  }
  return { at: placeInFrame(where.box, size, others), owner: where.id }
}

/** The frame (if any) a place puts things in, for bringing a card down to its inside width (A12). */
function frameOfPlace(ctx: Context, item: ProposalItem, place: Place | undefined): Rect | null {
  if (!place || !('in' in place)) return null
  const where = target(ctx, item, place.in)
  return where.kind === 'live' && where.isFrame ? where.box : null
}

/** The width a place gives a new card (A12): B's width below B, else `fallback`, brought down to a frame's inside. */
function widthFor(ctx: Context, item: ProposalItem, place: Place | undefined, fallback: number): number {
  if (place && 'below' in place) {
    const below = target(ctx, item, place.below)
    if (below.kind === 'live') return below.box.right - below.box.left
  }
  const frame = frameOfPlace(ctx, item, place)
  return frame ? Math.min(fallback, frame.right - frame.left - 2 * PLACE_GAP) : fallback
}

/**
 * The owner a card placed at `box` gets (A18): the frame it was placed "in" (`placedIn`), else
 * `ownerAfterManipulation` on its centre (below, beside, wherever it fits, or a fallback).
 */
const ownerAt = (ctx: Context, current: string | undefined, box: Rect, coTransformed: ReadonlySet<string>, placedIn: string | undefined) =>
  placedIn ?? ownerAfterManipulation(current, centreOf(box), ctx.work.frames, coTransformed)

/** The pending additions of `proposal` an item depends on through `#name` (A26). */
function pendingDependencies(proposal: Proposal, item: ProposalItem): Addition[] {
  const out: Addition[] = []
  for (const ref of referencesOf(item)) {
    const added = additionNamed(proposal, ref)
    if (added && !added.outcome && added.n !== item.n && !out.includes(added)) out.push(added)
  }
  return out
}

function resolveAddText(ctx: Context, item: Extract<ProposalItem, { kind: 'add-text' }>, base: { n: number; dependsOn?: number[] }): ResolvedAddText {
  const note = item.note !== undefined
  const fallbackWidth = (note ? NEW_NOTE_EMS : NEW_TEXT_EMS) * NEW_TEXT_FONT_SIZE + 2 * paperPad({ fontSize: NEW_TEXT_FONT_SIZE, surface: 'card' }).x
  const width = Math.max(minTextWidth(), widthFor(ctx, item, item.place, fallbackWidth))
  // T6: a note card carries its file's words, converted as `Editor.addNote` converts them.
  let words: string
  if (note) {
    let fileWords: string | null
    try {
      fileWords = ctx.noteWords?.(item.note!) ?? null
    } catch {
      fileWords = null
    }
    words = typeof fileWords === 'string' ? fileWords : ''
  } else {
    words = item.words!
  }
  const draft = newText(ctx.newId(), width, noteDocToBlocks(readNoteMarkdown(words)), note ? { noteFile: item.note } : {})
  const size = { width: draft.width, height: measure(ctx.sizer, draft) }
  const placed = position(ctx, item, item.place, size, { isFrame: false, fallBack: true })!
  const record: TextRecord = { ...draft, left: round(placed.at.x), top: round(placed.at.y) }
  const box = rectAt(record.left, record.top, size)
  const owner = ownerAt(ctx, undefined, box, new Set(), placed.owner)
  if (owner !== undefined) record.frameId = owner
  ctx.work.addObject(record, box)
  if (item.name !== undefined) ctx.made.set(`#${item.name}`, { id: record.id, isFrame: false })
  return { ...base, kind: 'add-text', record, box, ...(placed.note !== undefined && { fallbackNote: placed.note }) }
}

function resolveAddImage(ctx: Context, item: Extract<ProposalItem, { kind: 'add-image' }>, base: { n: number; dependsOn?: number[] }): ResolvedAddImage {
  const source = { width: item.sourceWidth, height: item.sourceHeight }
  let scale: number
  if (item.place && 'below' in item.place && target(ctx, item, item.place.below).kind === 'live') {
    scale = widthFor(ctx, item, item.place, source.width) / source.width
  } else {
    scale = fitImageScale(source.width, source.height, IMPORT_LONGEST_SIDE)
    const frame = frameOfPlace(ctx, item, item.place)
    const inside = frame ? frame.right - frame.left - 2 * PLACE_GAP : Infinity
    if (inside > 0 && source.width * scale > inside) scale = inside / source.width
  }
  const id = ctx.newId()
  const image: ImageRecord = { id, type: 'image', assetId: item.asset, left: 0, top: 0, angle: 0, scaleX: scale, scaleY: scale, sourceWidth: item.sourceWidth, sourceHeight: item.sourceHeight }
  const imageSize = { width: source.width * scale, height: source.height * scale }
  // A captioned image is placed with its caption under it, so the caption lands clear too.
  let caption = item.caption !== undefined ? newCaption(ctx.newId(), image, rectAt(0, 0, imageSize), item.caption) : undefined
  const captionHeight = caption ? measure(ctx.sizer, caption) : 0
  const footprint = caption ? { width: imageSize.width, height: imageSize.height + captionGap(NEW_TEXT_FONT_SIZE) + captionHeight } : imageSize
  const placed = position(ctx, item, item.place, footprint, { isFrame: false, fallBack: true })!
  const record: ImageRecord = { ...image, left: round(placed.at.x), top: round(placed.at.y) }
  const box = captionImageBounds(record, source)
  const owner = ownerAt(ctx, undefined, box, new Set(), placed.owner)
  if (owner !== undefined) record.frameId = owner
  ctx.work.addObject(record, box)
  if (caption) {
    const placement = captionPlacement(box, undefined, { fontSize: NEW_TEXT_FONT_SIZE, width: 0, height: 0 })
    caption = { ...caption, ...placement }
    if (owner !== undefined) caption.frameId = owner
    else delete caption.frameId
    ctx.work.addObject(caption, rectAt(caption.left, caption.top, { width: caption.width, height: captionHeight }))
  }
  if (item.name !== undefined) ctx.made.set(`#${item.name}`, { id, isFrame: false })
  return { ...base, kind: 'add-image', record, ...(caption && { caption }), box, ...(placed.note !== undefined && { fallbackNote: placed.note }) }
}

function resolveAddFrame(ctx: Context, item: Extract<ProposalItem, { kind: 'add-frame' }>, base: { n: number; dependsOn?: number[] }): ResolvedAddFrame {
  // A16: the default frame unless a size is given, each side held to the editor's least.
  const size = {
    width: roundPositive(Math.max(MIN_FRAME_SIZE, item.width ?? DEFAULT_FRAME_SCREEN.width)),
    height: roundPositive(Math.max(MIN_FRAME_SIZE, item.height ?? DEFAULT_FRAME_SCREEN.height)),
  }
  const placed = position(ctx, item, item.place, size, { isFrame: true, fallBack: true })!
  const record: FrameRecord = { id: ctx.newId(), name: normalizeFrameName(item.title), left: round(placed.at.x), top: round(placed.at.y), ...size }
  const box = rectAt(record.left, record.top, size)
  ctx.work.addFrame(record, box)
  if (item.name !== undefined) ctx.made.set(`#${item.name}`, { id: record.id, isFrame: true })
  return { ...base, kind: 'add-frame', record, box, ...(placed.note !== undefined && { fallbackNote: placed.note }) }
}

function resolveAddWire(ctx: Context, item: Extract<ProposalItem, { kind: 'add-wire' }>, base: { n: number; dependsOn?: number[] }): ResolvedAddWire | null {
  const from = target(ctx, item, item.from)
  const to = target(ctx, item, item.to)
  if (from.kind !== 'live' || to.kind !== 'live' || !from.isFrame || !to.isFrame || from.id === to.id) return null
  if ((ctx.board.wires ?? []).some((w) => w.fromFrameId === from.id && w.toFrameId === to.id)) return null
  const edges = wireEdges(from.box, to.box)
  return { ...base, kind: 'add-wire', record: { id: ctx.newId(), fromFrameId: from.id, fromEdge: edges.fromEdge, toFrameId: to.id, toEdge: edges.toEdge, ...(item.arrow && { arrow: true as const }) } }
}

/** Everything that goes along when `id` moves: an image's caption, a frame's members and their captions. */
function followersOf(work: Working, id: string): string[] {
  const out: string[] = []
  const rec = work.record(id)
  if (!rec) return out
  const captionOf = (imageId: string) => [...work.objects.values()].find((o) => o.type === 'text' && o.captionOf === imageId)?.id
  if (isFrameRecord(rec)) {
    for (const o of work.objects.values()) {
      if (o.frameId !== id) continue
      out.push(o.id)
      const cap = captionOf(o.id)
      if (cap && !out.includes(cap)) out.push(cap)
    }
  } else if (rec.type === 'image') {
    const cap = captionOf(id)
    if (cap) out.push(cap)
  }
  return out
}

function resolveMove(ctx: Context, item: Extract<ProposalItem, { kind: 'move' }>, base: { n: number; dependsOn?: number[] }): ResolvedMove | null {
  const { work } = ctx
  if (item.items.some((id) => !work.record(id))) return null
  const placeTargetState = target(ctx, item, placeTarget(item.place).ref)
  if (placeTargetState.kind !== 'live') return null
  const followers = new Map(item.items.map((id) => [id, followersOf(work, id).filter((f) => !item.items.includes(f))]))
  for (const id of item.items) {
    work.moving.add(id)
    for (const f of followers.get(id)!) work.moving.add(f)
  }
  const movedFrames = new Set(item.items.filter((id) => isFrameRecord(work.record(id)!)))
  const moves: ResolvedMoveTarget[] = []
  for (const id of item.items) {
    const rec = work.record(id)!
    const own = work.boxes.get(id)!
    // A moved image is placed with its caption, as a new one is.
    const capId = !isFrameRecord(rec) && rec.type === 'image' ? followers.get(id)!.find((f) => work.objects.get(f)?.type === 'text' && (work.objects.get(f) as TextRecord).captionOf === id) : undefined
    const footprint = capId ? union(own, work.boxes.get(capId)!) : own
    const placed = position(ctx, item, item.place, sizeOf(footprint), { isFrame: isFrameRecord(rec), fallBack: false })
    if (!placed) {
      for (const m of [...item.items, ...[...followers.values()].flat()]) work.moving.delete(m)
      return null
    }
    const left = round(placed.at.x - footprint.left + rec.left)
    const top = round(placed.at.y - footprint.top + rec.top)
    const dx = left - rec.left
    const dy = top - rec.top
    work.moving.delete(id)
    work.moveBy(id, dx, dy)
    for (const f of followers.get(id)!) {
      work.moving.delete(f)
      work.moveBy(f, dx, dy)
    }
    const box = work.boxes.get(id)!
    const target: ResolvedMoveTarget = { id, left, top, box }
    if (!isFrameRecord(rec)) {
      const owner = ownerAt(ctx, rec.frameId, box, movedFrames, placed.owner)
      work.setOwner(id, owner)
      if (capId) work.setOwner(capId, owner)
      if (owner !== undefined) target.frameId = owner
    }
    moves.push(target)
  }
  return { ...base, kind: 'move', moves }
}

function resolveResize(ctx: Context, item: Extract<ProposalItem, { kind: 'resize' }>, base: { n: number; dependsOn?: number[] }): ResolvedResize | null {
  const rec = ctx.work.record(item.item)
  if (!rec) return null
  const patch: ResizePatch = {}
  if (isFrameRecord(rec)) {
    const f = item.times ?? item.width! / rec.width
    patch.width = roundPositive(Math.max(MIN_FRAME_SIZE, item.width ?? rec.width * f))
    patch.height = roundPositive(Math.max(MIN_FRAME_SIZE, rec.height * f))
  } else if (rec.type === 'image') {
    const shown = (rec.crop?.width ?? rec.sourceWidth ?? STAND_IN_IMAGE.width) * Math.abs(rec.scaleX)
    const f = item.times ?? item.width! / shown
    patch.scaleX = rec.scaleX * f
    patch.scaleY = rec.scaleY * f
  } else if (item.times !== undefined) {
    const f = item.times
    patch.fontSize = roundPositive(clamp(rec.fontSize * f, MIN_FONT_SIZE, MAX_FONT_SIZE))
    patch.width = roundPositive(rec.width * f)
    if (rec.minHeight !== undefined) patch.minHeight = round(rec.minHeight * f)
    if (rec.height !== undefined) patch.height = roundPositive(rec.height * f)
  } else {
    patch.width = roundPositive(item.width!)
  }
  const resized = { ...rec, ...patch } as FrameRecord | ObjectRecord
  const box = ctx.work.boxOfRecord(resized)
  ctx.work.boxes.set(rec.id, box)
  return { ...base, kind: 'resize', id: rec.id, patch, box }
}

function resolveCaption(ctx: Context, item: Extract<ProposalItem, { kind: 'caption' }>, base: { n: number; dependsOn?: number[] }): ResolvedCaption | null {
  const image = ctx.work.objects.get(item.image)
  if (!image || image.type !== 'image') return null
  if (captionOfImage({ objects: [...ctx.work.objects.values()] }, image.id)) return { ...base, kind: 'caption', imageId: image.id, words: item.words }
  const bounds = ctx.work.boxes.get(image.id)!
  const caption = newCaption(ctx.newId(), image, bounds, item.words)
  const captionBox = rectAt(caption.left, caption.top, { width: caption.width, height: measure(ctx.sizer, caption) })
  ctx.work.addObject(caption, captionBox)
  return { ...base, kind: 'caption', imageId: image.id, words: item.words, newCaptionId: caption.id, captionBox }
}

/**
 * Resolves positions, sizes, ownership, wire edges, fallbacks and `#name` dependencies for `items`
 * against the live `board` (rules A9, A11 to A18, A26, P3 to P8, T3, T5, T6, T9).
 *
 * A pending addition that a given item refers to by `#name` is resolved with it, before it (A26).
 * Items are placed in proposal order, each against those placed before it (P8). An item that cannot
 * be resolved (its target is gone, or a move or wire whose frame was not added) is left out: `statusOf`
 * says why. `noteWords` gives a proposed note card its file's words (T6).
 */
export function resolveItems(
  items: readonly ProposalItem[],
  proposal: Proposal,
  board: BoardState,
  sizer: Sizer,
  newId: () => string,
  noteWords?: (file: string) => string | null,
): ResolvedItem[] {
  const wanted = new Map<number, ProposalItem>()
  const pull = (item: ProposalItem) => {
    if (wanted.has(item.n)) return
    wanted.set(item.n, item)
    for (const dep of pendingDependencies(proposal, item)) pull(dep)
  }
  for (const item of items) pull(item)
  const ctx: Context = { proposal, board, work: new Working(board), sizer, newId, made: new Map(), ...(noteWords && { noteWords }) }
  const out: ResolvedItem[] = []
  for (const item of [...wanted.values()].sort((a, b) => a.n - b.n)) {
    const deps = pendingDependencies(proposal, item).map((d) => d.n).filter((n) => wanted.has(n))
    const base = { n: item.n, ...(deps.length > 0 && { dependsOn: deps }) }
    let resolved: ResolvedItem | null
    switch (item.kind) {
      case 'add-text':
        resolved = resolveAddText(ctx, item, base)
        break
      case 'add-image':
        resolved = resolveAddImage(ctx, item, base)
        break
      case 'add-frame':
        resolved = resolveAddFrame(ctx, item, base)
        break
      case 'add-wire':
        resolved = resolveAddWire(ctx, item, base)
        break
      case 'move':
        resolved = resolveMove(ctx, item, base)
        break
      case 'resize':
        resolved = resolveResize(ctx, item, base)
        break
      case 'words':
        resolved = ctx.work.objects.get(item.item)?.type === 'text' ? { ...base, kind: 'words', id: item.item, words: item.words } : null
        break
      case 'delete':
        resolved = ctx.work.objects.has(item.item) ? { ...base, kind: 'delete', id: item.item } : null
        break
      case 'caption':
        resolved = resolveCaption(ctx, item, base)
        break
    }
    if (resolved) out.push(resolved)
  }
  return out
}
