import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import type { Editor, LayerItem } from '../editor/Editor.ts'
import { isPanHoldKey, resolveShortcut } from '../input/shortcuts.ts'
import type { LayerDropSide } from '../model/layers.ts'
import type { Point } from '../model/viewport.ts'
import { ChevronIcon, FrameIcon, ImageIcon, LockIcon, PlayIcon, TextIcon, UnlockIcon, VideoIcon } from './icons.tsx'

const kindName = { image: 'Image', video: 'Video', text: 'Text', frame: 'Frame' } as const

const NO_PICTURES: ReadonlyMap<string, string> = new Map()

/**
 * A row's thumbnail: an image shows its own picture (over a transparency mat), a text a type
 * tile, a frame a frame tile. Until its picture has decoded, an image row shows the image icon.
 * The compact themes keep the text icon; the studio themes show a `T` tile in its place.
 */
function LayerThumb({ kind, src }: { kind: LayerItem['kind']; src: string | undefined }) {
  if (kind === 'video' && !src) {
    return (
      <span className="layer-icon layer-thumb layer-thumb-video" data-testid="layer-video-badge" aria-label={kindName.video} role="img">
        <VideoIcon />
      </span>
    )
  }
  if ((kind === 'image' || kind === 'video') && src) {
    return (
      <span className={`layer-icon layer-thumb layer-thumb-${kind} has-picture`} aria-label={kindName[kind]} role="img">
        <img src={src} alt="" draggable={false} decoding="async" />
        {kind === 'video' && (
          <span className="layer-thumb-play" data-testid="layer-video-badge" aria-hidden="true"><PlayIcon /></span>
        )}
      </span>
    )
  }
  // The studio themes draw a text's `T` in CSS, so that the row's text stays its label alone.
  return (
    <span className={`layer-icon layer-thumb layer-thumb-${kind}`} aria-label={kindName[kind]} role="img">
      {kind === 'frame' ? <FrameIcon /> : kind === 'text' ? <TextIcon /> : <ImageIcon />}
    </span>
  )
}

const DRAG_THRESHOLD = 5

interface RowPress {
  sourceId: string
  start: Point
  last: Point
  dragging: boolean
  drop: Drop | null
}

interface Drop {
  targetId: string
  side: LayerDropSide
}

/**
 * A field in the chrome that keeps keystrokes for itself (the font size, a frame name, the
 * board title). The edited text (inside the canvas host) is not one: leaving a text edit is the
 * editor's job.
 */
function focusedChromeField(): HTMLElement | null {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || el.closest('.canvas-host')) return null
  return el.matches('input, textarea, select') || el.isContentEditable ? el : null
}

/**
 * What a primary mouse press on a row or padlock lets go of, without taking focus itself: a
 * focused chrome field (its blur commits what was typed), or a row or padlock of this list that
 * still holds focus from the keyboard (otherwise Space, meant to pan, would act on that row).
 */
function focusToRelease(): HTMLElement | null {
  const field = focusedChromeField()
  if (field) return field
  const el = document.activeElement
  return el instanceof HTMLElement && el.closest('.layers-list') ? el : null
}

/**
 * Everything on the board in stacking order, front-most first, with frames at the bottom
 * (they always sit behind content). Clicking a row selects that object, even one that is
 * completely covered; Ctrl/Cmd- or Shift-click adds it to or removes it from the selection.
 * Each row's padlock locks or unlocks its item without selecting it; a locked item can be
 * selected only here, and only on its own.
 */
