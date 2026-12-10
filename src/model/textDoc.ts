import { DEFAULT_FONT, FONT_IDS, MARKS, canonicalHeadings, canonicalSpans, canonicalTextFormatting, isHeadingLevel, isLinkTarget, paragraphsOf } from './richText.ts'
import type { TextFormatting } from './richText.ts'
import { isHardBreakInline } from './types.ts'
import type { BlockNode, FontId, InlineNode, InlineRun, ListItemNode, ObjectRecord, TaskItemNode, TextMark, TextRecord, TextSpan } from './types.ts'

/**
 * The rich form of a text (`blocks`), as the document stores it. Pure: no Fabric, no DOM,
 * no ProseMirror.
 *
 * A text has exactly one canonical form, so that "a commit that changes nothing records
 * nothing" stays exact:
 * - a text whose blocks are only top-level paragraphs and headings and that uses no `code`
 *   mark is stored in the compact form `{ text, spans?, headings? }` (see richText.ts), with
 *   no `blocks`;
 * - otherwise `blocks` is the authority: `text` is their plain-text projection and there are
 *   no `spans` or `headings`;
 * - inside `blocks`, run keys come in a fixed order, marks are only ever `true`, a heading's
 *   runs never carry `bold`, a run's `font` is never the box font, empty runs are dropped,
 *   neighbouring runs with the same formatting are merged, and an empty `content` is left out.
 *
 * `blocks` is read strictly: an unknown block type, a malformed container or a bound that is
 * exceeded makes the text (and so the board) unreadable instead of silently losing part of it.
 * Formatting values (marks, fonts, an ordered list's start, a task's checkbox) are read
 * leniently, like the rest of a text's formatting.
 */

export const MAX_BLOCK_DEPTH = 6
export const MAX_NODES = 10_000
/** In UTF-16 code units, over every run and code block of one text. */
export const MAX_TEXT_LENGTH = 500_000

/** The fields that only this rich form of a text uses. A board that uses any of them is stored as wire version 3. */
export type RichField = 'blocks' | 'height' | 'surface'
export const RICH_FIELDS: readonly RichField[] = ['blocks', 'height', 'surface']

/**
 * The rich fields this build can draw, edit and save back unchanged. A board that uses any
 * other one opens read-only, as if it came from a newer build, so that nothing in it is
 * dropped by a save. Every rich field is editable now: `blocks` (lists, checklists, quotes, code,
 * dividers), a fixed `height` and paper (`surface`). The mechanism stays for the next field: a
 * build that cannot edit one passes its own set (`uneditableRichFields`, `hydrateBoard`).
 */
export const EDITABLE_RICH_FIELDS: ReadonlySet<RichField> = new Set<RichField>(['blocks', 'height', 'surface'])

const RUN_MARKS: readonly TextMark[] = [...MARKS, 'code']

/**
 * The largest number a numbered list may start at. Every number such a list can reach (its start
 * plus up to `MAX_NODES` items) stays below 2^31 - 1, the largest number a browser's list counters
 * paint, so a list is always painted as stored.
 */
export const MAX_LIST_START = 999_999_999

/** A numbered list typed or pasted via shortcut starts from 1 to `MAX_LIST_START`. */
export const isListStart = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= MAX_LIST_START

/** A stored numbered list may start at 0 or any whole number up to `MAX_LIST_START` (omitted when 1). */
export const isOrderedListStart = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= MAX_LIST_START

/** Valid web URL for an inline web link (`http://` or `https://`, no whitespace, angle brackets or control chars). */
export const isWebUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\/[^\s<>]+$/i.test(v) && !/\p{Cc}/u.test(v)

