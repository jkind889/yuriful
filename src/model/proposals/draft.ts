import { noteFileFontProblem, noteFontProblem, parseStyle, styleOf, targetOf } from './style.ts'
import { isLibraryFontId } from '../fontLibrary.ts'
import { isCaptureId } from '../inboxPlacement.ts'
import { MAX_FONT_SIZE, MIN_FONT_SIZE, frameFill, isFrameLayout, isLayoutColumns, normalizeFrameName, parseObject, roundPositive, valuesEqual } from '../doc.ts'
import { arrangedLayout } from '../frameLayout.ts'
import { MIN_FRAME_SIZE } from '../frames.ts'
import { paperPad } from '../paper.ts'
import { readingItems } from '../reading/boardToMarkdown.ts'
import type { ReadingItem } from '../reading/boardToMarkdown.ts'
import { findReadingItem } from '../reading/readingViews.ts'
import { MAX_TEXT_LENGTH, isBlankTextDoc, isValidNoteFile, strictContentOfBlocks } from '../textDoc.ts'
import { MAX_VIDEO_KEYFRAMES } from '../types.ts'
import type { BoardDoc, FrameRecord, ObjectRecord, TextRecord } from '../types.ts'
import { cardOfNote } from '../notes/index.ts'
import { foldCase } from '../vaultNames.ts'
import { copyJson, isAddition, isFrameRecord, markdownOfText, nameOf, newTextSize, placeTarget, positionSawOf, shownWidthOf, wordsBlocks } from './shared.ts'
import type { Addition } from './shared.ts'
import type {
  AddFrameItem,
  AddImageItem,
  AddTextItem,
  AddVideoItem,
  AddWireItem,
  CaptionItem,
  DeleteItem,
  DraftVideo,
  MoveItem,
  Place,
  PositionSaw,
  Proposal,
  ProposalCapture,
  ProposalItem,
  ProposalOutcome,
  ResizeItem,
  WordsItem,
} from './types.ts'

/**
 * An agent's draft read into stored proposal items, and a stored proposal read back strictly (agent
 * canvas Slice 7, rules A1, A2, A4, A5, P12, T1, T2, T3, T4, T5). Pure: no DOM, Fabric, Node or server.
 * Neither function throws, whatever it is given.
 */

/** What an image file the agent named turned into on the server, or why the server would not take it (T4). */
export type DraftImage = { asset: string; width: number; height: number } | { refusal: string }

/** Inputs needed to validate an agent's draft against the saved board (rules A2, A4, A5, P12, T2, T4). */
export interface DraftContext {
  /** Only the inbox can supply literal words. An agent's own words are Markdown. */
  literalCapture?: boolean
  /** The changes, by number, whose words come from such a capture through a proposal the draft replaces. */
  literalRows?: ReadonlySet<number>
  board: BoardDoc
  fontName?(id: `font-${string}`): string | null
  noteWords(file: string): string | null
  images: ReadonlyMap<string, DraftImage>
  videos?: ReadonlyMap<string, DraftVideo>
  /** The reading tools' map from an image's asset to its file in `assets/` (T2), for naming. */
  imageFiles?: ReadonlyMap<string, string | null>
}

export type ReadDraftResult = { ok: true; items: ProposalItem[] } | { ok: false; refusals: string[] }

/** The most changes one proposal may hold (A4). */
export const MAX_PROPOSAL_ITEMS = 100
/** The longest side, in board units, a proposal may ask for (a frame's size, a resize to a width). */
export const MAX_PROPOSED_SIDE = 1_000_000
const MAX_COORD = 1_000_000
const MIN_TIMES = 0.1
const MAX_TIMES = 10
const MAX_REASON = 200
/** The longest name a model gives itself. */
export const MAX_MODEL = 120
/** The most proposals one proposal replaces. */
export const MAX_SUPERSEDES = 20
/** The id of a stored proposal or request, as `newId` makes them. */
const STORED_ID = /^[A-Za-z0-9_-]{1,128}$/

/** A model's own name for itself as it is stored: on one line, trimmed and cut to its length. Undefined when it says nothing. */
export function modelName(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  return v.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, MAX_MODEL).trim() || undefined
}

const KINDS = ['add-text', 'add-image', 'add-video', 'add-frame', 'add-wire', 'move', 'resize', 'style', 'words', 'delete', 'caption'] as const
type Kind = (typeof KINDS)[number]

const TEXT_STYLE_FIELDS = ['font', 'fontSize', 'color', 'align', 'background', 'surface']
const TEXT_FIELDS = ['words', 'note', 'place', 'name', 'left', 'top', 'width', ...TEXT_STYLE_FIELDS]
const FRAME_FIELDS = ['title', 'width', 'height', 'place', 'name', 'left', 'top', 'fill', 'layout', 'columns']

const DRAFT_FIELDS: Readonly<Record<Kind, readonly string[]>> = {
  'add-text': ['kind', ...TEXT_FIELDS],
  'add-image': ['kind', 'file', 'caption', 'place', 'name'],
  'add-video': ['kind', 'file', 'caption', 'place', 'name'],
  'add-frame': ['kind', ...FRAME_FIELDS],
  'add-wire': ['kind', 'from', 'to', 'arrow'],
  move: ['kind', 'items', 'place'],
  resize: ['kind', 'item', 'times', 'width'],
  style: ['kind', 'item', 'style'],
  words: ['kind', 'item', 'words'],
  delete: ['kind', 'item'],
  caption: ['kind', 'image', 'words'],
}

const STORED_FIELDS: Readonly<Record<Kind, readonly string[]>> = {
  'add-text': [...TEXT_FIELDS, 'fontName'],
  'add-image': ['asset', 'sourceWidth', 'sourceHeight', 'caption', 'place', 'name'],
  'add-video': ['asset', 'posterAsset', 'keyframeAssets', 'sourceWidth', 'sourceHeight', 'durationSec', 'posterTimeSec', 'caption', 'place', 'name'],
  'add-frame': FRAME_FIELDS,
  'add-wire': ['from', 'to', 'arrow'],
  move: ['items', 'place', 'saw'],
  resize: ['item', 'times', 'width', 'saw'],
  style: ['item', 'target', 'style', 'saw', 'fontName'],
  words: ['item', 'words', 'saw', 'sawCard'],
  delete: ['item', 'saw', 'sawNoteWords', 'sawCaption'],
  caption: ['image', 'words', 'saw'],
}

type Rec = Record<string, unknown>
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isId = (v: unknown): v is string => typeof v === 'string' && v !== ''
const isKind = (v: unknown): v is Kind => typeof v === 'string' && (KINDS as readonly string[]).includes(v)
const NAME = /^[\p{L}\p{N}_-]{1,64}$/u
const isName = (v: unknown): v is string => typeof v === 'string' && NAME.test(v)
const has = (o: Rec, k: string) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined

/** A refusal of one change; thrown inside the reading of a change and caught by `readDraft`. */
class Refused {
  readonly why: string
  constructor(why: string) {
    this.why = why
  }
}
const refuse = (why: string): never => {
  throw new Refused(why)
}

// ---- words (A5) ---------------------------------------------------------------------------------

/**
 * Why Markdown `words` read by the note reader make no text Yuriful can store on `card` (`MAX_TEXT_LENGTH` and
 * the bounds of `parseBlocks`, blank words apart), or null when they do. A note card reads them as its file is
 * read (T17), so only another card's `#^` links must name a frame.
 */
