import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import type { CardAction, RequestCard, RequestTarget } from '../model/requests.ts'
import { boundsOfTargets, edgeToward, requestRegion } from '../model/requests.ts'
import type { Point, Rect } from '../model/viewport.ts'
import { pinAnchor } from '../model/imagePins.ts'
import { VAULT_HEADER } from '../persistence/vaultApi.ts'
import type { Editor } from '../editor/Editor.ts'

export interface RequestBoard {
  file: string
  id: string
  vault?: string
  revision: number
  openProposal(): void
  versions: { ids: string[]; selection: string[] } | null
  openVersions(ids: string[]): void
  closeVersions(): void
}

type View = ReturnType<Editor['annotationView']>

export function targetBox(target: RequestTarget, view: View): Rect | null {
  if (target.region) {
    const image = view.images.get(target.ids[0]!)
    if (!image) return null
    const { x, y } = pinAnchor(image, requestRegion(target, image)!)
    return { left: x, top: y, right: x, bottom: y }
  }
  const ids = new Set(target.ids)
  return boundsOfTargets(view.items.filter(item => ids.has(item.id)).map(item => item.box))
}

export function useRequests(board: RequestBoard | null) {
  const [cards, setCards] = useState<RequestCard[]>([])
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  const file = board?.file, id = board?.id, vault = board?.vault
  const request = useCallback(async (action?: CardAction) => {
    if (!file || !id) throw Error('Save this board before asking an agent.')
    const res = await fetch('/api/boards/' + encodeURIComponent(file) + '/requests?id=' + encodeURIComponent(id), {
      method: action ? 'POST' : 'GET', cache: 'no-store',
      headers: { ...(vault && { [VAULT_HEADER]: vault }), ...(action && { 'Content-Type': 'application/json' }) },
      ...(action && { body: JSON.stringify(action) }),
    })
    const result = await res.json()
    if (!res.ok || !result.ok) throw Error(result.detail ?? 'Could not reach this board.')
    return result.cards as RequestCard[]
  }, [file, id, vault])

  useEffect(() => {
    if (!id) return
    let closed = false
    void request().then(rows => { if (!closed) setCards(rows) }, () => {
      if (!closed) setError('Could not load requests.')
    })
    return () => { closed = true }
  }, [request, id, board?.revision, revision])

  const save = async (action: CardAction) => {
    try {
      await request(action)
      setError('')
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the request.')
      return false
    } finally {
      refresh(n => n + 1)
    }
  }
  return { cards, error, save, retry: () => { setError(''); refresh(n => n + 1) } }
}

const when = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Opens the panel at one proposal. */
function goToProposal(open: () => void, id: string) {
  open()
  requestAnimationFrame(() => {
    const panel = document.querySelector<HTMLElement>('section.proposal[data-proposal="' + CSS.escape(id) + '"]')
    panel?.scrollIntoView({ block: 'nearest' })
    panel?.querySelector('button')?.focus({ preventScroll: true })
  })
}

