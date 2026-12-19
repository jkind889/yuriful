import { boardAppearance } from './appearance.ts'
import { copyPins, pinsOf } from './imagePins.ts'
import { isValidItemCode } from './codeAlphabet.ts'
import { canonicalHeight, canonicalSurface, canonicalTextContent, isReadableTextContent, isValidNoteFile, keepLinks, needsRichFence } from './textDoc.ts'
import { DEFAULT_TITLE, DOC_VERSION, MAX_VIDEO_KEYFRAMES } from './types.ts'
import type { FrameLayout, RowSize } from './frameLayout.ts'
import type { BoardDoc, CropRect, FrameRecord, FrameWireRecord, ImagePin, ImageRecord, ObjectRecord, Scene, StoredDoc, StoredDocV1, TextRecord, VideoRecord, Viewport } from './types.ts'
import { isFrameEdge, pruneWires, sameWireEndpoints, wireJoins } from './wires.ts'

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 8
export const MIN_FONT_SIZE = 6
export const MAX_FONT_SIZE = 400
export const DEFAULT_FRAME_NAME = 'Frame'
const MAX_FRAME_NAME = 80

export const DEFAULT_VIEWPORT: Viewport = { zoom: 1, panX: 0, panY: 0 }

export function createEmptyDoc(): BoardDoc {
  return { version: DOC_VERSION, title: DEFAULT_TITLE, frames: [], objects: [], viewport: { ...DEFAULT_VIEWPORT } }
}

/** A picture on the board: an image or a video. Both are placed and sized the same way and both take a caption. */
export type MediaRecord = ImageRecord | VideoRecord

/** True for an image or a video (anything but a text). */
export const isMediaRecord = (rec: ObjectRecord): rec is MediaRecord => rec.type === 'image' || rec.type === 'video'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === 'string'

/** `locked` is kept only when it is exactly `true`; anything else is dropped, not fatal. Both wire versions. */
const lockOf = (raw: Record<string, unknown>): { locked?: true } => (raw.locked === true ? { locked: true } : {})

/** A frame's `layout` this build knows (rule Y1 of the Slice 8 plan). */
export const isFrameLayout = (v: unknown): v is FrameLayout => v === 'column' || v === 'grid' || v === 'masonry' || v === 'rows'

/** A frame's `columns` (rule Z1): a whole number from 1 to 8. */
export const isLayoutColumns = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 8

/** An item's remembered masonry `column` (rule M3): a whole number from 0. */
export const isItemColumn = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

/** A frame's `rowSize` (rules Z1, R2): `'small'` or `'large'`; Medium is stored as nothing. */
export const isRowSize = (v: unknown): v is RowSize => v === 'small' || v === 'large'

/** A text's `scale` in a Rows frame (rule R5): a positive, finite number. */
export const isTextScale = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

/** How many times its own size a text is drawn (rule R5): its `scale` when that is valid, else 1. */
export const textScaleOf = (rec: { scale?: number }): number => (isTextScale(rec.scale) ? rec.scale : 1)

/** A frame's `layout`, `columns` and `rowSize`, each kept only when valid; anything else is dropped, not fatal (Y1, Z1, R2). */
const frameLayoutOf = (raw: Record<string, unknown>): { layout?: FrameLayout; columns?: number; rowSize?: RowSize } => ({
  ...(isFrameLayout(raw.layout) && { layout: raw.layout }),
  ...(isLayoutColumns(raw.columns) && { columns: raw.columns }),
  ...(isRowSize(raw.rowSize) && { rowSize: raw.rowSize }),
})

/** An item's `span` (only ever 2) and `column`, each kept only when valid; anything else is dropped, not fatal (Y2, M3). */
const itemLayoutOf = (raw: Record<string, unknown>): { span?: 2; column?: number } => ({
  ...(raw.span === 2 && { span: 2 as const }),
  ...(isItemColumn(raw.column) && { column: raw.column }),
})

/** A short label code (rule L2 of the Slice 6 plan): kept only when it is valid; anything else is dropped, not fatal. */
const codeOf = (raw: Record<string, unknown>): { code?: string } => (isValidItemCode(raw.code) ? { code: raw.code } : {})

