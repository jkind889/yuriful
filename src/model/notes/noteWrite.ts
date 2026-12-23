import { isHardBreakInline } from '../types.ts'
import type { BlockNode, FontId, InlineNode, InlineRun } from '../types.ts'
import { canonicalNoteBlock, canonicalNoteBlocks, fontIdToNoteAttr, isValidWebUrl, isVaultRelativeImageSrc, readNoteMarkdown, sameNoteRunFormat } from './noteMarkdown.ts'
import { wikiLinks } from '../wikiLinks.ts'
import { lcsStringMatches } from './noteMerge.ts'
import { isHardBreak } from './types.ts'
import type { CodeFenceMeta, HardBreakStyle, NoteBlock, NoteDocument, NoteInline, NoteListItem, NoteRun, NoteTaskItem } from './types.ts'

/** Differential Markdown writer for Yuriful notes (Spec rules 63, 65, 66, T2, T4; Plan N2–N6). */

interface SourceLine { text: string; eol: '' | '\n' | '\r\n' | '\r' }

function splitLinesWithEol(text: string): SourceLine[] {
  const out: SourceLine[] = []
  const re = /([^\r\n]*)(\r\n|\n|\r|$)/g
  for (let m = re.exec(text); m && !(m[0] === '' && m.index === text.length); m = re.exec(text)) {
    out.push({ text: m[1]!, eol: m[2] as SourceLine['eol'] })
    if (m[2] === '') break
  }
  return out
}

const joinSourceLines = (lines: readonly SourceLine[]): string => lines.map((l) => l.text + l.eol).join('')
const stripLastEol = (s: string): string => s.replace(/(?:\r\n|\n|\r)$/, '')
const normalizeLf = (s: string): string => s.replace(/\r\n|\r/g, '\n')
const toEol = (s: string, eol: string): string => {
  const lf = normalizeLf(s)
  return eol === '\n' ? lf : lf.replace(/\n/g, eol)
}
function stripBreakStyles(b: NoteBlock): NoteBlock {
  const c = canonicalNoteBlock(b)
  switch (c.type) {
    case 'paragraph':
      return c.content
        ? { type: 'paragraph', content: c.content.map((item) => (isHardBreak(item) ? { type: 'hardBreak' } : item)) }
        : c
    case 'blockquote':
      return { type: 'blockquote', blocks: c.blocks.map(stripBreakStyles) }
    case 'bulletList':
      return { type: 'bulletList', items: c.items.map((it) => ({ blocks: it.blocks.map(stripBreakStyles) })) }
    case 'orderedList':
      return {
        type: 'orderedList',
        ...(c.start !== undefined && { start: c.start }),
        items: c.items.map((it) => ({ blocks: it.blocks.map(stripBreakStyles) })),
      }
    case 'taskList':
      return { type: 'taskList', items: c.items.map((it) => ({ checked: it.checked, blocks: it.blocks.map(stripBreakStyles) })) }
    default:
      return c
  }
}

const looseBlockKey = (b: NoteBlock): string => JSON.stringify(stripBreakStyles(b))
const looseSameBlock = (a: NoteBlock, b: NoteBlock): boolean => looseBlockKey(a) === looseBlockKey(b)

/**
 * True when every `hardBreak` in `cur` is compatible with the corresponding `hardBreak` in `orig`:
 * a `hardBreak` with `style: undefined` (as produced by `blocksToNoteDoc`) matches any original
 * syntax (`'newline' | 'two-spaces' | 'backslash'`), while an explicit `style` must match `orig`.
 */
function breakStylesCompatible(cur: NoteBlock, orig: NoteBlock): boolean {
  if (cur.type !== orig.type) return false
  if (cur.type === 'paragraph' && orig.type === 'paragraph') {
    const cb = (cur.content ?? []).filter(isHardBreak)
    const ob = (orig.content ?? []).filter(isHardBreak)
    if (cb.length !== ob.length) return false
    return cb.every((b, i) => b.style === undefined || b.style === (ob[i]!.style ?? 'newline'))
  }
  if (cur.type === 'blockquote' && orig.type === 'blockquote') {
    return cur.blocks.length === orig.blocks.length && cur.blocks.every((b, i) => breakStylesCompatible(b, orig.blocks[i]!))
  }
  if ((cur.type === 'bulletList' || cur.type === 'orderedList' || cur.type === 'taskList') && cur.type === orig.type) {
    return (
      cur.items.length === orig.items.length &&
      cur.items.every(
        (it, i) =>
          it.blocks.length === orig.items[i]!.blocks.length &&
          it.blocks.every((b, k) => breakStylesCompatible(b, orig.items[i]!.blocks[k]!)),
      )
    )
  }
  return true
}

const matchesBlock = (cur: NoteBlock, orig: NoteBlock): boolean => looseSameBlock(cur, orig) && breakStylesCompatible(cur, orig)
const matchesBlocks = (cur: readonly NoteBlock[], orig: readonly NoteBlock[]): boolean =>
  cur.length === orig.length && cur.every((v, i) => matchesBlock(v, orig[i]!))

// ---- Quiet tidying (Spike 1 Q9, N5, T2) -----------------------------------------------------

const isEmptyParagraph = (b: NoteBlock): boolean =>
  b.type === 'paragraph' && (!b.content || b.content.length === 0 || b.content.every((x) => !isHardBreak(x) && x.text === ''))
const isEmptyTaskItem = (item: NoteTaskItem): boolean => item.blocks.length === 0 || item.blocks.every(isEmptyParagraph)

function mergeRuns(runs: readonly NoteRun[]): NoteRun[] {
  const out: NoteRun[] = []
  for (const r of runs) {
    if (r.text === '') continue
    const last = out[out.length - 1]
    if (last && sameNoteRunFormat(last, r)) last.text += r.text
    else out.push({ ...r })
  }
  return out
}

const DELIM_MARKS = ['bold', 'italic', 'strike'] as const

function tidyDelimiterSpaces(input: readonly NoteRun[], inHeading: boolean): NoteRun[] {
  let runs = mergeRuns(input.map((r) => (inHeading && r.bold ? (() => { const c = { ...r }; delete c.bold; return c })() : r)))
  for (let pass = 0; pass < 4; pass++) {
    let changed = false
    for (const mark of DELIM_MARKS) {
      const next: NoteRun[] = []
      for (let i = 0; i < runs.length; ) {
        if (!runs[i]![mark] || runs[i]!.code) { next.push(runs[i++]!); continue }
        let end = i + 1
        while (end < runs.length && runs[end]![mark] && !runs[end]!.code) end++
        const seg = runs.slice(i, end).map((r) => ({ ...r }))
        const lead = /^([ \t]+)/.exec(seg[0]!.text)?.[1]
        if (lead) {
          changed = true
          const outRun: NoteRun = { ...seg[0]!, text: lead }
          delete outRun[mark]
          next.push(outRun)
          seg[0]!.text = seg[0]!.text.slice(lead.length)
        }
        const nonEmpty = seg.filter((r) => r.text !== '')
        let tailRun: NoteRun | null = null
        if (nonEmpty.length > 0) {
          const last = nonEmpty[nonEmpty.length - 1]!
          const trail = /([ \t]+)$/.exec(last.text)?.[1]
          if (trail) {
            changed = true
            tailRun = { ...last, text: trail }
            delete tailRun[mark]
            last.text = last.text.slice(0, -trail.length)
          }
        }
        for (const r of nonEmpty) if (r.text !== '') next.push(r)
        if (tailRun) next.push(tailRun)
        i = end
      }
      runs = mergeRuns(next)
    }
    if (!changed) break
  }
  return runs
}

// ---- Inline serialization -------------------------------------------------------------------

