import { describe, expect, it, vi } from 'vitest'
import { TextSelection } from 'prosemirror-state'
import type { Node as PMNode } from 'prosemirror-model'
import { canonicalTextContent, parseBlocks } from '../model/textDoc.ts'
import type { TextContent } from '../model/textDoc.ts'
import type { BlockNode, InlineRun, TextSpan } from '../model/types.ts'
import { textClipboard } from './textSession.ts'
import type { EditSession } from './textSession.ts'
import { linkOf, plainTextOfDoc, textblocksOf } from './textSchema.ts'
import { insert, open, press, type } from './testing/textHarness.ts'

vi.setConfig({ testTimeout: 120_000 })

/**
 * Links in the text engine (rules L4 to L9): the mark is not inclusive, every edit keeps the link of
 * every character it does not replace, what comes in is linked only as ProseMirror links text
 * with a mark that is not inclusive, and the link commands on a range, at a caret and on code.
 */

const p = (...runs: InlineRun[]): BlockNode => ({ type: 'paragraph', content: runs })
const REVIEW = '리뷰 track-by-track notes 끝'
const linked = (link = 'F1'): TextSpan[] => [{ start: 3, end: 23, link }]

function stored(s: EditSession): TextContent {
  const c = s.content()
  expect(canonicalTextContent(c as unknown as Record<string, unknown>)).toStrictEqual(c)
  if (c.blocks) expect(parseBlocks(c.blocks)).not.toBeNull()
  return c
}

/** The link of every UTF-16 unit of a document's plain text (null at a line break, also one inside a code block). */
function unitLinks(doc: PMNode): Array<string | null | undefined> {
  const out: Array<string | null | undefined> = []
  textblocksOf(doc).forEach(({ node }, i) => {
    if (i > 0) out.push(null)
    node.forEach((child) => {
      const t = child.text ?? ''
      for (let k = 0; k < t.length; k++) out.push(node.type.spec.code && t[k] === '\n' ? null : linkOf(child.marks))
    })
  })
  return out
}

describe('the link mark (L4)', () => {
  it('is not inclusive: typing at either end of a link is not linked, typing inside it is', () => {
    const s = open({ text: REVIEW, spans: linked() }, { caret: 23 })
    type(s, 'X')
    s.select(3)
    type(s, 'Y')
    s.select(10)
    type(s, 'Z')
    expect(stored(s)).toEqual({ text: '리뷰 Ytrack-Zby-track notesX 끝', spans: [{ start: 4, end: 25, link: 'F1' }] })
  })

  it('Enter inside a link leaves two links; Backspace and Delete keep the links of what is left', () => {
    const s = open({ text: REVIEW, spans: linked() }, { caret: 9 })
    press(s, 'Enter')
    // (The line break between two linked characters carries the link, as it carries a shared font.)
    expect(stored(s)).toEqual({ text: '리뷰 track-\nby-track notes 끝', spans: [{ start: 3, end: 24, link: 'F1' }] })
    press(s, 'Backspace')
    press(s, 'Backspace')
    s.select(22)
    press(s, 'Delete')
    expect(stored(s)).toEqual({ text: '리뷰 trackby-track notes끝', spans: [{ start: 3, end: 22, link: 'F1' }] })
  })

  it('a pasted plain word is linked inside a link, not at its edges; pasted HTML (also a card copied in Yuriful) brings no link', () => {
    const s = open({ text: REVIEW, spans: linked() }, { caret: 9 })
    s.paste({ text: 'P', plain: true })
    s.select(24)
    s.paste({ text: 'Q', plain: true })
    expect(stored(s)).toEqual({ text: '리뷰 track-Pby-track notesQ 끝', spans: [{ start: 3, end: 24, link: 'F1' }] })
    // Yuriful's own copy of linked words, pasted in another text: words and marks, never the link.
    const copied = textClipboard([{ text: '', blocks: [p({ text: 'Side A', link: 'F2', bold: true }), p({ text: 'x' })] }])!
    expect(copied.html).toContain('data-link="F2"')
    const html = copied.html
    const dest = open({ text: 'Notes: ' }, { caret: 7 })
    dest.paste({ html, text: 'Side A\nx' })
    expect(JSON.stringify(stored(dest))).not.toContain('link')
  })

  it('a line made a code block loses its links, as it loses its marks', () => {
    const s = open({ text: REVIEW, spans: linked() }, { caret: 5 })
    s.toggleBlock('codeBlock')
    expect(stored(s).blocks).toEqual([{ type: 'codeBlock', text: REVIEW }])
  })
})

