import { util } from 'fabric'
import type { FabricObject } from 'fabric'
import { captionGap } from '../model/captions.ts'
import { round, roundPositive } from '../model/doc.ts'
import { arrange, arrangedLayout, fitTilted, reachOf, rowHeightOf, shownColumns } from '../model/frameLayout.ts'
import type { ArrangedLayout, LayoutFrame, LayoutPiece, LayoutSettings, Placed } from '../model/frameLayout.ts'
import { cornerInBox, fitTile, pictureTile, textTile, tileAspect } from '../model/frameLayoutRows.ts'
import type { RowsTile } from '../model/frameLayoutRows.ts'
import type { Size } from '../model/viewport.ts'
import {
  captionOf,
  captionSideOf,
  frameColumnsOf,
  frameLayoutOf,
  frameRowSizeOf,
  idOf,
  isFrame,
  isImage,
  isTile,
  itemColumnOf,
  ownerOf,
  setItemLayout,
  setTextData,
  setTile,
  spanOf,
  textDataOf,
  toFrameRecord,
  toRecord,
} from './objects.ts'
import type { TextData } from './objects.ts'

// Keeping a layout frame's contents arranged in the editor (docs/agent-canvas-slice-8-plan.md, rules
// Y20, Y21, Y29, M3 to M5 and M12). The engine (`src/model/frameLayout.ts`) says where each place is;
// this module says how big each item's place is (`fit`, rule Y21) and puts the item in it.

// The layouts this build arranges: Column, Grid, Masonry and Rows (rules E1, R1). One rule, shared with
// the proposals' scene (`src/model/frameLayout.ts`).
export { arrangedLayout }
export type { ArrangedLayout }

/** Columns when a frame stores none (rule Z1). */
export const DEFAULT_COLUMNS = 3

/** The fewest and most columns a masonry or grid frame may have (rules Z1, E2). */
export const MIN_COLUMNS = 1
export const MAX_COLUMNS = 8


/**
 * A turned text already fits its slot when the box around it is this much narrower than the slot at
 * most, or this much wider at most (rules Y11, Y14). A card measured again after its letters were
 * resized is never exactly the size asked for (rounding, padding, a line breaking elsewhere): inside
 * this band it is left as it is, so arranging an arranged board changes nothing.
 */
const TURNED_FIT_UNDER = 0.03
const TURNED_FIT_OVER = 0.005
/** How many times a turned text is resized and measured again, at most, to land in the band. */
const TURNED_FIT_TRIES = 6

const turnedWidth = (size: Size, angle: number): number => {
  const r = (angle * Math.PI) / 180
  return size.width * Math.abs(Math.cos(r)) + size.height * Math.abs(Math.sin(r))
}

const fitsTurned = (boxWidth: number, slot: number): boolean => boxWidth >= slot * (1 - TURNED_FIT_UNDER) && boxWidth <= slot * (1 + TURNED_FIT_OVER)

/** A text's data with its letters, width and heights resized by `scale` from `td`, rounded as stored. */
function scaledText(td: TextData, scale: number): TextData {
  return {
    ...td,
    fontSize: roundPositive(td.fontSize * scale, 2),
    width: roundPositive(td.width * scale),
    ...(td.height !== undefined && { height: roundPositive(td.height * scale) }),
    ...(td.minHeight !== undefined && { minHeight: round(td.minHeight * scale) }),
  }
}

/** The layout a frame proxy keeps its contents in, when this build arranges it. */
export const arrangedLayoutOf = (frame: FabricObject): ArrangedLayout | undefined => (isFrame(frame) ? arrangedLayout(frameLayoutOf(frame)) : undefined)

export function layoutSettingsOf(frame: FabricObject): LayoutSettings | null {
  const layout = arrangedLayoutOf(frame)
  return layout ? { layout, columns: frameColumnsOf(frame) ?? DEFAULT_COLUMNS, rowHeight: rowHeightOf(frameRowSizeOf(frame)) } : null
}