const ASCII_PUNCT = /^[!-/:-@[-`{-~]$/
const WORD_CHAR = /^[\p{L}\p{N}]$/u
const HTML_ENTITY = /^&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/

function writeCodeSpan(text: string): string {
  let maxRun = 0
  for (let i = 0, cur = 0; i < text.length; i++) {
    cur = text.charCodeAt(i) === 96 ? cur + 1 : 0
    if (cur > maxRun) maxRun = cur
  }
  const fence = '`'.repeat(maxRun + 1)
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && /[^ ]/.test(text))
  return pad ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}

/** Work across runs so a name in bold still writes as [[**Proof**]]. Code,
 * web links and brackets that would form a Markdown link stay escaped. */
function wikiBrackets(runs: readonly NoteRun[]): Map<NoteRun, Set<number>> {
  const keep = new Map<NoteRun, Set<number>>()
  const text = runs.map(r => r.text).join('')
  if (!text.includes('[[')) return keep
  let first = 0
  let at = 0
  for (const { start, end } of wikiLinks(text)) {
    if (text[end] === '(' || (text[end] === '[' && text[end + 1] !== '[')) continue
    const inner = text.slice(start + 2, end - 2)
    if (escapeWords(inner, false) !== inner) continue
    while (at + runs[first]!.text.length <= start) at += runs[first++]!.text.length
    let last = first
    let stop = at + runs[first]!.text.length
    while (stop < end) stop += runs[++last]!.text.length
    if (stop === end && runs[last + 1]?.url) continue
    if (runs.slice(first, last + 1).some(r => r.code || r.url)) continue
    // Formatting may split the target, but splitting a pair of brackets
    // would leave no literal token to follow in the file.
    if (at + runs[first]!.text.length < start + 2 || stop - runs[last]!.text.length > end - 2) continue
    for (const [i, offset] of [[first, start - at], [last, end - 2 - stop + runs[last]!.text.length]] as const) {
      const run = runs[i]!
      const positions = keep.get(run) ?? new Set<number>()
      positions.add(offset).add(offset + 1)
      keep.set(run, positions)
    }
  }
  return keep
}

function escapeWords(text: string, nextStartsWithPunct: boolean, brackets?: Set<number>): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    const prev = i > 0 ? text[i - 1]! : ''
    const next = i + 1 < text.length ? text[i + 1]! : ''
    if (ch === '\\') out += (next !== '' && ASCII_PUNCT.test(next)) || (next === '' && nextStartsWithPunct) ? '\\\\' : '\\'
    else if (ch === '*' || ch === '`' || ch === '<' || ((ch === '[' || ch === ']') && !brackets?.has(i))) out += '\\' + ch
    else if (ch === '~') out += prev === '~' || next === '~' || (next === '' && nextStartsWithPunct) ? '\\~' : '~'
    else if (ch === '_') out += prev !== '' && next !== '' && WORD_CHAR.test(prev) && WORD_CHAR.test(next) ? '_' : '\\_'
    else if (ch === '&' && HTML_ENTITY.test(text.slice(i))) out += '\\&'
    else out += ch
  }
  return out
}

