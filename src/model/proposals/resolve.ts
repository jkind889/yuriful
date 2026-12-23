import { captionGap, captionImageBounds } from '../captions.ts'
import { MAX_FONT_SIZE, MIN_FONT_SIZE, clamp, normalizeFrameName, round, roundPositive } from '../doc.ts'
import type { MediaRecord } from '../doc.ts'
import { LAYOUT_PAD } from '../frameLayout.ts'
import { DEFAULT_FRAME_SCREEN, MIN_FRAME_SIZE } from '../frames.ts'
import { noteDocToBlocks, readNoteMarkdown } from '../notes/index.ts'
import type { BoardState } from '../ops.ts'
import { blocksOfText } from '../reading/blocksToMarkdown.ts'
import { contentOfBlocks } from '../textDoc.ts'
import type { FrameRecord, ImageRecord, ObjectRecord, TextRecord, VideoRecord } from '../types.ts'
import type { Point, Rect, Size } from '../viewport.ts'
import { fitImageScale } from '../viewport.ts'
import { PLACE_GAP, placeAnywhere, placeBelow, placeBeside, placeInFrame, wireEdges } from './placement.ts'
import type { Sizer } from './placement.ts'
import { Scene } from './scene.ts'
import type { Shadow } from './scene.ts'
import {
  NEW_TEXT_FONT_SIZE,
  additionName,
  additionNamed,
  cardBlocks,
  findRecord,
  isFrameRecord,
  labelOf,
  nameOf,
  newCaption,
  newTextSize,
  placeTarget,
  referencesOf,
  shownWidthOf,
} from './shared.ts'
import type { Addition } from './shared.ts'
import type {
  AddImageItem,
  AddVideoItem,
  Place,
  Proposal,
  ProposalItem,
  ResizePatch,
  ResolvedAddFrame,
  ResolvedAddImage,
  ResolvedAddText,
  ResolvedAddVideo,
  ResolvedAddWire,
  ResolvedCaption,
  ResolvedDelete,
  ResolvedItem,
  ResolvedMove,
  ResolvedMoveTarget,
  ResolvedResize,
  ResolvedWords,
} from './types.ts'

/**
 * Proposed items resolved against the live board: sizes, positions, owners, wire edges, fallbacks and
 * `#name` dependencies (agent canvas Slice 7, rules A9, A11 to A18, A26, P3 to P8, T3, T5, T6, T9, T10, T12).
 * Each row is worked out against a `Scene` holding the board as the rows before it left it, and applied to it.
 * Drawing every pending row and accepting some of them are the same work on different rows (T12). Pure:
 * nothing given is changed.
 */

/** A new text wraps at ten font sizes (`Editor.addTextAt`), a new note card at sixteen (`Editor.addNote`). */
const NEW_TEXT_EMS = 10
const NEW_NOTE_EMS = 16
/** An image is scaled as an imported one is at 100% zoom: its longest side at most this (A12). */
const IMPORT_LONGEST_SIDE = 480

const rectAt = (x: number, y: number, size: Size): Rect => ({ left: x, top: y, right: x + size.width, bottom: y + size.height })
const sizeOf = (r: Rect): Size => ({ width: r.right - r.left, height: r.bottom - r.top })
const union = (a: Rect, b: Rect): Rect => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) })

/** What a reference of an item stands for while resolving. */
type Target =
  | { kind: 'live'; id: string; box: Rect; frameId?: string; isFrame: boolean }
  | { kind: 'fallback'; name: string }
  | { kind: 'unavailable' }

/** Makes the id of a new record. `row`: the change whose own card or frame it is; not given for a caption or a wire. */
export type NewId = (row?: number) => string

interface Context {
  proposal: Proposal
  /** The board as it was before any row. */
  board: BoardState
  scene: Scene
  newId: NewId
  noteWords?: (file: string) => string | null
  /** Each pending addition resolved so far, by `#name`. */
  made: Map<string, string>
  /**
   * P8 in a layout frame's order: for a card something was placed after, the last thing placed after it so
   * far, so several things with the same place go in one after another, in proposal order (A19).
   */
  chain: Map<string, string>
}

/** Where a card goes in a layout frame's order (A19): last, or next after `anchor` (a tile, Slice 8 rule Y3). */
type OrderSpot = { frameId: string; anchor?: string }

type Base = { n: number; dependsOn?: number[] }

