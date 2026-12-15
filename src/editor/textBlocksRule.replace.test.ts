// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Node as PMNode } from 'prosemirror-model'
import { NodeSelection } from 'prosemirror-state'
import { canonicalTextContent, MAX_LIST_START, MAX_TEXT_LENGTH, parseBlocks } from '../model/textDoc.ts'
import type { BlockNode, InlineRun } from '../model/types.ts'
import type { EditSession } from './textSession.ts'
import { docFromText, isListType, nodes, plainTextOfDoc, posAtTextOffset, textblocksOf } from './textSchema.ts'
import { boxCommandContent, toggleBlockKind } from './textRules.ts'
import { insert, open, press, type } from './testing/textHarness.ts'
import {
  checkRule,
  content,
  dividers,
  generating,
  lineFacts,
  list,
  LIST_KINDS,
  MODES,
  nearListLimit,
  numbered,
  openParsed,
  p,
  paintedOf,
  quote,
  random,
  richSource,
  sameAround,
  selectDivider,
  survivorsKeepMarks,
} from './testing/textBlocksRule.testkit.ts'
import type { LineFacts } from './testing/textBlocksRule.testkit.ts'

// The randomised tests here take about two seconds each on an idle machine and several times that
// while other work is running: they are never to fail for being slow.
vi.setConfig({ testTimeout: 60_000 })

// ---- T1: typing, pasting, Enter, Backspace, Delete and a composition over any selection -------------------

type Input = 'type' | 'paste' | 'paste lines' | 'Enter' | 'Backspace' | 'Delete' | 'composition'
const INPUTS: readonly Input[] = ['type', 'paste', 'paste lines', 'Enter', 'Backspace', 'Delete', 'composition']

/** Applies one input to the selection of `s`; returns what it means to put in place of the selection (Enter: a line break, or none when it takes an emptied item or quote line out instead). */
function apply(s: EditSession, input: Input): string[] {
  switch (input) {
    case 'type':
      type(s, 'QRS')
      return ['QRS']
    case 'paste':
      s.paste({ text: 'P' })
      return ['P']
    case 'paste lines':
      s.paste({ text: 'P1\nP2' })
      return ['P1\nP2']
    case 'Enter':
      press(s, 'Enter')
      return ['\n', '']
    case 'Backspace':
    case 'Delete':
      press(s, input)
      return ['']
    case 'composition':
      s.compositionStart()
      insert(s, 'か', true)
      s.compositionEnd()
      return ['か']
  }
}

/** A line's kind and the blocks around it, outermost last: `paragraph/listItem/bulletList`. */
function kindAt(doc: PMNode, offset: number): string {
  if (textblocksOf(doc).length === 0) return '(no line left)'
  const $p = doc.resolve(posAtTextOffset(doc, offset))
  // A heading's level follows the line-level rule (`headingsAfterEdit`): heading and paragraph are one kind here.
  return [$p.parent.type.spec.code ? 'code' : 'line', ...Array.from({ length: Math.max(0, $p.depth - 1) }, (_, d) => $p.node($p.depth - 1 - d).type.name)].join('/')
}

/**
 * Checks one input over a selected divider (`s` has it selected): Backspace or Delete removes it and
 * leaves a caret where it was, the text unchanged; anything else puts a line in its place holding the
 * input (Enter: an empty line), caret after it. One undo brings the divider back.
 */
function checkDividerReplacement(s: EditSession, input: Input): string | null {
  const before = s.content()
  const beforeJson = JSON.stringify(before)
  const doc = s.state.doc
  const old = plainTextOfDoc(doc)
  const at = (s.state.selection as NodeSelection).from
  const facts = lineFacts(doc)
  const next = textblocksOf(doc).findIndex((t) => t.pos > at)
  const startOf = (k: number) => facts.slice(0, k).reduce((n, f) => n + f.text.length + 1, 0)
  const lineStart = next >= 0 ? startOf(next) : null
  const count = dividers(doc).length
  const meant = apply(s, input)
  const after = s.content()
  if (canonicalTextContent(after as unknown as Record<string, unknown>) === null || (after.blocks && parseBlocks(after.blocks) === null)) return 'the result does not load'
  // W5: a divider with a divider (or nothing) on each side, and one at least, leaves an empty line when it goes.
  const $d = doc.resolve(at)
  const nb = (i: number) => (i >= 0 && i < $d.parent.childCount ? $d.parent.child(i) : null)
  const isDiv = (n: PMNode | null) => n !== null && n.type === nodes.divider
  const alone = (nb($d.index() - 1) === null || isDiv(nb($d.index() - 1))) && (nb($d.index() + 1) === null || isDiv(nb($d.index() + 1))) && (isDiv(nb($d.index() - 1)) || isDiv(nb($d.index() + 1)))
  const deleted = (input === 'Backspace' || input === 'Delete') && !alone
  const line = input === 'Enter' || input === 'Backspace' || input === 'Delete' ? '' : meant[0]!
  const hasLines = textblocksOf(doc).length > 0
  const want = deleted ? old : lineStart !== null ? `${old.slice(0, lineStart)}${line}\n${old.slice(lineStart)}` : hasLines ? `${old}\n${line}` : line
  const now = plainTextOfDoc(s.state.doc)
  if (now !== want) return `the text is ${JSON.stringify(now)}, not ${JSON.stringify(want)}`
  if (after.blocks && after.text !== now) return 'the stored text is not the text shown'
  if (dividers(s.state.doc).length !== count - 1) return 'the divider is still there'
  const added = deleted ? 0 : line.length + 1
  const marksBroken = survivorsKeepMarks(doc, s.state.doc, (i) => (lineStart === null || i < lineStart ? i : i + added))
  if (marksBroken) return marksBroken
  const sel = s.selection()
  if (sel.anchor !== sel.head) return `the selection is ${sel.anchor} to ${sel.head}, not a caret`
  const caret = deleted ? (lineStart ?? old.length) : (lineStart ?? (hasLines ? old.length + 1 : 0)) + line.length
  if (sel.head !== caret) return `the caret is at ${sel.head}, not ${caret}`
  s.undo()
  const undoneJson = JSON.stringify(s.content())
  if (undoneJson !== beforeJson) return `one undo did not give back the stored record: ${beforeJson} -> ${undoneJson}`
  if (dividers(s.state.doc).length !== count) return 'undo did not bring the divider back'
  return null
}