describe('the link commands (L7, L8, L9)', () => {
  it('links a range, replacing other links, leaving code blocks alone; the selection stays', () => {
    const s = open({ text: '', blocks: [p({ text: 'Side A ' }, { text: 'Butterfly', link: 'F2' }), { type: 'codeBlock', text: 'const x' }, p({ text: '날개' })] })
    s.select(0, s.content().text.length)
    const before = s.selection()
    expect(s.links()).toEqual({ links: ['F2'], canLink: true })
    expect(s.setLink('F1')).toBe(true)
    expect(stored(s).blocks).toEqual([p({ text: 'Side A Butterfly', link: 'F1' }), { type: 'codeBlock', text: 'const x' }, p({ text: '날개', link: 'F1' })])
    expect(s.selection()).toEqual(before)
    expect(s.setLink('F1')).toBe(false) // nothing would change: nothing changes
  })

  it('with only a caret: inside a link, the whole link is retargeted or removed; at its edge or outside, nothing', () => {
    const s = open({ text: 'a Butterfly b', spans: [{ start: 2, end: 6, link: 'F1' }, { start: 6, end: 11, link: 'F1', bold: true }] }, { caret: 4 })
    expect(s.links()).toEqual({ links: ['F1'], canLink: true })
    expect(s.setLink('F2')).toBe(true)
    expect(stored(s).spans).toEqual([{ start: 2, end: 6, link: 'F2' }, { start: 6, end: 11, bold: true, link: 'F2' }])
    s.select(2)
    expect(s.links()).toEqual({ links: [], canLink: false })
    expect(s.setLink('F3')).toBe(false)
    expect(s.setLink(null)).toBe(false)
    s.select(11)
    expect(s.setLink(null)).toBe(false)
    s.select(8)
    expect(s.setLink(null)).toBe(true)
    expect(stored(s).spans).toEqual([{ start: 6, end: 11, bold: true }])
  })

  it('removes only the links of the range’s characters, splitting a link', () => {
    const s = open({ text: REVIEW, spans: linked() })
    s.select(9, 12)
    expect(s.setLink(null)).toBe(true)
    expect(stored(s).spans).toEqual([{ start: 3, end: 9, link: 'F1' }, { start: 12, end: 23, link: 'F1' }])
  })

  it('is an in-edit undo step of its own, between typing before and after it', () => {
    const s = open({ text: REVIEW }, { caret: 26 })
    type(s, 'x')
    s.select(3, 23)
    s.setLink('F1')
    s.select(27)
    type(s, 'y')
    s.undo()
    expect(stored(s)).toEqual({ text: `${REVIEW}x`, spans: linked() })
    s.undo()
    expect(stored(s)).toEqual({ text: `${REVIEW}x` })
    s.undo()
    expect(stored(s)).toEqual({ text: REVIEW })
    s.redo()
    s.redo()
    expect(stored(s)).toEqual({ text: `${REVIEW}x`, spans: linked() })
  })

  it('changes no words, other marks or caret when a link is added or removed', () => {
    const s = open({ text: 'Bold 나비 words', spans: [{ start: 0, end: 4, bold: true }, { start: 5, end: 7, italic: true, font: 'serif' }] })
    s.select(2, 7)
    s.setLink('F1')
    s.setLink(null)
    expect(stored(s)).toEqual({ text: 'Bold 나비 words', spans: [{ start: 0, end: 4, bold: true }, { start: 5, end: 7, font: 'serif', italic: true }] })
    expect(s.selection()).toMatchObject({ from: 2, to: 7 })
  })
})

// ---- seeded: every input keeps every surviving link; what comes in follows ProseMirror's rule (L5) ----

function random(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]! }
}
type Rand = ReturnType<typeof random>

function line(r: Rand): InlineRun[] {
  return Array.from({ length: 1 + r.int(3) }, () => {
    const run: InlineRun = { text: r.pick(['ab', '나비', 'c d', 'ef', '🎵x']) }
    if (r.int(2)) run.link = r.pick(['F1', 'F2'])
    if (r.int(4) === 0) run.bold = true
    if (r.int(6) === 0) run.font = 'serif'
    return run
  })
}

