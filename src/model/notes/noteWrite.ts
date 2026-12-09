import type { BlockNode, FontId, InlineRun } from '../types.ts'
import { canonicalNoteBlock, canonicalNoteBlocks, fontIdToNoteAttr, sameNoteRunFormat } from './noteMarkdown.ts'
import { lcsStringMatches } from './noteMerge.ts'
import { isHardBreak } from './types.ts'
import type { CodeFenceMeta, HardBreakStyle, NoteBlock, NoteDocument, NoteInline, NoteRun, NoteTaskItem } from './types.ts'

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
const blockKey = (b: NoteBlock): string => JSON.stringify(canonicalNoteBlock(b))
const sameBlock = (a: NoteBlock, b: NoteBlock): boolean => blockKey(a) === blockKey(b)
const sameBlocks = (a: readonly NoteBlock[], b: readonly NoteBlock[]): boolean => a.length === b.length && a.every((v, i) => sameBlock(v, b[i]!))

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

function escapeInlineText(text: string, nextStartsWithPunct: boolean): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    const prev = i > 0 ? text[i - 1]! : ''
    const next = i + 1 < text.length ? text[i + 1]! : ''
    if (ch === '\\') out += (next !== '' && ASCII_PUNCT.test(next)) || (next === '' && nextStartsWithPunct) ? '\\\\' : '\\'
    else if (ch === '*' || ch === '`' || ch === '<' || ch === '[' || ch === ']') out += '\\' + ch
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

function serializeRuns(runs: readonly NoteRun[], allowed: ReadonlySet<LayerName>, hasFollowing: boolean): string {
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
      out += wrapLayer(bestLayer, layerKey(cur, bestLayer)!, serializeRuns(runs.slice(i, bestEnd), nextAllowed, true))
      i = bestEnd
    } else {
      out += cur.code ? writeCodeSpan(cur.text) : escapeInlineText(cur.text, i < runs.length - 1 || hasFollowing)
      i++
    }
  }
  return out
}

function writeLineRuns(runs: readonly NoteRun[], kind: 'paragraph' | 'heading', inBulletFirst = false): string {
  const tidied = tidyDelimiterSpaces(runs, kind === 'heading')
  if (tidied.length === 0) return ''
  const allowed = new Set<LayerName>(kind === 'heading' ? LAYER_PRIORITY.filter((l) => l !== 'bold') : LAYER_PRIORITY)
  const raw = serializeRuns(tidied, allowed, false)
  const isRaw = (r: NoteRun) => !r.code && !r.bold && !r.italic && !r.strike && !r.underline && !r.font && !r.url
  return escapeLineBoundaries(raw, kind, inBulletFirst, isRaw(tidied[0]!), isRaw(tidied[tidied.length - 1]!))
}

interface LogicalLine { runs: NoteRun[]; breakAfter: HardBreakStyle | null }

function splitIntoLogicalLines(content: readonly NoteInline[] | undefined): LogicalLine[] {
  const lines: LogicalLine[] = [{ runs: [], breakAfter: null }]
  for (const item of content ?? []) {
    if (isHardBreak(item)) { lines[lines.length - 1]!.breakAfter = item.style ?? 'newline'; lines.push({ runs: [], breakAfter: null }) }
    else lines[lines.length - 1]!.runs.push(item)
  }
  return lines
}

const breakSuffix = (style: HardBreakStyle | null): string => (style === 'two-spaces' ? '  ' : style === 'backslash' ? '\\' : '')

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