function wordsProblem(words: string, frames: readonly FrameRecord[], card: Pick<TextRecord, 'font' | 'noteFile'> = {}): string | null {
  if (words.length > MAX_TEXT_LENGTH) return 'the words are longer than a text can hold.'
  const missed: string[] = []
  const font = card.font
  const content = strictContentOfBlocks(wordsBlocks(words, card, frames, missed), { font })
  // F3: a link to a frame must name one on the board; anything else would be kept as written, link and all.
  if (missed.length > 0) return `the link to ${quoted(`#^${missed[0]!}`)} names no frame on the board.`
  if (!content) return 'the words are more than a text can hold.'
  if (isBlankTextDoc(content)) return 'the words are empty.'
  return null
}

// ---- reading an agent's draft --------------------------------------------------------------------

interface DraftState {
  ctx: DraftContext
  items: ReadingItem[]
  /** Each `name` given by an earlier change, with its kind and where it goes. */
  names: Map<string, Addition>
  /** Existing card id -> frame id (or undefined for canvas) after an earlier `move` in this proposal. */
  moved: Map<string, string | undefined>
  /** Wires proposed so far, as `from\u0000to`. */
  wires: Set<string>
  /** N4: the notes earlier changes add, case folded, with the number of the change that adds each. */
  notes: Map<string, number>
}

interface Reading {
  state: DraftState
  /** The kind of change being read, for the sentence when it names a wire (F8). */
  kind: Kind
  /** Names of the existing things the change refers to (T1). */
  labels: Record<string, string>
}

const recordOf = (item: ReadingItem): FrameRecord | ObjectRecord | null => {
  switch (item.kind) {
    case 'frame':
      return item.frame
    case 'text':
      return item.text
    case 'video':
      return item.video
    case 'image':
      return item.image
    case 'caption':
      return item.caption
    default:
      return null
  }
}

const quoted = (s: string) => `“${s}”`

/** The record `wanted` names, as `read_item` finds it (A4), keeping its name as a label (T1). */
function lookup(r: Reading, wanted: string, field: string): { rec: FrameRecord | ObjectRecord; isCaption: boolean } {
  const hit = findReadingItem(r.state.items, wanted)
  if (!hit.found) {
    if ((r.state.ctx.board.wires ?? []).some((w) => w.id === wanted)) refuse(wireRefusal(r.kind, field))
    if (hit.named.length > 1) refuse(`${hit.named.length} frames are named ${quoted(wanted)}; name one by its id.`)
    refuse(`nothing on the board has the id, code or frame name ${quoted(wanted)}.`)
  }
  const found = hit as { found: true; item: ReadingItem }
  const rec = recordOf(found.item)
  if (!rec) return refuse(`nothing on the board has the id, code or frame name ${quoted(wanted)}.`)
  keepLabel(r, rec)
  return { rec, isCaption: found.item.kind === 'caption' }
}

function keepLabel(r: Reading, rec: FrameRecord | ObjectRecord): void {
  Object.defineProperty(r.labels, rec.id, { value: nameOf(rec, r.state.ctx.board, r.state.ctx.imageFiles), enumerable: true, writable: true, configurable: true })
}

const nameIt = (r: Reading, rec: FrameRecord | ObjectRecord) => nameOf(rec, r.state.ctx.board, r.state.ctx.imageFiles)

function readString(raw: Rec, field: string): string {
  const v = raw[field]
  if (!isStr(v)) refuse(`${quoted(field)} must be words.`)
  return v as string
}

function readWords(r: Reading, raw: Rec, field: string, card?: Pick<TextRecord, 'font' | 'noteFile'>): string {
  const words = readString(raw, field)
  const problem = wordsProblem(words, r.state.ctx.board.frames, card)
  if (problem) refuse(problem)
  return words
}

function readSide(raw: Rec, field: string): number | undefined {
  if (!has(raw, field)) return undefined
  const v = raw[field]
  if (!isNum(v) || v <= 0 || v > MAX_PROPOSED_SIDE) refuse(`${quoted(field)} must be a number above 0 and at most ${MAX_PROPOSED_SIDE}.`)
  return v as number
}

/** A `#name` of an earlier change, or a stored id, code or frame name of the board. */
type Ref = { hash: string; kind: Addition['kind']; place?: Place } | { rec: FrameRecord | ObjectRecord; isCaption: boolean }

function readRef(r: Reading, v: unknown, field: string): Ref {
  if (!isId(v)) refuse(`${quoted(field)} must name something on the board.`)
  const s = v as string
  if (s.startsWith('#')) {
    const named = r.state.names.get(s.slice(1))
    if (!named) refuse(`${quoted(s)} names no change before this one.`)
    return { hash: s, ...named! }
  }
  return lookup(r, s, field)
}

/** What a change aimed at a wire is told (F8): wires are drawn between frames, and a proposal only adds them. */
function wireRefusal(kind: Kind, field: string): string {
  if (field === 'in' || field === 'from' || field === 'to') return 'A wire is not a frame.'
  if (field === 'below' || field === 'beside' || field === 'after') return 'Nothing can be placed against a wire.'
  switch (kind) {
    case 'delete':
      return 'A wire cannot be deleted in a proposal.'
    case 'move':
      return 'A wire cannot be moved in a proposal.'
    case 'style':
      return 'A wire cannot be styled.'
    case 'resize':
      return 'A wire cannot be resized in a proposal.'
    case 'words':
      return 'A wire has no words.'
    case 'caption':
      return 'A wire cannot have a caption.'
    default:
      return 'A wire is not a frame.'
  }
}

const refId = (ref: Ref) => ('hash' in ref ? ref.hash : ref.rec.id)

/** A frame: an existing one or a `#name` of an earlier `add-frame`. */
function readFrameRef(r: Reading, v: unknown, field: string): Ref {
  const ref = readRef(r, v, field)
  if ('hash' in ref ? ref.kind !== 'add-frame' : !isFrameRecord(ref.rec)) refuse(`${'hash' in ref ? quoted(ref.hash) : nameIt(r, ref.rec)} is not a frame.`)
  return ref
}

/** A19: below/beside inherits only an arranged owner. Every #ref points backwards.
 * Stored proposals know their own frames, but have no snapshot of the existing board. */
function placementFrame(
  place: Place,
  names: DraftState['names'],
  board?: BoardDoc,
  moved?: ReadonlyMap<string, string | undefined>,
): { id: string; arranged: boolean } | undefined {
  const frame = (id: string) => {
    const named = id.startsWith('#') ? names.get(id.slice(1)) : undefined
    const layout = named?.kind === 'add-frame' ? named.layout : board?.frames.find(f => f.id === id)?.layout
    return { id, arranged: !!arrangedLayout(layout) }
  }
  if ('in' in place) return frame(place.in)
  const ref = placeTarget(place).ref
  if (ref.startsWith('#')) {
    const named = names.get(ref.slice(1))
    if (!named || named.kind === 'add-frame') return undefined
    const owner = moved?.has(ref) ? moved.get(ref) : named.place ? placementFrame(named.place, names, board, moved)?.id : undefined
    const parent = owner === undefined ? undefined : frame(owner)
    return parent?.arranged ? parent : undefined
  }
  const owner = moved?.has(ref) ? moved.get(ref) : board?.objects.find(o => o.id === ref)?.frameId
  const parent = owner === undefined ? undefined : frame(owner)
  return parent?.arranged ? parent : undefined
}

function readCoordinates(raw: Rec) {
  const { left, top } = raw
  if (left === undefined && top === undefined) return {}
  if (!isNum(left) || !isNum(top) || Math.abs(left) > MAX_COORD || Math.abs(top) > MAX_COORD) {
    return refuse(`Give both “left” and “top” as numbers from -${MAX_COORD} to ${MAX_COORD}.`)
  }
  return { left, top }
}

