import { embeddedFonts } from './importedFonts.ts'
import { clampCrop } from '../model/crop.ts'
import { textScaleOf } from '../model/doc.ts'
import { isBlankTextDoc } from '../model/textDoc.ts'
import type { BlockNode, FrameRecord, ImageRecord, ObjectRecord, Scene, TextRecord, VideoRecord } from '../model/types.ts'
import { DEFAULT_BOARD_STYLE, type BoardStyle } from '../model/appearance.ts'
import { wireCurve } from '../model/wires.ts'
import { drawFrameWires } from './wireLayer.ts'
import type { Rect, Size } from '../model/viewport.ts'
import { videoSize } from './videoMedia.ts'
import { FRAME_FILL } from './objects.ts'
import { DomCardMeasurer, effectiveCardWidth, inArrangedFrame, paperWidth, renderCardBody } from './sceneLayer.ts'
import { arrangedLayout } from './frameArrange.ts'
import { innerText, paperPad } from '../model/paper.ts'
import type { PaperPad } from '../model/paper.ts'
import type { CardMeasurer } from './sceneLayer.ts'

/**
 * A frame's composition drawn into a bitmap, from the same DOM the scene layer shows (plan
 * Section 10): frame paper, then every object in `objects[]` order, images drawn directly
 * (with their crop) and text cards rasterized through an SVG `<foreignObject>`. The frame tour's
 * previews use it (`Editor.startFrameTour`), and so do the pictures of frames saved after each save
 * (`previewCapture.ts`, rule L7) and of any region with its item labels (`renderSceneRegionToCanvas`, L5 and L6).
 *
 * Right in Chromium and in WebKit (Safari), which scale a card's SVG differently (`scalesPositionedText`).
 * A browser that refuses to decode the SVG, or taints the canvas with it, makes
 * `renderFrameToCanvas` reject (or `toDataURL` throw a `SecurityError`): callers fall back, they never get a canvas with the text silently missing.
 */

/**
 * The `.yuriful-prose` rules of `src/styles.css` (between `prose:start` and `prose:end`),
 * inlined into each card's SVG, which cannot see the page's stylesheets. A test keeps the two
 * identical.
 */