function writeCodeBlockFresh(text: string, fence?: CodeFenceMeta): string {
  const m = fence ? /^([ ]{0,3})(`{3,}|~{3,})(.*)$/.exec(fence.open) : null
  const open = m
    ? (() => {
        const needed = fenceForCode(text, m[2]![0] as '`' | '~', m[2]!.length)
        return needed.length === m[2]!.length ? fence!.open : `${m[1]!}${needed}${m[3]!}`
      })()
    : fenceForCode(text)
  const close = m
    ? fence!.close !== null
      ? (() => {
          const needed = fenceForCode(text, m[2]![0] as '`' | '~', m[2]!.length)
          return needed.length === m[2]!.length ? fence!.close : `${m[1]!}${needed}`
        })()
      : null
    : open
  if (text === '') return close !== null ? `${open}\n${close}` : open
  if (text === '\n') return close !== null ? `${open}\n\n\n${close}` : `${open}\n\n`
  return close !== null ? `${open}\n${text}\n${close}` : `${open}\n${text}`
}

const indentLines = (text: string, first: string, rest: string): string =>
  text.split('\n').map((l, i) => (i === 0 ? (l === '' ? first.trimEnd() : first + l) : l === '' ? '' : rest + l)).join('\n')
const isUnorderedLike = (b: NoteBlock | undefined) => b?.type === 'bulletList' || b?.type === 'taskList'

interface ListStyleCtx { bulletChar: '-' | '*'; orderedDelim: '.' | ')'; firstTopLevel: boolean }