/** A reference (stored id or `#name`) on the board as the rows so far left it (A9, A26, T3). */
function target(ctx: Context, item: ProposalItem, ref: string): Target {
  const { scene, proposal } = ctx
  const live = (id: string): Target => {
    const rec = scene.record(id)
    if (!rec) return { kind: 'unavailable' }
    return { kind: 'live', id, box: scene.boxOf(rec), isFrame: isFrameRecord(rec), ...(!isFrameRecord(rec) && rec.frameId !== undefined && { frameId: rec.frameId }) }
  }
  if (ref.startsWith('#')) {
    const added = additionNamed(proposal, ref)
    if (!added) return { kind: 'unavailable' }
    const resolved = ctx.made.get(ref)
    if (resolved !== undefined) return live(resolved)
    if (added.outcome?.state === 'accepted' && added.outcome.made !== undefined && scene.record(added.outcome.made)) return live(added.outcome.made)
    if (added.outcome) return { kind: 'fallback', name: additionName(added) }
    return { kind: 'unavailable' }
  }
  if (scene.record(ref)) return live(ref)
  const label = labelOf(item, ref)
  const rec = findRecord(ctx.board, ref)
  return { kind: 'fallback', name: label ?? (rec ? nameOf(rec, ctx.board) : ref) }
}

/**
 * A19: the layout frame and the place in its order a card's place names, or null when it names none. "In" a
 * layout frame is last, or next after X when X is still one of its cards (T5); "below" or "beside" a card
 * of a layout frame is next after that card's tile (a caption stands for its picture, Y3). Anything else,
 * a freeform frame's included, is placed on the board as before.
 */
function layoutSpot(ctx: Context, item: ProposalItem, t: ReturnType<typeof placeTarget>, where: Extract<Target, { kind: 'live' }>): OrderSpot | null {
  const { scene } = ctx
  if (t.how === 'in') {
    if (!where.isFrame || !scene.arranges(where.id)) return null
    if (t.after !== undefined) {
      const after = target(ctx, item, t.after)
      const tile = after.kind === 'live' && !after.isFrame ? scene.tileOf(after.id) : undefined
      if (tile?.frameId === where.id) return { frameId: where.id, anchor: tile.id }
    }
    return { frameId: where.id }
  }
  if (where.isFrame) return null
  const tile = scene.tileOf(where.id)
  return tile?.frameId !== undefined && scene.arranges(tile.frameId) ? { frameId: tile.frameId, anchor: tile.id } : null
}

/**
 * Puts `id`, now a card of `spot.frameId`, at the place in the order `spot` names (A19). Several things placed
 * after one card go in one after another in proposal order (P8): each after the last placed after it so far.
 */
function takeOrder(ctx: Context, id: string, spot: OrderSpot | undefined): void {
  if (!spot) return
  let after = spot.anchor
  if (after !== undefined && after !== id) {
    const seen = new Set([id, after])
    for (let next = ctx.chain.get(after); next !== undefined && !seen.has(next) && ctx.scene.object(next)?.frameId === spot.frameId; next = ctx.chain.get(after)) {
      seen.add(next)
      after = next
    }
    // Only the named anchor gains a follower. A sibling must never become the next sibling's anchor.
    ctx.chain.set(spot.anchor!, id)
  } else if (after === id) {
    return
  }
  ctx.scene.placeInOrder(id, spot.frameId, after)
}

/**
 * Where a footprint of `size` goes for `place` (A13, A9, T5, T9), or null when its place cannot be used and it
 * must not fall back. `owner` is the frame a card placed "in" a live frame belongs to, wherever its centre
 * lands (A18). `except` are the things on their way somewhere in the same move (A14). In a layout frame
 * (A19) a card's place is a place in the frame's order, `order`; the frame's arrangement gives its position
 * when the row settles, so `at` is only where it waits until then.
 */