export const PROSE_CSS = `
.yuriful-prose {
  position: relative;
  display: flow-root;
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-style: normal;
  font-weight: 400;
  line-height: 1.4125;
  letter-spacing: normal;
  word-spacing: normal;
  text-align: left;
  text-indent: 0;
  text-transform: none;
  color: #1d2230;
  white-space: pre-wrap;
  overflow-wrap: normal;
  word-break: normal;
  font-variant-ligatures: none;
  font-feature-settings: "liga" 0;
  outline: none;
}
.yuriful-prose.is-drawn {
  /* a drawn box keeps its trailing spaces in the line (they must fit), and splits an overlong word */
  white-space: break-spaces;
  overflow-wrap: anywhere;
}
.yuriful-prose.is-fixed {
  /* a fixed height: the text is clipped to the box, from the top (the page scrolls it, see .scene-text-body) */
  overflow: hidden;
}
.yuriful-prose.is-center {
  text-align: center;
}
.yuriful-prose.is-right {
  text-align: right;
}
/* Lines at any depth (in a list item or a quote too) are laid out alike: every length below is in
   em of the box's base size, so a corner scale scales the blocks with the text */
.yuriful-prose p,
.yuriful-prose h1,
.yuriful-prose h2,
.yuriful-prose h3 {
  position: relative;
  margin: 0;
  padding: 0;
}
.yuriful-prose p {
  font-size: 1em;
  top: var(--yp-shift-0, 0px);
}
.yuriful-prose h1 {
  font-size: 2em;
  font-weight: 700;
  top: var(--yp-shift-1, 0px);
}
.yuriful-prose h2 {
  font-size: 1.5em;
  font-weight: 700;
  top: var(--yp-shift-2, 0px);
}
.yuriful-prose h3 {
  font-size: 1.25em;
  font-weight: 700;
  top: var(--yp-shift-3, 0px);
}
/* Lists: each level moves its items in by one gutter (LIST_INDENT_EM), where the marker sits.
   Markers are a little lighter than the words, so the words lead */
.yuriful-prose ul,
.yuriful-prose ol {
  margin: 0;
  padding: 0 0 0 1.5em;
  list-style: none;
}
.yuriful-prose li {
  position: relative;
  margin: 0;
  padding: 0;
}
.yuriful-prose ol {
  counter-reset: yp-item;
}
.yuriful-prose ol > li {
  counter-increment: yp-item;
}
/* A bullet is a dot on the first line, centred on its lower-case letters (the baseline is 0.879em
   below the line's top); a list inside a list has rings, and a third level small squares */
.yuriful-prose ul:not(.yp-tasks) > li::before {
  content: "";
  position: absolute;
  left: -0.95em;
  top: 0.47em;
  width: 0.3em;
  height: 0.3em;
  border-radius: 50%;
  background: color-mix(in srgb, currentColor 62%, transparent);
}
.yuriful-prose ul:not(.yp-tasks) ul:not(.yp-tasks) > li::before {
  background: transparent;
  box-shadow: inset 0 0 0 0.075em color-mix(in srgb, currentColor 62%, transparent);
}
.yuriful-prose ul:not(.yp-tasks) ul:not(.yp-tasks) ul:not(.yp-tasks) > li::before {
  left: -0.92em;
  top: 0.5em;
  width: 0.24em;
  height: 0.24em;
  border-radius: 0.03em;
  background: color-mix(in srgb, currentColor 62%, transparent);
  box-shadow: none;
}
/* A number sits in the gutter, ending a little before the words, on the first line's baseline */
.yuriful-prose ol > li::before {
  content: counter(yp-item) ".";
  position: absolute;
  right: 100%;
  top: var(--yp-shift-0, 0px);
  margin-right: 0.35em;
  font-size: 1em;
  font-style: normal;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: color-mix(in srgb, currentColor 62%, transparent);
}
/* A checkbox: a rounded square in the gutter; ticked, it holds a tick and its words step back */
.yuriful-prose .yp-check {
  position: absolute;
  left: -1.35em;
  top: 0.14em;
  box-sizing: border-box;
  width: 0.9em;
  height: 0.9em;
  border: 0.085em solid color-mix(in srgb, currentColor 62%, transparent);
  border-radius: 0.2em;
  user-select: none;
}
.yuriful-prose .yp-task[data-checked="true"] > .yp-check {
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.yuriful-prose .yp-task[data-checked="true"] > .yp-check::after {
  content: "";
  position: absolute;
  left: 0.235em;
  top: 0.07em;
  box-sizing: border-box;
  width: 0.27em;
  height: 0.47em;
  border: solid currentColor;
  border-width: 0 0.1em 0.1em 0;
  transform: rotate(45deg);
}
.yuriful-prose .yp-task[data-checked="true"] > .yp-task-body {
  opacity: 0.55;
}
/* A quote: a quiet rule, its lines moved in by QUOTE_INDENT_EM; a little room above and below.
   Its own formatting context keeps the trim of a last line (below) inside its rule */
.yuriful-prose blockquote {
  display: flow-root;
  margin: 0.4em 0;
  padding: 0 0 0 0.875em;
  border-left: 0.125em solid color-mix(in srgb, currentColor 28%, transparent);
}
/* A code block: a soft tinted panel, padded by CODE_PAD_X_EM at the sides; its lines wrap anywhere,
   in every box. The panel keeps the box font as its line strut and the code itself is monospace,
   as a font mark is, so its lines sit where a paragraph's do */
.yuriful-prose pre {
  position: relative;
  top: var(--yp-shift-0, 0px);
  margin: 0.4em 0;
  padding: 0.5em 0.75em;
  border-radius: 0.3em;
  background: color-mix(in srgb, currentColor 7%, transparent);
  font: inherit;
  white-space: inherit;
  overflow-wrap: anywhere;
}
.yuriful-prose :is(blockquote, pre):first-child {
  margin-top: 0;
}
.yuriful-prose :is(blockquote, pre):last-child {
  margin-bottom: 0;
}
/* Inline code: monospace on a tint that reaches a little past the letters without moving them */
.yuriful-prose code {
  font-family: Consolas, "Cascadia Mono", Menlo, Monaco, "Courier New", monospace;
  line-height: 0;
  border-radius: 0.2em;
  background: color-mix(in srgb, currentColor 9%, transparent);
  box-shadow: 0 0 0 0.12em color-mix(in srgb, currentColor 9%, transparent);
}
.yuriful-prose pre > code {
  border-radius: 0;
  background: none;
  box-shadow: none;
}
/* A divider takes one line, a quiet rule across its middle */
.yuriful-prose hr {
  position: relative;
  height: 1.4125em;
  margin: 0;
  border: 0;
  overflow: visible;
  color: inherit;
}
.yuriful-prose hr::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: calc(50% - 0.035em);
  border-top: 0.07em solid color-mix(in srgb, currentColor 32%, transparent);
}
.yuriful-prose > :last-child {
  margin-bottom: -0.2825em;
}
/* A text that ends with a quote trims the quote's last line instead, so its rule ends with the box;
   one that ends with a code block keeps the panel's padding whole */
.yuriful-prose > blockquote:last-child > :last-child {
  margin-bottom: -0.2825em;
}
.yuriful-prose strong {
  font-weight: 700;
}
.yuriful-prose em {
  font-style: italic;
}
/* Both decorations as Fabric draws them: underlines placed from the baseline (the same for every
   font), --yp-deco thick; a strikethrough is an underline 0.28167 font sizes above the baseline */
.yuriful-prose u,
.yuriful-prose s {
  text-decoration-line: underline;
  text-decoration-thickness: var(--yp-deco, 0.0667em);
  text-decoration-skip-ink: none;
}
.yuriful-prose u {
  text-underline-offset: 0.1em;
}
.yuriful-prose s {
  text-underline-offset: calc(-0.28167em - var(--yp-deco, 0.0667em) / 2);
}
.yuriful-prose span[data-font] {
  line-height: 0;
}
/* A link to a frame: a thin underline in the accent colour (ACCENT), drawn without changing the
   layout; words also underlined show only the link's line */
.yuriful-prose .yp-link {
  text-decoration-line: underline;
  text-decoration-color: #6c7bf2;
  text-decoration-thickness: max(1px, 0.05em);
  text-decoration-skip-ink: none;
  text-underline-offset: 0.1em;
}
.yuriful-prose .yp-link u {
  text-decoration-line: none;
}
/* A web link: subtle accent underline while keeping ink readable on light and dark paper */
.yuriful-prose .yp-weblink {
  color: inherit;
  text-decoration-line: underline;
  text-decoration-color: color-mix(in srgb, #6c7bf2 75%, currentColor);
  text-decoration-thickness: max(1px, 0.05em);
  text-decoration-skip-ink: none;
  text-underline-offset: 0.1em;
  cursor: pointer;
}
.yuriful-prose .yp-weblink u {
  text-decoration-line: none;
}
/* Raw Markdown blocks (H4-H6, tables, frontmatter, footnotes) and HTML comments: plain monospace, no code-block panel */
.yuriful-prose pre.yp-raw,
.yuriful-prose pre.yp-comment {
  margin: 0;
  padding: 0;
  border-radius: 0;
  background: none;
  font-family: Consolas, "Cascadia Mono", Menlo, Monaco, "Courier New", monospace;
}
.yuriful-prose pre.yp-comment {
  opacity: 0.5;
}
/* A standalone vault image in a note card: fits the card's width, never cropped or stretched */
.yuriful-prose .yp-note-image {
  position: relative;
  margin: 0.4em 0;
}
.yuriful-prose .yp-note-image:first-child {
  margin-top: 0;
}
.yuriful-prose .yp-note-image:last-child {
  margin-bottom: 0;
}
.yuriful-prose .yp-note-image img {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 0.2em;
}
.yuriful-prose .yp-nowrap {
  white-space: nowrap;
}
/* A tab is drawn as a space of the font it sits in, as on the canvas: the tab itself takes no
   room, and a space before it (generated) wraps, hangs and fits as any space does */
.yuriful-prose .yp-tab {
  tab-size: 0;
}
.yuriful-prose .yp-tab::before {
  content: " ";
}
/* The first piece of a word wider than its drawn box: a line of its own, as on the canvas */
.yuriful-prose .yp-cut {
  display: inline-block;
  width: 100%;
}
.yuriful-prose[data-font="sans"],
.yuriful-prose [data-font="sans"] {
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}
.yuriful-prose[data-font="serif"],
.yuriful-prose [data-font="serif"] {
  font-family: Georgia, Cambria, "Times New Roman", Times, serif;
}
.yuriful-prose[data-font="mono"],
.yuriful-prose [data-font="mono"] {
  font-family: Consolas, "Cascadia Mono", Menlo, Monaco, "Courier New", monospace;
}
.yuriful-prose[data-font="hand"],
.yuriful-prose [data-font="hand"] {
  font-family: "Segoe Print", "Bradley Hand", "Comic Sans MS", "Chalkboard SE", cursive;
}
.yuriful-prose[data-font="display"],
.yuriful-prose [data-font="display"] {
  font-family: Impact, Haettenschweiler, "Arial Black", "Franklin Gothic Bold", sans-serif;
}
`

