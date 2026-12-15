import { lcsStringMatches } from '../notes/noteMerge.ts'
import { isHardBreakInline } from '../types.ts'
import type { BlockNode, FontId, InlineNode, InlineRun } from '../types.ts'

/**
 * T11: underline and a font on part of a line survive an agent's edit. Markdown cannot hold either, so they
 * are carried over from the text as it was, word by word (`lcsStringMatches` over words, the spaces between
 * them and line breaks):
 *
 * - a word the agent left alone keeps its underline and font, character for character;
 * - new words standing where old words were removed (between the same two matched neighbours, or a line's
 *   start or end) take the underline and font of the removed words when those all had the same pair, and
 *   are plain otherwise (also when the removed run held no word);
 * - words the agent added are plain, even inside an underlined run;
 * - a space takes what the words on both sides of it share, so an underline is not broken word by word.
 *
 * Bold, italic, strikethrough, code and links stay whatever the agent's Markdown says. Pure.
 */

/** What is carried for one character: underline, and a font when it is not the card's own. */
interface Carried {
  underline: boolean
  font: FontId | undefined
}

const PLAIN: Carried = { underline: false, font: undefined }
const sameCarried = (a: Carried, b: Carried) => a.underline === b.underline && a.font === b.font
const isStyled = (c: Carried) => c.underline || c.font !== undefined

/** A word, a run of spaces, or a line break, with where its characters are (new side) and how they look (old side). */
interface Token {
  kind: 'word' | 'space' | 'break'
  text: string
  /** Index of the line (paragraph or heading) and of its first character there. */
  line: number
  at: number
  /** The look of each character (old side). */
  looks: Carried[]
}

/** Each paragraph's or heading's inline content of `blocks`, in reading order. */
function linesOf(blocks: readonly BlockNode[], out: Array<readonly InlineNode[]> = []): Array<readonly InlineNode[]> {
  for (const b of blocks) {
    switch (b.type) {
      case 'paragraph':
      case 'heading':
        out.push(b.content ?? [])
        break
      case 'blockquote':
        linesOf(b.blocks, out)
        break
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        for (const item of b.items) linesOf(item.blocks, out)
        break
      default:
        break
    }
  }
  return out
}

/** `blocks` with each paragraph's or heading's content replaced by `fn` of it, in the order `linesOf` gives. */
function mapLines(blocks: readonly BlockNode[], fn: (content: readonly InlineNode[]) => InlineNode[]): BlockNode[] {
  return blocks.map((b): BlockNode => {
    switch (b.type) {
      case 'paragraph': {
        const content = fn(b.content ?? [])
        return content.length > 0 ? { ...b, content } : b
      }
      case 'heading': {
        const content = fn(b.content ?? []).filter((n): n is InlineRun => !isHardBreakInline(n))
        return content.length > 0 ? { ...b, content } : b
      }
      case 'blockquote':
        return { ...b, blocks: mapLines(b.blocks, fn) }
      case 'bulletList':
      case 'orderedList':
        return { ...b, items: b.items.map((i) => ({ blocks: mapLines(i.blocks, fn) })) }
      case 'taskList':
        return { ...b, items: b.items.map((i) => ({ checked: i.checked, blocks: mapLines(i.blocks, fn) })) }
      default:
        return b
    }
  })
}

const lookOf = (run: InlineRun): Carried => ({ underline: run.underline === true, font: run.font })

/** The tokens of `lines`: words and spaces, with a break between lines and at each hard break. */
function tokensOf(lines: Array<readonly InlineNode[]>): Token[] {
  const out: Token[] = []
  lines.forEach((content, line) => {
    if (line > 0) out.push({ kind: 'break', text: '\n', line, at: 0, looks: [] })
    let at = 0
    let current: Token | null = null
    const close = () => {
      if (current) out.push(current)
      current = null
    }
    for (const node of content) {
      if (isHardBreakInline(node)) {
        close()
        out.push({ kind: 'break', text: '\n', line, at, looks: [] })
        continue
      }
      const look = lookOf(node)
      // Code units, so offsets match the run text's indices.
      for (let i = 0; i < node.text.length; i++, at++) {
        const ch = node.text[i]!
        const kind = /\s/.test(ch) ? 'space' : 'word'
        if (!current || current.kind !== kind) {
          close()
          current = { kind, text: '', line, at, looks: [] }
        }
        current.text += ch
        current.looks.push(look)
      }
    }
    close()
  })
  return out
}

