import type { BoardOrigin } from '../src/model/boardFile.ts'
import { valuesEqual } from '../src/model/doc.ts'
import { arrangedLayout } from '../src/model/frameLayout.ts'
import { changesMetrics } from '../src/model/proposals/style.ts'
import { newId } from '../src/model/id.ts'
import { withItemCodes } from '../src/model/itemCodes.ts'
import { diffBoards } from '../src/model/ops.ts'
import type { BoardState, Op } from '../src/model/ops.ts'
import { Scene } from '../src/model/proposals/scene.ts'
import { acceptRows, withDependencies } from '../src/model/proposals/index.ts'
import type { Proposal, ProposalItem } from '../src/model/proposals/index.ts'
import { oneLineHeight } from '../src/model/sizes.ts'
import type { BoardDoc, TextRecord } from '../src/model/types.ts'
import type { Sizer } from '../src/model/proposals/placement.ts'
import { textMeasureKey, type MeasuredLayout } from '../src/render/protocol.ts'
import type { HistoryLine } from '../src/persistence/vaultApi.ts'
import { decideOutcomes, draftContextOf } from './proposals.ts'
import { docOf } from './readingFolder.ts'

/** The server's one-line guess is only for placement. Leave measurement to the next tab save. */
export function withoutEstimates(board: BoardDoc, previous?: BoardDoc): BoardDoc {
  const had = new Map(previous?.objects.map(o => [o.id, o]))
  return { ...board, objects: board.objects.map(o => {
    if (o.type !== 'text' || o.drawnHeight === undefined || valuesEqual(had.get(o.id), o)) return o
    const copy = { ...o }
    delete copy.drawnHeight
    return copy
  }) }
}

/** Compare the save to the previous board fitted with the tab's real measurements.
 * A title edit can move a whole column on the first save, without editing any card. */
export function recordTouches(touched: Set<string>, before: BoardState, after: BoardState, ops: Op[]) {
  const automatic = new Set<string>()
  if (ops.some(op => op.op === 'set' && op.set?.drawnHeight !== undefined)) {
    const current = new Map(after.objects.map(o => [o.id, o]))
    const objects = before.objects.map(o => {
      const next = current.get(o.id)
      return o.type === 'text' && next?.type === 'text' && next.drawnHeight !== undefined
        ? { ...o, drawnHeight: next.drawnHeight } : o
    })
    const scene = new Scene({ ...before, objects })
    scene.settle(true)
    for (const o of scene.state(before).objects) {
      if (valuesEqual(o, current.get(o.id))) automatic.add(o.id)
    }
  }
  for (const op of ops) {
    if (op.op === 'board' || (op.op === 'set' && op.stack === 'object' && automatic.has(op.id))) continue
    touched.add(op.op === 'add' ? op.record.id : op.id)
  }
}

/** D6. A gap in the local history means we can't tell whose work this is. */
function completeHistory(origin: BoardOrigin, history: HistoryLine[], rev: string): boolean {
  const first = history[0]
  if (first?.author.kind !== 'agent' || first.author.run !== origin.run || first.author.name !== origin.agent || first.at !== origin.at) return false
  let last: string | null = null
  for (const line of history) {
    if (line.base !== last || line.author.kind === 'unrecorded') return false
    last = line.rev
  }
  return last === rev
}

export function directChanges(folder: string, doc: BoardDoc, origin: BoardOrigin, history: HistoryLine[], proposal: Proposal, touched: Set<string>, options?: { allowAllCards?: boolean; layout?: MeasuredLayout }) {
  if (options?.allowAllCards) touched = new Set()
  else if (!completeHistory(origin, history, proposal.base)) return null
  // A file-backed note may have been edited outside Yuriful. Never write it on an agent's behalf.
  for (const o of doc.objects) if (o.type === 'text' && o.noteFile) touched.add(o.id)
  // A closed board only has estimated heights for changed text. A new face or
  // size can move a person's card on open even if its estimated position is unchanged.
  const protectedFrames = new Set(touched)
  for (const o of doc.objects) if (o.frameId && touched.has(o.id)) protectedFrames.add(o.frameId)
  const protectedLayouts = new Set(doc.frames.filter(f => protectedFrames.has(f.id) && arrangedLayout(f.layout)).map(f => f.id))
  const { noteWords } = draftContextOf(folder, doc, new Map())
  const layout = options?.layout
  const arranged = new Set(doc.frames.filter(f => arrangedLayout(f.layout)).map(f => f.id))
  const lookup = (rec: TextRecord & { inLayout?: boolean }) => {
    if (!layout) return undefined
    const input = rec.inLayout !== undefined ? rec : (rec.frameId && arranged.has(rec.frameId) ? { ...rec, inLayout: true } : rec)
    return layout.byKey[textMeasureKey(input)] ?? layout.before[rec.id]
  }
  const sizer: Sizer = {
    textHeight: rec => lookup(rec)?.height ?? rec.drawnHeight ?? oneLineHeight(rec),
    ...(layout && { looseWidth: rec => lookup(rec)?.width ?? rec.width }),
  }
  const measuredDoc: BoardDoc = layout ? {
    ...doc,
    objects: doc.objects.map(o => {
      if (o.type !== 'text' || o.height !== undefined) return o
      const size = layout.before[o.id]
      return size ? { ...o, width: size.width, drawnHeight: size.height } : o
    }),
  } : doc
  const origById = new Map(doc.objects.map(o => [o.id, o]))
  const baseById = new Map(measuredDoc.objects.map(o => [o.id, o]))
  const apply = (items: ProposalItem[]) => {
    const res = acceptRows(measuredDoc, proposal, items.map(i => i.n), sizer, newId, noteWords)
    if (!layout) return res
    return {
      ...res,
      board: {
        ...res.board,
        objects: res.board.objects.map(o => valuesEqual(o, baseById.get(o.id)) ? (origById.get(o.id) ?? o) : o),
      },
    }
  }
  const eligible: ProposalItem[] = []
  const blocked = new Set<number>()
  for (const item of proposal.items) {
    if (item.kind === 'style' && item.target !== 'frame') {
      const card = doc.objects.find(o => o.id === item.item)
      const protectedPicture = card?.type === 'text' && card.captionOf && touched.has(card.captionOf)
      const mayReflow = card?.frameId && protectedLayouts.has(card.frameId) && changesMetrics(item.style, item.saw)
      if (protectedPicture || mayReflow) {
        blocked.add(item.n)
        continue
      }
    }
    const dependencies = withDependencies(proposal, [item])
    if (dependencies.some(dep => blocked.has(dep.n)) || (item.kind === 'caption' && touched.has(item.image))) {
      blocked.add(item.n)
      continue
    }
    // Check effects too. Moving a frame moves its contents and removing a picture can remove its caption.
    const result = apply([...eligible, item])
    if (result.notApplied.length || diffBoards(doc, result.board).some(op => op.op !== 'board' && op.op !== 'add' && touched.has(op.id))) {
      blocked.add(item.n)
    } else eligible.push(item)
  }
  if (!eligible.length) return null
  const result = apply(eligible)
  const made = new Map(result.made.map(row => [row.n, row.id]))
  const outcomes = decideOutcomes(proposal, result.applied.map(n => ({ n, state: 'accepted', made: made.get(n) })), proposal.at)
  if (!outcomes.ok || !diffBoards(doc, result.board).length) return null
  return { board: withoutEstimates(withItemCodes(doc, docOf(result.board)), doc), proposal: outcomes.proposal }
}
