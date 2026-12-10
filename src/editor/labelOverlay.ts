import type { FabricObject, TMat2D } from 'fabric'
import { util } from 'fabric'
import type { Rect } from '../model/viewport.ts'

/** A point of the scene. */
interface Point2 {
  x: number
  y: number
}

/**
 * The corners of an object's box in the scene, as they are now: a member of a multi-selection by the
 * selection's matrix too, and worked out afresh rather than from Fabric's kept corners, which a drag
 * in progress does not always bring up to date.
 */
export function sceneCorners(obj: FabricObject): Point2[] {
  const { tl, tr, br, bl } = obj.calcACoords()
  const corners = [tl, tr, br, bl]
  if (!obj.group) return corners
  const m = obj.group.calcTransformMatrix()
  return corners.map((p) => util.transformPoint(p, m))
}

/** The upright box round some corners. */
export const boxOf = (corners: readonly Point2[]): Rect => ({
  left: Math.min(...corners.map((p) => p.x)),
  top: Math.min(...corners.map((p) => p.y)),
  right: Math.max(...corners.map((p) => p.x)),
  bottom: Math.max(...corners.map((p) => p.y)),
})

/** One labelled frame or card, by its corners in the scene. */
export interface LabelItem {
  id: string
  code: string
  corners: readonly Point2[]
}

/**
 * Rule L10 of the Slice 6 plan (spec 7.1 V2): "Show labels" draws each frame's and card's label code
 * as a small dark pill at the top-left of its upright box, the same size at every zoom. A layer of its
 * own over the canvas that no pointer reaches (`pointer-events: none`): it never takes a press, a
 * selection, a gesture, a history step or a save. The editor hands it the items at each render of the
 * canvas, so the pills follow pan, zoom and drags in the same frame as the canvas.
 */
export class LabelOverlay {
  private readonly el: HTMLDivElement
  private readonly pills = new Map<string, HTMLSpanElement>()

  constructor(host: HTMLElement) {
    this.el = document.createElement('div')
    this.el.className = 'label-overlay'
    this.el.setAttribute('aria-hidden', 'true')
    host.append(this.el)
  }

  /** Shows the pills of `items` under the viewport `vpt` on a canvas of `size`, or none when `on` is false. */
  render(on: boolean, items: readonly LabelItem[], vpt: TMat2D, size: { width: number; height: number }) {
    this.el.hidden = !on
    if (!on) {
      if (this.pills.size > 0) this.clear()
      return
    }
    const shown = new Set<string>()
    for (const item of items) {
      const box = boxOf(item.corners.map((p) => util.transformPoint(p, vpt)))
      if (box.right < 0 || box.bottom < 0 || box.left > size.width || box.top > size.height) continue
      let pill = this.pills.get(item.id)
      if (!pill) {
        pill = document.createElement('span')
        pill.className = 'label-pill'
        this.pills.set(item.id, pill)
        this.el.append(pill)
      }
      if (pill.textContent !== item.code) pill.textContent = item.code
      pill.style.transform = `translate(${Math.round(box.left)}px, ${Math.round(box.top)}px)`
      pill.dataset.id = item.id
      shown.add(item.id)
    }
    for (const [id, pill] of this.pills) {
      if (shown.has(id)) continue
      pill.remove()
      this.pills.delete(id)
    }
  }

  private clear() {
    for (const pill of this.pills.values()) pill.remove()
    this.pills.clear()
  }

  dispose() {
    this.clear()
    this.el.remove()
  }
}
