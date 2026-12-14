import { parseMdast } from './notes/noteMarkdown.ts'
import { legacyToBlocks, withBlocks } from './textDoc.ts'
import { isHardBreakInline } from './types.ts'
import type { BlockNode, InlineNode, InlineRun, TextRecord } from './types.ts'
import { foldCase } from './vaultNames.ts'

/**
 * Wiki links across the vault (agent canvas Slice 14, decisions X1, X2, X4 and X5 in
 * docs/agent-canvas-spec.md section 10.2). Pure: no disk, no browser.
 *
 * A link is `[[` target `]]`, with an optional `|label` after the target:
 *
 * - `[[Pressing notes]]`, `[[Pressing notes.md]]` and `[[Folder/Pressing notes]]` link to a note.
 *   Its `name` is the path under `notes/` without `.md`, as written.
 * - `[[Moodboard#Warm sleeves]]` links to the frame "Warm sleeves" of the board titled "Moodboard".
 *   The first `#` divides them; a frame's name may hold further `#`.
 *
 * Names are trimmed. Nothing between the brackets may be `[`, `]` or a line break, and a link whose
 * name (or board, or frame) is empty is no link. In a table a label may follow `\|`, as in Obsidian.
 * Names are compared as file names are (`foldCase`); there is no guessing from part of a name. Which
 * file or frame a name means is left to the caller.
 */

export type WikiTarget = { kind: 'note'; name: string } | { kind: 'frame'; board: string; name: string }

/** One link: `start` inclusive and `end` exclusive, covering the whole `[[...]]`. */
export interface WikiLink {
  start: number
  end: number
  target: WikiTarget
}

/** A note or frame renamed: links to `from` are rewritten to `to`. */
export interface WikiRename {
  from: WikiTarget
  to: WikiTarget
}

/** A found link with where each part of its target is written (trimmed; a note's `.md` left out). */
interface Found {
  link: WikiLink
  /** A note: [name]. A frame: [board, name]. */
  parts: Array<{ start: number; end: number; suffix?: string }>
}

const TOKEN = /\[\[([^[\]\r\n]+)\]\]/g

function trimmed(text: string, start: number, end: number): { start: number; end: number } {
  while (start < end && /\s/.test(text[start]!)) start++
  while (end > start && /\s/.test(text[end - 1]!)) end--
  return { start, end }
}

/** Every link in `text`, read as plain words; `markdown` also honours a backslash before a bracket. */
function scan(text: string, markdown: boolean): Found[] {
  const out: Found[] = []
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index
    const end = start + m[0].length
    const inner = m[1]!
    if (markdown && (oddBackslashesBefore(text, start) || oddBackslashesBefore(text, end - 2))) continue
    const innerStart = start + 2
    const pipe = inner.indexOf('|')
    let targetEnd = innerStart + (pipe < 0 ? inner.length : pipe)
    if (pipe > 0 && text[targetEnd - 1] === '\\') targetEnd--
    const separator = inner.indexOf('#')
    const hash = innerStart + separator
    if (separator >= 0 && hash < targetEnd) {
      const board = trimmed(text, innerStart, hash)
      const name = trimmed(text, hash + 1, targetEnd)
      if (board.start === board.end || name.start === name.end) continue
      out.push({
        link: { start, end, target: { kind: 'frame', board: text.slice(board.start, board.end), name: text.slice(name.start, name.end) } },
        parts: [board, name],
      })
    } else {
      const name = trimmed(text, innerStart, targetEnd)
      if (/\.md$/i.test(text.slice(name.start, name.end))) name.end = trimmed(text, name.start, name.end - 3).end
      if (name.start === name.end) continue
      out.push({ link: { start, end, target: { kind: 'note', name: text.slice(name.start, name.end) } }, parts: [name] })
    }
  }
  return out
}

function oddBackslashesBefore(text: string, at: number): boolean {
  let n = 0
  while (at - n - 1 >= 0 && text[at - n - 1] === '\\') n++
  return n % 2 === 1
}

/** Every link in plain words, such as a compact card's text, in order. */
export function wikiLinks(text: string): WikiLink[] {
  return scan(text, false).map((f) => f.link)
}

// ---- Markdown ------------------------------------------------------------------------------------

type Delimiter = { start: number; end: number; partner: number }

