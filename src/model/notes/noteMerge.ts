/** Line-by-line 3-way merge for notes edited concurrently inside Yuriful and outside (Spec rule 68, T3, Plan N7). */

export interface MergedLine {
  text: string
  changedOutside: boolean
}

export interface MergeResult {
  text: string
  lines: MergedLine[]
  markedLines: number[]
  hasConflicts: boolean
  caret: number
}

interface SplitText {
  lines: string[]
  eol: '\n' | '\r\n'
  trailingEol: '' | '\n' | '\r\n'
}

function splitNoteText(raw: string): SplitText {
  const eol: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n'
  if (raw === '') return { lines: [], eol, trailingEol: '' }
  const trailingEol: '' | '\n' | '\r\n' = raw.endsWith('\r\n') ? '\r\n' : raw.endsWith('\n') ? '\n' : ''
  const body = trailingEol ? raw.slice(0, -trailingEol.length) : raw
  return { lines: body.split(/\r\n|\n/), eol, trailingEol }
}

/** Exact LCS index pairs `Array<[aIdx, bIdx]>` with prefix/suffix trimming (also reused by `noteWrite.ts`). */
export function lcsStringMatches(a: readonly string[], b: readonly string[]): Array<[number, number]> {
  let start = 0
  const maxPrefix = Math.min(a.length, b.length)
  while (start < maxPrefix && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }

  const out: Array<[number, number]> = []
  for (let i = 0; i < start; i++) out.push([i, i])

  const m = endA - start
  const n = endB - start
  if (m > 0 && n > 0) {
    if (m * n <= 1_000_000) {
      const stride = n + 1
      const dp = new Int32Array((m + 1) * stride)
      for (let i = m - 1; i >= 0; i--) {
        const ai = a[start + i]
        const row = i * stride
        const nextRow = (i + 1) * stride
        for (let j = n - 1; j >= 0; j--) {
          dp[row + j] = ai === b[start + j] ? dp[nextRow + j + 1]! + 1 : Math.max(dp[nextRow + j]!, dp[row + j + 1]!)
        }
      }
      for (let i = 0, j = 0; i < m && j < n; ) {
        if (a[start + i] === b[start + j]) { out.push([start + i, start + j]); i++; j++ }
        else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) i++
        else j++
      }
    } else {
      const bPos = new Map<string, number>()
      for (let j = 0; j < n; j++) bPos.set(b[start + j]!, bPos.has(b[start + j]!) ? -1 : j)
      let lastJ = -1
      for (let i = 0; i < m; i++) {
        const j = bPos.get(a[start + i]!)
        if (j !== undefined && j > lastJ) { out.push([start + i, start + j]); lastJ = j }
      }
    }
  }
  for (let i = endA, j = endB; i < a.length; i++, j++) out.push([i, j])
  return out
}

const sameSlice = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i])

function caretToLineCol(raw: string, lines: readonly string[], eol: string, caret: number): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(raw.length, Math.trunc(caret)))
  if (lines.length === 0) return { line: 0, col: 0 }
  let offset = 0
  for (let i = 0; i < lines.length; i++) {
    const len = lines[i]!.length
    if (clamped <= offset + len) return { line: i, col: clamped - offset }
    const step = raw.startsWith('\r\n', offset + len) ? 2 : raw.startsWith('\n', offset + len) ? 1 : eol.length
    if (clamped < offset + len + step) return { line: i, col: len }
    offset += len + step
  }
  return { line: lines.length, col: 0 }
}

function lineColToCaret(lines: readonly MergedLine[], eol: string, textLen: number, line: number, col: number): number {
  if (lines.length === 0) return 0
  if (line >= lines.length) return textLen
  const safeLine = Math.max(0, line)
  let offset = 0
  for (let i = 0; i < safeLine; i++) offset += lines[i]!.text.length + eol.length
  return Math.max(0, Math.min(textLen, offset + Math.max(0, Math.min(lines[safeLine]!.text.length, col))))
}

interface OutBuilder {
  lines: MergedLine[]
  localLineMap: Map<number, number>
  hasConflicts: boolean
}

function emitLine(out: OutBuilder, text: string, changedOutside: boolean, localIdx?: number): void {
  const resIdx = out.lines.length
  out.lines.push({ text, changedOutside })
  if (localIdx !== undefined && !out.localLineMap.has(localIdx)) out.localLineMap.set(localIdx, resIdx)
}