function source(r: Rand): { text: string; blocks?: BlockNode[] } {
  const lines = Array.from({ length: 1 + r.int(3) }, () => line(r))
  if (r.int(2) === 0) {
    const c = canonicalTextContent({ text: '', blocks: lines.map((runs) => p(...runs)) } as unknown as Record<string, unknown>)!
    return c
  }
  const blocks: BlockNode[] = lines.map((runs, i) => (i === 1 ? { type: 'bulletList', items: [{ blocks: [p(...runs)] }] } : i === 2 ? { type: 'blockquote', blocks: [p(...runs)] } : p(...runs)))
  if (r.int(3) === 0) blocks.push({ type: 'codeBlock', text: 'co\nde' })
  return { text: '', blocks: parseBlocks(blocks)! }
}

const INPUTS = ['type', 'paste', 'paste lines', 'Enter', 'Backspace', 'Delete', 'composition'] as const

function applyInput(s: EditSession, input: (typeof INPUTS)[number]) {
  if (input === 'type') type(s, 'QR')
  else if (input === 'paste') s.paste({ text: 'P', plain: true })
  else if (input === 'paste lines') s.paste({ text: 'P1\nP2', plain: true })
  else if (input === 'composition') {
    s.compositionStart()
    insert(s, 'か', true)
    s.compositionEnd()
  } else press(s, input)
}

/** What a character typed or pasted at [from, to) of a text gets, by ProseMirror's rule for a mark that is not inclusive. */
function incoming(was: ReadonlyArray<string | null | undefined>, from: number, to: number): string | undefined {
  const at = (k: number) => (k < 0 || k >= was.length || was[k] === null ? undefined : (was[k] ?? undefined))
  if (from === to) return at(from - 1) === at(from) ? at(from) : undefined
  return at(from) === at(to) ? at(from) : undefined
}

export function checkLinkRule(seed: number, docs: number): string[] {
  const r = random(seed)
  const failures: string[] = []
  for (let d = 0; d < docs; d++) {
    const src = source(r)
    for (const input of INPUTS) {
      const s = open(src)
      const len = s.content().text.length
      const a = r.int(len + 1)
      const b = r.int(3) === 0 ? a : Math.min(len, a + r.int(6))
      s.select(a, b)
      const { from, to } = s.selection()
      if (!(s.state.selection instanceof TextSelection)) continue
      const beforeDoc = s.state.doc
      const was = unitLinks(beforeDoc)
      const old = plainTextOfDoc(beforeDoc)
      applyInput(s, input)
      const c = s.content()
      if (canonicalTextContent(c as unknown as Record<string, unknown>) === null) {
        failures.push(`seed ${seed} doc ${d} ${input} [${from},${to}]: does not load`)
        continue
      }
      const now = plainTextOfDoc(s.state.doc)
      const is = unitLinks(s.state.doc)
      // The inserted part: what is between the untouched head and tail.
      const tail = old.length - to
      if (!now.startsWith(old.slice(0, from)) || !now.endsWith(old.slice(to)) || now.length - tail < from) continue // (an input that rearranged lines: not this rule's case)
      const insertedEnd = now.length - tail
      const expected = incoming(was, from, to)
      for (let k = 0; k < now.length; k++) {
        const want = k < from ? was[k] : k >= insertedEnd ? was[k - insertedEnd + to] : is[k] === null ? null : expected
        if (want === null || is[k] === null) continue
        // Over a selection across lines, what comes in takes no marks at all on some paths (bold neither): never a link beyond the rule.
        const acrossLines = old.slice(from, to).includes('\n')
        const inserted = k >= from && k < insertedEnd
        if (acrossLines && inserted && is[k] === undefined) continue
        if ((want ?? undefined) !== (is[k] ?? undefined)) {
          failures.push(`seed ${seed} doc ${d} ${input} over [${from},${to}] of ${JSON.stringify(old)}: unit ${k} of ${JSON.stringify(now)} links ${is[k]}, not ${want}\n  source: ${JSON.stringify(src)}`)
          break
        }
      }
    }
  }
  return failures
}

describe('every input keeps every surviving link, and what comes in follows the rule (seeded, L5)', () => {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  const first = Number(env?.LINK_RULE_SEED ?? 0x1e1e)
  const count = Number(env?.LINK_RULE_SEEDS ?? 3)
  it(`holds on compact and rich texts, ${count} seed(s) from ${first}`, () => {
    const failures: string[] = []
    for (let seed = first; seed < first + count; seed++) failures.push(...checkLinkRule(seed, 40))
    expect(failures.slice(0, 5)).toEqual([])
  })
})