/** For each line, the position of the nearest list around it (null in none): which list it is in. */
function listPositions(doc: PMNode): Array<number | null> {
  return textblocksOf(doc).map(({ pos }) => {
    const $p = doc.resolve(pos + 1)
    for (let d = $p.depth - 1; d > 0; d--) if (isListType($p.node(d).type)) return $p.before(d)
    return null
  })
}

/** The positions of every list around line `line`. */
function allListPositions(doc: PMNode, line: number): number[] {
  const t = textblocksOf(doc)[line]
  if (!t) return []
  const $p = doc.resolve(t.pos + 1)
  const out: number[] = []
  for (let d = $p.depth - 1; d > 0; d--) if (isListType($p.node(d).type)) out.push($p.before(d))
  return out
}

/** How many inputs the replacement test saw refused whole (a stored limit). */
let replacementsRefused = 0

/** Checks one input over the selection `s` has; a description of the first way it went wrong, or null. */
function checkReplacement(s: EditSession, input: Input): string | null {
  const before = s.content()
  const beforeJson = JSON.stringify(before)
  const beforeDoc = s.state.doc
  const rich = before.blocks !== undefined
  const old = plainTextOfDoc(beforeDoc)
  const { from, to, anchor, head } = s.selection()
  const startKind = kindAt(beforeDoc, from)
  const meant = apply(s, input)
  const after = s.content()
  if (canonicalTextContent(after as unknown as Record<string, unknown>) === null || (after.blocks && parseBlocks(after.blocks) === null)) return 'the result does not load'
  const now = plainTextOfDoc(s.state.doc)
  // Refused whole: allowed only where a stored limit explains it (a list start past 999,999,999).
  const kept = s.selection()
  const afterJson = JSON.stringify(after)
  if (afterJson === beforeJson && kept.anchor === anchor && kept.head === head && kept.anchor !== kept.head) {
    const sel = kept
    replacementsRefused++
    if (!nearListLimit(beforeDoc)) return `nothing changed, and no stored limit explains it (text ${JSON.stringify(now)})`
    return sel.anchor === anchor && sel.head === head ? null : 'refused, but the selection moved'
  }
  if (after.blocks && after.text !== now) return 'the stored text is not the text shown'
  const which = meant.find((text) => now === old.slice(0, from) + text + old.slice(to))
  if (which === undefined) return `the text is ${JSON.stringify(now)}, not ${meant.map((t) => JSON.stringify(old.slice(0, from) + t + old.slice(to))).join(' or ')}`
  const sel = s.selection()
  if (sel.anchor !== sel.head) return `the selection is ${sel.anchor} to ${sel.head}, not a caret`
  // Enter that takes an emptied nested item out of an item with no line of its own (ProseMirror then adds the line) leaves the caret before that line.
  if (sel.head !== from + which.length && !(input === 'Enter' && sel.head === from)) return `the caret is at ${sel.head}, not ${from + which.length}`
  // W1: the characters outside the selection keep their marks and fonts (in a text with blocks: a text
  // without them keeps the earlier canvas's styling of Enter and paste over a selection, U1).
  const delta = which.length - (to - from)
  const marksBroken = !rich ? null : survivorsKeepMarks(beforeDoc, s.state.doc, (i) => (i < from ? i : i >= to ? i + delta : null))
  if (marksBroken) return marksBroken
  // In a text with blocks, the two ends become one line of the kind the selection started in, in its place.
  // (Enter is judged on its deletion: after it, Enter's own rules at the caret may move that line.)
  if (rich && input !== 'Enter' && kindAt(s.state.doc, from) !== startKind) return `the joined line is ${kindAt(s.state.doc, from)}, not ${startKind} where the selection started`
  if (rich && input !== 'Enter') {
    // The lines before the selection, the joined line (the line the selection started on: its item with
    // its tick, its list and painted number, its quote) and every line after the selection keep their
    // blocks, ticks and painted numbers. (Enter is judged on its deletion, which Backspace and Delete
    // check: after it, Enter's own rules at the caret may lift or renumber the item it is in.)
    const was = lineFacts(beforeDoc)
    const is = lineFacts(s.state.doc)
    const lineOf = (facts: LineFacts[], offset: number) => {
      let at = 0
      for (let i = 0; i < facts.length; i++) {
        if (offset <= at + facts[i]!.text.length) return i
        at += facts[i]!.text.length + 1
      }
      return facts.length - 1
    }
    const startLine = lineOf(was, from)
    const endLine = lineOf(was, to)
    const same = (a: LineFacts, b: LineFacts | undefined) => b !== undefined && sameAround(a.around, b.around) && (a.painted === null || a.painted === b.painted)
    for (let i = 0; i < startLine; i++) if (!same(was[i]!, is[i]) || was[i]!.text !== is[i]!.text) return `line ${i} before the selection changed: ${JSON.stringify(was[i])} -> ${JSON.stringify(is[i])}`
    {
      const a = was[startLine]!
      const b = is[startLine]
      if (!b || !sameAround(a.around, b.around) || a.painted !== b.painted) return `the joined line is not the line the selection started on: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`
      // Lines after the selection keep their blocks and ticks and stay in the list they were in: a line
      // in the list the selection started in stays in the joined line's list (numbered on from it); any
      // other stays out of it, with the number it was painted with.
      const wasList = listPositions(beforeDoc)
      const isList = listPositions(s.state.doc)
      const startLists = new Set(allListPositions(beforeDoc, startLine))
      const joinedLists = new Set(allListPositions(s.state.doc, startLine))
      const tail = was.length - 1 - endLine
      for (let k = 1; k <= tail; k++) {
        const x = was[was.length - k]!
        const y = is[is.length - k]
        if (!y || !sameAround(x.around, y.around) || x.text !== y.text || x.kind !== y.kind) return `line ${was.length - k} after the selection changed: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`
        const w = wasList[was.length - k]!
        const v = isList[is.length - k]!
        const inStart = w === null ? startLists.size === 0 : startLists.has(w)
        const inJoined = v === null ? joinedLists.size === 0 : joinedLists.has(v)
        if (inStart ? !inJoined : (inJoined && v !== null) || (x.painted !== null && x.painted !== y.painted)) return `line ${was.length - k} after the selection left its list or its number: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`
      }
    }
  }
  s.undo()
  // A composition over a selection in a text without blocks keeps ProseMirror's usual grouping: its deletion can be an undo step of its own.
  let undoneJson = JSON.stringify(s.content())
  if (!rich && input === 'composition' && undoneJson !== beforeJson) {
    s.undo()
    undoneJson = JSON.stringify(s.content())
  }
  if (undoneJson !== beforeJson) return `one undo did not give back the stored record: ${beforeJson} -> ${undoneJson}`
  return null
}

