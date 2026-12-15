import { expect } from 'vitest'
import type { Node as PMNode } from 'prosemirror-model'
import { EditorState, NodeSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import type { MarkState } from '../../model/richText.ts'
import { canonicalTextContent, MAX_BLOCK_DEPTH, MAX_LIST_START, parseBlocks } from '../../model/textDoc.ts'
import type { TextContent } from '../../model/textDoc.ts'
import type { BlockNode, InlineRun } from '../../model/types.ts'
import { EditSession } from '../textSession.ts'
import { docFromText, isItemType, isListType, nodes, plainTextOfDoc, posAtTextOffset, textblocksOf } from '../textSchema.ts'
import type { TextSource } from '../textSchema.ts'
import { boxBlocks, boxCommandContent, linesOfSelection, toggleBlockKind } from '../textRules.ts'
import type { BlockKind } from '../textRules.ts'

export const p = (text?: string, extra: Partial<InlineRun> = {}): BlockNode => (text ? { type: 'paragraph', content: [{ text, ...extra }] } : { type: 'paragraph' })
export const list = (kind: 'bulletList' | 'orderedList' | 'taskList', ...items: BlockNode[][]): BlockNode =>
  kind === 'taskList' ? { type: 'taskList', items: items.map((blocks) => ({ checked: false, blocks })) } : { type: kind, items: items.map((blocks) => ({ blocks })) }
export const numbered = (start: number, ...items: BlockNode[][]): BlockNode => ({ type: 'orderedList', start, items: items.map((blocks) => ({ blocks })) })
export const quote = (...blocks: BlockNode[]): BlockNode => ({ type: 'blockquote', blocks })
export const LIST_KINDS = ['bulletList', 'orderedList', 'taskList'] as const

export type ParsedText = NonNullable<ReturnType<typeof docFromText>>

// Selections below replace the initial caret. Share the immutable document, never edit history.
export function openParsed(read: ParsedText): EditSession {
  return new EditSession(read.doc, read.box, {}, { caret: 0, content: read.content })
}

/**
 * A single reusable detached `EditorView` for serializing selections to the clipboard across many
 * iterations without creating/destroying a view or rendering static HTML per copy.
 * `updateState` swaps `view.state` (and its plugins), so `someProp` reads the current session's
 * `transformCopied`, `clipboardSerializer`, and `clipboardTextSerializer`.
 */
export function createClipboardHarness() {
  let view: EditorView | null = null
  return {
    copy(state: EditorState): { html: string; text: string } {
      if (!view) view = new EditorView(null, { state })
      else view.updateState(state)
      const clip = view.serializeForClipboard(state.selection.content())
      return { html: clip.dom.innerHTML, text: clip.text }
    },
    destroy() {
      view?.destroy()
      view = null
    },
  }
}

/**
 * One line as the rule sees it: the blocks around it, outermost first (with a checklist item's
 * tick), what it is, its text, its marks and fonts, and the number it is painted with (the first
 * line of a numbered list's item; null otherwise).
 */
export interface LineFacts {
  around: string[]
  kind: string
  text: string
  runs: string
  painted: number | null
}

// A seeded document is immutable and is judged for several commands and selections.
const lineCache = new WeakMap<PMNode, LineFacts[]>()

export function lineFacts(doc: PMNode): LineFacts[] {
  const cached = lineCache.get(doc)
  if (cached) return cached
  const facts = textblocksOf(doc).map(({ node, pos }) => {
    const $p = doc.resolve(pos + 1)
    const around: string[] = []
    for (let d = 1; d < $p.depth; d++) {
      const n = $p.node(d)
      if (n.type === nodes.blockquote) around.push('quote')
      else if (isListType(n.type)) around.push(n.type.name)
      else if (n.type === nodes.taskItem) around.push(n.attrs.checked ? 'ticked' : 'unticked')
    }
    const d = $p.depth - 1
    const painted = d >= 2 && $p.node(d).type === nodes.listItem && $p.index(d) === 0 && $p.node(d - 1).type === nodes.orderedList ? ($p.node(d - 1).attrs.start as number) + $p.index(d - 1) : null
    return { around, kind: node.type === nodes.heading ? `h${node.attrs.level}` : node.type.name, text: node.textContent, runs: JSON.stringify(node.content.toJSON()), painted }
  })
  lineCache.set(doc, facts)
  return facts
}

export function sameAround(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sameAroundWithoutQuote(a: readonly string[], b: readonly string[]): boolean {
  let i = 0
  let j = 0
  while (true) {
    while (i < a.length && a[i] === 'quote') i++
    while (j < b.length && b[j] === 'quote') j++
    if (i === a.length || j === b.length) return i === a.length && j === b.length
    if (a[i] !== b[j]) return false
    i++
    j++
  }
}

/** The lists of a document none of whose lines (by index) is in `selected`. */
export function untouchedLists(doc: PMNode, selected: ReadonlySet<number>): Array<{ node: PMNode; line: number; level: number }> {
  const lineAt = new Map(textblocksOf(doc).map((t, i) => [t.pos, i]))
  const out: Array<{ node: PMNode; line: number; level: number }> = []
  doc.descendants((n, pos) => {
    if (!isListType(n.type)) return true
    let any = false
    let line = -1
    n.descendants((c, rel) => {
      if (!c.isTextblock) return true
      const i = lineAt.get(pos + 1 + rel)!
      if (line < 0) line = i
      if (selected.has(i)) any = true
      return !any
    })
    const $n = doc.resolve(pos)
    let level = 0
    for (let d = 1; d <= $n.depth; d++) if (isListType($n.node(d).type)) level++
    // (A list of dividers only has no line to find it by.)
    if (!any && line >= 0) out.push({ node: n, line, level })
    return true
  })
  return out
}

/** How many lists there are at each level of nesting (lists inside lists), outermost first. */
export function listsPerLevel(doc: PMNode): number[] {
  const out: number[] = []
  const walk = (node: PMNode, level: number) => {
    node.forEach((c) => {
      if (isListType(c.type)) {
        out[level] = (out[level] ?? 0) + 1
        walk(c, level + 1)
      } else walk(c, level)
    })
  }
  walk(doc, 0)
  return Array.from(out, (n) => n ?? 0)
}

/** Whether a line has a kind of block, as the controls read it. */
export function has(f: LineFacts, kind: BlockKind): boolean {
  if (kind === 'codeBlock') return f.kind === 'codeBlock'
  if (kind === 'blockquote') return f.around.includes('quote')
  const lists = f.around.filter((a) => (LIST_KINDS as readonly string[]).includes(a))
  return lists[lists.length - 1] === kind
}

/** The tick of a line's checklist item when its nearest list is a checklist. */
export function tickOf(f: LineFacts): string | null {
  if (!has(f, 'taskList')) return null
  return f.around[f.around.lastIndexOf('taskList') + 1] ?? null
}

/** The lists and quotes around a line. */
export const containers = (f: LineFacts) => f.around.filter((a) => a === 'quote' || (LIST_KINDS as readonly string[]).includes(a)).length

/** The content now, checked to be what a load gives back. */
export function content(s: EditSession): TextContent {
  const c = s.content()
  expect(canonicalTextContent(c as unknown as Record<string, unknown>)).toStrictEqual(c)
  return c
}

/** The text of a record with its line breaks as one "\n" each (a stored "\r\n" text keeps them until it becomes rich). */
export const lf = (text: string) => text.replace(/\r\n/g, '\n')

/**
 * Whether the test itself shows that pressing `kind` on these lines may be refused for a stored
 * bound: turning a list or quote on around a line already at the depth bound, or a numbered list
 * whose numbers come near the largest start that can be stored.
 */
export function mayBeRefused(doc: PMNode, selected: readonly LineFacts[], kind: BlockKind, on: boolean): boolean {
  if (on && kind !== 'codeBlock' && selected.some((f) => containers(f) >= MAX_BLOCK_DEPTH - 1)) return true
  let near = false
  doc.descendants((n) => {
    if (n.type === nodes.orderedList && (n.attrs.start as number) + n.childCount > MAX_LIST_START - 50) near = true
    return !near
  })
  return near
}

export interface Press {
  kind: BlockKind
  beforeDoc: PMNode
  before: TextContent
  beforeJson?: string
  /** The lines the button acts on; null when no line is selected (only a divider). */
  lines: { first: number; last: number } | null
  changed: boolean
  after: TextContent
  afterJson?: string
  afterDoc: PMNode
  readout: MarkState
  /** The line the selection's end is in (at the start of it included); `all` for the selected box. */
  toLine?: number | 'all'
}

/** Each divider of a document, in order: how many lines come before it, the lines of its list item and of its innermost block (null when in none), and the blocks around it. */
export function dividerFacts(doc: PMNode): Array<{ linesBefore: number; item: number[] | null; inner: number[] | null; innerIsItem: boolean; quote: boolean; list: string | null }> {
  const tbs = textblocksOf(doc)
  const linesIn = (from: number, to: number) => tbs.flatMap((t, i) => (t.pos >= from && t.pos < to ? [i] : []))
  const out: Array<{ linesBefore: number; item: number[] | null; inner: number[] | null; innerIsItem: boolean; quote: boolean; list: string | null }> = []
  doc.descendants((n, pos) => {
    if (n.type !== nodes.divider) return true
    const $p = doc.resolve(pos)
    let item: number[] | null = null
    let inner: number[] | null = null
    let innerIsItem = false
    let quote = false
    let list: string | null = null
    for (let d = $p.depth; d > 0; d--) {
      const a = $p.node(d)
      const span = () => linesIn($p.before(d), $p.after(d))
      if (inner === null && (isItemType(a.type) || a.type === nodes.blockquote)) {
        inner = span()
        innerIsItem = isItemType(a.type)
      }
      if (item === null && isItemType(a.type)) item = span()
      if (a.type === nodes.blockquote) quote = true
      if (list === null && isListType(a.type)) list = a.type.name
    }
    out.push({ linesBefore: tbs.filter((t) => t.pos < pos).length, item, inner, innerIsItem, quote, list })
    return false
  })
  return out
}

/**
 * The divider rule, stated by structure: a divider inside the selection's range goes with the selected
 * lines, except that one whose innermost container (for a list button: its list item) is a list item
 * with lines, none of them selected, stays with that item; a divider outside the range goes only when
 * every line of its container is selected; a list button moves a divider only with its list item. One
 * that goes gets what the lines got: a list of that kind, or a quote, turned on or off. Null when it holds.
 */
export function dividerRule(x: Press, on: boolean): string | null {
  if (x.kind === 'codeBlock' || !x.lines || x.toLine === undefined) return null
  const { first, last } = x.lines
  const was = dividerFacts(x.beforeDoc)
  const is = dividerFacts(x.afterDoc)
  if (was.length !== is.length) return `${was.length} dividers became ${is.length}`
  const chosen = (lines: number[]) => lines.every((i) => i >= first && i <= last)
  for (let k = 0; k < was.length; k++) {
    const d = was[k]!
    const inRange = x.toLine === 'all' || (d.linesBefore > first && d.linesBefore <= x.toLine)
    const container = x.kind === 'blockquote' ? d.inner : d.item
    const isItem = x.kind === 'blockquote' ? d.innerIsItem : true
    const noneChosen = (lines: number[]) => lines.every((i) => i < first || i > last)
    const goes = container === null ? x.kind === 'blockquote' && inRange : inRange ? !(isItem && container.length > 0 && noneChosen(container)) : container.length > 0 && chosen(container)
    if (!goes) continue
    const has = x.kind === 'blockquote' ? is[k]!.quote : is[k]!.list === x.kind
    if (has !== on) return `divider ${k} did not go with the selected lines (${x.kind} ${on ? 'on' : 'off'}): ${JSON.stringify(is[k])}`
  }
  return null
}

/** What the last judged press did (for the randomised test's counts). */
export const lastPress = { changed: false, refused: false }

/** Judges one press by the rule; returns a description of the first way it was broken, or null. */
export function judge(x: Press): string | null {
  lastPress.changed = x.changed
  lastPress.refused = !x.changed && x.lines !== null && textblocksOf(x.beforeDoc).length > 0
  const { kind, before, after } = x
  if (canonicalTextContent(after as unknown as Record<string, unknown>) === null || (after.blocks && parseBlocks(after.blocks) === null)) return 'the result does not load'
  // Line endings are normalised only where the input is a compact text (its stored "\r\n" goes once it holds blocks); a rich text compares exactly.
  const same = before.blocks ? after.text === before.text : lf(after.text) === lf(before.text)
  if (!same) return `text changed: ${JSON.stringify(before.text)} -> ${JSON.stringify(after.text)}`
  const beforeJson = x.beforeJson ?? JSON.stringify(before)
  const afterJson = x.afterJson ?? JSON.stringify(after)
  if (x.changed === (afterJson === beforeJson)) return x.changed ? 'reported a change, but nothing changed' : 'reported no change, but changed'
  const facts = lineFacts(x.beforeDoc)
  if (!x.lines || facts.length === 0) {
    if (x.changed) return 'changed with no line selected'
    if (x.readout !== 'off') return `the button reads ${x.readout} with no line selected`
    return null
  }
  const { first, last } = x.lines
  const selected = facts.slice(first, last + 1)
  const on = !selected.every((f) => has(f, kind))
  if (!x.changed) return mayBeRefused(x.beforeDoc, selected, kind, on) ? null : `nothing changed, and no bound explains it (turning ${on ? 'on' : 'off'})`
  const now = lineFacts(x.afterDoc)
  const tail = facts.length - 1 - last
  // An unselected line keeps its blocks, text, marks and fonts, and the number it was painted with.
  const sameUnselected = (a: LineFacts, b: LineFacts | undefined) =>
    b !== undefined && a.kind === b.kind && a.text === b.text && a.runs === b.runs && sameAround(a.around, b.around) && (a.painted === null || a.painted === b.painted)
  for (let i = 0; i < first; i++) if (!sameUnselected(facts[i]!, now[i])) return `unselected line ${i} changed: ${JSON.stringify(facts[i])} -> ${JSON.stringify(now[i])}`
  for (let i = 0; i < tail; i++) {
    const a = facts[facts.length - 1 - i]!
    const b = now[now.length - 1 - i]
    if (!sameUnselected(a, b)) return `unselected line ${facts.length - 1 - i} (from the end) changed: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`
  }
  const middle = now.slice(first, now.length - tail)
  const bad = middle.find((f) => has(f, kind) !== on)
  if (bad) return `a selected line does not have the block ${on ? 'on' : 'off'}: ${JSON.stringify(bad)}`
  if (kind !== 'codeBlock') {
    if (middle.length !== selected.length) return 'the selected lines changed in number'
    for (let i = 0; i < selected.length; i++) {
      const a = selected[i]!
      const b = middle[i]!
      if (b.text !== a.text || b.runs !== a.runs || b.kind !== a.kind) return `selected line ${first + i} lost its text, marks or fonts: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`
      // A quote changes no list around a line, nor its tick.
      if (kind === 'blockquote' && !sameAroundWithoutQuote(a.around, b.around)) return `selected line ${first + i} changed its lists: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`
      // Checklist on: a line already in a checklist keeps its tick; one that newly becomes an item is unticked.
      if (kind === 'taskList' && on && tickOf(b) !== (tickOf(a) ?? 'unticked')) return `selected line ${first + i} has the tick ${tickOf(b)}, not ${tickOf(a) ?? 'unticked'}`
    }
  }
  // A list none of whose lines is selected is left exactly as it is (nothing joins it), where it was:
  // the list around its first line, at the same level of nesting, after the press.
  const selectedLines = new Set(Array.from({ length: last - first + 1 }, (_, k) => first + k))
  const afterLines = textblocksOf(x.afterDoc)
  for (const { node, line, level } of untouchedLists(x.beforeDoc, selectedLines)) {
    const j = line < first ? line : afterLines.length - (facts.length - line)
    const at = afterLines[j]
    const lists: PMNode[] = []
    if (at) {
      const $l = x.afterDoc.resolve(at.pos + 1)
      for (let d = 1; d < $l.depth; d++) if (isListType($l.node(d).type)) lists.push($l.node(d))
    }
    if (!lists[level]?.eq(node)) return `an unselected list changed or moved: ${JSON.stringify(node.toJSON())} -> ${JSON.stringify(lists[level]?.toJSON() ?? null)}`
  }
  // Every line selected and already in a list, a list button on: at each level of nesting there are no more lists than before (a nested item never splits its parent's list).
  if (on && kind !== 'blockquote' && kind !== 'codeBlock' && first === 0 && last === facts.length - 1 && facts.every((f) => f.around.some((a) => (LIST_KINDS as readonly string[]).includes(a)))) {
    const was = listsPerLevel(x.beforeDoc)
    const now2 = listsPerLevel(x.afterDoc)
    if (now2.some((n, level) => n > (was[level] ?? 0))) return `lists per level of nesting went from ${JSON.stringify(was)} to ${JSON.stringify(now2)}`
  }
  // Every line selected, a list button on: no two lists of that kind sit side by side in one parent
  // (every selected line next to another at its level shares its list; nothing is pinned to stay apart).
  if (on && kind !== 'blockquote' && kind !== 'codeBlock' && first === 0 && last === facts.length - 1) {
    let split: string | null = null
    x.afterDoc.descendants((n) => {
      for (let i = 1; i < n.childCount && !split; i++) if (n.child(i).type.name === kind && n.child(i - 1).type.name === kind) split = JSON.stringify(n.toJSON())
      return !split
    })
    if (split) return `two ${kind}s side by side after turning it on for every line: ${split}`
  }
  const dividerBroken = dividerRule(x, on)
  if (dividerBroken) return dividerBroken
  if (x.readout !== (on ? 'on' : 'off')) return `the button reads ${x.readout} after turning it ${on ? 'on' : 'off'}`
  return null
}

/** Presses `kind` in the edit `s` with the selection it has, judges it, and checks that one undo gives back the stored record exactly and redo the result. */
export function checkRule(s: EditSession, kind: BlockKind, { noLine = false, restore = true } = {}): string | null {
  const beforeDoc = s.state.doc
  const before = s.content()
  const beforeJson = JSON.stringify(before)
  const sel = s.state.selection
  const lines = noLine ? null : linesOfSelection(beforeDoc, sel.from, sel.to)
  const changed = s.toggleBlock(kind)
  const after = s.content()
  const afterJson = JSON.stringify(after)
  const toLine = textblocksOf(beforeDoc).findIndex((t) => t.pos + 1 + t.node.content.size >= sel.to)
  const broken = judge({ kind, beforeDoc, before, beforeJson, lines, changed, after, afterJson, afterDoc: s.state.doc, readout: s.blockFormat().blocks[kind], toLine })
  if (broken) return broken
  if (noLine && !s.state.selection.eq(sel)) return 'the divider is no longer selected'
  if (!changed) return null
  s.undo()
  const undoneJson = JSON.stringify(s.content())
  if (undoneJson !== beforeJson) return `one undo did not give back the stored record: ${beforeJson} -> ${undoneJson}`
  s.redo()
  if (JSON.stringify(s.content()) !== afterJson) return 'redo did not give back the result'
  if (restore) s.undo()
  return null
}

/** Presses `kind` on a selected box (the whole-box command, every line), and judges it. */
export function checkBoxRule(source: TextSource, kind: BlockKind, read = docFromText(source)!): string | null {
  const result = boxCommandContent(source, { command: toggleBlockKind(kind, { wholeBox: true }) })
  const after = result ?? read.content
  const afterDoc = docFromText(after)!.doc
  return judge({ kind, beforeDoc: read.doc, before: read.content, lines: { first: 0, last: textblocksOf(read.doc).length - 1 }, changed: result !== null, after, afterDoc, readout: boxBlocks(afterDoc).blocks[kind], toLine: 'all' })
}

/** Selects the divider at `pos` (as a click on it does). */
export function selectDivider(s: EditSession, pos: number) {
  s.dispatch(s.state.tr.setSelection(NodeSelection.create(s.state.doc, pos)))
}

/** The positions of the dividers in a document. */
export function dividers(doc: PMNode): number[] {
  const out: number[] = []
  doc.descendants((n, pos) => {
    if (n.type === nodes.divider) out.push(pos)
  })
  return out
}

/** The painted number of each line (null where none is painted). */
export const paintedOf = (doc: PMNode) => lineFacts(doc).map((f) => f.painted)

// ---- seeded random source & generators ---------------------------------------------------------------

/** A small, seeded random source (mulberry32). */
export function random(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]! }
}