/** Shared by the draft and stored readers. parseProposal catches a refusal as an unreadable file. */
function frameOptions(raw: Rec) {
  const coords = readCoordinates(raw)
  if (coords.left !== undefined && has(raw, 'place')) refuse('Cannot give both “place” and “left”/“top”.')
  const fill = frameFill(raw.fill)
  if (has(raw, 'fill') && !fill) refuse('Give the frame a fill using #rrggbb or transparent.')
  const layout = isFrameLayout(raw.layout) ? arrangedLayout(raw.layout) : undefined
  if (has(raw, 'layout') && !layout) refuse('“layout” must be column, grid, masonry or rows.')
  const columns = raw.columns
  if (columns !== undefined && (layout !== 'masonry' || !isLayoutColumns(columns))) {
    return refuse('Use “columns” (1 to 8) only when “layout” is masonry.')
  }
  return { ...coords, ...(fill && { fill }), ...(layout && { layout }), ...(columns !== undefined && { columns }) }
}

function checkedFontName(font: unknown, raw: Rec, ctx?: DraftContext): string | undefined {
  if (!isLibraryFontId(font)) {
    if (has(raw, 'fontName')) refuse('Only library fonts have a font name.')
    return undefined
  }
  const name = ctx ? ctx.fontName?.(font) : raw.fontName
  if (!isId(name) || name.length > 255 || /[\p{Cc}\p{Cf}]/u.test(name)) return refuse('That font is unavailable. Choose a font from list_fonts.')
  return name
}

function textOptions(
  raw: Rec,
  place: Place | undefined,
  names: DraftState['names'],
  ctx?: DraftContext,
  moved?: ReadonlyMap<string, string | undefined>,
) {
  const coords = readCoordinates(raw)
  const width = readSide(raw, 'width')
  if (place && (coords.left !== undefined || width !== undefined)) {
    const arranged = placementFrame(place, names, ctx?.board, moved)?.arranged
    if (coords.left !== undefined && (!('in' in place) || place.after !== undefined || arranged)) {
      refuse('Use “left” and “top” on the canvas or in a freeform frame without “after”.')
    }
    if (arranged && width !== undefined) refuse('Omit “width” when the frame arranges its items.')
  }
  if (raw.surface === 'card' && raw.background === 'transparent') refuse('Use bare text for a transparent background.')
  const keys = TEXT_STYLE_FIELDS.filter(k => has(raw, k))
  const style = keys.length ? parseStyle(Object.fromEntries(keys.map(k => [k, raw[k]])), 'text') : {}
  if (!style || style.background === 'default') return refuse('Check the font, size (6 to 400), alignment, color, background and surface.')
  const fontName = checkedFontName(style.font, raw, ctx)
  const { minWidth } = newTextSize(style)
  if (width !== undefined && width < minWidth) refuse(`“width” must be at least ${minWidth} for this text.`)
  return { ...coords, ...style, ...(fontName && { fontName }), ...(width !== undefined && { width }) }
}

/** A place (A2, T5), with every reference resolved to a stored id or kept as `#name`. */
function readPlace(r: Reading, v: unknown, opts: { frame: boolean }): Place {
  if (!isObj(v)) return refuse('“place” must be one of { in }, { in, after }, { below } or { beside }.')
  const keys = Object.keys(v).filter((k) => v[k] !== undefined)
  const unknown = keys.find((k) => !['in', 'after', 'below', 'beside'].includes(k))
  if (unknown !== undefined) refuse(`${quoted(unknown)} is not a field of “place”.`)
  const ways = keys.filter((k) => k !== 'after')
  if (ways.length !== 1 || (keys.includes('after') && ways[0] !== 'in')) refuse('“place” must be one of { in }, { in, after }, { below } or { beside }.')
  const way = ways[0]!
  if (way === 'in') {
    if (opts.frame) refuse('A frame cannot be put in a frame.')
    const frame = readFrameRef(r, v.in, 'in')
    if (!has(v, 'after')) return { in: refId(frame) }
    const after = readRef(r, v.after, 'after')
    const inFrame = 'hash' in after
      ? after.kind !== 'add-frame' && (r.state.moved.has(after.hash) ? r.state.moved.get(after.hash) === refId(frame) : after.place !== undefined && placementFrame(after.place, r.state.names, r.state.ctx.board, r.state.moved)?.id === refId(frame))
      : !isFrameRecord(after.rec) && (r.state.moved.has(after.rec.id) ? r.state.moved.get(after.rec.id) === refId(frame) : !('hash' in frame) && after.rec.frameId === frame.rec.id)
    if (!inFrame) {
      const what = 'hash' in after ? quoted(after.hash) : nameIt(r, after.rec)
      const where = 'hash' in frame ? quoted(frame.hash) : nameIt(r, frame.rec)
      refuse(`${what} is not in ${where}.`)
    }
    return { in: refId(frame), after: refId(after) }
  }
  const ref = readRef(r, v[way], way)
  return way === 'below' ? { below: refId(ref) } : { beside: refId(ref) }
}

function readName(r: Reading, raw: Rec): string | undefined {
  if (!has(raw, 'name')) return undefined
  const name = raw.name
  if (!isName(name)) return refuse('“name” must be 1 to 64 letters, digits, “-” or “_”.')
  if (r.state.names.has(name)) refuse(`the name ${quoted(name)} is used by an earlier change.`)
  return name
}

function readChange(raw: unknown, n: number, state: DraftState): ProposalItem {
  if (!isObj(raw)) return refuse('it is not a change.')
  const kind = raw.kind
  if (!isKind(kind)) return refuse(`${quoted(String(kind))} is not a kind of change. The kinds are ${KINDS.join(', ')}.`)
  const allowed = DRAFT_FIELDS[kind]
  const unknown = Object.keys(raw).find((k) => raw[k] !== undefined && !allowed.includes(k))
  if (unknown !== undefined) refuse(`${quoted(unknown)} is not a field of ${kind}.`)
  const r: Reading = { state, kind, labels: {} }
  const item = readKind(r, kind, raw, n)
  if (isAddition(item) && item.name) {
    state.names.set(item.name, item)
    if (item.kind !== 'add-frame') {
      const owner = item.place ? placementFrame(item.place, state.names, state.ctx.board, state.moved)?.id : undefined
      state.moved.set(`#${item.name}`, owner)
    }
  }
  return Object.keys(r.labels).length > 0 ? { ...item, labels: r.labels } : item
}

/**
 * The editor's size limits (A4, F7): a frame's sides are at least `MIN_FRAME_SIZE`, a text's size is from
 * `MIN_FONT_SIZE` to `MAX_FONT_SIZE` and its width holds one font size between its paper's sides. The
 * editor sets no limit on a picture's size; only a scale the board could not store is refused.
 */
const FRAME_TOO_SMALL = (name: string) => `${name} cannot be made that small: a frame's sides are at least ${MIN_FRAME_SIZE}.`
const PICTURE_TOO_SMALL = (name: string) => `${name} cannot be made that small: a picture that small could not be saved.`
const storableScale = (scale: number) => Number.isFinite(scale) && roundPositive(Math.abs(scale), 5) > 0