export function captionBackground(value: unknown): string | undefined {
  return isStr(value) && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined
}

export function frameFill(value: unknown): string | undefined {
  return value === 'transparent' ? value : captionBackground(value)
}

type CaptionFields = Pick<TextRecord, 'captionOf' | 'captionSide' | 'captionPosition' | 'captionBackground'>

function captionFields(raw: Partial<Record<keyof CaptionFields, unknown>>): CaptionFields {
  const background = captionBackground(raw.captionBackground)
  const style = background ? { captionBackground: background } : {}
  const captionOf = isStr(raw.captionOf) ? raw.captionOf : ''
  if (!captionOf) return style
  const side = raw.captionSide
  const position = raw.captionPosition
  return {
    ...style,
    captionOf,
    ...((side === 'top' || side === 'left' || side === 'right') && { captionSide: side }),
    ...(isNum(position) && position >= 0 && position <= 1 && { captionPosition: position }),
  }
}

/**
 * An image's `crop`, kept only when it is an object of finite numbers with `x >= 0`,
 * `y >= 0`, `width > 0` and `height > 0`; anything else is dropped (the image is shown
 * whole), not fatal. Both wire versions. Whether it lies inside the image is only known
 * once the image is decoded (see `clampCrop`).
 */
const cropOf = (raw: Record<string, unknown>): { crop?: CropRect } => {
  const c = raw.crop
  if (!isRecord(c)) return {}
  const { x, y, width, height } = c
  if (!isNum(x) || !isNum(y) || !isNum(width) || !isNum(height) || x < 0 || y < 0 || width <= 0 || height <= 0) return {}
  return { crop: { x, y, width, height } }
}

/** An image's `pins`, each read leniently (rules P1 to P3 of `imagePins.ts`); a bad one is dropped, not fatal. */
const pinsFieldOf = (raw: Record<string, unknown>): { pins?: ImagePin[] } => {
  const pins = pinsOf(raw.pins)
  return pins ? { pins } : {}
}

/** A stored size (rule Z9 of the Slice 4 plan): kept only when it is a finite number above zero. */
const isSize = (v: unknown): v is number => isNum(v) && v > 0

/** An image's `sourceWidth` and `sourceHeight`, each kept on its own when it is a size; a bad one is dropped, not fatal. */
const sourceSizeOf = (raw: Record<string, unknown>): { sourceWidth?: number; sourceHeight?: number } => ({
  ...(isSize(raw.sourceWidth) && { sourceWidth: raw.sourceWidth }),
  ...(isSize(raw.sourceHeight) && { sourceHeight: raw.sourceHeight }),
})

/** The optional fields of a video that are read leniently (Slice V1). */
export type VideoExtras = Pick<VideoRecord, 'posterAssetId' | 'keyframeAssetIds' | 'agentDescription' | 'sourceWidth' | 'sourceHeight' | 'durationSec' | 'posterTimeSec' | 'loop' | 'muted' | 'trimStartSec' | 'trimEndSec'>

/** Every key `videoExtrasOf` may give, so a store can drop the ones it leaves out. */
const VIDEO_EXTRA_KEYS: ReadonlyArray<keyof VideoExtras> = ['posterAssetId', 'keyframeAssetIds', 'agentDescription', 'sourceWidth', 'sourceHeight', 'durationSec', 'posterTimeSec', 'loop', 'muted', 'trimStartSec', 'trimEndSec']

const isNonEmptyStr = (v: unknown): v is string => isStr(v) && v !== ''

/** A video's keyframe ids: unique non-empty strings in their first order, at most `MAX_VIDEO_KEYFRAMES`; absent when none is left. */
function keyframesOf(v: unknown): { keyframeAssetIds?: string[] } {
  if (!Array.isArray(v)) return {}
  const ids: string[] = []
  for (const id of v) {
    if (ids.length >= MAX_VIDEO_KEYFRAMES) break
    if (isNonEmptyStr(id) && !ids.includes(id)) ids.push(id)
  }
  return ids.length > 0 ? { keyframeAssetIds: ids } : {}
}

/**
 * A video's trim: `trimStartSec` finite and at least 0, `trimEndSec` finite and above 0. Both are dropped
 * when the start is not before the end, and a start of 0 with no end (which trims nothing) is left out.
 */
