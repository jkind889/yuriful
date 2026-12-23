import { useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { PointerEvent, Ref } from 'react'
import { canDecideIn, type Editor, type EditorState } from '../editor/Editor.ts'
import { clipTo, pinAnchor, regionFromDrag } from '../model/imagePins.ts'
import { sourceToScene, uncroppedPlacement } from '../model/crop.ts'
import type { ImagePin, ImageRecord, CropRect, Viewport } from '../model/types.ts'
import type { PendingProposal } from '../editor/pendingProposals.ts'
import type { RequestCard, RequestTarget } from '../model/requests.ts'
import { screenToScene, type Point } from '../model/viewport.ts'
import { usePendingProposals } from './ProposalPanel.tsx'
import { Versions } from './Versions.tsx'
import { Conversation, targetBox, useRequests, type RequestBoard } from './RequestCards.tsx'
import './annotations.css'

export type { RequestBoard }
/** The waiting proposals an unanswered card leads to: those made for the request, or the one the question is about. */
export function linkedProposals(card: RequestCard, pending: readonly PendingProposal[]): string[] {
  if (card.answer || card.question?.reply) return []
  const about = card.question?.proposal
  return pending.filter(({ proposal: p }) => card.question
    ? about !== undefined && (p.id === about || !!p.supersedes?.includes(about))
    : p.request === card.id).map(p => p.proposal.id)
}

type Mode = 'pin' | 'area' | 'request'
export interface AnnotationHandle { begin(mode: Mode): void }
interface Draft {
  mode: Mode
  target: RequestTarget
  pinId?: string
  words: string
  asset?: string
}

function corners(image: ImageRecord, r: CropRect, vp: Viewport) {
  const at = image.crop ? uncroppedPlacement(image, image.crop) : image
  return [[0,0],[1,0],[1,1],[0,1]].map(([dx,dy]) => {
    const p = sourceToScene({ x: r.x + dx! * r.width, y: r.y + dy! * r.height }, at)
    return [vp.panX + p.x * vp.zoom, vp.panY + p.y * vp.zoom].join(',')
  }).join(' ')
}

type Marker = { image: ImageRecord; pin: ImagePin; number: number; at: ReturnType<typeof pinAnchor> }

function pinGroups(images: Map<string, ImageRecord>, zoom: number) {
  const groups: Marker[][] = []
  for (const image of images.values()) {
    image.pins?.forEach((pin, i) => {
      const at = pinAnchor(image, pin.region)
      const marker = { image, pin, number: i + 1, at }
      // A crop can put several pins on the very same edge or corner.
      const group = groups.find(([first]) => first && Math.hypot(first.at.x - at.x, first.at.y - at.y) * zoom < 20)
      if (group) group.push(marker)
      else groups.push([marker])
    })
  }
  return groups
}

function PinChoices({ pins, open, close }: { pins: Marker[]; open(pin: Marker): void; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return <dialog ref={ref} className="annotation-editor pin-choices" aria-label="Choose an annotation"
    onKeyDown={e => e.stopPropagation()} onCancel={close}>
    <strong>Choose an annotation</strong>
    {pins.map(m => <button className="secondary-btn" key={m.image.id + ':' + m.pin.id}
      onClick={() => open(m)}>{m.number}. {m.pin.words}</button>)}
    <button className="text-btn" onClick={close}>Cancel</button>
  </dialog>
}

function Composer({ draft, close, save, remove, disabled, ask, error }: {
  draft: Draft; close(): void; save(words: string): Promise<void>; remove?: () => void
  disabled: boolean; ask?: () => void; error: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [words, setWords] = useState(draft.words)
  const [sending, setSending] = useState(false)
  const pin = draft.mode === 'pin'
  const title = pin ? 'Annotation' : 'Ask agent'
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return <dialog ref={ref} className="annotation-editor" aria-label={title} onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!sending) close() }}>
    <form onSubmit={e => {
      e.preventDefault()
      if (disabled || sending || !words.trim()) return
      setSending(true)
      void save(words.trim()).finally(() => setSending(false))
    }}>
      <label>{title}
        <textarea autoFocus value={words} onChange={e => setWords(e.target.value)} maxLength={2000}
          placeholder={pin ? 'What stands out here?' : 'What would you like the agent to do?'} readOnly={disabled || sending}
          onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit() }} />
      </label>
      {error && <p role="alert">{error}</p>}
      {ask && words === draft.words && <button type="button" className="text-btn" onClick={ask}>Ask about this area</button>}
      <div className="annotation-footer">
        {remove && <button type="button" className="text-btn" aria-label="Delete annotation" disabled={disabled} onClick={remove}>Delete</button>}
        <button type="button" className="secondary-btn" disabled={sending} onClick={close}>{disabled ? 'Close' : 'Cancel'}</button>
        {!disabled && <button type="submit" className="primary-btn" disabled={sending || !words.trim()}>{pin ? 'Save annotation' : 'Post request'}</button>}
      </div>
    </form>
  </dialog>
}