describe('T1: typing, pasting, Enter, Backspace, Delete and a composition over a selection', () => {
  it('the reviewer\'s case: `alpha` as a code block, the selection from its start to the start of the italic `beta`, `XYZ` typed: every key kept, the caret after them', () => {
    for (const backward of [false, true]) {
      const s = open({ text: '', blocks: [p('alpha'), p('beta', { italic: true }), p('gamma')] })
      s.select(0, 6)
      s.toggleBlock('codeBlock')
      expect(s.selection()).toMatchObject({ from: 0, to: 6 })
      if (backward) s.select(6, 0)
      type(s, 'XYZ')
      expect(content(s)).toStrictEqual({ text: 'XYZbeta\ngamma', blocks: [{ type: 'codeBlock', text: 'XYZbeta' }, p('gamma')] })
      expect(s.selection()).toMatchObject({ anchor: 3, head: 3 })
    }
  })

  it('each input over a selection from a code block into a line with marks, and the other way: exact text, a caret after it, one undo back', () => {
    for (const input of INPUTS) {
      for (const [a, b] of [
        [2, 8],
        [8, 2],
        [0, 6],
        [3, 12],
      ] as const) {
        const s = open({ text: '', blocks: [{ type: 'codeBlock', text: 'alpha' }, p('beta', { italic: true }), p('gamma', { bold: true })] })
        s.select(a, b)
        expect(checkReplacement(s, input), `${input} over [${a}, ${b}]`).toBeNull()
        const t = open({ text: '', blocks: [p('alpha', { italic: true }), { type: 'codeBlock', text: 'beta' }, p('gamma')] })
        t.select(a, b)
        expect(checkReplacement(t, input), `${input} over [${a}, ${b}], code second`).toBeNull()
      }
    }
  })

  for (const mode of MODES) {
    it(`holds for random selections over random rich texts, every input (seeded) (${mode} texts)`, () =>
      generating(mode, () => {
        const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
        const SEED = Number(env?.REPLACE_RULE_SEED ?? 0x7171)
        const r = random(SEED)
        const failures: string[] = []
        let applied = 0
        let atLineStart = 0
        let dividerInputs = 0
        for (let d = 0; d < 250 && failures.length < 5; d++) {
          const source = richSource(r)
          const read = source && docFromText(source)
          if (!read) continue
          const text = plainTextOfDoc(read.doc)
          if (text.length === 0) continue
          // A divider selected on its own, every input.
          const divs = dividers(read.doc)
          if (divs.length > 0) {
            const at = r.pick(divs)
            for (const input of INPUTS) {
              const s = openParsed(read)
              selectDivider(s, at)
              let broken: string | null
              try {
                broken = checkDividerReplacement(s, input)
              } catch (e) {
                broken = `threw ${String(e)}`
              }
              applied++
              dividerInputs++
              if (broken) failures.push(`seed ${SEED}, document ${d}, ${input} over the divider at ${at}: ${broken}\n  source: ${JSON.stringify(source)}`)
            }
          }
          for (let k = 0; k < 2; k++) {
            let a = r.int(text.length + 1)
            let b = r.int(text.length + 1)
            // Sometimes ending exactly at the start of a line.
            const starts = [...text.matchAll(/\n/g)].map((m) => m.index! + 1)
            if (starts.length > 0 && r.int(3) === 0) {
              b = r.pick(starts)
              atLineStart++
            }
            if (a === b) a = a > 0 ? a - 1 : Math.min(text.length, a + 1)
            if (a === b) continue
            const [anchor, head] = r.int(2) === 0 ? [Math.min(a, b), Math.max(a, b)] : [Math.max(a, b), Math.min(a, b)]
            for (const input of INPUTS) {
              const s = openParsed(read)
              s.select(anchor, head)
              let broken: string | null
              try {
                broken = checkReplacement(s, input)
              } catch (e) {
                broken = `threw ${String(e)}`
              }
              applied++
              if (broken) failures.push(`seed ${SEED}, document ${d}, ${input} over [${anchor}, ${head}]: ${broken}\n  source: ${JSON.stringify(source)}`)
            }
          }
        }
        if (failures.length > 0) console.log(failures.join('\n'))
        console.log(`replacement rule: ${applied} inputs over random selections (seed ${SEED}), ${atLineStart} selections ending at the start of a line, ${replacementsRefused} refused whole at a stored limit, ${dividerInputs} over a selected divider`)
        expect(failures, failures[0]).toEqual([])
        expect(applied).toBeGreaterThan(2000)
      }))
  }
})