/** Drafts may supply no keyframes as an empty list. Stored proposals omit the field in that case. */
function mediaItem(raw: Rec, kind: 'add-image' | 'add-video', n: number, from: 'draft' | 'stored'): AddImageItem | AddVideoItem | null {
  const { asset } = raw
  const sourceWidth = from === 'draft' ? raw.width : raw.sourceWidth
  const sourceHeight = from === 'draft' ? raw.height : raw.sourceHeight
  if (!isId(asset) || !isNum(sourceWidth) || sourceWidth <= 0 || !isNum(sourceHeight) || sourceHeight <= 0) return null
  if (kind === 'add-image') return { n, kind, asset, sourceWidth, sourceHeight }

  const { posterAsset, keyframeAssets, durationSec, posterTimeSec } = raw
  if (!isId(posterAsset)) return null
  if (durationSec !== undefined && (!isNum(durationSec) || durationSec <= 0)) return null
  if (posterTimeSec !== undefined && (!isNum(posterTimeSec) || posterTimeSec < 0)) return null
  const keys: string[] = []
  if (keyframeAssets !== undefined) {
    if (!Array.isArray(keyframeAssets) || keyframeAssets.length > MAX_VIDEO_KEYFRAMES || (from === 'stored' && !keyframeAssets.length)) return null
    for (const key of keyframeAssets) {
      if (!isId(key) || key === asset || keys.includes(key)) return null
      keys.push(key)
    }
  }
  return {
    n, kind, asset, posterAsset, sourceWidth, sourceHeight,
    ...(keys.length > 0 && { keyframeAssets: keys }),
    ...(durationSec !== undefined && { durationSec }),
    ...(posterTimeSec !== undefined && { posterTimeSec }),
  }
}

function readKind(r: Reading, kind: Kind, raw: Rec, n: number): ProposalItem {
  const { ctx } = r.state
  const board = ctx.board
  switch (kind) {
    case 'add-text': {
      if (has(raw, 'words') === has(raw, 'note')) refuse('an add-text gives either “words” or “note”.')
      const place = has(raw, 'place') ? readPlace(r, raw.place, { frame: false }) : undefined
      const options = textOptions(raw, place, r.state.names, ctx, r.state.moved)
      let body: { words: string } | { note: string }
      if (has(raw, 'words')) body = { words: ctx.literalCapture || ctx.literalRows?.has(n) ? readString(raw, 'words') : readWords(r, raw, 'words', { font: options.font }) }
      else {
        const note = readString(raw, 'note')
        if (!isValidNoteFile(note)) refuse(`${quoted(note)} is not a note file under notes/.`)
        const fileWords = safeNoteWords(ctx, note)
        if (fileWords === null) return refuse(`${note} is missing.`)
        const problem = options.font && noteFileFontProblem(fileWords, options.font)
        if (problem) refuse(problem)
        // N4: a board shows a note on one card at most.
        if (cardOfNote(board.objects, note)) refuse(`${note} is already on this board.`)
        const twice = r.state.notes.get(foldCase(note))
        if (twice !== undefined) refuse(`${note} is added by change ${twice}.`)
        r.state.notes.set(foldCase(note), n)
        body = { note }
      }
      const name = readName(r, raw)
      return { n, kind, ...body, ...options, ...(place && { place }), ...(name !== undefined && { name }) } satisfies AddTextItem
    }
    case 'add-video':
    case 'add-image': {
      const file = readString(raw, 'file')
      const got: unknown = kind === 'add-video' ? ctx.videos?.get(file) : ctx.images.get(file)
      if (got === undefined) refuse(`${file} was not found.`)
      if (isObj(got) && isStr(got.refusal)) refuse(got.refusal)
      const item = isObj(got) && mediaItem(got, kind, n, 'draft')
      if (!item) return refuse(`${file} is not ${kind === 'add-video' ? 'a video' : 'an image'} Yuriful can add.`)
      const caption = has(raw, 'caption') ? readWords(r, raw, 'caption') : undefined
      const place = has(raw, 'place') ? readPlace(r, raw.place, { frame: false }) : undefined
      const name = readName(r, raw)
      return { ...item, ...(caption !== undefined && { caption }), ...(place && { place }), ...(name !== undefined && { name }) }
    }
    case 'add-frame': {
      const title = normalizeFrameName(readString(raw, 'title'))
      const width = readSide(raw, 'width')
      const height = readSide(raw, 'height')
      const options = frameOptions(raw)
      const place = has(raw, 'place') ? readPlace(r, raw.place, { frame: true }) : undefined
      const name = readName(r, raw)
      const item: AddFrameItem = { n, kind, title, ...options }
      return { ...item, ...(width !== undefined && { width }), ...(height !== undefined && { height }), ...(place && { place }), ...(name !== undefined && { name }) }
    }
    case 'add-wire': {
      const from = refId(readFrameRef(r, raw.from, 'from'))
      const to = refId(readFrameRef(r, raw.to, 'to'))
      if (has(raw, 'arrow') && typeof raw.arrow !== 'boolean') refuse('“arrow” must be true or false.')
      if (from === to) refuse('A wire cannot join a frame to itself.')
      const key = `${from}\u0000${to}`
      if (r.state.wires.has(key) || (board.wires ?? []).some((w) => w.fromFrameId === from && w.toFrameId === to)) refuse('These frames are already joined.')
      r.state.wires.add(key)
      const item: AddWireItem = { n, kind, from, to }
      return raw.arrow === true ? { ...item, arrow: true } : item
    }
    case 'move': {
      const list = raw.items
      if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PROPOSAL_ITEMS) return refuse(`“items” must list 1 to ${MAX_PROPOSAL_ITEMS} things to move.`)
      const items: string[] = []
      const saw: Record<string, PositionSaw> = {}
      const recs: Array<FrameRecord | ObjectRecord> = []
      for (const wanted of list) {
        const ref = readRef(r, wanted, 'items')
        if ('hash' in ref) return refuse(`${quoted(ref.hash)} is not on the board yet, so it cannot be moved.`)
        const rec = ref.rec
        if (ref.isCaption) refuse('A caption moves with its picture.')
        if (rec.locked) refuse(`${nameIt(r, rec)} is locked.`)
        if (items.includes(rec.id)) refuse(`${nameIt(r, rec)} is listed twice.`)
        items.push(rec.id)
        recs.push(rec)
        Object.defineProperty(saw, rec.id, { value: positionSawOf(rec), enumerable: true, writable: true, configurable: true })
      }
      if (!has(raw, 'place')) refuse('a move needs a “place”.')
      const movesFrame = recs.some(isFrameRecord)
      const place = readPlace(r, raw.place, { frame: movesFrame })
      const target = placeTarget(place)
      for (const id of [target.ref, ...(target.after !== undefined ? [target.after] : [])]) {
        const moved = recs.find((rec) => rec.id === id)
        if (moved) refuse(`${nameIt(r, moved)} cannot be placed against itself.`)
      }
      if (!movesFrame) {
        const dest = placementFrame(place, r.state.names, board, r.state.moved)?.id
        for (const rec of recs) r.state.moved.set(rec.id, dest)
      }
      return { n, kind, items, place, saw } satisfies MoveItem
    }
    case 'resize': {
      const { rec, isCaption } = lookupRef(r, raw.item, 'item')
      if (isCaption) refuse('A caption is sized with its picture.')
      if (rec.locked) refuse(`${nameIt(r, rec)} is locked.`)
      if (has(raw, 'times') === has(raw, 'width')) refuse('a resize gives either “times” or “width”.')
      const name = nameIt(r, rec)
      if (has(raw, 'times')) {
        const times = raw.times
        if (!isNum(times) || times < MIN_TIMES || times > MAX_TIMES) return refuse(`“times” must be a number from ${MIN_TIMES} to ${MAX_TIMES}.`)
        if (isFrameRecord(rec)) {
          if (Math.min(rec.width, rec.height) * times < MIN_FRAME_SIZE) refuse(FRAME_TOO_SMALL(name))
        } else if (rec.type === 'text') {
          if (rec.fontSize * times < MIN_FONT_SIZE) refuse(`${name} cannot be made that small: text is at least ${MIN_FONT_SIZE} in size.`)
          if (rec.fontSize * times > MAX_FONT_SIZE) refuse(`${name} cannot be made that large: text is at most ${MAX_FONT_SIZE} in size.`)
        } else if (!storableScale(rec.scaleX * times)) refuse(PICTURE_TOO_SMALL(name))
        return { n, kind, item: rec.id, times, saw: positionSawOf(rec) } as ResizeItem
      }
      const width = readSide(raw, 'width')!
      if (isFrameRecord(rec)) {
        if (width < MIN_FRAME_SIZE || (rec.height * width) / rec.width < MIN_FRAME_SIZE) refuse(FRAME_TOO_SMALL(name))
      } else if (rec.type === 'text') {
        const least = rec.fontSize + 2 * paperPad(rec).x
        if (width < least) refuse(`${name} cannot be made that narrow: it needs at least ${least} for a word.`)
      } else if (!storableScale((rec.scaleX * width) / shownWidthOf(rec))) refuse(PICTURE_TOO_SMALL(name))
      return { n, kind, item: rec.id, width, saw: positionSawOf(rec) } as ResizeItem
    }
    case 'style': {
      const { rec } = lookupRef(r, raw.item, 'item')
      if (!isFrameRecord(rec) && rec.type !== 'text') return refuse('Style a text, caption or frame. For a caption, use its own id.')
      if (rec.locked) refuse(`${nameIt(r, rec)} is locked.`)
      const target = targetOf(rec)!
      const style = parseStyle(raw.style, target)
      if (!style) return refuse(target === 'frame' ? 'Give the frame a fill using #rrggbb, transparent or default.' :
        'Check the style. Use font, fontSize (6 to 400), align, color or background. Only standalone text can have a surface.')
      const problem = noteFontProblem(rec, style, file => safeNoteWords(ctx, file))
      if (problem) refuse(problem)
      const fontName = checkedFontName(style.font, raw, ctx)
      return { n, kind, item: rec.id, target, style, saw: styleOf(rec), ...(fontName && { fontName }) }
    }
    case 'words': {
      const { rec } = lookupRef(r, raw.item, 'item')
      if (isFrameRecord(rec) || rec.type !== 'text') return refuse(`${nameIt(r, rec)} is not a text.`)
      if (rec.locked) refuse(`${nameIt(r, rec)} is locked.`)
      const words = readWords(r, raw, 'words', rec)
      if (rec.noteFile !== undefined) {
        const fileWords = safeNoteWords(ctx, rec.noteFile)
        if (fileWords === null) return refuse(`${rec.noteFile} is missing, so its words cannot be changed.`)
        // F2: the file's words, and the card's own, which the tab may hold before the file is written.
        return { n, kind, item: rec.id, words, saw: fileWords, sawCard: markdownOfText(rec) } satisfies WordsItem
      }
      return { n, kind, item: rec.id, words, saw: markdownOfText(rec) } satisfies WordsItem
    }
    case 'delete': {
      const { rec } = lookupRef(r, raw.item, 'item')
      if (isFrameRecord(rec)) return refuse('A frame cannot be deleted in a proposal.')
      if (rec.locked) refuse(`${nameIt(r, rec)} is locked.`)
      const fileWords = rec.type === 'text' && rec.noteFile !== undefined ? safeNoteWords(ctx, rec.noteFile) : null
      const item: DeleteItem = { n, kind, item: rec.id, saw: copyJson(rec) }
      if (fileWords !== null) item.sawNoteWords = fileWords
      if (rec.type !== 'text') {
        // F1: the caption that goes with the picture is part of what the agent saw; a locked one stays behind.
        const caption = board.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === rec.id)
        if (!caption) item.sawCaption = null
        else if (!caption.locked) item.sawCaption = copyJson(caption)
      }
      return item
    }
    case 'caption': {
      const { rec } = lookupRef(r, raw.image, 'image')
      if (isFrameRecord(rec) || rec.type === 'text') return refuse(`${nameIt(r, rec)} is not an image.`)
      if (rec.locked) refuse(`${nameIt(r, rec)} is locked.`)
      const caption = board.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === rec.id)
      if (caption?.locked) refuse(`${nameIt(r, rec)}'s caption is locked.`)
      const words = readWords(r, raw, 'words', caption)
      return { n, kind, image: rec.id, words, saw: caption ? markdownOfText(caption) : null } satisfies CaptionItem
    }
  }
}

