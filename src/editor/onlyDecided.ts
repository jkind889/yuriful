import { valuesEqual } from '../model/doc.ts'
import type { BoardState } from '../model/ops.ts'
import type { BoardDoc, ObjectRecord } from '../model/types.ts'
import { wiresWithout } from '../model/wires.ts'

/**
 * The board a phone saves for an accepted proposal (D3 of the phone view): the stored board with what the
 * proposal changed, and nothing else.
 *
 * It is built from the stored records, in their stored order, so what the screen leaves out (an empty text card
 * and its wires) stays. A phone has other fonts than the computer, so the cards on its screen can wrap a little
 * differently, and a frame that keeps its cards arranged can place them a little differently. In the editor those
 * places are saved with the next change. Here only the proposal's own items, and the cards arranged together with
 * them, are taken from the screen (`shown`).
 *
 * `before` and `after` are the board on screen that the proposal was accepted on, and what accepting it gave.
 */
export function onlyDecided(stored: BoardState, before: BoardState, after: BoardState, shown: BoardDoc): BoardDoc {
  const [was, is] = [byId([...before.frames, ...before.objects]), byId([...after.frames, ...after.objects])]
  const changed = new Set([...was.keys(), ...is.keys()].filter((id) => !valuesEqual(was.get(id), is.get(id))))
  // The frames that arrange a changed card, or did, place all of their cards again.
  const arranged = new Set([...before.frames, ...after.frames].filter((f) => f.layout !== undefined).map((f) => f.id))
  const touched = new Set([...arranged].filter((id) => changed.has(id)))
  for (const o of [...before.objects, ...after.objects]) if (changed.has(o.id) && o.frameId !== undefined && arranged.has(o.frameId)) touched.add(o.frameId)

  const frames = merged(stored.frames, before.frames, after.frames, shown.frames, (f) => changed.has(f.id) || touched.has(f.id))
  const captioned = new Set(after.objects.flatMap((o) => (o.type === 'text' && o.captionOf !== undefined ? [o.captionOf] : [])))
  const objects = merged(stored.objects, before.objects, after.objects, shown.objects, (o) =>
    changed.has(o.id) || (o.frameId !== undefined && touched.has(o.frameId)) || (o.type === 'text' && o.captionOf !== undefined && changed.has(o.captionOf)),
  ).map((o) => (o.type === 'text' && o.captionOf !== undefined && !is.has(o.id) && (!is.has(o.captionOf) || captioned.has(o.captionOf)) ? uncaptioned(o) : o))

  const [wired, wires] = [byId(before.wires ?? []), after.wires ?? []]
  const gone = new Set([...was.keys()].filter((id) => !is.has(id)))
  const kept = wiresWithout(merged(stored.wires ?? [], before.wires ?? [], wires, wires, (w) => !valuesEqual(wired.get(w.id), w)), gone)
  return {
    version: shown.version,
    title: stored.title,
    frames,
    objects,
    viewport: shown.viewport,
    ...(kept.length > 0 && { wires: kept }),
    ...(stored.appearance && { appearance: stored.appearance }),
  }
}

const byId = <T extends { id: string }>(records: readonly T[]) => new Map(records.map((r) => [r.id, r]))

/** The stored records less what went and with what came, each from the screen when it is `ours` and as stored otherwise. */
function merged<T extends { id: string }>(stored: readonly T[], before: readonly T[], after: readonly T[], shown: readonly T[], ours: (r: T) => boolean): T[] {
  const [was, is, kept, seen] = [byId(before), byId(after), byId(stored), byId(shown)]
  const there = stored.map((r) => r.id).filter((id) => is.has(id) || !was.has(id))
  const order = after.map((r) => r.id)
  // The stored order stands unless the proposal put the cards of a frame in another one.
  const same = valuesEqual(before.map((r) => r.id).filter((id) => is.has(id)), order.filter((id) => was.has(id)))
  return (same ? woven(there, order) : woven(order, there)).map((id) => {
    const now = is.get(id)
    return now && (ours(now) || !kept.has(id)) ? (seen.get(id) ?? now) : kept.get(id)!
  })
}

/** `order` with the ids only `other` has, each just before the one that follows it there. */
function woven(order: readonly string[], other: readonly string[]): string[] {
  const out = [...order]
  const has = new Set(order)
  let next: string | undefined
  for (const id of [...other].reverse()) {
    if (!has.has(id)) out.splice(next === undefined ? out.length : out.indexOf(next), 0, id)
    next = id
  }
  return out
}

/** An empty caption the screen leaves out, once its picture is gone or has another. */
function uncaptioned<T extends ObjectRecord>(o: T): T {
  const next: T & { captionOf?: string; captionSide?: unknown; captionPosition?: unknown } = { ...o }
  delete next.captionOf
  delete next.captionSide
  delete next.captionPosition
  return next
}