/** Valid vault-relative image source for a `noteImage` block (never external URLs, absolute paths, backslashes or control chars). */
export const isVaultImageSrc = (v: unknown): v is string =>
  typeof v === 'string' && v !== '' && !/\p{Cc}/u.test(v) && !/^([/\\]|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(v)

const FORBIDDEN_NOTE_CHARS = /[<>:"/\\|?*\p{Cc}]/u
const RESERVED_WIN_NOTE_NAME = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i
const isReservedNoteSegment = (seg: string): boolean => RESERVED_WIN_NOTE_NAME.test((seg.split('.')[0] ?? '').trimEnd())

/** Valid forward-slash relative path under `notes/` ending in `.md` (case-insensitive), matching `server/notes.ts` `normalizeNotePath`. */
export function isValidNoteFile(v: unknown): v is string {
  if (typeof v !== 'string' || v.length <= 3 || v.length > 512 || v.trim() === '') return false
  if (/\p{Cc}/u.test(v) || v.includes('\\') || v.startsWith('/') || v.endsWith('/') || /^[a-zA-Z]:/.test(v)) return false
  const segments = v.split('/')
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!
    if (seg === '' || seg === '.' || seg === '..' || seg.startsWith('.')) return false
    if (FORBIDDEN_NOTE_CHARS.test(seg) || /[. ]$/.test(seg) || isReservedNoteSegment(seg)) return false
    if (i === segments.length - 1) {
      if (!/\.md$/i.test(seg)) return false
      const stem = seg.slice(0, -3)
      if (stem === '' || /[. ]$/.test(stem) || isReservedNoteSegment(stem)) return false
    }
  }
  return true
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isFont = (v: unknown): v is FontId => FONT_IDS.includes(v as FontId)

// ---- strict validation into canonical form ------------------------------------------------

interface Budget {
  nodes: number
  chars: number
  baseFont: FontId
}

function spend(budget: Budget, nodes: number, chars = 0): boolean {
  budget.nodes += nodes
  budget.chars += chars
  return budget.nodes <= MAX_NODES && budget.chars <= MAX_TEXT_LENGTH
}

const sameFormat = (a: InlineRun, b: InlineRun) => RUN_MARKS.every((m) => a[m] === b[m]) && a.font === b.font && a.link === b.link && a.url === b.url

/** One run in canonical key order, or undefined when it is empty. */
function canonicalRun(text: string, raw: Partial<Record<TextMark, unknown>> & { font?: unknown; link?: unknown; url?: unknown }, inHeading: boolean, baseFont: FontId): InlineRun | undefined {
  if (text === '') return undefined
  const run: InlineRun = { text }
  for (const m of RUN_MARKS) if (raw[m] === true && !(m === 'bold' && inHeading)) run[m] = true
  if (isFont(raw.font) && raw.font !== baseFont) run.font = raw.font
  if (isLinkTarget(raw.link)) run.link = raw.link
  else if (isWebUrl(raw.url)) run.url = raw.url
  return run
}

/** Appends `run`, merging it into the last run when both have the same formatting. */
function pushRun(out: InlineRun[], run: InlineRun | undefined) {
  if (!run) return
  const last = out[out.length - 1]
  if (last && sameFormat(last, run)) last.text += run.text
  else out.push(run)
}

/** Appends an inline item to paragraph content, merging adjacent runs with identical formatting. */
function pushInline(out: InlineNode[], item: InlineNode | undefined) {
  if (!item) return
  if (isHardBreakInline(item)) {
    out.push(item)
    return
  }
  const last = out[out.length - 1]
  if (last && !isHardBreakInline(last) && sameFormat(last, item)) last.text += item.text
  else out.push(item)
}

/** A paragraph's inline items (runs and hard breaks); null when `raw` is malformed. */
function parseParagraphContent(raw: unknown, budget: Budget): InlineNode[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_NODES) return null
  const out: InlineNode[] = []
  for (let i = 0; i < raw.length; i++) {
    const r: unknown = raw[i]
    if (!isObj(r)) return null
    if (r.type === 'hardBreak') {
      if (!spend(budget, 1)) return null
      out.push({ type: 'hardBreak' })
      continue
    }
    // The budget first, so that an oversized run is rejected without being scanned.
    if (typeof r.text !== 'string' || !spend(budget, 1, r.text.length) || r.text.includes('\n')) return null
    if (isLinkTarget(r.link) && isWebUrl(r.url)) return null
    pushInline(out, canonicalRun(r.text, r, false, budget.baseFont))
  }
  return out
}

/** A heading's runs (hard breaks are not allowed in headings); null when `raw` is malformed. */
function parseHeadingContent(raw: unknown, budget: Budget): InlineRun[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_NODES) return null
  const out: InlineRun[] = []
  for (let i = 0; i < raw.length; i++) {
    const r: unknown = raw[i]
    // The budget first, so that an oversized run is rejected without being scanned.
    if (!isObj(r) || typeof r.text !== 'string' || !spend(budget, 1, r.text.length) || r.text.includes('\n')) return null
    if (isLinkTarget(r.link) && isWebUrl(r.url)) return null
    pushRun(out, canonicalRun(r.text, r, true, budget.baseFont))
  }
  return out
}

