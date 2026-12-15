import { describe, expect, it, vi } from 'vitest'
import { DOMSerializer, Fragment, Slice as SliceClass } from 'prosemirror-model'
import type { Node as PMNode, Slice } from 'prosemirror-model'
import { EditorState, Selection, TextSelection } from 'prosemirror-state'
import type { Transaction } from 'prosemirror-state'
import { canonicalTextContent, MAX_LIST_START, MAX_TEXT_LENGTH, parseBlocks } from '../model/textDoc.ts'
import type { TextContent } from '../model/textDoc.ts'
import type { BlockNode } from '../model/types.ts'
import { markdownToBlocks } from '../model/markdownPaste.ts'
import type { EditSession } from './textSession.ts'
import { docFromBlocks, docFromText, exceedsBounds, isItemType, nodes, plainTextOfDoc, textSchema, textblocksOf } from './textSchema.ts'
import type { TextSource } from './textSchema.ts'
import { htmlToBlocks } from './pasteHtml.ts'
import type { PastedHtml } from './pasteHtml.ts'
import { META, settleReplacement } from './textRules.ts'
import type { ReplacementInput } from './textRules.ts'
import { insert, press, type } from './testing/textHarness.ts'
import {
  albumSource,
  blocks,
  charMarks,
  compactText,
  createClipboardHarness,
  currentGenMode,
  generating,
  MODES,
  nearListLimit,
  openParsed,
  random,
  richSource,
  survivorsKeepMarks,
  textOfBlocks,
} from './testing/textBlocksRule.testkit.ts'

// The randomised tests here take about two seconds each on an idle machine and several times that
// while other work is running: they are never to fail for being slow.
vi.setConfig({ testTimeout: 60_000 })

// ---- Sweep 3: paste, seeded and randomised (Slice 3b) ------------------------------------------------