/** An existing thing named by a stored id, code or frame name (never a `#name`: it is not on the board yet). */
function lookupRef(r: Reading, v: unknown, field: string): { rec: FrameRecord | ObjectRecord; isCaption: boolean } {
  const ref = readRef(r, v, field)
  if ('hash' in ref) return refuse(`${quoted(ref.hash)} is not on the board yet.`)
  return ref
}

function safeNoteWords(ctx: DraftContext, file: string): string | null {
  try {
    const words = ctx.noteWords(file)
    return typeof words === 'string' ? words : null
  } catch {
    return null
  }
}

// ---- one change per thing (T15) ------------------------------------------------------------------

/** What T15 needs to know of the board: which things are one, who owns what, and what goes with a delete. */
interface ThingLook {
  /** The thing a record belongs to: a caption's picture, else the record itself. */
  thingOf(id: string): string
  /** The frame that owns a card, if any. */
  ownerOf(id: string): string | undefined
  /** What deleting `id` removes: it, and a picture's caption unless that is locked. */
  deletedWith(id: string): string[]
}

type OneChangeProblem =
  | { n: number; why: 'twice'; thing: string; by: number }
  | { n: number; why: 'in-moved'; id: string; frame: string }
  | { n: number; why: 'deleted'; id: string; by: number }

/** The things a row changes (T15): what it moves, resizes, rewords, deletes or captions. */
function targetsOf(item: ProposalItem): string[] {
  switch (item.kind) {
    case 'move':
      return item.items
    case 'resize':
    case 'style':
    case 'words':
    case 'delete':
      return [item.item]
    case 'caption':
      return [item.image]
    default:
      return []
  }
}

/** The things a row is placed against or wired to (T15c). */
function placedAgainst(item: ProposalItem): string[] {
  if (item.kind === 'add-wire') return [item.from, item.to]
  const place = 'place' in item ? item.place : undefined
  if (!place) return []
  const t = placeTarget(place)
  return [t.ref, ...(t.after !== undefined ? [t.after] : [])]
}

/**
 * T15: one change per thing. A row is refused when (a) a thing it changes is changed by an earlier row (a
 * picture and its caption are one thing), else (b) it moves a card whose frame a move also moves, else (c)
 * it is placed against, or wired to, a thing another row deletes. At most one problem per row, in row order.
 */