function trimOf(raw: Record<string, unknown>): { trimStartSec?: number; trimEndSec?: number } {
  let start = isNum(raw.trimStartSec) && raw.trimStartSec >= 0 ? raw.trimStartSec : undefined
  const end = isNum(raw.trimEndSec) && raw.trimEndSec > 0 ? raw.trimEndSec : undefined
  if (start !== undefined && end !== undefined && start >= end) return {}
  if (start === 0 && end === undefined) start = undefined
  return { ...(start !== undefined && { trimStartSec: start }), ...(end !== undefined && { trimEndSec: end }) }
}

/**
 * A video's optional fields, each kept only when valid; anything malformed is dropped, not fatal. The
 * same function canonicalizes what is read and what is written, so a stored video reads back unchanged.
 */
export function videoExtrasOf(raw: Record<string, unknown>): VideoExtras {
  return {
    ...(isNonEmptyStr(raw.posterAssetId) && { posterAssetId: raw.posterAssetId }),
    ...keyframesOf(raw.keyframeAssetIds),
    ...(isNonEmptyStr(raw.agentDescription) && { agentDescription: raw.agentDescription }),
    ...sourceSizeOf(raw),
    ...(isSize(raw.durationSec) && { durationSec: raw.durationSec }),
    ...(isNum(raw.posterTimeSec) && raw.posterTimeSec >= 0 && { posterTimeSec: raw.posterTimeSec }),
    ...(raw.loop === false && { loop: false as const }),
    ...(raw.muted === false && { muted: false as const }),
    ...trimOf(raw),
  }
}

/** A text's `drawnHeight`, kept only when it is a size and the text has no fixed height (rule Z1). */
const drawnHeightOf = (raw: Record<string, unknown>, fixed: { height?: number }): { drawnHeight?: number } =>
  fixed.height === undefined && isSize(raw.drawnHeight) ? { drawnHeight: raw.drawnHeight } : {}

/**
 * How a document is read. `load` builds canonical records. `check` runs exactly the same
 * walk and the same strict checks, but skips building what is read leniently and so can never
 * refuse a document (a compact text's spans and headings): it answers "would `load` refuse
 * this?" cheaply, and only through the very code `load` uses.
 */
type Reading = 'load' | 'check'

/**
 * Allowlist parse: `frameId` is deliberately not read here (see the v2 path in parseDoc). Exported for the
 * proposal model (agent canvas Slice 7), which reads a stored record snapshot by the loader's own rules.
 */
export function parseObject(raw: unknown, reading: Reading = 'load'): ObjectRecord | null {
  if (!isRecord(raw)) return null
  const { id, type, left, top, angle } = raw
  if (!isStr(id) || id === '' || !isNum(left) || !isNum(top) || !isNum(angle)) return null
  if (type === 'image') {
    const { assetId, scaleX, scaleY } = raw
    if (!isStr(assetId) || !isNum(scaleX) || !isNum(scaleY) || scaleX === 0 || scaleY === 0) return null
    return { type, id, ...codeOf(raw), left, top, angle, assetId, scaleX, scaleY, ...(isStr(raw.agentDescription) && raw.agentDescription && { agentDescription: raw.agentDescription }), ...cropOf(raw), ...sourceSizeOf(raw), ...pinsFieldOf(raw), ...lockOf(raw), ...itemLayoutOf(raw) }
  }
  if (type === 'video') {
    const { assetId, scaleX, scaleY } = raw
    if (!isNonEmptyStr(assetId) || !isNum(scaleX) || !isNum(scaleY) || scaleX === 0 || scaleY === 0) return null
    return { type, id, ...codeOf(raw), left, top, angle, assetId, scaleX, scaleY, ...videoExtrasOf(raw), ...lockOf(raw), ...itemLayoutOf(raw) }
  }
  if (type === 'text') {
    const { text, fontSize, width, minHeight } = raw
    if (!isStr(text) || !isNum(fontSize) || !isNum(width) || fontSize <= 0 || width <= 0) return null
    if (raw.noteFile !== undefined && !isValidNoteFile(raw.noteFile)) return null
    if (reading === 'check') return isReadableTextContent(raw) ? { type, id, left, top, angle, text, fontSize, width } : null
    // Formatting is read leniently, like a dangling owner: whatever is malformed is dropped
    // or trimmed, and the text itself still loads. Rich `blocks` are the exception: a tree
    // this build cannot read in full makes the board unreadable rather than losing part of it.
    const content = canonicalTextContent(raw)
    if (!content) return null
    const { text: words, ...formatting } = content
    const floor = isNum(minHeight) && minHeight >= 0 ? { minHeight } : {}
    const fixed = canonicalHeight(raw.height)
    const noteFile = raw.noteFile !== undefined ? { noteFile: raw.noteFile } : {}
    return {
      type,
      id,
      ...codeOf(raw),
      left,
      top,
      angle,
      text: words,
      fontSize,
      width,
      ...floor,
      ...fixed,
      ...drawnHeightOf(raw, fixed),
      ...formatting,
      ...canonicalSurface(raw.surface),
      ...lockOf(raw),
      ...itemLayoutOf(raw),
      ...captionFields(raw),
      ...noteFile,
      ...(isTextScale(raw.scale) && { scale: raw.scale }),
    }
  }
  return null
}