/** The frame as it is stored (rule M1). */
export function layoutFrameOf(frame: FabricObject): LayoutFrame | null {
  const rec = toFrameRecord(frame)
  return rec ? { left: rec.left, top: rec.top, width: rec.width, height: rec.height } : null
}

/** Rule H1: whether a card of this frame can be made two columns wide by hand: a masonry or grid frame showing two columns or more. */
export function takesSpan(frame: FabricObject): boolean {
  const settings = layoutSettingsOf(frame)
  const rect = layoutFrameOf(frame)
  return settings !== null && rect !== null && (settings.layout === 'masonry' || settings.layout === 'grid') && shownColumns(rect.width, settings.columns) >= 2
}

/** Whether a masonry frame shows every one of its columns (rules M4, M5). */
export function showsAllColumns(frame: LayoutFrame, settings: LayoutSettings): boolean {
  return settings.layout === 'masonry' && shownColumns(frame.width, settings.columns) === settings.columns
}

/** An axis-aligned box in board coordinates. */
interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** The axis-aligned box around an item as it is drawn now, whether or not it is in a multi-selection. */
export function boxOf(obj: FabricObject): Box {
  const d = util.qrDecompose(obj.calcTransformMatrix())
  const w = obj.width * Math.abs(d.scaleX)
  const h = obj.height * Math.abs(d.scaleY)
  const r = (d.angle * Math.PI) / 180
  const cos = Math.abs(Math.cos(r))
  const sin = Math.abs(Math.sin(r))
  const bw = w * cos + h * sin
  const bh = w * sin + h * cos
  return { left: d.translateX - bw / 2, top: d.translateY - bh / 2, right: d.translateX + bw / 2, bottom: d.translateY + bh / 2 }
}

const union = (a: Box, b: Box): Box => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) })

const isTurned = (angle: number) => Math.abs(angle % 360) > 1e-9

/**
 * A picture (`shape` at scale 1, turned by `angle`) fitted so that the box around it is `width` wide
 * (rules Y11, Y21); given `side`, the cell's side in a grid, it is brought down until that box is no
 * taller than it either, whichever stops it first (rules G5, E3).
 */
function fitPicture(shape: Size, angle: number, width: number, side?: number): { scale: number; box: Size } {
  const turned = isTurned(angle)
  const at = (w: number) => (turned ? fitTilted(shape, angle, w) : { scale: w / shape.width, box: { width: w, height: (shape.height * w) / shape.width } })
  const byWidth = at(width)
  if (side === undefined || !(byWidth.box.height > side)) return byWidth
  return at((byWidth.box.width * side) / byWidth.box.height)
}

function rotate(x: number, y: number, deg: number): [number, number] {
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r)
  const s = Math.sin(r)
  return [x * c - y * s, x * s + y * c]
}

export interface ArrangeHost {
  /** Every object on the canvas, back to front. */
  objects(): FabricObject[]
  /** The caption attached to an image, if any. */
  captionFor(image: FabricObject): FabricObject | undefined
  /** Wraps a text at `width` and sizes its proxy from its card. */
  setWrapWidth(text: FabricObject, width: number): void
  /** Sizes a text proxy from its card after its data changed. */
  syncCard(text: FabricObject): void
  /** Places an attached caption by its image again, as the editor places captions. */
  placeCaption(caption: FabricObject, image: FabricObject): void
  /** A text that is blank: not content unless it is being typed into. */
  isBlank(obj: FabricObject): boolean
  /** The text being typed into: its card belongs to the edit, so it is only moved (rule Y22). */
  isEdited(obj: FabricObject): boolean
  /**
   * The size a text card with the data `td` would be drawn at in an arranged frame (rules L5, D2), measured
   * off the board: nothing on it changes.
   */
  measureText(td: TextData): Size
}

/** One layout frame as it stands: its rectangle, settings and each card's place (rule L1). */
export interface Standing {
  frameId: string
  frame: LayoutFrame
  settings: LayoutSettings
  /** The cards in stored order, each with its place as drawn and, in masonry with every column showing, the column it remembers. */
  placed: Placed[]
  /** The frame's reach (rules Y13, M11). */
  reach: LayoutFrame
}

