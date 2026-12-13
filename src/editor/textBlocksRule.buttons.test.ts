// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state'
import { canonicalTextContent, MAX_LIST_START, MAX_TEXT_LENGTH, parseBlocks } from '../model/textDoc.ts'
import type { TextContent } from '../model/textDoc.ts'
import type { BlockNode } from '../model/types.ts'
import { docFromText } from './textSchema.ts'
import type { TextSource } from './textSchema.ts'
import { BLOCK_KINDS, boxBlocks, boxCommandContent, completesShortcut, shortcutTransaction, toggleBlockKind } from './textRules.ts'
import type { BlockKind } from './textRules.ts'
import { insert, open, press, type } from './testing/textHarness.ts'
import {
  blocks,
  checkBoxRule,
  checkRule,
  compactText,
  content,
  dividers,
  generating,
  has,
  lastPress,
  lineFacts,
  list,
  LIST_KINDS,
  MODES,
  nestedList,
  numbered,
  openParsed,
  p,
  paintedOf,
  quote,
  random,
  selectDivider,
  selection,
} from './testing/textBlocksRule.testkit.ts'

// The randomised tests here take about two seconds each on an idle machine and several times that
// while other work is running: they are never to fail for being slow.
vi.setConfig({ testTimeout: 60_000 })

/**
 * The rule of the block buttons (lists, quote, code block), pinned by fixed cases and a seeded
 * randomised test: after a button is pressed, every selected line has that block (it was turned on)
 * or none of them has it (it was turned off), so the button reads on or off, never mixed; every
 * line outside the selection keeps exactly the blocks it had (the kinds of list, quote and code block
 * around it, its ticked state, the number it is painted with, its text, marks and fonts); selected
 * lines keep their text, marks, fonts and ticks; with no line selected nothing changes; and a change
 * refused for a stored bound changes nothing at all. One in-edit undo gives back the stored record
 * exactly. Also: S1 to S5, and T2.
 */

// ---- the fixed cases the reviews found ---------------------------------------------------------------

describe('the block-button rule: the cases the reviews found', () => {
  const pressOn = (blocks: BlockNode[], from: number, to: number, kind: BlockKind) => {
    const s = open({ text: '', blocks })
    s.select(from, to)
    const broken = checkRule(s, kind)
    return { s, broken }
  }

  it('R2a: 65 sibling quotes (or lists) all selected, the pressed button: all of them go, in one pass', () => {
    for (const make of [() => quote(p('a')), () => list('bulletList', [p('a')])]) {
      const blocks = Array.from({ length: 65 }, make)
      const text = Array.from({ length: 65 }, () => 'a').join('\n')
      const s = open({ text: '', blocks })
      s.select(0, text.length)
      const kind = blocks[0]!.type === 'blockquote' ? 'blockquote' : 'bulletList'
      expect(checkRule(s, kind)).toBeNull()
      s.select(0, text.length)
      s.toggleBlock(kind)
      expect(content(s)).toStrictEqual({ text })
    }
  })

  it('R2a: 2,000 sibling quotes leave quickly', () => {
    const blocks = Array.from({ length: 2000 }, (_, i) => quote(p(`line ${i}`)))
    const s = open({ text: '', blocks })
    s.select(0, s.content().text.length)
    const t = performance.now()
    s.toggleBlock('blockquote')
    const ms = performance.now() - t
    expect(content(s).blocks).toBeUndefined()
    expect(ms).toBeLessThan(2000)
  })

  it('R2b: in a quote holding bullets `a` and `b`, Quote off on `a` alone: `b` keeps its quote', () => {
    const { s, broken } = pressOn([quote(list('bulletList', [p('a')], [p('b')]))], 0, 1, 'blockquote')
    expect(broken).toBeNull()
    s.select(0, 1)
    s.toggleBlock('blockquote')
    expect(content(s).blocks).toStrictEqual([list('bulletList', [p('a')]), quote(list('bulletList', [p('b')]))])
    s.select(2)
    expect(s.blockFormat().blocks.blockquote).toBe('on')
  })

  it('R2c: a paragraph and the checklist item after it, Numbered list: both numbered, the button reads on', () => {
    const { s, broken } = pressOn([p('a'), list('taskList', [p('b')])], 0, 3, 'orderedList')
    expect(broken).toBeNull()
    s.select(0, 3)
    s.toggleBlock('orderedList')
    expect(content(s).blocks).toStrictEqual([list('orderedList', [p('a')], [p('b')])])
  })

  it('R2c as a person meets it: `Review`, `Album` and a nested `Track`, Checklist on all: every line a checklist item, `Track` still nested under `Album`', () => {
    const blocks = [p('Review'), list('bulletList', [p('Album'), list('bulletList', [p('Track')])])]
    const s = open({ text: '', blocks })
    s.select(0, 18)
    expect(checkRule(s, 'taskList')).toBeNull()
    s.select(0, 18)
    s.toggleBlock('taskList')
    expect(content(s).blocks).toStrictEqual([list('taskList', [p('Review')], [p('Album'), list('taskList', [p('Track')])])])
  })

  it('three nested list kinds all become numbered; a nested list kept when its parent leaves', () => {
    const s = open({ text: '', blocks: [list('bulletList', [p('a'), list('orderedList', [p('b'), list('taskList', [p('c')])])])] })
    s.select(0, 5)
    expect(checkRule(s, 'orderedList')).toBeNull()
  })
})