/**
 * Rule R5: a text keeps a `scale` only while it is a tile of a Rows frame: it belongs to one, or it is the
 * caption of a picture that does (the picture's frame decides for a caption). Any other `scale` is dropped.
 */
export function dropStrayScales(frames: readonly FrameRecord[], objects: readonly ObjectRecord[]) {
  const rows = new Set(frames.flatMap((f) => (f.layout === 'rows' ? [f.id] : [])))
  const images = new Map(objects.flatMap((o) => (isMediaRecord(o) ? [[o.id, o] as const] : [])))
  for (const rec of objects) {
    if (rec.type !== 'text' || rec.scale === undefined) continue
    const picture = rec.captionOf !== undefined ? images.get(rec.captionOf) : undefined
    const owner = picture ? picture.frameId : rec.frameId
    if (owner === undefined || !rows.has(owner)) delete rec.scale
  }
}

function parseFrame(raw: unknown): FrameRecord | null {
  if (!isRecord(raw)) return null
  const { id, name, left, top, width, height } = raw
  if (!isStr(id) || id === '' || !isStr(name)) return null
  if (!isNum(left) || !isNum(top) || !isNum(width) || !isNum(height) || width <= 0 || height <= 0) return null
  // Like a blank title: a blank name falls back instead of making the board unreadable.
  const fill = frameFill(raw.fill)
  return { id, ...codeOf(raw), name: name.trim() === '' ? DEFAULT_FRAME_NAME : name, left, top, width, height, ...(fill && { fill }), ...lockOf(raw), ...frameLayoutOf(raw) }
}

function parseWire(raw: unknown): FrameWireRecord | null {
  if (!isRecord(raw)) return null
  const { id, fromFrameId, fromEdge, toFrameId, toEdge } = raw
  if (!isStr(id) || id === '' || !isStr(fromFrameId) || fromFrameId === '' || !isStr(toFrameId) || toFrameId === '') return null
  if (!isFrameEdge(fromEdge) || !isFrameEdge(toEdge)) return null
  return { id, fromFrameId, fromEdge, toFrameId, toEdge, ...(raw.arrow === true && { arrow: true as const }) }
}

/**
 * Validates untrusted stored data (wire versions 1, 2 and 3). Returns null when the shape
 * is wrong or the version is unknown; callers must not overwrite the stored value in
 * that case. Membership (`frameId`) is restored as stored and never recomputed.
 */
export function parseDoc(raw: unknown, opts: { keepLinks?: boolean; keepScales?: boolean } = {}): BoardDoc | null {
  return readDoc(raw, 'load', opts.keepLinks === true, opts.keepScales === true)
}

/**
 * True exactly when `parseDoc` would read `raw`, at the cost of only what can make it refuse:
 * the structure, ids and geometry, frames, and rich `blocks`. A compact text's formatting is
 * never canonicalized here. The store checks every document with it before writing.
 */
export function isLoadableDoc(raw: unknown): boolean {
  return readDoc(raw, 'check') !== null
}