const SVG_NS = 'http://www.w3.org/2000/svg'
const XHTML_NS = 'http://www.w3.org/1999/xhtml'

/** The pixel size of a frame's bitmap: at most 2 pixels per scene unit and 1600 pixels on the longer side (the frame preview's rule today). */
export function frameBitmapSize(frame: Pick<FrameRecord, 'width' | 'height'>, maxSide = 1600, maxScale = 2): Size {
  const scale = Math.min(maxScale, maxSide / Math.max(frame.width, frame.height))
  return { width: Math.max(1, Math.round(frame.width * scale)), height: Math.max(1, Math.round(frame.height * scale)) }
}

/** Room around a card's box for ink drawn outside it (tall glyphs, italics, an overlong word): the canvas never clips text to its box. */
export const cardBleed = (rec: Pick<TextRecord, 'fontSize'>): number => Math.ceil(rec.fontSize * 2)

/**
 * A bound, from the record alone, on how far a card's list numbers can reach left of its box: each
 * numbered list's last number, its digits and the full stop at most 0.7 of the font size each (no
 * font has wider figures), less nothing for the gutter. Used to decide, before laying a card out,
 * whether its ink can reach a frame (`numberOverhang` measures it once laid out).
 */
export function numberReach(rec: Pick<TextRecord, 'fontSize' | 'blocks'>): number {
  let digits = 0
  const walk = (blocks: readonly BlockNode[]) => {
    for (const b of blocks) {
      if (b.type === 'orderedList') digits = Math.max(digits, String((b.start ?? 1) + b.items.length - 1).length)
      if (b.type === 'blockquote') walk(b.blocks)
      if (b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList') for (const i of b.items) walk(i.blocks)
    }
  }
  walk(rec.blocks ?? [])
  return digits === 0 ? 0 : Math.ceil(rec.fontSize * 0.7 * (digits + 1))
}

/**
 * How far, in scene units, the numbers of a card's numbered lists reach left of its box (0 when none
 * does): a number sits in its item's gutter, ending a little before the words, and a long one (`100.`,
 * `123456789.`) runs out past the box's left edge, where the board shows it too. Measured on the laid
 * out card: each list's longest number, as its marker draws it, set where the marker sits.
 */
export function numberOverhang(body: HTMLElement): number {
  const doc = body.ownerDocument
  const left = body.getBoundingClientRect().left
  let reach = 0
  for (const ol of Array.from(body.querySelectorAll('ol'))) {
    const li = ol.querySelector(':scope > li')
    if (!li) continue
    const start = Number(ol.getAttribute('start') ?? '1') || 1
    const probe = doc.createElement('span')
    // The marker's own style (`.yuriful-prose ol > li::before`): its number, at its size and spacing.
    probe.style.cssText = 'position:absolute;right:100%;top:0;margin-right:0.35em;font-size:1em;font-style:normal;font-weight:400;font-variant-numeric:tabular-nums;white-space:nowrap;visibility:hidden'
    probe.textContent = `${start + ol.children.length - 1}.`
    li.append(probe)
    reach = Math.max(reach, left - probe.getBoundingClientRect().left)
    probe.remove()
  }
  return Math.max(0, reach)
}

/**
 * Characters XML 1.0 cannot hold (controls other than tab, line feed and carriage return; U+FFFE,
 * U+FFFF) and lone surrogates, which would make a card's SVG fail to decode (or its data URL
 * fail to encode). The bitmap shows U+FFFD in their place; the record is never changed.
 */
export function xmlSafe(text: string): string {
  let out = ''
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    const control = c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d
    const high = c >= 0xd800 && c <= 0xdbff
    const low = c >= 0xdc00 && c <= 0xdfff
    const next = text.charCodeAt(i + 1)
    if (high && next >= 0xdc00 && next <= 0xdfff) {
      i++ // a whole surrogate pair
      continue
    }
    if (control || high || low || c === 0xfffe || c === 0xffff) {
      out += `${text.slice(from, i)}\uFFFD`
      from = i + 1
    }
  }
  return from === 0 ? text : out + text.slice(from)
}

/**
 * A text card's body (laid out by `renderCardBody`) as a self-contained SVG document: the
 * body's XHTML serialized with `XMLSerializer` (an `innerHTML` string is not well-formed XML:
 * a lone `<br>` fails to decode, Spike 0 S5) under the inlined prose rules, with `bleed` scene
 * units of room on every side. `size` is the card's box in scene units; the SVG is `scale`
 * times larger in pixels, so its text is rasterized at the bitmap's resolution. Characters XML
 * cannot hold are shown as U+FFFD (`xmlSafe`).
 */
/** How a paper card is drawn in a bitmap: its padding and the sheet's look (`paperLook`). */
export interface PaperSheet {
  pad: PaperPad
  fill: string
  edge: string
  shadow: string
  radius: string
}

/** Room (scene units) a paper card's shadow needs past its sheet (`--paper-shadow` stays within it). */
export const PAPER_BLEED = 16

/**
 * The sheet's look as the page's stylesheet has it (`--paper-*` on the root), so the bitmap draws the
 * same paper as the board: a caption background fills it instead of the paper's colour, and white ink
 * gets the dark sheet. Fallbacks only where the stylesheet is not loaded.
 */
export function paperLook(rec: Pick<TextRecord, 'fontSize' | 'surface' | 'captionBackground' | 'color'>, doc: Document = document): PaperSheet | undefined {
  if (rec.surface !== 'card') return undefined
  const root = doc.defaultView?.getComputedStyle(doc.documentElement)
  const v = (name: string, fallback: string) => root?.getPropertyValue(name).trim() || fallback
  const fill = rec.captionBackground || (rec.color === '#ffffff' ? v('--paper-fill-dark', '#2b2f38') : v('--paper-fill', '#fffdf8'))
  return { pad: paperPad(rec), fill, edge: v('--paper-edge', 'none'), shadow: v('--paper-shadow', 'none'), radius: v('--paper-radius', '0') }
}

