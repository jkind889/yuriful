import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'
import { clampFloatPosition, resolveDrop } from '../model/workspaceLayout.ts'
import type { DropHint, DropResult, Orientation, SiblingTarget, SideZone, WorkspacePanelId } from '../model/workspaceLayout.ts'
import { workspaceLayout } from '../persistence/layoutStore.ts'

const DROP_LABELS: Record<DropHint['kind'], string> = {
  'dock-right': 'Dock right',
  'dock-left': 'Dock left',
  'float-right': 'Stack right',
  'float-left': 'Stack left',
  'place-above': 'Place above',
  'place-below': 'Place below',
  bottom: 'Dock bottom',
  left: 'Dock left',
  right: 'Dock right',
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
  float: 'Float',
}

/** A press has to travel this far before it picks a panel up, so a click never drags by accident. */
export const PANEL_DRAG_THRESHOLD = 3

type Point = { x: number; y: number }
type Rect = { x: number; y: number; width: number; height: number }

/** The panel being dragged, while it is. */
export interface PanelDragState {
  readonly panel: WorkspacePanelId
  readonly hint: DropHint | null
  /** The panel where it is drawn now, in workspace coordinates. */
  readonly ghostRect: Rect
  readonly pointer: Point
}

interface Session {
  panel: WorkspacePanelId
  /** The panel's own element, moved on the GPU compositor with `translate3d` while dragged. */
  el: HTMLElement
  start: Point
  /** Workspace bounds cached at drag start so mousemove causes zero layout reflows. */
  bounds: DOMRect
  /** Where the panel was when picked up, in page coordinates. */
  origin: DOMRect
  /** Where in the panel it was grabbed. */
  offset: Point
  /** The sibling side panel's slot and column geometry, cached at drag start for instant swapping. */
  sibling: SiblingTarget | null
  orientation: Orientation | undefined
  dragging: boolean
  result: DropResult | null
  state: PanelDragState | null
  stop: () => void
}

/** The six-dot grip. `wide`: three dots across, for a grip above a column; `tall`: for a grip at a row's start. */
function GripIcon({ dots }: { dots: 'wide' | 'tall' }) {
  const at = dots === 'wide' ? [3, 7, 11].flatMap((x) => [5, 9].map((y) => [x, y])) : [5, 9].flatMap((x) => [3, 7, 11].map((y) => [x, y]))
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false">
      {at.map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="1.15" />
      ))}
    </svg>
  )
}

/**
 * Grab here to move a panel. The press takes no focus, so a text being typed into on the canvas
 * keeps it. Out of the Tab order: the Theme menu's Layout row and Reset layout reach the same places.
 */
export function DragHandle({ label, dots = 'wide', onStart }: { label: string; dots?: 'wide' | 'tall'; onStart: (e: ReactMouseEvent<HTMLElement>) => void }) {
  return (
    <button
      type="button"
      className="panel-drag-handle"
      data-grip={dots}
      tabIndex={-1}
      aria-label={`Drag ${label} panel`}
      title="Drag to move or dock"
      onMouseDown={(e) => {
        e.preventDefault()
        if (e.button === 0) onStart(e)
      }}
    >
      <GripIcon dots={dots} />
    </button>
  )
}

/** A sidebar with a docked band on its right. */
function DockIcon({ docked }: { docked: boolean }) {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="1.65" y="2.15" width="10.7" height="9.7" rx="1.6" />
      <path d="M8.75 2.15v9.7" />
      {docked && <rect x="8.75" y="2.15" width="3.6" height="9.7" rx="0" fill="currentColor" stroke="none" opacity="0.55" />}
    </svg>
  )
}

/** One press between the docked sidebar and the floating panels. */
export function DockToggleButton({ docked, onToggle = () => workspaceLayout.toggleSidebarDock() }: { docked: boolean; onToggle?: () => void }) {
  const label = docked ? 'Float sidebar' : 'Dock sidebar'
  return (
    <button
      type="button"
      className="panel-dock-btn"
      aria-pressed={docked}
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      // Space presses the button and starts no hand tool.
      onKeyDown={(e) => {
        if (e.key === ' ') e.stopPropagation()
      }}
      onClick={onToggle}
    >
      <DockIcon docked={docked} />
    </button>
  )
}