// ---- S1: a block button never counts as typing ---------------------------------------------------------

describe('S1: a block button, then one undo, gives back the stored record byte for byte', () => {
  const sources: TextSource[] = [
    { text: 'A\r\nB', spans: [{ start: 3, end: 4, font: 'serif' }] },
    { text: 'Title\r\nA\r\nB', headings: [2, 0, 0], spans: [{ start: 7, end: 8, bold: true }, { start: 10, end: 11, font: 'mono' }] },
    { text: 'A\rB\r\nC', spans: [{ start: 5, end: 6, italic: true }] },
    { text: 'one\rline' },
  ]
  for (const source of sources) {
    for (const kind of BLOCK_KINDS) {
      it(`${JSON.stringify(source.text)}, ${kind} on the first line, in an edit: undo, redo, undo`, () => {
        const record = canonicalTextContent(source as unknown as Record<string, unknown>)!
        const s = open(source, { caret: 0 })
        expect(s.content()).toStrictEqual(record)
        expect(s.toggleBlock(kind)).toBe(true)
        const after = s.content()
        s.undo()
        expect(s.content()).toStrictEqual(record)
        s.redo()
        expect(s.content()).toStrictEqual(after)
        s.undo()
        expect(s.content()).toStrictEqual(record)
        // Typing still counts as typing: the stored line breaks then go, as before.
        type(s, 'x')
        expect(s.content().text.includes('\r\n')).toBe(false)
      })
    }
  }

  it('the change covers only the blocks that change: the line after a quoted first line is not replaced', () => {
    const s = open({ text: '', blocks: [p('a'), p('b'), p('c')] }, { caret: 0 })
    let steps: unknown[] = []
    const dispatch = s.dispatch.bind(s)
    s.dispatch = (tr) => {
      if (tr.steps.length > 0) steps = tr.steps.map((st) => st.toJSON())
      dispatch(tr)
    }
    s.toggleBlock('blockquote')
    expect(steps).toHaveLength(1)
    const step = steps[0] as { from: number; to: number }
    expect(step.from).toBe(0)
    expect(step.to).toBe(3) // only `a` (positions 0 to 3), not `b` or `c`
  })
})

// ---- S2: what a button acts on ------------------------------------------------------------------------

describe('S2: the lines a button acts on', () => {
  it('a selected box whose text ends with an empty line: every button covers every line, the empty last one included, and reads on', () => {
    for (const kind of BLOCK_KINDS) {
      const source = { text: 'a\n' }
      expect(checkBoxRule(source, kind), kind).toBeNull()
      const after = boxCommandContent(source, { command: toggleBlockKind(kind, { wholeBox: true }) })!
      const doc = docFromText(after)!.doc
      expect(boxBlocks(doc).blocks[kind], kind).toBe('on')
      expect(lineFacts(doc).every((f) => has(f, kind)), kind).toBe(true)
    }
  })

  it('only a divider selected: no button changes anything, each reads off, and the divider stays selected', () => {
    for (const kind of BLOCK_KINDS) {
      const s = open({ text: '', blocks: [p('a'), { type: 'divider' }, p('b')] })
      selectDivider(s, dividers(s.state.doc)[0]!)
      expect(s.blockFormat().blocks[kind]).toBe('off')
      expect(checkRule(s, kind, { noLine: true }), kind).toBeNull()
      expect(s.toggleBlock(kind)).toBe(false)
      expect(s.state.selection).toBeInstanceOf(NodeSelection)
    }
  })
})

// ---- S3: numbered lists through the rebuild --------------------------------------------------------------