export function Conversation({ card, view, save, disabled, openProposal, openVersions, pending, linked }: {
  card: RequestCard
  view: View
  save: (action: CardAction) => Promise<boolean>
  disabled: boolean
  openProposal(): void
  openVersions(ids: string[]): void
  pending: boolean
  /** The waiting proposals made for an open request, or the one an open question is about. */
  linked: string[]
}) {
  const { id, version, target, question, answer } = card
  const { zoom, panX, panY } = view.vp
  const [height, setHeight] = useState(100)
  const [drag, setDrag] = useState<{ start: Point; pos: Point; version: number } | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const ref = useRef<HTMLElement>(null)
  const blocked = disabled || saving
  const dragging = drag !== null
  useLayoutEffect(() => {
    const el = ref.current!
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!dragging) return
    const cancel = () => setDrag(null)
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); cancel() } }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
    }
  }, [dragging])
  const commit = async (action: CardAction) => {
    setSaving(true)
    await save(action)
    setSaving(false)
    setDrag(null)
    setConfirm(false)
  }
  const position = (e: PointerEvent) => ({
    x: card.x + (e.clientX - drag!.start.x) / zoom, y: card.y + (e.clientY - drag!.start.y) / zoom,
  })
  const at = drag?.pos ?? card
  const left = at.x * zoom + panX, top = at.y * zoom + panY
  const scale = Math.min(1.5, Math.max(.45, zoom))
  const width = 240 * scale, h = height * scale
  const t = targetBox(target, view)
  const box = t && { left: t.left * zoom + panX, top: t.top * zoom + panY, right: t.right * zoom + panX, bottom: t.bottom * zoom + panY }
  const end = box && edgeToward(box, { x: left + width / 2, y: top + h / 2 })
  const start = end && edgeToward({ left, top, right: left + width, bottom: top + h }, end)
  return <>
    {start && end && <svg aria-hidden="true" className="request-line">
      <line x1={start.x} y1={start.y} x2={end.x} y2={end.y} />
      <circle cx={end.x} cy={end.y} r={target.region ? 5 : 3} />
    </svg>}
    <article data-clipboard="selection" ref={ref} data-request={id} aria-label={question ? 'Agent question' : 'Agent request'}
      className="request-card" style={{ left, top, transform: 'scale(' + scale + ')' }}
      onKeyDown={e => { if (e.key === 'Escape') setConfirm(false); e.stopPropagation() }}>
      <div className="request-top">
        <button type="button" className="request-grip" aria-label="Move request" disabled={blocked}
          onPointerDown={e => {
            if (e.button !== 0 || !e.isPrimary) return
            e.currentTarget.setPointerCapture(e.pointerId)
            setDrag({ start: { x: e.clientX, y: e.clientY }, pos: card, version })
          }}
          onPointerMove={e => { if (drag && e.currentTarget.hasPointerCapture(e.pointerId)) setDrag({ ...drag, pos: position(e) }) }}
          onLostPointerCapture={() => setDrag(null)}
          onPointerUp={e => {
            if (!drag || blocked || e.button !== 0) return
            const pos = position(e)
            setDrag(null)
            if (pos.x !== card.x || pos.y !== card.y) void commit({ action: 'move', id, version: drag.version, ...pos })
          }}
          onKeyDown={e => {
            const d = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] }[e.key]
            if (d) { e.preventDefault(); void commit({ action:'move', id, version, x: card.x + d[0]! * 12, y: card.y + d[1]! * 12 }) }
          }}>
          <span aria-hidden="true">⠿</span> {question ? (question.model ?? question.agent) : answer ? 'Answered' : card.claimed ? 'Claimed by ' + card.claimed : 'Open request'}
        </button>
        <button type="button" className="text-btn" disabled={blocked} aria-label="Delete request" onClick={() => setConfirm(true)}>×</button>
      </div>
      <div className="request-body">
        {!box && <small>Target removed</small>}
        <p>{card.words}</p>
        {question && (question.reply ? <p className="request-response">You chose {question.reply}</p> :
          <div className="request-options">{question.choices.map(choice => <button type="button" key={choice} disabled={blocked}
            onClick={() => void commit({action:'choose', id, version, choice})}>{choice}</button>)}</div>)}
        {answer && <div className="request-response">
          <small>{answer.model ?? answer.agent} · <time dateTime={new Date(answer.at).toISOString()}>{when(answer.at)}</time></small>
          <p>{answer.words}</p>
          {answer.arrangements && (pending
            ? <button className="text-btn" onClick={() => openVersions(answer.arrangements!)}>Compare arrangements</button>
            : <small>Three arrangements proposed</small>)}
          {answer.proposal && (pending
            ? <button className="text-btn" onClick={() => goToProposal(openProposal, answer.proposal!)}>View proposal</button>
            : <small>Proposal closed</small>)}
        </div>}
        {linked.length > 0 && <button className="text-btn request-linked"
          onClick={() => linked.length > 1 ? openVersions(linked) : goToProposal(openProposal, linked[0]!)}>
          {linked.length > 1 ? 'View ' + linked.length + ' proposals' : 'View proposal'}
        </button>}
        {confirm && <div className="request-options">
          <button disabled={blocked} onClick={() => setConfirm(false)}>Cancel</button>
          <button disabled={blocked} onClick={() => void commit({action:'delete', id, version})}>Delete conversation</button>
        </div>}
      </div>
    </article>
  </>
}