function writeListItemFresh(marker: string, blocks: readonly NoteBlock[], isBullet: boolean, isTask: boolean): string {
  const indent = ' '.repeat(isTask ? 2 : marker.length)
  let bTog = false
  let oTog = false
  const rendered = blocks.map((blk, idx) => {
    const prev = idx > 0 ? blocks[idx - 1] : undefined
    bTog = isUnorderedLike(blk) && isUnorderedLike(prev) ? !bTog : isUnorderedLike(blk) ? bTog : false
    oTog = blk.type === 'orderedList' && prev?.type === 'orderedList' ? !oTog : blk.type === 'orderedList' ? oTog : false
    if (idx === 0 && blk.type === 'paragraph') return writeParagraphLines(blk.content, isBullet).join('\n')
    return writeSingleBlockFresh(blk, { bulletChar: bTog ? '*' : '-', orderedDelim: oTog ? ')' : '.', firstTopLevel: false })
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
      return b.text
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
      return writeCodeBlockFresh(b.text, b.fence)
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
    const rendered = writeSingleBlockFresh(b, { bulletChar: bTog ? '*' : '-', orderedDelim: oTog ? ')' : '.', firstTopLevel: topLevel && i === 0 })
    if (rendered !== '') chunks.push(rendered)
  }
  return chunks.join('\n\n')
}

// ---- Differential in-place block rewriters --------------------------------------------------

const sliceBlockText = (origLines: readonly SourceLine[], b: NoteBlock): string | null =>
  b.span ? stripLastEol(joinSourceLines(origLines.slice(b.span.startLine, b.span.endLine))) : null

function rewriteEditedParagraph(cur: Extract<NoteBlock, { type: 'paragraph' }>, orig: Extract<NoteBlock, { type: 'paragraph' }>, origLines: readonly SourceLine[], eol: string): string | null {
  if (!orig.span) return null
  const origL = splitIntoLogicalLines(orig.content)
  const curL = splitIntoLogicalLines(cur.content)
  const rawSlice = origLines.slice(orig.span.startLine, orig.span.endLine)
  if (origL.length !== rawSlice.length || curL.length !== origL.length) return null
  return curL
    .map((cl, idx) =>
      JSON.stringify(cl.runs) === JSON.stringify(origL[idx]!.runs) && (cl.breakAfter ?? 'newline') === (origL[idx]!.breakAfter ?? 'newline')
        ? rawSlice[idx]!.text
        : writeLineRuns(cl.runs, 'paragraph', false) + breakSuffix(cl.breakAfter),
    )
    .join(eol)
}

function rewriteEditedList(
  cur: Extract<NoteBlock, { type: 'bulletList' | 'orderedList' | 'taskList' }>,
  orig: Extract<NoteBlock, { type: 'bulletList' | 'orderedList' | 'taskList' }>,
  origLines: readonly SourceLine[],
  eol: string,
): string | null {
  if (!orig.span || cur.type !== orig.type || cur.items.length !== orig.items.length) return null
  if (cur.type === 'orderedList' && orig.type === 'orderedList' && (cur.start ?? 1) !== (orig.start ?? 1)) return null
  const chunks: string[] = []
  let cursor = orig.span.startLine
  for (let i = 0; i < cur.items.length; i++) {
    const oItem = orig.items[i]!
    const cItem = cur.items[i]!
    if (!oItem.span) return null
    if (oItem.span.startLine > cursor) chunks.push(joinSourceLines(origLines.slice(cursor, oItem.span.startLine)))
    const itemLines = origLines.slice(oItem.span.startLine, oItem.span.endLine)
    const isTask = cur.type === 'taskList'
    if ((!isTask || (oItem as NoteTaskItem).checked === (cItem as NoteTaskItem).checked) && sameBlocks(cItem.blocks, oItem.blocks)) {
      chunks.push(joinSourceLines(itemLines))
      cursor = oItem.span.endLine
      continue
    }
    const baseMarker = oItem.markerPrefix ?? (isTask ? '- [ ] ' : '- ')
    const contPrefix = oItem.contPrefix ?? '  '
    const marker = isTask ? baseMarker.replace(/\[[ xX]\]/, (cItem as NoteTaskItem).checked ? '[x]' : '[ ]') : baseMarker
    const firstSpan = oItem.blocks[0]?.span
    if (cItem.blocks.length === oItem.blocks.length && firstSpan && cItem.blocks.every((b, k) => k === 0 || sameBlock(b, oItem.blocks[k]!))) {
      const fb = cItem.blocks[0]!
      if (fb.type === 'paragraph' || fb.type === 'heading') {
        const rendered = fb.type === 'heading' ? writeSingleBlockFresh(fb, { bulletChar: '-', orderedDelim: '.', firstTopLevel: false }) : writeParagraphLines(fb.content, cur.type === 'bulletList').join('\n')
        chunks.push(indentLines(rendered, marker, contPrefix).replace(/\n/g, eol) + (origLines[firstSpan.endLine - 1]?.eol ?? ''))
        if (firstSpan.endLine < oItem.span.endLine) chunks.push(joinSourceLines(origLines.slice(firstSpan.endLine, oItem.span.endLine)))
        cursor = oItem.span.endLine
        continue
      }
    }
    chunks.push(writeListItemFresh(marker, cItem.blocks, cur.type === 'bulletList', isTask).replace(/\n/g, eol) + (itemLines[itemLines.length - 1]?.eol ?? ''))
    cursor = oItem.span.endLine
  }
  if (cursor < orig.span.endLine) chunks.push(joinSourceLines(origLines.slice(cursor, orig.span.endLine)))
  return stripLastEol(chunks.join(''))
}

function rewriteEditedBlockquote(cur: Extract<NoteBlock, { type: 'blockquote' }>, orig: Extract<NoteBlock, { type: 'blockquote' }>, origLines: readonly SourceLine[], eol: string): string | null {
  if (!orig.span || cur.blocks.length !== orig.blocks.length) return null
  const chunks: string[] = []
  let cursor = orig.span.startLine
  for (let i = 0; i < cur.blocks.length; i++) {
    const oChild = orig.blocks[i]!
    const cChild = cur.blocks[i]!
    if (!oChild.span) return null
    if (oChild.span.startLine > cursor) chunks.push(joinSourceLines(origLines.slice(cursor, oChild.span.startLine)))
    const childLines = origLines.slice(oChild.span.startLine, oChild.span.endLine)
    if (sameBlock(cChild, oChild)) {
      chunks.push(joinSourceLines(childLines))
    } else {
      const prefix = orig.quotePrefixes?.[i] ?? '> '
      const rendered = writeSingleBlockFresh(cChild, { bulletChar: '-', orderedDelim: '.', firstTopLevel: false })
      chunks.push(rendered.split('\n').map((l) => (l === '' ? prefix.trimEnd() : prefix + l)).join(eol) + (childLines[childLines.length - 1]?.eol ?? ''))
    }
    cursor = oChild.span.endLine
  }
  if (cursor < orig.span.endLine) chunks.push(joinSourceLines(origLines.slice(cursor, orig.span.endLine)))
  return stripLastEol(chunks.join(''))
}

function rewriteBlockInPlace(cur: NoteBlock, orig: NoteBlock, origLines: readonly SourceLine[], eol: string, style: ListStyleCtx): string {
  if (cur.type === 'paragraph' && orig.type === 'paragraph') { const r = rewriteEditedParagraph(cur, orig, origLines, eol); if (r !== null) return r }
  if (cur.type === 'codeBlock' && orig.type === 'codeBlock' && orig.fence) return writeCodeBlockFresh(cur.text, orig.fence).replace(/\n/g, eol)
  if ((cur.type === 'bulletList' || cur.type === 'orderedList' || cur.type === 'taskList') && cur.type === orig.type) {
    const r = rewriteEditedList(cur, orig as typeof cur, origLines, eol)
    if (r !== null) return r
  }
  if (cur.type === 'blockquote' && orig.type === 'blockquote') { const r = rewriteEditedBlockquote(cur, orig, origLines, eol); if (r !== null) return r }
  return writeSingleBlockFresh(cur, style).replace(/\n/g, eol)
}

// ---- Document writer ------------------------------------------------------------------------

export function writeNoteMarkdown(doc: NoteDocument, original?: NoteDocument): string {
  const ref = original ?? (doc.source !== undefined ? doc : undefined)
  const origSource = ref?.source
  const origBlocks = ref?.originalBlocks ?? ref?.blocks

  if (origSource !== undefined && origBlocks && sameBlocks(doc.blocks, origBlocks)) return origSource
  if (origSource === undefined || !origBlocks) {
    const md = writeBlocksFresh(doc.blocks, true)
    return (doc.eol ?? '\n') === '\r\n' ? md.replace(/\n/g, '\r\n') : md
  }

  const eol = ref?.eol ?? (origSource.includes('\r\n') ? '\r\n' : '\n')
  const origLines = splitLinesWithEol(origSource)
  const newBlocks = filterTopBlocks(doc.blocks)
  if (newBlocks.length === 0) return ''

  const newKeys = newBlocks.map(blockKey)
  const origKeys = origBlocks.map(blockKey)
  const exactMatch = new Array<number | null>(newBlocks.length).fill(null)
  const origUsed = new Array<boolean>(origBlocks.length).fill(false)

  // 1. LCS in-order exact match, 2. Reorder exact match, 3. Same-type in-place edit pairing
  for (const [ni, oi] of lcsStringMatches(newKeys, origKeys)) { exactMatch[ni] = oi; origUsed[oi] = true }
  for (let ni = 0; ni < newBlocks.length; ni++) {
    if (exactMatch[ni] !== null) continue
    const oi = origKeys.findIndex((k, idx) => !origUsed[idx] && k === newKeys[ni])
    if (oi >= 0) { exactMatch[ni] = oi; origUsed[oi] = true }
  }
  const editPair = new Array<number | null>(newBlocks.length).fill(null)
  for (let ni = 0; ni < newBlocks.length; ni++) {
    if (exactMatch[ni] !== null) continue
    let bestOi: number | null = ni < origBlocks.length && !origUsed[ni] && origBlocks[ni]!.type === newBlocks[ni]!.type ? ni : null
    if (bestOi === null) {
      let bestDist = Infinity
      for (let oi = 0; oi < origBlocks.length; oi++) {
        if (!origUsed[oi] && origBlocks[oi]!.type === newBlocks[ni]!.type && Math.abs(oi - ni) < bestDist) {
          bestDist = Math.abs(oi - ni); bestOi = oi
        }
      }
    }
    if (bestOi !== null) { editPair[ni] = bestOi; origUsed[bestOi] = true }
  }

  const emitted: Array<{ text: string; origIdx: number | null }> = []
  let bTog = false
  let oTog = false
  for (let i = 0; i < newBlocks.length; i++) {
    const b = newBlocks[i]!
    const prev = i > 0 ? newBlocks[i - 1] : undefined
    bTog = isUnorderedLike(b) && isUnorderedLike(prev) ? !bTog : isUnorderedLike(b) ? bTog : false
    oTog = b.type === 'orderedList' && prev?.type === 'orderedList' ? !oTog : b.type === 'orderedList' ? oTog : false
    const style: ListStyleCtx = { bulletChar: bTog ? '*' : '-', orderedDelim: oTog ? ')' : '.', firstTopLevel: i === 0 }

    const ex = exactMatch[i]!
    if (ex !== null) {
      let text = sliceBlockText(origLines, origBlocks[ex]!) ?? writeSingleBlockFresh(b, style).replace(/\n/g, eol)
      if (i === 0 && ex !== 0 && b.type === 'divider' && /^---/.test(text.trim())) text = '***'
      emitted.push({ text, origIdx: ex })
    } else if (editPair[i] !== null) {
      emitted.push({ text: rewriteBlockInPlace(b, origBlocks[editPair[i]!]!, origLines, eol, style), origIdx: editPair[i]! })
    } else {
      emitted.push({ text: writeSingleBlockFresh(b, style).replace(/\n/g, eol), origIdx: null })
    }
  }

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

// ---- Turn into note helpers (Spec T4, N5) ---------------------------------------------------

const sameBoardRun = (a: InlineRun, b: InlineRun): boolean =>
  a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.strike === b.strike && a.code === b.code && a.font === b.font && a.link === b.link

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
    if (b.type === 'paragraph') { const c = stripRunsLinks(b.content); return c ? { type: 'paragraph', content: c } : { type: 'paragraph' } }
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
  return out
}

function toNoteBlock(b: BlockNode, baseFont?: FontId): NoteBlock {
  if (b.type === 'paragraph') { const c = b.content?.map((r) => toNoteRun(r, baseFont)); return c?.length ? { type: 'paragraph', content: c } : { type: 'paragraph' } }
  if (b.type === 'heading') { const c = b.content?.map((r) => toNoteRun(r, baseFont)); return c?.length ? { type: 'heading', level: b.level, content: c } : { type: 'heading', level: b.level } }
  if (b.type === 'bulletList') return { type: 'bulletList', items: b.items.map((it) => ({ blocks: it.blocks.map((c) => toNoteBlock(c, baseFont)) })) }
  if (b.type === 'orderedList') return { type: 'orderedList', ...(b.start !== undefined && b.start !== 1 && { start: b.start }), items: b.items.map((it) => ({ blocks: it.blocks.map((c) => toNoteBlock(c, baseFont)) })) }
  if (b.type === 'taskList') return { type: 'taskList', items: b.items.map((it) => ({ checked: it.checked, blocks: it.blocks.map((c) => toNoteBlock(c, baseFont)) })) }
  if (b.type === 'blockquote') return { type: 'blockquote', blocks: b.blocks.map((c) => toNoteBlock(c, baseFont)) }
  return b.type === 'codeBlock' ? { type: 'codeBlock', text: b.text } : { type: 'divider' }
}

export function blocksToNoteDoc(blocks: readonly BlockNode[], font?: FontId): NoteDocument {
  return { blocks: canonicalNoteBlocks(stripFrameLinks(blocks).map((b) => toNoteBlock(b, font))) }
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