export function cardSvg(body: HTMLElement, size: Size, bleed: number, scale = 1, paper?: PaperSheet): string {
  const doc = body.ownerDocument
  const w = size.width + 2 * bleed
  const h = size.height + 2 * bleed
  const root = doc.createElementNS(XHTML_NS, 'div')
  root.setAttribute('style', `margin:0;padding:${bleed}px;box-sizing:border-box;width:${w}px;height:${h}px`)
  const style = doc.createElementNS(XHTML_NS, 'style')
  style.textContent = PROSE_CSS + embeddedFonts(body)
  const card = body.cloneNode(true) as HTMLElement
  card.style.width = `${size.width - 2 * (paper?.pad.x ?? 0)}px`
  const walker = doc.createTreeWalker(card, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text
    const safe = xmlSafe(t.data)
    if (safe !== t.data) t.data = safe
  }
  if (paper) {
    // The sheet round the words, as on the board: its fill (or a caption background) is the sheet's.
    card.style.backgroundColor = ''
    const sheet = doc.createElementNS(XHTML_NS, 'div')
    const shadow = [paper.edge, paper.shadow].filter((s) => s && s !== 'none').join(', ') || 'none'
    sheet.setAttribute('style', `box-sizing:border-box;width:${size.width}px;height:${size.height}px;padding:${paper.pad.y}px ${paper.pad.x}px;background:${paper.fill};border-radius:${paper.radius};box-shadow:${shadow}`)
    sheet.append(card)
    root.append(style, sheet)
  } else root.append(style, card)
  const xhtml = new XMLSerializer().serializeToString(root)
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(w * scale))
  svg.setAttribute('height', String(h * scale))
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  const fo = doc.createElementNS(SVG_NS, 'foreignObject')
  for (const [name, value] of [['x', '0'], ['y', '0'], ['width', String(w)], ['height', String(h)]]) fo.setAttribute(name!, value!)
  svg.append(fo)
  const shell = new XMLSerializer().serializeToString(svg)
  // The XHTML goes in already serialized, so it is escaped exactly once.
  return shell.replace(/<foreignObject([^>]*)\/>/, (_, attrs: string) => `<foreignObject${attrs}>${xhtml}</foreignObject>`)
}

async function decodeSvg(svg: string, doc: Document): Promise<HTMLImageElement> {
  const img = doc.createElement('img')
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await img.decode()
  return img
}

/**
 * Whether this browser scales positioned HTML along with the SVG that holds it. WebKit does not (its bug
 * 23113): a card's words are positioned (`.yuriful-prose`), so in an SVG made for a half-size picture the
 * sheet shrinks and the words stay full size, moved and cut off by the SVG's edge. Found by drawing one
 * small square, once per page, rather than from the browser's name. False too when it cannot be found
 * out: a card's SVG at the card's own size, scaled by the canvas alone, is right in every browser.
 */
let positionedScales: Promise<boolean> | undefined
export function scalesPositionedText(doc: Document = document): Promise<boolean> {
  return (positionedScales ??= (async () => {
    try {
      const square = `<div xmlns="${XHTML_NS}" style="position:relative;left:8px;width:8px;height:8px;background:#000"></div>`
      const img = await decodeSvg(`<svg xmlns="${SVG_NS}" width="8" height="8" viewBox="0 0 16 16"><foreignObject width="16" height="16">${square}</foreignObject></svg>`, doc)
      const canvas = doc.createElement('canvas')
      canvas.width = canvas.height = 8
      const ctx = canvas.getContext('2d')
      if (!ctx) return false
      ctx.drawImage(img, 0, 0, 8, 8)
      // Scaled, the square covers 4..8 across and 0..4 down; not scaled, it starts at 8 and is cut off.
      return ctx.getImageData(6, 2, 1, 1).data[3]! > 127
    } catch {
      return false
    }
  })())
}

/** Nothing to draw: no visible character and no caption background (a note card with an empty file is still drawn, as the canvas shows it). */
const isBlank = (rec: TextRecord) => isBlankTextDoc(rec) && !rec.captionBackground && rec.noteFile === undefined

/**
 * A decoded picture of an image asset drawn at another size than its original (`decodePreviewImage`,
 * Spike 0 S4): `image` is `width` × `height` pixels, the original `sourceWidth` × `sourceHeight`. A
 * crop is stored in original pixels, so it is mapped onto `image` by the ratio of the two.
 */
export interface ScaledPicture {
  image: CanvasImageSource
  width: number
  height: number
  sourceWidth: number
  sourceHeight: number
}

/** What a picture draws an image from: the page's decoded `<img>`, or a `ScaledPicture`. */
export type PictureSource = HTMLImageElement | ScaledPicture

/** The image to draw, its original size (what crops and scales are in) and its own pixel size. */
function geometryOf(src: PictureSource): { image: CanvasImageSource; natural: Size; pixels: Size } {
  if ('sourceWidth' in src) return { image: src.image, natural: { width: src.sourceWidth, height: src.sourceHeight }, pixels: { width: src.width, height: src.height } }
  const natural = { width: src.naturalWidth || src.width, height: src.naturalHeight || src.height }
  return { image: src, natural, pixels: natural }
}

/**
 * The part of the decoded picture to draw for a crop: `crop` clamped to the original (as on the canvas),
 * in original pixels, and `source`, the same rectangle in the decoded picture's own pixels.
 */
export function cropInPicture(rec: Pick<ImageRecord, 'crop'>, natural: Size, pixels: Size): { crop: { x: number; y: number; width: number; height: number }; source: { x: number; y: number; width: number; height: number } } {
  const crop = clampCrop(rec.crop, natural) ?? { x: 0, y: 0, width: natural.width, height: natural.height }
  const kx = pixels.width / natural.width
  const ky = pixels.height / natural.height
  return { crop, source: { x: crop.x * kx, y: crop.y * ky, width: crop.width * kx, height: crop.height * ky } }
}

/**
 * Decodes an image's bytes away from the page at `target` pixels (Spike 0 S4: an `<img>` whose decoded
 * pixels the browser has dropped freezes the page for up to two seconds when drawn), never larger than
 * the original `source` (when known; otherwise at its own size). Gives `fallback`, the page's own `<img>`,
 * where `createImageBitmap` is not to be had or cannot decode the bytes.
 */