function readDoc(raw: unknown, reading: Reading, keepAllLinks = false, keepScales = false): BoardDoc | null {
  if (!isRecord(raw) || (raw.version !== 1 && raw.version !== 2 && raw.version !== 3 && raw.version !== 4 && raw.version !== 5) || !Array.isArray(raw.objects)) return null
  const seen = new Set<string>()
  const hasFrames = raw.version !== 1

  const frames: FrameRecord[] = []
  if (hasFrames) {
    if (!Array.isArray(raw.frames)) return null
    for (const f of raw.frames) {
      const frame = parseFrame(f)
      if (!frame || seen.has(frame.id)) return null
      seen.add(frame.id)
      frames.push(frame)
    }
  }
  const frameIds = new Set(seen)

  const objects: ObjectRecord[] = []
  for (const o of raw.objects) {
    const rec = parseObject(o, reading)
    if (!rec || seen.has(rec.id)) return null
    seen.add(rec.id)
    // A dangling or malformed owner is dropped (the object becomes loose), not fatal.
    const owner = hasFrames ? (o as Record<string, unknown>).frameId : undefined
    if (isStr(owner) && frameIds.has(owner)) rec.frameId = owner
    // A link to a frame the board does not have is dropped, like a dangling owner (rule L3). A
    // clipboard payload keeps them: what it lands on decides (`keepAllLinks`).
    objects.push(rec.type === 'text' && reading === 'load' && !keepAllLinks ? keepLinks(rec, (id) => frameIds.has(id)) : rec)
  }

  // Resolve after reading all objects: the picture (an image or a video) can be above or below the caption.
  const unclaimedImages = new Set(objects.flatMap((o) => (isMediaRecord(o) ? [o.id] : [])))
  for (const rec of objects) {
    if (rec.type === 'text' && rec.captionOf && !unclaimedImages.delete(rec.captionOf)) {
      delete rec.captionOf
      delete rec.captionSide
      delete rec.captionPosition
    }
  }
  // A clipboard payload keeps them (`keepScales`): where it is pasted decides (rule R6).
  if (!keepScales) dropStrayScales(frames, objects)

  const wires: FrameWireRecord[] = []
  const cardIds = new Set(objects.map((o) => o.id))
  if (raw.version === 4 || (hasFrames && raw.wires !== undefined)) {
    if (!Array.isArray(raw.wires)) return null
    for (const w of raw.wires) {
      const wire = parseWire(w)
      if (!wire || seen.has(wire.id)) return null
      seen.add(wire.id)
      // A dangling endpoint, self-wire, a frame joined to a card (X3) or an exact duplicate is dropped
      // leniently, like a dangling owner or text link.
      if (wireJoins(wire, frameIds, cardIds) === null) continue
      if (wires.some((existing) => sameWireEndpoints(existing, wire))) continue
      wires.push(wire)
    }
  }

  // Rule L2 of the Slice 6 plan: a code two records share stays with the first (frames, then items)
  // and goes from the rest, not fatal.
  const codes = new Set<string>()
  for (const rec of [...frames, ...objects]) {
    if (rec.code === undefined) continue
    if (codes.has(rec.code)) delete rec.code
    else codes.add(rec.code)
  }

  const title = isStr(raw.title) && raw.title.trim() !== '' ? raw.title : DEFAULT_TITLE
  let viewport = { ...DEFAULT_VIEWPORT }
  if (isRecord(raw.viewport)) {
    const { zoom, panX, panY } = raw.viewport
    if (isNum(zoom) && isNum(panX) && isNum(panY) && zoom >= MIN_ZOOM && zoom <= MAX_ZOOM) {
      viewport = { zoom, panX, panY }
    }
  }
  const appearance = boardAppearance(raw.appearance)
  return { version: DOC_VERSION, title, frames, objects, ...(wires.length > 0 && { wires }), viewport, ...(appearance && { appearance }) }
}

/**
 * A copy without keys whose value is `undefined`, with `locked` only when it is `true`, and
 * with a fresh copy of an image's `crop` (never a reference shared with the live document).
 */
