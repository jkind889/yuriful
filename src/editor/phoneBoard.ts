/**
 * The board as the phone view reads it (`src/phone/contract.ts`), put together from what a viewer-mode
 * editor already has: Frame tour's order, the reading order and the drawn items. It holds no board of its
 * own, knows nothing of Fabric and changes nothing.
 */
import type { FrameDestination } from '../model/frameDestinations.ts'
import { frameTourPath } from '../model/frameTour.ts'
import { readingItems } from '../model/reading/boardToMarkdown.ts'
import { readingOrderOf } from '../model/reading/order.ts'
import type { BoardDoc, Viewport } from '../model/types.ts'
import { screenToScene } from '../model/viewport.ts'
import type { Point, Rect, Size } from '../model/viewport.ts'
import type { PhoneBoard, PhoneCard, PhoneHit } from '../phone/contract.ts'
import { fitInto } from '../phone/view.ts'

/** A frame or card as it is drawn, turned as it is. */
export interface DrawnItem {
  id: string
  frame: boolean
  /** A caption: a tap on it is a tap on its picture. */
  captionOf?: string
  /** Its four corners in scene units, in order round it. */
  corners: readonly Point[]
}

export interface PhoneBoardHost {
  view(): Viewport
  setView(view: Viewport): void
  size(): Size
  /** Everything on the board, back to front. */
  drawn(): readonly DrawnItem[]
  frames(): readonly FrameDestination[]
  /** The board as it is now, with each text's drawn height. */
  doc(): BoardDoc
  /** The file in `assets/` of an image or video, or null when it is not known. */
  assetFile(assetId: string): string | null
}

/** Fingers are blunt: a tap this many CSS pixels beside something, with nothing under it, is on it. */
const REACH = 12

/** How far `p` is from the shape with these corners; 0 inside it. */
function distanceTo(corners: readonly Point[], p: Point): number {
  let inside = 0
  let nearest = Infinity
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length]!
    const [dx, dy] = [b.x - a.x, b.y - a.y]
    inside += Math.sign(dx * (p.y - a.y) - dy * (p.x - a.x))
    const along = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
    nearest = Math.min(nearest, Math.hypot(p.x - a.x - along * dx, p.y - a.y - along * dy))
  })
  return Math.abs(inside) === corners.length ? 0 : nearest
}

export const boundsOfItems = (items: readonly DrawnItem[]): Rect | null => {
  const points = items.flatMap((i) => i.corners)
  if (points.length === 0) return null
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)]
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
}

export function createPhoneBoard(host: PhoneBoardHost): PhoneBoard & { bounds(): Rect | null } {
  /** The cards by the frame that owns them, worked out once for each board. */
  let read: { doc: BoardDoc; cards: PhoneCard[] } | null = null
  const cards = (): PhoneCard[] => {
    const doc = host.doc()
    if (read?.doc === doc) return read.cards
    const out: PhoneCard[] = []
    for (const item of readingItems(doc, readingOrderOf(doc))) {
      const frameId = item.frame?.id ?? null
      if (item.kind === 'text') out.push({ kind: 'text', id: item.text.id, frameId, record: item.text })
      else if (item.kind === 'image' || item.kind === 'video') {
        const rec = item.kind === 'image' ? item.image : item.video
        const fileName = host.assetFile(rec.assetId)
        const alt = rec.agentDescription?.trim() || (item.kind === 'image' ? 'Picture' : 'Video')
        out.push({ kind: item.kind, id: rec.id, frameId, assetId: rec.assetId, fileName, alt, caption: null })
      } else if (item.kind === 'caption') {
        const picture = out.find((c) => c.id === item.image.id)
        if (picture && picture.kind !== 'text') picture.caption = item.caption.text.trim() || null
      }
    }
    read = { doc, cards: out }
    return out
  }
  const bounds = () => boundsOfItems(host.drawn())
  return {
    bounds,
    view: host.view,
    setView: host.setView,
    wholeView: (insets) => fitInto(bounds(), host.size(), insets),
    frameView(id, insets) {
      const frame = host.frames().find((f) => f.id === id)
      return frame ? fitInto(frame.bounds, host.size(), insets) : null
    },
    frameOrder() {
      const frames = host.frames()
      return frameTourPath(frames, new Set(frames.map((f) => f.id)), host.view(), { left: 0, top: 0, right: 0, bottom: 0 }).map((f) => f.id)
    },
    hitAt(point): PhoneHit {
      const view = host.view()
      const at = screenToScene(view, point)
      let best: { item: DrawnItem; away: number } | null = null
      for (const item of [...host.drawn()].reverse()) {
        const away = distanceTo(item.corners, at) * view.zoom
        if (away <= REACH && (!best || away < best.away)) best = { item, away }
        if (away === 0) break // the front-most thing under the finger
      }
      if (!best) return null
      const { item } = best
      return item.frame ? { kind: 'frame', id: item.id } : { kind: 'card', id: item.captionOf ?? item.id }
    },
    cardsWith(id) {
      const all = cards()
      const card = all.find((c) => c.id === id)
      return card ? all.filter((c) => c.frameId === card.frameId) : []
    },
    pictureUrl: (card) => (card.fileName === null ? null : `/api/assets/${encodeURIComponent(card.fileName)}`),
  }
}