/**
 * Layout frames drawn as letting go would leave them, without storing anything (rules H3, D2, D6): how
 * the cards would differ from what they are. Built once for every preview: the side handles change a
 * card's span and column (H3, H4); a drag takes the dragged cards out of the frames they would leave and
 * holds their places open in the frame they would join (D2). Only `frames` are arranged; every other frame
 * is untouched.
 */
export interface LayoutPreview {
  /** The frames the preview draws. */
  frames: ReadonlySet<string>
  /**
   * Cards whose span or masonry column would change: the span they would have (absent: one column), and
   * the column when it changes (absent: the one they remember; null: none).
   */
  cards?: ReadonlyMap<string, { span?: 2; column?: number | null }>
  /**
   * The cards being dragged, with the captions that go with them: never moved or changed by the preview.
   * In a frame's `order` such a card holds its place open, sized as the frame would size it (Y21, E3)
   * without re-wrapping it (D4); in any other frame it is left out, and the frame closes up.
   */
  held?: ReadonlySet<string>
  /** Captions that letting go would take off their pictures (a caption dragged on its own). */
  detached?: ReadonlySet<string>
  /** Frames whose cards would be in this order (ids of cards anywhere on the board, held ones included). */
  order?: ReadonlyMap<string, readonly string[]>
}

const NO_IDS: ReadonlySet<string> = new Set()

/** Makes a text a tile of a Rows frame drawn at `scale` (rule R5). */
function setTileScale(text: FabricObject, scale: number) {
  setTile(text, true)
  text.set({ scaleX: scale, scaleY: scale })
  text.setCoords()
}

/**
 * A text's data as a frame it is held over would measure it (rule D2): a tile of a Rows frame with its scale
 * folded in, as it will be once it leaves (rule R6), any other text as it is.
 */
function measuredDataOf(text: FabricObject): TextData | undefined {
  const td = textDataOf(text)
  if (!td || !isTile(text)) return td
  const s = (Math.abs(text.scaleX) + Math.abs(text.scaleY)) / 2
  return Math.abs(s - 1) < 0.001 ? td : scaledText(td, s)
}

/** A piece as a preview would have it (rules H3, H4, Y44): the span and column the preview gives the card, if any. */
function previewPiece(piece: LayoutPiece, preview: LayoutPreview | undefined): LayoutPiece {
  const change = preview?.cards?.get(piece.id)
  if (!change) return piece
  const column = change.column === null ? undefined : (change.column ?? piece.column)
  const rest: LayoutPiece = { ...piece }
  delete rest.span
  delete rest.column
  return { ...rest, ...(change.span === 2 && { span: 2 as const }), ...(column !== undefined && { column }) }
}

/**
 * How a card's text is sized while it is fitted: `live` re-wraps and resizes the text on the board, as
 * arranging does; `measured` (a held card, rule D2) only measures what the text would be, leaving it as
 * it is drawn.
 */
type TextSizing = 'live' | 'measured'

/** Where one item goes: computed first, applied after, so a multi-selection can be dissolved in between. */
interface Plan {
  obj: FabricObject
  left: number
  top: number
  /** Images only: the scale both ways. */
  scale?: number
  /** Masonry with every column showing: the column the place reported. */
  column?: number
  caption?: FabricObject
  /** Rows (rule R4): the scale a text tile, or the caption of a picture, is drawn at. */
  tileScale?: number
}

export class FrameArranger {
  constructor(private readonly host: ArrangeHost) {}

  /** The frames this build arranges, back to front. */
  layoutFrames(): FabricObject[] {
    return this.host.objects().filter((o) => arrangedLayoutOf(o) !== undefined)
  }

  /** The arranged layout frame an item belongs to, if any. */
  layoutFrameOfItem(obj: FabricObject): FabricObject | undefined {
    const owner = ownerOf(obj)
    if (owner === undefined || isFrame(obj)) return undefined
    return this.layoutFrames().find((f) => idOf(f) === owner)
  }

