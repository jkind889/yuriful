import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { renderCardBody, type CardSource } from '../editor/sceneLayer.ts'
import type { TextRecord } from '../model/types.ts'
import { CloseIcon, ImageIcon, VideoIcon } from '../ui/icons.tsx'
import { loadDetails, type ImageDetailsData } from '../ui/ImageDetails.tsx'
import type { PhoneCard, PhonePicture, PhoneText } from './contract.ts'
import {
  clampView,
  doubleTapView,
  FITTED_VIEW,
  fittedSize,
  isFitted,
  panView,
  pinchView,
  type PictureView,
  type Point,
  type Size,
} from './pictureView.ts'
import { Sheet } from './Sheet.tsx'
import './cards.css'

const READING_FONT_SIZE = 17
const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_DIST = 36
const SWIPE_SLOP = 10
const SWIPE_COMMIT_PX = 56
const SWIPE_FLICK_PX = 24
const SWIPE_FLICK_VELOCITY = 0.35
const VIDEO_CONTROLS_BAND_PX = 64

export interface CardViewProps {
  /** The cards of one frame, or the loose cards, in reading order. */
  cards: readonly PhoneCard[]
  /** The id of the card that is open. */
  current: string
  /** The folder's key, sent with the request for picture details. */
  vault?: string
  pictureUrl: (card: PhonePicture) => string | null
  onChange: (id: string) => void
  onClose: () => void
}

/** True only for well-formed http or https web addresses. */
function isSafeWebUrl(value: string): boolean {
  const trimmed = value.trim()
  if (!/^https?:\/\//i.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function PrevIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M15 6l-6 6 6 6" />
    </svg>
  )
}

function NextIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M9 6l6 6-6 6" />
    </svg>
  )
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/** True when `target` sits inside a horizontally scrollable `<pre>` block that should own sideways drags. */
function insideScrollableCode(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const pre = target.closest('pre')
  return pre !== null && pre.scrollWidth > pre.clientWidth + 1
}

/** Prepares the static prose DOM produced by `renderCardBody` for phone reading. */
function renderReadingText(el: HTMLElement, record: TextRecord) {
  const readingRec: CardSource = {
    text: record.text,
    font: record.font,
    align: record.align,
    spans: record.spans,
    headings: record.headings,
    blocks: record.blocks,
    fontSize: READING_FONT_SIZE,
    width: 0,
  }
  renderCardBody(el, readingRec, [])

  // Sheet owns readable colours, natural scroll height, and line rhythm.
  el.classList.remove('is-drawn', 'is-fixed')
  el.style.color = ''
  el.style.backgroundColor = ''
  el.style.height = ''
  el.style.minHeight = ''
  el.style.fontSize = ''

  // Web links open safely in a new tab.
  for (const link of Array.from(el.querySelectorAll<HTMLAnchorElement>('a.yp-weblink'))) {
    const href = (link.getAttribute('href') ?? '').trim()
    if (isSafeWebUrl(href)) {
      link.setAttribute('href', href)
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener noreferrer')
    } else {
      link.replaceWith(...Array.from(link.childNodes))
    }
  }

  // Frame links become plain words on the phone view.
  for (const frameLink of Array.from(el.querySelectorAll<HTMLElement>('.yp-link, [data-link]'))) {
    frameLink.replaceWith(...Array.from(frameLink.childNodes))
  }

  // Checklist boxes show their tick state without being interactive.
  for (const task of Array.from(el.querySelectorAll<HTMLElement>('li.yp-task'))) {
    const check = task.querySelector<HTMLElement>(':scope > .yp-check')
    if (!check) continue
    check.removeAttribute('contenteditable')
    check.setAttribute('role', 'img')
    check.setAttribute('aria-label', task.getAttribute('data-checked') === 'true' ? 'Checked' : 'Unchecked')
  }
}

interface TextCardProps {
  card: PhoneText
  index: number
  total: number
  onPrev: () => void
  onNext: () => void
  onClose: () => void
}