describe('S3: numbered lists keep their numbers, and neighbouring selected lines share one list', () => {
  it('a numbered list from 10, item 10 holding `a` and `b`: Quote on `b` to `c` leaves `d` painted 12', () => {
    const blocks = [numbered(10, [p('a'), p('b')], [p('c')], [p('d')])]
    const s = open({ text: '', blocks })
    expect(paintedOf(s.state.doc)).toStrictEqual([10, null, 11, 12])
    s.select(2, 5)
    expect(checkRule(s, 'blockquote')).toBeNull()
    s.select(2, 5)
    s.toggleBlock('blockquote')
    expect(paintedOf(s.state.doc)[3]).toBe(12)
    expect(paintedOf(s.state.doc)[0]).toBe(10)
  })

  it('a numbered list from 999,999,999, Bulleted list on the middle item: refused (the last item would need 1,000,000,001), nothing changes', () => {
    const source = { text: '', blocks: [numbered(MAX_LIST_START, [p('a')], [p('b')], [p('c')])] }
    const s = open(source, { caret: 2 })
    const before = s.content()
    expect(s.toggleBlock('bulletList')).toBe(false)
    expect(s.content()).toStrictEqual(before)
    expect(s.canUndo).toBe(false)
    // An item at the end can still leave: the others keep their numbers.
    s.select(4)
    expect(s.toggleBlock('bulletList')).toBe(true)
    expect(paintedOf(s.state.doc)).toStrictEqual([MAX_LIST_START, MAX_LIST_START + 1, null])
  })

  it('`a` and the one-item numbered list `b` after it, both selected, Numbered list: one list, 1 and 2 (bullets and checklists too)', () => {
    for (const kind of LIST_KINDS) {
      const s = open({ text: '', blocks: [p('a'), list(kind, [p('b')])] })
      s.select(0, 3)
      expect(checkRule(s, kind), kind).toBeNull()
      s.select(0, 3)
      s.toggleBlock(kind)
      expect(content(s).blocks, kind).toStrictEqual([list(kind, [p('a')], [p('b')])])
    }
  })

  it('an unselected neighbouring list of the same kind is left exactly as it is', () => {
    for (const kind of LIST_KINDS) {
      const s = open({ text: '', blocks: [list(kind, [p('x')]), p('a')] })
      s.select(2)
      s.toggleBlock(kind)
      expect(content(s).blocks, kind).toStrictEqual([list(kind, [p('x')]), list(kind, [p('a')])])
    }
  })

  it('`Review`, `1. Album`, `Track`, all selected, Numbered list: one list 1 to 3, and Tab then indents `Album` under `Review`', () => {
    const s = open({ text: '' }, { caret: 0 })
    type(s, 'Review\n1. Album\nTrack')
    expect(content(s).blocks).toStrictEqual([p('Review'), list('orderedList', [p('Album')], [p('Track')])])
    s.select(0, 18)
    s.toggleBlock('orderedList')
    expect(content(s).blocks).toStrictEqual([list('orderedList', [p('Review')], [p('Album')], [p('Track')])])
    expect(paintedOf(s.state.doc)).toStrictEqual([1, 2, 3])
    s.select(8)
    press(s, 'Tab')
    expect(content(s).blocks).toStrictEqual([list('orderedList', [p('Review'), list('orderedList', [p('Album')])], [p('Track')])])
    // The same on a selected box.
    const box = boxCommandContent({ text: '', blocks: [p('Review'), list('orderedList', [p('Album')], [p('Track')])] }, { command: toggleBlockKind('orderedList', { wholeBox: true }) })!
    expect(box.blocks).toStrictEqual([list('orderedList', [p('Review')], [p('Album')], [p('Track')])])
  })
})

// ---- S4: a composition over a bound never reaches a record -----------------------------------------------

