/**
 * T3, N20: an edited note card takes a live merge as the smallest changes that turn its document into
 * the merged one, so that what the person typed is left alone. Blocks both sides hold unchanged are
 * matched first (whole nodes, in order); a run of changed blocks that pairs one to one with blocks of
 * the same kind is looked into (a list's items, a quote's paragraphs), and a changed textblock is
 * changed only from its first differing character to its last. Everything else is replaced as a run.
 *
 * Applied as several steps of one transaction, this keeps the caret where it was (a step that does not
 * touch its paragraph does not move it) and keeps the edit's own undo history: an undo step of typing
 * that no change touched still undoes just that typing.
 */
import { Fragment, Slice } from 'prosemirror-model'
import type { Node as PMNode } from 'prosemirror-model'
import { TextSelection } from 'prosemirror-state'
import type { EditorState, Transaction } from 'prosemirror-state'

/** One change, in positions of the old document. */
export interface MergeChange {
  from: number
  to: number
  content: Fragment
}

const childrenOf = (f: Fragment): PMNode[] => {
  const out: PMNode[] = []
  f.forEach((n) => out.push(n))
  return out
}

/** Index pairs of equal nodes (`eq`) in order, longest first; large runs fall back to equal ends only. */
function matchNodes(a: readonly PMNode[], b: readonly PMNode[]): Array<[number, number]> {
  let start = 0
  while (start < a.length && start < b.length && a[start]!.eq(b[start]!)) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1]!.eq(b[endB - 1]!)) {
    endA--
    endB--
  }
  const out: Array<[number, number]> = []
  for (let i = 0; i < start; i++) out.push([i, i])
  const m = endA - start
  const n = endB - start
  if (m > 0 && n > 0 && m * n <= 250_000) {
    const stride = n + 1
    const dp = new Int32Array((m + 1) * stride)
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * stride + j] = a[start + i]!.eq(b[start + j]!) ? dp[(i + 1) * stride + j + 1]! + 1 : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + j + 1]!)
      }
    }
    for (let i = 0, j = 0; i < m && j < n; ) {
      if (a[start + i]!.eq(b[start + j]!)) {
        out.push([start + i, start + j])
        i++
        j++
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) i++
      else j++
    }
  }
  for (let i = endA, j = endB; i < a.length; i++, j++) out.push([i, j])
  return out
}

/** The change inside one textblock, from its first differing character to its last; `start` is where its content begins. */
function textblockChange(a: PMNode, b: PMNode, start: number, out: MergeChange[]) {
  const s = a.content.findDiffStart(b.content)
  if (s === null) return
  const end = a.content.findDiffEnd(b.content)
  let endA = end?.a ?? a.content.size
  let endB = end?.b ?? b.content.size
  const overlap = s - Math.min(endA, endB)
  if (overlap > 0) {
    endA += overlap
    endB += overlap
  }
  out.push({ from: start + s, to: start + endA, content: b.content.cut(s, endB) })
}

function contentChanges(a: Fragment, b: Fragment, at: number, out: MergeChange[]) {
  const an = childrenOf(a)
  const bn = childrenOf(b)
  const offsets: number[] = []
  let p = at
  for (const n of an) {
    offsets.push(p)
    p += n.nodeSize
  }
  offsets.push(p)
  let i = 0
  let j = 0
  for (const [mi, mj] of [...matchNodes(an, bn), [an.length, bn.length] as [number, number]]) {
    const oldRun = an.slice(i, mi)
    const newRun = bn.slice(j, mj)
    if (oldRun.length > 0 || newRun.length > 0) {
      const paired = oldRun.length === newRun.length && oldRun.every((n, k) => !n.isLeaf && !n.isText && n.sameMarkup(newRun[k]!))
      if (paired) {
        oldRun.forEach((n, k) => {
          const inner = offsets[i + k]! + 1
          if (n.isTextblock) textblockChange(n, newRun[k]!, inner, out)
          else contentChanges(n.content, newRun[k]!.content, inner, out)
        })
      } else out.push({ from: offsets[i]!, to: offsets[mi]!, content: Fragment.fromArray(newRun) })
    }
    i = mi + 1
    j = mj + 1
  }
}

/** The smallest changes, in document order, that turn `oldDoc` into `newDoc`. */
export function mergeChanges(oldDoc: PMNode, newDoc: PMNode): MergeChange[] {
  const out: MergeChange[] = []
  contentChanges(oldDoc.content, newDoc.content, 0, out)
  return out
}

/**
 * A transaction that turns the state's document into `next` by `mergeChanges`, kept out of the undo
 * history, with the caret and range kept on the words they were on (a change that starts exactly at
 * the caret goes after it, as text typed after the caret would).
 */
export function mergeTransaction(state: EditorState, next: PMNode): Transaction | null {
  const changes = mergeChanges(state.doc, next)
  if (changes.length === 0) return null
  const tr = state.tr
  // Last first, so that each change's positions in the old document still hold.
  for (let k = changes.length - 1; k >= 0; k--) {
    const c = changes[k]!
    tr.replace(c.from, c.to, new Slice(c.content, 0, 0))
  }
  const sel = state.selection
  if (sel instanceof TextSelection) {
    const anchor = tr.mapping.map(sel.anchor, -1)
    const head = tr.mapping.map(sel.head, -1)
    tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)))
  }
  return tr.setMeta('addToHistory', false)
}