function parseItems(raw: unknown, depth: number, budget: Budget): ListItemNode[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_NODES) return null
  const out: ListItemNode[] = []
  for (let i = 0; i < raw.length; i++) {
    const item: unknown = raw[i]
    if (!isObj(item) || !spend(budget, 1)) return null
    const blocks = parseBlockList(item.blocks, depth + 1, budget)
    if (!blocks) return null
    out.push({ blocks })
  }
  return out
}

function parseTaskItems(raw: unknown, depth: number, budget: Budget): TaskItemNode[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_NODES) return null
  const out: TaskItemNode[] = []
  for (let i = 0; i < raw.length; i++) {
    const item: unknown = raw[i]
    if (!isObj(item) || !spend(budget, 1)) return null
    const blocks = parseBlockList(item.blocks, depth + 1, budget)
    if (!blocks) return null
    out.push({ checked: item.checked === true, blocks })
  }
  return out
}

const withContent = <T extends InlineNode>(content: T[]) => (content.length > 0 ? { content } : {})

function parseBlock(raw: unknown, depth: number, budget: Budget): BlockNode | null {
  if (!isObj(raw) || !spend(budget, 1)) return null
  switch (raw.type) {
    case 'paragraph': {
      const content = parseParagraphContent(raw.content, budget)
      return content && { type: 'paragraph', ...withContent(content) }
    }
    case 'heading': {
      if (!isHeadingLevel(raw.level)) return null
      const content = parseHeadingContent(raw.content, budget)
      return content && { type: 'heading', level: raw.level, ...withContent(content) }
    }
    case 'bulletList': {
      const items = parseItems(raw.items, depth, budget)
      return items && { type: 'bulletList', items }
    }
    case 'orderedList': {
      const items = parseItems(raw.items, depth, budget)
      const start = raw.start
      return items && { type: 'orderedList', ...(isOrderedListStart(start) && start !== 1 && { start }), items }
    }
    case 'taskList': {
      const items = parseTaskItems(raw.items, depth, budget)
      return items && { type: 'taskList', items }
    }
    case 'blockquote': {
      const blocks = parseBlockList(raw.blocks, depth + 1, budget)
      return blocks && { type: 'blockquote', blocks }
    }
    case 'codeBlock':
      if (typeof raw.text !== 'string' || !spend(budget, 0, raw.text.length)) return null
      return { type: 'codeBlock', text: raw.text }
    case 'divider':
      return { type: 'divider' }
    case 'rawBlock':
      if (typeof raw.text !== 'string' || !spend(budget, 0, raw.text.length)) return null
      return { type: 'rawBlock', text: raw.text }
    case 'htmlComment':
      if (typeof raw.text !== 'string' || !spend(budget, 0, raw.text.length)) return null
      return { type: 'htmlComment', text: raw.text }
    case 'noteImage':
      if (typeof raw.raw !== 'string' || typeof raw.alt !== 'string' || !isVaultImageSrc(raw.src)) return null
      if (!spend(budget, 0, Math.max(raw.raw.length, raw.alt.length + raw.src.length))) return null
      return { type: 'noteImage', raw: raw.raw, alt: raw.alt, src: raw.src }
    default:
      return null // an unknown block is never dropped: the whole text is unreadable
  }
}

/** A non-empty list of blocks at `depth` (top level is 1). */
function parseBlockList(raw: unknown, depth: number, budget: Budget): BlockNode[] | null {
  if (depth > MAX_BLOCK_DEPTH || !Array.isArray(raw) || raw.length === 0 || raw.length > MAX_NODES) return null
  const out: BlockNode[] = []
  for (let i = 0; i < raw.length; i++) {
    const block = parseBlock(raw[i], depth, budget)
    if (!block) return null
    out.push(block)
  }
  return out
}

/**
 * Validates untrusted `blocks` into canonical form (without collapsing to the compact form;
 * see `canonicalTextContent`). Returns null when they are not valid: never a partial tree.
 */
export function parseBlocks(raw: unknown, baseFont: FontId = DEFAULT_FONT): BlockNode[] | null {
  return parseBlockList(raw, 1, { nodes: 0, chars: 0, baseFont })
}

// ---- projections ----------------------------------------------------------------------------

const inlinesText = (content: readonly InlineNode[] | undefined) => (content ?? []).map((item) => (isHardBreakInline(item) ? '\n' : item.text)).join('')