/** A matched pair such as the two ** around a word is invisible to the card.
 * Keep the file offsets so a rename can touch only the name, even across marks. */
function markdownRanges(source: string) {
  const quiet: Array<[number, number]> = []
  const marks: Delimiter[] = []
  const tags: Array<{ name: string; start: number; end: number }> = []
  const pair = (start: number, after: number, before: number, end: number) => {
    marks.push({ start, end: after, partner: before }, { start: before, end, partner: start })
  }
  type Mdast = { type: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: Mdast[] }
  const walk = (node: Mdast) => {
    const s = node.position?.start.offset
    const e = node.position?.end.offset
    if (s !== undefined && e !== undefined) {
      if (node.type === 'code' || node.type === 'inlineCode') {
        quiet.push([s, e])
        return
      }
      if (node.type === 'html') {
        const tag = source.slice(s, e)
        const open = tags.at(-1)
        if (tag === '<u>' || /^<span data-font="[^"]+">$/.test(tag)) {
          tags.push({ name: tag === '<u>' ? 'u' : 'span', start: s, end: e })
        } else if (open && tag === '</' + open.name + '>') {
          tags.pop()
          pair(open.start, open.end, s, e)
        } else quiet.push([s, e])
        return
      }
      if (node.type === 'emphasis' || node.type === 'strong' || node.type === 'delete') {
        const after = node.children?.[0]?.position?.start.offset
        const before = node.children?.at(-1)?.position?.end.offset
        if (after !== undefined && before !== undefined) pair(s, after, before, e)
      }
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(parseMdast(source) as Mdast)
  return { quiet, marks: marks.sort((a, b) => a.start - b.start) }
}

function formattedTarget(source: string, link: WikiLink, marks: Delimiter[]): Found | null {
  let visible = ''
  const positions: number[] = []
  let at = link.start
  const copyUntil = (end: number) => {
    while (at < end) {
      positions.push(at)
      visible += source[at++]
    }
  }
  for (const mark of marks) {
    copyUntil(mark.start)
    at = mark.end
  }
  copyUntil(link.end)
  const f = scan(visible, true)[0]
  if (!f) return null
  const parts = f.parts.map(p => {
    const start = positions[p.start]!
    const end = positions[p.end]!
    // Like spliceRuns, the replacement takes the first letter's formatting.
    // Keep only delimiters paired with text outside the replaced letters.
    const suffix = marks.filter(m => start <= m.start && m.start < end && (m.partner < start || m.partner >= end))
      .map(m => source.slice(m.start, m.end)).join('')
    return { start, end, suffix }
  })
  return { link: { ...link, target: f.link.target }, parts }
}

function markdownFound(markdown: string): Found[] {
  const bom = markdown.startsWith('\uFEFF') ? 1 : 0
  const source = bom ? markdown.slice(1) : markdown
  if (!source.includes('[[')) return []
  const { quiet, marks } = markdownRanges(source)
  const found: Found[] = []
  let at = 0
  for (const token of scan(source, true)) {
    const { start, end } = token.link
    if (quiet.some(([s, e]) => start < e && s < end)) continue
    while (at < marks.length && marks[at]!.start < start) at++
    const first = at
    while (at < marks.length && marks[at]!.start < end) at++
    const f = first === at ? token : formattedTarget(source, token.link, marks.slice(first, at))
    if (!f) continue
    found.push(bom ? {
      link: { ...f.link, start: start + 1, end: end + 1 },
      parts: f.parts.map(p => ({ ...p, start: p.start + 1, end: p.end + 1 })),
    } : f)
  }
  return found
}

/**
 * Every link in a note file's Markdown, offsets into `markdown` as given (a byte order mark
 * counts as one). Links in code and raw HTML are examples, not links; neither is one whose
 * first or last bracket is escaped with a backslash. Front matter and tables are words like any
 * other, as in Obsidian.
 */
export function markdownWikiLinks(markdown: string): WikiLink[] {
  return markdownFound(markdown).map((f) => f.link)
}

// ---- Rewriting -----------------------------------------------------------------------------------

/**
 * Whether `target` can be written between `[[` and `]]` and read back as itself: every part
 * trimmed and non-empty, none holding `[`, `]`, `|` or a line break, nor ending in a backslash; a
 * note's name and a board's title hold no `#`. A rename to a target that is not writable leaves
 * the links to it as they are, so the caller should check before renaming.
 */
export function isWikiTargetWritable(target: WikiTarget): boolean {
  const ok = (part: string, hashOk: boolean) =>
    part !== '' && part.trim() === part && !/[[\]|\r\n]/.test(part) && !part.endsWith('\\') && (hashOk || !part.includes('#'))
  return target.kind === 'note' ? ok(target.name, false) && !/\.md$/i.test(target.name) : ok(target.board, false) && ok(target.name, true)
}

const samePart = (a: string, b: string) => foldCase(a.trim()) === foldCase(b.trim())

function matches(target: WikiTarget, from: WikiTarget): boolean {
  if (target.kind === 'note') return from.kind === 'note' && samePart(target.name, from.name)
  return from.kind === 'frame' && samePart(target.board, from.board) && samePart(target.name, from.name)
}

interface Edit {
  start: number
  end: number
  text: string
}

/**
 * The edits that rewrite `found`, each rename applied to the links as they were (no rename sees
 * another's result). Only a part whose name changes is written: renaming a frame keeps the board
 * as it was spelled, and a label, `.md` and the spaces inside the brackets are kept.
 */
function editsFor(found: readonly Found[], changes: readonly WikiRename[]): Edit[] {
  const edits: Edit[] = []
  for (const f of found) {
    const change = changes.find((c) => matches(f.link.target, c.from))
    if (!change || change.from.kind !== change.to.kind || !isWikiTargetWritable(change.to)) continue
    const from = change.from.kind === 'note' ? [change.from.name] : [change.from.board, change.from.name]
    const to = change.to.kind === 'note' ? [change.to.name] : [change.to.board, change.to.name]
    f.parts.forEach((p, i) => {
      if (from[i]!.trim() !== to[i]!) edits.push({ start: p.start, end: p.end, text: to[i]! + (p.suffix ?? '') })
    })
  }
  return edits
}

function applyEdits(text: string, edits: readonly Edit[]): string {
  // scan and editsFor both preserve source order, including a swap.
  let out = ''
  let at = 0
  for (const e of edits) {
    out += text.slice(at, e.start) + e.text
    at = e.end
  }
  return out + text.slice(at)
}

/**
 * A note file's Markdown with the links to each renamed target rewritten, every rename at once.
 * Only the names inside the matched links change; every other byte, a byte order mark and CRLF
 * line ends included, is kept. The same string when nothing matched.
 */
export function rewriteWikiMarkdown(markdown: string, changes: readonly WikiRename[]): string {
  if (changes.length === 0) return markdown
  const edits = editsFor(markdownFound(markdown), changes)
  return edits.length === 0 ? markdown : applyEdits(markdown, edits)
}

// ---- Cards ---------------------------------------------------------------------------------------

const inlineText = (content: readonly InlineNode[] | undefined) => (content ?? []).map((item) => (isHardBreakInline(item) ? '\n' : item.text)).join('')

/** The links of one paragraph or heading, leaving out any that touch a `code` run. */
function lineFound(content: readonly InlineNode[] | undefined): Found[] {
  const text = inlineText(content)
  if (!text.includes('[[')) return []
  const code: Array<[number, number]> = []
  let at = 0
  for (const item of content ?? []) {
    const len = isHardBreakInline(item) ? 1 : item.text.length
    if (!isHardBreakInline(item) && item.code) code.push([at, at + len])
    at += len
  }
  return scan(text, false).filter((f) => !code.some(([s, e]) => f.link.start < e && s < f.link.end))
}

/**
 * Walks blocks in the order and layout of `plainTextOf`: one line per paragraph, heading, code
 * block, raw block, comment and picture line, joined by "\n"; dividers add nothing.
 */
function cardFound(blocks: readonly BlockNode[]): Found[] {
  const out: Found[] = []
  let offset = 0
  let first = true
  const line = (len: number) => {
    if (!first) offset += 1
    first = false
    const at = offset
    offset += len
    return at
  }
  const shift = (found: readonly Found[], by: number) => {
    for (const f of found) {
      out.push({
        link: { ...f.link, start: f.link.start + by, end: f.link.end + by },
        parts: f.parts.map((p) => ({ start: p.start + by, end: p.end + by })),
      })
    }
  }
  const walk = (list: readonly BlockNode[]) => {
    for (const b of list) {
      switch (b.type) {
        case 'paragraph':
        case 'heading': {
          const at = line(inlineText(b.content).length)
          shift(lineFound(b.content), at)
          break
        }
        case 'rawBlock': {
          const at = line(b.text.length)
          shift(markdownFound(b.text), at)
          break
        }
        case 'codeBlock':
        case 'htmlComment':
          line(b.text.length)
          break
        case 'noteImage':
          line((b.alt || b.raw).length)
          break
        case 'divider':
          break
        case 'blockquote':
          walk(b.blocks)
          break
        default:
          for (const item of b.items) walk(item.blocks)
      }
    }
  }
  walk(blocks)
  return out
}

const blocksOf = (record: TextRecord): BlockNode[] =>
  record.blocks ?? legacyToBlocks(record.text, { spans: record.spans, headings: record.headings }, record.font)

/**
 * Every link on a card, offsets into `record.text` (its plain words, `plainTextOf` for a rich
 * text). Links in code, inline code and raw HTML are left out, as in a file; a link may run across
 * formatting, since the words are what count.
 */
export function cardWikiLinks(record: TextRecord): WikiLink[] {
  if (!record.text.includes('[[')) return []
  return record.blocks ? cardFound(record.blocks).map((f) => f.link) : wikiLinks(record.text)
}

/**
 * The runs of one line with `edits` (offsets into the line's text) applied. Inserted words take
 * the formatting of the first character they replace; a run left empty goes.
 */
function spliceRuns<T extends InlineNode>(content: readonly T[], edits: readonly Edit[]): T[] {
  const out: T[] = []
  let at = 0
  let index = 0
  for (const item of content) {
    if (isHardBreakInline(item)) {
      out.push(item)
      at += 1
      continue
    }
    const run = item as InlineRun
    const end = at + run.text.length
    let text = ''
    let pos = at
    while (index < edits.length && edits[index]!.start < end) {
      const edit = edits[index]!
      if (edit.start >= pos) text += run.text.slice(pos - at, edit.start - at) + edit.text
      pos = edit.end
      if (pos > end) break // the remainder of the replaced name is in the next run
      index++
    }
    if (pos < end) text += run.text.slice(pos - at)
    at = end
    if (text !== '') out.push({ ...run, text } as T)
  }
  return out
}

function rewriteBlocks(blocks: readonly BlockNode[], changes: readonly WikiRename[]): { blocks: BlockNode[]; changed: boolean } {
  let changed = false
  const map = (list: readonly BlockNode[]): BlockNode[] =>
    list.map((b): BlockNode => {
      switch (b.type) {
        case 'paragraph': {
          const edits = editsFor(lineFound(b.content), changes)
          if (edits.length === 0) return b
          changed = true
          const content = spliceRuns(b.content ?? [], edits)
          return content.length > 0 ? { ...b, content } : { type: 'paragraph' }
        }
        case 'heading': {
          const edits = editsFor(lineFound(b.content), changes)
          if (edits.length === 0) return b
          changed = true
          const content = spliceRuns(b.content ?? [], edits)
          return content.length > 0 ? { ...b, content } : { type: 'heading', level: b.level }
        }
        case 'rawBlock': {
          const text = rewriteWikiMarkdown(b.text, changes)
          if (text === b.text) return b
          changed = true
          return { ...b, text }
        }
        case 'blockquote':
          return { ...b, blocks: map(b.blocks) }
        case 'bulletList':
        case 'orderedList':
          return { ...b, items: b.items.map((i) => ({ ...i, blocks: map(i.blocks) })) }
        case 'taskList':
          return { ...b, items: b.items.map((i) => ({ ...i, blocks: map(i.blocks) })) }
        default:
          return b
      }
    })
  const out = map(blocks)
  return { blocks: out, changed }
}

/**
 * A card with the links to each renamed target rewritten, every rename at once. Formatting,
 * headings and every other word stay, as do the card's style, place, size and note file; the
 * same object when nothing matched.
 */
export function rewriteWikiCard(record: TextRecord, changes: readonly WikiRename[]): TextRecord {
  if (changes.length === 0 || !record.text.includes('[[')) return record
  const { blocks, changed } = rewriteBlocks(blocksOf(record), changes)
  return changed ? withBlocks(record, blocks) : record
}