  /**
   * A frame's cards in stored (stacking) order (rule Y3): what it owns, captions not counted (they go
   * with their image) and a blank text left out unless it is being typed into (a member whose words
   * were all deleted keeps its place until its edit ends). A new text is never a member before its first
   * edit ends (rule Y47).
   */
  members(frameId: string): FabricObject[] {
    return this.host.objects().filter((o) => !isFrame(o) && ownerOf(o) === frameId && !captionOf(o) && (this.host.isEdited(o) || !this.host.isBlank(o)))
  }

  /**
   * A card as the engine sees it (rules Y5, M3, M12, G3): its id, its `span`, the shape of its box as
   * drawn, the masonry column it remembers, and for a text card `flows`. In a Rows frame (`frameId`, by
   * default the card's own) the shape is its tile's, from what is stored for it (rule R3). The arrangement
   * and the drop check (rule E5) both take their pieces from here.
   */
  pieceOf(obj: FabricObject, frameId: string | undefined = ownerOf(obj)): LayoutPiece {
    const frame = frameId !== undefined && !isFrame(obj) ? this.layoutFrames().find((f) => idOf(f) === frameId) : undefined
    if (frame && arrangedLayoutOf(frame) === 'rows') return { id: idOf(obj) ?? '', aspect: tileAspect(this.rowsTile(obj, rowHeightOf(frameRowSizeOf(frame)), 'measured')) }
    const column = itemColumnOf(obj)
    const b = boxOf(obj)
    const h = b.bottom - b.top
    return {
      id: idOf(obj) ?? '',
      ...(spanOf(obj) === 2 && { span: 2 as const }),
      aspect: h > 0 ? (b.right - b.left) / h : 1,
      ...(column !== undefined && { column }),
      ...(!isImage(obj) && { flows: true as const }),
    }
  }

  /** A card's place as drawn: the item's box, with its caption's (rule Y21). */
  placeOf(obj: FabricObject): Box {
    const caption = isImage(obj) ? this.host.captionFor(obj) : undefined
    const box = boxOf(obj)
    return caption ? union(box, boxOf(caption)) : box
  }

  /** The frame as it stands now (rule L1): taken when a drag begins, and before something arrives. */
  standing(frame: FabricObject): Standing | null {
    const settings = layoutSettingsOf(frame)
    const rect = layoutFrameOf(frame)
    const frameId = idOf(frame)
    if (!settings || !rect || frameId === undefined) return null
    const remembers = showsAllColumns(rect, settings)
    const placed = this.members(frameId).map((o): Placed => {
      const b = this.placeOf(o)
      const column = itemColumnOf(o)
      return {
        id: idOf(o) ?? '',
        left: b.left,
        top: b.top,
        width: b.right - b.left,
        height: b.bottom - b.top,
        ...(remembers && column !== undefined && column < settings.columns && { column }),
      }
    })
    return { frameId, frame: rect, settings, placed, reach: reachOf(rect, placed) }
  }

  /** Every arranged frame as it stands, by id. */
  standingAll(): Map<string, Standing> {
    const out = new Map<string, Standing>()
    for (const f of this.layoutFrames()) {
      const s = this.standing(f)
      if (s) out.set(s.frameId, s)
    }
    return out
  }

  /**
   * Works out where every card of every arranged frame goes (rules Y5, Y20, Y21), wrapping texts to
   * their slots as it goes. The text being typed into is only moved (rule Y22). With `preview`, only its
   * frames, as letting go would leave them (rules H3, D2): a card left out gets no plan, and nor does the
   * place held open.
   */
  plan(preview?: LayoutPreview): Plan[] {
    const plans: Plan[] = []
    this.detached = preview?.detached ?? NO_IDS
    try {
      for (const frame of this.layoutFrames()) {
        if (preview && !preview.frames.has(idOf(frame) ?? '')) continue
        plans.push(...this.planFrame(frame, preview))
      }
    } finally {
      this.detached = NO_IDS
    }
    return plans
  }

  /** Captions a preview takes off their pictures (rule D2): planned as if they were not attached. */
  private detached: ReadonlySet<string> = NO_IDS

