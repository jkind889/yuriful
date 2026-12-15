import { markdownWikiLinks, wikiLinks } from '../model/wikiLinks.ts'
import type { WikiTarget } from '../model/wikiLinks.ts'

/**
 * Slice 14 (X1, X4): where the `[[...]]` links written in a card's words sit in its static DOM, read
 * from the DOM alone. Nothing here changes the card: its words are found line by line (each `p`,
 * heading or raw Markdown line), and each link becomes a Range over its text nodes. Words in a code
 * block or in inline code are not links. A Shift+Enter line break ends a line's link as a new line does.
 */

/** A line of a card as its text nodes give it, with each node's start in `text`. */
interface Line {
  text: string
  nodes: { node: Text; from: number }[]
}

/** The lines whose words can hold links: paragraphs (list items' and quotes' included), headings and raw Markdown lines. */
const LINES = 'p, h1, h2, h3, h4, h5, h6, pre.yp-raw'

function lineOf(block: Element): Line {
  const doc = block.ownerDocument
  const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let text = ''
  const nodes: Line['nodes'] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if ((n as Element).localName === 'br') text += '\n'
      continue
    }
    const node = n as Text
    // Inline code keeps its length (so the offsets after it hold) but can never be part of a link.
    const code = node.parentElement?.closest('code')
    const data = code && block.contains(code) ? '\n'.repeat(node.data.length) : node.data
    nodes.push({ node, from: text.length })
    text += data
  }
  return { text, nodes }
}

/** The text node and offset of `at` in `line`; `end` prefers the node an offset ends, at a boundary. */
function pointOf(line: Line, at: number, end: boolean): { node: Text; offset: number } | null {
  for (const { node, from } of line.nodes) {
    const to = from + node.data.length
    if (end ? at > from && at <= to : at >= from && at < to) return { node, offset: at - from }
  }
  return null
}

/** The card's words: its body, which holds the static DOM while the card is not being edited. */
const bodyOf = (card: Element): Element | null => card.querySelector(':scope > .scene-text-body') ?? (card.classList.contains('scene-text-body') ? card : null)

/**
 * Every `[[...]]` link written in a card that is not being edited, in reading order, as a Range over its
 * whole token (brackets included). A card being edited gives none: its words belong to the live editor.
 */
export function wikiRanges(card: Element): { range: Range; target: WikiTarget }[] {
  if (card.classList.contains('is-editing')) return []
  const body = bodyOf(card)
  if (!body || !body.textContent?.includes('[[')) return []
  const doc = card.ownerDocument
  const out: { range: Range; target: WikiTarget }[] = []
  for (const block of Array.from(body.querySelectorAll(LINES))) {
    // A line nested in another line is read with its own (a raw line holds none, but be safe).
    if (block.parentElement?.closest(LINES) && body.contains(block.parentElement)) continue
    const line = lineOf(block)
    if (!line.text.includes('[[')) continue
    const scan = block.matches('pre.yp-raw') ? markdownWikiLinks : wikiLinks
    for (const link of scan(line.text)) {
      const a = pointOf(line, link.start, false)
      const b = pointOf(line, link.end, true)
      if (!a || !b) continue
      const range = doc.createRange()
      range.setStart(a.node, a.offset)
      range.setEnd(b.node, b.offset)
      out.push({ range, target: link.target })
    }
  }
  return out
}

/**
 * The link written under the pointer on a card (`.scene-text`) that is not being edited, from the point
 * of a click (`clientX`, `clientY`); null anywhere else, between lines and past a line's end included.
 * Only the link's own laid-out boxes count, so the words beside it follow nothing.
 */
export function wikiTargetAt(card: HTMLElement, x: number, y: number): WikiTarget | null {
  const transform = card.style.transform
  if (!transform) return targetInBoxes(card, x, y)
  const matrix = new DOMMatrixReadOnly(transform)
  if (!matrix.b && !matrix.c && matrix.a > 0 && matrix.d > 0) return targetInBoxes(card, x, y)
  // A rotated range's page-aligned box can cover several other lines. Measure
  // with just the card's translation, mapping the click back through the same
  // linear transform. The viewport zoom applies equally on both axes.
  try {
    card.style.transform = 'translate(' + matrix.e + 'px,' + matrix.f + 'px)'
    const box = card.getBoundingClientRect()
    const at = matrix.inverse().transformPoint({ x: x - box.left, y: y - box.top, w: 0 })
    return targetInBoxes(card, box.left + at.x, box.top + at.y)
  } finally {
    card.style.transform = transform
  }
}

function targetInBoxes(card: HTMLElement, x: number, y: number): WikiTarget | null {
  for (const { range, target } of wikiRanges(card)) {
    // A document that lays nothing out (jsdom) has no boxes, and so no link under any point.
    if (typeof range.getClientRects !== 'function') return null
    for (const r of Array.from(range.getClientRects())) {
      if (r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return target
    }
  }
  return null
}