export type Rand = ReturnType<typeof random>

/**
 * Which texts the generator makes. `ordinary`: the texts a person writing long reviews makes (headings,
 * paragraphs, lists at most two levels deep with one list nested in another at most once, checklists,
 * quotes holding paragraphs or one list, code blocks and dividers only between sections, never inside a
 * list item or quote); every randomised test must hold for them on every seed: that is the guarantee.
 * `anything`: every shape the generator can make (dividers and code inside items, lists three deep and three
 * kinds nested, quotes inside quotes, early-build carriage returns); the exceptions those tests accept for
 * it are named where they are made, and in the README's known limits.
 */
let GEN: 'ordinary' | 'anything' = 'anything'
export const MODES = ['ordinary', 'anything'] as const
export type GenMode = (typeof MODES)[number]
export const currentGenMode = (): GenMode => GEN

/** Runs `body` with the generator making `mode`'s texts. */
export function generating<T>(mode: GenMode, body: () => T): T {
  const was = GEN
  GEN = mode
  try {
    return body()
  } finally {
    GEN = was
  }
}

/** A short line of text, sometimes with marks (bold, italic, inline code), fonts and links to frames. */
export function line(r: Rand, kind: 'paragraph' | 'heading'): BlockNode {
  const words = ['a', 'bc', 'def', 'gh', 'ij k']
  const runs: InlineRun[] = []
  const n = r.int(3)
  for (let i = 0; i < n; i++) {
    const run: InlineRun = { text: r.pick(words) }
    const m = r.int(6)
    if (m === 1) run.bold = true
    if (m === 2) run.italic = true
    if (m === 3) run.code = true
    if (m === 4) run.font = r.pick(['serif', 'mono'] as const)
    if (m === 5) run.link = r.pick(['F1', 'F2'])
    runs.push(run)
  }
  const merged = runs.length > 0 ? { content: runs } : {}
  return kind === 'heading' ? { type: 'heading', level: (1 + r.int(3)) as 1 | 2 | 3, ...merged } : { type: 'paragraph', ...merged }
}