function resolveConflictHunk(
  baseSlice: readonly string[],
  localSlice: readonly string[],
  localStart: number,
  extSlice: readonly string[],
  out: OutBuilder,
): void {
  out.hasConflicts = true
  if (localSlice.length === 0) { for (const line of extSlice) emitLine(out, line, true); return }
  if (extSlice.length === 0) { for (let i = 0; i < localSlice.length; i++) emitLine(out, localSlice[i]!, true, localStart + i); return }

  const blMatches = lcsStringMatches(baseSlice, localSlice)
  const beMatches = lcsStringMatches(baseSlice, extSlice)

  // T3 row 8: one side rewrote the entire hunk while the other changed only a subset of lines
  if (baseSlice.length >= 2 && blMatches.length > 0 && beMatches.length === 0) {
    const matched = new Set(blMatches.map(([, li]) => li))
    const byPos = new Map<number, Array<{ text: string; localIdx: number }>>()
    for (let li = 0; li < localSlice.length; li++) {
      if (matched.has(li)) continue
      const pos = Math.min(extSlice.length, Math.max(0, Math.round((localSlice.length > 1 ? li / (localSlice.length - 1) : 0) * extSlice.length)))
      const bucket = byPos.get(pos) ?? []
      bucket.push({ text: localSlice[li]!, localIdx: localStart + li })
      byPos.set(pos, bucket)
    }
    for (let ei = 0; ei <= extSlice.length; ei++) {
      for (const ch of byPos.get(ei) ?? []) emitLine(out, ch.text, true, ch.localIdx)
      if (ei < extSlice.length) emitLine(out, extSlice[ei]!, false)
    }
    return
  }
  if (baseSlice.length >= 2 && beMatches.length > 0 && blMatches.length === 0) {
    const matched = new Set(beMatches.map(([, ei]) => ei))
    const byPos = new Map<number, string[]>()
    for (let ei = 0; ei < extSlice.length; ei++) {
      if (matched.has(ei)) continue
      const pos = Math.min(localSlice.length, Math.max(0, Math.round((extSlice.length > 1 ? ei / (extSlice.length - 1) : 0) * localSlice.length)))
      const bucket = byPos.get(pos) ?? []
      bucket.push(extSlice[ei]!)
      byPos.set(pos, bucket)
    }
    for (let li = 0; li <= localSlice.length; li++) {
      for (const text of byPos.get(li) ?? []) emitLine(out, text, true)
      if (li < localSlice.length) emitLine(out, localSlice[li]!, false, localStart + li)
    }
    return
  }

  // Overlapping / same-line clash (T3 row 3): shared lines once, local then external marked
  let li = 0
  let ei = 0
  for (const [ml, me] of lcsStringMatches(localSlice, extSlice)) {
    while (li < ml) emitLine(out, localSlice[li]!, false, localStart + li++)
    while (ei < me) emitLine(out, extSlice[ei++]!, true)
    emitLine(out, localSlice[ml]!, false, localStart + ml)
    li = ml + 1
    ei = me + 1
  }
  while (li < localSlice.length) emitLine(out, localSlice[li]!, false, localStart + li++)
  while (ei < extSlice.length) emitLine(out, extSlice[ei++]!, true)
}

interface EditOp { bStart: number; bEnd: number; sStart: number; sEnd: number }

function diffOps(baseLen: number, sideLen: number, matches: readonly [number, number][]): EditOp[] {
  const ops: EditOp[] = []
  let bCur = 0
  let sCur = 0
  for (const [bm, sm] of matches) {
    if (bm > bCur || sm > sCur) ops.push({ bStart: bCur, bEnd: bm, sStart: sCur, sEnd: sm })
    bCur = bm + 1
    sCur = sm + 1
  }
  if (bCur < baseLen || sCur < sideLen) ops.push({ bStart: bCur, bEnd: baseLen, sStart: sCur, sEnd: sideLen })
  return ops
}

function opsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  if (aStart === aEnd && bStart === bEnd) return aStart === bStart
  if (aStart === aEnd) return bStart < aStart && aStart < bEnd
  if (bStart === bEnd) return aStart < bStart && bStart < aEnd
  return aStart < bEnd && bStart < aEnd
}

const opDelta = (op: EditOp): number => op.sEnd - op.sStart - (op.bEnd - op.bStart)