  private captionFor(image: FabricObject): FabricObject | undefined {
    const caption = this.host.captionFor(image)
    return caption && !this.detached.has(idOf(caption) ?? '') ? caption : undefined
  }

  private planFrame(frame: FabricObject, preview?: LayoutPreview): Plan[] {
    const settings = layoutSettingsOf(frame)
    const rect = layoutFrameOf(frame)
    const frameId = idOf(frame)
    if (!settings || !rect || frameId === undefined) return []
    // Rule R8: while a card of a Rows frame, or a caption of one of its pictures, is typed into, nothing in
    // the frame moves or changes size; the step that ends the edit arranges it.
    if (settings.layout === 'rows' && this.host.objects().some((o) => !isFrame(o) && ownerOf(o) === frameId && this.host.isEdited(o))) return []
    const held = preview?.held ?? NO_IDS
    const order = preview?.order?.get(frameId)
    let cards: FabricObject[]
    if (order) {
      const all = new Map(this.host.objects().map((o) => [idOf(o) ?? '', o]))
      cards = order.flatMap((id) => (all.has(id) && !isFrame(all.get(id)!) ? [all.get(id)!] : []))
    } else cards = this.members(frameId).filter((o) => !held.has(idOf(o) ?? ''))
    if (settings.layout === 'rows') return this.planRows(rect, settings, cards, held)
    const byId = new Map(cards.map((o) => [idOf(o) ?? '', o]))
    const pieces = cards.map((o) => previewPiece(this.pieceOf(o, frameId), preview))
    const placers = new Map<string, (place: Placed) => Plan>()
    const fit = (id: string, width: number, cell?: number): Size => {
      const obj = byId.get(id)
      if (!obj) return { width, height: width }
      // Rule D2: a held card's place is sized as the frame would size it, and nothing is put in it.
      const sizing: TextSizing = held.has(id) ? 'measured' : 'live'
      const { size, place } = isImage(obj) ? this.fitImage(obj, width, cell, sizing) : this.fitText(obj, width, this.host.isEdited(obj), sizing)
      if (sizing === 'live') placers.set(id, place)
      return size
    }
    const placed = arrange(rect, settings, pieces, fit)
    return placed.flatMap((p) => {
      const place = placers.get(p.id)
      if (!place) return []
      const plan = place(p)
      if (p.column !== undefined) plan.column = p.column
      return [plan]
    })
  }

  /**
   * Rules Y9, R3, R4: a Rows frame's cards as tiles of the shape what is stored for them gives (`rowsTile`),
   * placed by `arrange` from their aspects alone (it never calls `fit`), each tile then drawn at the one
   * factor its place gives it. A held card (rule D2) has its place held open and is not moved.
   */
  private planRows(rect: LayoutFrame, settings: LayoutSettings, cards: readonly FabricObject[], held: ReadonlySet<string>): Plan[] {
    const tiles = cards.map((o) => this.rowsTile(o, settings.rowHeight, held.has(idOf(o) ?? '') ? 'measured' : 'live'))
    const pieces = cards.map((o, i): LayoutPiece => ({ id: idOf(o) ?? '', aspect: tileAspect(tiles[i]!) }))
    const index = new Map(pieces.map((p, i) => [p.id, i]))
    const placed = arrange(rect, settings, pieces, () => ({ width: 0, height: 0 }))
    return placed.flatMap((p) => {
      const i = index.get(p.id)
      return i === undefined || held.has(p.id) ? [] : [this.placeTile(cards[i]!, tiles[i]!, p)]
    })
  }