function storable<T extends ObjectRecord | FrameRecord>(rec: T): T {
  const out = { ...rec }
  for (const k of Object.keys(out) as Array<keyof T>) if (out[k] === undefined) delete out[k]
  if (out.locked !== true) delete out.locked // never store `locked: false`
  if ('fill' in out) {
    const fill = frameFill(out.fill)
    if (fill) out.fill = fill
    else delete out.fill
  }
  // Layout fields follow `locked` (rule Y4): only a valid value is ever stored.
  if ('layout' in out && !isFrameLayout(out.layout)) delete out.layout
  if ('columns' in out && !isLayoutColumns(out.columns)) delete out.columns
  if ('rowSize' in out && !isRowSize(out.rowSize)) delete out.rowSize
  if ('scale' in out && !isTextScale(out.scale)) delete out.scale
  if ('span' in out && out.span !== 2) delete out.span
  if ('column' in out && !isItemColumn(out.column)) delete out.column
  if ('crop' in out && out.crop) out.crop = { ...out.crop }
  if ('pins' in out) {
    // Never stored empty, and never a reference shared with the live document.
    if (Array.isArray(out.pins) && out.pins.length > 0) out.pins = copyPins(out.pins)
    else delete out.pins
  }
  if ('spans' in out && out.spans) out.spans = out.spans.map((span) => ({ ...span }))
  if ('headings' in out && out.headings) out.headings = [...out.headings]
  if ('type' in out && out.type === 'video') {
    // The very canonicalization a load applies, keeping each kept key in its place.
    const video = out as VideoRecord
    const extras = videoExtrasOf(video as unknown as Record<string, unknown>)
    for (const k of VIDEO_EXTRA_KEYS) {
      if (extras[k] === undefined) delete video[k]
      else Object.assign(video, { [k]: extras[k] })
    }
  }
  if ('type' in out && out.type === 'text') {
    const caption = captionFields(out)
    if (!caption.captionOf) delete out.captionOf
    if (!caption.captionSide) delete out.captionSide
    if (caption.captionPosition === undefined) delete out.captionPosition
    if (!caption.captionBackground) delete out.captionBackground
    Object.assign(out, caption)
  }
  return out
}

/**
 * A record as it is written. A text with a rich field (`blocks`, `height` or `surface`) goes
 * through the very canonicalization `parseDoc` applies, so its content is written exactly as a
 * load gives it back: blocks that only hold paragraphs and headings are written in the compact
 * form, `text` is their projection, and an invalid `height` or `surface` is left out. The
 * bounded parser builds a fresh tree, so blocks are never copied before they are validated. A
 * text whose rich content cannot be read back (malformed, over the bounds, or not a tree at all)
 * is returned uncopied, still sharing its blocks, so that the store's check refuses to write it.
 */
function writable(rec: ObjectRecord): ObjectRecord {
  const out = storable(rec)
  if (out.type !== 'text' || (out.blocks === undefined && out.height === undefined && out.surface === undefined && out.noteFile === undefined)) return out
  const canonical = parseObject(out)
  if (!canonical) return out
  if (out.frameId !== undefined) canonical.frameId = out.frameId
  return canonical
}

/**
 * The document as it is written to storage. A board with a text that uses `blocks`,
 * `height` or `surface` (after canonicalization: see `writable`) is written as wire
 * version 3, which builds that do not know those fields cannot open; `frames` is then always
 * present, even when empty. Otherwise a board without frames is written in exactly the
 * milestone 1 shape (wire version 1), so only a board that really has a frame needs version 2.
 * Optional fields (such as `locked`) are written by every version, and only when set: a key
 * whose value is undefined is never stored.
 */
function storableWire(wire: FrameWireRecord): FrameWireRecord {
  const out: FrameWireRecord = {
    id: wire.id,
    fromFrameId: wire.fromFrameId,
    fromEdge: wire.fromEdge,
    toFrameId: wire.toFrameId,
    toEdge: wire.toEdge,
  }
  if (wire.arrow === true) out.arrow = true
  return out
}

