import type { Heading, Image, Paragraph, PhrasingContent, Root, RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmTaskListItemFromMarkdown } from 'mdast-util-gfm-task-list-item'
import { frontmatter } from 'micromark-extension-frontmatter'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough'
import { gfmTable } from 'micromark-extension-gfm-table'
import { gfmTaskListItem } from 'micromark-extension-gfm-task-list-item'
import type { FrameLayout } from './frameLayout.ts'
import { MAX_NOTE_BYTES, noteDocToBlocks, readNoteMarkdown } from './notes/index.ts'
import { isVaultRelativeImageSrc, utf8ByteLength } from './notes/noteMarkdown.ts'
import type { NoteBlock } from './notes/types.ts'
import { isBlankTextDoc, isWebUrl, strictContentOfBlocks, type TextContent } from './textDoc.ts'

/**
 * An agent's outline of a new board (agent canvas rules 51, 54, 84 and O1–O5), read into frames and cards.
 * Pure: no I/O, no DOM. The board's title is supplied separately; positions are left to frame layout (rule 55).
 *
 * The outline is read as real Markdown (the parser and extensions the note reader uses), and every card's words go
 * through the note reader and the text model's validation (`strictContentOfBlocks`), as an agent's proposed words
 * do. Anything that reader would keep only as written (a table, HTML, a footnote, a level 4 heading, a link that is
 * not a web address) is refused with a sentence that says what and where, so nothing an agent wrote is lost or
 * changed silently.
 *
 * 1. An optional `#` heading may open the outline; it repeats the title and is not kept. A `#` heading anywhere
 *    else is refused.
 * 2. Each `##` heading is a frame, named by its plain words (at most 80 characters, none of them formatting).
 *    Frame names are unique, matched exactly after trimming. An outline needs at least one frame, and anything
 *    other than the `#` heading before the first `##` is refused.
 * 3. Lines `layout: <name>` and `links to: <frame name>` written directly under a `##` heading, before any words
 *    (the keys in any case, blank lines between them allowed), set the frame's layout and wires; words may follow
 *    on the next line. A layout is one of column, masonry, grid or rows, given at most once. Each `links to:` line
 *    names one other frame of the outline, at most once per frame. Such a line anywhere else in a paragraph is
 *    refused; in a list, a quote or a code block it is words.
 * 4. Without a `layout:` line a frame whose items are more than half pictures is masonry, any other column (O4).
 * 5. A `###` heading and everything under it up to the next heading or picture is one text card; so are the words
 *    between the `##` heading and the first `###` heading or picture (O1). A list belongs to the card it is written
 *    in and is never split (O2).
 * 6. A picture is a paragraph of only `![description](source)`; it is a card of its own, so words after it start a
 *    new card. The source is a web address (http or https) or a local file path. A picture written inside a
 *    line of words, a list or a quote, with a title, or by reference, is refused.
 * 7. A single italic line directly under the picture is its caption (O5). A blank line starts a new card.
 * 8. Cards and frames keep the order they were written in.
 */

export type OutlineCard = { kind: 'text'; content: TextContent } | { kind: 'image'; source: string; description: string; caption?: string }

export interface OutlineFrame {
  name: string
  layout: FrameLayout
  cards: OutlineCard[]
  links: string[]
}

export type OutlineResult = { ok: true; frames: OutlineFrame[] } | { ok: false; reason: string }

/** The longest frame name the board keeps (`normalizeFrameName`). */
const MAX_FRAME_NAME = 80
const LAYOUTS: readonly FrameLayout[] = ['column', 'masonry', 'grid', 'rows']
const LAYOUT_LINE = /^layout:(.*)$/i
const LINKS_LINE = /^links to:(.*)$/i

class Refusal {
  readonly reason: string
  constructor(reason: string) {
    this.reason = reason
  }
}
const refuse = (reason: string): never => {
  throw new Refusal(reason)
}

export function parseOutline(markdown: string): OutlineResult {
  try {
    return { ok: true, frames: readOutline(markdown) }
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.reason }
    throw e
  }
}

// ---- reading ------------------------------------------------------------------------------------

function parseMdast(source: string): Root {
  return fromMarkdown(source, {
    extensions: [gfmStrikethrough({ singleTilde: false }), gfmTaskListItem(), gfmTable(), gfmFootnote(), frontmatter(['yaml', 'toml'])],
    mdastExtensions: [gfmStrikethroughFromMarkdown(), gfmTaskListItemFromMarkdown(), gfmTableFromMarkdown(), gfmFootnoteFromMarkdown(), frontmatterFromMarkdown(['yaml', 'toml'])],
  })
}