function position(
  ctx: Context,
  item: ProposalItem,
  place: Place | undefined,
  size: Size,
  opts: { isFrame: boolean; fallBack: boolean; except?: ReadonlySet<string> },
): { at: Point; note?: string; owner?: string; order?: OrderSpot } | null {
  const { scene } = ctx
  const anywhere = () => placeAnywhere(size, scene.obstacles(true, opts.except))
  const point = (item.kind === 'add-frame' || item.kind === 'add-text') && item.left !== undefined && item.top !== undefined
    ? { x: item.left, y: item.top } : undefined
  if (!place) return { at: point ?? anywhere() }
  const t = placeTarget(place)
  const where = target(ctx, item, t.ref)
  if (where.kind !== 'live') {
    if (!opts.fallBack) return null
    const note = where.kind === 'fallback' ? `${where.name} is gone, so this goes beside everything else.` : undefined
    return { at: anywhere(), ...(note !== undefined && { note }) }
  }
  const spot = opts.isFrame ? null : layoutSpot(ctx, item, t, where)
  if (spot) {
    const frame = scene.box(spot.frameId)!
    return { at: { x: frame.left + LAYOUT_PAD, y: frame.top + LAYOUT_PAD }, owner: spot.frameId, order: spot }
  }
  // A frame may have disappeared or started arranging its cards since the draft.
  if (point && t.how === 'in' && where.isFrame) {
    return { at: { x: where.box.left + point.x, y: where.box.top + point.y }, owner: where.id }
  }
  const others = scene.obstacles(opts.isFrame, opts.except)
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

/** The pending additions of `proposal` an item depends on through `#name` (A26). */
function pendingDependencies(proposal: Proposal, item: ProposalItem): Addition[] {
  const out: Addition[] = []
  for (const ref of referencesOf(item)) {
    const added = additionNamed(proposal, ref)
    if (added && !added.outcome && added.n !== item.n && !out.includes(added)) out.push(added)
  }
  return out
}

/**
 * A26: the rows that accepting `items` of `proposal` takes: each of them, and every pending addition one refers
 * to by `#name`, and the ones those refer to, in the order they are first reached. `resolveRows` (and so
 * `acceptRows`) resolves exactly these; the panel names the ones beyond a row's own on its Accept button (T65).
 */
export function withDependencies(proposal: Proposal, items: readonly ProposalItem[]): ProposalItem[] {
  const wanted = new Map<number, ProposalItem>()
  const pull = (item: ProposalItem) => {
    if (wanted.has(item.n)) return
    wanted.set(item.n, item)
    for (const dep of pendingDependencies(proposal, item)) pull(dep)
  }
  for (const item of items) pull(item)
  return [...wanted.values()]
}

/** A row that could not be resolved on the board as the rows before it left it: why, for `acceptRows`. */
type Unresolved = { why: string }

function resolveAddText(ctx: Context, item: Extract<ProposalItem, { kind: 'add-text' }>, base: Base): ResolvedAddText {
  const note = item.note !== undefined
  const { fontSize, surface, padding, minWidth } = newTextSize(item)
  const fallbackWidth = (note ? NEW_NOTE_EMS : NEW_TEXT_EMS) * fontSize + padding
  const width = Math.max(minWidth, item.width ?? widthFor(ctx, item, item.place, fallbackWidth))
  // T6: a note card carries its file's words, converted as `Editor.addNote` converts them.
  let blocks: ReturnType<typeof cardBlocks>
  if (note) {
    let fileWords: string | null
    try {
      fileWords = ctx.noteWords?.(item.note!) ?? null
    } catch {
      fileWords = null
    }
    blocks = noteDocToBlocks(readNoteMarkdown(typeof fileWords === 'string' ? fileWords : ''), item.font)
  } else {
    const literal = ctx.proposal.literalCapture || ctx.proposal.captures?.some((c) => c.n === item.n && c.literal)
    blocks = literal ? blocksOfText({ text: item.words! }) : cardBlocks(item.words!, item.font, ctx.scene.frames)
  }
  const draft: TextRecord = {
    id: ctx.newId(item.n), type: 'text', fontSize, width: roundPositive(width), angle: 0, left: 0, top: 0,
    ...contentOfBlocks(blocks, { font: item.font, color: item.color, align: item.align === 'left' ? undefined : item.align }),
    ...(surface && { surface }),
    ...(item.background && item.background !== 'transparent' && { captionBackground: item.background }),
    ...(note && { noteFile: item.note }),
  }
  const size = { width: draft.width, height: ctx.scene.measure(draft) }
  const placed = position(ctx, item, item.place, size, { isFrame: false, fallBack: true })!
  const record: TextRecord = { ...draft, left: round(placed.at.x), top: round(placed.at.y) }
  const absolute = !item.place && item.left !== undefined && item.top !== undefined
  ctx.scene.addText(record, size.height, absolute ? null : placed.owner)
  takeOrder(ctx, record.id, placed.order)
  if (item.name !== undefined) ctx.made.set(`#${item.name}`, record.id)
  return {
    ...base,
    kind: 'add-text',
    record: ctx.scene.object(record.id) as TextRecord,
    box: rectAt(record.left, record.top, size),
    ...(placed.note !== undefined && { fallbackNote: placed.note }),
  }
}

function mediaGeometry(ctx: Context, item: AddImageItem | AddVideoItem) {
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
  return { id: ctx.newId(item.n), assetId: item.asset, left: 0, top: 0, angle: 0, scaleX: scale, scaleY: scale, sourceWidth: source.width, sourceHeight: source.height }
}

function placeMedia<T extends MediaRecord>(ctx: Context, item: AddImageItem | AddVideoItem, media: T) {
  const { id } = media
  const source = { width: item.sourceWidth, height: item.sourceHeight }
  const size = { width: source.width * media.scaleX, height: source.height * media.scaleY }
  // Leave room for the caption below the card when finding a clear spot.
  const caption = item.caption !== undefined ? newCaption(ctx.newId(), media, rectAt(0, 0, size), item.caption, ctx.scene.frames) : undefined
  const footprint = caption ? { width: size.width, height: size.height + captionGap(NEW_TEXT_FONT_SIZE) + ctx.scene.measure(caption) } : size
  const placed = position(ctx, item, item.place, footprint, { isFrame: false, fallBack: true })!
  const record = { ...media, left: round(placed.at.x), top: round(placed.at.y) }
  if (record.type === 'video') ctx.scene.addVideo(record, caption, placed.owner)
  else ctx.scene.addImage(record, caption, placed.owner)
  takeOrder(ctx, id, placed.order)
  if (item.name !== undefined) ctx.made.set(`#${item.name}`, id)
  return {
    record: ctx.scene.object(id) as T,
    ...(caption && { caption: ctx.scene.object(caption.id) as TextRecord }),
    box: captionImageBounds(record, source),
    ...(placed.note !== undefined && { fallbackNote: placed.note }),
  }
}

function resolveAddImage(ctx: Context, item: AddImageItem, base: Base): ResolvedAddImage {
  const image: ImageRecord = { type: 'image', ...mediaGeometry(ctx, item) }
  return { ...base, kind: 'add-image', ...placeMedia(ctx, item, image) }
}

function resolveAddVideo(ctx: Context, item: AddVideoItem, base: Base): ResolvedAddVideo {
  const video: VideoRecord = {
    type: 'video', ...mediaGeometry(ctx, item),
    posterAssetId: item.posterAsset,
    ...(item.keyframeAssets?.length && { keyframeAssetIds: [...item.keyframeAssets] }),
    ...(item.durationSec !== undefined && { durationSec: item.durationSec }),
    ...(item.posterTimeSec !== undefined && { posterTimeSec: item.posterTimeSec }),
  }
  return { ...base, kind: 'add-video', ...placeMedia(ctx, item, video) }
}

function resolveAddFrame(ctx: Context, item: Extract<ProposalItem, { kind: 'add-frame' }>, base: Base): ResolvedAddFrame {
  // A16: the default frame unless a size is given, each side held to the editor's least.
  const size = {
    width: roundPositive(Math.max(MIN_FRAME_SIZE, item.width ?? DEFAULT_FRAME_SCREEN.width)),
    height: roundPositive(Math.max(MIN_FRAME_SIZE, item.height ?? DEFAULT_FRAME_SCREEN.height)),
  }
  const placed = position(ctx, item, item.place, size, { isFrame: true, fallBack: true })!
  const record: FrameRecord = {
    id: ctx.newId(item.n), name: normalizeFrameName(item.title), left: round(placed.at.x), top: round(placed.at.y), ...size,
    ...(item.fill && { fill: item.fill }),
    ...(item.layout && { layout: item.layout }),
    ...(item.columns !== undefined && { columns: item.columns }),
  }
  ctx.scene.addFrame(record)
  if (item.name !== undefined) ctx.made.set(`#${item.name}`, record.id)
  return { ...base, kind: 'add-frame', record, box: rectAt(record.left, record.top, size), ...(placed.note !== undefined && { fallbackNote: placed.note }) }
}

function resolveAddWire(ctx: Context, item: Extract<ProposalItem, { kind: 'add-wire' }>, base: Base): ResolvedAddWire | Unresolved {
  const from = target(ctx, item, item.from)
  const to = target(ctx, item, item.to)
  if (from.kind !== 'live' || to.kind !== 'live' || !from.isFrame || !to.isFrame || from.id === to.id) return { why: 'The frame is gone.' }
  const edges = wireEdges(from.box, to.box)
  const record = { id: ctx.newId(), fromFrameId: from.id, fromEdge: edges.fromEdge, toFrameId: to.id, toEdge: edges.toEdge, ...(item.arrow && { arrow: true as const }) }
  const why = ctx.scene.addWire(record)
  return why === null ? { ...base, kind: 'add-wire', record } : { why }
}

/** Everything that goes along when `id` moves: an image's caption, a frame's members and their captions. */
function followersOf(scene: Scene, id: string): string[] {
  const out = new Set<string>()
  const rec = scene.record(id)
  if (!rec) return []
  if (isFrameRecord(rec)) {
    for (const o of scene.objects) {
      if (o.frameId !== id) continue
      out.add(o.id)
      if (o.type !== 'text') {
        const cap = scene.captionOf(o.id)
        if (cap) out.add(cap.id)
      }
    }
  } else if (rec.type !== 'text') {
    const cap = scene.captionOf(id)
    if (cap) out.add(cap.id)
  }
  return [...out]
}

function resolveMove(ctx: Context, item: Extract<ProposalItem, { kind: 'move' }>, base: Base): ResolvedMove | Unresolved {
  const { scene } = ctx
  if (item.items.some((id) => !scene.record(id))) return { why: 'Something it moves is gone.' }
  const where = target(ctx, item, placeTarget(item.place).ref)
  if (where.kind !== 'live' || ('in' in item.place && !where.isFrame)) return { why: 'The place it moves things to is gone.' }
  // Things on their way somewhere in this move are no obstacle to each other (A14).
  const moving = new Set<string>(item.items.flatMap((id) => [id, ...followersOf(scene, id)]))
  const moves: ResolvedMoveTarget[] = []
  for (const id of item.items) {
    const rec = scene.record(id)!
    const own = scene.boxOf(rec)
    // A moved image is placed with its caption, as a new one is.
    const cap = !isFrameRecord(rec) && rec.type !== 'text' ? scene.captionOf(id) : undefined
    const footprint = cap ? union(own, scene.boxOf(cap)) : own
    const placed = position(ctx, item, item.place, sizeOf(footprint), { isFrame: isFrameRecord(rec), fallBack: false, except: moving })!
    const left = round(placed.at.x - footprint.left + rec.left)
    const top = round(placed.at.y - footprint.top + rec.top)
    scene.moveOne(id, left, top, placed.owner)
    takeOrder(ctx, id, placed.order)
    for (const f of [id, ...followersOf(scene, id)]) moving.delete(f)
    const now = scene.record(id)!
    const moved: ResolvedMoveTarget = { id, left, top, box: scene.boxOf(now) }
    if (!isFrameRecord(now) && now.frameId !== undefined) moved.frameId = now.frameId
    moves.push(moved)
  }
  return { ...base, kind: 'move', moves }
}

function resolveResize(ctx: Context, item: Extract<ProposalItem, { kind: 'resize' }>, base: Base): ResolvedResize | Unresolved {
  const rec = ctx.scene.record(item.item)
  if (!rec) return { why: 'What it resizes is gone.' }
  const patch: ResizePatch = {}
  if (isFrameRecord(rec)) {
    const f = item.times ?? item.width! / rec.width
    patch.width = roundPositive(Math.max(MIN_FRAME_SIZE, item.width ?? rec.width * f))
    patch.height = roundPositive(Math.max(MIN_FRAME_SIZE, rec.height * f))
  } else if (rec.type !== 'text') {
    const f = item.times ?? item.width! / shownWidthOf(rec)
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
  ctx.scene.resize(rec.id, patch)
  // Check at this row's turn, before a later change can independently alter the slot (T12).
  ctx.scene.settle()
  const fitted = ctx.scene.object(rec.id)
  const keptSize = fitted && ctx.scene.arranges(fitted.frameId) && !isFrameRecord(rec) && rec.frameId === fitted.frameId && (
    rec.type !== 'text' && fitted.type !== 'text'
      ? rec.scaleX === fitted.scaleX && rec.scaleY === fitted.scaleY
      : rec.type === 'text' && fitted.type === 'text' && rec.width === fitted.width && rec.fontSize === fitted.fontSize &&
        rec.height === fitted.height && rec.minHeight === fitted.minHeight && rec.scale === fitted.scale
  )
  return { ...base, kind: 'resize', id: rec.id, patch, box: ctx.scene.box(rec.id)!, ...(keptSize && { keptSize: true }) }
}

function resolveWords(ctx: Context, item: Extract<ProposalItem, { kind: 'words' }>, base: Base): ResolvedWords | Unresolved {
  const why = ctx.scene.setWords(item.item, item.words)
  if (why !== null) return { why }
  return { ...base, kind: 'words', id: item.item, words: item.words, box: ctx.scene.box(item.item)! }
}

function resolveDelete(ctx: Context, item: Extract<ProposalItem, { kind: 'delete' }>, base: Base): ResolvedDelete | Unresolved {
  const why = ctx.scene.remove(item.item)
  return why === null ? { ...base, kind: 'delete', id: item.item } : { why }
}

function resolveCaption(ctx: Context, item: Extract<ProposalItem, { kind: 'caption' }>, base: Base): ResolvedCaption | Unresolved {
  const image = ctx.scene.object(item.image)
  if (!image || image.type === 'text') return { why: 'The picture is gone.' }
  const newCaptionId = ctx.scene.captionOf(image.id) ? undefined : ctx.newId()
  const why = ctx.scene.caption(image.id, item.words, newCaptionId)
  if (why !== null) return { why }
  const r: ResolvedCaption = { ...base, kind: 'caption', imageId: image.id, words: item.words }
  return newCaptionId === undefined ? r : { ...r, newCaptionId, captionBox: ctx.scene.box(newCaptionId)! }
}

/**
 * T18: a resolved row as the board stands after every row, not at its own turn. An addition is the record it
 * made as that record is at the end, a move or a resize shows its target's box at the end, a caption row the
 * caption at the end, and a wire added faces its frames as they are at the end (set on `scene` too). Records are
 * given as the board stores them, with the heights measured (T19, `Scene.stored`). So what
 * the layer draws for rows is exactly what accepting those rows gives.
 */
function atTheEnd(scene: Scene, r: ResolvedItem): ResolvedItem {
  switch (r.kind) {
    case 'add-text': {
      const rec = scene.object(r.record.id)
      return rec?.type === 'text' ? { ...r, record: scene.stored(rec), box: scene.boxOf(rec) } : r
    }
    case 'add-image': {
      const rec = scene.object(r.record.id)
      if (rec?.type !== 'image') return r
      const cap = r.caption ? scene.object(r.caption.id) : undefined
      return { ...r, record: rec, box: scene.boxOf(rec), ...(cap?.type === 'text' && { caption: scene.stored(cap) }) }
    }
    case 'add-video': {
      const rec = scene.object(r.record.id)
      if (rec?.type !== 'video') return r
      const cap = r.caption ? scene.object(r.caption.id) : undefined
      return { ...r, record: rec, box: scene.boxOf(rec), ...(cap?.type === 'text' && { caption: scene.stored(cap) }) }
    }
    case 'add-frame': {
      const rec = scene.record(r.record.id)
      return rec && isFrameRecord(rec) ? { ...r, record: rec, box: scene.boxOf(rec) } : r
    }
    case 'add-wire': {
      const from = scene.box(r.record.fromFrameId)
      const to = scene.box(r.record.toFrameId)
      if (!from || !to) return r
      const edges = wireEdges(from, to)
      scene.setWireEdges(r.record.id, edges)
      return { ...r, record: { ...r.record, ...edges } }
    }
    case 'move':
      return {
        ...r,
        moves: r.moves.map((m) => {
          const rec = scene.record(m.id)
          if (!rec) return m
          const now: ResolvedMoveTarget = { id: m.id, left: rec.left, top: rec.top, box: scene.boxOf(rec) }
          if (!isFrameRecord(rec) && rec.frameId !== undefined) now.frameId = rec.frameId
          return now
        }),
      }
    case 'style':
    case 'resize':
      return { ...r, box: scene.box(r.id) ?? r.box }
    case 'words': {
      const box = scene.box(r.id)
      return box ? { ...r, box } : r
    }
    case 'caption': {
      const cap = scene.captionOf(r.imageId)
      return cap ? { ...r, captionBox: scene.boxOf(cap) } : r
    }
    case 'delete':
      return r
  }
}

/** What resolving some rows of a proposal gives: each row resolved, each that could not be with why, and the board after. */
export interface Resolution {
  resolved: ResolvedItem[]
  unresolved: Array<{ n: number; why: string }>
  board: BoardState
  /** Given when resolved clear of a `Shadow`: what the next one is made from. */
  after?: {
    /** For a card things were placed after, the last of them (`Context.chain`). */
    chain: ReadonlyMap<string, string>
    /** Every object in stored order, with the shadow's cards among them. */
    order: readonly ObjectRecord[]
  }
}

/**
 * Resolves `items` of `proposal` together on `board`, in proposal order, each on the board as the items before it
 * left it (rules A9, A11 to A18, A26, P3 to P8, T3, T5, T6, T9, T12). A pending addition that a given item
 * refers to by `#name` is resolved with it, before it (A26). `noteWords` gives a proposed note card its file's
 * words (T6). With `shadow`, things are placed clear of what other proposals would add (`pendingBatch.ts`).
 */
export function resolveRows(
  items: readonly ProposalItem[],
  proposal: Proposal,
  board: BoardState,
  sizer: Sizer,
  newId: NewId,
  noteWords?: (file: string) => string | null,
  shadow?: Shadow,
): Resolution {
  const wanted = new Map(withDependencies(proposal, items).map((item) => [item.n, item]))
  const ctx: Context = { proposal, board, scene: new Scene(board, sizer, shadow), newId, made: new Map(), chain: new Map(shadow?.chain), ...(noteWords && { noteWords }) }
  const resolved: ResolvedItem[] = []
  const unresolved: Array<{ n: number; why: string }> = []
  for (const item of [...wanted.values()].sort((a, b) => a.n - b.n)) {
    const deps = pendingDependencies(proposal, item).map((d) => d.n).filter((n) => wanted.has(n))
    const base: Base = { n: item.n, ...(deps.length > 0 && { dependsOn: deps }) }
    let r: ResolvedItem | Unresolved
    switch (item.kind) {
      case 'add-text':
        r = resolveAddText(ctx, item, base)
        break
      case 'add-image':
        r = resolveAddImage(ctx, item, base)
        break
      case 'add-video':
        r = resolveAddVideo(ctx, item, base)
        break
      case 'add-frame':
        r = resolveAddFrame(ctx, item, base)
        break
      case 'add-wire':
        r = resolveAddWire(ctx, item, base)
        break
      case 'move':
        r = resolveMove(ctx, item, base)
        break
      case 'resize':
        r = resolveResize(ctx, item, base)
        break
      case 'style': {
        const why = ctx.scene.setStyle(item)
        r = why ? { why } : { ...base, kind: 'style', id: item.item, box: ctx.scene.box(item.item)! }
        break
      }
      case 'words':
        r = resolveWords(ctx, item, base)
        break
      case 'delete':
        r = resolveDelete(ctx, item, base)
        break
      case 'caption':
        r = resolveCaption(ctx, item, base)
        break
    }
    // Slice 8, rule Y20: the layout frames this row changed are arranged before the next row sees the board.
    ctx.scene.settle()
    if ('why' in r) unresolved.push({ n: item.n, why: r.why })
    else resolved.push(r)
  }
  return {
    resolved: resolved.map((r) => atTheEnd(ctx.scene, r)), unresolved, board: ctx.scene.state(board),
    ...(shadow && { after: { chain: ctx.chain, order: ctx.scene.objects.map((o) => ctx.scene.stored(o)) } }),
  }
}

/**
 * What the layer draws (rules A9, A11 to A18, A26, P3 to P8, T3, T5, T6, T9, T12): `items` resolved together
 * on the live `board`, as it would be if all were accepted. An item that cannot be resolved (its target is
 * gone, or a move or wire whose frame was not added) is left out: `statusOf` says why.
 */
export function resolveItems(
  items: readonly ProposalItem[],
  proposal: Proposal,
  board: BoardState,
  sizer: Sizer,
  newId: NewId,
  noteWords?: (file: string) => string | null,
): ResolvedItem[] {
  return resolveRows(items, proposal, board, sizer, newId, noteWords).resolved
}