// ---- U2 to U4 -------------------------------------------------------------------------------------------------

describe('U2: the two ends become one line of the kind the selection started in', () => {
  type Kind = 'paragraph' | 'heading' | 'bullet item' | 'checklist item' | 'quote' | 'code block'
  const KINDS: readonly Kind[] = ['paragraph', 'heading', 'bullet item', 'checklist item', 'quote', 'code block']
  const make = (kind: Kind, text: string, extra: Partial<InlineRun> = {}): BlockNode => {
    switch (kind) {
      case 'paragraph':
        return p(text, extra)
      case 'heading':
        return { type: 'heading', level: 2, content: [{ text, ...extra }] }
      case 'bullet item':
        return list('bulletList', [p(text, extra)])
      case 'checklist item':
        return list('taskList', [p(text, extra)])
      case 'quote':
        return quote(p(text, extra), p('Tail'))
      case 'code block':
        return { type: 'codeBlock', text }
    }
  }
  for (const a of KINDS) {
    it(`starting in a ${a}, ending in each other kind, both directions, every input`, () => {
      for (const b of KINDS) {
        if (a === b) continue
        for (const [from, to] of [
          [0, 6],
          [2, 8],
        ] as const) {
          for (const backward of [false, true]) {
            for (const input of INPUTS) {
              const s = open({ text: '', blocks: [make(a, 'alpha'), make(b, 'beta', { italic: true })] })
              if (backward) s.select(to, from)
              else s.select(from, to)
              expect(checkReplacement(s, input), `${a} into ${b}, [${from}, ${to}]${backward ? ' backward' : ''}, ${input}`).toBeNull()
            }
          }
        }
      }
    })
  }

  it('the reviewer\'s case: code `alpha`, a quote holding italic `beta` and `Tail`; Backspace or Delete, then Z: `Zbeta` in the code block, `Tail` still quoted', () => {
    for (const key of ['Backspace', 'Delete']) {
      for (const backward of [false, true]) {
        const s = open({ text: '', blocks: [{ type: 'codeBlock', text: 'alpha' }, quote(p('beta', { italic: true }), p('Tail'))] })
        if (backward) s.select(6, 0)
        else s.select(0, 6)
        press(s, key)
        type(s, 'Z')
        expect(content(s).blocks, `${key}${backward ? ' backward' : ''}`).toStrictEqual([{ type: 'codeBlock', text: 'Zbeta' }, quote(p('Tail'))])
      }
    }
  })
})

describe('U3: a divider inside a list item or quote goes with its item', () => {
  const albumCover = (k: 'bulletList' | 'orderedList' | 'taskList') => [list(k, [p('Album'), { type: 'divider' }], [p('Cover')])]
  it('Album with a divider inside its item, then Cover: every list kind to every other, in an edit and on the box: one list, the divider still in Album\'s item', () => {
    for (const from of LIST_KINDS) {
      for (const to of LIST_KINDS) {
        if (from === to) continue
        const s = open({ text: '', blocks: albumCover(from) })
        s.select(0, s.content().text.length)
        expect(checkRule(s, to), `${from} to ${to}`).toBeNull()
        s.select(0, s.content().text.length)
        s.toggleBlock(to)
        expect(content(s).blocks, `${from} to ${to}`).toStrictEqual(albumCover(to))
        const box = boxCommandContent({ text: '', blocks: albumCover(from) }, { command: toggleBlockKind(to, { wholeBox: true }) })!
        expect(box.blocks, `${from} to ${to}, on the box`).toStrictEqual(albumCover(to))
      }
    }
  })

  it('turning the list off takes the divider out with its item; Quote on and off over a divider inside the selection keeps one quote', () => {
    const s = open({ text: '', blocks: albumCover('bulletList') })
    s.select(0, s.content().text.length)
    s.toggleBlock('bulletList')
    expect(content(s).blocks).toStrictEqual([p('Album'), { type: 'divider' }, p('Cover')])
    s.select(0, s.content().text.length)
    expect(checkRule(s, 'blockquote')).toBeNull()
    s.select(0, s.content().text.length)
    s.toggleBlock('blockquote')
    expect(content(s).blocks).toStrictEqual([quote(p('Album'), { type: 'divider' }, p('Cover'))])
    s.select(0, s.content().text.length)
    s.toggleBlock('blockquote')
    expect(content(s).blocks).toStrictEqual([p('Album'), { type: 'divider' }, p('Cover')])
    // A divider at the end of a quote whose lines are all selected leaves with them.
    const t = open({ text: '', blocks: [quote(p('a'), { type: 'divider' }), p('b')] })
    t.select(0, 1)
    t.toggleBlock('blockquote')
    expect(content(t).blocks).toStrictEqual([p('a'), { type: 'divider' }, p('b')])
  })
})

describe('U4: a replacement that cannot be stored changes nothing', () => {
  it('code `alpha`, then a numbered list at 999,999,999 holding italic `beta` and `next`: XYZ typed from the start of alpha to the start of beta changes nothing', () => {
    const source = { text: '', blocks: [{ type: 'codeBlock', text: 'alpha' } as BlockNode, numbered(MAX_LIST_START, [p('beta', { italic: true })], [p('next')])] }
    for (const backward of [false, true]) {
      const s = open(source)
      if (backward) s.select(6, 0)
      else s.select(0, 6)
      const before = s.content()
      const sel = s.selection()
      type(s, 'XYZ')
      expect(s.content()).toStrictEqual(before)
      expect(s.selection()).toStrictEqual(sel)
      expect(s.canUndo).toBe(false)
      for (const input of INPUTS) {
        const t = open(source)
        t.select(0, 6)
        expect(checkReplacement(t, input), input).toBeNull()
        expect(t.content(), input).toStrictEqual(before)
      }
    }
  })
})