/** A block at `depth` (top level 1), lists nested at most three deep. */
export function block(r: Rand, depth: number, lists: number): BlockNode {
  const choice = r.int(10)
  if (choice <= 2 || depth >= 5) return line(r, 'paragraph')
  if (choice === 3) return line(r, 'heading')
  if (choice === 4) return { type: 'codeBlock', text: r.pick(['x', 'a\nb', '', 'let y']) }
  if (choice === 5) return { type: 'divider' }
  if (choice === 6) return quote(...blocks(r, depth + 1, lists, 1 + r.int(2)), ...(r.int(4) === 0 ? [{ type: 'divider' } as BlockNode, line(r, 'paragraph')] : []))
  if (lists >= 3) return line(r, 'paragraph')
  const kind = r.pick(LIST_KINDS)
  const items = Array.from({ length: 1 + r.int(3) }, () => {
    const first = r.int(6) === 0 ? { type: 'codeBlock' as const, text: 'c' } : line(r, r.int(5) === 0 ? 'heading' : 'paragraph')
    // Sometimes the item begins with a divider.
    if (r.int(8) === 0) return [{ type: 'divider' } as BlockNode, first]
    // Sometimes several paragraphs in one item, sometimes a nested block.
    const more = r.int(3) === 0 ? Array.from({ length: 1 + r.int(2) }, (): BlockNode => (r.int(3) === 0 ? { type: 'divider' } : line(r, 'paragraph'))) : []
    const rest = r.int(3) === 0 ? [block(r, depth + 1, lists + 1)] : []
    return [first, ...more, ...rest]
  })
  const out = list(kind, ...items)
  if (out.type === 'taskList') for (const it of out.items) it.checked = r.int(2) === 0
  if (out.type === 'orderedList') {
    const pick = r.int(15)
    if (pick <= 4) out.start = 2 + r.int(20)
    else if (pick === 5) out.start = MAX_LIST_START - r.int(4)
  }
  return out
}

