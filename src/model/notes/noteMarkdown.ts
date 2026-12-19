import type { BlockContent, Blockquote, DefinitionContent, Heading, List, ListItem, PhrasingContent, Root, RootContent } from 'mdast'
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
import { MAX_BLOCK_DEPTH, MAX_LIST_START, MAX_NODES, MAX_TEXT_LENGTH } from '../textDoc.ts'
import { isLibraryFont } from '../richText.ts'
import type { FontId } from '../types.ts'
import { MAX_NOTE_BYTES, isHardBreak } from './types.ts'
import type { CodeFenceMeta, HardBreakStyle, NoteBlock, NoteDocument, NoteInline, NoteListItem, NoteReadOptions, NoteRun, NoteTaskItem, SourceSpan } from './types.ts'

/** Pure real-Markdown reader for Yuriful notes (rules N1–N6, M1–M6). */

const FONT_ATTR_MAP = new Map<string, FontId>([
  ['sans', 'sans'],
  ['serif', 'serif'],
  ['mono', 'mono'],
  ['hand', 'hand'],
  ['handwritten', 'hand'],
  ['display', 'display'],
  ['playfair display', 'display'],
])

export const fontIdFromNoteAttr = (attr: string): FontId | undefined => {
  const key = attr.trim().toLowerCase()
  return isLibraryFont(key) ? key : FONT_ATTR_MAP.get(key)
}
export const fontIdToNoteAttr = (font: FontId): string => (font === 'display' ? 'Playfair Display' : font)
export const isValidWebUrl = (url: string): boolean => /^https?:\/\/[^\s<>]+$/i.test(url)

export function isVaultRelativeImageSrc(src: string): boolean {
  return src !== '' && !/[\p{Cc}]/u.test(src) && !/^([/\\]|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(src)
}

export function utf8ByteLength(s: string): number {
  let bytes = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c <= 0x7f) bytes += 1
    else if (c <= 0x7ff) bytes += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

export const sameNoteRunFormat = (a: NoteRun, b: NoteRun): boolean =>
  a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.strike === b.strike && a.code === b.code && a.font === b.font && a.url === b.url && a.link === b.link

export function pushNoteInline(out: NoteInline[], item: NoteInline): void {
  if (isHardBreak(item)) {
    out.push(item)
    return
  }
  if (item.text === '') return
  const last = out[out.length - 1]
  if (last && !isHardBreak(last) && sameNoteRunFormat(last, item)) last.text += item.text
  else out.push(item)
}

const isNoteListStart = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_LIST_START
const OPEN_FONT = /^<span data-font="([^"]+)">$/
const PURE_COMMENT = /^<!--(?:(?!-->)[\s\S])*-->$/

/** The note reader's Markdown parse, shared with `src/model/wikiLinks.ts` so both see the same code and HTML. */
export function parseMdast(source: string): Root {
  return fromMarkdown(source, {
    extensions: [gfmStrikethrough({ singleTilde: false }), gfmTaskListItem(), gfmTable(), gfmFootnote(), frontmatter(['yaml', 'toml'])],
    mdastExtensions: [gfmStrikethroughFromMarkdown(), gfmTaskListItemFromMarkdown(), gfmTableFromMarkdown(), gfmFootnoteFromMarkdown(), frontmatterFromMarkdown(['yaml', 'toml'])],
  })
}

function spanOf(node: { position?: { start: { line: number; offset?: number }; end: { line: number; offset?: number } } }, len: number): SourceSpan {
  const pos = node.position
  return pos
    ? { startLine: pos.start.line - 1, endLine: pos.end.line, startOffset: pos.start.offset ?? 0, endOffset: pos.end.offset ?? len }
    : { startLine: 0, endLine: 0, startOffset: 0, endOffset: len }
}

function extractListItemPrefix(lineText: string, isTask: boolean): { markerPrefix: string; contPrefix: string } {
  if (isTask) {
    const m = /^([ \t]*[-*+][ \t]+\[[ xX]\][ \t]+)/.exec(lineText)
    if (m) return { markerPrefix: m[1]!, contPrefix: ' '.repeat(/^([ \t]*[-*+][ \t]+)/.exec(lineText)![1]!.length) }
  }
  const m = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)/.exec(lineText)
  return m ? { markerPrefix: m[1]!, contPrefix: ' '.repeat(m[1]!.length) } : { markerPrefix: '- ', contPrefix: '  ' }
}

const extractQuotePrefix = (lineText: string): string => /^([ \t]*>[ \t]?)/.exec(lineText)?.[1] ?? '> '

