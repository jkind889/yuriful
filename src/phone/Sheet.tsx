import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

/** How far down the grip is dragged before the sheet closes. */
const CLOSE_AT = 80

/** A panel that rises from the bottom of the screen. Dragging its grip down, or its Close button, closes it. */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLElement>(null)
  const start = useRef<number | null>(null)
  /** A drag ends with a click on the grip too, which must not close the sheet by itself. */
  const dragged = useRef(false)
  const [drag, setDrag] = useState(0)
  useEffect(() => {
    const before = document.activeElement
    root.current?.focus({ preventScroll: true })
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  return (
    <section
      ref={root}
      className="phone-sheet"
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      style={drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <button
        type="button"
        className="phone-grip"
        aria-label="Close"
        onClick={() => {
          if (!dragged.current) onClose()
        }}
        onPointerDown={(e) => {
          start.current = e.clientY
          dragged.current = false
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (start.current === null) return
          const by = Math.max(0, e.clientY - start.current)
          if (by > 4) dragged.current = true
          setDrag(by)
        }}
        onLostPointerCapture={() => {
          start.current = null
          setDrag(0)
          if (drag > CLOSE_AT) onClose()
        }}
      />
      <div className="phone-sheet-body">{children}</div>
    </section>
  )
}