const workspaceRect = (root: HTMLElement | null): DOMRect | null => (root ? root.getBoundingClientRect() : null)

/** Locate the other side panel (Inspector vs Layers) and its column bounds once when a drag begins. */
function measureSibling(root: HTMLElement | null, panel: WorkspacePanelId): SiblingTarget | null {
  if (!root || (panel !== 'inspector' && panel !== 'layers')) return null
  const other = panel === 'inspector' ? 'layers' : 'inspector'
  const el = root.querySelector<HTMLElement>(`[data-side-panel="${other}"]`)
  if (!el) return null
  const container = el.parentElement
  if (!container) return null
  let zone: SideZone | null = null
  if (container.classList.contains('dock-right')) zone = 'dock-right'
  else if (container.classList.contains('dock-left')) zone = 'dock-left'
  else if (container.classList.contains('side-stack-left')) zone = 'float-left'
  else if (container.classList.contains('side-stack')) zone = 'float-right'
  if (zone === null) return null
  const rect = el.getBoundingClientRect()
  const col = container.getBoundingClientRect()
  return {
    zone,
    left: col.left,
    right: col.right,
    top: rect.top,
    bottom: rect.bottom,
    columnTop: col.top,
    columnBottom: col.bottom,
  }
}

/**
 * Moving panels by their grips or headers. The panel glides on the GPU compositor with zero layout
 * reflows, snap zones light up only when docking/stacking/swapping, and letting go puts it there.
 * Escape, losing the window or letting go of the button elsewhere leaves the layout as it was.
 */