export function mergeNoteLines(base: string, local: string, external: string, localCaret?: number): MergeResult {
  const bSplit = splitNoteText(base)
  const lSplit = splitNoteText(local)
  const eSplit = splitNoteText(external)

  const eol: '\n' | '\r\n' = lSplit.eol === '\r\n' || bSplit.eol === '\r\n' ? '\r\n' : '\n'
  const trailingEol: '' | '\n' | '\r\n' = lSplit.trailingEol !== '' || eSplit.trailingEol !== '' ? eol : ''

  const lOps = diffOps(bSplit.lines.length, lSplit.lines.length, lcsStringMatches(bSplit.lines, lSplit.lines))
  const eOps = diffOps(bSplit.lines.length, eSplit.lines.length, lcsStringMatches(bSplit.lines, eSplit.lines))

  const out: OutBuilder = { lines: [], localLineMap: new Map(), hasConflicts: false }
  const hunkFallbackMap = new Map<number, number>()
  let bCur = 0
  let li = 0
  let ei = 0
  let lDelta = 0
  let eDelta = 0

  const emitUnchangedUpTo = (bTarget: number) => {
    const lStart = bCur + lDelta
    for (let k = 0; bCur + k < bTarget; k++) emitLine(out, bSplit.lines[bCur + k]!, false, lStart + k)
    bCur = bTarget
  }

  while (li < lOps.length || ei < eOps.length) {
    const lo = lOps[li]
    const eo = eOps[ei]
    if (lo && (!eo || (lo.bEnd <= eo.bStart && !opsOverlap(lo.bStart, lo.bEnd, eo.bStart, eo.bEnd)))) {
      emitUnchangedUpTo(lo.bStart)
      for (let k = lo.sStart; k < lo.sEnd; k++) emitLine(out, lSplit.lines[k]!, false, k)
      bCur = lo.bEnd
      lDelta += opDelta(lo)
      li++
      continue
    }
    if (eo && (!lo || (eo.bEnd <= lo.bStart && !opsOverlap(lo.bStart, lo.bEnd, eo.bStart, eo.bEnd)))) {
      emitUnchangedUpTo(eo.bStart)
      const hunkStart = out.lines.length
      for (let k = 0; k < eo.bEnd - eo.bStart; k++) {
        hunkFallbackMap.set(eo.bStart + lDelta + k, hunkStart + Math.min(k, Math.max(0, eo.sEnd - eo.sStart - 1)))
      }
      for (let k = eo.sStart; k < eo.sEnd; k++) emitLine(out, eSplit.lines[k]!, false)
      bCur = eo.bEnd
      eDelta += opDelta(eo)
      ei++
      continue
    }

    let cStart = Math.min(lo!.bStart, eo!.bStart)
    let cEnd = Math.max(lo!.bEnd, eo!.bEnd)
    let lEndIdx = li + 1
    let eEndIdx = ei + 1
    for (let grew = true; grew; ) {
      grew = false
      while (lEndIdx < lOps.length && opsOverlap(cStart, cEnd, lOps[lEndIdx]!.bStart, lOps[lEndIdx]!.bEnd)) {
        cStart = Math.min(cStart, lOps[lEndIdx]!.bStart); cEnd = Math.max(cEnd, lOps[lEndIdx]!.bEnd); lEndIdx++; grew = true
      }
      while (eEndIdx < eOps.length && opsOverlap(cStart, cEnd, eOps[eEndIdx]!.bStart, eOps[eEndIdx]!.bEnd)) {
        cStart = Math.min(cStart, eOps[eEndIdx]!.bStart); cEnd = Math.max(cEnd, eOps[eEndIdx]!.bEnd); eEndIdx++; grew = true
      }
    }

    emitUnchangedUpTo(cStart)
    const lStart = cStart + lDelta
    for (let k = li; k < lEndIdx; k++) lDelta += opDelta(lOps[k]!)
    const lEnd = cEnd + lDelta
    const eStart = cStart + eDelta
    for (let k = ei; k < eEndIdx; k++) eDelta += opDelta(eOps[k]!)
    const eEnd = cEnd + eDelta

    const bSlice = bSplit.lines.slice(cStart, cEnd)
    const lSlice = lSplit.lines.slice(lStart, lEnd)
    const eSlice = eSplit.lines.slice(eStart, eEnd)
    const hunkStart = out.lines.length
    if (sameSlice(lSlice, eSlice)) {
      for (let k = 0; k < lSlice.length; k++) emitLine(out, lSlice[k]!, false, lStart + k)
    } else {
      for (let k = 0; k < lSlice.length; k++) hunkFallbackMap.set(lStart + k, hunkStart)
      resolveConflictHunk(bSlice, lSlice, lStart, eSlice, out)
    }
    bCur = cEnd; li = lEndIdx; ei = eEndIdx
  }

  emitUnchangedUpTo(bSplit.lines.length)
  const text = out.lines.length === 0 ? '' : out.lines.map((l) => l.text).join(eol) + trailingEol
  const markedLines = out.lines.flatMap((l, idx) => (l.changedOutside ? [idx] : []))

  let caret = 0
  if (localCaret !== undefined) {
    const lc = caretToLineCol(local, lSplit.lines, lSplit.eol, localCaret)
    caret = lc.line >= lSplit.lines.length
      ? text.length
      : lineColToCaret(out.lines, eol, text.length, out.localLineMap.get(lc.line) ?? hunkFallbackMap.get(lc.line) ?? Math.min(lc.line, out.lines.length), lc.col)
  }
  return { text, lines: out.lines, markedLines, hasConflicts: out.hasConflicts, caret }
}