function TextCard({ card, index, total, onPrev, onNext, onClose }: TextCardProps) {
  const proseRef = useRef<HTMLDivElement>(null)
  const swipeRef = useRef<{ id: number; startX: number; startY: number; startTime: number; axis: 'none' | 'x' | 'y' } | null>(null)
  const hasPrev = index > 0
  const hasNext = index < total - 1

  useLayoutEffect(() => {
    const el = proseRef.current
    if (!el) return
    renderReadingText(el, card.record)
    const scrollParent = el.closest('.phone-sheet-body')
    if (scrollParent) scrollParent.scrollTop = 0
  }, [card.id, card.record])

  const label = card.record.text.trim().split('\n', 1)[0]?.slice(0, 60) || (card.record.noteFile ? 'Note' : 'Text')

  return (
    <Sheet label={label} onClose={onClose}>
      <div
        className="phone-text-sheet"
        data-text-swipe=""
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' && hasPrev) {
            e.preventDefault()
            onPrev()
          } else if (e.key === 'ArrowRight' && hasNext) {
            e.preventDefault()
            onNext()
          }
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || total <= 1) return
          if (insideScrollableCode(e.target)) return
          swipeRef.current = {
            id: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startTime: e.timeStamp || Date.now(),
            axis: 'none',
          }
        }}
        onPointerMove={(e) => {
          const s = swipeRef.current
          if (!s || s.id !== e.pointerId) return
          const dx = e.clientX - s.startX
          const dy = e.clientY - s.startY
          if (s.axis === 'none') {
            if (Math.hypot(dx, dy) < SWIPE_SLOP) return
            s.axis = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'x' : 'y'
          }
        }}
        onPointerUp={(e) => {
          const s = swipeRef.current
          swipeRef.current = null
          if (!s || s.id !== e.pointerId || s.axis !== 'x') return
          const dx = e.clientX - s.startX
          const dt = Math.max(1, (e.timeStamp || Date.now()) - s.startTime)
          const velocity = Math.abs(dx) / dt
          const triggered = Math.abs(dx) >= SWIPE_COMMIT_PX || (Math.abs(dx) >= SWIPE_FLICK_PX && velocity >= SWIPE_FLICK_VELOCITY)
          if (!triggered) return
          if (dx > 0 && hasPrev) onPrev()
          else if (dx < 0 && hasNext) onNext()
        }}
        onPointerCancel={() => {
          swipeRef.current = null
        }}
      >
        {total > 1 && (
          <div className="phone-text-nav">
            <button type="button" className="phone-card-icon-btn" aria-label="Previous item" disabled={!hasPrev} onClick={onPrev}>
              <PrevIcon />
            </button>
            <span className="phone-card-pos" aria-live="polite">
              {index + 1} of {total}
            </span>
            <button type="button" className="phone-card-icon-btn" aria-label="Next item" disabled={!hasNext} onClick={onNext}>
              <NextIcon />
            </button>
          </div>
        )}
        <div ref={proseRef} className="phone-text-prose yuriful-prose" />
      </div>
    </Sheet>
  )
}

interface PictureCardProps {
  card: PhonePicture
  index: number
  total: number
  vault?: string
  url: string | null
  onPrev: () => void
  onNext: () => void
  onClose: () => void
}

