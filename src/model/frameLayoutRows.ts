import { captionGap } from './captions.ts'
import { roundPositive } from './doc.ts'
import type { CaptionSide } from './types.ts'
import type { Point, Size } from './viewport.ts'

// The tiles of a Rows frame (docs/agent-canvas-slice-8-plan.md, rules R3 and R4; spec F5, F6). Pure: no
// editor, DOM, Fabric or storage. `arrange` places a Rows frame's pieces from their aspects alone (Y9);
// these functions say what a tile's shape is, from what is stored for its card (M12), and what a place
// the arrangement gives means for the card: one factor for the picture, its caption, its gap, or the text.
// The editor (`src/editor/frameArrange.ts`) uses them; so can anything that places cards in a Rows frame
// without the editor, such as a proposed placement.

/** The box around `size` turned by `angle` degrees about any point. */
export function turnedBox(size: Size, angle: number): Size {
  const r = (angle * Math.PI) / 180
  const cos = Math.abs(Math.cos(r))
  const sin = Math.abs(Math.sin(r))
  return { width: size.width * cos + size.height * sin, height: size.width * sin + size.height * cos }
}

/**
 * The top-left corner (as an item stores its `left` and `top`, before turning) of a `size` turned by
 * `angle` whose upright box has its top-left at `box`.
 */
export function cornerInBox(box: Point, size: Size, angle: number): Point {
  const turned = turnedBox(size, angle)
  const r = (angle * Math.PI) / 180
  const hx = size.width / 2
  const hy = size.height / 2
  const ox = hx * Math.cos(r) - hy * Math.sin(r)
  const oy = hx * Math.sin(r) + hy * Math.cos(r)
  return { x: box.x + turned.width / 2 - ox, y: box.y + turned.height / 2 - oy }
}

/** A caption as a tile reads it (rule R3): its side, its own letter size and wrap width, and how tall it is at a width. */
export interface RowsCaption {
  /** Absent: under the picture. */
  side: CaptionSide | undefined
  /** Its own letter size, which sets the gap (`captionGap`). */
  fontSize: number
  /** Its own wrap width, which it keeps beside its picture. */
  width: number
  /** Its own height wrapped at `width` (its fixed height when it has one), at its own letter size. */
  heightAt(width: number): number
}

/** A tile at factor 1, its own shape (rule R3): what the arrangement scales to its place. */
export interface RowsTile {
  width: number
  height: number
  /**
   * A picture: the box around it, where that box sits in the tile, and the picture's scale, all at
   * factor 1, where the picture's box is one row height tall.
   */
  picture?: { box: Size; at: Point; scale: number }
  /** A caption: the wrap width it stores, its own height at that width, and where it sits in the tile. */
  caption?: { width: number; height: number; at: Point; gap: number }
}

const positive = (n: number, fallback: number) => (Number.isFinite(n) && n > 0 ? n : fallback)

/**
 * Rule R3 for a picture, with its caption: the picture (`shape`, its cropped size at scale 1, turned by
 * `angle`) drawn so that the box around it is `rowHeight` tall. A caption above or below is wrapped to
 * that box's width, rounded as a width is stored, at its own letter size, and the pair is that wide and as
 * tall as box, gap and caption; beside it, the caption keeps its own width, level with the box's top, and
 * the pair is as wide as box, gap and caption and as tall as the taller.
 */
export function pictureTile(shape: Size, angle: number, rowHeight: number, caption?: RowsCaption): RowsTile {
  const turned = turnedBox({ width: positive(shape.width, 1), height: positive(shape.height, 1) }, angle)
  const scale = positive(rowHeight, 1) / positive(turned.height, 1)
  const box = { width: turned.width * scale, height: turned.height * scale }
  if (!caption) return { width: box.width, height: box.height, picture: { box, at: { x: 0, y: 0 }, scale } }
  const gap = captionGap(caption.fontSize)
  if (caption.side === 'left' || caption.side === 'right') {
    const width = positive(caption.width, 1)
    const height = positive(caption.heightAt(width), 1)
    const left = caption.side === 'left'
    return {
      width: box.width + gap + width,
      height: Math.max(box.height, height),
      picture: { box, at: { x: left ? width + gap : 0, y: 0 }, scale },
      caption: { width, height, at: { x: left ? 0 : box.width + gap, y: 0 }, gap },
    }
  }
  const width = roundPositive(box.width)
  const height = positive(caption.heightAt(width), 1)
  const top = caption.side === 'top'
  return {
    width: box.width,
    height: box.height + gap + height,
    picture: { box, at: { x: 0, y: top ? height + gap : 0 }, scale },
    caption: { width, height, at: { x: 0, y: top ? 0 : box.height + gap }, gap },
  }
}

/** Rule R3 for a text: its own wrap width and height (paper included), turned by `angle`: the box around it. */
export function textTile(own: Size, angle: number): RowsTile {
  return turnedBox({ width: positive(own.width, 1), height: positive(own.height, 1) }, angle)
}

/** A tile's aspect, width over height, as the arrangement takes it (rule Y9). */
export const tileAspect = (tile: RowsTile): number => tile.width / positive(tile.height, 1)

/** What a place gives a tile (rule R4), in board units. */
export interface TileFit {
  /** How many times its own size the tile is drawn: the place's width over the tile's. */
  factor: number
  /** The picture's upright box and its scale. */
  picture?: { left: number; top: number; width: number; height: number; scale: number }
  /** The caption's top-left (it is never turned); its scale is `factor`. */
  caption?: Point
}

/**
 * Rule R4: the tile drawn `factor` times its own size, the place's width over the tile's, so that it fills
 * the place (the arrangement gives a place of the tile's own shape). A picture and its caption, and the gap
 * between them, are scaled by that one factor and keep their side; a text is drawn at it.
 */
export function fitTile(tile: RowsTile, place: { left: number; top: number; width: number }): TileFit {
  const factor = place.width / positive(tile.width, 1)
  const at = (p: Point): Point => ({ x: place.left + p.x * factor, y: place.top + p.y * factor })
  const fit: TileFit = { factor }
  if (tile.picture) {
    const corner = at(tile.picture.at)
    fit.picture = { left: corner.x, top: corner.y, width: tile.picture.box.width * factor, height: tile.picture.box.height * factor, scale: tile.picture.scale * factor }
  }
  if (tile.caption) fit.caption = at(tile.caption.at)
  return fit
}