export function blocks(r: Rand, depth: number, lists: number, n: number): BlockNode[] {
  if (GEN === 'ordinary') return Array.from({ length: n }, () => ordinaryBlock(r))
  return Array.from({ length: n }, () => block(r, depth, lists))
}

/**
 * An album review: a heading and a paragraph, two numbered sides (adjacent, or with a heading between, and
 * different starts), a two-level track list under several parents, a checklist with some ticked, a quote.
 */
export function albumSource(r: Rand): TextSource | null {
  const tracks = (n: number) => Array.from({ length: n }, () => [line(r, 'paragraph')])
  const out: BlockNode[] = [line(r, 'heading'), line(r, 'paragraph')]
  const nA = 1 + r.int(4)
  const startA = r.int(2) === 0 ? 1 + r.int(5) : 1
  out.push(numbered(startA, ...tracks(nA)))
  if (r.int(2) === 0) out.push(line(r, 'heading'))
  out.push(numbered(startA + nA + 1 + r.int(4), ...tracks(1 + r.int(4))))
  out.push(list(r.pick(LIST_KINDS), ...Array.from({ length: 2 + r.int(2) }, () => [line(r, 'paragraph'), list(r.pick(LIST_KINDS), ...tracks(1 + r.int(3)))])))
  out.push({ type: 'taskList', items: tracks(2 + r.int(3)).map((blocks) => ({ checked: r.int(2) === 0, blocks })) })
  if (r.int(2) === 0) out.push(quote(line(r, 'paragraph'), line(r, 'paragraph')))
  // (Some sections left out, in order.)
  const kept = out.filter((_, i) => i < 3 || r.int(4) !== 0)
  const raw = parseBlocks(kept)
  return raw && { text: '', blocks: raw }
}

/** A block of an ordinary text: a line, a heading, a code block or a divider between sections, a quote of paragraphs or one list, a list. */
export function ordinaryBlock(r: Rand): BlockNode {
  const c = r.int(12)
  if (c <= 3) return line(r, 'paragraph')
  if (c <= 5) return line(r, 'heading')
  if (c === 6) return { type: 'codeBlock', text: r.pick(['x', 'a\nb', '', 'let y']) }
  if (c === 7) return { type: 'divider' }
  if (c === 8) return quote(...(r.int(3) === 0 ? [ordinaryList(r, true)] : Array.from({ length: 1 + r.int(3) }, () => line(r, 'paragraph'))))
  return ordinaryList(r, false)
}

/** A list of an ordinary text: items of a line (now and then a heading) and sometimes more paragraphs, a quote of paragraphs, or (not when `nested`) a list nested in it. */
export function ordinaryList(r: Rand, nested: boolean): BlockNode {
  const kind = r.pick(LIST_KINDS)
  const items = Array.from({ length: 1 + r.int(4) }, () => {
    const out: BlockNode[] = [line(r, r.int(10) === 0 ? 'heading' : 'paragraph')]
    if (r.int(4) === 0) out.push(...Array.from({ length: 1 + r.int(2) }, () => line(r, 'paragraph')))
    if (!nested && r.int(3) === 0) out.push(ordinaryList(r, true))
    else if (r.int(10) === 0) out.push(quote(...Array.from({ length: 1 + r.int(2) }, () => line(r, 'paragraph'))))
    return out
  })
  const out = list(kind, ...items)
  if (out.type === 'taskList') for (const it of out.items) it.checked = r.int(2) === 0
  if (out.type === 'orderedList' && r.int(3) === 0) out.start = 2 + r.int(20)
  return out
}

/** A list of 2 to 4 items, each a line and sometimes a nested list (to `depth` 2), a quote or a code block. */
export function nestedList(r: Rand, depth: number): BlockNode {
  if (GEN === 'ordinary') return ordinaryList(r, depth > 0)
  const kind = r.pick(LIST_KINDS)
  const items = Array.from({ length: 2 + r.int(3) }, (_, i) => {
    const blocks: BlockNode[] = r.int(6) === 0 ? [{ type: 'divider' }, line(r, 'paragraph')] : [line(r, 'paragraph')]
    const extra = r.int(5)
    if (extra <= 1 && depth < 2) blocks.push(nestedList(r, depth + 1))
    else if (extra === 2) blocks.push(quote(p(`q${i}`)))
    else if (extra === 3) blocks.push(r.int(2) === 0 ? { type: 'codeBlock', text: `c${i}` } : { type: 'divider' })
    return blocks
  })
  const out = list(kind, ...items)
  if (out.type === 'taskList') for (const it of out.items) it.checked = r.int(2) === 0
  if (out.type === 'orderedList' && r.int(6) === 0) out.start = MAX_LIST_START - r.int(3)
  return out
}

/** A compact text whose line breaks are sometimes "\r\n", with a lone "\r" now and then, spans and headings. */
export function compactText(r: Rand): TextSource | null {
  const n = 1 + r.int(4)
  // (A lone carriage return inside a line is possible only in a text from an early build: not an ordinary text.)
  const lines = Array.from({ length: n }, () => r.pick(GEN === 'ordinary' ? ['a', 'bc d', 'ef', '', 'gh'] : ['a', 'bc d', 'e\rf', '', 'gh']))
  let text = lines[0]!
  for (let i = 1; i < n; i++) text += r.pick(['\r\n', '\r\n', '\n']) + lines[i]
  const spans = text.length > 1 && r.int(2) === 0 ? [{ start: 0, end: 1 + r.int(text.length - 1), ...r.pick([{ bold: true }, { font: 'serif' as const }, { link: 'F1' }]) }] : undefined
  const headings = r.int(3) === 0 ? Array.from({ length: n }, () => r.pick([0, 0, 1, 2])) : undefined
  const record = canonicalTextContent({ text, spans, headings } as unknown as Record<string, unknown>)
  return record as TextSource | null
}