interface Draft {
  frame: OutlineFrame
  /** True when the frame has a `layout:` line. */
  layoutGiven: boolean
  /** Line number of the heading, for sentences. */
  line: number
  /** The top-level nodes of the text card being gathered. */
  words: RootContent[]
}

const lineOf = (node: RootContent): number => node.position?.start.line ?? 1
const at = (node: RootContent): string => `line ${lineOf(node)}`
const offsets = (node: { position?: { start: { offset?: number }; end: { offset?: number } } }): [number, number] => [node.position?.start.offset ?? 0, node.position?.end.offset ?? 0]

/**
 * The `layout:` and `links to:` lines directly under each `##` heading (rule 3), by the heading's line number, and
 * the outline with those lines emptied, so that what follows them on the same paragraph reads as if they were
 * never there. Line numbers are kept.
 */
function takeDirectives(source: string): { directives: Map<number, string[]>; rest: string } {
  const lines = source.split(/\r\n|\r|\n/)
  const breaks = source.match(/\r\n|\r|\n/g) ?? []
  const directives = new Map<number, string[]>()
  const nodes = parseMdast(source).children
  nodes.forEach((node, i) => {
    if (node.type !== 'heading' || (node as Heading).depth !== 2) return
    const taken: string[] = []
    for (let j = i + 1; j < nodes.length && nodes[j]!.type === 'paragraph'; j++) {
      const para = nodes[j]!
      const from = para.position!.start.line - 1
      const to = para.position!.end.line
      let k = from
      while (k < to && isDirective(lines[k]!.trim())) {
        taken.push(lines[k]!.trim())
        lines[k] = ''
        k++
      }
      if (k < to) break
    }
    if (taken.length > 0) directives.set(lineOf(node), taken)
  })
  return { directives, rest: lines.map((l, i) => l + (breaks[i] ?? '')).join('') }
}

const isDirective = (line: string): boolean => LAYOUT_LINE.test(line) || LINKS_LINE.test(line)

function readOutline(outline: string): OutlineFrame[] {
  if (utf8ByteLength(outline) > MAX_NOTE_BYTES * 8) refuse('the outline is too long.')
  const { directives, rest: source } = takeDirectives(outline)
  const tree = parseMdast(source)
  const drafts: Draft[] = []
  let current: Draft | null = null
  tree.children.forEach((node, i) => {
    if (node.type === 'heading') {
      const depth = (node as Heading).depth
      if (depth === 1) {
        if (i !== 0) refuse(`the # heading on ${at(node)} can only open the outline; frames are ## headings.`)
        return
      }
      if (depth === 2) {
        if (current) closeFrame(current, source)
        current = openFrame(node as Heading, drafts)
        readDirectives(current, directives.get(lineOf(node)) ?? [], node)
        drafts.push(current)
        return
      }
    }
    if (!current) refuse(`${describe(node)} on ${at(node)} comes before the first ## heading, so it belongs to no frame.`)
    readInFrame(current as Draft, node, source)
  })
  if (current) closeFrame(current, source)
  if (drafts.length === 0) refuse('the outline has no ## heading, so it makes no frame.')
  resolveLinks(drafts)
  return drafts.map((d) => d.frame)
}

function describe(node: RootContent): string {
  switch (node.type) {
    case 'heading':
      return `the heading`
    case 'paragraph':
      return 'the paragraph'
    case 'list':
      return 'the list'
    default:
      return 'the text'
  }
}

function openFrame(heading: Heading, drafts: readonly Draft[]): Draft {
  const node = heading as RootContent
  const only = heading.children.length === 1 ? heading.children[0] : undefined
  if (heading.children.length > 0 && only?.type !== 'text') refuse(`the frame heading on ${at(node)} must be plain words, without formatting or links.`)
  const name = (only?.type === 'text' ? only.value : '').replace(/\s+/g, ' ').trim()
  if (name === '') refuse(`the ## heading on ${at(node)} has no name.`)
  if (name.length > MAX_FRAME_NAME) refuse(`the frame name on ${at(node)} is longer than ${MAX_FRAME_NAME} characters.`)
  const same = drafts.find((d) => d.frame.name === name)
  if (same) refuse(`two frames are named “${name}” (lines ${same.line} and ${lineOf(node)}); frame names must differ.`)
  return { frame: { name, layout: 'column', cards: [], links: [] }, layoutGiven: false, line: lineOf(node), words: [] }
}

