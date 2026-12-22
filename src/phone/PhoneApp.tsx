import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { isDarkHexColor, studioThemeById } from '../model/studioThemes.ts'
import { changeRefs, itemWords } from '../model/proposals/index.ts'
import type { Point, Rect } from '../model/viewport.ts'
import { useEditorState } from '../ui/useEditorState.ts'
import { addressOf } from '../model/boardAddress.ts'
import { phoneHref } from './address.ts'
import { BoardPicker } from './BoardPicker.tsx'
import { CardView } from './CardView.tsx'
import type { DecisionAnswer, PhoneDecision, PhoneInsets } from './contract.ts'
import { DecisionSheet } from './DecisionSheet.tsx'
import { BoardMover } from './mover.ts'
import { openPhone } from './openPhone.ts'
import type { FolderStatus, OpenBoard, PhonePage } from './openPhone.ts'
import { followFingers } from './touch.ts'
import { around, fitInto } from './view.ts'
import './phoneApp.css'

type Question = Extract<PhoneDecision, { kind: 'question' }>
const NO_QUESTIONS: { questions: Question[]; choose(id: string, choice: string): Promise<string | null> } = { questions: [], choose: async () => null }
/** QUESTIONS PLUG IN HERE: delete this function and `NO_QUESTIONS`, and import `usePhoneQuestions` from './decisions.ts'. */
function usePhoneQuestions(board: { file: string; id: string; vault?: string } | null, revision: number) {
  void board
  void revision
  return NO_QUESTIONS
}

/** Space between the board and the screen's sides and bars, and above a frame for its name. */
const MARGIN = 12
const FRAME_NAME = 22

export function PhoneApp() {
  const [tries, setTries] = useState(0)
  return <PhoneFolder key={tries} onRetry={() => setTries((n) => n + 1)} />
}

function PhoneFolder({ onRetry }: { onRetry: () => void }) {
  const canvas = useRef<HTMLDivElement>(null)
  const folder = useRef<{ look(): void } | null>(null)
  const [page, setPage] = useState<PhonePage>({ kind: 'opening' })
  const [status, setStatus] = useState<FolderStatus>({ reached: true, unsent: false, requests: 0 })
  useEffect(() => {
    const opened = openPhone(canvas.current!, setPage, setStatus)
    folder.current = opened
    return () => opened.close()
  }, [])
  const look = useCallback(() => folder.current?.look(), [])

  if (page.kind === 'list') return <BoardPicker boards={page.boards} missing={page.missing} href={(file) => phoneHref(addressOf(file))} onRetry={onRetry} />
  if (page.kind === 'stopped') {
    return (
      <main className="phone-stopped" role="alert">
        <p>{page.why}</p>
        {page.again && (
          <button type="button" className="phone-button main" onClick={onRetry}>
            Try again
          </button>
        )}
        <a className="phone-button" href={phoneHref('/boards')}>
          Boards
        </a>
      </main>
    )
  }
  const host = <div ref={canvas} className="canvas-host" />
  return <BoardScreen board={page.kind === 'board' ? page.board : null} status={status} look={look} host={host} />
}

const never = () => () => {}
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