/** A selection on a text of `length` characters: a caret, a range within a line or across lines, or everything. */
export function selection(r: Rand, { doc, content }: ParsedText): [number, number] {
  const text = content.text
  const len = text.length
  // Sometimes a caret in a line in no list just before or after a list (a neighbouring list it must not join).
  const facts = lineFacts(doc)
  const inList = (f: LineFacts | undefined) => f !== undefined && f.around.some((a) => (LIST_KINDS as readonly string[]).includes(a))
  const nextToList = facts.map((f, i) => (!inList(f) && (inList(facts[i - 1]) || inList(facts[i + 1])) ? i : -1)).filter((i) => i >= 0)
  if (nextToList.length > 0 && r.int(4) === 0) {
    const i = r.pick(nextToList)
    const at = facts.slice(0, i).reduce((n, f) => n + f.text.length + 1, 0)
    return [at, at]
  }
  // Sometimes from the start of a line to the start of a later line that comes just after a divider.
  const tbs = textblocksOf(doc)
  const afterDivider = tbs.map((t, i) => (i > 0 && doc.resolve(t.pos).nodeBefore?.type === nodes.divider ? i : -1)).filter((i) => i > 0)
  if (afterDivider.length > 0 && r.int(4) === 0) {
    const i = r.pick(afterDivider)
    const j = r.int(i)
    const start = (k: number) => facts.slice(0, k).reduce((n, f) => n + f.text.length + 1, 0)
    return [start(j), start(i)]
  }
  const mode = r.int(4)
  if (mode === 0) {
    const at = r.int(len + 1)
    return [at, at]
  }
  if (mode === 3) return [0, len]
  const a = r.int(len + 1)
  const b = r.int(len + 1)
  return [Math.min(a, b), Math.max(a, b)]
}

/** A document from the generator: sometimes a code block next to a line with marks (the reviewer's shape). */
export function richSource(r: Rand): TextSource | null {
  const shapes: Array<() => BlockNode[]> = [
    () => [p('alpha'), { type: 'codeBlock', text: r.pick(['code', 'a\nb']) }, p('beta', { italic: true }), p('gamma')],
    // U2: a code block, then a quote holding an italic line and a second line.
    () => [{ type: 'codeBlock', text: 'alpha' }, quote(p('beta', { italic: true }), p('Tail'))],
    // U4: a code block, then a numbered list at the largest start.
    () => [{ type: 'codeBlock', text: 'alpha' }, numbered(MAX_LIST_START, [p('beta', { italic: true })], [p('next')])],
    () => [nestedList(r, 0)],
  ]
  const doc = GEN === 'ordinary' ? blocks(r, 1, 0, 1 + r.int(6)) : r.int(3) === 0 ? r.pick(shapes)() : blocks(r, 1, 0, 1 + r.int(5))
  if (r.int(5) === 0) doc.push(p())
  const raw = parseBlocks(doc)
  return raw && { text: '', blocks: raw }
}

/** Whether a numbered list's numbers come near the largest start that can be stored (a replacement may then be refused). */
export function nearListLimit(doc: PMNode): boolean {
  let near = false
  doc.descendants((n) => {
    if (n.type === nodes.orderedList && (n.attrs.start as number) + n.childCount > MAX_LIST_START - 50) near = true
    return !near
  })
  return near
}

/** For each UTF-16 unit of a document's text (null for a line break), its marks and font, and whether it sits in a code block or a heading. */
export function charMarks(doc: PMNode): Array<{ marks: string; code: boolean; heading: boolean } | null> {
  const out: Array<{ marks: string; code: boolean; heading: boolean } | null> = []
  textblocksOf(doc).forEach(({ node }, i) => {
    if (i > 0) out.push(null)
    node.forEach((child) => {
      const marks = child.marks.map((m) => (m.type.name === 'font' ? `font:${m.attrs.font as string}` : m.type.name === 'link' ? `link:${m.attrs.frame as string}` : m.type.name)).sort().join(',')
      const style = { marks, code: node.type.spec.code === true, heading: node.type === nodes.heading }
      for (let k = 0; k < (child.text ?? '').length; k++) {
        if (node.type.spec.code && child.text![k] === '\n') out.push(null)
        else out.push(style)
      }
    })
  })
  return out
}

/**
 * W1: every character that was in the text before an input and is still there afterwards keeps exactly
 * its marks and font (where it lands in a code block, it holds none; in a heading, no stored bold).
 * `shift(i)`: where the character at `i` is afterwards (null: it went).
 */
export function survivorsKeepMarks(before: PMNode, after: PMNode, shift: (i: number) => number | null): string | null {
  const was = charMarks(before)
  const is = charMarks(after)
  for (let i = 0; i < was.length; i++) {
    const a = was[i]
    const j = shift(i)
    if (!a || j === null) continue
    const b = is[j]
    if (!b) return `character ${i} is no longer a character at ${j}`
    if (b.code) continue
    const strip = (m: string, heading: boolean) => (heading ? m.split(',').filter((x) => x !== 'bold').join(',') : m)
    if (strip(a.marks, b.heading) !== strip(b.marks, b.heading)) return `character ${i} changed its marks: ${a.marks} -> ${b.marks}`
  }
  return null
}

/** The plain text of blocks, as storage reads it. */
export const textOfBlocks = (blocks: BlockNode[]): string => (canonicalTextContent({ text: '', blocks } as unknown as Record<string, unknown>) as TextContent | null)?.text ?? ''

// ---- Sweep 5: Yuriful's own copy pasted anywhere (rules 1 to 7) --------------------------------------

interface CopyRuleLine {
  text: string
  /** Where the line starts in the plain text. */
  from: number
  kind: string
  code: boolean
  /** The blocks around the line, outermost first: kind, where it starts, an item's tick, and the number an item of a numbered list is painted with (a numbered list: its start). */
  chain: Array<{ kind: string; at: number; checked: boolean | null; n: number | null }>
}

/** Every line of a document, a code block's code lines each a line. */
function copyRuleLinesOf(doc: PMNode): CopyRuleLine[] {
  const out: CopyRuleLine[] = []
  let from = 0
  for (const { node, pos } of textblocksOf(doc)) {
    const $p = doc.resolve(pos + 1)
    const chain = Array.from({ length: $p.depth - 1 }, (_, d) => {
      const node = $p.node(d + 1)
      const parent = $p.node(d)
      const n = node.type === nodes.orderedList ? (node.attrs.start as number) : parent.type === nodes.orderedList ? (parent.attrs.start as number) + $p.index(d) : null
      return { kind: node.type.name, at: $p.before(d + 1), checked: (node.attrs.checked as boolean | undefined) ?? null, n }
    })
    const kind = node.type.name + (node.type.name === 'heading' ? String(node.attrs.level) : '')
    const parts = node.type.spec.code ? node.textContent.split('\n') : [node.textContent]
    for (const text of parts) {
      out.push({ text, from, kind, code: node.type.spec.code === true, chain })
      from += text.length + 1
    }
  }
  return out
}

