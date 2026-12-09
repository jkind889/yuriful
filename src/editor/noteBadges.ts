import type { TMat2D } from 'fabric'
import { util } from 'fabric'
import { boxOf } from './labelOverlay.ts'

/** A note card that carries a badge (rule 67 "changed outside", rule 69 "missing note"), by its corners in the scene. */
export interface NoteBadgeItem {
  id: string
  text: string
  kind: 'missing' | 'outside'
  corners: ReadonlyArray<{ x: number; y: number }>
}

/**
 * Slice 5, N20: the small pills that say a note card is missing its file or was changed outside,
 * sat on the top edge of the card's upright box (above it, so a press on the card's words still
 * reaches the card), the same size at every zoom, placed at each render of the canvas like the label
 * pills. Unlike those, each pill is a button: pressing it selects its card, and a "changed outside"
 * one opens its before/after view too, in one click (`onPick`).
 */
export class NoteBadgeOverlay {
  private readonly el: HTMLDivElement
  private readonly pills = new Map<string, HTMLButtonElement>()

  constructor(
    host: HTMLElement,
    private readonly onPick: (id: string, kind: NoteBadgeItem['kind']) => void,
  ) {
    this.el = document.createElement('div')
    this.el.className = 'note-badge-overlay'
    host.append(this.el)
  }

  render(items: readonly NoteBadgeItem[], vpt: TMat2D, size: { width: number; height: number }) {
    const shown = new Set<string>()
    for (const item of items) {
      const box = boxOf(item.corners.map((p) => util.transformPoint(p, vpt)))
      if (box.right < 0 || box.bottom < 0 || box.left > size.width || box.top > size.height) continue
      let pill = this.pills.get(item.id)
      if (!pill) {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'note-badge'
        const id = item.id
        el.addEventListener('mousedown', (e) => e.preventDefault()) // the canvas and any edit keep the focus
        el.addEventListener('click', () => this.onPick(id, el.dataset.kind === 'missing' ? 'missing' : 'outside'))
        this.pills.set(item.id, el)
        this.el.append(el)
        pill = el
      }
      if (pill.textContent !== item.text) pill.textContent = item.text
      pill.dataset.kind = item.kind
      pill.dataset.id = item.id
      pill.style.transform = `translate(${Math.round(box.left)}px, ${Math.round(box.top)}px) translateY(-100%)`
      shown.add(item.id)
    }
    for (const [id, pill] of this.pills) {
      if (shown.has(id)) continue
      pill.remove()
      this.pills.delete(id)
    }
  }

  dispose() {
    for (const pill of this.pills.values()) pill.remove()
    this.pills.clear()
    this.el.remove()
  }
}