function extractCodeFence(rawSlice: string, startLineText: string, lang: string | null | undefined, inList: boolean): CodeFenceMeta | undefined {
  const rawLines = rawSlice.split(/\r\n|\n|\r/)
  if (rawLines.length === 0) return undefined
  const first = (inList ? rawLines[0]! : startLineText.replace(/^(?:[ \t]*>[ \t]?)+/, '')).replace(/\r+$/, '')
  const m = /^([ ]{0,3})(`{3,}|~{3,})/.exec(first)
  if (!m) return undefined
  if (rawLines.length === 1) return { open: first, close: null, ...(lang ? { lang } : {}) }
  const lastStripped = rawLines[rawLines.length - 1]!.replace(/\r+$/, '').replace(/^(?:[ \t]*>[ \t]?)+/, '')
  const lastForCheck = inList ? lastStripped.trimStart() : lastStripped
  const close = new RegExp(`^[ ]{0,3}${m[2]![0]!}{${m[2]!.length},}[ \\t]*$`).test(lastForCheck)
    ? (inList ? `${m[1]!}${lastForCheck}` : lastStripped)
    : null
  return { open: first, close, ...(lang ? { lang } : {}) }
}

// ---- Inline conversion ----------------------------------------------------------------------

interface InlineState {
  source: string
  inHeading: boolean
  bold: boolean
  italic: boolean
  strike: boolean
  url: string | undefined
  /** The frame of the `#^` link being read (board card words only). */
  link: string | undefined
  frameLink: NoteReadOptions['frameLink']
  uStack: Array<{ had: boolean }>
  fontStack: Array<{ font: FontId; had: boolean }>
  inlines: NoteInline[]
  rawReason: string | null
  linkHad: boolean
}

function emitRun(s: InlineState, text: string, code: boolean): void {
  if (text === '') return
  for (const u of s.uStack) u.had = true
  for (const f of s.fontStack) f.had = true
  if (s.url !== undefined) s.linkHad = true
  const run: NoteRun = { text }
  if (s.bold && !s.inHeading) run.bold = true
  if (s.italic) run.italic = true
  if (s.uStack.length > 0) run.underline = true
  if (s.strike) run.strike = true
  if (code) run.code = true
  const font = s.fontStack[s.fontStack.length - 1]?.font
  if (font) run.font = font
  if (s.url) run.url = s.url
  if (s.link) run.link = s.link
  pushNoteInline(s.inlines, run)
}

function emitBreak(s: InlineState, style: HardBreakStyle): void {
  if (s.inHeading) s.rawReason = 'multilineHeading'
  else if (s.url !== undefined) s.rawReason = 'linkBreak'
  else pushNoteInline(s.inlines, { type: 'hardBreak', style })
}

function walkPhrasing(nodes: readonly PhrasingContent[], s: InlineState): void {
  for (const node of nodes) {
    if (s.rawReason) return
    switch (node.type) {
      case 'text': {
        const parts = node.value.split(/\r\n|\r|\n/)
        for (let i = 0; i < parts.length; i++) {
          if (i > 0) emitBreak(s, 'newline')
          if (s.rawReason) return
          if (parts[i] !== '') emitRun(s, parts[i]!, false)
        }
        break
      }
      case 'break': {
        const raw = node.position?.start.offset !== undefined && node.position?.end.offset !== undefined
          ? s.source.slice(node.position.start.offset, node.position.end.offset)
          : ''
        emitBreak(s, raw.startsWith('\\') ? 'backslash' : 'two-spaces')
        break
      }
      case 'inlineCode':
        emitRun(s, node.value.replace(/\r\n|\r|\n/g, ' '), true)
        break
      case 'strong': { const p = s.bold; s.bold = true; walkPhrasing(node.children, s); s.bold = p; break }
      case 'emphasis': { const p = s.italic; s.italic = true; walkPhrasing(node.children, s); s.italic = p; break }
      case 'delete': { const p = s.strike; s.strike = true; walkPhrasing(node.children, s); s.strike = p; break }
      case 'link': {
        const frame = !node.title && s.url === undefined && node.url.startsWith('#^') ? s.frameLink?.(node.url.slice(2)) : undefined
        if (frame !== undefined) {
          // A board card's link to a frame, as the reading Markdown writes one (`blocksToMarkdown`).
          s.link = frame
          s.url = ''
          s.linkHad = false
          walkPhrasing(node.children, s)
          const had = s.linkHad
          s.url = undefined
          s.link = undefined
          if (!s.rawReason && !had) { s.rawReason = 'emptyLink'; return }
          break
        }
        if (node.title || s.url !== undefined || !isValidWebUrl(node.url)) { s.rawReason = 'link'; return }
        s.url = node.url
        s.linkHad = false
        walkPhrasing(node.children, s)
        const had = s.linkHad
        s.url = undefined
        if (!s.rawReason && !had) { s.rawReason = 'emptyLink'; return }
        break
      }
      case 'html': {
        const v = node.value
        if (v === '<u>') s.uStack.push({ had: false })
        else if (v === '</u>') { const top = s.uStack.pop(); if (!top?.had) { s.rawReason = 'inlineHtml'; return } }
        else if (v === '</span>') { const top = s.fontStack.pop(); if (!top?.had) { s.rawReason = 'inlineHtml'; return } }
        else {
          const m = OPEN_FONT.exec(v)
          const font = m ? fontIdFromNoteAttr(m[1]!) : undefined
          if (font) s.fontStack.push({ font, had: false })
          else { s.rawReason = 'inlineHtml'; return }
        }
        break
      }
      default:
        s.rawReason = node.type === 'image' || node.type === 'imageReference' ? 'image' : node.type
        return
    }
  }
}

function convertPhrasing(nodes: readonly PhrasingContent[], inHeading: boolean, ctx: ParseCtx): { ok: true; inlines: NoteInline[] } | { ok: false; kind: string } {
  const s: InlineState = { source: ctx.source, inHeading, bold: false, italic: false, strike: false, url: undefined, link: undefined, frameLink: ctx.frameLink, uStack: [], fontStack: [], inlines: [], rawReason: null, linkHad: false }
  walkPhrasing(nodes, s)
  if (s.rawReason) return { ok: false, kind: s.rawReason }
  if (s.uStack.length > 0 || s.fontStack.length > 0) return { ok: false, kind: 'inlineHtml' }
  return { ok: true, inlines: s.inlines }
}

// ---- Block conversion -----------------------------------------------------------------------

type ConvertResult = { ok: true; blocks: NoteBlock[] } | { ok: false; kind: string }
interface ParseCtx { source: string; lines: readonly string[]; frameLink?: NoteReadOptions['frameLink'] }

function convertList(node: List, depth: number, ctx: ParseCtx): ConvertResult {
  if (depth + 1 > MAX_BLOCK_DEPTH) return { ok: false, kind: 'depthLimit' }
  const items = node.children as ListItem[]
  if (items.length === 0) return { ok: false, kind: 'emptyList' }

  const converted: Array<{ checked: boolean | null; blocks: NoteBlock[]; span: SourceSpan; markerPrefix: string; contPrefix: string }> = []
  for (const li of items) {
    const checked = li.checked === true ? true : li.checked === false ? false : null
    const liSpan = spanOf(li, ctx.source.length)
    const lineWithoutQuotes = (ctx.lines[liSpan.startLine] ?? '').replace(/^(?:[ \t]*>[ \t]?)+/, '')
    const { markerPrefix, contPrefix } = extractListItemPrefix(lineWithoutQuotes, checked !== null)
    const blocks: NoteBlock[] = []
    for (const child of li.children) {
      const res = convertNode(child, depth + 1, ctx, true)
      if (!res.ok) return res
      blocks.push(...res.blocks)
    }
    if (blocks.length === 0) blocks.push({ type: 'paragraph', span: liSpan })
    converted.push({ checked, blocks, span: liSpan, markerPrefix, contPrefix })
  }

  if (node.ordered) {
    const start = node.start ?? 1
    if (!isNoteListStart(start)) return { ok: false, kind: 'listStartOutOfRange' }
    if (converted.some((i) => i.checked !== null)) return { ok: false, kind: 'orderedTaskList' }
    const listItems: NoteListItem[] = converted.map(({ blocks, span, markerPrefix, contPrefix }) => ({ blocks, span, markerPrefix, contPrefix }))
    const listSpan: SourceSpan = {
      startLine: converted[0]!.span.startLine,
      endLine: converted[converted.length - 1]!.span.endLine,
      startOffset: converted[0]!.span.startOffset,
      endOffset: converted[converted.length - 1]!.span.endOffset,
    }
    return { ok: true, blocks: [{ type: 'orderedList', ...(start !== 1 && { start }), items: listItems, span: listSpan }] }
  }

  const out: NoteBlock[] = []
  for (let i = 0; i < converted.length; ) {
    const isTask = converted[i]!.checked !== null
    let j = i + 1
    while (j < converted.length && (converted[j]!.checked !== null) === isTask) j++
    const slice = converted.slice(i, j)
    const span: SourceSpan = {
      startLine: slice[0]!.span.startLine,
      endLine: slice[slice.length - 1]!.span.endLine,
      startOffset: slice[0]!.span.startOffset,
      endOffset: slice[slice.length - 1]!.span.endOffset,
    }
    if (isTask) {
      const taskItems: NoteTaskItem[] = slice.map((x) => ({ checked: x.checked === true, blocks: x.blocks, span: x.span, markerPrefix: x.markerPrefix, contPrefix: x.contPrefix }))
      out.push({ type: 'taskList', items: taskItems, span })
    } else {
      const bulletItems: NoteListItem[] = slice.map(({ blocks, span: s, markerPrefix, contPrefix }) => ({ blocks, span: s, markerPrefix, contPrefix }))
      out.push({ type: 'bulletList', items: bulletItems, span })
    }
    i = j
  }
  return { ok: true, blocks: out }
}

function convertNode(node: RootContent | BlockContent | DefinitionContent, depth: number, ctx: ParseCtx, inList = false): ConvertResult {
  const span = spanOf(node, ctx.source.length)
  const rawSlice = ctx.source.slice(span.startOffset, span.endOffset)

  switch (node.type) {
    case 'paragraph': {
      if (node.children.length === 1 && node.children[0]!.type === 'image') {
        const img = node.children[0]!
        if (span.startLine + 1 === span.endLine && !img.title && isVaultRelativeImageSrc(img.url)) {
          return { ok: true, blocks: [{ type: 'noteImage', raw: rawSlice, alt: img.alt ?? '', src: img.url, span }] }
        }
        return { ok: false, kind: 'image' }
      }
      const res = convertPhrasing(node.children, false, ctx)
      return res.ok ? { ok: true, blocks: [{ type: 'paragraph', ...(res.inlines.length > 0 && { content: res.inlines }), span }] } : res
    }
    case 'heading': {
      const h = node as Heading
      if (h.depth < 1 || h.depth > 3) return { ok: false, kind: 'headingLevel4to6' }
      const res = convertPhrasing(h.children, true, ctx)
      return res.ok ? { ok: true, blocks: [{ type: 'heading', level: h.depth as 1 | 2 | 3, ...(res.inlines.length > 0 && { content: res.inlines }), span }] } : res
    }
    case 'thematicBreak':
      return { ok: true, blocks: [{ type: 'divider', span }] }
    case 'code': {
      const fence = extractCodeFence(rawSlice, ctx.lines[span.startLine] ?? '', node.lang, inList)
      const text = node.value.replace(/\r\n|\r/g, '\n')
      return { ok: true, blocks: [{ type: 'codeBlock', text, ...(node.lang && { lang: node.lang }), ...(fence && { fence }), span }] }
    }
    case 'blockquote': {
      if (depth + 1 > MAX_BLOCK_DEPTH) return { ok: false, kind: 'depthLimit' }
      const qNode = node as Blockquote
      if (qNode.children.length === 0) {
        return { ok: true, blocks: [{ type: 'blockquote', blocks: [{ type: 'paragraph', span }], span, quotePrefixes: [extractQuotePrefix(ctx.lines[span.startLine] ?? '> ')] }] }
      }
      const inner: NoteBlock[] = []
      const quotePrefixes: string[] = []
      for (const child of qNode.children) {
        const res = convertNode(child, depth + 1, ctx, inList)
        if (!res.ok) return res
        const prefix = extractQuotePrefix(ctx.lines[spanOf(child, ctx.source.length).startLine] ?? '> ')
        for (const blk of res.blocks) { inner.push(blk); quotePrefixes.push(prefix) }
      }
      return { ok: true, blocks: [{ type: 'blockquote', blocks: inner, span, quotePrefixes }] }
    }
    case 'list':
      return convertList(node, depth, ctx)
    case 'html':
      return PURE_COMMENT.test(rawSlice.trim()) ? { ok: true, blocks: [{ type: 'htmlComment', text: rawSlice, span }] } : { ok: false, kind: 'html' }
    case 'yaml':
      return { ok: false, kind: 'frontmatter' }
    default: {
      const t = (node as { type: string }).type
      return { ok: false, kind: t === 'toml' ? 'frontmatter' : t }
    }
  }
}

// ---- Budget & canonicalization --------------------------------------------------------------

function checkBudget(blocks: readonly NoteBlock[], budget: { nodes: number; chars: number }): boolean {
  for (const b of blocks) {
    if (++budget.nodes > MAX_NODES) return false
    if (b.type === 'paragraph' || b.type === 'heading') {
      for (const item of b.content ?? []) {
        budget.nodes++
        if (!isHardBreak(item)) budget.chars += item.text.length
        if (budget.nodes > MAX_NODES || budget.chars > MAX_TEXT_LENGTH) return false
      }
    } else if (b.type === 'codeBlock' || b.type === 'rawBlock' || b.type === 'htmlComment') {
      if ((budget.chars += b.text.length) > MAX_TEXT_LENGTH) return false
    } else if (b.type === 'noteImage') {
      if ((budget.chars += b.raw.length) > MAX_TEXT_LENGTH) return false
    } else if (b.type === 'blockquote') {
      if (!checkBudget(b.blocks, budget)) return false
    } else if (b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList') {
      for (const it of b.items) if (++budget.nodes > MAX_NODES || !checkBudget(it.blocks, budget)) return false
    }
  }
  return true
}

function canonicalInlines(inlines: readonly NoteInline[] | undefined, inHeading: boolean): NoteInline[] | undefined {
  if (!inlines || inlines.length === 0) return undefined
  const out: NoteInline[] = []
  for (const item of inlines) {
    if (isHardBreak(item)) {
      out.push(item.style && item.style !== 'newline' ? { type: 'hardBreak', style: item.style } : { type: 'hardBreak' })
    } else if (item.text !== '') {
      const run: NoteRun = { text: item.text }
      if (item.bold && !inHeading) run.bold = true
      if (item.italic) run.italic = true
      if (item.underline) run.underline = true
      if (item.strike) run.strike = true
      if (item.code) run.code = true
      if (item.font) run.font = item.font
      if (item.url) run.url = item.url
      pushNoteInline(out, run)
    }
  }
  return out.length > 0 ? out : undefined
}

export function canonicalNoteBlock(b: NoteBlock): NoteBlock {
  switch (b.type) {
    case 'paragraph': { const c = canonicalInlines(b.content, false); return c ? { type: 'paragraph', content: c } : { type: 'paragraph' } }
    case 'heading': { const c = canonicalInlines(b.content, true); return c ? { type: 'heading', level: b.level, content: c } : { type: 'heading', level: b.level } }
    case 'bulletList': return { type: 'bulletList', items: b.items.map((it) => ({ blocks: canonicalNoteBlocks(it.blocks) })) }
    case 'orderedList': return { type: 'orderedList', ...(b.start !== undefined && b.start !== 1 && { start: b.start }), items: b.items.map((it) => ({ blocks: canonicalNoteBlocks(it.blocks) })) }
    case 'taskList': return { type: 'taskList', items: b.items.map((it) => ({ checked: it.checked === true, blocks: canonicalNoteBlocks(it.blocks) })) }
    case 'blockquote': return { type: 'blockquote', blocks: canonicalNoteBlocks(b.blocks) }
    case 'codeBlock': return { type: 'codeBlock', text: b.text.replace(/\r\n|\r/g, '\n'), ...(b.lang && { lang: b.lang }) }
    case 'divider': return { type: 'divider' }
    case 'rawBlock': return { type: 'rawBlock', kind: b.kind, text: b.text }
    case 'htmlComment': return { type: 'htmlComment', text: b.text }
    case 'noteImage': return { type: 'noteImage', raw: b.raw, alt: b.alt, src: b.src }
  }
}

export const canonicalNoteBlocks = (blocks: readonly NoteBlock[]): NoteBlock[] => blocks.map(canonicalNoteBlock)

export function readNoteMarkdown(source: string, options: NoteReadOptions = {}): NoteDocument {
  const eol: '\n' | '\r\n' = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source === '' ? [] : source.split(/\r\n|\n/)
  const rawDoc = (kind: string, oversized?: true): NoteDocument => {
    const raw: NoteBlock = { type: 'rawBlock', kind, text: source, span: { startLine: 0, endLine: lines.length, startOffset: 0, endOffset: source.length } }
    return { blocks: [raw], source, eol, ...(oversized && { oversized }), originalBlocks: structuredClone([raw]) }
  }

  if (utf8ByteLength(source) > MAX_NOTE_BYTES) return rawDoc('oversized', true)

  const tree = parseMdast(source)
  const ctx: ParseCtx = { source, lines, ...(options.frameLink && { frameLink: options.frameLink }) }
  const blocks: NoteBlock[] = []
  for (const child of tree.children) {
    const span = spanOf(child, source.length)
    const res = convertNode(child, 1, ctx)
    if (res.ok) blocks.push(...res.blocks)
    else blocks.push({ type: 'rawBlock', kind: res.kind, text: source.slice(span.startOffset, span.endOffset), span })
  }

  if (blocks.length > 0 && !checkBudget(blocks, { nodes: 0, chars: 0 })) return rawDoc('overBounds')
  return { blocks, source, eol, originalBlocks: structuredClone(blocks) }
}
