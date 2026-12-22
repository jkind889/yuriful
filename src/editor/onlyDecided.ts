import { valuesEqual } from '../model/doc.ts'
import type { BoardState } from '../model/ops.ts'
import type { BoardDoc } from '../model/types.ts'

/**
 * The board a phone saves for an accepted proposal (D3 of the phone view): the stored board with what the
 * proposal changed, and nothing else.
 *
 * A phone has other fonts than the computer, so the cards on its screen can wrap a little differently, and a
 * frame that keeps its cards arranged can place them a little differently. In the editor those places are
 * saved with the next change. Here only the proposal's own items, and the cards arranged together with them,
 * are taken from the screen (`shown`); every other frame and card stays exactly as it was stored.
 *
 * `before` and `after` are the board the proposal was accepted on and what accepting it gave.
 */
export function onlyDecided(stored: BoardState, before: BoardState, after: BoardState, shown: BoardDoc): BoardDoc {
  const all = (b: BoardState) => new Map([...b.frames, ...b.objects].map((r) => [r.id, r]))
  const [was, is, kept] = [all(before), all(after), all(stored)]
  const changed = new Set([...was.keys(), ...is.keys()].filter((id) => !valuesEqual(was.get(id), is.get(id))))
  // The frames that arrange a changed card, or did, place all of their cards again.
  const arranged = new Set([...before.frames, ...after.frames].filter((f) => f.layout !== undefined).map((f) => f.id))
  const touched = new Set([...arranged].filter((id) => changed.has(id)))
  for (const o of [...before.objects, ...after.objects]) if (changed.has(o.id) && o.frameId !== undefined && arranged.has(o.frameId)) touched.add(o.frameId)
  const frames = shown.frames.map((f) => (changed.has(f.id) || touched.has(f.id) ? f : ((kept.get(f.id) as typeof f | undefined) ?? f)))
  const objects = shown.objects.map((o) => {
    const ours = changed.has(o.id) || (o.frameId !== undefined && touched.has(o.frameId)) || (o.type === 'text' && o.captionOf !== undefined && changed.has(o.captionOf))
    return ours ? o : ((kept.get(o.id) as typeof o | undefined) ?? o)
  })
  return { ...shown, frames, objects }
}