  /**
   * Rule R3: a card's tile at `rowHeight`, from what is stored for it (M12), never from where the frame put
   * it. A picture: its cropped size, turned, with its caption (above or below, wrapped to the picture's width
   * at one row height: live, the caption on the board takes that wrap width; measured, it is only measured).
   * A text: its own wrap width and height, turned; it is never wrapped again here.
   */
  private rowsTile(obj: FabricObject, rowHeight: number, sizing: TextSizing): RowsTile {
    const angle = toRecord(obj)?.angle ?? 0
    const own = { width: obj.width, height: obj.height }
    if (!isImage(obj)) return textTile(own, angle)
    const caption = this.captionFor(obj)
    const td = caption ? textDataOf(caption) : undefined
    if (!caption || !td) return pictureTile(own, angle, rowHeight)
    const heightAt = (width: number): number => {
      const now = textDataOf(caption)
      if (now?.width === width) return caption.height
      if (sizing === 'live') {
        this.host.setWrapWidth(caption, width)
        return caption.height
      }
      return this.host.measureText({ ...td, width }).height
    }
    return pictureTile(own, angle, rowHeight, { side: captionSideOf(caption), fontSize: td.fontSize, width: td.width, heightAt })
  }

  /** Rule R4: where a card goes in its place, and the scale it is drawn at (a picture's and its caption's, or a text's). */
  private placeTile(obj: FabricObject, tile: RowsTile, place: Placed): Plan {
    const fit = fitTile(tile, place)
    const angle = toRecord(obj)?.angle ?? 0
    const factor = roundPositive(fit.factor, 5)
    const corner = (box: { x: number; y: number }, scale: number) => (isTurned(angle) ? cornerInBox(box, { width: obj.width * scale, height: obj.height * scale }, angle) : box)
    if (fit.picture) {
      const scale = roundPositive(fit.picture.scale, 5)
      const at = corner({ x: fit.picture.left, y: fit.picture.top }, scale)
      const caption = tile.caption ? this.captionFor(obj) : undefined
      return { obj, left: round(at.x), top: round(at.y), scale, ...(caption && { caption, tileScale: factor }) }
    }
    const at = corner({ x: place.left, y: place.top }, factor)
    return { obj, left: round(at.x), top: round(at.y), tileScale: factor }
  }