describe('S4: an over-limit composition never reaches a record, however the edit ends', () => {
  const base = 'x'.repeat(MAX_TEXT_LENGTH - 1)
  const loads = (c: TextContent) => canonicalTextContent(c as unknown as Record<string, unknown>) !== null && (!c.blocks || parseBlocks(c.blocks) !== null)

  it('while the candidate is open, the content is what the text held before it (typing before it included)', () => {
    const reported: TextContent[] = []
    const s = open({ text: '', blocks: [{ type: 'codeBlock', text: base }] }, { caret: 0, hooks: { onChange: (c) => reported.push(c) } })
    type(s, 'A')
    s.compositionStart()
    insert(s, 'B', true)
    expect(s.composing).toBe(true)
    expect(s.content().text).toBe(`A${base}`)
    expect(loads(s.content())).toBe(true)
    expect(reported.every(loads)).toBe(true)
    expect(reported.at(-1)!.text).toBe(`A${base}`)
    s.compositionEnd()
    expect(s.content().text).toBe(`A${base}`)
  })

  it('the board goes read-only with an over-limit candidate open, and the edit ends: the composition is refused, the record loads', () => {
    let editable = true
    const s = open({ text: '', blocks: [{ type: 'codeBlock', text: `A${base}` }] }, { caret: 0, hooks: { canEdit: () => editable } })
    s.select(0, 1)
    s.compositionStart()
    insert(s, 'BC', true)
    editable = false
    s.finish()
    expect(s.content().text).toBe(`A${base}`)
    expect(loads(s.content())).toBe(true)
    expect(s.state.doc.textContent).toBe(`A${base}`)
  })

  it('a composition that fits is untouched by the guard', () => {
    const s = open({ text: '', blocks: [{ type: 'codeBlock', text: 'short' }] }, { caret: 0 })
    s.compositionStart()
    insert(s, 'か', true)
    expect(s.content().text).toBe('かshort')
    s.compositionEnd()
    expect(s.content().text).toBe('かshort')
  })
})

// ---- S5: a keystroke that completes nothing never reads the line's marks -------------------------------------

describe('S5: a keystroke that completes no shortcut does not look at the marks of its long line', () => {
  it('a space at the end of a long paragraph of 50,000 alternately bold words reads at most a few marks', () => {
    const words = 50_000
    const text = 'word '.repeat(words)
    const spans = Array.from({ length: words / 2 }, (_, i) => ({ start: i * 10, end: i * 10 + 4, bold: true as const }))
    const { doc } = docFromText({ text, spans })!
    const line = doc.firstChild!
    expect(line.childCount).toBeGreaterThan(words / 2)
    let reads = 0
    line.forEach((child) => {
      const kept = child.marks
      Object.defineProperty(child, 'marks', {
        get: () => {
          reads++
          return kept
        },
      })
    })
    const at = doc.content.size - 1
    const st = EditorState.create({ doc, selection: TextSelection.create(doc, at) })
    const t0 = performance.now()
    for (let i = 0; i < 20; i++) expect(completesShortcut(st, at, ' ')).toBe(false)
    expect(reads, 'marks read while matching').toBeLessThanOrEqual(20 * 4)
    // And once the space is in, the conversion finds nothing to convert without reading them either.
    const typed = st.apply(st.tr.insertText(' ', at))
    const line2 = typed.doc.firstChild!
    let reads2 = 0
    line2.forEach((child) => {
      const kept = child.marks
      Object.defineProperty(child, 'marks', {
        get: () => {
          reads2++
          return kept
        },
      })
    })
    for (let i = 0; i < 20; i++) expect(shortcutTransaction(typed, ' ')).toBeNull()
    expect(reads2, 'marks read while converting').toBeLessThanOrEqual(20 * 4)
    expect(performance.now() - t0).toBeLessThan(2000)
  })
})

// ---- Sweep 1: the seeded randomised block-button test ------------------------------------------------