function PictureCard({ card, index, total, vault, url, onPrev, onNext, onClose }: PictureCardProps) {
  const overlayRef = useRef<HTMLElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)

  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 })
  const [naturalState, setNaturalState] = useState<{ cardId: string; size: Size }>({ cardId: card.id, size: { width: 0, height: 0 } })
  const [viewState, setViewState] = useState<{ cardId: string; view: PictureView }>({ cardId: card.id, view: FITTED_VIEW })
  const [dragOffset, setDragOffset] = useState<{ cardId: string; x: number }>({ cardId: card.id, x: 0 })
  const [detailsState, setDetailsState] = useState<{ key: string; data: ImageDetailsData } | null>(null)

  const natural = naturalState.cardId === card.id ? naturalState.size : { width: 0, height: 0 }
  const fitted = fittedSize(natural, stageSize)
  const rawView = viewState.cardId === card.id ? viewState.view : FITTED_VIEW
  const view = clampView(rawView, stageSize, fitted)
  const swipeX = dragOffset.cardId === card.id ? dragOffset.x : 0

  const requestKey = card.kind === 'image' && card.fileName ? `${card.id}\n${card.assetId}\n${vault ?? ''}` : null
  const details = requestKey !== null && detailsState?.key === requestKey ? detailsState.data : null

  const hasPrev = index > 0
  const hasNext = index < total - 1

  // Keep latest geometry & view in refs for pointer handlers without stale closures.
  const viewRef = useRef(view)
  const stageSizeRef = useRef(stageSize)
  const fittedRef = useRef(fitted)
  useEffect(() => {
    viewRef.current = view
    stageSizeRef.current = stageSize
    fittedRef.current = fitted
  })

  // Focus dialog on mount and restore focus on unmount (matching Sheet.tsx).
  useEffect(() => {
    const before = document.activeElement
    overlayRef.current?.focus({ preventScroll: true })
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  // Track stage size across resizes and orientation changes, and pick up cached images.
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      setStageSize((prev) => (prev.width === rect.width && prev.height === rect.height ? prev : { width: rect.width, height: rect.height }))
      const img = imgRef.current
      if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
        setNaturalState((prev) =>
          prev.cardId === card.id && prev.size.width === img.naturalWidth && prev.size.height === img.naturalHeight
            ? prev
            : { cardId: card.id, size: { width: img.naturalWidth, height: img.naturalHeight } },
        )
      }
    }
    const observer = new ResizeObserver(update)
    observer.observe(el)
    const raf = requestAnimationFrame(update)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [card.id])

  // Prevent iOS Safari native pinch-zoom gesture on the image stage.
  useEffect(() => {
    const el = stageRef.current
    if (!el || card.kind !== 'image') return
    const prevent = (e: Event) => e.preventDefault()
    el.addEventListener('gesturestart', prevent, { passive: false })
    el.addEventListener('gesturechange', prevent, { passive: false })
    return () => {
      el.removeEventListener('gesturestart', prevent)
      el.removeEventListener('gesturechange', prevent)
    }
  }, [card.kind])

  // Load companion details for images with a file; ignore stale answers or failures silently.
  useEffect(() => {
    if (card.kind !== 'image' || !card.fileName || !requestKey) return
    let cancelled = false
    const abort = new AbortController()
    loadDetails(card.assetId, vault, fetch, abort.signal).then(
      (data) => {
        if (!cancelled && !abort.signal.aborted) setDetailsState({ key: requestKey, data })
      },
      () => {
        // Missing companion or failed request shows nothing extra, never an error.
      },
    )
    return () => {
      cancelled = true
      abort.abort()
    }
  }, [card.kind, card.fileName, card.assetId, vault, requestKey])

  // Pointer gesture tracking for image pinch/pan/double-tap and fitted sideways swipe.
  const pointersRef = useRef<Map<number, Point>>(new Map())
  const gestureRef = useRef<{
    multi: boolean
    moved: boolean
    startPoint: Point
    startTime: number
    swipeAxis: 'none' | 'x' | 'y'
  }>({ multi: false, moved: false, startPoint: { x: 0, y: 0 }, startTime: 0, swipeAxis: 'none' })
  const lastTapRef = useRef<{ time: number; point: Point } | null>(null)
  const videoSwipeRef = useRef<{ id: number; startX: number; startY: number; startTime: number } | null>(null)

  // Clear in-flight gesture tracking whenever the open card changes.
  useEffect(() => {
    pointersRef.current.clear()
    lastTapRef.current = null
    videoSwipeRef.current = null
  }, [card.id])

  const stagePoint = (e: React.PointerEvent): Point => {
    const rect = stageRef.current?.getBoundingClientRect()
    return { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) }
  }

  const updateView = (next: PictureView) => {
    viewRef.current = next
    setViewState({ cardId: card.id, view: next })
  }

  const handleImagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (card.kind !== 'image' || !url) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const pt = stagePoint(e)
    pointersRef.current.set(e.pointerId, pt)
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // Synthetic events in jsdom may not support pointer capture.
    }
    if (pointersRef.current.size === 1) {
      gestureRef.current = {
        multi: false,
        moved: false,
        startPoint: pt,
        startTime: e.timeStamp || Date.now(),
        swipeAxis: 'none',
      }
      setDragOffset({ cardId: card.id, x: 0 })
    } else {
      gestureRef.current.multi = true
      gestureRef.current.moved = true
      gestureRef.current.swipeAxis = 'none'
      setDragOffset({ cardId: card.id, x: 0 })
    }
  }

  const handleImagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (card.kind !== 'image' || !url) return
    const prev = pointersRef.current.get(e.pointerId)
    if (!prev) return
    const pt = stagePoint(e)

    if (pointersRef.current.size >= 2) {
      const entries = [...pointersRef.current.entries()]
      const firstId = entries[0]![0]
      const secondId = entries[1]![0]
      const prevA = entries[0]![1]
      const prevB = entries[1]![1]
      pointersRef.current.set(e.pointerId, pt)
      if (e.pointerId !== firstId && e.pointerId !== secondId) return
      const nextA = e.pointerId === firstId ? pt : prevA
      const nextB = e.pointerId === secondId ? pt : prevB
      const prevDist = distance(prevA, prevB)
      const nextDist = distance(nextA, nextB)
      if (prevDist > 0) {
        const next = pinchView(
          viewRef.current,
          stageSizeRef.current,
          fittedRef.current,
          midpoint(prevA, prevB),
          midpoint(nextA, nextB),
          nextDist / prevDist,
        )
        updateView(next)
      }
      return
    }

    pointersRef.current.set(e.pointerId, pt)
    const g = gestureRef.current
    const totalDx = pt.x - g.startPoint.x
    const totalDy = pt.y - g.startPoint.y
    if (Math.hypot(totalDx, totalDy) >= SWIPE_SLOP) g.moved = true

    if (!isFitted(viewRef.current)) {
      const next = panView(viewRef.current, stageSizeRef.current, fittedRef.current, pt.x - prev.x, pt.y - prev.y)
      updateView(next)
      return
    }

    if (g.multi || total <= 1) return
    if (g.swipeAxis === 'none' && Math.hypot(totalDx, totalDy) >= SWIPE_SLOP) {
      g.swipeAxis = Math.abs(totalDx) > Math.abs(totalDy) * 1.2 ? 'x' : 'y'
    }
    if (g.swipeAxis === 'x') {
      const atEdge = (totalDx > 0 && !hasPrev) || (totalDx < 0 && !hasNext)
      setDragOffset({ cardId: card.id, x: atEdge ? totalDx * 0.2 : totalDx })
    }
  }

  const handleImagePointerEnd = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (card.kind !== 'image' || !url) return
    const existed = pointersRef.current.delete(e.pointerId)
    if (!existed) return
    const pt = stagePoint(e)

    if (pointersRef.current.size > 0) {
      // One finger lifted from a pinch: continue panning smoothly with the remaining finger.
      const remaining = [...pointersRef.current.values()][0]!
      gestureRef.current.startPoint = remaining
      return
    }

    const g = gestureRef.current
    setDragOffset({ cardId: card.id, x: 0 })
    if (cancelled) return

    if (!g.multi && g.swipeAxis === 'x' && isFitted(viewRef.current) && total > 1) {
      const dx = pt.x - g.startPoint.x
      const dt = Math.max(1, (e.timeStamp || Date.now()) - g.startTime)
      const velocity = Math.abs(dx) / dt
      const triggered = Math.abs(dx) >= SWIPE_COMMIT_PX || (Math.abs(dx) >= SWIPE_FLICK_PX && velocity >= SWIPE_FLICK_VELOCITY)
      if (triggered) {
        if (dx > 0 && hasPrev) onPrev()
        else if (dx < 0 && hasNext) onNext()
      }
      return
    }

    if (!g.multi && !g.moved) {
      const now = e.timeStamp || Date.now()
      const last = lastTapRef.current
      if (last && now - last.time <= DOUBLE_TAP_MS && distance(last.point, pt) <= DOUBLE_TAP_DIST) {
        lastTapRef.current = null
        updateView(doubleTapView(viewRef.current, stageSizeRef.current, fittedRef.current, pt))
      } else {
        lastTapRef.current = { time: now, point: pt }
      }
    }
  }

  // Passive sideways swipe for video cards and null-URL placeholders, avoiding native video controls.
  const handlePassivePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((card.kind === 'image' && url) || !e.isPrimary || e.button !== 0 || total <= 1) return
    const videoEl = videoRef.current
    if (videoEl && e.target === videoEl) {
      const rect = videoEl.getBoundingClientRect()
      if (rect.height > 0 && rect.bottom - e.clientY <= VIDEO_CONTROLS_BAND_PX) return
    }
    videoSwipeRef.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTime: e.timeStamp || Date.now(),
    }
  }

  const handlePassivePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = videoSwipeRef.current
    videoSwipeRef.current = null
    if (!s || s.id !== e.pointerId) return
    const dx = e.clientX - s.startX
    const dy = e.clientY - s.startY
    if (Math.abs(dx) < SWIPE_COMMIT_PX || Math.abs(dx) < Math.abs(dy) * 1.4) return
    if (dx > 0 && hasPrev) onPrev()
    else if (dx < 0 && hasNext) onNext()
  }

  const caption = card.caption?.trim() || ''
  const owner = details?.owner.trim() || ''
  const agent = details?.agent.trim() || ''
  const source = details?.source.trim() || ''
  const hasDetails = Boolean(caption || owner || agent || source)

  const pictureTransform =
    swipeX !== 0
      ? `translate3d(${swipeX}px, 0px, 0)`
      : view.scale !== 1 || view.x !== 0 || view.y !== 0
        ? `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`
        : undefined

  const dialogLabel = card.alt || caption || (card.kind === 'video' ? 'Video' : 'Image')

  return (
    <section
      ref={overlayRef}
      className="phone-card-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={dialogLabel}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
        } else if (e.key === 'ArrowLeft' && hasPrev && e.target !== videoRef.current && isFitted(view)) {
          e.preventDefault()
          onPrev()
        } else if (e.key === 'ArrowRight' && hasNext && e.target !== videoRef.current && isFitted(view)) {
          e.preventDefault()
          onNext()
        }
      }}
    >
      <div className="phone-card-bar">
        {total > 1 && (
          <div className="phone-card-nav">
            <button type="button" className="phone-card-icon-btn" aria-label="Previous item" disabled={!hasPrev} onClick={onPrev}>
              <PrevIcon />
            </button>
            <span className="phone-card-pos" aria-live="polite">
              {index + 1} of {total}
            </span>
            <button type="button" className="phone-card-icon-btn" aria-label="Next item" disabled={!hasNext} onClick={onNext}>
              <NextIcon />
            </button>
          </div>
        )}
        <button type="button" className="phone-card-icon-btn phone-card-close" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <div
        ref={stageRef}
        className={`phone-card-stage ${card.kind === 'video' ? 'is-video' : 'is-image'}`}
        data-card-stage=""
        onPointerDown={card.kind === 'image' && url ? handleImagePointerDown : handlePassivePointerDown}
        onPointerMove={card.kind === 'image' && url ? handleImagePointerMove : undefined}
        onPointerUp={card.kind === 'image' && url ? (e) => handleImagePointerEnd(e, false) : handlePassivePointerUp}
        onPointerCancel={
          card.kind === 'image' && url
            ? (e) => handleImagePointerEnd(e, true)
            : () => {
                videoSwipeRef.current = null
              }
        }
      >
        {url === null ? (
          <div className="phone-card-placeholder" role="status">
            {card.kind === 'video' ? <VideoIcon /> : <ImageIcon />}
            <span>{card.kind === 'video' ? 'Video unavailable' : 'Image unavailable'}</span>
          </div>
        ) : card.kind === 'video' ? (
          <video ref={videoRef} className="phone-card-video" src={url} controls playsInline preload="metadata" aria-label={card.alt || caption || 'Video'} />
        ) : (
          <img
            ref={imgRef}
            className="phone-card-picture"
            src={url}
            alt={card.alt}
            draggable={false}
            style={{
              width: fitted.width > 0 ? `${fitted.width}px` : undefined,
              height: fitted.height > 0 ? `${fitted.height}px` : undefined,
              transform: pictureTransform,
            }}
            onLoad={(e) => {
              const img = e.currentTarget
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setNaturalState({ cardId: card.id, size: { width: img.naturalWidth, height: img.naturalHeight } })
              }
            }}
          />
        )}
      </div>

      {hasDetails && (
        <div className="phone-card-details" data-card-details="">
          <div className="phone-card-details-inner">
            {caption && <p className="phone-card-caption">{caption}</p>}
            {owner && <p className="phone-card-owner">{owner}</p>}
            {agent && (
              <div className="phone-card-meta-group">
                <span className="phone-card-meta-label">Agent description</span>
                <p className="phone-card-notes">{agent}</p>
              </div>
            )}
            {source && (
              <div className="phone-card-meta-group">
                <span className="phone-card-meta-label">Source</span>
                <p className="phone-card-source">
                  {isSafeWebUrl(source) ? (
                    <a href={source} target="_blank" rel="noopener noreferrer">
                      {source}
                    </a>
                  ) : (
                    source
                  )}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

export function CardView({ cards, current, vault, pictureUrl, onChange, onClose }: CardViewProps) {
  const index = cards.findIndex((c) => c.id === current)
  if (index < 0) return null
  const card = cards[index]!
  const goPrev = () => {
    if (index > 0) onChange(cards[index - 1]!.id)
  }
  const goNext = () => {
    if (index < cards.length - 1) onChange(cards[index + 1]!.id)
  }

  if (card.kind === 'text') {
    return <TextCard card={card} index={index} total={cards.length} onPrev={goPrev} onNext={goNext} onClose={onClose} />
  }

  return (
    <PictureCard
      card={card}
      index={index}
      total={cards.length}
      vault={vault}
      url={pictureUrl(card)}
      onPrev={goPrev}
      onNext={goNext}
      onClose={onClose}
    />
  )
}
