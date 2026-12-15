import { DEFAULT_FONT } from '../richText.ts'
import { legacyToBlocks } from '../textDoc.ts'
import { isHardBreakInline } from '../types.ts'
import type { BlockNode, InlineNode, InlineRun, TextRecord } from '../types.ts'
import { anchorId } from '../vaultNames.ts'

/**
 * One text written as Markdown (agent canvas Slice 4, rules R13 to R15 and "The Markdown
 * itself" in docs/agent-canvas-slice-4-plan.md). Pure: no disk, no browser.
 *
 * This is the writer a board's reading form uses for each card and caption; Slice 5 builds its
 * note writer on it rather than on a second copy. It knows nothing about boards, frames, anchors
 * of cards or the order things are read in.
 *
 * Underline and fonts are left out; every word is kept. Words are escaped so that taking the
 * backslash away from before every punctuation character gives them back exactly.
 */

/** The eight characters escaped wherever they appear in words. */
const ALWAYS = /[\\`*_[\]<~]/g
/** An `&` that would start a character reference (`&amp;`, `&#38;`, `&#x26;`). */
const REFERENCE = /&(?=#[0-9]{1,7};|#[xX][0-9a-fA-F]{1,6};|[A-Za-z][A-Za-z0-9]{0,31};)/g
/** A line whose words would start a block: one of `# > + - = ^` after up to three spaces. */
const LINE_START_MARK = /^( {0,3})([#>+\-=^])/
/** A line that starts with digits and a `.` or `)`, after up to three spaces. */
const LINE_START_NUMBER = /^( {0,3}[0-9]+)([.)])/

/**
 * Words escaped as they are anywhere but at the start of a line: a backslash before each of
 * the eight characters and before an `&` that would start a character reference. A line break
 * (which a single-line place such as a title cannot hold) is written as a space.
 */
export function escapeWords(words: string): string {
  return words.replace(/\r\n|\r|\n/g, ' ').replace(ALWAYS, '\\$&').replace(REFERENCE, '\\&')
}

/** A whole written line whose words start it: also a backslash before a mark that would start a block. */
function escapeLineStart(line: string): string {
  if (LINE_START_MARK.test(line)) return line.replace(LINE_START_MARK, '$1\\$2')
  if (LINE_START_NUMBER.test(line)) return line.replace(LINE_START_NUMBER, '$1\\$2')
  return line
}

// ---- inline marks ------------------------------------------------------------------------------

/** The marks a reading form keeps, outermost first. Underline and fonts are left out. */
type Kept = { text: string; bold: boolean; italic: boolean; strike: boolean; code: boolean; link: string | undefined; url: string | undefined }
type OuterMark = 'link' | 'url' | 'bold' | 'italic' | 'strike'

const keptOf = (run: InlineRun): Kept => ({
  text: run.text,
  bold: run.bold === true,
  italic: run.italic === true,
  strike: run.strike === true,
  code: run.code === true,
  link: run.link,
  url: run.url,
})

const sameKept = (a: Kept, b: Kept) => a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.code === b.code && a.link === b.link && a.url === b.url

/** Runs whose kept marks are the same, next to each other, as one run. */
function mergedRuns(content: readonly InlineRun[]): Kept[] {
  const out: Kept[] = []
  for (const run of content) {
    const next = keptOf(run)
    const last = out[out.length - 1]
    if (last && sameKept(last, next)) last.text += next.text
    else out.push(next)
  }
  return out
}

type OpenMark = { mark: OuterMark; link?: string; url?: string }

/** The marks of a run, outermost first, with the link's target or web URL where there is one. Code is innermost and written apart. */
function outerMarks(run: Kept): OpenMark[] {
  const out: OpenMark[] = []
  if (run.link !== undefined) out.push({ mark: 'link', link: run.link })
  else if (run.url !== undefined) out.push({ mark: 'url', url: run.url })
  if (run.bold) out.push({ mark: 'bold' })
  if (run.italic) out.push({ mark: 'italic' })
  if (run.strike) out.push({ mark: 'strike' })
  return out
}

const formatUrlDest = (url: string): string => (/[\s()<>]/.test(url) ? `<${url.replace(/ /g, '%20').replace(/</g, '%3C').replace(/>/g, '%3E')}>` : url)
const OPEN: Readonly<Record<OuterMark, string>> = { link: '[', url: '[', bold: '**', italic: '*', strike: '~~' }
const closeOf = (m: OpenMark) => (m.mark === 'link' ? `](#^${anchorId(m.link ?? '')})` : m.mark === 'url' ? `](${formatUrlDest(m.url ?? '')})` : OPEN[m.mark])

/** Inline code: a backtick, or more than the longest run of them inside; a space inside each end when it starts or ends with one. */
function codeSpan(code: string): string {
  const longest = Math.max(0, ...Array.from(code.matchAll(/`+/g), (m) => m[0].length))
  const fence = '`'.repeat(longest + 1)
  const pad = code.startsWith('`') || code.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${code}${pad}${fence}`
}

function inlineRunsMarkdown(content: readonly InlineRun[]): string {
  let out = ''
  let pending = ''
  const open: OpenMark[] = []
  /** Closes every open mark from the first one `want` does not continue; a closing mark goes before any waiting spaces. */
  const closeTo = (want: readonly OpenMark[]) => {
    let keep = 0
    while (keep < open.length && keep < want.length && open[keep]!.mark === want[keep]!.mark && open[keep]!.link === want[keep]!.link && open[keep]!.url === want[keep]!.url) keep++
    while (open.length > keep) out += closeOf(open.pop()!)
    return keep
  }
  for (const run of mergedRuns(content)) {
    const text = run.text.replace(/\r/g, ' ')
    const core = text.trim()
    const want = outerMarks(run)
    if (core === '') {
      // Only spaces: written as the spaces, outside every mark the run does not carry.
      closeTo(want)
      pending += text
      continue
    }
    const lead = text.slice(0, text.length - text.trimStart().length)
    const trail = text.slice(text.trimEnd().length)
    pending += lead
    const keep = closeTo(want)
    out += pending
    for (const m of want.slice(keep)) {
      out += OPEN[m.mark]
      open.push(m)
    }
    out += run.code ? codeSpan(core) : escapeWords(core)
    pending = trail
  }
  while (open.length > 0) out += closeOf(open.pop()!)
  return out + pending
}

function splitOnHardBreaks(content: readonly InlineNode[]): InlineRun[][] {
  const lines: InlineRun[][] = [[]]
  for (const item of content) {
    if (isHardBreakInline(item)) lines.push([])
    else lines[lines.length - 1]!.push(item)
  }
  return lines
}

/**
 * A paragraph's or heading's inline content as Markdown (hard breaks become plain newlines).
 * Marks nest from the outside in as link/url, bold, italic, strikethrough, code; a mark that
 * goes on into the next run stays open.
 */
export function inlineMarkdown(content: readonly InlineNode[]): string {
  return splitOnHardBreaks(content).map(inlineRunsMarkdown).join('\n')
}

// ---- blocks ------------------------------------------------------------------------------------

export interface BlocksToMarkdownOptions {
  /** How many levels deeper a heading is written: 2 writes a level 1 heading as `###`. */
  headingShift: number
}

export interface WrittenBlocks {
  /** The lines, with no line feed; blocks are separated by one empty line. */
  lines: string[]
  /** True when the last block written is a list or a quote, so that a line directly under it would be read as part of it. */
  endsInListOrQuote: boolean
}

const isList = (b: BlockNode) => b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList'

const indent = (lines: readonly string[], by: string) => lines.map((l) => (l === '' ? '' : by + l))

/** One block's lines, or null for a block that is left out (a paragraph with no words). */
function writeBlock(block: BlockNode, options: BlocksToMarkdownOptions): string[] | null {
  switch (block.type) {
    case 'paragraph': {
      const lines = splitOnHardBreaks(block.content ?? []).map((runs) => escapeLineStart(inlineRunsMarkdown(runs)))
      return lines.every((l) => l.trim() === '') ? null : lines
    }
    case 'heading': {
      const marks = '#'.repeat(block.level + options.headingShift)
      const words = inlineRunsMarkdown(block.content ?? [])
      return [words.trim() === '' ? marks : `${marks} ${words}`]
    }
    case 'codeBlock': {
      const longest = Math.max(0, ...Array.from(block.text.matchAll(/`+/g), (m) => m[0].length))
      const fence = '`'.repeat(Math.max(3, longest + 1))
      return block.text === '' ? [fence, fence] : [fence, ...block.text.split(/\r\n|\r|\n/), fence]
    }
    case 'rawBlock':
    case 'htmlComment':
      return block.text.split(/\r\n|\r|\n/)
    case 'noteImage':
      return [block.raw || `![${block.alt}](${block.src})`]
    case 'divider':
      return ['***']
    case 'blockquote':
      return writeBlockList(block.blocks, options).lines.map((l) => (l === '' ? '>' : `> ${l}`))
    case 'bulletList':
      return block.items.flatMap((item) => writeItem('- ', 2, item.blocks, options))
    case 'orderedList': {
      const start = block.start ?? 1
      return block.items.flatMap((item, i) => {
        const marker = `${start + i}. `
        return writeItem(marker, marker.length, item.blocks, options)
      })
    }
    case 'taskList':
      return block.items.flatMap((item) => writeItem(item.checked ? '- [x] ' : '- [ ] ', 2, item.blocks, options))
  }
}

/**
 * One list item: its first block on the marker's line, its further blocks indented by `width`.
 * A list inside it follows the line above directly; any other further block has an empty line
 * before it. An item with nothing to write is its marker alone.
 */
function writeItem(marker: string, width: number, blocks: readonly BlockNode[], options: BlocksToMarkdownOptions): string[] {
  const pad = ' '.repeat(width)
  const lines: string[] = []
  for (const block of blocks) {
    const written = writeBlock(block, options)
    if (written === null) continue
    if (lines.length === 0) {
      const [first = '', ...rest] = written
      lines.push(first === '' ? marker.trimEnd() : marker + first, ...indent(rest, pad))
      continue
    }
    if (!isList(block)) lines.push('')
    lines.push(...indent(written, pad))
  }
  return lines.length === 0 ? [marker.trimEnd()] : lines
}

function writeBlockList(blocks: readonly BlockNode[], options: BlocksToMarkdownOptions): WrittenBlocks {
  const lines: string[] = []
  let endsInListOrQuote = false
  for (const block of blocks) {
    const written = writeBlock(block, options)
    if (written === null) continue
    if (lines.length > 0) lines.push('')
    lines.push(...written)
    endsInListOrQuote = isList(block) || block.type === 'blockquote'
  }
  return { lines, endsInListOrQuote }
}

/** A text's blocks written as Markdown: blocks separated by one empty line, an empty paragraph left out. */
export function blocksToMarkdown(blocks: readonly BlockNode[], options: BlocksToMarkdownOptions): WrittenBlocks {
  return writeBlockList(blocks, options)
}

/** A text's blocks whichever form it is stored in: its `blocks`, or its compact words read as paragraphs and headings. */
export function blocksOfText(rec: Pick<TextRecord, 'text' | 'spans' | 'headings' | 'blocks' | 'font'>): BlockNode[] {
  return rec.blocks ?? legacyToBlocks(rec.text, { spans: rec.spans, headings: rec.headings }, rec.font ?? DEFAULT_FONT)
}