describe('the block-button rule, seeded and randomised', () => {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
  const SEED = Number(env?.BLOCK_RULE_SEED ?? 0x3a3a)
  const DOCS = 300

  for (const mode of MODES) {
    it(`holds for ${DOCS} random documents × (3 selections in an edit, a divider, the selected box) × 5 buttons (seed ${SEED}) (${mode} texts)`, () =>
      generating(mode, () => {
        const r = random(SEED)
        const failures: string[] = []
        let pressed = 0
        let changedCount = 0
        let refused = 0
        const counts = { edit: 0, divider: 0, box: 0, crlf: 0 }
        for (let d = 0; d < DOCS && failures.length < 5; d++) {
          let source: TextSource | null
          const shape = r.int(20)
          if (shape === 0) {
            // A long run of sibling one-line quotes or lists (the 65-container case).
            const sibling = r.pick(['blockquote', 'bulletList', 'orderedList', 'taskList'] as const)
            const raw = parseBlocks(Array.from({ length: 60 + r.int(10) }, (_, i) => (sibling === 'blockquote' ? quote(p(`q${i}`)) : list(sibling, [p(`l${i}`)]))))
            source = raw && { text: '', blocks: raw }
          } else if (shape <= 5) {
            // One list whose items hold nested lists, quotes or code (Album, a nested Track, Cover).
            const raw = parseBlocks([nestedList(r, 0)])
            source = raw && { text: '', blocks: raw }
          } else if (shape <= 8) {
            source = compactText(r)
            if (source) counts.crlf++
          } else {
            const doc = blocks(r, 1, 0, 1 + r.int(5))
            // Sometimes the text ends with an empty line.
            if (r.int(5) === 0) doc.push(p())
            const raw = parseBlocks(doc)
            source = raw && { text: '', blocks: raw }
          }
          const read = source && docFromText(source)
          if (!source || !read) continue
          const note = (where: string, kind: BlockKind, broken: string | null) => {
            pressed++
            if (broken) failures.push(`seed ${SEED}, document ${d}, ${where}, ${kind}: ${broken}\n  source: ${JSON.stringify(source)}`)
          }
          for (let k = 0; k < 3; k++) {
            const sel = selection(r, read)
            for (const kind of BLOCK_KINDS) {
              const s = openParsed(read)
              s.select(sel[0], sel[1])
              let broken: string | null
              try {
                broken = checkRule(s, kind, { restore: false })
              } catch (e) {
                broken = `threw ${String(e)}`
              }
              counts.edit++
              if (lastPress.changed) changedCount++
              else if (lastPress.refused) refused++
              note(`selection [${sel[0]}, ${sel[1]}]`, kind, broken)
            }
          }
          // A divider alone selected.
          const divs = dividers(read.doc)
          if (divs.length > 0) {
            const at = r.pick(divs)
            for (const kind of BLOCK_KINDS) {
              const s = openParsed(read)
              selectDivider(s, at)
              counts.divider++
              note(`the divider at ${at}`, kind, checkRule(s, kind, { noLine: true }))
            }
          }
          // The selected box, through the whole-box command.
          for (const kind of BLOCK_KINDS) {
            let broken: string | null
            try {
              broken = checkBoxRule(source, kind, read)
            } catch (e) {
              broken = `threw ${String(e)}`
            }
            counts.box++
            note('the selected box', kind, broken)
          }
        }
        if (failures.length > 0) console.log(failures.join('\n'))
        console.log(`block-button rule: ${pressed} presses on random documents (seed ${SEED}): ${counts.edit} in an edit (${changedCount} changed the text, ${refused} were refused for a bound), ${counts.divider} with a divider selected, ${counts.box} on the selected box; ${counts.crlf} compact texts with stored line breaks`)
        expect(failures, failures[0]).toEqual([])
        expect(pressed).toBeGreaterThan(DOCS * 10)
        expect(counts.divider).toBeGreaterThan(50)
        expect(counts.crlf).toBeGreaterThan(20)
      }))
  }
})

// ---- T2: a nested item never splits its parent's list ------------------------------------------------------

describe('T2: a list with nested items, all selected, another list kind: one list at each level', () => {
  const kinds = LIST_KINDS
  const shapes = (k: (typeof LIST_KINDS)[number]) => ({
    'Album, a nested Track, Cover': [list(k, [p('Album'), list(k, [p('Track')])], [p('Cover')])],
    'three levels, then back out one at a time': [list(k, [p('Album'), list(k, [p('Track'), list(k, [p('Deep')])], [p('Track2')])], [p('Cover')])],
    'a quote nested in the item': [list(k, [p('Album'), quote(p('note'))], [p('Cover')])],
    'a code block nested in the item': [list(k, [p('Album'), { type: 'codeBlock', text: 'x = 1' }], [p('Cover')])],
  })
  for (const from of kinds) {
    for (const to of kinds) {
      if (from === to) continue
      it(`${from} to ${to}: in an edit and on a selected box`, () => {
        const before = shapes(from)
        const after = shapes(to)
        for (const name of Object.keys(before) as Array<keyof typeof before>) {
          const s = open({ text: '', blocks: before[name] })
          const len = s.content().text.length
          s.select(0, len)
          expect(checkRule(s, to), name).toBeNull()
          s.select(0, len)
          s.toggleBlock(to)
          expect(content(s).blocks, name).toStrictEqual(after[name])
          const box = boxCommandContent({ text: '', blocks: before[name] }, { command: toggleBlockKind(to, { wholeBox: true }) })!
          expect(box.blocks, `${name}, on a selected box`).toStrictEqual(after[name])
        }
      })
    }
  }

  it('the numbers: `Album` 1 and `Cover` 2, `Track` 1 under `Album`', () => {
    const s = open({ text: '', blocks: [list('bulletList', [p('Album'), list('bulletList', [p('Track')])], [p('Cover')])] })
    s.select(0, s.content().text.length)
    s.toggleBlock('orderedList')
    expect(paintedOf(s.state.doc)).toStrictEqual([1, 1, 2])
  })
})