export async function decodePreviewImage(blob: Blob, source: Size | undefined, target: Size, fallback?: HTMLImageElement): Promise<PictureSource | undefined> {
  if (typeof globalThis.createImageBitmap !== 'function') return fallback
  try {
    const resize = source !== undefined && (target.width < source.width || target.height < source.height)
    const width = Math.max(1, Math.min(source?.width ?? 1, Math.ceil(target.width)))
    const height = Math.max(1, Math.min(source?.height ?? 1, Math.ceil(target.height)))
    const bitmap = resize ? await globalThis.createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' }) : await globalThis.createImageBitmap(blob)
    if (!bitmap.width || !bitmap.height) return fallback
    return { image: bitmap, width: bitmap.width, height: bitmap.height, sourceWidth: source?.width ?? bitmap.width, sourceHeight: source?.height ?? bitmap.height }
  } catch {
    return fallback
  }
}

export interface RegionImages {
  getImage(assetId: string): PictureSource | undefined
  /** Images in the region with neither a decoded `<img>` nor bytes: the picture would miss them (spec rule 33: drawn later). */
  missing: number
  /** Frees the bitmaps decoded for this picture. */
  close(): void
}

/**
 * Decodes, away from the page, every image of `scene` that reaches `region` at the size a picture at
 * `scale` pixels per scene unit draws it (Spike 0 S4), each asset once. Where an image cannot be
 * decoded so, the page's own `<img>` is drawn instead.
 */
export async function decodeRegionImages(
  scene: Scene,
  region: Rect,
  scale: number,
  deps: { getImage(assetId: string): HTMLImageElement | undefined; bytes(assetId: string): Blob | undefined },
): Promise<RegionImages> {
  const { wanted, missing } = regionImageSizes(scene, region, scale, deps)
  const decoded = new Map<string, PictureSource | undefined>()
  await Promise.all(
    [...wanted].map(async ([assetId, { source, target }]) => {
      const blob = deps.bytes(assetId)
      const el = deps.getImage(assetId)
      decoded.set(assetId, blob ? await decodePreviewImage(blob, source, target, el) : el)
    }),
  )
  return {
    getImage: (assetId) => (decoded.has(assetId) ? decoded.get(assetId) : deps.getImage(assetId)),
    missing,
    close: () => {
      for (const src of decoded.values()) if (src && 'sourceWidth' in src && 'close' in src.image) (src.image as ImageBitmap).close()
    },
  }
}

/** The hidden page needs the same crop and rotation test before fetching any bytes. */
export function regionImageSizes(
  scene: Scene, region: Rect, scale: number,
  deps?: { getImage(assetId: string): HTMLImageElement | undefined; bytes(assetId: string): Blob | undefined },
) {
  const wanted = new Map<string, { source: Size | undefined; target: Size }>()
  let missing = 0
  for (const rec of scene.objects) {
    if (rec.type === 'text') continue
    const assetId = rec.type === 'image' ? rec.assetId : rec.posterAssetId
    if (!assetId) continue
    const el = deps?.getImage(assetId)
    // The poster's pixel count and its video's on-board size can be quite different.
    const stored = rec.sourceWidth && rec.sourceHeight ? { width: rec.sourceWidth, height: rec.sourceHeight } : undefined
    const source = el ? geometryOf(el).natural : rec.type === 'image' ? stored : undefined
    const natural = rec.type === 'video' ? stored ?? source : source
    if (natural && !overlapsFrame(boxCorners(rec, imageSize(rec, natural)), rectBox(region))) continue
    if (deps && !el && !deps.bytes(assetId)) {
      missing++
      continue
    }
    const k = Math.abs(scale)
    const target = natural ? { width: natural.width * Math.abs(rec.scaleX) * k, height: natural.height * Math.abs(rec.scaleY) * k } : { width: Infinity, height: Infinity }
    const had = wanted.get(assetId)
    wanted.set(assetId, { source, target: had ? { width: Math.max(had.target.width, target.width), height: Math.max(had.target.height, target.height) } : target })
  }
  return { wanted, missing }
}

export interface FrameBitmapOptions {
  /** The decoded image of an asset; a missing one is left out (a read-only board may lack image bytes). */
  getImage(assetId: string): PictureSource | undefined
  /** Pixel size of the bitmap; by default `frameBitmapSize(frame)`. */
  size?: Size
  /** Sizes the text cards; by default a `DomCardMeasurer`. */
  measurer?: CardMeasurer
  /**
   * A bound on the box this compositor builds for a text record, if known without laying it out
   * (the scene layer's `builtCardBound`): its exact width and a height at least its own. A card
   * outside the frame even by that bound is not laid out; otherwise, or when unknown, it is laid
   * out and its exact box checked.
   */
  cardSize?(rec: TextRecord): Size | undefined
}

interface Point2 {
  x: number
  y: number
}

/** The corners of a record's box (`size` before rotation, turned by its angle about its top-left), grown by `margin` on every side. */
function boxCorners(rec: Pick<ObjectRecord, 'left' | 'top' | 'angle'>, size: Size, margin = 0): Point2[] {
  const r = (rec.angle * Math.PI) / 180
  const cos = Math.cos(r)
  const sin = Math.sin(r)
  return [
    [-margin, -margin],
    [size.width + margin, -margin],
    [size.width + margin, size.height + margin],
    [-margin, size.height + margin],
  ].map(([x, y]) => ({ x: rec.left + x! * cos - y! * sin, y: rec.top + x! * sin + y! * cos }))
}

/**
 * Whether a box (its four corners, a rectangle at any angle) overlaps the frame's rectangle,
 * touching included: separating axes, the frame's two and the box's two. This is what Fabric's
 * own drawing asks before it draws an object on a canvas showing just the frame (`isOnScreen`),
 * so what lies outside a frame never reaches its bitmap.
 */
export function overlapsFrame(corners: readonly Point2[], frame: Pick<FrameRecord, 'left' | 'top' | 'width' | 'height'>): boolean {
  const rect = [
    { x: frame.left, y: frame.top },
    { x: frame.left + frame.width, y: frame.top },
    { x: frame.left + frame.width, y: frame.top + frame.height },
    { x: frame.left, y: frame.top + frame.height },
  ]
  const [a, b, , d] = corners
  if (!a || !b || !d) return false
  const axes = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: b.x - a.x, y: b.y - a.y }, { x: d.x - a.x, y: d.y - a.y }]
  for (const axis of axes) {
    const project = (pts: readonly Point2[]) => pts.map((p) => p.x * axis.x + p.y * axis.y)
    const box = project(corners)
    const frm = project(rect)
    if (Math.max(...box) < Math.min(...frm) || Math.max(...frm) < Math.min(...box)) return false
  }
  return true
}