const keyOf = (t: Token) => (t.kind === 'break' ? '\u0000' : t.text)

/** The one look every character of the `words` shares, or null when they differ. Plain when there are none. */
function sharedLook(words: readonly Token[]): Carried | null {
  let shared: Carried | null = null
  for (const w of words) {
    for (const look of w.looks) {
      if (!shared) shared = look
      else if (!sameCarried(shared, look)) return null
    }
  }
  return shared ?? PLAIN
}

/**
 * The new `proposed` blocks with underline and fonts carried over from `current` (the blocks they stand in
 * for) by T11. The same blocks when `current` has no underline or font to carry.
 */
export function carryLooks(current: readonly BlockNode[], proposed: readonly BlockNode[]): BlockNode[] {
  const oldTokens = tokensOf(linesOf(current))
  if (!oldTokens.some((t) => t.looks.some(isStyled))) return proposed.slice()
  const newLines = linesOf(proposed)
  const newTokens = tokensOf(newLines)
  const looks: Array<Array<Carried | undefined>> = newLines.map(() => [])
  const setLooks = (t: Token, at: (i: number) => Carried) => {
    for (let i = 0; i < t.text.length; i++) looks[t.line]![t.at + i] = at(i)
  }

  const matches = lcsStringMatches(oldTokens.map(keyOf), newTokens.map(keyOf))
  // Matched words keep their looks character for character.
  for (const [oi, ni] of matches) {
    const t = newTokens[ni]!
    if (t.kind === 'word') setLooks(t, (i) => oldTokens[oi]!.looks[i]!)
  }
  // The new words between two matched words (or line breaks) stand where the old words between them were.
  // A matched space is no neighbour: "[Matte] {Courier: laminate}" to "Gloss finish" is one replacement.
  const anchors = matches.filter(([, ni]) => newTokens[ni]!.kind !== 'space')
  const bounds: Array<[number, number]> = [[-1, -1], ...anchors, [oldTokens.length, newTokens.length]]
  for (let k = 1; k < bounds.length; k++) {
    const [o0, n0] = bounds[k - 1]!
    const [o1, n1] = bounds[k]!
    const added = newTokens.slice(n0 + 1, n1).filter((t) => t.kind === 'word')
    if (added.length === 0) continue
    const removed = oldTokens.slice(o0 + 1, o1).filter((t) => t.kind === 'word')
    const look = removed.length > 0 ? sharedLook(removed) ?? PLAIN : PLAIN
    for (const t of added) setLooks(t, () => look)
  }
  // A space takes what the words on both sides of it share on the same line; else it is plain.
  newTokens.forEach((t, i) => {
    if (t.kind !== 'space') return
    const before = newTokens[i - 1]
    const after = newTokens[i + 1]
    let look = PLAIN
    if (before?.kind === 'word' && after?.kind === 'word') {
      const a = looks[before.line]![before.at + before.text.length - 1] ?? PLAIN
      const b = looks[after.line]![after.at] ?? PLAIN
      look = { underline: a.underline && b.underline, font: a.font === b.font ? a.font : undefined }
    }
    setLooks(t, () => look)
  })

  let line = 0
  return mapLines(proposed, (content) => {
    const lineLooks = looks[line++]!
    const out: InlineNode[] = []
    let at = 0
    for (const node of content) {
      if (isHardBreakInline(node)) {
        out.push(node)
        continue
      }
      let start = 0
      for (let i = 1; i <= node.text.length; i++) {
        const prev = lineLooks[at + i - 1] ?? PLAIN
        if (i < node.text.length && sameCarried(prev, lineLooks[at + i] ?? PLAIN)) continue
        const run: InlineRun = { ...node, text: node.text.slice(start, i) }
        if (prev.underline) run.underline = true
        if (prev.font !== undefined) run.font = prev.font
        out.push(run)
        start = i
      }
      at += node.text.length
    }
    return out
  })
}