export function Annotations({ ref, editor, board, state }: {
  ref: Ref<AnnotationHandle>; editor: Editor; board: RequestBoard | null; state: EditorState
}) {
  const [, paint] = useReducer(n => n + 1, 0)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [choices, setChoices] = useState<Marker[] | null>(null)
  const [mark, setMark] = useState<{ start: Point; region: CropRect | null } | null>(null)
  const [hover, setHover] = useState<{ image: string; pin: string } | null>(null)
  const { cards, save, error, retry } = useRequests(board)
  const pending = usePendingProposals(cards.length > 0 ? editor : null)
  const picking = !!draft && draft.mode !== 'request' && !draft.target.region
  const blocked = !canDecideIn(state)
  const view = editor.annotationView(!!board && (cards.length > 0 || !!draft || !!board.versions), draft?.target.ids[0])
  const { vp, images } = view
  const following = images.size > 0 || cards.length > 0
  useLayoutEffect(() => following ? editor.watchAnnotations(paint) : undefined, [editor, following])
  const selected = draft && images.get(draft.target.ids[0]!)
  const close = () => { setDraft(null); setMark(null) }
  useImperativeHandle(ref, () => ({
    begin(mode) {
      const ids = editor.annotationSelection()
      if (!ids.length) return
      const image = editor.pinImageRecord(ids[0]!)
      if (mode !== 'request' && !image) return
      setDraft({ mode, target: { ids }, words: '', asset: image?.assetId })
    },
  }))
  useEffect(() => {
    if (!picking) return
    const cancel = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key !== 'Tab') { e.preventDefault(); e.stopPropagation() }
    }
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('keydown', cancel, true)
      window.removeEventListener('blur', close)
    }
  }, [picking])
  const here = (e: PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    return screenToScene(vp, { x: e.clientX - r.left, y: e.clientY - r.top })
  }

  const submit = async (words: string) => {
    if (!draft || blocked) return
    const { target, pinId } = draft
    if (draft.mode === 'pin') {
      if (!selected || !target.region || selected.assetId !== draft.asset) return
      const ok = pinId ? editor.editImagePin(selected.id, pinId, words) : editor.addImagePin(selected.id, target.region, words)
      if (ok) close()
      return
    }
    if (await post(target, words)) close()
  }

  const post = async (target: RequestTarget, words: string, arrangements = false) => {
    const box = targetBox(target, view)
    if (!box || blocked) return false
    const width = 240 * Math.min(1.5, Math.max(.45, vp.zoom))
    const right = box.right * vp.zoom + vp.panX + 32
    const left = box.left * vp.zoom + vp.panX - width - 32
    const limit = state.canvasSize.width - width - 260
    const x = Math.max(72, Math.min(limit, right <= limit ? right : left))
    const y = Math.max(16, Math.min(state.canvasSize.height - 160, box.top * vp.zoom + vp.panY))
    // Some older boards have no stored image dimensions until their next edit.
    const marked = target.region && selected?.sourceWidth && selected.sourceHeight
      ? { ...target, source: { width:selected.sourceWidth, height:selected.sourceHeight } } : target
    return save({ action: 'create', words, target: marked, ...(arrangements && { arrangements: true }), ...screenToScene(vp, { x, y }) })
  }

  const active = hover && images.get(hover.image)
  const highlighted = active && active.pins?.find(p => p.id === hover.pin)
  const visible = highlighted && active?.crop ? clipTo(highlighted.region, active.crop) : highlighted?.region
  const openPin = ({image, pin}: Marker) => {
    setChoices(null)
    setDraft({mode:'pin', target:{ ids:[image.id], region:pin.region }, pinId:pin.id, words:pin.words, asset:image.assetId})
  }
  return <>
    {board?.versions && <Versions key={board.id} editor={editor} board={board} initial={board.versions} state={state}
      error={error} ask={(ids, words) => post({ ids }, words, true)} />}
    {choices && <PinChoices pins={choices} open={openPin} close={() => setChoices(null)} />}
    {!state.cropping && <div className="annotation-layer">
      {active && visible && <svg aria-hidden="true" className="pin-region">
        <polygon points={corners(active, visible, vp)} />
      </svg>}
      {pinGroups(images, vp.zoom).map(group => {
        const { image, pin, number, at } = group[0]!
        const multiple = group.length > 1
        const show = () => setHover({image: image.id, pin: pin.id})
        return <button type="button" key={image.id + ':' + pin.id} className="pin-marker" data-outside={at.outside}
          style={{ left: at.x * vp.zoom + vp.panX, top: at.y * vp.zoom + vp.panY }}
          aria-label={multiple ? 'Choose from ' + group.length + ' annotations' : 'Open annotation ' + number + (at.outside ? ', outside crop' : '')}
          title={multiple ? 'Choose an annotation' : pin.words}
          onMouseEnter={show} onMouseLeave={() => setHover(null)} onFocus={show} onBlur={() => setHover(null)}
          onClick={() => multiple ? setChoices(group) : openPin(group[0]!)}>
          {number}{multiple && '+'}
        </button>
      })}
      {board && cards.map(card => <Conversation key={card.id} card={card} view={view} save={save} disabled={blocked}
        pending={pending.some(p => p.proposal.id === card.answer?.proposal || card.answer?.arrangements?.includes(p.proposal.id))}
        linked={linkedProposals(card, pending)} openProposal={board.openProposal} openVersions={board.openVersions} />)}
    </div>}
    {error && !draft && <div className="annotation-error" role="status">{error} <button className="text-btn" onClick={retry}>Retry</button></div>}
    {picking && selected && draft && <div className="pin-picker" data-testid="pin-picker"
      onPointerDown={e => {
        if (blocked || !e.isPrimary || e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        setMark({ start: here(e), region: null })
      }}
      onPointerMove={e => { if (mark && e.isPrimary) setMark({ ...mark, region: regionFromDrag(selected, mark.start, here(e)) }) }}
      onPointerCancel={close} onLostPointerCapture={() => setMark(null)}
      onPointerUp={e => {
        if (!mark || e.button !== 0 || !e.isPrimary || blocked) return
        const region = regionFromDrag(selected, mark.start, here(e))
        setMark(null)
        if (region) setDraft({ ...draft, target: { ...draft.target, region } })
      }}>
      <svg className="pin-region" aria-hidden="true">
        <polygon className="pin-source" points={corners(selected, selected.crop ?? { x:0,y:0,width:selected.sourceWidth!,height:selected.sourceHeight! }, vp)} />
        {mark?.region && <polygon points={corners(selected, mark.region, vp)} />}
      </svg>
      <div>Drag over the picture <button onPointerDown={e => e.stopPropagation()} onClick={close}>Cancel</button></div>
    </div>}
    {draft && !picking && <Composer key={draft.mode} draft={draft} close={close} save={submit} error={error}
      disabled={blocked || (draft.mode === 'pin' && (!selected || !!selected.locked || draft.asset !== selected.assetId))}
      remove={draft.pinId && selected && !selected.locked ? () => { if (editor.deleteImagePin(selected.id, draft.pinId!)) close() } : undefined}
      ask={board && draft.pinId && !blocked ? () => setDraft({ mode:'area', target:draft.target, words:'', asset:draft.asset }) : undefined} />}
  </>
}