function collectLines(blocks: readonly BlockNode[], out: string[]) {
  for (const b of blocks) {
    switch (b.type) {
      case 'paragraph':
      case 'heading':
        out.push(inlinesText(b.content))
        break
      case 'codeBlock':
      case 'rawBlock':
      case 'htmlComment':
        out.push(b.text)
        break
      case 'noteImage':
        out.push(b.alt || b.raw)
        break
      case 'divider':
        break
      case 'blockquote':
        collectLines(b.blocks, out)
        break
      default:
        for (const item of b.items) collectLines(item.blocks, out)
    }
  }
}

/**
 * The words of a rich text as plain text: every paragraph, heading and code block in
 * document order, one per line. List markers, checkboxes and dividers add nothing.
 */
export function plainTextOf(blocks: readonly BlockNode[]): string {
  const lines: string[] = []
  collectLines(blocks, lines)
  return lines.join('\n')
}

function someBlock(blocks: readonly BlockNode[], test: (b: BlockNode) => boolean, item?: (i: TaskItemNode) => boolean): boolean {
  return blocks.some((b) => {
    if (test(b)) return true
    if (b.type === 'blockquote') return someBlock(b.blocks, test, item)
    if (b.type === 'bulletList' || b.type === 'orderedList') return b.items.some((i) => someBlock(i.blocks, test, item))
    if (b.type === 'taskList') return b.items.some((i) => (item?.(i) ?? false) || someBlock(i.blocks, test, item))
    return false
  })
}

/**
 * A blank text has no visible characters, no divider and no ticked checkbox. A blank text is
 * never part of the scene. Before a build can make dividers and checkboxes this is exactly
 * "only whitespace".
 */
export function isBlankTextDoc(rec: Pick<TextRecord, 'text' | 'blocks'>): boolean {
  if (!rec.blocks) return rec.text.trim() === ''
  if (plainTextOf(rec.blocks).trim() !== '') return false
  return !someBlock(
    rec.blocks,
    (b) => b.type === 'divider' || b.type === 'rawBlock' || b.type === 'htmlComment' || b.type === 'noteImage',
    (i) => i.checked,
  )
}

/** True when the blocks are only top-level paragraphs and headings with no `code`, `url` or `hardBreak`. */
function isCompact(blocks: readonly BlockNode[]): boolean {
  return blocks.every(
    (b) =>
      (b.type === 'paragraph' || b.type === 'heading') &&
      !(b.content ?? []).some((item) => isHardBreakInline(item) || item.code || item.url !== undefined),
  )
}

// ---- legacy (compact) conversion ------------------------------------------------------------

export interface CompactText {
  text: string
  spans?: TextSpan[]
  headings?: number[]
}

/**
 * The blocks of a compact text: one paragraph or heading per line (`paragraphsOf`, so a
 * "\r\n" is one line break and is not kept), with its spans cut into runs per line. The
 * spans are made canonical first, so a run never splits a character such as an emoji.
 * `baseFont` is the box font.
 */
export function legacyToBlocks(text: string, fmt: { spans?: unknown; headings?: unknown } = {}, baseFont: FontId = DEFAULT_FONT): BlockNode[] {
  const headings = canonicalHeadings(text, fmt.headings)
  const spans = canonicalSpans(text, fmt.spans, headings, baseFont) ?? []
  // Canonical spans are sorted and never overlap, so one cursor walks them once for the whole text.
  let next = 0
  return paragraphsOf(text).map((p, i): BlockNode => {
    const level = headings?.[i] ?? 0
    const content: InlineRun[] = []
    let at = p.start
    while (at < p.end) {
      while (next < spans.length && (spans[next] as TextSpan).end <= at) next++
      const span = spans[next]
      const covering = span !== undefined && span.start <= at
      const end = Math.min(p.end, covering ? span.end : (span?.start ?? p.end))
      pushRun(content, canonicalRun(text.slice(at, end), covering ? span : {}, level > 0, baseFont))
      at = end
    }
    return isHeadingLevel(level) ? { type: 'heading', level, ...withContent(content) } : { type: 'paragraph', ...withContent(content) }
  })
}

/**
 * The compact form of blocks that are only top-level paragraphs and headings with no `code`
 * mark, in canonical form; null for any other blocks.
 */
