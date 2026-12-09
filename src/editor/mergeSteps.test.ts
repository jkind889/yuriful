/**
 * `mergeSteps.ts` (T3, N20): an edited note card takes a live merge as the smallest changes, so its
 * caret stays on its word and in-edit Undo undoes only what the person typed.
 */
import { describe, expect, it } from 'vitest'
import { EditorState, TextSelection } from 'prosemirror-state'
import { history, undo } from 'prosemirror-history'
import type { BlockNode } from '../model/types.ts'
import { mergeChanges, mergeTransaction } from './mergeSteps.ts'
import { docFromBlocks, plainTextOfDoc } from './textSchema.ts'

const para = (text: string): BlockNode => ({ type: 'paragraph', content: [{ text }] })
const bold = (text: string): BlockNode => ({ type: 'paragraph', content: [{ text, bold: true }] })
const bullets = (...items: string[]): BlockNode => ({ type: 'bulletList', items: items.map((t) => ({ blocks: [para(t)] })) }) as unknown as BlockNode

/** A state of `blocks` with history, the caret after the first `after` in the document's text. */
function stateOf(blocks: BlockNode[], after: string): EditorState {
  const doc = docFromBlocks(blocks)
  let pos = -1
  doc.descendants((node, at) => {
    if (pos >= 0 || !node.isText) return pos < 0
    const k = node.text!.indexOf(after)
    if (k >= 0) pos = at + k + after.length
    return false
  })
  const state = EditorState.create({ doc, plugins: [history()] })
  return state.apply(state.tr.setSelection(TextSelection.create(doc, pos)))
}

/** The text before and after the caret in its textblock. */
function aroundCaret(state: EditorState): [string, string] {
  const $head = state.selection.$head
  const text = $head.parent.textContent
  return [text.slice(0, $head.parentOffset), text.slice($head.parentOffset)]
}

const typed = (state: EditorState, text: string) => state.apply(state.tr.insertText(text))

function undone(state: EditorState): EditorState {
  let out = state
  undo(state, (tr) => {
    out = state.apply(tr)
  })
  return out
}

describe('mergeTransaction', () => {
  it('outside changes above and below the caret keep the caret after the typed X, and Undo takes back only the X', () => {
    let state = stateOf([para('First line'), para('Middle line'), para('Last line')], 'Mi')
    state = typed(state, 'X')
    expect(aroundCaret(state)).toEqual(['MiX', 'ddle line'])
    const next = docFromBlocks([para('First line, outside'), para('MiXddle line'), para('Last line, outside')])
    state = state.apply(mergeTransaction(state, next)!)
    expect(plainTextOfDoc(state.doc)).toBe(plainTextOfDoc(next))
    expect(aroundCaret(state)).toEqual(['MiX', 'ddle line'])
    state = undone(state)
    expect(plainTextOfDoc(state.doc)).toBe(plainTextOfDoc(docFromBlocks([para('First line, outside'), para('Middle line'), para('Last line, outside')])))
  })

  it('a clash added at the end of the edited line goes after the caret, which stays after the typing', () => {
    let state = stateOf([para('One')], 'One')
    state = typed(state, ' mine')
    const next = docFromBlocks([{ type: 'paragraph', content: [{ text: 'One mine' }, { type: 'hardBreak' }, { text: 'One theirs' }] } as unknown as BlockNode])
    state = state.apply(mergeTransaction(state, next)!)
    expect(state.doc.eq(next)).toBe(true)
    expect(aroundCaret(state)[0]).toBe('One mine')
  })

  it('items of a list changed outside around the edited item leave its caret and its undo alone', () => {
    let state = stateOf([bullets('alpha', 'beta', 'gamma')], 'be')
    state = typed(state, 'Z')
    const next = docFromBlocks([bullets('ALPHA', 'beZta', 'GAMMA')])
    const changes = mergeChanges(state.doc, next)
    expect(changes).toHaveLength(2)
    state = state.apply(mergeTransaction(state, next)!)
    expect(state.doc.eq(next)).toBe(true)
    expect(aroundCaret(state)).toEqual(['beZ', 'ta'])
    state = undone(state)
    expect(state.doc.eq(docFromBlocks([bullets('ALPHA', 'beta', 'GAMMA')]))).toBe(true)
  })

  it('blocks inserted and removed outside are runs of their own; a formatted line keeps its marks', () => {
    let state = stateOf([bold('Warm grain'), para('Keep')], 'Keep')
    state = typed(state, 's')
    const next = docFromBlocks([para('New first'), bold('Warm grain'), para('Keeps')])
    state = state.apply(mergeTransaction(state, next)!)
    expect(state.doc.eq(next)).toBe(true)
    expect(aroundCaret(state)).toEqual(['Keeps', ''])
  })

  it('nothing to change gives no transaction', () => {
    const state = stateOf([para('Same')], 'Sa')
    expect(mergeTransaction(state, docFromBlocks([para('Same')]))).toBeNull()
  })
})