const copyRuleKinds = (l: CopyRuleLine) => l.chain.map((c) => c.kind).join('>')
const copyRuleItemOf = (l: CopyRuleLine) => [...l.chain].reverse().find((c) => c.kind === 'listItem' || c.kind === 'taskItem') ?? null
const copyRuleIsItem = (c: { kind: string }) => c.kind === 'listItem' || c.kind === 'taskItem'

/**
 * N3 and N6: a list the caret's line was not in keeps its start and every item's number, also when pasted
 * numbered items now stand directly against it (they are a list of their own beside it). N1: the caret's numbered
 * list keeps its own start, and its items after the caret stay in it (one list, numbered on), unless the paste
 * put a line that is not in that list between them. N5: an item not at the caret stays under its parent item,
 * when the pasted lines stay at the depth of the caret's item or deeper. `pasted`: the lines from the caret's
 * line to the end of the paste (null for words joining the caret's line).
 */
function numbersAndParents(dLines: CopyRuleLine[], rLines: CopyRuleLine[], ci: number, shift: number, pasted: CopyRuleLine[] | null, result: PMNode): string | null {
  const D = dLines[ci]!
  const map = (j: number) => (j <= ci ? j : j + shift)
  const caretLists = new Set(D.chain.filter((c) => c.kind.endsWith('List')).map((c) => c.at))
  const dItem = [...D.chain].reverse().find(copyRuleIsItem)
  const inCaretItem = (l: CopyRuleLine, j: number) => dItem !== undefined && j > ci && l.chain.some((c) => c.at === dItem.at)
  for (const [j, l] of dLines.entries()) {
    if (j === ci || inCaretItem(l, j)) continue
    const rl = rLines[map(j)]
    if (!rl) return `line "${l.text}" not at the caret is gone`
    const li = [...l.chain].reverse().find(copyRuleIsItem)
    const ri = [...rl.chain].reverse().find(copyRuleIsItem)
    const listOfL = li ? l.chain[l.chain.indexOf(li) - 1] : undefined
    if (li && li.n !== null && listOfL && !caretLists.has(listOfL.at) && ri?.n !== li.n) return `N3: line "${l.text}" of a list not at the caret is numbered ${ri?.n ?? 'nothing'}, not ${li.n}`
  }
  // N1.
  const dIdx = dItem ? D.chain.indexOf(dItem) : -1
  const dList = dIdx > 0 ? D.chain[dIdx - 1] : undefined
  if (dList && dList.kind === 'orderedList' && pasted) {
    const first = rLines[ci]!
    const fList = first.chain[dIdx - 1]
    if (fList && fList.kind === 'orderedList' && copyRuleKinds(first) === copyRuleKinds(D) && fList.n !== dList.n) return `N1: the caret's numbered list starts at ${fList.n}, not ${dList.n}`
    // (Numbered lists side by side, nothing else between them, where the caret's list was one.)
    const sideBySide = (p1: number, p2: number) => {
      const $1 = result.resolve(p1)
      const $2 = result.resolve(p2)
      if ($1.parent !== $2.parent || $2.index() <= $1.index()) return false
      for (let i = $1.index(); i <= $2.index(); i++) if ($1.parent.child(i).type !== nodes.orderedList) return false
      return true
    }
    for (const [j, l] of dLines.entries()) {
      if (j <= ci || inCaretItem(l, j) || l.chain[dIdx - 1]?.at !== dList.at) continue
      const rl = rLines[map(j)]!
      const now = rl.chain[dIdx - 1]
      if (fList && now && now.kind === 'orderedList' && now.at !== fList.at && sideBySide(fList.at, now.at)) return `N1: line "${l.text}" of the caret's numbered list is in a list of its own beside it`
    }
  }
  // N5.
  // (Only where every pasted line stays inside the caret's parent item: pasted items of an outer list come
  // between that item's lines, which then cannot all stay in it.)
  const parentAt = dIdx >= 2 ? rLines[ci]!.chain[dIdx - 2]?.at : undefined
  if (pasted && (dIdx < 0 || !pasted.every((l) => l.chain.length > dIdx && (parentAt === undefined || l.chain[dIdx - 2]?.at === parentAt)))) return null
  const firstLine = (lines: CopyRuleLine[], at: number) => lines.findIndex((x) => x.chain.some((c) => c.at === at && copyRuleIsItem(c)))
  for (const [j, l] of dLines.entries()) {
    if (j === ci || inCaretItem(l, j)) continue
    const items = l.chain.filter(copyRuleIsItem)
    if (items.length < 2) continue
    const parent = items[items.length - 2]!
    const rl = rLines[map(j)]!
    const ritems = rl.chain.filter(copyRuleIsItem)
    const rparent = ritems[ritems.length - 2]
    if (!rparent || firstLine(rLines, rparent.at) !== map(firstLine(dLines, parent.at))) return `N5: line "${l.text}" moved to another parent item`
  }
  return null
}

const fontOfMarks = (m: string, base: string) => m.split(',').find((x) => x.startsWith('font:'))?.slice(5) ?? base
const otherMarks = (m: string, heading: boolean) => m.split(',').filter((x) => x && !x.startsWith('font:') && !(heading && x === 'bold')).join(',')