function oneChangeProblems(items: readonly ProposalItem[], look: ThingLook): OneChangeProblem[] {
  const problems = new Map<number, OneChangeProblem>()
  const claimed = new Map<string, number>()
  for (const item of items) {
    const things = targetsOf(item).map((id) => look.thingOf(id))
    const earlier = things.find((t) => claimed.has(t))
    if (earlier !== undefined) problems.set(item.n, { n: item.n, why: 'twice', thing: earlier, by: claimed.get(earlier)! })
    else for (const t of things) claimed.set(t, item.n)
  }
  const movedFrames = new Set(items.flatMap((item) => (item.kind === 'move' ? item.items : [])))
  for (const item of items) {
    if (item.kind !== 'move' || problems.has(item.n)) continue
    for (const id of item.items) {
      const frame = look.ownerOf(id)
      if (frame !== undefined && movedFrames.has(frame)) {
        problems.set(item.n, { n: item.n, why: 'in-moved', id, frame })
        break
      }
    }
  }
  const deleted = new Map<string, number>()
  for (const item of items) if (item.kind === 'delete') for (const id of look.deletedWith(item.item)) if (!deleted.has(id)) deleted.set(id, item.n)
  for (const item of items) {
    if (problems.has(item.n)) continue
    const id = placedAgainst(item).find((ref) => deleted.has(ref) && deleted.get(ref) !== item.n)
    if (id !== undefined) problems.set(item.n, { n: item.n, why: 'deleted', id, by: deleted.get(id)! })
  }
  return [...problems.values()].sort((a, b) => a.n - b.n)
}

/** T15 on the board an agent's draft is read against. */
function boardLook(board: BoardDoc): ThingLook {
  const byId = new Map<string, FrameRecord | ObjectRecord>([...board.frames, ...board.objects].map((r) => [r.id, r]))
  const captionOf = (imageId: string) => board.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === imageId)
  return {
    thingOf(id) {
      const rec = byId.get(id)
      return rec && !isFrameRecord(rec) && rec.type === 'text' && rec.captionOf !== undefined && byId.has(rec.captionOf) ? rec.captionOf : id
    },
    ownerOf(id) {
      const rec = byId.get(id)
      return rec && !isFrameRecord(rec) && rec.frameId !== undefined && byId.has(rec.frameId) ? rec.frameId : undefined
    },
    deletedWith(id) {
      const cap = captionOf(id)
      return cap && !cap.locked ? [id, cap.id] : [id]
    },
  }
}

/** T15 on a stored proposal, which carries no board: ids alone, and the caption each delete saw. */
function storedLook(items: readonly ProposalItem[]): ThingLook {
  const captions = new Map<string, string>()
  for (const item of items) if (item.kind === 'delete' && item.sawCaption) captions.set(item.sawCaption.id, item.item)
  return {
    thingOf: (id) => captions.get(id) ?? id,
    ownerOf: () => undefined,
    deletedWith: (id) => [id, ...[...captions].filter(([, image]) => image === id).map(([cap]) => cap)],
  }
}

/** The sentence for a T15 problem, naming things by A10. */
function oneChangeSentence(p: OneChangeProblem, ctx: DraftContext): string {
  const name = (id: string) => {
    const rec = findRecordIn(ctx.board, id)
    return rec ? nameOf(rec, ctx.board, ctx.imageFiles) : quoted(id)
  }
  switch (p.why) {
    case 'twice':
      return `${name(p.thing)} is already changed by change ${p.by}. One proposal changes a thing once.`
    case 'in-moved':
      return `${name(p.id)} is in ${name(p.frame)} and moves with it.`
    case 'deleted':
      return `${name(p.id)} is deleted by change ${p.by}.`
  }
}

const findRecordIn = (board: BoardDoc, id: string): FrameRecord | ObjectRecord | undefined => board.frames.find((f) => f.id === id) ?? board.objects.find((o) => o.id === id)

/**
 * Validates an agent's draft changes against `ctx` and turns them into stored `ProposalItem[]`, or
 * returns every refusal sentence if any change is refused (rules A2, A3, A4, A5, P12, T1, T4, T5).
 * Each sentence starts with the change's number, counted from 1. Never throws and never changes its
 * arguments.
 */
export function readDraft(draft: unknown, ctx: DraftContext): ReadDraftResult {
  try {
    if (!Array.isArray(draft)) return { ok: false, refusals: ['The changes must be a list.'] }
    if (draft.length === 0) return { ok: false, refusals: ['There are no changes.'] }
    if (draft.length > MAX_PROPOSAL_ITEMS) return { ok: false, refusals: [`There are ${draft.length} changes; a proposal holds at most ${MAX_PROPOSAL_ITEMS}.`] }
    const state: DraftState = { ctx, items: readingItems(ctx.board, (ids) => [...ids]), names: new Map(), moved: new Map(), wires: new Set(), notes: new Map() }
    const items: ProposalItem[] = []
    const refused: Array<{ n: number; why: string }> = []
    draft.forEach((raw: unknown, i) => {
      try {
        items.push(readChange(raw, i + 1, state))
      } catch (e) {
        refused.push({ n: i + 1, why: e instanceof Refused ? e.why : 'it could not be read.' })
      }
    })
    // T15: of the rows that read, one change per thing.
    for (const p of oneChangeProblems(items, boardLook(ctx.board))) refused.push({ n: p.n, why: oneChangeSentence(p, ctx) })
    const refusals = refused.sort((a, b) => a.n - b.n).map((r) => `Change ${r.n}: ${r.why}`)
    return refusals.length > 0 ? { ok: false, refusals } : { ok: true, items }
  } catch {
    return { ok: false, refusals: ['The changes could not be read.'] }
  }
}

// ---- reading a stored proposal back (A1) ---------------------------------------------------------

/** A stored Position group, copied, or null. */
function parseSaw(v: unknown): PositionSaw | null {
  if (!isObj(v)) return null
  const keys = Object.keys(v)
  const only = (allowed: readonly string[]) => keys.every((k) => allowed.includes(k))
  const nums = (names: readonly string[]) => names.every((k) => isNum(v[k]))
  if (v.kind === 'frame') {
    if (!only(['kind', 'left', 'top', 'width', 'height']) || !nums(['left', 'top', 'width', 'height'])) return null
    return { kind: 'frame', left: v.left as number, top: v.top as number, width: v.width as number, height: v.height as number }
  }
  if (v.kind === 'image') {
    if (!only(['kind', 'left', 'top', 'angle', 'scaleX', 'scaleY', 'crop']) || !nums(['left', 'top', 'angle', 'scaleX', 'scaleY'])) return null
    let crop: { x: number; y: number; width: number; height: number } | undefined
    if (v.crop !== undefined) {
      const c = v.crop
      if (!isObj(c) || !Object.keys(c).every((k) => ['x', 'y', 'width', 'height'].includes(k)) || !isNum(c.x) || !isNum(c.y) || !isNum(c.width) || !isNum(c.height)) return null
      crop = { x: c.x, y: c.y, width: c.width, height: c.height }
    }
    return { kind: 'image', left: v.left as number, top: v.top as number, angle: v.angle as number, scaleX: v.scaleX as number, scaleY: v.scaleY as number, ...(crop && { crop }) }
  }
  if (v.kind === 'text') {
    if (!only(['kind', 'left', 'top', 'angle', 'width', 'height', 'minHeight', 'fontSize']) || !nums(['left', 'top', 'angle', 'width', 'fontSize'])) return null
    if ((v.height !== undefined && !isNum(v.height)) || (v.minHeight !== undefined && !isNum(v.minHeight))) return null
    return {
      kind: 'text',
      left: v.left as number,
      top: v.top as number,
      angle: v.angle as number,
      width: v.width as number,
      ...(v.height !== undefined && { height: v.height as number }),
      ...(v.minHeight !== undefined && { minHeight: v.minHeight as number }),
      fontSize: v.fontSize as number,
    }
  }
  return null
}