// ---- V1 to V4 -------------------------------------------------------------------------------------------------

describe('V1: every input over a selected divider', () => {
  const shapes: Record<string, BlockNode[]> = {
    'at the start': [{ type: 'divider' }, p('Album'), p('Cover')],
    'in the middle': [p('Album'), { type: 'divider' }, p('Cover')],
    'at the end': [p('Album'), p('Cover'), { type: 'divider' }],
    'inside a list item': [list('bulletList', [p('Album'), { type: 'divider' }], [p('Cover')])],
    'inside a quote': [quote(p('Album'), { type: 'divider' }, p('Cover'))],
  }
  for (const [name, blocks] of Object.entries(shapes)) {
    it(`${name}: Backspace and Delete remove it, anything else puts a line holding the input in its place; one undo brings it back`, () => {
      for (const input of INPUTS) {
        const s = open({ text: '', blocks })
        selectDivider(s, dividers(s.state.doc)[0]!)
        expect(checkDividerReplacement(s, input), `${name}, ${input}`).toBeNull()
      }
    })
  }

  it('the reviewer\'s case: `Album`, a divider, `Cover`; the divider selected, Backspace: both lines kept, the caret at the start of Cover, Undo brings it back', () => {
    const s = open({ text: '', blocks: [p('Album'), { type: 'divider' }, p('Cover')] })
    selectDivider(s, dividers(s.state.doc)[0]!)
    press(s, 'Backspace')
    expect(content(s)).toStrictEqual({ text: 'Album\nCover' })
    expect(s.selection()).toMatchObject({ anchor: 6, head: 6 })
    expect(s.canUndo).toBe(true)
    s.undo()
    expect(content(s).blocks).toStrictEqual([p('Album'), { type: 'divider' }, p('Cover')])
    // A composition: committed into a line in the divider's place.
    selectDivider(s, dividers(s.state.doc)[0]!)
    s.compositionStart()
    insert(s, '仮名', true)
    s.compositionEnd()
    type(s, 'Z')
    expect(content(s)).toStrictEqual({ text: 'Album\n仮名Z\nCover' })
  })
})

describe('V2: the joined line is the line the selection started on, for every input', () => {
  it('a checklist, ticked `Album` and unticked `Cover`, from the start of Album to the start of Cover: the joined line stays ticked', () => {
    for (const input of INPUTS) {
      const s = open({ text: '', blocks: [{ type: 'taskList', items: [{ checked: true, blocks: [p('Album')] }, { checked: false, blocks: [p('Cover')] }] }] })
      s.select(0, 6)
      expect(checkReplacement(s, input), input).toBeNull()
      const t = open({ text: '', blocks: [{ type: 'taskList', items: [{ checked: true, blocks: [p('Album')] }, { checked: false, blocks: [p('Cover')] }] }] })
      t.select(0, 6)
      apply(t, input)
      expect(lineFacts(t.state.doc)[0]!.around, input).toStrictEqual(['taskList', 'ticked'])
    }
  })

  it('`7. Album`, then `21. Cover` and `22. Tail`, from the start of Album to the start of Cover: the joined line is 7 and Tail stays 22', () => {
    const blocks = [numbered(7, [p('Album')]), numbered(21, [p('Cover')], [p('Tail')])]
    for (const input of INPUTS) {
      const s = open({ text: '', blocks })
      s.select(0, 6)
      expect(checkReplacement(s, input), input).toBeNull()
      const t = open({ text: '', blocks })
      t.select(0, 6)
      apply(t, input)
      const painted = paintedOf(t.state.doc)
      expect(painted[0], input).toBe(7)
      expect(painted[painted.length - 1], `${input}: Tail`).toBe(22)
    }
  })
})

describe('V3: a divider at the edges of what is selected', () => {
  it('from the start of Album, through a divider, to the start of Cover: the divider goes with Album for Quote on and off, a list kind change and a list off', () => {
    const s = open({ text: '', blocks: [p('Album'), { type: 'divider' }, p('Cover')] })
    s.select(0, 6)
    expect(checkRule(s, 'blockquote')).toBeNull()
    s.select(0, 6)
    s.toggleBlock('blockquote')
    expect(content(s).blocks).toStrictEqual([quote(p('Album'), { type: 'divider' }), p('Cover')])
    s.select(0, 6)
    s.toggleBlock('blockquote')
    expect(content(s).blocks).toStrictEqual([p('Album'), { type: 'divider' }, p('Cover')])
    const l = open({ text: '', blocks: [list('bulletList', [p('Album'), { type: 'divider' }]), p('Cover')] })
    l.select(0, 6)
    l.toggleBlock('orderedList')
    expect(content(l).blocks).toStrictEqual([list('orderedList', [p('Album'), { type: 'divider' }]), p('Cover')])
    l.select(0, 6)
    l.toggleBlock('orderedList')
    expect(content(l).blocks).toStrictEqual([p('Album'), { type: 'divider' }, p('Cover')])
    // A divider that begins the item of an unselected line stays with that item.
    const u = open({ text: '', blocks: [p('Album'), list('bulletList', [{ type: 'divider' }, p('Cover')])] })
    u.select(0, 6)
    expect(checkRule(u, 'blockquote')).toBeNull()
  })

  it('`Review`, then a numbered list whose first item begins with a divider: Numbered list on all gives one list 1 to 3, the divider still in Album\'s item', () => {
    const blocks = [p('Review'), list('orderedList', [{ type: 'divider' }, p('Album')], [p('Cover')])]
    const want = [list('orderedList', [p('Review')], [{ type: 'divider' }, p('Album')], [p('Cover')])]
    const s = open({ text: '', blocks })
    s.select(0, s.content().text.length)
    expect(checkRule(s, 'orderedList')).toBeNull()
    s.select(0, s.content().text.length)
    s.toggleBlock('orderedList')
    expect(content(s).blocks).toStrictEqual(want)
    // Album's item is 2 (its marker is beside the divider that begins it), Cover 3.
    expect(paintedOf(s.state.doc)).toStrictEqual([1, null, 3])
    expect(boxCommandContent({ text: '', blocks }, { command: toggleBlockKind('orderedList', { wholeBox: true }) })!.blocks).toStrictEqual(want)
  })
})