  /**
   * An image's place (rule Y21, M12): its shape from its picture and crop only, scaled to the slot's
   * width; turned, the box around it is (Y11). With a caption, the two take one place: above or below,
   * the caption is the image's width and they share the slot's width; beside it, picture and caption
   * are narrowed (or widened) by the same share, so the picture's box, the gap and the caption's width
   * are the slot's width, and the caption wraps to its new width at its own letter size, starting level
   * with the picture's top. A caption's snapped place is not used here (rule Y49).
   *
   * In a grid `cell` is the cell's side (rules G5, E3, E4): the picture is fitted inside the slot's
   * width and the side, whichever stops it first, and its caption above or below is the picture's
   * width and adds its height. Beside it, when sharing the slot leaves the picture taller than the
   * side, the picture is brought down to the side and the caption takes the rest of the slot's width.
   * The size given is the box of picture and caption together.
   */
  private fitImage(obj: FabricObject, width: number, cell: number | undefined, sizing: TextSizing): { size: Size; place: (p: Placed) => Plan } {
    const rec = toRecord(obj)
    const angle = rec?.angle ?? 0
    const shape = { width: obj.width, height: obj.height }
    const caption = this.captionFor(obj)
    const side = caption ? captionSideOf(caption) : undefined
    const beside = side === 'left' || side === 'right'
    // A Rows caption held over this layout is measured at its folded width and letter size (R6, R9).
    const folded = caption && sizing === 'measured' && isTile(caption)
    const capRec = caption && (folded ? measuredDataOf(caption) : textDataOf(caption))
    const gap = capRec ? captionGap(capRec.fontSize) : 0
    const turned = isTurned(angle)
    let slot = width
    let capSize: Size | undefined
    if (caption && beside && capRec) {
      // The share comes from the pair as it is drawn now; the caption's new width is rounded as stored
      // and the picture takes exactly the rest, so arranging the pair again finds the same share (Y14).
      const picture = rec?.type === 'image' ? turnedWidth({ width: shape.width * rec.scaleX, height: shape.height * rec.scaleY }, angle) : 0
      const room = Math.max(0, width - gap)
      const raw = picture + capRec.width > 0 ? room / (picture + capRec.width) : 1
      // A pair that already fills the slot (the picture's scale is rounded as stored) keeps its caption's width.
      const share = Math.abs(raw - 1) < 1e-3 ? 1 : raw
      let capWidth = Math.min(room, roundPositive(capRec.width * share))
      if (cell !== undefined) {
        // Rule E4: `limit` is the width at which the picture is exactly the cell's side tall. When sharing
        // leaves the picture wider (so taller than the side), the caption takes the rest of the slot and
        // the picture is brought down to the side below. Arranged again, the share is 1 and the caption
        // keeps the width rounded here, whichever way it was rounded, so nothing changes (Y14).
        const atSlot = fitPicture(shape, angle, Math.max(1, room - capWidth))
        const limit = atSlot.box.height > 0 ? (atSlot.box.width * cell) / atSlot.box.height : Infinity
        if (room - capWidth > limit) capWidth = Math.max(1, roundPositive(room - limit))
      }
      capSize = this.wrapText(caption, capWidth, sizing)
      slot = Math.max(1, room - capWidth)
    }
    const fitted = fitPicture(shape, angle, slot, cell)
    const scale = roundPositive(fitted.scale, 5)
    let capHeight = 0
    if (caption) {
      // Rule Y49: above or below, the caption is the picture's width and lines up with it, wherever it was snapped.
      if (!beside) capSize = this.wrapText(caption, roundPositive(fitted.box.width), sizing)
      capHeight = (capSize?.height ?? caption.height) * (folded ? 1 : Math.abs(caption.scaleY))
    }
    const height = !caption ? fitted.box.height : beside ? Math.max(fitted.box.height, capHeight) : fitted.box.height + gap + capHeight
    const place = (p: Placed): Plan => {
      const boxLeft = p.left + (caption && side === 'left' ? p.width - fitted.box.width : 0)
      const boxTop = p.top + (caption && side === 'top' ? capHeight + gap : 0)
      let left = boxLeft
      let top = boxTop
      if (turned) {
        const cx = boxLeft + fitted.box.width / 2
        const cy = boxTop + fitted.box.height / 2
        const [ox, oy] = rotate((shape.width * scale) / 2, (shape.height * scale) / 2, angle)
        left = cx - ox
        top = cy - oy
      }
      return { obj, left: round(left), top: round(top), scale, ...(caption && { caption }) }
    }
    // Beside its caption the pair is the slot's width; otherwise the place is as wide as the picture
    // (in a grid a picture narrower than its cell is centred in it; the other layouts read the height only).
    return { size: { width: beside ? width : fitted.box.width, height }, place }
  }

  /**
   * A text's place (rule Y21, F2): wrapped to the slot's width at its own letter size, as tall as its
   * card is drawn (a fixed height stays). Turned, it keeps its shape and is scaled until the box around
   * it is the slot's width (Y11). The text being typed into is only moved.
   */
  private fitText(obj: FabricObject, width: number, typing: boolean, sizing: TextSizing): { size: Size; place: (p: Placed) => Plan } {
    const rec = toRecord(obj)
    const angle = rec?.angle ?? 0
    const turned = isTurned(angle)
    let size: Size = { width: obj.width, height: obj.height }
    if (!typing) {
      const td = sizing === 'measured' ? measuredDataOf(obj) : textDataOf(obj)
      if (td && !turned) size = this.wrapText(obj, roundPositive(width), sizing) ?? size
      else if (td && turned) size = this.fitTurnedText(obj, td, angle, width, sizing)
    }
    const w = size.width
    const h = size.height
    const r = (angle * Math.PI) / 180
    const bh = turned ? w * Math.abs(Math.sin(r)) + h * Math.abs(Math.cos(r)) : h
    const bw = turned ? w * Math.abs(Math.cos(r)) + h * Math.abs(Math.sin(r)) : w
    const place = (p: Placed): Plan => {
      if (!turned) return { obj, left: round(p.left), top: round(p.top) }
      const cx = p.left + bw / 2
      const cy = p.top + bh / 2
      const [ox, oy] = rotate(w / 2, h / 2, angle)
      return { obj, left: round(cx - ox), top: round(cy - oy) }
    }
    return { size: { width, height: bh }, place }
  }