export function blocksToLegacy(blocks: readonly BlockNode[], baseFont: FontId = DEFAULT_FONT): CompactText | null {
  if (!isCompact(blocks)) return null
  let text = ''
  const levels: number[] = []
  const rawSpans: TextSpan[] = []
  blocks.forEach((b, i) => {
    if (i > 0) text += '\n'
    levels.push(b.type === 'heading' ? b.level : 0)
    if (b.type !== 'paragraph' && b.type !== 'heading') return
    for (const run of b.content ?? []) {
      if (isHardBreakInline(run)) continue
      const span: TextSpan = { start: text.length, end: text.length + run.text.length }
      text += run.text
      for (const m of MARKS) if (run[m]) span[m] = true
      if (run.font) span.font = run.font
      if (run.link) span.link = run.link
      if (MARKS.some((m) => span[m]) || span.font || span.link) rawSpans.push(span)
    }
  })
  const headings = canonicalHeadings(text, levels)
  const spans = canonicalSpans(text, rawSpans, headings, baseFont)
  return { text, ...(spans && { spans }), ...(headings && { headings }) }
}

// ---- a whole text record ----------------------------------------------------------------------

export type TextContent = TextFormatting & Pick<TextRecord, 'text' | 'blocks'>

interface StrictTextParts {
  text: string
  /** The box formatting (font, align, colour), which every form shares. */
  box: TextFormatting
  /** Validated canonical blocks; absent for a compact text. */
  blocks?: BlockNode[]
}

/**
 * The only part of reading a text's content that can refuse it: `text` must be a string and
 * `blocks`, when present, must be valid. Compact formatting (`spans`, `headings`) is lenient
 * and never read here, so this costs nothing for compact texts.
 */
function strictTextParts(raw: Record<string, unknown>): StrictTextParts | null {
  if (typeof raw.text !== 'string') return null
  const box = canonicalTextFormatting('', { font: raw.font, align: raw.align, color: raw.color })
  if (raw.blocks === undefined) return { text: raw.text, box }
  const blocks = parseBlocks(raw.blocks, box.font ?? DEFAULT_FONT)
  return blocks && { text: raw.text, box, blocks }
}

/** True exactly when `canonicalTextContent` would read `raw`, without building its formatting. */
export function isReadableTextContent(raw: Record<string, unknown>): boolean {
  return strictTextParts(raw) !== null
}

/**
 * A stored text's words and formatting in canonical form: `text`, `font`, `align`, `color`,
 * then `spans` and `headings` (compact form) or `blocks` (rich form). Null when `text` is not
 * a string or `blocks` is present but not valid.
 */
export function canonicalTextContent(raw: Record<string, unknown>): TextContent | null {
  const parts = strictTextParts(raw)
  if (!parts) return null
  const { box, blocks } = parts
  if (!blocks) return { text: parts.text, ...canonicalTextFormatting(parts.text, raw) }
  const baseFont = box.font ?? DEFAULT_FONT
  const compact = blocksToLegacy(blocks, baseFont)
  if (compact) return { text: compact.text, ...canonicalTextFormatting(compact.text, { ...box, spans: compact.spans, headings: compact.headings }) }
  return { text: plainTextOf(blocks), ...box, blocks }
}

/**
 * The record content of `blocks` in a box of `box`'s font, alignment and colour, in canonical form, or
 * null when the blocks cannot be stored (over the bounds of `parseBlocks`). Moved here from
 * `src/editor/noteSync.ts` for the proposal model (agent canvas Slice 7).
 */
export function strictContentOfBlocks(blocks: readonly BlockNode[], box: Pick<TextRecord, 'font' | 'align' | 'color'>): TextContent | null {
  const raw = { text: plainTextOf(blocks), ...(box.font && { font: box.font }), ...(box.align && { align: box.align }), ...(box.color && { color: box.color }), blocks }
  return canonicalTextContent(raw)
}

/** The record content of `blocks` in a box of `box`'s font, alignment and colour, in canonical form. */
export function contentOfBlocks(blocks: readonly BlockNode[], box: Pick<TextRecord, 'font' | 'align' | 'color'>): TextContent {
  return strictContentOfBlocks(blocks, box) ?? { text: plainTextOf(blocks) }
}

/** `rec` with the words `blocks`, everything else kept. */
export function withBlocks<T extends TextRecord>(rec: T, blocks: readonly BlockNode[]): T {
  const out = { ...rec }
  delete out.spans
  delete out.headings
  delete out.blocks
  return { ...out, ...contentOfBlocks(blocks, rec) }
}

// ---- links ---------------------------------------------------------------------------------------