/** An image's displayed box before rotation (its crop, clamped to the original, at its scale). */
function imageSize(rec: ImageRecord | VideoRecord, natural: Size): Size {
  const crop = rec.type === 'image' ? clampCrop(rec.crop, natural) ?? natural : natural
  return { width: crop.width * rec.scaleX, height: crop.height * rec.scaleY }
}

const rectBox = (r: Rect) => ({ left: r.left, top: r.top, width: r.right - r.left, height: r.bottom - r.top })
const frameRect = (f: Pick<FrameRecord, 'left' | 'top' | 'width' | 'height'>): Rect => ({ left: f.left, top: f.top, right: f.left + f.width, bottom: f.top + f.height })

interface DecodedCard {
  img: HTMLImageElement
  bleed: number
  size: Size
}

/** A frame or item drawn in a picture: its upright box there, in picture pixels (L6). */
export interface PictureBox {
  id: string
  code?: string
  kind: 'frame' | 'image' | 'text'
  rect: Rect
}

/** The upright box, in picture pixels, of a box with these scene corners, for a picture of `region` at `scale` pixels per unit. */
export function pictureBox(corners: readonly Point2[], region: Pick<Rect, 'left' | 'top'>, scale: { x: number; y: number }): Rect {
  const xs = corners.map((p) => (p.x - region.left) * scale.x)
  const ys = corners.map((p) => (p.y - region.top) * scale.y)
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
}

/** The largest side a region picture has (a tall region at a wide width stays a picture a browser can hold). */
export const MAX_PICTURE_SIDE = 4096