/** A stored record snapshot (`delete`'s `saw`), read by the loader's own rules and kept only when it reads back as it is. */
function parseRecordSnapshot(v: unknown): ObjectRecord | null {
  if (!isObj(v)) return null
  const rec = parseObject(v)
  if (!rec) return null
  if (v.frameId !== undefined) {
    if (!isId(v.frameId)) return null
    rec.frameId = v.frameId
  }
  return valuesEqual(rec, v) ? copyJson(v as unknown as ObjectRecord) : null
}

function parsePlace(v: unknown): Place | null {
  if (!isObj(v)) return null
  const keys = Object.keys(v)
  if (keys.length === 1 && isId(v.in)) return { in: v.in }
  if (keys.length === 2 && isId(v.in) && isId(v.after)) return { in: v.in, after: v.after }
  if (keys.length === 1 && isId(v.below)) return { below: v.below }
  if (keys.length === 1 && isId(v.beside)) return { beside: v.beside }
  return null
}

function parseLabels(v: unknown): Record<string, string> | null {
  if (!isObj(v)) return null
  const out: Record<string, string> = {}
  for (const k of Object.keys(v)) {
    const label = v[k]
    if (k === '' || !isStr(label)) return null
    Object.defineProperty(out, k, { value: label, enumerable: true, writable: true, configurable: true })
  }
  return out
}

function parseOutcome(v: unknown, kind: Kind): ProposalOutcome | null {
  if (!isObj(v) || !Object.keys(v).every((k) => ['state', 'at', 'made'].includes(k))) return null
  if ((v.state !== 'accepted' && v.state !== 'rejected') || !isNum(v.at)) return null
  if (v.made === undefined) return { state: v.state, at: v.at }
  if (!isId(v.made) || v.state !== 'accepted' || (kind !== 'add-text' && kind !== 'add-image' && kind !== 'add-video' && kind !== 'add-frame')) return null
  return { state: v.state, at: v.at, made: v.made }
}

const isWords = (v: unknown): v is string => isStr(v) && v.length <= MAX_TEXT_LENGTH

/** One stored item, copied, or null (A1, A2). `names` holds the names of the additions before it. */
function parseItem(v: unknown, n: number, names: DraftState['names'], moved: Map<string, string | undefined>): ProposalItem | null {
  if (!isObj(v) || v.n !== n || !isKind(v.kind)) return null
  const kind = v.kind
  const allowed = ['n', 'kind', 'outcome', 'labels', ...STORED_FIELDS[kind]]
  if (Object.keys(v).some((k) => !allowed.includes(k) && v[k] !== undefined)) return null
  const base: { n: number; outcome?: ProposalOutcome; labels?: Record<string, string> } = { n }
  if (v.outcome !== undefined) {
    const outcome = parseOutcome(v.outcome, kind)
    if (!outcome) return null
    base.outcome = outcome
  }
  if (v.labels !== undefined) {
    const labels = parseLabels(v.labels)
    if (!labels) return null
    base.labels = labels
  }
  const ref = (r: unknown, frame: boolean): boolean => {
    if (!isId(r)) return false
    if (!r.startsWith('#')) return true
    const named = names.get(r.slice(1))
    return named !== undefined && (!frame || named.kind === 'add-frame')
  }
  const placeOk = (p: Place | undefined): boolean => {
    if (!p) return true
    const t = placeTarget(p)
    return ref(t.ref, t.how === 'in') && (t.after === undefined || ref(t.after, false))
  }
  const optPlace = (): { ok: boolean; place?: Place } => {
    if (v.place === undefined) return { ok: true }
    const place = parsePlace(v.place)
    return place && placeOk(place) ? { ok: true, place } : { ok: false }
  }
  const optName = (): { ok: boolean; name?: string } => {
    if (v.name === undefined) return { ok: true }
    if (!isName(v.name) || names.has(v.name)) return { ok: false }
    return { ok: true, name: v.name }
  }
  switch (kind) {
    case 'add-text': {
      const hasWords = v.words !== undefined
      if (hasWords === (v.note !== undefined)) return null
      if (hasWords ? !isWords(v.words) : !isValidNoteFile(v.note)) return null
      const p = optPlace()
      const nm = optName()
      if (!p.ok || !nm.ok) return null
      const options = textOptions(v, p.place, names, undefined, moved)
      return { ...base, kind, ...options, ...(hasWords ? { words: v.words as string } : { note: v.note as string }), ...(p.place && { place: p.place }), ...(nm.name !== undefined && { name: nm.name }) } satisfies AddTextItem
    }
    case 'add-video':
    case 'add-image': {
      const item = mediaItem(v, kind, n, 'stored')
      if (!item) return null
      if (v.caption !== undefined && !isWords(v.caption)) return null
      const p = optPlace()
      const nm = optName()
      if (!p.ok || !nm.ok) return null
      return {
        ...base,
        ...item,
        ...(v.caption !== undefined && { caption: v.caption as string }),
        ...(p.place && { place: p.place }),
        ...(nm.name !== undefined && { name: nm.name }),
      }
    }
    case 'add-frame': {
      if (!isStr(v.title)) return null
      const side = (s: unknown) => s === undefined || (isNum(s) && s > 0 && s <= MAX_PROPOSED_SIDE)
      if (!side(v.width) || !side(v.height)) return null
      const p = optPlace()
      const nm = optName()
      if (!p.ok || !nm.ok || (p.place && 'in' in p.place)) return null
      return {
        ...base,
        kind,
        title: v.title,
        ...frameOptions(v),
        ...(v.width !== undefined && { width: v.width as number }),
        ...(v.height !== undefined && { height: v.height as number }),
        ...(p.place && { place: p.place }),
        ...(nm.name !== undefined && { name: nm.name }),
      }
    }
    case 'add-wire': {
      if (!ref(v.from, true) || !ref(v.to, true) || v.from === v.to) return null
      if (v.arrow !== undefined && v.arrow !== true) return null
      return { ...base, kind, from: v.from as string, to: v.to as string, ...(v.arrow === true && { arrow: true as const }) }
    }
    case 'move': {
      const list = v.items
      if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PROPOSAL_ITEMS) return null
      if (!list.every((id) => isId(id) && !id.startsWith('#')) || new Set(list).size !== list.length) return null
      const place = parsePlace(v.place)
      if (!place || !placeOk(place) || !isObj(v.saw)) return null
      const sawIn = v.saw
      if (Object.keys(sawIn).length !== list.length) return null
      const saw: Record<string, PositionSaw> = {}
      for (const id of list as string[]) {
        if (!Object.prototype.hasOwnProperty.call(sawIn, id)) return null
        const one = parseSaw(sawIn[id])
        if (!one) return null
        Object.defineProperty(saw, id, { value: one, enumerable: true, writable: true, configurable: true })
      }
      return { ...base, kind, items: [...(list as string[])], place, saw }
    }
    case 'resize': {
      if (!isId(v.item) || v.item.startsWith('#')) return null
      const saw = parseSaw(v.saw)
      if (!saw || (v.times === undefined) === (v.width === undefined)) return null
      if (v.times !== undefined) {
        if (!isNum(v.times) || v.times < MIN_TIMES || v.times > MAX_TIMES) return null
        return { ...base, kind, item: v.item, times: v.times, saw }
      }
      if (!isNum(v.width) || v.width <= 0 || v.width > MAX_PROPOSED_SIDE) return null
      return { ...base, kind, item: v.item, width: v.width, saw }
    }
    case 'style': {
      if (!isId(v.item) || v.item.startsWith('#')) return null
      const target = v.target
      if (target !== 'frame' && target !== 'text' && target !== 'caption') return null
      const style = parseStyle(v.style, target)
      const saw = parseStyle(v.saw, target, true)
      if (!style || !saw) return null
      const fontName = checkedFontName(style.font, v)
      return { ...base, kind, item: v.item, target, style, saw, ...(isStr(fontName) && { fontName }) }
    }
    case 'words': {
      if (!isId(v.item) || v.item.startsWith('#') || !isWords(v.words) || !isStr(v.saw)) return null
      if (v.sawCard !== undefined && !isStr(v.sawCard)) return null
      return { ...base, kind, item: v.item, words: v.words, saw: v.saw, ...(v.sawCard !== undefined && { sawCard: v.sawCard as string }) }
    }
    case 'delete': {
      if (!isId(v.item) || v.item.startsWith('#')) return null
      const saw = parseRecordSnapshot(v.saw)
      if (!saw || saw.id !== v.item) return null
      if (v.sawNoteWords !== undefined && !isStr(v.sawNoteWords)) return null
      let sawCaption: TextRecord | null | undefined
      if (v.sawCaption === null) sawCaption = null
      else if (v.sawCaption !== undefined) {
        const cap = parseRecordSnapshot(v.sawCaption)
        if (!cap || cap.type !== 'text' || cap.captionOf !== v.item || saw.type === 'text') return null
        sawCaption = cap
      }
      return {
        ...base,
        kind,
        item: v.item,
        saw,
        ...(v.sawNoteWords !== undefined && { sawNoteWords: v.sawNoteWords as string }),
        ...(sawCaption !== undefined && { sawCaption }),
      }
    }
    case 'caption': {
      if (!isId(v.image) || v.image.startsWith('#') || !isWords(v.words) || (v.saw !== null && !isStr(v.saw))) return null
      return { ...base, kind, image: v.image, words: v.words, saw: v.saw as string | null }
    }
  }
}