function readInFrame(d: Draft, node: RootContent, source: string): void {
  if (node.type === 'heading') {
    const depth = (node as Heading).depth
    if (depth !== 3) refuse(`the level ${depth} heading on ${at(node)} is not supported; use ## for a frame and ### inside one.`)
    flushWords(d, source)
    d.words.push(node)
    return
  }
  if (node.type === 'paragraph') {
    const para = node as Paragraph
    strayDirective(para, source)
    if (para.children[0]?.type === 'image' || para.children[0]?.type === 'imageReference') {
      flushWords(d, source)
      // CommonMark groups consecutive lines into one paragraph. Each picture still starts its own tile.
      let start = 0
      for (let i = 1; i <= para.children.length; i++) {
        const next = para.children[i]
        const gap = para.children[i - 1]!
        if (next && !(next.type === 'image' && lineBreak(gap))) continue
        const children = para.children.slice(start, next ? i - 1 : i)
        d.frame.cards.push(pictureOf({ ...para, children }, source))
        start = i
      }
      return
    }
    if (hasImage(para.children)) refuse(`the picture on ${at(node)} must stand on a line of its own, as ![description](source).`)
  }
  d.words.push(node)
}

/** Refuses a `layout:` or `links to:` line left in a paragraph: one not directly under its frame's heading. */
function strayDirective(para: Paragraph, source: string): void {
  const [from, to] = offsets(para)
  const lines = source.slice(from, to).split(/\r\n|\r|\n/)
  const k = lines.findIndex((l) => isDirective(l.trim()))
  if (k >= 0) refuse(`the “${lines[k]!.trim()}” line on line ${lineOf(para as RootContent) + k} must come directly under its frame's ## heading, before any words.`)
}

function readDirectives(d: Draft, lines: readonly string[], node: RootContent): void {
  for (const line of lines) {
    const layout = LAYOUT_LINE.exec(line)
    if (layout) {
      const value = layout[1]!.trim().toLowerCase()
      if (d.layoutGiven) refuse(`the frame “${d.frame.name}” (${at(node)}) has more than one layout: line.`)
      if (!(LAYOUTS as readonly string[]).includes(value)) refuse(`“${line}” under the frame “${d.frame.name}” (${at(node)}) names no layout; use column, masonry, grid or rows.`)
      d.frame.layout = value as FrameLayout
      d.layoutGiven = true
      continue
    }
    const target = LINKS_LINE.exec(line)![1]!.replace(/\s+/g, ' ').trim()
    if (target === '') refuse(`a links to: line under the frame “${d.frame.name}” (${at(node)}) names no frame.`)
    if (d.frame.links.includes(target)) refuse(`the frame “${d.frame.name}” links to “${target}” more than once.`)
    d.frame.links.push(target)
  }
}

const lineBreak = (gap: PhrasingContent) => gap.type === 'break' || (gap.type === 'text' && /^[ \t]*(\r\n|\r|\n)[ \t]*$/.test(gap.value))

function pictureOf(para: Paragraph, source: string): Extract<OutlineCard, { kind: 'image' }> {
  const [first, ...rest] = para.children
  const node = para as RootContent
  if (first?.type === 'imageReference') refuse(`the picture on ${at(node)} is written by reference; write it as ![description](source).`)
  const img = first as Image
  let caption: string | undefined
  if (rest.length > 0) {
    const [gap, ...after] = rest
    const line = gap && lineBreak(gap) ? italicLine(after, source) : null
    if (line === null) refuse(`the picture on ${at(node)} must stand on a line of its own, as ![description](source); only an italic caption may follow on the next line.`)
    caption = checkedCaption(line as string, node)
  }
  if (img.title) refuse(`the picture on ${at(node)} has a title; put its words in the brackets or in an italic caption under it.`)
  const src: string = img.url
  const localFile = /^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(src) || isVaultRelativeImageSrc(src)
  if (!localFile && !isWebUrl(src)) refuse(`the picture source “${src}” on ${at(node)} is neither a web address (http or https) nor a local file path.`)
  return { kind: 'image', source: src, description: img.alt ?? '', ...(caption !== undefined && { caption }) }
}

/** The Markdown inside the italic markers when `nodes` are exactly one italic span; else null. */
function italicLine(nodes: readonly PhrasingContent[], source: string): string | null {
  if (nodes.length !== 1 || nodes[0]!.type !== 'emphasis') return null
  const em = nodes[0]!
  const kids = em.children
  if (kids.length === 0) return null
  const from = offsets(kids[0]!)[0]
  const to = offsets(kids[kids.length - 1]!)[1]
  return source.slice(from, to)
}