/** A region picture's pixel size: `width` clamped to 256..2048 (default 1024, L5), the region's proportions kept. */
export function regionBitmapSize(region: Rect, width = 1024): Size {
  const w = Math.max(1, region.right - region.left)
  const h = Math.max(1, region.bottom - region.top)
  const target = Math.min(2048, Math.max(256, Math.round(Number.isFinite(width) ? width : 1024)))
  const scale = Math.min(target / w, MAX_PICTURE_SIDE / h)
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

export interface RegionPictureOptions extends Omit<FrameBitmapOptions, 'size'> {
  /** The picture's width in pixels, 256..2048 (default 1024); ignored when `size` is given. */
  width?: number
  /** The exact pixel size. */
  size?: Size
  /** The board's colour behind everything; the default board colour when absent. */
  background?: string
  /** The full canvas appearance takes precedence over a plain background. */
  boardStyle?: BoardStyle
  /** Region pictures include frame paper by default. Names and wires are opt-in overlays. */
  paintFrames?: boolean
  paintFrameNames?: boolean
  paintWires?: boolean
}

/**
 * Draws a picture of any rectangle of the scene (L5): a frame, the box round a set of items, or the
 * view. The board's colour first, then every frame reaching the rectangle (its paper and a thin edge),
 * then every object, as the frame tour's previews draw them. Gives the canvas and the box of each frame
 * and item drawn, for `drawItemLabels`.
 */
export async function renderSceneRegionToCanvas(scene: Scene, region: Rect, opts: RegionPictureOptions): Promise<{ canvas: HTMLCanvasElement; boxes: PictureBox[] }> {
  const size = opts.size ?? regionBitmapSize(region, opts.width)
  const frames = scene.frames.filter((f) => overlapsFrame(boxCorners({ ...f, angle: 0 }, f), rectBox(region)))
  return renderRegion(scene, region, size, opts, { backdrop: opts.boardStyle?.background ?? opts.background ?? DEFAULT_BOARD_STYLE.background, frames, paintFrames: opts.paintFrames ?? true })
}

/**
 * Draws the frame's visible composition: frame paper over the whole bitmap, then every object
 * in `scene.objects` order, clipped at the bitmap's edges. Only what overlaps the frame is drawn
 * (`overlapsFrame`: an image by its turned box, a text card by its turned box grown by the bleed
 * its ink may need), so nothing outside a frame can change its bitmap or cost anything. Text
 * cards are laid out in the document (off screen) with the scene layer's own rules, at its
 * effective width (a word wider than its box widens it, as on the canvas), so a card wraps and
 * sits exactly as it does on the board. A card that still cannot be rasterized is left out; the
 * rest of the frame is drawn.
 */
export async function renderFrameToCanvas(scene: Scene, frameId: string, opts: FrameBitmapOptions): Promise<HTMLCanvasElement> {
  const frame = scene.frames.find(({ id }) => id === frameId)
  if (!frame) throw new Error('The frame is unavailable.')
  const { canvas } = await renderRegion(scene, frameRect(frame), opts.size ?? frameBitmapSize(frame), opts, { backdrop: frame.fill ?? FRAME_FILL, frames: [frame], paintFrames: false })
  return canvas
}

export function bitmapCardHost(): HTMLDivElement {
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'position:absolute;left:-100000px;top:0;visibility:hidden;contain:layout style'
  document.body.append(host)
  return host
}

/** Layout and SVG painting must agree on the word box inside the sheet, before any Rows scale. */
export function layoutBitmapCard(host: HTMLElement, rec: TextRecord, measurer: CardMeasurer) {
  const doc = host.ownerDocument
  const body = doc.createElement('div')
  body.className = 'scene-text-body'
  const pad = paperPad(rec)
  const inner = innerText(rec)
  const width = paperWidth(rec, doc, effectiveCardWidth)
  const innerWidth = width - 2 * pad.x
  body.style.width = `${innerWidth}px`
  host.append(body)
  renderCardBody(body, inner)
  const size = { width, height: measurer.measureHeight(body, inner) + 2 * pad.y }
  return { body, size, innerWidth }
}

async function renderRegion(
  scene: Scene,
  region: Rect,
  { width, height }: Size,
  opts: RegionPictureOptions,
  how: { backdrop: string; frames: readonly FrameRecord[]; paintFrames: boolean },
): Promise<{ canvas: HTMLCanvasElement; boxes: PictureBox[] }> {
  const area = rectBox(region)
  const scaleX = width / area.width
  const scaleY = height / area.height
  if (![scaleX, scaleY, area.left, area.top].every(Number.isFinite)) throw new Error('The frame cannot be rendered at this size.')
  const doc = document
  const measurer = opts.measurer ?? new DomCardMeasurer()
  const scale = { x: scaleX, y: scaleY }
  const svgScales = await scalesPositionedText(doc)
  const boxes: PictureBox[] = how.frames.map((f) => ({ id: f.id, ...(f.code !== undefined && { code: f.code }), kind: 'frame', rect: pictureBox(boxCorners({ ...f, angle: 0 }, f), area, scale) }))

  // Lay every card out first, in one hidden host, then decode their SVGs together.
  const host = bitmapCardHost()
  const pending: Array<Promise<[string, DecodedCard] | null>> = []
  const images = new Map<string, Point2[]>()
  // Rule L5: a card of a frame that keeps it arranged wraps as a drawn box, as on the canvas.
  const arranged = new Set(scene.frames.filter((f) => arrangedLayout(f.layout) !== undefined).map((f) => f.id))
  try {
    for (const stored of scene.objects) {
      const rec = stored.type === 'text' ? inArrangedFrame(stored, arranged) : stored
      if (rec.type !== 'text') {
        const id = rec.type === 'image' ? rec.assetId : rec.posterAssetId
        const src = id ? opts.getImage(id) : undefined
        const natural = src && geometryOf(src).natural
        const size = rec.type === 'video' ? videoSize(rec, natural) : natural
        if (!size) continue
        const corners = boxCorners(rec, imageSize(rec, size))
        if (overlapsFrame(corners, area)) images.set(rec.id, corners)
        continue
      }
      if (isBlank(rec)) continue
      // Rule R5: a tile of a Rows frame is laid out at its own size and drawn `scale` times larger, letters and all.
      const s = textScaleOf(rec)
      const known = opts.cardSize?.(rec)
      const sheetBleed = rec.surface === 'card' ? PAPER_BLEED : 0
      if (known && !overlapsFrame(boxCorners(rec, scaledSize(known, s), s * Math.max(cardBleed(rec), numberReach(rec), sheetBleed)), area)) continue
      try {
        const { body, innerWidth, size } = layoutBitmapCard(host, rec, measurer)
        const bleed = Math.max(cardBleed(rec), Math.ceil(body.scrollWidth - innerWidth) + 2, Math.ceil(numberOverhang(body)) + 2, sheetBleed)
        if (!overlapsFrame(boxCorners(rec, scaledSize(size, s), s * bleed), area)) {
          body.remove()
          continue
        }
        const svg = cardSvg(body, size, bleed, svgScales ? s * Math.max(scaleX, scaleY) : 1, paperLook(rec, doc))
        pending.push(decodeSvg(svg, doc).then((img): [string, DecodedCard] => [rec.id, { img, bleed, size }], () => null))
      } catch {
        // This card alone is left out.
      }
    }
  } finally {
    host.remove()
  }
  const cards = new Map((await Promise.all(pending)).filter((c): c is [string, DecodedCard] => c !== null))

  const canvas = doc.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('The frame cannot be rendered: no 2D canvas.')
  ctx.fillStyle = how.backdrop
  ctx.fillRect(0, 0, width, height)
  if (opts.boardStyle) drawBoardPattern(ctx, opts.boardStyle, region, scale)
  ctx.setTransform(scaleX, 0, 0, scaleY, -area.left * scaleX, -area.top * scaleY)
  if (how.paintFrames) {
    for (const f of how.frames) {
      ctx.fillStyle = f.fill ?? FRAME_FILL
      ctx.fillRect(f.left, f.top, f.width, f.height)
      ctx.strokeStyle = FRAME_EDGE
      ctx.lineWidth = 1 / Math.max(scaleX, scaleY)
      ctx.strokeRect(f.left, f.top, f.width, f.height)
    }
  }
  for (const rec of scene.objects) {
    const card = rec.type === 'text' ? cards.get(rec.id) : undefined
    const s = rec.type === 'text' ? textScaleOf(rec) : 1
    const corners = rec.type !== 'text' ? images.get(rec.id) : card && boxCorners(rec, scaledSize(card.size, s))
    if (!corners) continue
    ctx.save()
    ctx.translate(rec.left, rec.top)
    if (rec.angle) ctx.rotate((rec.angle * Math.PI) / 180)
    if (rec.type === 'image') drawPicture(ctx, rec, opts.getImage(rec.assetId))
    else if (rec.type === 'video') drawVideo(ctx, rec, rec.posterAssetId ? opts.getImage(rec.posterAssetId) : undefined)
    else if (card) {
      if (s !== 1) ctx.scale(s, s)
      ctx.drawImage(card.img, -card.bleed, -card.bleed, card.size.width + 2 * card.bleed, card.size.height + 2 * card.bleed)
    }
    ctx.restore()
    boxes.push({ id: rec.id, ...(rec.code !== undefined && { code: rec.code }), kind: rec.type === 'video' ? 'image' : rec.type, rect: pictureBox(corners, area, scale) })
  }
  if (opts.paintWires && scene.wires?.length) {
    // Like the live overlay, curves and arrows are in screen pixels. A wire can cross
    // the crop even when one or both of its endpoints are outside the picture.
    const ends = new Map(boxes.map(({ id, rect }) => [id, rectBox(rect)]))
    for (const frame of scene.frames) {
      ends.set(frame.id, rectBox(pictureBox(boxCorners({ ...frame, angle: 0 }, frame), area, scale)))
    }
    for (const rec of scene.objects) {
      if (ends.has(rec.id)) continue
      const size = rec.type === 'text' ? opts.cardSize?.(rec)
        : rec.sourceWidth && rec.sourceHeight ? imageSize(rec, { width: rec.sourceWidth, height: rec.sourceHeight }) : undefined
      if (!size) continue
      const corners = boxCorners(rec, rec.type === 'text' ? scaledSize(size, textScaleOf(rec)) : size)
      ends.set(rec.id, rectBox(pictureBox(corners, area, scale)))
    }
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    drawFrameWires(ctx, scene.wires.flatMap((w) => {
      const from = ends.get(w.fromFrameId)
      const to = ends.get(w.toFrameId)
      if (!from || !to) return []
      return [{ id: w.id, curve: wireCurve(from, w.fromEdge, to, w.toEdge), arrow: w.arrow === true, selected: false, hovered: false }]
    }))
    ctx.restore()
  }
  if (how.paintFrames && opts.paintFrameNames) {
    for (const f of how.frames) {
      ctx.save()
      ctx.font = '600 18px system-ui, sans-serif'
      ctx.textBaseline = 'middle'
      const tab = Math.min(f.width, Math.ceil(ctx.measureText(f.name).width) + 20)
      ctx.beginPath()
      ctx.rect(f.left, f.top - 32, tab, 32)
      ctx.clip()
      ctx.fillStyle = '#273344'
      ctx.fillRect(f.left, f.top - 32, tab, 32)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(f.name, f.left + 10, f.top - 16)
      ctx.restore()
    }
  }
  return { canvas, boxes }
}

/** The workspace's 24-unit tile follows the scene origin. As in App, double it
 * when zoomed out so grid lines and dot radii stay one screen pixel wide. */
function drawBoardPattern(ctx: CanvasRenderingContext2D, style: BoardStyle, region: Rect, scale: Point2) {
  if (style.pattern === 'none') return
  const { width, height } = ctx.canvas
  let gap = 24 * scale.x
  if (gap <= 0) return
  while (gap < 14) gap *= 2
  const x0 = (-region.left * scale.x) % gap
  const y0 = (-region.top * scale.y) % gap
  ctx.fillStyle = style.patternColor
  if (style.pattern === 'grid') {
    for (let x = x0; x < width; x += gap) ctx.fillRect(x, 0, 1, height)
    for (let y = y0; y < height; y += gap) ctx.fillRect(0, y, width, 1)
  } else {
    ctx.beginPath()
    for (let x = x0 - gap / 2; x < width + 2; x += gap) {
      for (let y = y0 - gap / 2; y < height + 2; y += gap) {
        ctx.moveTo(x + 1.25, y)
        ctx.arc(x, y, 1.25, 0, 2 * Math.PI)
      }
    }
    ctx.fill()
  }
}

/** A size `s` times larger. */
const scaledSize = (size: Size, s: number): Size => (s === 1 ? size : { width: size.width * s, height: size.height * s })

/** A frame's thin edge in a region picture, where frames sit on the board's colour. */
const FRAME_EDGE = '#d4d8e2'

/** An image at its scale, showing only its crop (clamped to the original, as on the canvas), from a picture of any decoded size. */
export function drawPicture(ctx: CanvasRenderingContext2D, rec: ImageRecord, src: PictureSource | undefined) {
  if (!src) return
  const { image, natural, pixels } = geometryOf(src)
  const { crop, source } = cropInPicture(rec, natural, pixels)
  ctx.scale(rec.scaleX, rec.scaleY)
  ctx.drawImage(image, source.x, source.y, source.width, source.height, 0, 0, crop.width, crop.height)
}

function drawVideo(ctx: CanvasRenderingContext2D, rec: VideoRecord, src?: PictureSource) {
  const poster = src && geometryOf(src)
  const { width, height } = videoSize(rec, poster?.natural)
  ctx.scale(rec.scaleX, rec.scaleY)
  const radius = Math.min(width, height) * 0.085
  if (poster) ctx.drawImage(poster.image, 0, 0, width, height)
  else {
    ctx.fillStyle = '#20232b'
    ctx.beginPath()
    ctx.roundRect(0, 0, width, height, radius / 3)
    ctx.fill()
  }
  ctx.translate(width / 2, height / 2)
  ctx.fillStyle = 'rgba(14,18,25,0.64)'
  ctx.beginPath()
  ctx.arc(0, 0, radius, 0, 2 * Math.PI)
  ctx.fill()
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  ctx.moveTo(-0.3 * radius, -0.5 * radius)
  ctx.lineTo(0.55 * radius, 0)
  ctx.lineTo(-0.3 * radius, 0.5 * radius)
  ctx.fill()
}

// ---- labels (L6, Spike 0 S5) ----------------------------------------------------------------------

/** The label pill: the same pixel size at every picture width (Spike 0 S5: read correctly from 256 px). */
export const LABEL_PILL = {
  background: '#1d2230',
  border: 'rgba(255, 255, 255, 0.35)',
  color: '#ffffff',
  font: 'bold 13px system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  height: 18,
  padX: 5,
  /** The least room kept between a pill and the picture's edge. */
  inset: 2,
} as const

/** Where a label pill `textWidth` pixels wide sits: at its box's top-left, moved inside the picture so none of it is cut off. */
export function labelPillRect(rect: Pick<Rect, 'left' | 'top'>, textWidth: number, canvas: Size): { left: number; top: number; width: number; height: number } {
  const width = Math.ceil(textWidth) + 2 * LABEL_PILL.padX
  const height = LABEL_PILL.height
  const place = (at: number, room: number, length: number) => Math.max(LABEL_PILL.inset, Math.min(Math.round(at), room - length - LABEL_PILL.inset))
  return { left: place(rect.left, canvas.width, width), top: place(rect.top, canvas.height, height), width, height }
}

/** Draws each box's code as an upright dark pill at its top-left corner, in picture pixels (L6). A box without a code gets none. */
export function drawItemLabels(ctx: CanvasRenderingContext2D, boxes: readonly PictureBox[], canvasSize: Size): void {
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.font = LABEL_PILL.font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 1
  for (const box of boxes) {
    if (!box.code) continue
    const pill = labelPillRect(box.rect, ctx.measureText(box.code).width, canvasSize)
    ctx.beginPath()
    if (typeof ctx.roundRect === 'function') ctx.roundRect(pill.left, pill.top, pill.width, pill.height, 4)
    else ctx.rect(pill.left, pill.top, pill.width, pill.height)
    ctx.fillStyle = LABEL_PILL.background
    ctx.fill()
    ctx.strokeStyle = LABEL_PILL.border
    ctx.stroke()
    ctx.fillStyle = LABEL_PILL.color
    ctx.fillText(box.code, pill.left + pill.width / 2, pill.top + pill.height / 2 + 0.5)
  }
  ctx.restore()
}

/** The canvas as WebP (L5; PNG from a browser that cannot encode WebP), through `toBlob`, which never blocks the page as `toDataURL` does (Spike 0 S4). */
export function canvasToWebpBlob(canvas: HTMLCanvasElement, quality = 0.8): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be encoded.'))), 'image/webp', quality)
  })
}