/** Every run of `blocks` mapped by `fn` (paragraphs and headings; code blocks hold no runs), merged again where they became alike. */
function mapRuns(blocks: readonly BlockNode[], fn: (run: InlineRun) => InlineRun): BlockNode[] {
  return blocks.map((b): BlockNode => {
    switch (b.type) {
      case 'paragraph': {
        const content: InlineNode[] = []
        for (const item of b.content ?? []) pushInline(content, isHardBreakInline(item) ? item : fn({ ...item }))
        return { ...b, ...withContent(content) }
      }
      case 'heading': {
        const content: InlineRun[] = []
        for (const run of b.content ?? []) pushRun(content, fn({ ...run }))
        return { ...b, ...withContent(content) }
      }
      case 'blockquote':
        return { ...b, blocks: mapRuns(b.blocks, fn) }
      case 'bulletList':
      case 'orderedList':
        return { ...b, items: b.items.map((i) => ({ blocks: mapRuns(i.blocks, fn) })) }
      case 'taskList':
        return { ...b, items: b.items.map((i) => ({ checked: i.checked, blocks: mapRuns(i.blocks, fn) })) }
      default:
        return b
    }
  })
}

/**
 * The text with only the links `keep` accepts, in canonical form; the same object when it keeps
 * them all. The one rule for links to frames that are not there: a load drops links to frames the
 * board lacks, removing a frame drops the links to it, a paste drops links to frames not on the
 * board it lands on.
 */
export function keepLinks<T extends Pick<TextRecord, 'text' | 'font' | 'spans' | 'headings' | 'blocks'>>(rec: T, keep: (frame: string) => boolean): T {
  if (!linkTargets(rec).some((id) => !keep(id))) return rec
  if (rec.blocks) return { ...rec, blocks: mapRuns(rec.blocks, (run) => (run.link !== undefined && !keep(run.link) ? (delete run.link, run) : run)) }
  const spans = canonicalSpans(rec.text, (rec.spans ?? []).map((s) => (s.link !== undefined && !keep(s.link) ? { ...s, link: undefined } : s)), rec.headings, rec.font ?? DEFAULT_FONT)
  const out = { ...rec, spans }
  if (!spans) delete out.spans
  return out
}

/** The frames a text links to, in reading order, each once. */
export function linkTargets(rec: Pick<TextRecord, 'spans' | 'blocks'>): string[] {
  const out = new Set<string>()
  const walk = (blocks: readonly BlockNode[]) => {
    for (const b of blocks) {
      if (b.type === 'paragraph' || b.type === 'heading') for (const r of b.content ?? []) if (!isHardBreakInline(r) && r.link) out.add(r.link)
      if (b.type === 'blockquote') walk(b.blocks)
      if (b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList') for (const i of b.items) walk(i.blocks)
    }
  }
  if (rec.blocks) walk(rec.blocks)
  else for (const s of rec.spans ?? []) if (s.link) out.add(s.link)
  return [...out]
}

/** The least fixed height of a text (see `paper.ts`, where it sits beside the paper padding it adds). */
export { minFixedHeight } from './paper.ts'

/** A fixed height, kept only when it is a finite number above zero. */
export function canonicalHeight(raw: unknown): { height?: number } {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? { height: raw } : {}
}

/** Paper, kept only when it is exactly `'card'`. */
export function canonicalSurface(raw: unknown): { surface?: 'card' } {
  return raw === 'card' ? { surface: 'card' } : {}
}

// ---- storage fence ----------------------------------------------------------------------------

function richFieldsOf(rec: TextRecord): RichField[] {
  return RICH_FIELDS.filter((f) => rec[f] !== undefined)
}

/** True when any text uses `blocks`, `height`, `surface` or `noteFile`: the board must be stored as wire version 3. */
export function needsRichFence(doc: { objects: readonly ObjectRecord[] }): boolean {
  return doc.objects.some((o) => o.type === 'text' && (richFieldsOf(o).length > 0 || o.noteFile !== undefined))
}

/** The rich fields the board uses that a build which edits `editable` cannot edit (by default this build's, `EDITABLE_RICH_FIELDS`). */
export function uneditableRichFields(doc: { objects: readonly ObjectRecord[] }, editable: ReadonlySet<RichField> = EDITABLE_RICH_FIELDS): Set<RichField> {
  const out = new Set<RichField>()
  for (const o of doc.objects) {
    if (o.type !== 'text') continue
    for (const f of richFieldsOf(o)) if (!editable.has(f)) out.add(f)
  }
  return out
}
