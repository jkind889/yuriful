import { arrangedLayout } from '../frameLayout.ts'
import type { BoardState } from '../ops.ts'
import type { FrameRecord, ObjectRecord } from '../types.ts'
import type { Rect } from '../viewport.ts'
import { activeOf } from './effective.ts'
import type { Sizer } from './placement.ts'
import { resolveRows } from './resolve.ts'
import type { Resolution } from './resolve.ts'
import { Scene } from './scene.ts'
import type { Shadow } from './scene.ts'
import { isAddition, nameOf } from './shared.ts'
import { statusOf } from './status.ts'
import type { ItemStatus, Proposal, ProposalItem, ResolvedItem } from './types.ts'

/**
 * The proposals waiting on one board, worked out together, so that what several agents add stands side by side
 * and not in one pile. Used by the editor's and the phone's layer and by the preview an agent is shown.
 *
 * - The proposals go oldest first and each one's rows in order. Each is resolved on the real board, clear of what
 *   the ones before it would add (`Shadow`). Coordinates an agent gave are kept, whatever they land on.
 * - In a layout frame an earlier proposal's cards hold their places in the order, so two agents that add to one
 *   frame, or after one card, come one after the other.
 * - Only additions count. A move, a resize, a deletion or a style of one proposal is not seen by the next.
 * - Accepting takes none of this: `acceptRows` resolves the chosen rows on the board alone, and what still waits
 *   is worked out again after it.
 *
 * Pure: nothing given is changed.
 */

export interface PendingResolution {
  proposal: Proposal
  /** Of each undecided row. */
  statuses: Map<number, ItemStatus>
  /** Of each row that still applies and could be resolved. */
  resolved: Map<number, ResolvedItem>
}

/** Something waiting outside the board's own layout frames, as a check can name it. */
export interface WaitingBox extends Rect {
  kind: 'frame' | 'image' | 'text' | 'video'
  name: string
  proposal: string
  request?: string
}

export interface ResolvedBatch {
  /** Oldest first. */
  proposals: PendingResolution[]
  /** What they would all add, for something placed after them. */
  shadow: Shadow
  waiting: WaitingBox[]
}

interface Notes {
  noteWords?: (file: string) => string | null
  imageFiles?: ReadonlyMap<string, string | null>
  /** Proposals left out: the ones a draft replaces give their places back to it. */
  without?: ReadonlySet<string>
  /** A proposal that could not be worked out at all. It draws nothing and takes no room. */
  failed?: (error: unknown) => void
}

/** The undecided rows of a proposal that take room on the board. */
export const placementRows = (p: Proposal): ProposalItem[] => p.items.filter((item) => !item.outcome && isAddition(item))

const NO_WORDS = () => null