/** Runs Sweep 5 (Yuriful's own copy pasted anywhere) for `mode` with a single reusable detached `EditorView`. */
export function runCopyAnywhereSweep(mode: GenMode) {
  return generating(mode, () => {
    const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
    const SEED = Number(env?.PASTE_RULE_SEED ?? 0x5a5a)
    const r = random(SEED + 13)
    const failures: string[] = []
    let cases = 0
    let multi = 0
    let accepted = 0
    const clipHarness = createClipboardHarness()
    try {
      for (let d = 0; d < 2000 && failures.length < 5; d++) {
        // (Ordinary texts: now and then an album review, numbered sides and a two-level track list.)
        const album = GEN === 'ordinary' && r.int(3) === 0
        const source = album ? albumSource(r) : r.int(6) === 0 ? compactText(r) : richSource(r)
        const dest = album ? albumSource(r) : r.int(8) === 0 ? ({ text: '' } as TextSource) : r.int(6) === 0 ? compactText(r) : richSource(r)
        const read = source && docFromText(source)
        const target = dest && docFromText(dest)
        if (!read || !target) continue
        const srcDoc = read.doc
        const srcText = plainTextOfDoc(srcDoc)
        if (srcText.includes('\r') || srcText.length < 2) continue
        let a = r.int(srcText.length + 1)
        let b = r.int(srcText.length + 1)
        // (In an album: whole numbered items, and some of the next, copied.)
        // (Numbered lines, checklist lines or nested tracks, by turns.)
        const pool = (l: CopyRuleLine, kind: number) => (kind === 0 ? l.chain.some((c) => c.kind === 'orderedList') : kind === 1 ? l.chain.some((c) => c.kind === 'taskList') : l.chain.length >= 4)
        const kind = r.int(3)
        const numbered = album ? copyRuleLinesOf(srcDoc).filter((l) => pool(l, kind)) : []
        if (numbered.length > 0) {
          const l1 = r.pick(numbered)
          const l2 = r.pick(numbered.filter((l) => l.from >= l1.from))
          a = l1.from
          b = r.int(2) === 0 ? l2.from + l2.text.length : l2.from + r.int(l2.text.length + 1)
        }
        if (a === b) continue
        if (a > b) [a, b] = [b, a]
        const srcBase = read.box.font ?? 'sans'
        // A copy starting at a numbered item painted past what storage keeps carries plain lines (P5): not this test's.
        const $a = srcDoc.resolve(posAtTextOffset(srcDoc, a))
        let unstorable = false
        for (let dd = 1; dd < $a.depth; dd++) if ($a.node(dd).type === nodes.orderedList && ($a.node(dd).attrs.start as number) + $a.index(dd) > MAX_LIST_START) unstorable = true
        if (unstorable) continue
        const destDoc = target.doc
        // (Numbered lists at the edge of what storage keeps fall back to plain lines, Y7: not this test's.)
        if (nearListLimit(srcDoc) || nearListLimit(destDoc)) continue
        const destText = plainTextOfDoc(destDoc)
        if (destText.includes('\r')) continue
        // (In an album: a caret in a numbered item, now and then.)
        const destNumbered = album && r.int(2) === 0 ? copyRuleLinesOf(destDoc).filter((l) => l.chain.some((c) => c.kind === 'orderedList')) : []
        const pickNumbered = destNumbered.length > 0 ? r.pick(destNumbered) : null
        const caretAt = pickNumbered ? pickNumbered.from + r.int(pickNumbered.text.length + 1) : r.int(destText.length + 1)
        const s = openParsed(target)
        s.select(caretAt, caretAt)
        const before = s.content()
        const destBase = target.box.font ?? 'sans'
        const dLines = copyRuleLinesOf(destDoc)
        const ci = dLines.findIndex((l) => caretAt >= l.from && caretAt <= l.from + l.text.length)
        if (ci < 0) continue // (a text that is only a divider has no line to put a caret in)
        const D = dLines[ci]!
        const head = D.text.slice(0, caretAt - D.from)
        const tail = D.text.slice(caretAt - D.from)
        // What was copied: the lines the selection covers, and which of its ends are open.
        const sLines = copyRuleLinesOf(srcDoc)
        const covered = sLines.filter((l) => l.from <= b && l.from + l.text.length >= a)
        const pieces = covered.map((l) => ({ line: l, text: l.text.slice(Math.max(0, a - l.from), Math.min(l.text.length, b - l.from)) }))
        if (pieces.length === 0) continue
        // Only the clipboard payload is used here. Reuse one detached view across the loop with
        // each source session's state and plugins, without rendering a static card on finish.
        const from = openParsed(read)
        from.select(a, b)
        const clip = clipHarness.copy(from.state)
        let broken: string | null = null
        try {
          s.paste(clip)
          cases++
          const result = s.state.doc
          const rText = plainTextOfDoc(result)
          const rLines = copyRuleLinesOf(result)
          const srcMarks = charMarks(srcDoc)
          const resMarks = charMarks(result)
          // Blocks nested past what storage keeps fall back to the plain lines (Y7).
          const deep = D.chain.length + Math.max(...pieces.map((pc) => pc.line.chain.length)) >= MAX_BLOCK_DEPTH
          if (!D.code && deep && rText === destText.slice(0, caretAt) + clip.text + destText.slice(caretAt)) {
            // (fell back)
          } else if (D.code) {
            // Into a code block: the plain text, as code.
            if (rText !== destText.slice(0, caretAt) + clip.text + destText.slice(caretAt)) broken = `into code: the text is ${JSON.stringify(rText)}`
          } else if (pieces.length === 1) {
            // Rule 1: words, joining the caret's line, in the font they were shown in (a code line's in Mono).
            const want = destText.slice(0, caretAt) + pieces[0]!.text + destText.slice(caretAt)
            if (rText !== want) broken = `words: the text is ${JSON.stringify(rText)}, not ${JSON.stringify(want)}`
            for (let i = 0; i < pieces[0]!.text.length && !broken; i++) {
              const sm = srcMarks[a + i]
              const rm = resMarks[caretAt + i]
              if (!sm || !rm || rm.code) continue
              const want = sm.code ? 'mono' : fontOfMarks(sm.marks, srcBase)
              if (fontOfMarks(rm.marks, destBase) !== want) broken = `word ${i}: font ${fontOfMarks(rm.marks, destBase)}, not ${want}`
              else if (!sm.code && otherMarks(sm.marks, sm.heading || rm.heading) !== otherMarks(rm.marks, sm.heading || rm.heading)) broken = `word ${i}: marks ${rm.marks}, not ${sm.marks}`
            }
            const caret = s.selection()
            if (!broken && caret.head !== caretAt + pieces[0]!.text.length) broken = `the caret is at ${caret.head}, not after the words`
            if (!broken) broken = numbersAndParents(dLines, rLines, ci, 0, null, result)
          } else {
            multi++
            const first = pieces[0]!
            const lastP = pieces[pieces.length - 1]!
            const firstOpen = a > first.line.from
            const lastOpen = b < lastP.line.from + lastP.line.text.length
            // Rules 3 and 5: an open part-line, or a plain top-level paragraph at an end, joins.
            const plain = (l: CopyRuleLine) => l.kind === 'paragraph' && l.chain.length === 0
            const firstJoins = firstOpen || plain(first.line)
            const lastJoins = lastOpen || plain(lastP.line)
            const want: Array<{ text: string; from: 'dest' | 'copy' | 'joinFirst' | 'joinLast'; line?: CopyRuleLine }> = []
            if (firstJoins) want.push({ text: head + first.text, from: 'joinFirst' })
            else {
              if (head) want.push({ text: head, from: 'joinFirst' })
              want.push({ text: first.text, from: 'copy', line: first.line })
            }
            for (const pc of pieces.slice(1, -1)) want.push({ text: pc.text, from: 'copy', line: pc.line })
            if (lastJoins) want.push({ text: lastP.text + tail, from: 'joinLast' })
            else {
              want.push({ text: lastP.text, from: 'copy', line: lastP.line })
              if (tail) want.push({ text: tail, from: 'joinLast' })
            }
            const expected = [...dLines.slice(0, ci).map((l) => l.text), ...want.map((w) => w.text), ...dLines.slice(ci + 1).map((l) => l.text)].join('\n')
            if (rText !== expected) broken = `the text is ${JSON.stringify(rText)}, not ${JSON.stringify(expected)}`
            else {
              const at = (i: number) => rLines[ci + i]!
              // Lines not at the caret keep their text, kind and blocks (rule 7); the rest of the caret's item goes with the continuation (rule 6).
              const shift = want.length - 1
              for (const [j, l] of dLines.entries()) {
                if (j === ci || broken) continue
                const rl = rLines[j < ci ? j : j + shift]!
                if (rl.kind !== l.kind || copyRuleKinds(rl) !== copyRuleKinds(l)) broken = `line "${l.text}" not at the caret became ${rl.kind} in ${copyRuleKinds(rl)} (was ${l.kind} in ${copyRuleKinds(l)})`
                const inCaretItem = copyRuleItemOf(D) && copyRuleItemOf(l) && copyRuleItemOf(l)!.at === copyRuleItemOf(D)!.at && j > ci
                if (!broken && !inCaretItem && copyRuleItemOf(l)?.checked !== copyRuleItemOf(rl)?.checked) broken = `line "${l.text}" not at the caret changed its tick`
              }
              // The joining lines take the kind of the caret's line (rule 3), both halves of the split line keep it (rule 6).
              for (const [i, w] of want.entries()) {
                if (broken) break
                const rl = at(i)
                if (w.from === 'joinFirst' || w.from === 'joinLast') {
                  if (rl.kind !== D.kind) broken = `the ${w.from === 'joinFirst' ? 'first' : 'last'} joined line is ${rl.kind}, not ${D.kind}`
                  else if (copyRuleKinds(rl) !== copyRuleKinds(D)) broken = `the ${w.from === 'joinFirst' ? 'first' : 'last'} joined line is in ${copyRuleKinds(rl)}, not ${copyRuleKinds(D)}`
                } else {
                  // Rule 4: a whole line arrives as its block, with the blocks around it, its own item with its tick.
                  const kindWanted = w.line!.code ? 'codeBlock' : w.line!.kind
                  if (rl.kind !== kindWanted) broken = `the whole line "${w.text}" is ${rl.kind}, not ${kindWanted}`
                  // (The blocks a whole line shares with a part-line that joins go where that part-line goes: only
                  // the blocks inside them come with it. So does the whole first line pasted at the start of a line of
                  // its kind in the same kinds of blocks, where a cut of it leaves the caret: it takes that line's place.)
                  const L = w.line!
                  const common = (end: CopyRuleLine) => {
                    let n = 0
                    while (n < L.chain.length && n < end.chain.length && L.chain[n]!.at === end.chain[n]!.at && L.chain[n]!.kind === end.chain[n]!.kind) n++
                    return n
                  }
                  const firstInPlace = !firstJoins && head === '' && first.line.kind === D.kind && copyRuleKinds(first.line) === copyRuleKinds(D)
                  const shared = Math.max(firstJoins || firstInPlace ? common(first.line) : 0, lastJoins ? common(lastP.line) : 0)
                  const around = L.chain.slice(shared).map((c) => c.kind).join('>')
                  const got = copyRuleKinds(rl)
                  // (In a quote, a pasted quote joins it: its leading quotes can be the caret's.)
                  const merged = D.chain.some((c) => c.kind === 'blockquote') ? around.replace(/^(blockquote>?)+/, '') : around
                  const holds = (want: string) => want === '' || got === want || got.endsWith(`>${want}`)
                  if (!broken && !holds(around) && !holds(merged)) broken = `the whole line "${w.text}" is in ${got}, not in ${around}`
                  const own = copyRuleItemOf(L)
                  if (!broken && own && L.chain.lastIndexOf(own) >= shared && copyRuleItemOf(rl) && copyRuleItemOf(rl)!.checked !== own.checked) broken = `the whole line "${w.text}" lost its tick`
                }
              }
              // Rule 6: the rest of the caret's item goes with what follows the caret.
              const dItem = copyRuleItemOf(D)
              const dDepth = dItem ? D.chain.indexOf(dItem) : -1
              if (!broken && dItem && want[want.length - 1]!.from === 'joinLast') {
                const holder = at(want.length - 1).chain[dDepth]
                for (const [j, l] of dLines.entries()) {
                  if (j <= ci || broken || l.chain[dDepth]?.at !== dItem.at) continue
                  const rl = rLines[j + shift]!
                  if (rl.chain[dDepth]?.at !== holder?.at) broken = `line "${l.text}" of the caret's item did not go with what follows the caret`
                }
              }
              // Rule 6: in a list, what follows the caret (with an open last part-line joined in front of it) is a
              // new unticked item, whatever the copied lines came from (lines of one item included): never pasted
              // back where they were copied here, so never kept in the caret's item.
              const lastLine = at(want.length - 1)
              // (When part of the caret's line is before the caret, and something follows it.)
              const itemBefore = (head.length > 0 || firstJoins) && want[0]!.from === 'joinFirst'
              const follows = want[want.length - 1]!.from === 'joinLast'
              if (!broken && itemBefore && follows && copyRuleItemOf(lastLine) && copyRuleItemOf(D) && copyRuleKinds(lastLine) === copyRuleKinds(D)) {
                if (copyRuleItemOf(lastLine)!.at === copyRuleItemOf(at(0))!.at) broken = 'what follows the caret is not a new item'
                else if (copyRuleItemOf(lastLine)!.checked === true) broken = 'the continuation is ticked'
              }
              // N1, N3, N5: the numbers of lists not at the caret, a numbered list joined as one, every item under its parent.
              const numbers = broken ? null : numbersAndParents(dLines, rLines, ci, shift, rLines.slice(ci, ci + want.length), result)
              // The one exception the anything run accepts (README, Known limits): a copy reaching into a list
              // nested three deep, pasted into a numbered list, can leave the copied items of its outer lists a
              // numbered list of their own beside the caret's (N1). Nothing is lost: the text was compared above,
              // and the record, the caret, the marks and one undo are still checked.
              if (numbers && GEN === 'anything' && numbers.startsWith('N1:') && pieces.some((pc) => pc.line.chain.filter((c) => c.kind.endsWith('List')).length >= 3)) accepted++
              else if (numbers) broken = numbers
              // Rule 7: the caret ends after the paste.
              const caret = s.selection()
              const endLine = want[want.length - 1]!.from === 'joinLast' && lastJoins ? at(want.length - 1) : at(want.length - 1 - (want[want.length - 1]!.from === 'joinLast' ? 1 : 0))
              const caretWanted = lastJoins ? endLine.from + lastP.text.length : endLine.from + endLine.text.length
              if (!broken && caret.head !== caretWanted) broken = `the caret is at ${caret.head}, not ${caretWanted}`
              // Rules 1 and 7: each pasted character keeps its marks and the font it was shown in.
              let si = a
              for (const [i, w] of want.entries()) {
                if (broken) break
                const rl = at(i)
                const start = w.from === 'joinFirst' ? head.length : 0
                const n = w.from === 'joinFirst' ? (firstJoins ? first.text.length : 0) : w.from === 'joinLast' ? (lastJoins ? lastP.text.length : 0) : w.text.length
                if (w.from === 'joinLast' && !lastJoins) continue
                for (let c = 0; c < n && !broken; c++) {
                  while (srcMarks[si] === null) si++
                  const sm = srcMarks[si]!
                  const rm = resMarks[rl.from + start + c]!
                  si++
                  if (!rm || rm.code) continue
                  const fw = sm.code ? 'mono' : fontOfMarks(sm.marks, srcBase)
                  if (fontOfMarks(rm.marks, destBase) !== fw) broken = `character ${c} of "${w.text}": font ${fontOfMarks(rm.marks, destBase)}, not ${fw}`
                  else if (!sm.code && otherMarks(sm.marks, rm.heading || sm.heading) !== otherMarks(rm.marks, rm.heading || sm.heading)) broken = `character ${c} of "${w.text}": marks ${rm.marks}, not ${sm.marks}`
                }
                if (w.from === 'joinFirst' && !firstJoins) continue
                while (si < srcMarks.length && srcMarks[si] === null) si++
              }
            }
          }
          if (!broken) {
            s.undo()
            // (An old text's stored line breaks go once it is edited: there the documents are compared.)
            const beforeJson = JSON.stringify(before)
            if (beforeJson.includes('\\r') ? !s.state.doc.eq(destDoc) : JSON.stringify(s.content()) !== beforeJson) broken = 'one undo does not restore the destination'
          }
        } catch (e) {
          broken = `threw ${String(e)}`
        }
        if (broken) failures.push(`seed ${SEED}, document ${d}, [${a}, ${b}] to ${caretAt}: ${broken}\n  source: ${JSON.stringify(source)}\n  destination: ${JSON.stringify(dest)}`)
      }
    } finally {
      clipHarness.destroy()
    }
    if (failures.length > 0) console.log(failures.join('\n'))
    console.log(`the rule at the caret: ${cases} pastes (seed ${SEED}), ${multi} across lines${GEN === 'anything' ? `, ${accepted} accepted as the listed exception (a copy from a list nested three deep: N1)` : ''}`)
    expect(failures, failures[0]).toEqual([])
    expect(cases).toBeGreaterThan(1000)
  })
}
