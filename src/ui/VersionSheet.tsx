import { useEffect, useRef, useState } from 'react'
import type { ProposalVersion } from '../editor/Editor.ts'
import type { Point, Rect } from '../model/viewport.ts'
import type { VersionViews, ViewKey } from './versionViews.ts'

export interface DrawnVersion {
  page: ViewKey
  region: Rect | null
  preview: ProposalVersion | null
}

// Place both drawings on the same board coordinates. Otherwise moving a single
// card looks like no change, and moving its neighbour makes the card look bigger.
function aligned(own?: Rect | null, other?: Rect | null) {
  if (!own || !other) return undefined
  const left = Math.min(own.left, other.left)
  const top = Math.min(own.top, other.top)
  const width = Math.max(own.right, other.right) - left
  const height = Math.max(own.bottom, other.bottom) - top
  const unit = 'min(100cqw / ' + width + ', 100cqh / ' + height + ')'
  return {
    left: 'calc(50% + ' + (own.left - left - width / 2) + ' * ' + unit + ')',
    top: 'calc(50% + ' + (own.top - top - height / 2) + ' * ' + unit + ')',
    width: 'calc(' + (own.right - own.left) + ' * ' + unit + ')',
    height: 'calc(' + (own.bottom - own.top) + ' * ' + unit + ')',
  }
}

interface SheetProps {
  views: VersionViews
  page: ViewKey
  small?: boolean
  zoom?: number
  region?: Rect | null
  other?: Rect | null
  pan?: Point
  setPan?: (point: Point) => void
  onReady?: (drawn: DrawnVersion) => void
}

/** One independent picture. Dropping a view cancels any pending downloads.
 * Full previews can be dragged at higher magnification. Off-screen proposal
 * thumbnails wait until they scroll into the strip. */
export function VersionSheet({ views, page, small = false, zoom = 1, pan = { x: 0, y: 0 }, setPan, region, other, onReady }: SheetProps) {
  const pane = useRef<HTMLSpanElement>(null)
  const [message, setMessage] = useState('Drawing…')
  const [error, setError] = useState(false)
  const drag = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const el = pane.current!
    const controller = new AbortController()
    const { signal } = controller
    async function draw() {
      try {
        const { canvas, missing, preview, background, region } = await views.picture(page, small, signal)
        if (signal.aborted) return
        el.replaceChildren(canvas)
        el.parentElement!.style.backgroundColor = background ?? 'var(--bg)'
        setMessage(!missing ? '' : missing === 1 ? '1 picture missing' : missing + ' pictures missing')
        onReady?.({ page, region, preview })
      } catch (e) {
        if (signal.aborted) return
        setError(true)
        setMessage(e instanceof Error ? e.message : 'Could not draw this version.')
      }
    }
    // Scrubbing updates the date immediately. Skip intermediate paints on a fast sweep.
    let timer: number | undefined
    let observer: IntersectionObserver | undefined
    if (small) {
      observer = new IntersectionObserver(entries => {
        if (signal.aborted || !entries.some(e => e.isIntersecting)) return
        observer?.disconnect()
        void draw()
      })
      observer.observe(el)
    } else {
      timer = window.setTimeout(draw, typeof page === 'number' ? 55 : 0)
    }
    return () => {
      controller.abort()
      observer?.disconnect()
      window.clearTimeout(timer)
      el.replaceChildren()
    }
  }, [views, page, small, onReady])

  const movable = !small && zoom > 1
  return <span className={'version-sheet' + (movable ? ' can-pan' : '')}
    onPointerDown={e => {
      if (!movable || !e.isPrimary || e.button !== 0) return
      const el = e.currentTarget
      el.setPointerCapture(e.pointerId)
      drag.current = { x: e.clientX - pan.x * el.clientWidth * (zoom - 1), y: e.clientY - pan.y * el.clientHeight * (zoom - 1) }
    }}
    onLostPointerCapture={() => { drag.current = null }}
    onPointerMove={e => {
      if (!movable || !drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
      const bound = (offset: number, size: number) => Math.max(-.5, Math.min(.5, offset / (size * (zoom - 1))))
      setPan?.({
        x: bound(e.clientX - drag.current.x, e.currentTarget.clientWidth),
        y: bound(e.clientY - drag.current.y, e.currentTarget.clientHeight),
      })
    }}>
    <span className="version-picture" style={{
      transform: 'translate(' + pan.x * (zoom - 1) * 100 + '%, ' + pan.y * (zoom - 1) * 100 + '%) scale(' + zoom + ')',
    }}><span ref={pane} className="version-paper" style={aligned(region, other)} /></span>
    {message && !small && <span className="version-drawing" role={error ? 'alert' : 'status'}>{message}</span>}
  </span>
}