describe('V4: deciding which dividers travel is one pass', () => {
  it('Quote off on one line of a quote of 6,400 alternating lines and dividers stays quick', () => {
    const inner: BlockNode[] = []
    for (let i = 0; i < 3200; i++) inner.push(p(`l${i}`), { type: 'divider' })
    const s = open({ text: '', blocks: [quote(...inner)] })
    s.select(0)
    const t0 = performance.now()
    expect(s.toggleBlock('blockquote')).toBe(true)
    // About 1,000 ms here when every divider rescanned every line; a single pass takes a few milliseconds.
    expect(performance.now() - t0).toBeLessThan(250)
  })
})

// ---- W1 to W5 -------------------------------------------------------------------------------------------------

describe('W1: an input over a selection changes the formatting of its own characters only', () => {
  it('the reviewer\'s case: a plain `X` pasted from `Al|bum` to `Co|ver` leaves `ver` bold Serif and `Tail` underlined Serif', () => {
    const s = open({ text: '', blocks: [list('orderedList', [p('Album', { italic: true, font: 'mono' })], [p('Cover', { bold: true, font: 'serif' })], [p('Tail', { underline: true, font: 'serif' })])] })
    s.select(2, 8)
    s.paste({ text: 'X' })
    expect(content(s).blocks).toStrictEqual([{ type: 'orderedList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'AlX', italic: true, font: 'mono' }, { text: 'ver', bold: true, font: 'serif' }] }] }, { blocks: [p('Tail', { underline: true, font: 'serif' })] }] }])
  })

  it('the same where the replacement is rebuilt (two lists): only the pasted X takes formatting', () => {
    const s = open({ text: '', blocks: [numbered(7, [p('Album', { italic: true, font: 'mono' })]), numbered(21, [p('Cover', { bold: true, font: 'serif' })], [p('Tail', { underline: true, font: 'serif' })])] })
    s.select(2, 8)
    s.paste({ text: 'X' })
    expect(content(s).blocks).toStrictEqual([numbered(7, [{ type: 'paragraph', content: [{ text: 'AlX', italic: true, font: 'mono' }, { text: 'ver', bold: true, font: 'serif' }] }]), numbered(22, [p('Tail', { underline: true, font: 'serif' })])])
  })
})

describe('W2: a cancelled composition gives everything back, with no undo step', () => {
  const shapes: Record<string, BlockNode[]> = {
    'a text that is only a divider': [{ type: 'divider' }],
    'a divider at the end': [p('a'), { type: 'divider' }],
    'a divider between lines': [p('Album'), { type: 'divider' }, p('Cover')],
    'a divider in a list item': [list('bulletList', [p('Album'), { type: 'divider' }], [p('Cover')])],
    'a divider in a quote': [quote(p('Album'), { type: 'divider' }, p('Cover'))],
  }
  for (const [name, blocks] of Object.entries(shapes)) {
    it(`over ${name}: a candidate, then cancelled`, () => {
      const s = open({ text: '', blocks })
      const at = dividers(s.state.doc)[0]!
      selectDivider(s, at)
      const before = s.content()
      s.compositionStart()
      insert(s, 'kana', true)
      // Cancelled: the candidate goes again.
      const { from } = s.state.selection
      s.dispatch(s.state.tr.delete(from - 4, from))
      s.compositionEnd()
      expect(s.content()).toStrictEqual(before)
      expect(s.state.selection).toBeInstanceOf(NodeSelection)
      expect(s.canUndo).toBe(false)
    })
  }

  it('over an ordinary selection in a text with blocks', () => {
    const s = open({ text: '', blocks: [list('bulletList', [p('Album')], [p('Cover')])] })
    s.select(2, 8)
    const before = s.content()
    s.compositionStart()
    insert(s, 'kana', true)
    const { from } = s.state.selection
    s.dispatch(s.state.tr.delete(from - 4, from))
    s.compositionEnd()
    expect(s.content()).toStrictEqual(before)
    expect(s.selection()).toMatchObject({ from: 2, to: 8 })
    expect(s.canUndo).toBe(false)
  })
})

describe('W3: lines after a selection stay in their list; one list numbers on, another keeps its numbers', () => {
  it('`7. Album`, `8. Cover`, `9. Tail`, from the start of Album to the start of Cover: one list, `7. Cover` (or `7. ZCover`) and `8. Tail`, for every input', () => {
    for (const input of INPUTS) {
      const s = open({ text: '', blocks: [numbered(7, [p('Album')], [p('Cover')], [p('Tail')])] })
      s.select(0, 6)
      const meant = apply(s, input)
      const blocks = content(s).blocks!
      // One list (Enter adds an item, numbered on as well).
      expect(blocks.length, input).toBe(1)
      expect(blocks[0]!.type, input).toBe('orderedList')
      expect(content(s).text, input).toBe(input === 'Enter' ? '\nCover\nTail' : `${meant[0]}Cover\nTail`)
      // (A two-line paste puts its second line in the same item: no number beside it.)
      expect(paintedOf(s.state.doc), input).toStrictEqual(input === 'Enter' ? [7, 8, 9] : input === 'paste lines' ? [7, null, 8] : [7, 8])
    }
  })

  it('where the replacement is rebuilt (a code block joining an italic line), the list still numbers on: `7. ZCover`, `8. Tail`', () => {
    for (const input of ['type', 'Backspace'] as const) {
      const s = open({ text: '', blocks: [numbered(7, [{ type: 'codeBlock', text: 'Album' }], [p('Cover', { italic: true })], [p('Tail')])] })
      s.select(0, 6)
      apply(s, input)
      expect(content(s).blocks, input).toStrictEqual([numbered(7, [{ type: 'codeBlock', text: input === 'type' ? 'QRSCover' : 'Cover' }], [p('Tail')])])
    }
  })

  it('`7. Album`, then `21. Cover` and `22. Tail`: `7. ZCover`, and `22. Tail` a list of its own', () => {
    const s = open({ text: '', blocks: [numbered(7, [p('Album')]), numbered(21, [p('Cover')], [p('Tail')])] })
    s.select(0, 6)
    type(s, 'Z')
    expect(content(s).blocks).toStrictEqual([numbered(7, [p('ZCover')]), numbered(22, [p('Tail')])])
  })

  it('Enter over `lb` inside `7. Album` makes a new item: Cover and Tail become 9 and 10', () => {
    const s = open({ text: '', blocks: [numbered(7, [p('Album')], [p('Cover')], [p('Tail')])] })
    s.select(1, 3)
    press(s, 'Enter')
    expect(paintedOf(s.state.doc)).toStrictEqual([7, 8, 9, 10])
  })
})

describe('W4: a divider inside the selected range goes with the selected lines, unless it begins an unselected item', () => {
  it('one quote holding `Album`, a divider, `Cover`; from the start of Album to the start of Cover; Quote: Album and the divider leave the quote', () => {
    const s = open({ text: '', blocks: [quote(p('Album'), { type: 'divider' }, p('Cover'))] })
    s.select(0, 6)
    expect(checkRule(s, 'blockquote')).toBeNull()
    s.select(0, 6)
    s.toggleBlock('blockquote')
    expect(content(s).blocks).toStrictEqual([p('Album'), { type: 'divider' }, quote(p('Cover'))])
  })

  it('a list item holding `Album`, a divider, `Cover`: the kind changed from Album to the start of Cover takes the divider with Album', () => {
    const s = open({ text: '', blocks: [list('bulletList', [p('Album'), { type: 'divider' }, p('Cover')])] })
    s.select(0, 6)
    expect(checkRule(s, 'orderedList')).toBeNull()
    s.select(0, 6)
    s.toggleBlock('orderedList')
    expect(content(s).blocks).toStrictEqual([list('orderedList', [p('Album'), { type: 'divider' }]), list('bulletList', [p('Cover')])])
  })
})

describe('W5: a divider with no line beside it, and Shift+arrows across a divider', () => {
  it('three dividers and no text: the middle one selected, Delete or Backspace leaves an empty line with the caret; Z lands between two dividers', () => {
    for (const key of ['Delete', 'Backspace']) {
      const s = open({ text: '', blocks: [{ type: 'divider' }, { type: 'divider' }, { type: 'divider' }] })
      selectDivider(s, dividers(s.state.doc)[1]!)
      press(s, key)
      type(s, 'Z')
      expect(content(s).blocks, key).toStrictEqual([{ type: 'divider' }, p('Z'), { type: 'divider' }])
    }
    const first = open({ text: '', blocks: [{ type: 'divider' }, { type: 'divider' }, p('a')] })
    selectDivider(first, dividers(first.state.doc)[0]!)
    press(first, 'Delete')
    type(first, 'Z')
    expect(content(first).blocks).toStrictEqual([p('Z'), { type: 'divider' }, p('a')])
  })

  it('Shift+Right at the end of `Album` reaches past the divider to the start of `Cover`; Shift+Left back from the start of Cover reaches the end of Album', () => {
    const s = open({ text: '', blocks: [p('Album'), { type: 'divider' }, p('Cover')] }, { caret: 5 })
    press(s, 'ArrowRight', { shiftKey: true })
    expect(s.selection()).toMatchObject({ anchor: 5, head: 6 })
    const t = open({ text: '', blocks: [p('Album'), { type: 'divider' }, p('Cover')] }, { caret: 6 })
    press(t, 'ArrowLeft', { shiftKey: true })
    expect(t.selection()).toMatchObject({ anchor: 6, head: 5 })
    // Away from a divider the browser moves it (nothing claimed).
    const u = open({ text: '', blocks: [p('Album'), { type: 'divider' }, p('Cover')] }, { caret: 2 })
    expect(press(u, 'ArrowRight', { shiftKey: true })).toBe(false)
  })
})

// ---- R1: a refused composition takes back only itself ---------------------------------------------------

describe('R1: a composition refused at the character bound takes back exactly what it changed', () => {
  const base = 'x'.repeat(MAX_TEXT_LENGTH - 1)
  const compose = (s: EditSession, text: string) => {
    s.compositionStart()
    insert(s, text, true)
    s.compositionEnd()
  }

  it('`A` typed, then `B` composed straight after: `B` goes, `A` stays; redo does not bring `B` back', () => {
    const s = open({ text: '', blocks: [{ type: 'codeBlock', text: base }] }, { caret: 0 })
    type(s, 'A')
    compose(s, 'B')
    expect(content(s).text).toBe(`A${base}`)
    expect(s.canRedo).toBe(false)
    s.redo()
    expect(content(s).text).toBe(`A${base}`)
    s.undo()
    expect(content(s).text).toBe(base)
    s.redo()
    expect(content(s).text).toBe(`A${base}`)
  })

  it('two compositions in a row, one undo step: the second goes, the first stays', () => {
    const s = open({ text: '', blocks: [{ type: 'codeBlock', text: base }] }, { caret: 0 })
    compose(s, 'A')
    compose(s, 'B')
    expect(content(s).text).toBe(`A${base}`)
    expect(s.canRedo).toBe(false)
    s.undo()
    expect(content(s).text).toBe(base)
    // Undo grouping is untouched: away from the bound, two quick compositions side by side share one step, as typing does.
    const t = open({ text: 'z' })
    compose(t, 'か')
    compose(t, 'な')
    t.undo()
    expect(content(t).text).toBe('z')
  })

  it('over a selection: one that fits is kept; one that does not gives the selection back', () => {
    const s = open({ text: '', blocks: [{ type: 'codeBlock', text: `A${base}` }] }, { caret: 0 })
    s.select(0, 1)
    compose(s, 'B')
    expect(content(s).text).toBe(`B${base}`)
    const t = open({ text: '', blocks: [{ type: 'codeBlock', text: `A${base}` }] }, { caret: 0 })
    t.select(0, 1)
    compose(t, 'BC')
    expect(content(t).text).toBe(`A${base}`)
    expect(t.selection()).toMatchObject({ from: 0, to: 1 })
    expect(t.canRedo).toBe(false)
    t.undo()
    expect(content(t).text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH)
  })

  it('a compact text has no bound', () => {
    const s = open({ text: `${base}xx` }, { caret: 0 })
    compose(s, 'A')
    expect(content(s).text).toBe(`A${base}xx`)
  })
})

// ---- R3: code characters never count as a marker ---------------------------------------------------------

describe('R3: a marker character that is inline code never counts towards a shortcut', () => {
  it('an inline-code `-` at the start of a line, a space typed after it outside the code: no bullet', () => {
    const s = open({ text: '', blocks: [{ type: 'paragraph', content: [{ text: '-', code: true }] }] })
    type(s, ' ')
    expect(content(s).blocks).toStrictEqual([{ type: 'paragraph', content: [{ text: '-', code: true }, { text: ' ' }] }])
  })

  it('nor an inline-code `#` for a heading, `>` for a quote, `*` for italic, or a backtick for code', () => {
    const cases: Array<[InlineRun[], string]> = [
      [[{ text: '#', code: true }], ' '],
      [[{ text: '>', code: true }], ' '],
      [[{ text: ' ' }, { text: '*', code: true }, { text: 'x' }], '*'],
      [[{ text: ' ' }, { text: '`', code: true }, { text: 'x' }], '`'],
    ]
    for (const [runs, typed] of cases) {
      const s = open({ text: '', blocks: [{ type: 'paragraph', content: runs }] })
      type(s, typed)
      expect(content(s).text, JSON.stringify(runs)).toBe(`${runs.map((x) => x.text).join('')}${typed}`)
    }
  })
})

// ---- R3 test gap: Shift+Tab is a step of its own -------------------------------------------------------

describe('Shift+Tab is an in-edit undo step of its own', () => {
  it('Shift+Tab twice, then one undo: the state in between (two outdents never merge)', () => {
    const s = open({ text: '', blocks: [list('bulletList', [p('a'), list('bulletList', [p('b'), list('bulletList', [p('c')])])])] })
    press(s, 'Tab', { shiftKey: true })
    const once = s.content()
    press(s, 'Tab', { shiftKey: true })
    expect(s.content()).not.toStrictEqual(once)
    s.undo()
    expect(s.content()).toStrictEqual(once)
  })

  it('Tab, Shift+Tab, typing: each undoes on its own, and redoes in order', () => {
    const s = open({ text: '', blocks: [list('bulletList', [p('a')], [p('b')])] })
    press(s, 'Tab')
    const indented = s.content()
    press(s, 'Tab', { shiftKey: true })
    const outdented = s.content()
    type(s, 'xyz')
    s.undo()
    expect(s.content()).toStrictEqual(outdented)
    s.undo()
    expect(s.content()).toStrictEqual(indented)
    s.redo()
    expect(s.content()).toStrictEqual(outdented)
    s.redo()
    expect(s.content().text).toBe('a\nbxyz')
  })

  it('typing, then Shift+Tab: one undo takes back the Shift+Tab only', () => {
    const s = open({ text: '', blocks: [list('bulletList', [p('a'), list('bulletList', [p('b')])])] })
    type(s, 'x')
    press(s, 'Tab', { shiftKey: true })
    expect(content(s).blocks).toStrictEqual([list('bulletList', [p('a')], [p('bx')])])
    s.undo()
    expect(content(s).blocks).toStrictEqual([list('bulletList', [p('a'), list('bulletList', [p('bx')])])])
  })
})

// ---- R5: fonts in a code block ---------------------------------------------------------------------------

describe('R5: a code block is always Mono', () => {
  it('with the caret in one, a font choice sets nothing pending; over a mixed selection, the non-code lines change only', () => {
    const s = open({ text: '', blocks: [{ type: 'codeBlock', text: 'const' }, p('prose')] }, { caret: 2 })
    expect(s.setFont('serif')).toBe(false)
    expect(s.pending).toBeNull()
    type(s, 'X')
    expect(content(s).blocks?.[0]).toStrictEqual({ type: 'codeBlock', text: 'coXnst' })
    s.select(0, 12)
    expect(s.setFont('serif')).toBe(true)
    expect(content(s).blocks).toStrictEqual([{ type: 'codeBlock', text: 'coXnst' }, p('prose', { font: 'serif' })])
  })
})