export const LayerPanel = memo(function LayerPanel({
  editor,
  layers,
  readOnly,
  open,
  onToggleOpen,
  dragHandle,
  dockAction,
  onHeaderDragStart,
}: {
  editor: Editor
  layers: readonly LayerItem[]
  readOnly: boolean
  /** Kept by the parent, so that it survives the list becoming empty and the panel unmounting. */
  open: boolean
  onToggleOpen: () => void
  /** A grip for moving the panel, shown before the title. */
  dragHandle?: ReactNode
  /** A control that docks or floats the panel, shown after the title: beside the header button, never inside it. */
  dockAction?: ReactNode
  /** Drag anywhere on the header bar to float, dock or swap with the inspector. */
  onHeaderDragStart?: (e: ReactMouseEvent<HTMLElement>) => void
}) {
  const listId = useId()
  const listRef = useRef<HTMLUListElement>(null)
  const press = useRef<RowPress | null>(null)
  const suppressClick = useRef(false)
  const [preview, setPreview] = useState<{ sourceId: string; drop: Drop | null } | null>(null)
  // Reuse the decoded image and poster URLs until the list changes.
  const pictures = useMemo(() => (
    layers.some((item) => item.kind === 'image' || item.kind === 'video') ? editor.layerPreviewSources() : NO_PICTURES
  ), [editor, layers])

  const endPress = useCallback((cancelled = false) => {
    if (!press.current) return
    suppressClick.current = cancelled || press.current.dragging
    press.current = null
    editor.setLayerPressActive(false)
    setPreview(null)
  }, [editor])

  useEffect(() => {
    function dropAt(sourceId: string, { x, y }: Point): Drop | null {
      const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-layer-id]')
      const targetId = row?.dataset.layerId
      if (!row || targetId === undefined || !listRef.current?.contains(row)) return null
      const box = row.getBoundingClientRect()
      const side = y <= box.top + box.height / 2 ? 'before' : 'after'
      return editor.canMoveLayer(sourceId, targetId, side) ? { targetId, side } : null
    }
    function showPreview(current: RowPress) {
      const { sourceId, last } = current
      const drop = dropAt(sourceId, last)
      current.drop = drop
      setPreview((previous) => {
        if (previous?.sourceId === sourceId && previous.drop?.targetId === drop?.targetId && previous.drop?.side === drop?.side) return previous
        return { sourceId, drop }
      })
    }
    function onMove(e: MouseEvent) {
      const current = press.current
      if (!current) return
      if (!(e.buttons & 1)) {
        endPress(true) // the primary release may have happened outside the window
        return
      }
      const last = { x: e.clientX, y: e.clientY }
      if (!current.dragging && Math.hypot(last.x - current.start.x, last.y - current.start.y) < DRAG_THRESHOLD) return
      current.dragging = true
      current.last = last
      showPreview(current)
    }
    function onUp(e: MouseEvent) {
      const current = press.current
      if (!current || e.button !== 0) return
      const expected = current.drop
      const drop = expected && dropAt(current.sourceId, { x: e.clientX, y: e.clientY })
      endPress()
      // A concurrent edit can shift the rows. Only commit the insertion we previewed.
      if (drop && drop.targetId === expected?.targetId && drop.side === expected.side) {
        editor.moveLayer(current.sourceId, drop.targetId, drop.side)
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      const current = press.current
      if (!current) return
      if (e.key === 'Escape') endPress(true)
      else {
        if (!current.dragging) return
        const { editingText, selection } = editor.getState()
        const ctx = { editingText, textSelected: selection?.kind === 'text', hasSelection: selection !== null }
        const shortcut = resolveShortcut(e, ctx)
        if (shortcut?.startsWith('zoom-') || (!shortcut && !isPanHoldKey(e, ctx))) return
      }
      e.preventDefault()
      e.stopPropagation()
    }
    function onScroll(e: Event) {
      if (e.target === listRef.current && press.current?.dragging) showPreview(press.current)
    }
    function onContextMenu(e: MouseEvent) {
      if (press.current?.dragging) e.preventDefault()
    }
    const cancel = () => endPress(true)
    const unsubscribe = editor.subscribe(() => {
      const current = press.current
      if (!current) return
      const { layers, readOnly } = editor.getState()
      if (readOnly !== null || !layers.some((layer) => layer.id === current.sourceId && !layer.locked)) cancel()
    })
    const events = new AbortController()
    const capture = { capture: true, signal: events.signal }
    window.addEventListener('mousemove', onMove, capture)
    window.addEventListener('mouseup', onUp, capture)
    window.addEventListener('keydown', onKeyDown, capture)
    window.addEventListener('scroll', onScroll, capture)
    window.addEventListener('contextmenu', onContextMenu, capture)
    window.addEventListener('blur', cancel, { signal: events.signal })
    return () => {
      unsubscribe()
      events.abort()
      editor.setLayerPressActive(false)
    }
  }, [editor, endPress])

  const choose = (id: string, toggle: boolean) => {
    if (readOnly) return
    editor.selectLayer(id, { toggle })
  }
  const onClick = (e: ReactMouseEvent<HTMLLIElement>, id: string) => {
    if (e.button !== 0 || (e.detail !== 0 && suppressClick.current)) return
    choose(id, e.ctrlKey || e.metaKey || e.shiftKey)
  }
  const onKey = (e: ReactKeyboardEvent<HTMLLIElement>, id: string) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    e.stopPropagation() // Space here selects; it is not the hold-to-pan key
    if (e.repeat) return // holding the key must not toggle the row back and forth
    choose(id, e.ctrlKey || e.metaKey || e.shiftKey)
  }

  return (
    <section className="floating layers" data-side-panel="layers" aria-label="Layers panel">
      <div className="layers-head-bar" onMouseDown={onHeaderDragStart}>
        {dragHandle}
        <button
          type="button"
          className="layers-header"
          aria-expanded={open}
          aria-controls={listId}
          title={open ? 'Hide the layer list' : 'Show the layer list'}
          onClick={() => {
            endPress(true)
            onToggleOpen()
          }}
        >
          <span className="layers-title">Layers</span>
          <span className="layers-count">{layers.length}</span>
          <span className={`layers-chevron${open ? ' is-open' : ''}`}>
            <ChevronIcon />
          </span>
        </button>
        {dockAction}
      </div>
      {open && (
        <ul ref={listRef} id={listId} className="layers-list" role="listbox" aria-label="Layers" aria-multiselectable="true" aria-disabled={readOnly || undefined}>
          {layers.map((item) => (
            <li
              key={item.id}
              role="option"
              aria-selected={item.selected}
              aria-disabled={readOnly || undefined}
              data-layer-id={item.id}
              data-layer-kind={item.kind}
              data-layer-locked={item.locked || undefined}
              data-dragging={preview?.sourceId === item.id || undefined}
              data-insert={preview?.drop?.targetId === item.id ? preview.drop.side : undefined}
              className={`layer-row${item.selected ? ' is-selected' : ''}${item.locked ? ' is-locked' : ''}`}
              tabIndex={readOnly ? undefined : 0}
              title={item.frameName ? `${item.label} (in ${item.frameName})` : item.label}
              onMouseDown={(e) => {
                // Preventing the press's default (below) would also keep a focused field (font
                // size, frame name, title) focused, and its keys would then act on the newly
                // selected object. Let it go first, as any other click would; its blur commits
                // what was typed. A read-only board's rows do nothing, focus included.
                if (!readOnly && e.button === 0) {
                  focusToRelease()?.blur()
                  endPress()
                  suppressClick.current = false
                  const point = { x: e.clientX, y: e.clientY }
                  press.current = item.locked ? null : { sourceId: item.id, start: point, last: point, dragging: false, drop: null }
                  editor.setLayerPressActive(press.current !== null)
                }
                // A mouse press must not move focus here: Space (hold to pan) and the letter
                // shortcuts would then act on the list instead of the board.
                e.preventDefault()
              }}
              onClick={(e) => onClick(e, item.id)}
              onKeyDown={(e) => onKey(e, item.id)}
            >
              {/* The padlock's column: on the left edge in the studio themes, at the row's end in the compact ones. */}
              <span className="layer-rail">
                <button
                  type="button"
                  className="layer-lock"
                  data-testid="layer-lock"
                  aria-label={item.locked ? 'Unlock' : 'Lock'}
                  aria-pressed={item.locked}
                  title={`${item.locked ? 'Unlock' : 'Lock'} ${item.label}`}
                  disabled={readOnly}
                  onMouseDown={(e) => {
                    // As for the row: let a focused field go (its blur commits it), but do not take
                    // focus, so that Space and the letter shortcuts keep acting on the board.
                    if (!readOnly && e.button === 0) focusToRelease()?.blur()
                    e.preventDefault()
                    e.stopPropagation()
                  }}
                  onClick={(e) => {
                    e.stopPropagation() // locking is not selecting: the row is left alone
                    if (readOnly || e.button !== 0) return
                    editor.toggleLayerLock(item.id)
                  }}
                  onKeyDown={(e) => {
                    // Enter and Space press this button; they must not reach the row, which would select it.
                    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                  }}
                >
                  {item.locked ? <LockIcon /> : <UnlockIcon />}
                </button>
              </span>
              <LayerThumb kind={item.kind} src={pictures.get(item.id)} />
              <span className="layer-meta">
                <span className="layer-label">{item.label}</span>
                {item.frameName !== null && <span className="layer-frame">{item.frameName}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
})