function escapeLineBoundaries(line: string, kind: 'paragraph' | 'heading', inBulletFirst: boolean, startsRaw: boolean, endsRaw: boolean): string {
  let out = line
  if (kind === 'paragraph' && startsRaw) {
    if (/^(?:#{1,6}(?:[ \t]|$)|>|[-+](?:[ \t]|$)|-{2,}[ \t]*$|={1,}[ \t]*$)/.test(out)) out = '\\' + out
    else if (/^(\d{1,9})([.)])(?:[ \t]|$)/.test(out)) out = out.replace(/^(\d{1,9})([.)])/, '$1\\$2')
    else if (inBulletFirst && /^\[[ xX]\](?:[ \t]|$)/.test(out)) out = '\\' + out
  }
  if (kind === 'heading' && endsRaw && /(?:^|[ \t])#+$/.test(out)) out = out.replace(/#$/, '\\#')
  return out
}

type LayerName = 'font' | 'underline' | 'url' | 'strike' | 'bold' | 'italic'
const LAYER_PRIORITY: readonly LayerName[] = ['font', 'underline', 'url', 'strike', 'bold', 'italic']
const layerKey = (r: NoteRun, l: LayerName): string | undefined => (l === 'font' ? r.font : l === 'url' ? r.url : r[l] ? '1' : undefined)
const formatDest = (url: string): string => (/[\s()<>]/.test(url) ? `<${url.replace(/ /g, '%20').replace(/</g, '%3C').replace(/>/g, '%3E')}>` : url)

function wrapLayer(layer: LayerName, val: string, inner: string): string {
  if (layer === 'font') return `<span data-font="${fontIdToNoteAttr(val as FontId)}">${inner}</span>`
  if (layer === 'underline') return `<u>${inner}</u>`
  if (layer === 'url') return `[${inner}](${formatDest(val)})`
  if (layer === 'strike') return `~~${inner}~~`
  return layer === 'bold' ? `**${inner}**` : `*${inner}*`
}

function serializeRuns(runs: readonly NoteRun[], allowed: ReadonlySet<LayerName>, hasFollowing: boolean, brackets: Map<NoteRun, Set<number>>): string {
  let out = ''
  for (let i = 0; i < runs.length; ) {
    const cur = runs[i]!
    let bestLayer: LayerName | null = null
    let bestEnd = i
    let bestScore = -1
    for (let prio = 0; prio < LAYER_PRIORITY.length; prio++) {
      const layer = LAYER_PRIORITY[prio]!
      if (!allowed.has(layer)) continue
      const k = layerKey(cur, layer)
      if (k === undefined) continue
      let end = i + 1
      while (end < runs.length && layerKey(runs[end]!, layer) === k) end++
      const segText = runs.slice(i, end).map((r) => r.text).join('')
      const edgeBad = (layer === 'strike' || layer === 'bold' || layer === 'italic') && (/^\s|\s$/.test(segText))
      const score = (end - i) * 1000 + (edgeBad ? -500 : 0) + (10 - prio)
      if (score > bestScore) { bestScore = score; bestLayer = layer; bestEnd = end }
    }
    if (bestLayer) {
      const nextAllowed = new Set(allowed)
      nextAllowed.delete(bestLayer)
      out += wrapLayer(bestLayer, layerKey(cur, bestLayer)!, serializeRuns(runs.slice(i, bestEnd), nextAllowed, true, brackets))
      i = bestEnd
    } else {
      out += cur.code ? writeCodeSpan(cur.text) : escapeWords(cur.text, i < runs.length - 1 || hasFollowing, brackets.get(cur))
      i++
    }
  }
  return out
}

function writeLineRuns(runs: readonly NoteRun[], kind: 'paragraph' | 'heading', inBulletFirst = false): string {
  const tidied = tidyDelimiterSpaces(runs, kind === 'heading')
  if (tidied.length === 0) return ''
  const allowed = new Set<LayerName>(kind === 'heading' ? LAYER_PRIORITY.filter((l) => l !== 'bold') : LAYER_PRIORITY)
  const raw = serializeRuns(tidied, allowed, false, wikiBrackets(tidied))
  const isRaw = (r: NoteRun) => !r.code && !r.bold && !r.italic && !r.strike && !r.underline && !r.font && !r.url
  return escapeLineBoundaries(raw, kind, inBulletFirst, isRaw(tidied[0]!), isRaw(tidied[tidied.length - 1]!))
}

type LineBreakStyle = HardBreakStyle | 'unspecified' | null
interface LogicalLine { runs: NoteRun[]; breakAfter: LineBreakStyle }

function splitIntoLogicalLines(content: readonly NoteInline[] | undefined): LogicalLine[] {
  const lines: LogicalLine[] = [{ runs: [], breakAfter: null }]
  for (const item of content ?? []) {
    if (isHardBreak(item)) { lines[lines.length - 1]!.breakAfter = item.style ?? 'unspecified'; lines.push({ runs: [], breakAfter: null }) }
    else lines[lines.length - 1]!.runs.push(item)
  }
  return lines
}

const breakSuffix = (style: LineBreakStyle): string => (style === 'two-spaces' ? '  ' : style === 'backslash' ? '\\' : '')

const lineBreakCompatible = (cur: LineBreakStyle, orig: LineBreakStyle): boolean => {
  if ((cur !== null) !== (orig !== null)) return false
  if (cur === null || cur === 'unspecified') return true
  return cur === (orig === 'unspecified' ? 'newline' : orig)
}

function writeParagraphLines(content: readonly NoteInline[] | undefined, inBulletFirst = false): string[] {
  return splitIntoLogicalLines(content).map((l, idx) => writeLineRuns(l.runs, 'paragraph', idx === 0 && inBulletFirst) + breakSuffix(l.breakAfter))
}

// ---- Fresh block serialization --------------------------------------------------------------

function fenceForCode(text: string, char: '`' | '~' = '`', minLen = 3): string {
  let maxRun = minLen - 1
  const re = new RegExp(`^[ ]{0,3}(${char}+)`)
  for (const line of text.split('\n')) { const m = re.exec(line); if (m && m[1]!.length > maxRun) maxRun = m[1]!.length }
  return char.repeat(maxRun + 1)
}

function closingFenceFor(fence: CodeFenceMeta, rawText: string): string {
  const text = normalizeLf(rawText)
  const openRaw = fence.open.replace(/\r+$/, '')
  const m = /^([ ]{0,3})(`{3,}|~{3,})/.exec(openRaw)
  if (!m) return fenceForCode(text)
  const needed = fenceForCode(text, m[2]![0] as '`' | '~', m[2]!.length)
  return `${m[1]!}${needed}`
}

function writeCodeBlockFresh(rawText: string, fence?: CodeFenceMeta, forceClose = false): string {
  const text = normalizeLf(rawText)
  const openRaw = fence?.open.replace(/\r+$/, '')
  const closeRaw = fence && fence.close !== null ? fence.close.replace(/\r+$/, '') : null
  const m = openRaw !== undefined ? /^([ ]{0,3})(`{3,}|~{3,})(.*)$/.exec(openRaw) : null
  const indent = m ? m[1]! : ''
  const fenceChar = (m ? m[2]![0] : '`') as '`' | '~'
  const minLen = m ? m[2]!.length : 3
  const needed = fenceForCode(text, fenceChar, minLen)
  const open = m
    ? (needed.length === m[2]!.length ? openRaw! : `${indent}${needed}${m[3]!}`)
    : needed
  const close = m
    ? closeRaw !== null
      ? (needed.length === m[2]!.length ? closeRaw : `${indent}${needed}`)
      : forceClose
        ? `${indent}${needed}`
        : null
    : open
  if (text === '') return close !== null ? `${open}\n${close}` : open
  if (text === '\n') return close !== null ? `${open}\n\n\n${close}` : `${open}\n\n`
  const body = indent ? text.split('\n').map((l) => (l === '' ? '' : indent + l)).join('\n') : text
  return close !== null ? `${open}\n${body}\n${close}` : `${open}\n${body}`
}

const indentLines = (text: string, first: string, rest: string): string =>
  text.split('\n').map((l, i) => (i === 0 ? (l === '' ? first.trimEnd() : first + l) : l === '' ? '' : rest + l)).join('\n')
const isUnorderedLike = (b: NoteBlock | undefined) => b?.type === 'bulletList' || b?.type === 'taskList'

interface ListStyleCtx { bulletChar: '-' | '*'; orderedDelim: '.' | ')'; firstTopLevel: boolean; forceCloseCode?: boolean }

function writeListItemFresh(marker: string, blocks: readonly NoteBlock[], isBullet: boolean, isTask: boolean): string {
  const indent = ' '.repeat(isTask ? 2 : marker.length)
  let bTog = false
  let oTog = false
  const rendered = blocks.map((blk, idx) => {
    const prev = idx > 0 ? blocks[idx - 1] : undefined
    bTog = isUnorderedLike(blk) && isUnorderedLike(prev) ? !bTog : isUnorderedLike(blk) ? bTog : false
    oTog = blk.type === 'orderedList' && prev?.type === 'orderedList' ? !oTog : blk.type === 'orderedList' ? oTog : false
    if (idx === 0 && blk.type === 'paragraph') return writeParagraphLines(blk.content, isBullet).join('\n')
    return writeSingleBlockFresh(blk, { bulletChar: bTog ? '*' : '-', orderedDelim: oTog ? ')' : '.', firstTopLevel: false, forceCloseCode: idx < blocks.length - 1 })
  })
  if (blocks[0]?.type === 'divider' && !isTask) return `${marker.trimEnd()}\n${indentLines(rendered.join('\n\n'), indent, indent)}`
  let out = indentLines(rendered[0] ?? '', marker, indent)
  for (let k = 1; k < rendered.length; k++) out += '\n\n' + indentLines(rendered[k]!, indent, indent)
  return out
}

function writeSingleBlockFresh(b: NoteBlock, style: ListStyleCtx): string {
  switch (b.type) {
    case 'rawBlock':
    case 'htmlComment':
      return normalizeLf(b.text)
    case 'noteImage':
      return b.raw || `![${b.alt.replace(/([[\]])/g, '\\$1')}](${formatDest(b.src)})`
    case 'paragraph':
      return writeParagraphLines(b.content).join('\n')
    case 'heading': {
      const inner = writeLineRuns((b.content ?? []).filter((x): x is NoteRun => !isHardBreak(x)), 'heading')
      return inner === '' ? `${'#'.repeat(b.level)} ` : `${'#'.repeat(b.level)} ${inner}`
    }
    case 'divider':
      return style.firstTopLevel ? '***' : '---'
    case 'codeBlock':
      return writeCodeBlockFresh(b.text, b.fence, style.forceCloseCode)
    case 'blockquote':
      return writeBlocksFresh(b.blocks, false).split('\n').map((l) => (l === '' ? '>' : `> ${l}`)).join('\n')
    case 'bulletList': {
      const loose = b.items.some((it) => it.blocks.length > 1)
      return b.items.map((it) => writeListItemFresh(`${style.bulletChar} `, it.blocks, true, false)).join(loose ? '\n\n' : '\n')
    }
    case 'orderedList': {
      const start = b.start ?? 1
      const loose = b.items.some((it) => it.blocks.length > 1)
      return b.items.map((it, idx) => writeListItemFresh(`${start + idx}${style.orderedDelim} `, it.blocks, false, false)).join(loose ? '\n\n' : '\n')
    }
    case 'taskList': {
      const kept = b.items.filter((it) => !isEmptyTaskItem(it))
      if (kept.length === 0) return ''
      const loose = kept.some((it) => it.blocks.length > 1)
      return kept.map((it) => writeListItemFresh(`${style.bulletChar} [${it.checked ? 'x' : ' '}] `, it.blocks, false, true)).join(loose ? '\n\n' : '\n')
    }
  }
}

const filterTopBlocks = (blocks: readonly NoteBlock[]): NoteBlock[] =>
  blocks.filter((b) => !isEmptyParagraph(b) && !(b.type === 'taskList' && b.items.every(isEmptyTaskItem)))

function writeBlocksFresh(blocks: readonly NoteBlock[], topLevel: boolean): string {
  const list = topLevel ? filterTopBlocks(blocks) : blocks
  const chunks: string[] = []
  let bTog = false
  let oTog = false
  for (let i = 0; i < list.length; i++) {
    const b = list[i]!
    const prev = i > 0 ? list[i - 1] : undefined
    bTog = isUnorderedLike(b) && isUnorderedLike(prev) ? !bTog : isUnorderedLike(b) ? bTog : false
    oTog = b.type === 'orderedList' && prev?.type === 'orderedList' ? !oTog : b.type === 'orderedList' ? oTog : false
    const rendered = writeSingleBlockFresh(b, { bulletChar: bTog ? '*' : '-', orderedDelim: oTog ? ')' : '.', firstTopLevel: topLevel && i === 0, forceCloseCode: i < list.length - 1 })
    if (rendered !== '') chunks.push(rendered)
  }
  return chunks.join('\n\n')
}

// ---- Differential in-place block rewriters --------------------------------------------------

const sliceBlockText = (origLines: readonly SourceLine[], b: NoteBlock): string | null =>
  b.span ? stripLastEol(joinSourceLines(origLines.slice(b.span.startLine, b.span.endLine))) : null

const firstOrderedDelim = (text: string): '.' | ')' | null => {
  const m = /^[ \t]*\d{1,9}([.)])/.exec(text)
  return m ? (m[1] as '.' | ')') : null
}
const firstBulletChar = (text: string): '-' | '*' | '+' | null => {
  const m = /^[ \t]*([-*+])(?=[ \t])/.exec(text)
  return m ? (m[1] as '-' | '*' | '+') : null
}
const oppositeBullet = (ch: '-' | '*' | '+'): '-' | '*' => (ch === '-' ? '*' : '-')
const oppositeOrdered = (ch: '.' | ')'): '.' | ')' => (ch === '.' ? ')' : '.')

function switchListLineMarker(line: string, ordered: boolean, targetChar: '-' | '*' | '.' | ')', inQuote = false): string {
  const qp = inQuote ? (/^([ \t]*>[ \t]?)/.exec(line)?.[1] ?? '') : ''
  const rest = qp ? line.slice(qp.length) : line
  const switched = ordered
    ? rest.replace(/^([ \t]*\d{1,9})[.)]([ \t]+)/, `$1${targetChar}$2`)
    : rest.replace(/^([ \t]*)[-*+]([ \t]+)/, `$1${targetChar}$2`)
  return qp + switched
}

function switchPreservedListMarkers(
  text: string,
  origList: Extract<NoteBlock, { type: 'bulletList' | 'orderedList' | 'taskList' }>,
  targetChar: '-' | '*' | '.' | ')',
  eol: string,
  inQuote = false,
): string {
  if (!origList.span) return text
  const lines = normalizeLf(text).split('\n')
  const baseLine = origList.span.startLine
  const ordered = origList.type === 'orderedList'
  for (const item of origList.items) {
    if (!item.span) continue
    const rel = item.span.startLine - baseLine
    if (rel >= 0 && rel < lines.length) lines[rel] = switchListLineMarker(lines[rel]!, ordered, targetChar, inQuote)
  }
  return lines.join(eol)
}

interface EmittedBlock {
  text: string
  origIdx: number | null
  block: NoteBlock
}

function computeListCollision(
  curBlock: NoteBlock,
  curOrigIdx: number | null,
  prevEmitted: EmittedBlock | undefined,
  inQuote: boolean,
  firstTopLevel: boolean,
  forceCloseCode: boolean,
): { style: ListStyleCtx; collidePrevMarker?: '-' | '*' | '+' | '.' | ')' } {
  let bulletChar: '-' | '*' = '-'
  let orderedDelim: '.' | ')' = '.'
  let collidePrevMarker: '-' | '*' | '+' | '.' | ')' | undefined

  if (prevEmitted) {
    const prevFirst = inQuote ? prevEmitted.text.replace(/^[ \t]*>[ \t]?/, '') : prevEmitted.text
    const consecutiveOrig = prevEmitted.origIdx !== null && curOrigIdx !== null && curOrigIdx === prevEmitted.origIdx + 1
    if (curBlock.type === 'orderedList' && prevEmitted.block.type === 'orderedList') {
      const prevD = firstOrderedDelim(prevFirst) ?? '.'
      orderedDelim = oppositeOrdered(prevD)
      collidePrevMarker = prevD
    } else if (isUnorderedLike(curBlock) && isUnorderedLike(prevEmitted.block)) {
      const prevB = firstBulletChar(prevFirst) ?? '-'
      bulletChar = oppositeBullet(prevB)
      if (prevEmitted.block.type === curBlock.type || !consecutiveOrig) {
        collidePrevMarker = prevB
      }
    }
  }

  return { style: { bulletChar, orderedDelim, firstTopLevel, forceCloseCode }, collidePrevMarker }
}

function matchBlockLists(
  curBlocks: readonly NoteBlock[],
  origBlocks: readonly NoteBlock[],
): { exactMatch: Array<number | null>; editPair: Array<number | null> } {
  const newKeys = curBlocks.map(looseBlockKey)
  const origKeys = origBlocks.map(looseBlockKey)
  const exactMatch = new Array<number | null>(curBlocks.length).fill(null)
  const origUsed = new Array<boolean>(origBlocks.length).fill(false)

  for (const [ni, oi] of lcsStringMatches(newKeys, origKeys)) {
    if (matchesBlock(curBlocks[ni]!, origBlocks[oi]!)) { exactMatch[ni] = oi; origUsed[oi] = true }
  }
  for (let ni = 0; ni < curBlocks.length; ni++) {
    if (exactMatch[ni] !== null) continue
    const oi = origKeys.findIndex((k, idx) => !origUsed[idx] && k === newKeys[ni] && matchesBlock(curBlocks[ni]!, origBlocks[idx]!))
    if (oi >= 0) { exactMatch[ni] = oi; origUsed[oi] = true }
  }
  const editPair = new Array<number | null>(curBlocks.length).fill(null)
  for (let ni = 0; ni < curBlocks.length; ni++) {
    if (exactMatch[ni] !== null) continue
    let bestOi: number | null = ni < origBlocks.length && !origUsed[ni] && origBlocks[ni]!.type === curBlocks[ni]!.type ? ni : null
    if (bestOi === null) {
      let bestDist = Infinity
      for (let oi = 0; oi < origBlocks.length; oi++) {
        if (!origUsed[oi] && origBlocks[oi]!.type === curBlocks[ni]!.type && Math.abs(oi - ni) < bestDist) {
          bestDist = Math.abs(oi - ni); bestOi = oi
        }
      }
    }
    if (bestOi !== null) { editPair[ni] = bestOi; origUsed[bestOi] = true }
  }
  return { exactMatch, editPair }
}

function logicalLineKey(l: LogicalLine): string {
  return JSON.stringify([canonicalNoteBlock({ type: 'paragraph', content: l.runs }), l.breakAfter !== null])
}

function paragraphParsesSameAs(candidateLf: string, expected: NoteBlock): boolean {
  const parsed = readNoteMarkdown(candidateLf)
  return parsed.blocks.length === 1 && looseSameBlock(parsed.blocks[0]!, expected)
}

function isSelfContainedRawLine(rawLine: string, freshLine: string, hasBreakAfter: boolean): boolean {
  const suffix = hasBreakAfter ? '\nprobe' : ''
  const expected = readNoteMarkdown(freshLine + suffix)
  if (expected.blocks.length !== 1) return false
  return paragraphParsesSameAs(rawLine + suffix, expected.blocks[0]!)
}

function rewriteEditedParagraph(
  cur: Extract<NoteBlock, { type: 'paragraph' }>,
  orig: Extract<NoteBlock, { type: 'paragraph' }>,
  origLines: readonly SourceLine[],
  eol: string,
  inBulletFirst = false,
): string | null {
  if (!orig.span) return null
  const origL = splitIntoLogicalLines(orig.content)
  const curL = splitIntoLogicalLines(cur.content)
  const rawSlice = origLines.slice(orig.span.startLine, orig.span.endLine)
  if (origL.length !== rawSlice.length) return null

  const freshLines = curL.map((cl, idx) => writeLineRuns(cl.runs, 'paragraph', idx === 0 && inBulletFirst) + breakSuffix(cl.breakAfter))
  const expectedDoc = readNoteMarkdown(freshLines.join('\n'))
  if (expectedDoc.blocks.length !== 1) return null
  const expectedBlock = expectedDoc.blocks[0]!

  const matchedOrig = new Array<number | null>(curL.length).fill(null)
  for (const [ci, oi] of lcsStringMatches(curL.map(logicalLineKey), origL.map(logicalLineKey))) {
    if (lineBreakCompatible(curL[ci]!.breakAfter, origL[oi]!.breakAfter)) matchedOrig[ci] = oi
  }

  const candidateLines = curL.map((_, ci) => (matchedOrig[ci] !== null ? rawSlice[matchedOrig[ci]!]!.text : freshLines[ci]!))
  if (paragraphParsesSameAs(candidateLines.join('\n'), expectedBlock)) {
    return candidateLines.join(eol)
  }

  const repairedLines = curL.map((cl, ci) => {
    const oi = matchedOrig[ci] ?? null
    if (oi === null) return freshLines[ci]!
    const raw = rawSlice[oi]!.text
    return isSelfContainedRawLine(raw, freshLines[ci]!, cl.breakAfter !== null) ? raw : freshLines[ci]!
  })
  if (paragraphParsesSameAs(repairedLines.join('\n'), expectedBlock)) {
    return repairedLines.join(eol)
  }

  return freshLines.join(eol)
}

function rewriteEditedList(
  cur: Extract<NoteBlock, { type: 'bulletList' | 'orderedList' | 'taskList' }>,
  orig: Extract<NoteBlock, { type: 'bulletList' | 'orderedList' | 'taskList' }>,
  origLines: readonly SourceLine[],
  eol: string,
  forceMarker?: '-' | '*' | '.' | ')',
): string | null {
  const isTask = cur.type === 'taskList'
  const curItems: ReadonlyArray<NoteListItem | NoteTaskItem> = isTask
    ? cur.items.filter((it) => !isEmptyTaskItem(it))
    : cur.items
  if (curItems.length === 0) return ''
  if (!orig.span || cur.type !== orig.type) return null
  if (cur.type === 'orderedList' && orig.type === 'orderedList' && (cur.start ?? 1) !== (orig.start ?? 1)) return null
  if (!orig.items.every((it) => it.span)) return null

  const itemKey = (it: NoteListItem | NoteTaskItem): string =>
    isTask
      ? JSON.stringify({ checked: (it as NoteTaskItem).checked === true, blocks: it.blocks.map(stripBreakStyles) })
      : JSON.stringify(it.blocks.map(stripBreakStyles))

  const curKeys = curItems.map(itemKey)
  const origKeys = orig.items.map(itemKey)
  const exactMatch = new Array<number | null>(curItems.length).fill(null)
  const origUsed = new Array<boolean>(orig.items.length).fill(false)

  for (const [ci, oi] of lcsStringMatches(curKeys, origKeys)) {
    if (matchesBlocks(curItems[ci]!.blocks, orig.items[oi]!.blocks)) { exactMatch[ci] = oi; origUsed[oi] = true }
  }
  for (let ci = 0; ci < curItems.length; ci++) {
    if (exactMatch[ci] !== null) continue
    const oi = origKeys.findIndex((k, idx) => !origUsed[idx] && k === curKeys[ci] && matchesBlocks(curItems[ci]!.blocks, orig.items[idx]!.blocks))
    if (oi >= 0) { exactMatch[ci] = oi; origUsed[oi] = true }
  }

  const editPair = new Array<number | null>(curItems.length).fill(null)
  if (isTask) {
    for (let ci = 0; ci < curItems.length; ci++) {
      if (exactMatch[ci] !== null) continue
      const oi = orig.items.findIndex((oIt, idx) => !origUsed[idx] && matchesBlocks(curItems[ci]!.blocks, oIt.blocks))
      if (oi >= 0) { editPair[ci] = oi; origUsed[oi] = true }
    }
  }
  for (let ci = 0; ci < curItems.length; ci++) {
    if (exactMatch[ci] !== null || editPair[ci] !== null) continue
    let bestOi: number | null = ci < orig.items.length && !origUsed[ci] ? ci : null
    if (bestOi === null) {
      let bestDist = Infinity
      for (let oi = 0; oi < orig.items.length; oi++) {
        if (!origUsed[oi] && Math.abs(oi - ci) < bestDist) { bestDist = Math.abs(oi - ci); bestOi = oi }
      }
    }
    if (bestOi !== null) { editPair[ci] = bestOi; origUsed[bestOi] = true }
  }

  const isLoose =
    curItems.some((it) => it.blocks.length > 1) ||
    orig.items.some((it, idx) => idx + 1 < orig.items.length && it.span!.endLine < orig.items[idx + 1]!.span!.startLine)

  const samplePrefix = orig.items[0]?.markerPrefix ?? (cur.type === 'orderedList' ? '1. ' : isTask ? '- [ ] ' : '- ')
  const orderedSampleMatch = /^([ \t]*)\d+([.)])([ \t]+)$/.exec(samplePrefix)
  const adoptedOrderedDelim = forceMarker === '.' || forceMarker === ')' ? forceMarker : (orderedSampleMatch?.[2] ?? '.')
  const adoptedUnorderedBase =
    forceMarker === '-' || forceMarker === '*' ? samplePrefix.replace(/^([ \t]*)[-*+]/, `$1${forceMarker}`) : samplePrefix

  const fixFirstLine = (text: string, idx: number): string => {
    let out = text
    if (cur.type === 'orderedList' && idx === 0) {
      const start = cur.start ?? 1
      const m = /^([ \t]*)(\d+)([.)][ \t]+)/.exec(out)
      if (m && Number(m[2]) !== start) out = `${m[1]!}${start}${m[3]!}${out.slice(m[0].length)}`
    }
    if (forceMarker) {
      const nl = out.indexOf('\n')
      const crlf = out.indexOf('\r\n')
      const cut = crlf >= 0 && (nl < 0 || crlf < nl) ? crlf : nl
      if (cut < 0) out = switchListLineMarker(out, cur.type === 'orderedList', forceMarker)
      else out = switchListLineMarker(out.slice(0, cut), cur.type === 'orderedList', forceMarker) + out.slice(cut)
    }
    return out
  }

  const emitted: Array<{ text: string; origIdx: number | null }> = []
  for (let i = 0; i < curItems.length; i++) {
    const cItem = curItems[i]!
    const ex = exactMatch[i]!
    if (ex !== null) {
      const oItem = orig.items[ex]!
      const raw = stripLastEol(joinSourceLines(origLines.slice(oItem.span!.startLine, oItem.span!.endLine)))
      emitted.push({ text: fixFirstLine(raw, i), origIdx: ex })
      continue
    }

    const ep = editPair[i]!
    if (ep !== null) {
      const oItem = orig.items[ep]!
      if (isTask && matchesBlocks(cItem.blocks, oItem.blocks)) {
        const raw = stripLastEol(joinSourceLines(origLines.slice(oItem.span!.startLine, oItem.span!.endLine)))
        const toggled = raw.replace(/^([ \t]*[-*+][ \t]+)\[[ xX]\]/, `$1${(cItem as NoteTaskItem).checked ? '[x]' : '[ ]'}`)
        emitted.push({ text: fixFirstLine(toggled, i), origIdx: ep })
        continue
      }
      const baseMarker = oItem.markerPrefix ?? samplePrefix
      const contPrefix = oItem.contPrefix ?? '  '
      const marker = isTask ? baseMarker.replace(/\[[ xX]\]/, (cItem as NoteTaskItem).checked ? '[x]' : '[ ]') : baseMarker
      const firstSpan = oItem.blocks[0]?.span
      if (cItem.blocks.length === oItem.blocks.length && firstSpan && cItem.blocks.every((b, k) => k === 0 || matchesBlock(b, oItem.blocks[k]!))) {
        const fb = cItem.blocks[0]!
        const ob = oItem.blocks[0]!
        if (fb.type === 'paragraph' || fb.type === 'heading') {
          let rendered: string | null = null
          if (fb.type === 'paragraph' && ob.type === 'paragraph') {
            const firstRaw = origLines[firstSpan.startLine]?.text ?? ''
            if (firstRaw.startsWith(baseMarker)) {
              const stripped = origLines.slice()
              stripped[firstSpan.startLine] = { text: firstRaw.slice(baseMarker.length), eol: origLines[firstSpan.startLine]!.eol }
              for (let k = firstSpan.startLine + 1; k < firstSpan.endLine && k < stripped.length; k++) {
                const rawLine = stripped[k]!.text
                const strippedText = rawLine.startsWith(contPrefix) ? rawLine.slice(contPrefix.length) : rawLine.replace(/^[ \t]+/, '')
                stripped[k] = { text: strippedText, eol: stripped[k]!.eol }
              }
              rendered = rewriteEditedParagraph(fb, ob, stripped, '\n', cur.type === 'bulletList')
            }
          }
          if (rendered === null) {
            rendered = fb.type === 'heading'
              ? writeSingleBlockFresh(fb, { bulletChar: '-', orderedDelim: '.', firstTopLevel: false })
              : writeParagraphLines(fb.content, cur.type === 'bulletList').join('\n')
          }
          let itemText = toEol(indentLines(rendered, marker, contPrefix), eol)
          if (firstSpan.endLine < oItem.span!.endLine) {
            itemText += (origLines[firstSpan.endLine - 1]?.eol ?? eol) + stripLastEol(joinSourceLines(origLines.slice(firstSpan.endLine, oItem.span!.endLine)))
          }
          emitted.push({ text: fixFirstLine(itemText, i), origIdx: ep })
          continue
        }
      }
      const rendered = toEol(writeListItemFresh(marker, cItem.blocks, cur.type === 'bulletList', isTask), eol)
      emitted.push({ text: fixFirstLine(rendered, i), origIdx: ep })
      continue
    }

    const newMarker = cur.type === 'orderedList'
      ? `${orderedSampleMatch?.[1] ?? ''}${(cur.start ?? 1) + i}${adoptedOrderedDelim}${orderedSampleMatch?.[3] ?? ' '}`
      : isTask
        ? adoptedUnorderedBase.replace(/\[[ xX]\]/, (cItem as NoteTaskItem).checked ? '[x]' : '[ ]')
        : adoptedUnorderedBase
    emitted.push({ text: toEol(writeListItemFresh(newMarker, cItem.blocks, cur.type === 'bulletList', isTask), eol), origIdx: null })
  }

  const parts: string[] = []
  for (let i = 0; i < emitted.length; i++) {
    if (i > 0) {
      const prevIdx = emitted[i - 1]!.origIdx
      const curIdx = emitted[i]!.origIdx
      if (prevIdx !== null && curIdx === prevIdx + 1) {
        const prevEnd = orig.items[prevIdx]!.span!.endLine
        parts.push((origLines[prevEnd - 1]?.eol ?? eol) + joinSourceLines(origLines.slice(prevEnd, orig.items[curIdx]!.span!.startLine)))
      } else {
        parts.push(isLoose ? eol + eol : eol)
      }
    }
    parts.push(emitted[i]!.text)
  }
  return parts.join('')
}

function rewriteEditedBlockquote(cur: Extract<NoteBlock, { type: 'blockquote' }>, orig: Extract<NoteBlock, { type: 'blockquote' }>, origLines: readonly SourceLine[], eol: string): string | null {
  if (!orig.span || !orig.blocks.every((b) => b.span)) return null
  const curBlocks = cur.blocks.filter((b) => !(b.type === 'taskList' && b.items.every(isEmptyTaskItem)))
  if (curBlocks.length === 0) return null

  const { exactMatch, editPair } = matchBlockLists(curBlocks, orig.blocks)
  const defaultPrefix = (orig.quotePrefixes?.[0] ?? '> ').replace(/\r+$/, '')
  const emitted: EmittedBlock[] = []

  for (let i = 0; i < curBlocks.length; i++) {
    const b = curBlocks[i]!
    const ex = exactMatch[i]!
    const ep = editPair[i]!
    const curOrigIdx = ex ?? ep
    const forceCloseCode = i < curBlocks.length - 1
    const { style, collidePrevMarker } = computeListCollision(b, curOrigIdx, emitted[emitted.length - 1], true, false, forceCloseCode)

    if (ex !== null) {
      const oChild = orig.blocks[ex]!
      let text = stripLastEol(joinSourceLines(origLines.slice(oChild.span!.startLine, oChild.span!.endLine)))
      if (collidePrevMarker && (oChild.type === 'bulletList' || oChild.type === 'orderedList' || oChild.type === 'taskList')) {
        const firstUnquoted = text.replace(/^[ \t]*>[ \t]?/, '')
        const curMarker = oChild.type === 'orderedList' ? firstOrderedDelim(firstUnquoted) : firstBulletChar(firstUnquoted)
        if (curMarker === collidePrevMarker) {
          const target = oChild.type === 'orderedList' ? style.orderedDelim : style.bulletChar
          text = switchPreservedListMarkers(text, oChild, target, eol, true)
        }
      }
      if (forceCloseCode && oChild.type === 'codeBlock' && oChild.fence && oChild.fence.close === null) {
        const qp = (orig.quotePrefixes?.[ex] ?? defaultPrefix).replace(/\r+$/, '')
        text += eol + qp + closingFenceFor(oChild.fence, oChild.text)
      }
      emitted.push({ text, origIdx: ex, block: b })
    } else if (ep !== null) {
      const oChild = orig.blocks[ep]!
      const prefix = (orig.quotePrefixes?.[ep] ?? defaultPrefix).replace(/\r+$/, '')
      const strippedLines = origLines.slice()
      for (let k = oChild.span!.startLine; k < oChild.span!.endLine && k < strippedLines.length; k++) {
        strippedLines[k] = { text: strippedLines[k]!.text.replace(/^[ \t]*>[ \t]?/, ''), eol: strippedLines[k]!.eol }
      }
      let forceMarker: '-' | '*' | '.' | ')' | undefined
      if (collidePrevMarker && (oChild.type === 'bulletList' || oChild.type === 'orderedList' || oChild.type === 'taskList')) {
        const sample = oChild.items[0]?.markerPrefix ?? ''
        const curMarker = oChild.type === 'orderedList' ? firstOrderedDelim(sample) : firstBulletChar(sample)
        if (curMarker === collidePrevMarker) forceMarker = oChild.type === 'orderedList' ? style.orderedDelim : style.bulletChar
      }
      const inner = rewriteBlockInPlace(b, oChild, strippedLines, eol, style, forceMarker)
      if (inner !== '') {
        const prefixed = normalizeLf(inner).split('\n').map((l) => (l === '' ? prefix.trimEnd() : prefix + l)).join(eol)
        emitted.push({ text: prefixed, origIdx: ep, block: b })
      }
    } else {
      const inner = writeSingleBlockFresh(b, style)
      if (inner !== '') {
        const prefixed = normalizeLf(inner).split('\n').map((l) => (l === '' ? defaultPrefix.trimEnd() : defaultPrefix + l)).join(eol)
        emitted.push({ text: prefixed, origIdx: null, block: b })
      }
    }
  }

  if (emitted.length === 0) return defaultPrefix.trimEnd()
  const parts: string[] = []
  for (let i = 0; i < emitted.length; i++) {
    if (i > 0) {
      const prevIdx = emitted[i - 1]!.origIdx
      const curIdx = emitted[i]!.origIdx
      if (prevIdx !== null && curIdx === prevIdx + 1) {
        const prevEnd = orig.blocks[prevIdx]!.span!.endLine
        parts.push((origLines[prevEnd - 1]?.eol ?? eol) + joinSourceLines(origLines.slice(prevEnd, orig.blocks[curIdx]!.span!.startLine)))
      } else {
        parts.push(eol + defaultPrefix.trimEnd() + eol)
      }
    }
    parts.push(emitted[i]!.text)
  }
  return parts.join('')
}

function rewriteBlockInPlace(
  cur: NoteBlock,
  orig: NoteBlock,
  origLines: readonly SourceLine[],
  eol: string,
  style: ListStyleCtx,
  forceMarker?: '-' | '*' | '.' | ')',
): string {
  if (cur.type === 'paragraph' && orig.type === 'paragraph') { const r = rewriteEditedParagraph(cur, orig, origLines, eol); if (r !== null) return r }
  if (cur.type === 'codeBlock' && orig.type === 'codeBlock' && orig.fence) return toEol(writeCodeBlockFresh(cur.text, orig.fence, style.forceCloseCode), eol)
  if ((cur.type === 'bulletList' || cur.type === 'orderedList' || cur.type === 'taskList') && cur.type === orig.type) {
    const r = rewriteEditedList(cur, orig as typeof cur, origLines, eol, forceMarker)
    if (r !== null) return r
  }
  if (cur.type === 'blockquote' && orig.type === 'blockquote') { const r = rewriteEditedBlockquote(cur, orig, origLines, eol); if (r !== null) return r }
  return toEol(writeSingleBlockFresh(cur, style), eol)
}

// ---- Document writer ------------------------------------------------------------------------

export function writeNoteMarkdown(doc: NoteDocument, original?: NoteDocument): string {
  const ref = original ?? (doc.source !== undefined ? doc : undefined)
  const origSource = ref?.source
  const origBlocks = ref?.originalBlocks ?? ref?.blocks

  if (origSource !== undefined && origBlocks && matchesBlocks(doc.blocks, origBlocks)) return origSource
  if (origSource === undefined || !origBlocks) {
    const md = writeBlocksFresh(doc.blocks, true)
    return toEol(md, doc.eol ?? '\n')
  }

  const eol = ref?.eol ?? (origSource.includes('\r\n') ? '\r\n' : '\n')
  const origLines = splitLinesWithEol(origSource)
  const newBlocks = filterTopBlocks(doc.blocks)
  if (newBlocks.length === 0) return ''

  const { exactMatch, editPair } = matchBlockLists(newBlocks, origBlocks)

  const emitted: EmittedBlock[] = []
  for (let i = 0; i < newBlocks.length; i++) {
    const b = newBlocks[i]!
    const ex = exactMatch[i]!
    const ep = editPair[i]!
    const curOrigIdx = ex ?? ep
    const forceCloseCode = i < newBlocks.length - 1
    const { style, collidePrevMarker } = computeListCollision(b, curOrigIdx, emitted[emitted.length - 1], false, i === 0, forceCloseCode)

    if (ex !== null) {
      const origBlock = origBlocks[ex]!
      let text = sliceBlockText(origLines, origBlock) ?? toEol(writeSingleBlockFresh(b, style), eol)
      if (i === 0 && b.type === 'divider' && /^---/.test(text.trim())) text = '***'
      if (collidePrevMarker && (origBlock.type === 'bulletList' || origBlock.type === 'orderedList' || origBlock.type === 'taskList')) {
        const curMarker = origBlock.type === 'orderedList' ? firstOrderedDelim(text) : firstBulletChar(text)
        if (curMarker === collidePrevMarker) {
          const target = origBlock.type === 'orderedList' ? style.orderedDelim : style.bulletChar
          text = switchPreservedListMarkers(text, origBlock, target, eol)
        }
      }
      if (forceCloseCode && origBlock.type === 'codeBlock' && origBlock.fence && origBlock.fence.close === null) {
        text += eol + closingFenceFor(origBlock.fence, origBlock.text)
      }
      emitted.push({ text, origIdx: ex, block: b })
    } else if (ep !== null) {
      const origBlock = origBlocks[ep]!
      let forceMarker: '-' | '*' | '.' | ')' | undefined
      if (collidePrevMarker && (origBlock.type === 'bulletList' || origBlock.type === 'orderedList' || origBlock.type === 'taskList')) {
        const sample = origBlock.items[0]?.markerPrefix ?? ''
        const curMarker = origBlock.type === 'orderedList' ? firstOrderedDelim(sample) : firstBulletChar(sample)
        if (curMarker === collidePrevMarker) forceMarker = origBlock.type === 'orderedList' ? style.orderedDelim : style.bulletChar
      }
      const text = rewriteBlockInPlace(b, origBlock, origLines, eol, style, forceMarker)
      if (text !== '') emitted.push({ text, origIdx: ep, block: b })
    } else {
      const text = toEol(writeSingleBlockFresh(b, style), eol)
      if (text !== '') emitted.push({ text, origIdx: null, block: b })
    }
  }

  if (emitted.length === 0) return ''
  const parts: string[] = []
  if (emitted[0]!.origIdx === 0 && origBlocks[0]?.span && origBlocks[0].span.startLine > 0) {
    parts.push(joinSourceLines(origLines.slice(0, origBlocks[0].span.startLine)))
  }
  for (let i = 0; i < emitted.length; i++) {
    if (i > 0) {
      const prevIdx = emitted[i - 1]!.origIdx
      const curIdx = emitted[i]!.origIdx
      if (prevIdx !== null && curIdx === prevIdx + 1 && origBlocks[prevIdx]?.span && origBlocks[curIdx]?.span) {
        const prevEnd = origBlocks[prevIdx]!.span!.endLine
        parts.push((origLines[prevEnd - 1]?.eol ?? eol) + joinSourceLines(origLines.slice(prevEnd, origBlocks[curIdx]!.span!.startLine)))
      } else {
        parts.push(eol + eol)
      }
    }
    parts.push(emitted[i]!.text)
  }
  const lastOrig = origBlocks.length - 1
  if (emitted[emitted.length - 1]!.origIdx === lastOrig && origBlocks[lastOrig]?.span) {
    const endLine = origBlocks[lastOrig]!.span!.endLine
    parts.push(origLines[endLine - 1]?.eol ?? '')
    if (endLine < origLines.length) parts.push(joinSourceLines(origLines.slice(endLine)))
  } else if (origSource.endsWith('\r\n') || origSource.endsWith('\n')) {
    parts.push(eol)
  }
  return parts.join('')
}

// ---- Create Markdown note helpers (Spec T4, N5) ---------------------------------------------------

const sameBoardRun = (a: InlineRun, b: InlineRun): boolean =>
  a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.strike === b.strike && a.code === b.code && a.font === b.font && a.link === b.link && a.url === b.url

function stripParagraphLinks(content: readonly InlineNode[] | undefined): InlineNode[] | undefined {
  if (!content || content.length === 0) return undefined
  const out: InlineNode[] = []
  for (const item of content) {
    if (isHardBreakInline(item)) {
      out.push({ type: 'hardBreak' })
      continue
    }
    const copy: InlineRun = { ...item }
    delete copy.link
    const last = out[out.length - 1]
    if (last && !isHardBreakInline(last) && sameBoardRun(last, copy)) last.text += copy.text
    else out.push(copy)
  }
  return out.length > 0 ? out : undefined
}

function stripRunsLinks(runs: readonly InlineRun[] | undefined): InlineRun[] | undefined {
  if (!runs || runs.length === 0) return undefined
  const out: InlineRun[] = []
  for (const r of runs) {
    const copy: InlineRun = { ...r }
    delete copy.link
    const last = out[out.length - 1]
    if (last && sameBoardRun(last, copy)) last.text += copy.text
    else out.push(copy)
  }
  return out.length > 0 ? out : undefined
}

export function stripFrameLinks(blocks: readonly BlockNode[]): BlockNode[] {
  return blocks.map((b): BlockNode => {
    if (b.type === 'paragraph') { const c = stripParagraphLinks(b.content); return c ? { type: 'paragraph', content: c } : { type: 'paragraph' } }
    if (b.type === 'heading') { const c = stripRunsLinks(b.content); return c ? { type: 'heading', level: b.level, content: c } : { type: 'heading', level: b.level } }
    if (b.type === 'blockquote') return { type: 'blockquote', blocks: stripFrameLinks(b.blocks) }
    if (b.type === 'bulletList') return { type: 'bulletList', items: b.items.map((it) => ({ blocks: stripFrameLinks(it.blocks) })) }
    if (b.type === 'orderedList') return { type: 'orderedList', ...(b.start !== undefined && { start: b.start }), items: b.items.map((it) => ({ blocks: stripFrameLinks(it.blocks) })) }
    if (b.type === 'taskList') return { type: 'taskList', items: b.items.map((it) => ({ checked: it.checked, blocks: stripFrameLinks(it.blocks) })) }
    return { ...b }
  })
}

function toNoteRun(r: InlineRun, baseFont?: FontId): NoteRun {
  const out: NoteRun = { text: r.text }
  if (r.bold) out.bold = true
  if (r.italic) out.italic = true
  if (r.underline) out.underline = true
  if (r.strike) out.strike = true
  if (r.code) out.code = true
  if (r.font && r.font !== baseFont) out.font = r.font
  if (r.url && isValidWebUrl(r.url)) out.url = r.url
  return out
}

function toNoteInline(item: InlineNode, baseFont?: FontId): NoteInline {
  return isHardBreakInline(item) ? { type: 'hardBreak' } : toNoteRun(item, baseFont)
}

function toNoteBlock(b: BlockNode, baseFont?: FontId): NoteBlock {
  switch (b.type) {
    case 'paragraph': {
      const c = b.content?.map((r) => toNoteInline(r, baseFont))
      return c?.length ? { type: 'paragraph', content: c } : { type: 'paragraph' }
    }
    case 'heading': {
      const c = b.content?.map((r) => toNoteRun(r, baseFont))
      return c?.length ? { type: 'heading', level: b.level, content: c } : { type: 'heading', level: b.level }
    }
    case 'bulletList':
      return { type: 'bulletList', items: b.items.map((it) => ({ blocks: it.blocks.map((c) => toNoteBlock(c, baseFont)) })) }
    case 'orderedList':
      return { type: 'orderedList', ...(b.start !== undefined && b.start !== 1 && { start: b.start }), items: b.items.map((it) => ({ blocks: it.blocks.map((c) => toNoteBlock(c, baseFont)) })) }
    case 'taskList':
      return { type: 'taskList', items: b.items.map((it) => ({ checked: it.checked, blocks: it.blocks.map((c) => toNoteBlock(c, baseFont)) })) }
    case 'blockquote':
      return { type: 'blockquote', blocks: b.blocks.map((c) => toNoteBlock(c, baseFont)) }
    case 'codeBlock':
      return { type: 'codeBlock', text: b.text }
    case 'divider':
      return { type: 'divider' }
    case 'rawBlock':
      return { type: 'rawBlock', kind: 'raw', text: b.text }
    case 'htmlComment':
      return { type: 'htmlComment', text: b.text }
    case 'noteImage':
      return { type: 'noteImage', raw: b.raw, alt: b.alt, src: b.src }
  }
}

export function blocksToNoteDoc(blocks: readonly BlockNode[], font?: FontId): NoteDocument {
  return { blocks: canonicalNoteBlocks(stripFrameLinks(blocks).map((b) => toNoteBlock(b, font))) }
}

function fromNoteRun(r: NoteRun, inHeading: boolean, baseFont?: FontId): InlineRun | null {
  if (r.text === '') return null
  const out: InlineRun = { text: r.text }
  if (r.bold && !inHeading) out.bold = true
  if (r.italic) out.italic = true
  if (r.underline) out.underline = true
  if (r.strike) out.strike = true
  if (r.code) out.code = true
  if (r.font && r.font !== baseFont) out.font = r.font
  if (r.url && isValidWebUrl(r.url)) out.url = r.url
  else if (r.link) out.link = r.link
  return out
}

function fromNoteParagraphContent(inlines: readonly NoteInline[] | undefined, baseFont?: FontId): InlineNode[] | undefined {
  if (!inlines || inlines.length === 0) return undefined
  const out: InlineNode[] = []
  for (const item of inlines) {
    if (isHardBreak(item)) {
      out.push({ type: 'hardBreak' })
      continue
    }
    const run = fromNoteRun(item, false, baseFont)
    if (!run) continue
    const last = out[out.length - 1]
    if (last && !isHardBreakInline(last) && sameBoardRun(last, run)) last.text += run.text
    else out.push(run)
  }
  return out.length > 0 ? out : undefined
}

function fromNoteHeadingContent(inlines: readonly NoteInline[] | undefined, baseFont?: FontId): InlineRun[] | undefined {
  if (!inlines || inlines.length === 0) return undefined
  const out: InlineRun[] = []
  for (const item of inlines) {
    if (isHardBreak(item)) continue
    const run = fromNoteRun(item, true, baseFont)
    if (!run) continue
    const last = out[out.length - 1]
    if (last && sameBoardRun(last, run)) last.text += run.text
    else out.push(run)
  }
  return out.length > 0 ? out : undefined
}

function fromNoteBlock(b: NoteBlock, baseFont?: FontId): BlockNode {
  switch (b.type) {
    case 'paragraph': {
      const content = fromNoteParagraphContent(b.content, baseFont)
      return content ? { type: 'paragraph', content } : { type: 'paragraph' }
    }
    case 'heading': {
      const content = fromNoteHeadingContent(b.content, baseFont)
      return content ? { type: 'heading', level: b.level, content } : { type: 'heading', level: b.level }
    }
    case 'bulletList':
      return { type: 'bulletList', items: b.items.map((it) => ({ blocks: it.blocks.map((c) => fromNoteBlock(c, baseFont)) })) }
    case 'orderedList':
      return { type: 'orderedList', ...(b.start !== undefined && b.start !== 1 && { start: b.start }), items: b.items.map((it) => ({ blocks: it.blocks.map((c) => fromNoteBlock(c, baseFont)) })) }
    case 'taskList':
      return { type: 'taskList', items: b.items.map((it) => ({ checked: it.checked === true, blocks: it.blocks.map((c) => fromNoteBlock(c, baseFont)) })) }
    case 'blockquote':
      return { type: 'blockquote', blocks: b.blocks.map((c) => fromNoteBlock(c, baseFont)) }
    case 'codeBlock':
      return { type: 'codeBlock', text: b.text.replace(/\r\n|\r/g, '\n') }
    case 'divider':
      return { type: 'divider' }
    case 'rawBlock':
      return { type: 'rawBlock', text: b.text }
    case 'htmlComment':
      return { type: 'htmlComment', text: b.text }
    case 'noteImage':
      return isVaultRelativeImageSrc(b.src)
        ? { type: 'noteImage', raw: b.raw, alt: b.alt, src: b.src }
        : { type: 'rawBlock', text: b.raw }
  }
}

/** Converts a parsed `NoteDocument` into canonical `BlockNode[]` suitable for a card's `blocks` (empty note -> one empty paragraph). */
export function noteDocToBlocks(doc: NoteDocument, baseFont?: FontId): BlockNode[] {
  if (doc.blocks.length === 0) return [{ type: 'paragraph' }]
  return doc.blocks.map((b) => fromNoteBlock(b, baseFont))
}

export function noteDocToPlainText(doc: NoteDocument): string {
  const lines: string[] = []
  const walk = (blocks: readonly NoteBlock[]) => {
    for (const b of blocks) {
      if (b.type === 'paragraph' || b.type === 'heading') lines.push((b.content ?? []).map((x) => (isHardBreak(x) ? '\n' : x.text)).join(''))
      else if (b.type === 'codeBlock' || b.type === 'rawBlock' || b.type === 'htmlComment') lines.push(b.text)
      else if (b.type === 'noteImage') lines.push(b.alt || b.raw)
      else if (b.type === 'blockquote') walk(b.blocks)
      else if (b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'taskList') for (const it of b.items) walk(it.blocks)
    }
  }
  walk(doc.blocks)
  return lines.join('\n')
}