export function serializeDoc(doc: BoardDoc): StoredDoc {
  const appearance = boardAppearance(doc.appearance)
  const objects = doc.objects.map(writable) // never stores an explicit undefined owner
  const framed = doc.frames.length > 0
  if (!framed) for (const o of objects) delete o.frameId // no frame exists, so there is nothing to own it
  const frameIds = new Set(doc.frames.map((f) => f.id))
  // Wires between cards (X3) need no frame: such a board is written as version 4 with `frames: []`.
  const wires = doc.wires ? pruneWires(doc.wires, frameIds, new Set(objects.map((o) => o.id))).map(storableWire) : []
  const meta = { title: doc.title }
  const tail = { viewport: { ...doc.viewport }, ...(appearance && { appearance }) }
  // Slice V1: a board with a video is version 5, which builds that stop at version 4 cannot open.
  if (objects.some((o) => o.type === 'video')) return { version: 5, ...meta, frames: doc.frames.map((f) => storable(f)), objects, ...(wires.length > 0 && { wires }), ...tail }
  if (wires.length > 0) return { version: 4, ...meta, frames: doc.frames.map((f) => storable(f)), objects, wires, ...tail }
  if (needsRichFence({ objects })) return { version: 3, ...meta, frames: doc.frames.map((f) => storable(f)), objects, ...tail }
  // No video here (version 5 above), so the objects are exactly milestone 1's kinds.
  if (!framed) return { version: 1, ...meta, objects: objects as StoredDocV1['objects'], ...tail }
  return { version: 2, ...meta, frames: doc.frames.map((f) => storable(f)), objects, ...tail }
}

/** Every asset the board's records need: each image's, and each video's file, poster and keyframes. */
export function referencedAssetIds(objects: readonly ObjectRecord[]): Set<string> {
  const ids = new Set<string>()
  for (const o of objects) {
    if (o.type === 'image') ids.add(o.assetId)
    else if (o.type === 'video') {
      ids.add(o.assetId)
      if (o.posterAssetId !== undefined) ids.add(o.posterAssetId)
      for (const k of o.keyframeAssetIds ?? []) ids.add(k)
    }
  }
  return ids
}

export function objectsEqual(a: readonly ObjectRecord[], b: readonly ObjectRecord[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Structural equality of record values: plain objects field by field (key order and
 * `undefined` vs absent do not matter), arrays element by element. A text's spans, headings and
 * blocks are nested values, and two equal ones must not look like a change on every commit.
 */
export function valuesEqual(x: unknown, y: unknown): boolean {
  if (x === y) return true
  // NaN equals NaN here, so a broken number can never look like an endless stream of changes.
  if (Number.isNaN(x) && Number.isNaN(y)) return true
  if (Array.isArray(x) || Array.isArray(y)) {
    if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false
    return x.every((v, i) => valuesEqual(v, y[i]))
  }
  if (typeof x !== 'object' || typeof y !== 'object' || x === null || y === null) return false
  const a = x as Record<string, unknown>
  const b = y as Record<string, unknown>
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!valuesEqual(a[k], b[k])) return false
  return true
}

function recordsEqual(a: readonly object[], b: readonly object[]): boolean {
  return a.length === b.length && a.every((x, i) => valuesEqual(x, b[i]))
}

/** Structural equality of everything on the canvas, including z-order, ownership and frame wires. */
export function sceneEqual(a: Scene, b: Scene): boolean {
  return recordsEqual(a.frames, b.frames) && recordsEqual(a.objects, b.objects) && recordsEqual(a.wires ?? [], b.wires ?? [])
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

export function round(n: number, digits = 2): number {
  const f = 10 ** digits
  const scaled = n * f
  // A finite value too large to scale (e.g. 1e307) is returned as it is: it has no decimals to
  // round, and Infinity would make the stored document unreadable.
  if (!Number.isFinite(scaled)) return n
  const r = Math.round(scaled) / f
  return Object.is(r, -0) ? 0 : r
}

/**
 * Rounding for quantities that must stay positive (scales, widths, heights, font
 * sizes). Ordinary values round exactly like `round`; a positive value that would
 * round to zero keeps six significant digits instead, because a stored zero makes the
 * whole document unreadable.
 */
export function roundPositive(n: number, digits = 2): number {
  const r = round(n, digits)
  if (r > 0 || !(n > 0)) return r
  return Number(n.toPrecision(6))
}

export function normalizeTitle(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim()
  return t === '' ? DEFAULT_TITLE : t.slice(0, 120)
}

export function normalizeFrameName(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim()
  return t === '' ? DEFAULT_FRAME_NAME : t.slice(0, MAX_FRAME_NAME)
}