function checkedCaption(caption: string, node: RootContent): string {
  if (/\r|\n/.test(caption)) refuse(`the caption on ${at(node)} must be one line.`)
  if (contentOf(caption) === null) refuse(`the caption on ${at(node)} holds Markdown a caption cannot keep.`)
  return caption
}

function hasImage(nodes: readonly PhrasingContent[]): boolean {
  return nodes.some((n) => n.type === 'image' || n.type === 'imageReference' || ('children' in n && hasImage(n.children as PhrasingContent[])))
}

/** Ends the text card being gathered, if any. */
function flushWords(d: Draft, source: string): void {
  if (d.words.length === 0) return
  const first = d.words[0]!
  const from = offsets(first)[0]
  const to = offsets(d.words[d.words.length - 1]!)[1]
  d.words = []
  const content = contentOf(source.slice(from, to))
  if (content === null) refuse(textProblem(source.slice(from, to), first))
  if (isBlankTextDoc(content as TextContent)) return
  d.frame.cards.push({ kind: 'text', content: content as TextContent })
}

function closeFrame(d: Draft, source: string): void {
  flushWords(d, source)
  if (!d.layoutGiven) {
    const pictures = d.frame.cards.filter((c) => c.kind === 'image').length
    d.frame.layout = pictures * 2 > d.frame.cards.length ? 'masonry' : 'column'
  }
}

function resolveLinks(drafts: readonly Draft[]): void {
  const names = new Set(drafts.map((d) => d.frame.name))
  for (const d of drafts) {
    for (const target of d.frame.links) {
      if (target === d.frame.name) refuse(`the frame “${target}” links to itself.`)
      if (!names.has(target)) refuse(`the frame “${d.frame.name}” links to “${target}”, which names no frame of the outline.`)
    }
  }
}

// ---- words --------------------------------------------------------------------------------------

/** Kinds of note block the reader keeps only as written. */
const KEPT_AS_WRITTEN = new Set<NoteBlock['type']>(['rawBlock', 'htmlComment', 'noteImage'])

/** The first block the note reader would keep only as written, if any. */
function keptAsWritten(blocks: readonly NoteBlock[]): NoteBlock | undefined {
  for (const b of blocks) {
    if (KEPT_AS_WRITTEN.has(b.type)) return b
    const inner = b.type === 'blockquote' ? keptAsWritten(b.blocks) : b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList' ? keptAsWritten(b.items.flatMap((it) => it.blocks)) : undefined
    if (inner) return inner
  }
  return undefined
}

/** A card's words as stored text content, read as an agent's proposed words are; null when any part would be kept only as written or the text is over bounds. */
function contentOf(words: string): TextContent | null {
  let frameLink = false
  const doc = readNoteMarkdown(words, {
    frameLink: () => {
      frameLink = true
      return undefined
    },
  })
  if (frameLink || keptAsWritten(doc.blocks)) return null
  return strictContentOfBlocks(noteDocToBlocks(doc), {})
}

const KIND_WORDS: Readonly<Record<string, string>> = {
  html: 'HTML',
  inlineHtml: 'HTML',
  table: 'a table',
  footnoteDefinition: 'a footnote',
  footnoteReference: 'a footnote',
  frontmatter: 'front matter',
  image: 'a picture inside other words',
  link: 'a link that is not a web address',
  emptyLink: 'a link without words',
  linkBreak: 'a line break inside a link',
  definition: 'a link definition',
  headingLevel4to6: 'a heading below level 3',
  depthLimit: 'lists or quotes nested too deeply',
  oversized: 'more words than a text box can hold',
  overBounds: 'more words than a text box can hold',
}

/** Why the words of a card starting at `first` cannot be stored. */
function textProblem(words: string, first: RootContent): string {
  let frameLink = false
  const doc = readNoteMarkdown(words, {
    frameLink: () => {
      frameLink = true
      return undefined
    },
  })
  if (frameLink) return `the text box starting on ${at(first)} links to a frame with #^; join frames with links to: lines instead.`
  const kept = keptAsWritten(doc.blocks)
  if (kept) {
    const kind = kept.type === 'rawBlock' ? kept.kind : kept.type === 'htmlComment' ? 'html' : 'image'
    const line = kept.span ? lineOf(first) + kept.span.startLine : lineOf(first)
    return `the text box starting on ${at(first)} holds ${KIND_WORDS[kind] ?? `Markdown Yuriful cannot keep (${kind})`} on line ${line}.`
  }
  return `the text box starting on ${at(first)} holds more than one text box can fit.`
}