export function resolvePendingBatch(board: BoardState, proposals: readonly Proposal[], sizer: Sizer, notes: Notes = {}): ResolvedBatch {
  const active = activeOf(proposals)
    .filter((p) => !notes.without?.has(p.id))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const arranged = new Set(board.frames.filter((f) => arrangedLayout(f.layout)).map((f) => f.id))
  let shadow: Shadow = { ids: new Set(), objects: board.objects, boxes: [], chain: new Map() }
  const waiting: WaitingBox[] = []
  const out: PendingResolution[] = []
  for (const proposal of active) {
    const undecided = proposal.items.filter((i) => !i.outcome)
    const statuses = new Map(undecided.map((i) => [i.n, statusOf(i, proposal, board, notes.noteWords ?? NO_WORDS, notes.imageFiles)]))
    const resolved = new Map<number, ResolvedItem>()
    out.push({ proposal, statuses, resolved })
    let k = 0
    try {
      const rows = undecided.filter((i) => statuses.get(i.n)!.state === 'pending')
      const result = resolveRows(rows, proposal, board, sizer, () => `pending-${proposal.id}-${++k}`, notes.noteWords, shadow)
      for (const r of result.resolved) resolved.set(r.n, r)
      const added = result.resolved.flatMap(recordsOf)
      const objects = added.filter((r): r is ObjectRecord => 'type' in r)
      for (const rec of added) {
        if (isTile(rec, arranged)) continue
        waiting.push({
          ...boxes.boxOf(rec), kind: 'type' in rec ? rec.type : 'frame', name: nameOf(rec, { objects }),
          proposal: proposal.id, ...(proposal.request !== undefined && { request: proposal.request }),
        })
      }
      shadow = shadowWith(shadow, arranged, result, added)
    } catch (e) {
      notes.failed?.(e)
    }
  }
  if (shadow.ids.size > 0) {
    const finalById = new Map<string, ObjectRecord>()
    for (const o of shadow.objects) if (shadow.ids.has(o.id)) finalById.set(o.id, o)
    for (const entry of out) {
      for (const [n, r] of entry.resolved) {
        if (r.kind === 'add-text') {
          const next = finalById.get(r.record.id)
          if (next && next.type === 'text' && next !== r.record) entry.resolved.set(n, { ...r, record: next })
        } else if (r.kind === 'add-image') {
          const next = finalById.get(r.record.id)
          const nextCap = r.caption ? finalById.get(r.caption.id) : undefined
          if ((next && next.type === 'image' && next !== r.record) || (nextCap && nextCap.type === 'text' && nextCap !== r.caption)) {
            entry.resolved.set(n, {
              ...r,
              ...(next && next.type === 'image' && { record: next }),
              ...(nextCap && nextCap.type === 'text' && { caption: nextCap }),
            })
          }
        } else if (r.kind === 'add-video') {
          const next = finalById.get(r.record.id)
          const nextCap = r.caption ? finalById.get(r.caption.id) : undefined
          if ((next && next.type === 'video' && next !== r.record) || (nextCap && nextCap.type === 'text' && nextCap !== r.caption)) {
            entry.resolved.set(n, {
              ...r,
              ...(next && next.type === 'video' && { record: next }),
              ...(nextCap && nextCap.type === 'text' && { caption: nextCap }),
            })
          }
        }
      }
    }
  }
  return { proposals: out, shadow, waiting }
}

/** A stored record's box needs no board. */
const boxes = new Scene({ title: '', frames: [], objects: [] })

function recordsOf(r: ResolvedItem): Array<FrameRecord | ObjectRecord> {
  switch (r.kind) {
    case 'add-frame':
    case 'add-text':
      return [r.record]
    case 'add-image':
    case 'add-video':
      return r.caption ? [r.record, r.caption] : [r.record]
    default:
      return []
  }
}

/** Whether something added is a card of one of the board's own layout frames, which gives it its place. */
const isTile = (rec: FrameRecord | ObjectRecord, arranged: ReadonlySet<string>) => 'type' in rec && rec.frameId !== undefined && arranged.has(rec.frameId)

function shadowWith(shadow: Shadow, arranged: ReadonlySet<string>, result: Resolution, added: readonly (FrameRecord | ObjectRecord)[]): Shadow {
  const { after } = result
  if (added.length === 0 || !after) return shadow
  const ids = new Set(shadow.ids)
  const loose: Rect[] = [...shadow.boxes]
  const cards = new Set<string>()
  for (const rec of added) {
    if (isTile(rec, arranged)) cards.add(rec.id)
    else loose.push(boxes.boxOf(rec))
  }
  const updated = new Map(after.order.map((o) => [o.id, o]))
  const objects = shadow.objects.map((o) => (shadow.ids.has(o.id) ? updated.get(o.id) ?? o : o))
  if (cards.size > 0) {
    const frameOf = new Map<string, string | undefined>(objects.map((o) => [o.id, o.frameId]))
    after.order.forEach((rec, i) => {
      if (!cards.has(rec.id)) return
      ids.add(rec.id)
      // Next after the nearest card before it in its frame that is on this board too, else before all of the frame's.
      let prevId: string | undefined
      for (let j = i - 1; j >= 0; j--) {
        const prev = after.order[j]!
        if (prev.frameId === rec.frameId && frameOf.get(prev.id) === rec.frameId) {
          prevId = prev.id
          break
        }
      }
      let at = prevId === undefined ? -1 : objects.findIndex((o) => o.id === prevId)
      if (at < 0) at = objects.findIndex((o) => o.frameId === rec.frameId) - 1
      objects.splice(at < -1 ? objects.length : at + 1, 0, rec)
      frameOf.set(rec.id, rec.frameId)
    })
  }
  const chain = new Map(shadow.chain)
  for (const [anchor, last] of after.chain) if (cards.has(last)) chain.set(anchor, last)
  return { ids, objects, boxes: loose, chain }
}