function BoardScreen({ board, status, look, host }: { board: OpenBoard | null; status: FolderStatus; look: () => void; host: ReactNode }) {
  const editor = board?.editor ?? null
  const state = useEditorState(editor)
  const root = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLElement>(null)
  const topBar = useRef<HTMLElement>(null)
  const bottomBar = useRef<HTMLElement>(null)
  const safe = useRef<HTMLDivElement>(null)
  const [mover, setMover] = useState<BoardMover | null>(null)
  const [at, setAt] = useState<{ frame: string | null; whole: boolean }>({ frame: null, whole: true })
  const [card, setCard] = useState<string | null>(null)
  const [deciding, setDeciding] = useState<string | null>(null)

  /** The room the bars leave. They are measured, since a notch and the home bar are part of them. */
  const insets = useCallback((of: 'whole' | 'frame' | 'sheet'): PhoneInsets => {
    const screen = root.current!.getBoundingClientRect()
    const clear = safe.current!.getBoundingClientRect()
    const sheet = of === 'sheet' ? document.querySelector('.phone-sheet')?.getBoundingClientRect() : undefined
    const floor = of === 'whole' ? clear.bottom : of === 'frame' ? bottomBar.current!.getBoundingClientRect().top : screen.bottom - (sheet?.height ?? screen.height * 0.45)
    return {
      top: topBar.current!.getBoundingClientRect().bottom - screen.top + MARGIN + (of === 'whole' ? 0 : FRAME_NAME),
      right: screen.right - clear.right + MARGIN,
      bottom: screen.bottom - floor + MARGIN,
      left: clear.left - screen.left + MARGIN,
    }
  }, [])

  const theme = studioThemeById('nocturne')
  const style = state?.appearance.style ?? theme.canvas
  const dark = isDarkHexColor(style.background)
  useEffect(() => editor?.setStudioTheme(studioThemeById('nocturne'), dark), [editor, dark])

  // C1: a card opens from its own frame, or when it is loose. From outside, a tap in a frame opens the frame.
  const tap = useRef<(at: Point) => void>(() => {})
  useLayoutEffect(() => {
    tap.current = (point) => {
      const hit = editor?.phone.hitAt(point)
      if (!hit || !mover) return
      if (hit.kind === 'frame') return mover.showFrame(hit.id)
      const found = editor!.phone.cardsWith(hit.id).find((c) => c.id === hit.id)
      if (!found) return
      if (found.frameId !== null && found.frameId !== mover.frame) mover.showFrame(found.frameId)
      else setCard(found.id)
    }
  })

  useLayoutEffect(() => {
    if (!editor) return
    const { phone } = editor
    const made: BoardMover = new BoardMover({
      view: phone.view,
      setView: phone.setView,
      size: () => editor.getState().canvasSize,
      bounds: phone.bounds,
      wholeView: phone.wholeView,
      frameView: phone.frameView,
      frameOrder: phone.frameOrder,
      insets,
      reduced: reducedMotion,
      tapped: (point) => tap.current(point),
      changed: () => setAt({ frame: made.frame, whole: made.whole }),
      now: () => performance.now(),
      nextFrame: (then) => requestAnimationFrame(then),
      cancelFrame: cancelAnimationFrame,
    })
    made.showWhole(true)
    setMover(made)
    let { canvasSize, frameDestinations } = editor.getState()
    const unsubscribe = editor.subscribe(() => {
      const now = editor.getState()
      if (now.frameDestinations !== frameDestinations) {
        frameDestinations = now.frameDestinations
        made.boardChanged()
      }
      if (now.canvasSize !== canvasSize) {
        const was = canvasSize
        canvasSize = now.canvasSize
        made.resized(was)
      }
    })
    const letGo = followFingers(root.current!, surface.current!, (actions) => made.feed(actions))
    return () => {
      letGo()
      unsubscribe()
      made.dispose()
      setMover(null)
    }
  }, [editor, insets])

  const title = state?.title ?? ''
  useEffect(() => {
    if (title) document.title = title
  }, [title])

  // Proposals come and go without the board's own state changing.
  const pending = useSyncExternalStore(editor?.subscribe ?? never, () => editor?.pendingProposals())
  const { questions, choose } = usePhoneQuestions(board, status.requests)
  const words = state?.layers // a changed board can change what accepting would do to a note
  const decisions = useMemo((): PhoneDecision[] => {
    void words
    if (!editor || !pending) return []
    const proposals = pending.map(({ proposal }): PhoneDecision => {
      const name = changeRefs(proposal)
      return {
        kind: 'proposal',
        id: proposal.id,
        agent: proposal.author.name,
        reason: proposal.reason,
        changes: proposal.items.filter((i) => !i.outcome).map((i) => sentence(itemWords(i, name))),
        warnings: proposal.warnings ?? [],
        acceptBlocked: editor.acceptBlocked(proposal.id),
      }
    })
    return [...proposals, ...questions]
  }, [editor, pending, questions, words])

  const cards = card !== null && editor ? editor.phone.cardsWith(card) : []
  const proposal = deciding !== null && decisions.some((d) => d.id === deciding && d.kind === 'proposal') ? deciding : null
  const covered = deciding !== null || cards.length > 0
  const size = state?.canvasSize
  // While a sheet is open the board keeps the view to come back to (C4).
  useLayoutEffect(() => {
    if (!mover || !covered) return
    mover.hold()
    return () => mover.release()
  }, [mover, covered])
  // D2: the change is marked, and moved to where the sheet leaves it clear.
  useLayoutEffect(() => {
    if (!editor || !mover || !size) return
    editor.showDecision(proposal)
    const box: Rect | null = proposal === null ? null : editor.decisionBox(proposal)
    if (box) mover.look(fitInto(around(box, editor.getState().frameDestinations.map((f) => f.bounds)), size, insets('sheet')))
  }, [editor, mover, proposal, size, insets])

  const answer = async (id: string, given: DecisionAnswer): Promise<string | null> => {
    if (!editor) return null
    if (given.kind === 'choose') return choose(id, given.choice)
    const done = given.kind === 'accept' ? await editor.acceptProposal(id) : await editor.rejectProposal(id)
    setTimeout(look, 3000) // by then it is known whether the computer took the answer
    const why = done.notApplied[0]?.why
    if (done.applied.length === 0) return why ?? 'The board is still updating. Try again.'
    if (why === undefined) return null
    return `Saved ${done.applied.length} of ${done.applied.length + done.notApplied.length} changes. ${why}`
  }

  const order = state && at.frame !== null && editor ? editor.phone.frameOrder() : []
  const place = at.frame === null ? -1 : order.indexOf(at.frame)
  const frameName = state?.frameDestinations.find((f) => f.id === at.frame)?.name
  const vp = state?.viewport ?? { zoom: 1, panX: 0, panY: 0 }
  let gap = 24 * vp.zoom
  while (gap < 14) gap *= 2
  const strip = status.unsent ? 'Your answer hasn’t reached the computer yet. Keep this page open.' : !status.reached ? 'Can’t reach the computer. This board may have changed.' : null
  const empty = editor !== null && state?.objectCount === 0 && state.frameDestinations.length === 0

  return (
    <>
      <div ref={root} className="phone-view" inert={cards.length > 0}>
        <main
          ref={surface}
          className="workspace phone-surface"
          aria-label={title || 'Board'}
          data-board-pattern={style.pattern}
          data-canvas-dark={dark ? 'true' : undefined}
          style={
            {
              backgroundColor: style.background,
              backgroundSize: `${gap}px ${gap}px`,
              backgroundPosition: `${vp.panX % gap}px ${vp.panY % gap}px`,
              '--board-pattern-color': style.patternColor,
            } as CSSProperties
          }
        >
          {host}
        </main>
        <div ref={safe} className="phone-safe" aria-hidden="true" />
        {(editor === null || empty) && (
          <p className="phone-quiet" role="status">
            {editor === null ? 'Opening…' : 'Nothing on this board yet.'}
          </p>
        )}
        <header ref={topBar} className="phone-top phone-glass">
          <a className="phone-icon" href={phoneHref('/boards')} aria-label="Boards">
            <Chevron to="left" />
          </a>
          <h1>{title}</h1>
          {decisions.length > 0 && deciding === null && (
            <button type="button" className="phone-waiting" onClick={() => setDeciding(decisions[0]!.id)}>
              <span>{decisions.length} waiting</span>
            </button>
          )}
        </header>
        {strip && (
          <p className="phone-strip phone-glass" role="status">
            {strip}
          </p>
        )}
        {/* Always laid out, so that the room it takes is known before the first frame opens. */}
        <footer ref={bottomBar} className="phone-foot" data-off={at.whole || covered ? '' : undefined}>
          <nav className="phone-frames phone-glass" aria-label="Frames" data-off={place < 0 ? '' : undefined}>
            <button type="button" className="phone-icon" aria-label="Previous frame" disabled={place <= 0} onClick={() => mover?.step(-1)}>
              <Chevron to="left" />
            </button>
            <p aria-live="polite">
              <strong>{frameName}</strong>
              <span>
                {place + 1} of {order.length}
              </span>
            </p>
            <button type="button" className="phone-icon" aria-label="Next frame" disabled={place >= order.length - 1} onClick={() => mover?.step(1)}>
              <Chevron to="right" />
            </button>
          </nav>
          <button type="button" className="phone-fit" aria-label="Fit whole board" onClick={() => mover?.showWhole()}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
            </svg>
          </button>
        </footer>
      </div>
      {cards.length > 0 && <CardView cards={cards} current={card!} vault={board?.vault} pictureUrl={editor!.phone.pictureUrl} onChange={setCard} onClose={() => setCard(null)} />}
      {deciding !== null && <DecisionSheet decisions={decisions} current={deciding} onShow={setDeciding} onAnswer={answer} onClose={() => setDeciding(null)} />}
    </>
  )
}

function Chevron({ to }: { to: 'left' | 'right' }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={to === 'left' ? 'M14.5 5.5 8 12l6.5 6.5' : 'M9.5 5.5 16 12l-6.5 6.5'} />
    </svg>
  )
}