describe('paste, seeded and randomised', () => {
  for (const mode of MODES) {
    it(`holds for random pastes (Markdown, prose, HTML of random blocks, unformatted web lines, Yuriful's own copy) at random carets and selections (seeded) (${mode} texts)`, () =>
      generating(mode, () => {
        const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
        const SEED = Number(env?.PASTE_RULE_SEED ?? 0x5a5a)
        const r = random(SEED)
        const snippets = ['# Title', '## Sub', '- one', '- [x] done', '- [ ] todo', '1. first', '3. third', '> quote', '---', '```\ncode\n```', '**bold** and *it*', '`code` span', 'plain words', '', '  - nested']
        const prose = ['just words', 'a b c', '2 * 3', 'x', 'snake*case*']
        const serializer = DOMSerializer.fromSchema(textSchema)
        const failures: string[] = []
        let pasted = 0
        let converted = 0
        let refused = 0
        const clipHarness = createClipboardHarness()
        try {
          for (let d = 0; d < 150 && failures.length < 5; d++) {
            const source = r.int(6) === 0 ? compactText(r) : richSource(r)
            const read = source && docFromText(source)
            if (!read) continue
            const text0 = plainTextOfDoc(read.doc)
            for (let k = 0; k < 3; k++) {
              // The paste.
              const kind = r.pick(['markdown', 'prose', 'html', 'web', 'copy'] as const)
              let data: { text: string; html?: string }
              if (kind === 'markdown') data = { text: Array.from({ length: 1 + r.int(4) }, () => r.pick(snippets)).join('\n') }
              else if (kind === 'prose') data = { text: Array.from({ length: 1 + r.int(2) }, () => r.pick(prose)).join('\n') }
              else if (kind === 'web') {
                // Lines of a web page with no formatting of their own (colour spans only), Markdown or prose.
                const lines = Array.from({ length: 1 + r.int(3) }, () => r.pick([...snippets, ...prose]).split('\n')).flat()
                const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                data = { html: lines.map((l) => `<p><span style="color: rgb(32, 33, 36); font-weight: 400">${esc(l)}</span></p>`).join(''), text: lines.join('\n') }
              } else if (kind === 'html') {
                const raw = parseBlocks(blocks(r, 1, 0, 1 + r.int(3)))
                if (!raw) continue
                const box = document.createElement('div')
                box.appendChild(serializer.serializeFragment(docFromBlocks(raw).content))
                data = { html: box.innerHTML, text: textOfBlocks(raw) }
              } else {
                const other = richSource(r)
                const otherRead = other && docFromText(other)
                if (!other || !otherRead) continue
                const from = openParsed(otherRead)
                const t = plainTextOfDoc(from.state.doc)
                const a = r.int(t.length + 1)
                const b = r.int(t.length + 1)
                from.select(Math.min(a, b), Math.max(a, b))
                if (from.state.selection.empty) continue
                data = clipHarness.copy(from.state)
              }
              // Where.
              const s = openParsed(read)
              let a = r.int(text0.length + 1)
              let b = r.int(2) === 0 ? a : r.int(text0.length + 1)
              if (r.int(2) === 0) [a, b] = [b, a]
              s.select(a, b)
              // Sometimes something is typed or pasted at the caret just before, with no pause (Y1): the
              // paste's own undo steps must still give back exactly the text as it was just before the paste.
              let lead = ''
              if (a === b && r.int(3) === 0) {
                lead = r.pick(['typed', 'pasted'] as const)
                if (lead === 'typed') type(s, 'q')
                else s.paste({ text: 'z' })
              }
              const before = s.content()
              const beforeJson = JSON.stringify(before)
              const beforeDoc = s.state.doc
              const rich = before.blocks !== undefined
              const { from, to } = s.selection()
              const old = plainTextOfDoc(beforeDoc)
              const prefix = old.slice(0, from)
              const suffix = old.slice(to)
              // Inline code where it arrives (the caret's, or the first selected character's): a literal paste, as code (Y4).
              const $at = s.state.selection.$from
              const firstSelected = !s.state.selection.empty && $at.parent.isTextblock && $at.parentOffset < $at.parent.content.size ? $at.parent.childAfter($at.parentOffset).node : null
              const atCode = (firstSelected?.isText ? firstSelected.marks : $at.marks()).some((m) => m.type.name === 'code')
              let broken: string | null = null
              try {
                s.paste(data)
                pasted++
                const after = s.content()
                const afterJson = JSON.stringify(after)
                const afterDoc = s.state.doc
                if (canonicalTextContent(after as unknown as Record<string, unknown>) === null || (after.blocks && parseBlocks(after.blocks) === null)) broken = 'the result does not load'
                const now = plainTextOfDoc(s.state.doc)
                let cachedHtml: PastedHtml | null | undefined
                const readHtml = () => (cachedHtml === undefined ? (cachedHtml = data.html !== undefined ? htmlToBlocks(data.html) : null) : cachedHtml)
                if (!broken && now === old && afterJson === beforeJson) {
                  refused++
                  // Allowed for a paste that brings no characters, one that puts back exactly the characters it replaces, or at a stored limit.
                  const empty = (data.text === '' && (data.html === undefined || textOfBlocks(readHtml()!.blocks) === '')) || old.slice(from, to) === data.text.replace(/\r\n?/g, '\n')
                  if (!empty && !nearListLimit(beforeDoc) && old.length + data.text.length < MAX_TEXT_LENGTH - 1000) broken = 'nothing changed'
                } else if (!broken) {
                  // The characters: outside the selection unchanged; in between, the paste once and in order (with the line breaks its placement adds).
                  if (!now.startsWith(prefix) || !now.endsWith(suffix)) broken = 'the text outside the selection changed'
                  else {
                    const middle = now.slice(prefix.length, now.length - suffix.length)
                    const isMarkdownKind = kind === 'markdown' || kind === 'prose' || kind === 'web'
                    const md = isMarkdownKind ? markdownToBlocks(data.text) : null
                    const parsedHtml = readHtml()
                    const cores = new Set<string>([data.text.replace(/\r\n?/g, '\n')])
                    if (md) cores.add(textOfBlocks(md))
                    if (parsedHtml) cores.add(parsedHtml.inline ? (textOfBlocks(parsedHtml.blocks).split('\n')[0] ?? '') : textOfBlocks(parsedHtml.blocks))
                    const fits = [...cores].some((c) => ['', '\n'].some((lead) => ['', '\n', '\n\n'].some((tail) => middle === lead + c + tail)))
                    if (!fits) broken = `the pasted text is ${JSON.stringify(middle)}, not one of ${JSON.stringify([...cores])}`
                    const caret = s.selection()
                    if (!broken && caret.anchor !== caret.head) broken = 'the selection is not a caret'
                    if (!broken && (caret.head < prefix.length || caret.head > now.length - suffix.length + 1)) broken = `the caret is at ${caret.head}, outside the paste`
                    if (!broken && rich) broken = survivorsKeepMarks(beforeDoc, s.state.doc, (i) => (i < from ? i : i >= to ? i + now.length - old.length : null))
                    // Undo: one step, or two for a converted Markdown paste, with the literal text between them; redo brings it back.
                    if (!broken) {
                      // (An old text's stored "\r\n" breaks go once it is typed or pasted into, as before: there the document is compared.)
                      const compareDoc = old.includes('\r') || beforeJson.includes('\\r')
                      const back = () => (compareDoc ? s.state.doc.eq(beforeDoc) : JSON.stringify(s.content()) === beforeJson)
                      s.undo()
                      let steps = 1
                      if (!back()) {
                        steps = 2
                        converted++
                        const literal = plainTextOfDoc(s.state.doc)
                        if (!literal.startsWith(prefix) || !literal.endsWith(suffix) || literal.slice(prefix.length, literal.length - suffix.length) !== data.text.replace(/\r\n?/g, '\n')) broken = `the first undo is not the literal paste: ${JSON.stringify(literal)}`
                        s.undo()
                      }
                      if (!broken && !back()) broken = `undo did not give back the record: ${JSON.stringify(s.content())}`
                      for (let i = 0; i < steps && !broken; i++) s.redo()
                      if (!broken && JSON.stringify(s.content()) !== afterJson) broken = 'redo did not give back the paste'
                      // Whose formatting (X1): a clipboard that carried HTML, and Markdown that converted, give the
                      // pasted characters only marks their source gave them, never the marks around the caret (no
                      // mark is pending here). Plain text left literal takes the place's formatting, as before.
                      if (!broken && !atCode && (data.html !== undefined || steps === 2)) {
                        const own = new Set<string>()
                        const collect = (list: BlockNode[]): void => {
                          for (const b of list) {
                            if (b.type === 'paragraph' || b.type === 'heading') {
                              if (b.type === 'heading') own.add('bold') // a heading's text arrives bold where it is not a heading
                              for (const r of b.content ?? []) if (!('type' in r)) for (const k of Object.keys(r)) if (k !== 'text' && k !== 'font') own.add(k === 'link' ? `link:${r.link}` : k)
                            } else if (b.type === 'blockquote') collect(b.blocks)
                            else if (b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList') for (const it of b.items) collect(it.blocks)
                          }
                        }
                        if (parsedHtml) collect(parsedHtml.blocks)
                        const fromText = isMarkdownKind ? md : markdownToBlocks(data.text)
                        if (fromText) collect(fromText)
                        const marksNow = charMarks(afterDoc)
                        const literalPlainFromHtml = Boolean(parsedHtml?.plain && !parsedHtml.own && !fromText)
                        for (let i = prefix.length; i < now.length - suffix.length && !broken; i++) {
                          const c = marksNow[i]
                          if (!c || c.code) continue
                          // Literal plain words from unformatted HTML inherit an enclosing link; formatted HTML,
                          // converted Markdown, and Yuriful's own copy never take a link from around the caret.
                          const taken = c.marks.split(',').filter((m) => m !== '' && !m.startsWith('font:') && (!literalPlainFromHtml || !m.startsWith('link:')) && !own.has(m))
                          if (taken.length > 0) broken = `pasted character ${i} took ${taken.join(',')} from around it (its source has ${[...own].join(',') || 'no marks'})`
                        }
                      }
                    }
                  }
                }
              } catch (e) {
                broken = `threw ${String(e)}`
              }
              if (broken) failures.push(`seed ${SEED}, document ${d}, ${kind} paste over [${a}, ${b}]${lead ? ` after a character ${lead} there` : ''}: ${broken}\n  source: ${JSON.stringify(source)}\n  paste: ${JSON.stringify(data)}`)
            }
          }
        } finally {
          clipHarness.destroy()
        }
        if (failures.length > 0) console.log(failures.join('\n'))
        console.log(`paste rule: ${pasted} pastes (seed ${SEED}), ${converted} converted in two steps, ${refused} refused whole`)
        expect(failures, failures[0]).toEqual([])
        expect(pasted).toBeGreaterThan(300)
      }))
  }
})

// ---- U1 -------------------------------------------------------------------------------------------------------

describe('U1: in a text without blocks the settle step changes nothing at all', () => {
  /** What the session settles a transaction as (as `EditSession.settleSelectionReplacement` reads it), or null when it does not settle it. */
  const inputOf = (s: EditSession, tr: Transaction): ReplacementInput | null => {
    const replaced = tr.getMeta(META.replaced) as { text: string } | undefined
    if (replaced) return replaced.text === '' ? { kind: 'delete' } : replaced.text === '\n' ? { kind: 'enter' } : { kind: 'text', text: replaced.text }
    const slice = (s as unknown as { pastedSlice: Slice | null }).pastedSlice
    return tr.getMeta('paste') === true && slice ? { kind: 'slice', slice } : null
  }

  it('for thousands of random plain texts, selections and inputs, the transaction is the very one given (seeded)', () => {
    const r = random(0x0101)
    const words = ['AB', 'CD', 'EF', 'gh', 'ij k', '😀x', '']
    let checked = 0
    let compositions = 0
    const failures: string[] = []
    for (let d = 0; d < 400 && failures.length < 5; d++) {
      const n = 1 + r.int(4)
      const lines = Array.from({ length: n }, () => r.pick(words))
      const text = lines.join('\n')
      const spans = text.length > 1 && r.int(2) === 0 ? [{ start: 0, end: 1 + r.int(text.length - 1), ...r.pick([{ bold: true as const }, { italic: true as const }, { font: 'mono' as const }]) }] : undefined
      const headings = r.int(2) === 0 ? lines.map(() => r.pick([0, 0, 1, 2, 3])) : undefined
      const source = canonicalTextContent({ text, spans, headings } as unknown as Record<string, unknown>) as TextSource | null
      if (!source || text.length < 2) continue
      const read = docFromText(source)!
      for (let k = 0; k < 4; k++) {
        let a = r.int(text.length + 1)
        let b = r.int(text.length + 1)
        if (a === b) b = a === 0 ? 1 : a - 1
        if (r.int(2) === 0) [a, b] = [b, a]
        const input = r.pick(['type', 'paste', 'html empty', 'html br', 'html lines', 'html bold', 'view paste empty', 'view paste open', 'view paste lines', 'Enter', 'Backspace', 'Delete', 'composition'] as const)
        const s = openParsed(read)
        s.select(a, b)
        const dispatch = s.dispatch.bind(s)
        s.dispatch = (tr: Transaction) => {
          if (!s.state.selection.empty && tr.docChanged) {
            const what = inputOf(s, tr)
            if (what) {
              checked++
              // Not only the same object: the same steps, selection, stored marks and metadata as before the call.
              const snapshot = () => JSON.stringify({ steps: tr.steps.map((st) => st.toJSON()), selection: tr.selection.toJSON(), marks: tr.storedMarks?.map((m) => m.toJSON()) ?? null, meta: Object.entries((tr as unknown as { meta: Record<string, unknown> }).meta).map(([k, v]) => [k, v instanceof SliceClass ? v.toJSON() : typeof v === 'object' && v !== null && 'toJSON' in v ? String(v) : v]) })
              const was = snapshot()
              const settled = settleReplacement(s.state, tr, what, (doc) => !exceedsBounds(doc, s.baseFont))
              if (settled !== tr) failures.push(`${input} over [${a}, ${b}] in ${JSON.stringify(source)}: the step returned another transaction (or refused it)`)
              else if (snapshot() !== was) failures.push(`${input} over [${a}, ${b}] in ${JSON.stringify(source)}: the step changed the transaction it was given`)
            }
            if (s.composing || input === 'composition') {
              compositions++
              if (tr.getMeta('composition') !== undefined && !s.composing) failures.push(`${input} over [${a}, ${b}]: the deletion starting a composition carries a composition id in a text without blocks`)
            }
          }
          dispatch(tr)
        }
        if (input === 'type') type(s, 'Z')
        else if (input === 'paste') s.paste({ text: r.pick(['P', 'P1\nP2', '']) || 'P' })
        else if (input === 'html empty') s.paste({ html: '<p></p>', text: '' })
        else if (input === 'html br') s.paste({ html: '<p><br></p>', text: '\n' })
        else if (input === 'html lines') s.paste({ html: '<p>H1</p><p>H2</p>', text: 'H1\nH2' })
        else if (input === 'html bold') s.paste({ html: '<b>B</b>', text: 'B' })
        else if (input.startsWith('view paste')) {
          // As a mounted view pastes: ProseMirror's own replaceSelection of the slice it parsed (an empty paragraph, closed or open, or two paragraphs).
          const slice =
            input === 'view paste empty'
              ? new SliceClass(Fragment.from(nodes.paragraph.create()), 0, 0)
              : input === 'view paste open'
                ? new SliceClass(Fragment.from(nodes.paragraph.create()), 1, 1)
                : new SliceClass(Fragment.fromArray([nodes.paragraph.create(null, textSchema.text('H1')), nodes.paragraph.create(null, textSchema.text('H2'))]), 1, 1)
          ;(s as unknown as { pastedSlice: Slice | null }).pastedSlice = slice
          s.dispatch(s.state.tr.replaceSelection(slice).setMeta('paste', true).setMeta('uiEvent', 'paste'))
        } else if (input === 'composition') {
          s.compositionStart()
          insert(s, 'か', true)
          s.compositionEnd()
        } else press(s, input)
      }
    }
    if (failures.length > 0) console.log(failures.join('\n'))
    console.log(`U1: ${checked} replacements of a selection in texts without blocks, every one left as given; ${compositions} composition steps`)
    expect(failures, failures[0]).toEqual([])
    expect(checked).toBeGreaterThan(1000)
  })
})

// ---- Sweep 4: a cut pasted back where it was (P1) ------------------------------------------------------------

describe('a cut pasted back where it was, seeded and randomised', () => {
  /**
   * What a cut of [from, to) pasted back must give: the original document exactly, but for the listed
   * exceptions (README, Known limits): null when only the text must come back (a selection across two
   * different kinds of line, one ending at the very start of a line, a copy from a numbered item painted
   * past what storage keeps); and, for a cut ending inside a ticked item other than the first line's, the
   * original with that item unticked (rule 6). (A cut from a code block into another line, and a carriage
   * return inside a line, are left out by the caller: not even the text comes back.)
   */
  /** Whether, in `mid` (the text after the cut), the caret's item holds anything after the caret's line. */
  const restInCaretItem = (mid: PMNode, caret: number): boolean => {
    const $m = mid.resolve(caret)
    for (let d = $m.depth - 1; d > 0; d--) {
      if (!isItemType($m.node(d).type)) continue
      let found = false
      mid.nodesBetween($m.after($m.depth), $m.end(d), (n) => {
        if (n.isTextblock || n.type === nodes.divider) found = true
        return !found
      })
      return found
    }
    return false
  }
  const comesBack = (doc: PMNode, from: number, to: number, mid: PMNode, caret: number): PMNode | null => {
    const $a = doc.resolve(from)
    const $b = doc.resolve(to)
    if ($a.sameParent($b)) return doc
    if ($b.parentOffset === 0) return null
    for (let d = 1; d < $a.depth; d++) if ($a.node(d).type === nodes.orderedList && ($a.node(d).attrs.start as number) + $a.index(d) > MAX_LIST_START) return null
    const kindOf = ($p: typeof $a) => [$p.parent.type.name, String($p.parent.attrs.level), ...Array.from({ length: $p.depth - 1 }, (_, d) => $p.node(d + 1).type.name)].join('>')
    if (kindOf($a) !== kindOf($b)) return null
    // A cut ending inside a ticked item, other than the item the selection starts in: that item comes back unticked.
    for (let d = $b.depth - 1; d > 0; d--) {
      const item = $b.node(d)
      if (!isItemType(item.type)) continue
      if (d <= $a.depth && $a.node(d) === item) return doc
      // (Only for an end inside its line: what follows a closed end arrives as its block with its tick. And
      // only where what follows the caret after the cut is in the caret's item, so that rule 6 makes it a new
      // unticked item: the end item held nothing after the end line, or what it held went to the caret's item.
      // Where the cut left the rest of the end item an item of its own, the continuation goes back into it.)
      if (item.attrs.checked !== true || $b.parentOffset === $b.parent.content.size) return doc
      const restAfterEnd = $b.index(d) < item.childCount - 1
      if (restAfterEnd && !restInCaretItem(mid, caret)) return doc
      const tr = EditorState.create({ doc }).tr
      tr.setNodeMarkup($b.before(d), undefined, { ...item.attrs, checked: false })
      return tr.doc
    }
    return doc
  }
  for (const mode of MODES) {
    it(`cut then paste at the caret, and copy then paste over the selection, give back the original; undo of the paste and the cut too (seeded) (${mode} texts)`, () =>
      generating(mode, () => {
        const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
        const SEED = Number(env?.PASTE_RULE_SEED ?? 0x5a5a)
        const r = random(SEED + 7)
        const failures: string[] = []
        let cases = 0
        let exact = 0
        const el = document.createElement('div')
        document.body.appendChild(el)
        try {
          for (let d = 0; d < (currentGenMode() === 'ordinary' ? 400 : 160) && failures.length < 5; d++) {
            // (Ordinary texts: now and then an album review, cut between its numbered sides or nested tracks.)
            const album = currentGenMode() === 'ordinary' && r.int(2) === 0
            const source = album ? albumSource(r) : r.int(6) === 0 ? compactText(r) : richSource(r)
            const read = source && docFromText(source)
            if (!read) continue
            const doc0 = read.doc
            if (nearListLimit(doc0)) continue // (a cut there can be refused: not this test's)
            const size = doc0.content.size
            let a = Selection.near(doc0.resolve(r.int(size + 1))).from
            let b = Selection.near(doc0.resolve(r.int(size + 1))).from
            // (Lines of numbered lists, of nested lists, or of any list, by turns.)
            const listKind = r.int(3)
            const inLists = album
              ? textblocksOf(doc0).filter((t) => {
                  const $t = doc0.resolve(t.pos + 1)
                  return listKind === 0 ? $t.node($t.depth - 2)?.type === nodes.orderedList : listKind === 1 ? $t.depth >= 5 : $t.depth > 1
                })
              : []
            if (inLists.length > 1) {
              const t1 = r.pick(inLists)
              const t2 = r.pick(inLists)
              a = t1.pos + 1 + r.int(t1.node.content.size + 1)
              b = t2.pos + 1 + r.int(t2.node.content.size + 1)
            }
            if (a === b) continue
            if (a > b) [a, b] = [b, a]
            const selRange = TextSelection.between(doc0.resolve(a), doc0.resolve(b))
            if (selRange.empty || !(selRange instanceof TextSelection)) continue
            let wanted: PMNode | null = null
            for (const how of ['cut', 'copy over'] as const) {
              const s = openParsed(read)
              s.dispatch(s.state.tr.setSelection(selRange))
              // EditSession.copiedKey reads `this.mounted?.view` during cut and copy-over paste.
              s.mount(el)
              let broken: string | null = null
              try {
                const { from, to } = s.state.selection
                const before = s.content()
                const beforeJson = JSON.stringify(before)
                const beforeHasCr = beforeJson.includes('\\r')
                const text0 = plainTextOfDoc(doc0)
                // (A lone carriage return inside a line, possible only in an old stored text, arrives as a space through HTML;
                // a cut from a code block into another line leaves the code's emptied line and a line of its own for the
                // rest, by the settled rule for a replacement, so neither text nor blocks can come back exactly there.)
                const textBack = !/\r(?!\n)/.test(text0) && !(doc0.resolve(from).parent.type.spec.code && !doc0.resolve(from).sameParent(doc0.resolve(to)))
                // (An old text's stored "\r\n" breaks go once it is edited, as before: there the documents are compared.)
                const sameJson = (c: TextContent, doc: PMNode, wantJson: string, wantHasCr: boolean, wantDoc: PMNode) => (wantHasCr ? doc.eq(wantDoc) : JSON.stringify(c) === wantJson)
                const clip = s.view!.serializeForClipboard(s.state.selection.content())
                const data = { html: clip.dom.innerHTML, text: clip.text }
                if (how === 'cut') {
                  s.dispatch(s.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'))
                  // Both cases start with the same selection. Use the cut to locate the remaining end item.
                  if (textBack) wanted = comesBack(doc0, from, to, s.state.doc, s.state.selection.from)
                }
                const cutDone = how === 'cut' ? s.content() : null
                const cutDoneJson = cutDone ? JSON.stringify(cutDone) : ''
                const cutDoneHasCr = cutDoneJson.includes('\\r')
                const cutDoc = s.state.doc
                const selectedTo = s.selection().to
                s.paste(data)
                cases++
                const after = s.content()
                // Q1: a copy pasted over itself that changes nothing was accepted: the caret is after it, with nothing to undo.
                if (how === 'copy over' && s.state.doc.eq(doc0)) {
                  const sel = s.selection()
                  if (sel.from !== selectedTo || sel.to !== selectedTo) broken = `the caret is at [${sel.from}, ${sel.to}], not after the paste at ${selectedTo}`
                  else if (s.canUndo) broken = 'a paste that changed nothing left an undo step'
                }
                if (canonicalTextContent(after as unknown as Record<string, unknown>) === null) broken = 'the result does not load'
                else if (textBack && plainTextOfDoc(s.state.doc) !== text0) broken = `the text is ${JSON.stringify(plainTextOfDoc(s.state.doc))}, not ${JSON.stringify(text0)}`
                else if (wanted) {
                  exact++
                  if (!s.state.doc.eq(wanted)) broken = `the blocks are ${JSON.stringify(after)}, not ${JSON.stringify(wanted.toJSON())}`
                }
                if (!broken) {
                  // (A paste that changed nothing has no undo step of its own.)
                  if (how === 'cut' && !sameJson(after, s.state.doc, cutDoneJson, cutDoneHasCr, cutDoc)) s.undo()
                  if (how === 'copy over') s.undo()
                  if (how === 'cut' && !sameJson(s.content(), s.state.doc, cutDoneJson, cutDoneHasCr, cutDoc)) broken = `undo of the paste gives ${JSON.stringify(s.content())}, not the cut ${cutDoneJson}`
                  if (how === 'cut' && !broken) s.undo()
                  if (!broken && !sameJson(s.content(), s.state.doc, beforeJson, beforeHasCr, doc0)) broken = `undo gives ${JSON.stringify(s.content())}, not the original`
                }
              } catch (e) {
                broken = `threw ${String(e)}`
              } finally {
                s.finish()
              }
              if (broken) failures.push(`seed ${SEED}, document ${d}, ${how} [${a}, ${b}]: ${broken}\n  source: ${JSON.stringify(source)}`)
            }
          }
        } finally {
          el.remove()
        }
        if (failures.length > 0) console.log(failures.join('\n'))
        console.log(`cut and paste back: ${cases} cases (seed ${SEED}), ${exact} with the blocks compared too`)
        expect(failures, failures[0]).toEqual([])
        expect(cases).toBeGreaterThan(150)
      }))
  }
})