  /**
   * Rule Y11 for a turned text: its letters, width and heights are resized together until the box
   * around the card, as it is drawn, is the slot's width (within the band of `fitsTurned`). Each try
   * starts from what is stored for the card (`td`) and the slot alone, never from an earlier try, so the
   * outcome depends on nothing else and arranging it again keeps it (Y14). When no try lands in the
   * band (a line that breaks one way at one size and the other way at the next), the card keeps the
   * size it has.
   */
  private fitTurnedText(obj: FabricObject, td: TextData, angle: number, slot: number, sizing: TextSizing): Size {
    const live = sizing === 'live'
    let size: Size = live ? { width: obj.width, height: obj.height } : this.host.measureText(td)
    const drawn = () => turnedWidth(size, angle)
    if (!(slot > 0) || fitsTurned(drawn(), slot)) return size
    let scale = 1
    for (let i = 0; i < TURNED_FIT_TRIES; i++) {
      const now = drawn()
      if (!(now > 0)) break
      scale *= slot / now
      if (!Number.isFinite(scale) || scale <= 0) break
      size = this.resizeText(obj, scaledText(td, scale), sizing)
      if (fitsTurned(drawn(), slot)) return size
    }
    return this.resizeText(obj, td, sizing)
  }

  /**
   * A text wrapped at `width` at its own letter size: live, the text on the board is re-wrapped (when its
   * width differs) and its size read back; measured, the size it would be, the text left as it is.
   * Undefined for something that is not a text.
   */
  private wrapText(text: FabricObject, width: number, sizing: TextSizing): Size | undefined {
    const td = sizing === 'measured' ? measuredDataOf(text) : textDataOf(text)
    if (!td) return undefined
    if (sizing === 'measured') return this.host.measureText({ ...td, width })
    if (td.width !== width) this.host.setWrapWidth(text, width)
    return { width: text.width, height: text.height }
  }

  /** A text given the data `td`: live, on the board; measured, only measured. The size it then has. */
  private resizeText(text: FabricObject, td: TextData, sizing: TextSizing): Size {
    if (sizing === 'measured') return this.host.measureText(td)
    setTextData(text, td)
    this.host.syncCard(text)
    return { width: text.width, height: text.height }
  }

  /** Whether applying `plan` would move, re-scale or re-column anything. */
  changes(plan: Plan): boolean {
    const rec = toRecord(plan.obj)
    if (!rec) return false
    if (rec.left !== plan.left || rec.top !== plan.top) return true
    if (plan.scale !== undefined && rec.type === 'image' && (rec.scaleX !== plan.scale || rec.scaleY !== plan.scale)) return true
    if (plan.tileScale !== undefined) {
      const tile = plan.caption ?? plan.obj
      const tileRec = plan.caption ? toRecord(plan.caption) : rec
      if (tileRec?.type === 'text' && (!isTile(tile) || tileRec.scale !== plan.tileScale)) return true
    }
    return plan.column !== undefined && itemColumnOf(plan.obj) !== plan.column
  }

  /**
   * Puts each item where its plan says. No item may be inside a multi-selection (its left and top are then
   * relative). A preview (`remember` false) stores no column: what each item remembers stays as it is.
   */
  apply(plans: readonly Plan[], remember = true) {
    for (const p of plans) {
      if (p.scale !== undefined) p.obj.set({ scaleX: p.scale, scaleY: p.scale })
      // Rule R5: a text tile is drawn at its scale, which its proxy carries and its record stores.
      if (p.tileScale !== undefined && !p.caption) setTileScale(p.obj, p.tileScale)
      p.obj.set({ left: p.left, top: p.top })
      p.obj.setCoords()
      if (remember && p.column !== undefined && itemColumnOf(p.obj) !== p.column) setItemLayout(p.obj, { column: p.column })
    }
    for (const p of plans) {
      if (!p.caption) continue
      if (p.tileScale !== undefined) setTileScale(p.caption, p.tileScale)
      this.host.placeCaption(p.caption, p.obj)
    }
  }
}