/** The proposals one says it replaces: up to `MAX_SUPERSEDES` different ids, never its own. */
export const isSupersedes = (v: unknown, own?: string): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= MAX_SUPERSEDES && v.every((s) => isStr(s) && STORED_ID.test(s) && s !== own) && new Set(v).size === v.length

/** The captures of a proposal's rows: each row and each capture once, on an addition that can hold it. */
function parseCaptures(v: unknown, items: readonly ProposalItem[]): ProposalCapture[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > items.length) return null
  const out: ProposalCapture[] = []
  for (const c of v as unknown[]) {
    if (!isObj(c) || Object.keys(c).some((k) => k !== 'n' && k !== 'id' && k !== 'literal') || !isCaptureId(c.id)) return null
    const item = items.find((i) => i.n === c.n)
    if (!item || (item.kind !== 'add-image' && item.kind !== 'add-video' && item.kind !== 'add-text')) return null
    if (c.literal !== undefined && (c.literal !== true || item.kind !== 'add-text' || !item.words?.trim())) return null
    if (out.some((o) => o.n === item.n || o.id === c.id)) return null
    out.push({ n: item.n, id: c.id, ...(c.literal === true && { literal: true as const }) })
  }
  return out
}

/**
 * Strictly parses a stored proposal JSON value (rules A1, A2, T1, T3). Returns `null` when anything is
 * malformed, unknown or out of range, so an unreadable file is skipped and never rewritten. Never throws.
 */
export function parseProposal(raw: unknown): Proposal | null {
  try {
    if (!isObj(raw)) return null
    const allowed = ['v', 'id', 'board', 'author', 'run', 'at', 'reason', 'base', 'items', 'inbox', 'literalCapture', 'warnings', 'preview', 'model', 'checks', 'supersedes', 'request', 'captures']
    if (Object.keys(raw).some((k) => !allowed.includes(k))) return null
    const { v, id, board, author, run, at, reason, base, items } = raw
    if (v !== 1 || !isId(id) || !isId(board) || !isId(run) || !isNum(at) || !isStr(base)) return null
    if (!isObj(author) || Object.keys(author).some((k) => k !== 'kind' && k !== 'name') || author.kind !== 'agent' || !isStr(author.name) || author.name.trim() === '') return null
    if (!isStr(reason) || reason.trim() === '' || /[\r\n]/.test(reason) || reason.length > MAX_REASON) return null
    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_PROPOSAL_ITEMS) return null
    const names = new Map<string, Addition>()
    const moved = new Map<string, string | undefined>()
    const out: ProposalItem[] = []
    for (let i = 0; i < items.length; i++) {
      const item = parseItem(items[i], i + 1, names, moved)
      if (!item) return null
      if (isAddition(item) && item.name) {
        names.set(item.name, item)
        if (item.kind !== 'add-frame') {
          const owner = item.place ? placementFrame(item.place, names, undefined, moved)?.id : undefined
          moved.set(`#${item.name}`, owner)
        }
      }
      if (item.kind === 'move' && !Object.values(item.saw).some(s => s.kind === 'frame')) {
        const dest = placementFrame(item.place, names, undefined, moved)?.id
        for (const id of item.items) moved.set(id, dest)
      }
      out.push(item)
    }
    // T15: a stored file can hold what readDraft refuses; it is skipped like any other unreadable one.
    if (oneChangeProblems(out, storedLook(out)).length > 0) return null
    const { inbox } = raw
    if (inbox !== undefined && (!isCaptureId(inbox) || out.length !== 1 || !['add-image', 'add-video', 'add-text'].includes(out[0]!.kind))) return null
    const { literalCapture } = raw
    if (literalCapture !== undefined && (!inbox || literalCapture !== true || out[0]?.kind !== 'add-text' || !out[0].words?.trim())) return null
    const { warnings: rawWarnings, preview: rawPreview } = raw
    let warnings: string[] | undefined
    if (rawWarnings !== undefined) {
      if (!Array.isArray(rawWarnings) || rawWarnings.length === 0 || rawWarnings.length > 100) return null
      if (!rawWarnings.every((w) => isStr(w) && w.trim() !== '' && w.length <= 500)) return null
      warnings = rawWarnings
    }
    let preview: Proposal['preview']
    if (rawPreview !== undefined) {
      if (!isObj(rawPreview) || Object.keys(rawPreview).some((k) => k !== 'overview' && k !== 'close')) return null
      if (rawPreview.overview !== true || (rawPreview.close !== undefined && rawPreview.close !== true)) return null
      preview = rawPreview.close === true ? { overview: true, close: true } : { overview: true }
    }
    const { model, checks, supersedes, request, captures: rawCaptures } = raw
    if (model !== undefined && (!isStr(model) || modelName(model) !== model)) return null
    if (checks !== undefined && (!isObj(checks) || Object.keys(checks).some((k) => k !== 'state' && k !== 'at') || checks.state !== 'passed' || !isNum(checks.at))) return null
    if (supersedes !== undefined && !isSupersedes(supersedes, id)) return null
    if (request !== undefined && (!isStr(request) || !STORED_ID.test(request))) return null
    const captures = rawCaptures === undefined ? undefined : parseCaptures(rawCaptures, out)
    if (captures === null || (captures && inbox)) return null
    // `supersedes` comes early in the file, so one that arrives cut short still names what it replaces.
    return {
      v: 1, id, board, ...(supersedes && { supersedes: [...supersedes] }), ...(inbox && { inbox }), ...(literalCapture && { literalCapture }),
      ...(captures && { captures }), ...(model !== undefined && { model }), ...(request !== undefined && { request }),
      author: { kind: 'agent', name: author.name }, run, at, reason, base, items: out,
      ...(warnings && { warnings }), ...(preview && { preview }),
      ...(isObj(checks) && { checks: { state: 'passed' as const, at: checks.at as number } }),
    }
  } catch {
    return null
  }
}