export function usePanelDrag(overlaysRef: RefObject<HTMLElement | null>) {
  const [active, setActive] = useState<PanelDragState | null>(null)
  const session = useRef<Session | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)

  const showHint = useCallback((hint: DropHint | null) => {
    const el = previewRef.current
    if (!el) return
    if (!hint) {
      el.hidden = true
      delete el.dataset.kind
      delete el.dataset.zone
      delete el.dataset.label
      return
    }
    el.hidden = false
    el.dataset.kind = hint.kind
    el.dataset.zone = hint.kind
    el.dataset.label = DROP_LABELS[hint.kind]
    el.style.left = `${hint.rect.x}px`
    el.style.top = `${hint.rect.y}px`
    el.style.width = `${hint.rect.width}px`
    el.style.height = `${hint.rect.height}px`
  }, [])

  const end = useCallback(
    (commit: boolean) => {
      const s = session.current
      if (!s) return
      session.current = null
      s.stop()
      s.el.style.transform = ''
      delete s.el.dataset.dragging
      showHint(null)
      setActive(null)
      if (s.dragging) {
        // Swallow the synthetic click fired right after mouseup so dragging the Layers header bar never collapses it.
        const swallow = (ev: MouseEvent) => {
          ev.preventDefault()
          ev.stopPropagation()
        }
        window.addEventListener('click', swallow, { capture: true, once: true })
        window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
      }
      if (commit && s.dragging && s.result) {
        const order = 'sideOrder' in s.result ? s.result.sideOrder : undefined
        workspaceLayout.setPanel(s.result.panel, s.result.placement, order)
      }
    },
    [showHint],
  )

  const start = useCallback(
    (panel: WorkspacePanelId, e: ReactMouseEvent<HTMLElement>) => {
      end(false)
      const el = e.currentTarget.closest<HTMLElement>('.floating')
      const bounds = workspaceRect(overlaysRef.current)
      if (!el || !bounds) return
      const origin = el.getBoundingClientRect()
      const pointer = { x: e.clientX, y: e.clientY }
      const attr = el.getAttribute('aria-orientation')
      const events = new AbortController()
      const s: Session = {
        panel,
        el,
        start: pointer,
        bounds,
        origin,
        offset: { x: pointer.x - origin.left, y: pointer.y - origin.top },
        sibling: measureSibling(overlaysRef.current, panel),
        orientation: attr === 'horizontal' || attr === 'vertical' ? attr : undefined,
        dragging: false,
        result: null,
        state: null,
        stop: () => events.abort(),
      }
      session.current = s

      const onMove = (ev: MouseEvent) => {
        if (session.current !== s) return
        if (!(ev.buttons & 1)) {
          end(false) // the button was let go outside the window
          return
        }
        const at = { x: ev.clientX, y: ev.clientY }
        if (!s.dragging && Math.hypot(at.x - s.start.x, at.y - s.start.y) < PANEL_DRAG_THRESHOLD) return
        const { bounds: b } = s
        const size = { width: s.origin.width, height: s.origin.height }
        const result = resolveDrop(panel, at, b, s.offset, size, s.orientation, s.sibling)
        // The panel itself glides 1:1 with the pointer on the GPU compositor, kept inside the workspace.
        const pos = clampFloatPosition(at.x - b.left - s.offset.x, at.y - b.top - s.offset.y, size.width, size.height, b)
        const dx = b.left + pos.x - s.origin.left
        const dy = b.top + pos.y - s.origin.top
        s.el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
        s.result = result
        s.state = { panel, hint: result.hint, ghostRect: { ...pos, ...size }, pointer: at }
        showHint(result.hint)
        if (!s.dragging) {
          s.dragging = true
          s.el.dataset.dragging = 'true'
          setActive(s.state)
        }
      }
      const onUp = (ev: MouseEvent) => {
        if (session.current !== s || ev.button !== 0) return
        end(true)
      }
      const onKey = (ev: KeyboardEvent) => {
        if (session.current !== s || ev.key !== 'Escape') return
        ev.preventDefault()
        ev.stopPropagation()
        end(false)
      }
      const onContextMenu = (ev: MouseEvent) => {
        if (s.dragging) ev.preventDefault()
      }
      const capture = { capture: true, signal: events.signal }
      window.addEventListener('mousemove', onMove, capture)
      window.addEventListener('mouseup', onUp, capture)
      window.addEventListener('keydown', onKey, capture)
      window.addEventListener('contextmenu', onContextMenu, capture)
      window.addEventListener('blur', () => end(false), { signal: events.signal })
    },
    [end, overlaysRef, showHint],
  )

  useEffect(() => () => end(false), [end])

  /** A grip for one panel, ready to place in its head or bar. */
  const handle = useCallback(
    (panel: WorkspacePanelId, label: string, dots: 'wide' | 'tall' = 'wide') => <DragHandle label={label} dots={dots} onStart={(e) => start(panel, e)} />,
    [start],
  )

  /** Start dragging from anywhere on a panel's header bar (skipping action buttons like the dock toggle). */
  const headerDrag = useCallback(
    (panel: WorkspacePanelId) => (e: ReactMouseEvent<HTMLElement>) => {
      if (e.button !== 0) return
      const target = e.target as HTMLElement
      if (target.closest('.panel-dock-btn, .panel-drag-handle')) return
      e.preventDefault()
      start(panel, e)
    },
    [start],
  )

  const preview = <div ref={previewRef} className="dock-drop-preview" aria-hidden="true" hidden style={{ position: 'absolute', pointerEvents: 'none' }} />

  return { active, start, handle, headerDrag, preview, cancel: useCallback(() => end(false), [end]) }
}

/** The workspace's size, kept current as the window changes. */
export function useWorkspaceSize(rootRef: RefObject<HTMLElement | null>): { width: number; height: number } | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = () => {
      const { width, height } = el.getBoundingClientRect()
      setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [rootRef])
  return size
}

/**
 * A panel let go away from every zone. Drawn where it was left, and moved back inside when the
 * window shrinks; the stored place is kept, so it returns there when the window grows again.
 */
export function FloatPanel({ panel, x, y, workspace, children }: { panel: WorkspacePanelId; x: number; y: number; workspace: { width: number; height: number } | null; children: ReactNode }) {
  const wrapper = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = wrapper.current?.firstElementChild
    if (!el) return
    const measure = () => {
      const { width, height } = el.getBoundingClientRect()
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const at = workspace ? clampFloatPosition(x, y, size.width, size.height, workspace) : { x, y }
  return (
    <div ref={wrapper} className="float-panel" data-float-panel={panel} style={{ position: 'absolute', left: at.x, top: at.y }}>
      {children}
    </div>
  )
}
