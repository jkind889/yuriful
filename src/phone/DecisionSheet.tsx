import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AnswerResult, DecisionAnswer, PhoneChange, PhoneDecision } from './contract.ts'
import { combinedWords } from '../model/proposals/index.ts'
import { Sheet } from './Sheet.tsx'
import './decide.css'

export interface DecisionSheetProps {
  decisions: readonly PhoneDecision[]
  /** The id of the one shown. */
  current: string
  onShow: (id: string) => void
  onAnswer: (id: string, answer: DecisionAnswer) => Promise<AnswerResult>
  onClose: () => void
}

/** Ignore answer taps briefly after opening or moving to another decision. */
const ANSWER_GUARD_MS = 400
/** Show a saving note if an answer takes longer than this. */
const SLOW_ANSWER_MS = 250
/** Show all changes up to this count; otherwise collapse behind "Show all N changes". */
const COLLAPSE_AFTER = 4
const INITIAL_CHANGES = 3

interface PendingAnswer {
  decision: PhoneDecision
  answer: DecisionAnswer
  slow: boolean
}

interface AlertState {
  id: string
  message: string
  decision: PhoneDecision
  /** It can't be answered any more, so the sheet only leads on. */
  gone: boolean
  /** It had left the list when the sentence came, which stays on the sheet all the same. */
  left: boolean
}

/**
 * The ids that wait now, in order, with the one shown (`current`) kept in its place once it has left: behind the
 * nearest one before it that still waits. What arrives after it left is then next, as it would have been.
 */
function withPlaceOf(current: string, was: readonly string[], now: readonly string[]): readonly string[] {
  const at = was.indexOf(current)
  if (at < 0 || now.includes(current)) return now
  const before = was.slice(0, at).reverse().find((id) => now.includes(id))
  const place = before === undefined ? 0 : now.indexOf(before) + 1
  return [...now.slice(0, place), current, ...now.slice(place)]
}

/** D6: the one after `current`, or the one before it when it was the last, passing over what is already answered. */
function nextDecisionId(current: string, order: readonly string[], answered: ReadonlySet<string>): string | null {
  const at = order.indexOf(current)
  const open = (id: string) => id !== current && !answered.has(id)
  return order.slice(at + 1).find(open) ?? order.slice(0, Math.max(0, at)).reverse().find(open) ?? null
}

function errorSentence(reason: unknown): string {
  if (typeof reason === 'string' && reason.trim()) return reason.trim()
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim()
  return 'Could not save your answer. Try again.'
}

/** The words a change writes, as plain text: cut to a few lines, with the rest behind Show more. */
function Words({ words, replaces }: Pick<PhoneChange, 'words' | 'replaces'>) {
  const text = useRef<HTMLParagraphElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const [whole, setWhole] = useState(false)
  // Set on the button itself, so that the sheet has its full height when the board makes room for it.
  useLayoutEffect(() => {
    if (whole) return
    const measure = () => {
      more.current!.hidden = text.current!.scrollHeight <= text.current!.clientHeight + 1
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [words, whole])
  return (
    <div className="decide-words">
      {replaces && <span className="decide-words-label">Proposed</span>}
      <p ref={text} className={`decide-words-text${whole ? ' is-whole' : ''}`}>
        {words}
      </p>
      <button ref={more} type="button" className="decide-more" aria-expanded={whole} onClick={() => setWhole(!whole)}>
        {whole ? 'Show less' : 'Show more'}
      </button>
    </div>
  )
}

export function DecisionSheet({ decisions, current, onShow, onAnswer, onClose }: DecisionSheetProps) {
  const [pending, setPending] = useState<ReadonlyMap<string, PendingAnswer>>(() => new Map())
  const [completedIds, setCompletedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [alert, setAlert] = useState<AlertState | null>(null)
  const [expandedFor, setExpandedFor] = useState<string | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const guardedRef = useRef(true)
  const pendingRef = useRef<Set<string>>(new Set())
  const completedRef = useRef<Set<string>>(new Set())
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const unmountedRef = useRef(false)
  const currentRef = useRef(current)
  const decisionsRef = useRef(decisions)
  /** The queue, in which the one shown keeps its place after it has left (`withPlaceOf`). */
  const [queue, setQueue] = useState<readonly string[]>([])
  const order = withPlaceOf(current, queue, decisions.map((d) => d.id))
  if (order.length !== queue.length || order.some((id, i) => id !== queue[i])) setQueue(order)
  const orderRef = useRef(order)
  const onShowRef = useRef(onShow)
  const onCloseRef = useRef(onClose)

  useLayoutEffect(() => {
    currentRef.current = current
    decisionsRef.current = decisions
    orderRef.current = order
    onShowRef.current = onShow
    onCloseRef.current = onClose
  })

  useLayoutEffect(() => {
    guardedRef.current = true
    if (scrollRef.current) scrollRef.current.scrollTop = 0
    const timer = setTimeout(() => {
      guardedRef.current = false
    }, ANSWER_GUARD_MS)
    return () => clearTimeout(timer)
  }, [current])

  useEffect(() => {
    unmountedRef.current = false
    const timers = timersRef.current
    return () => {
      unmountedRef.current = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }, [])

  const liveIndex = decisions.findIndex((d) => d.id === current)
  const liveDecision = liveIndex !== -1 ? decisions[liveIndex]! : null
  const pendingEntry = pending.get(current) ?? null
  // One that leaves because another took its place stays, without its buttons, and says so.
  const [last, setLast] = useState<PhoneDecision | null>(null)
  if (liveDecision !== null && liveDecision !== last) setLast(liveDecision)
  const replacement = liveDecision === null && last?.id === current ? decisions.find((d) => d.kind === 'proposal' && d.replaces?.includes(current)) : undefined
  const alertEntry: AlertState | null =
    alert?.id === current && (liveDecision !== null || alert.gone || alert.left)
      ? alert
      : replacement && pendingEntry === null && !completedIds.has(current)
        ? { id: current, message: 'This was combined into another proposal.', decision: last!, gone: true, left: true }
        : null
  const told = alertEntry !== null
  const shown = liveDecision ?? pendingEntry?.decision ?? alertEntry?.decision ?? null

  // If the current decision disappears while nothing is being answered, move to the next one or close.
  useEffect(() => {
    if (liveDecision !== null || pendingEntry !== null || told) return
    if (completedRef.current.has(current)) return
    const nextId = nextDecisionId(current, orderRef.current, completedRef.current)
    if (nextId !== null) onShowRef.current(nextId)
    else onCloseRef.current()
  }, [liveDecision, pendingEntry, told, current, decisions])

  const submit = async (decision: PhoneDecision, answer: DecisionAnswer) => {
    const id = decision.id
    if (guardedRef.current) return
    if (pendingRef.current.has(id) || completedRef.current.has(id)) return
    if (answer.kind === 'accept' && decision.kind === 'proposal' && decision.acceptBlocked !== null) return

    pendingRef.current.add(id)
    setAlert((prev) => (prev?.id === id ? null : prev))
    setPending((prev) => {
      const next = new Map(prev)
      next.set(id, { decision, answer, slow: false })
      return next
    })

    const timer = setTimeout(() => {
      timersRef.current.delete(id)
      if (unmountedRef.current || !pendingRef.current.has(id)) return
      setPending((prev) => {
        const entry = prev.get(id)
        if (!entry || entry.slow) return prev
        const next = new Map(prev)
        next.set(id, { ...entry, slow: true })
        return next
      })
    }, SLOW_ANSWER_MS)
    timersRef.current.set(id, timer)

    let failure: string | null = null
    let gone = false
    try {
      const result = await onAnswer(id, answer)
      gone = result !== null && typeof result === 'object'
      if (result !== null) failure = errorSentence(typeof result === 'object' ? result.gone : result)
    } catch (err) {
      failure = errorSentence(err)
    } finally {
      const activeTimer = timersRef.current.get(id)
      if (activeTimer !== undefined) {
        clearTimeout(activeTimer)
        timersRef.current.delete(id)
      }
      pendingRef.current.delete(id)
    }

    if (unmountedRef.current) return

    setPending((prev) => {
      if (!prev.has(id)) return prev
      const next = new Map(prev)
      next.delete(id)
      return next
    })

    if (failure === null) {
      completedRef.current.add(id)
      setCompletedIds((prev) => {
        if (prev.has(id)) return prev
        const next = new Set(prev)
        next.add(id)
        return next
      })
      if (currentRef.current === id) {
        const nextId = nextDecisionId(id, orderRef.current, completedRef.current)
        if (nextId !== null) onShowRef.current(nextId)
        else onCloseRef.current()
      }
    } else if (currentRef.current === id) {
      const stillLive = decisionsRef.current.some((d) => d.id === id)
      setAlert({ id, message: failure, decision, gone, left: !stillLive })
    }
  }

  if (!shown) return null

  const busy = pendingEntry !== null || completedIds.has(shown.id)
  const total = order.length
  const showNav = total > 1
  const place = order.indexOf(current)
  const canPrev = place > 0
  const canNext = place < total - 1
  const gone = alertEntry?.gone ?? false
  const nextId = gone ? (replacement?.id ?? nextDecisionId(current, order, completedIds)) : null
  const expanded = expandedFor === shown.id

  const visibleChanges =
    shown.kind === 'proposal'
      ? !expanded && shown.changes.length > COLLAPSE_AFTER
        ? shown.changes.slice(0, INITIAL_CHANGES)
        : shown.changes
      : []

  const inlineChoices = shown.kind === 'question' && shown.choices.length > 3 && !gone
  const choiceButtons =
    shown.kind === 'question' ? (
      <div className="decide-choices">
        {shown.choices.map((choice, i) => (
          <button
            key={`${i}:${choice}`}
            type="button"
            className={`phone-button decide-choice${
              pendingEntry?.answer.kind === 'choose' && pendingEntry.answer.choice === choice ? ' is-saving' : ''
            }`}
            disabled={busy}
            onClick={() => void submit(shown, { kind: 'choose', choice })}
          >
            {choice}
          </button>
        ))}
      </div>
    ) : null

  const showFoot = shown.kind === 'proposal' || !inlineChoices || alertEntry !== null || Boolean(pendingEntry?.slow)

  return (
    <Sheet label={shown.kind === 'proposal' ? 'Proposal' : 'Question'} onClose={onClose}>
      <div
        className={`decide-sheet ${shown.kind === 'proposal' ? 'is-proposal' : 'is-question'}${
          inlineChoices ? ' has-many-choices' : ''
        }`}
      >
        <div ref={scrollRef} className="decide-scroll">
          <div className="decide-meta">
            <p className="decide-byline">
              <span className="decide-byline-main">
                {shown.kind === 'proposal' ? (shown.model ?? shown.agent) : shown.agent}
                {shown.kind === 'proposal' && shown.replaces && ` · ${combinedWords(shown.replaces.length)}`}
              </span>
              {showNav && liveIndex !== -1 && (
                <span className="decide-count-wrap">
                  <span className="decide-sep" aria-hidden="true">
                    {' · '}
                  </span>
                  <span className="decide-count">
                    {liveIndex + 1} of {total}
                  </span>
                </span>
              )}
            </p>
            {showNav && (
              <div className="decide-nav">
                <button
                  type="button"
                  className="decide-nav-btn"
                  aria-label="Previous"
                  disabled={!canPrev}
                  onClick={() => {
                    if (canPrev) onShow(order[place - 1]!)
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M10 3.5L5.5 8L10 12.5"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
                <button
                  type="button"
                  className="decide-nav-btn"
                  aria-label="Next"
                  disabled={!canNext}
                  onClick={() => {
                    if (canNext) onShow(order[place + 1]!)
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M6 3.5L10.5 8L6 12.5"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            )}
          </div>

          <h2 className="decide-heading">{shown.kind === 'proposal' ? shown.reason : shown.words}</h2>

          {shown.kind === 'proposal' && visibleChanges.length > 0 && (
            <>
              <ul key={shown.id} className={`decide-changes${shown.changes.length === 1 ? ' is-single' : ''}`}>
                {visibleChanges.map((change, i) => (
                  <li key={`${i}:${change.says}`}>
                    {change.says}
                    {change.words !== undefined && <Words words={change.words} replaces={change.replaces} />}
                  </li>
                ))}
              </ul>
              {shown.changes.length > COLLAPSE_AFTER && (
                <button
                  type="button"
                  className="decide-more"
                  aria-expanded={expanded}
                  onClick={() => setExpandedFor(expanded ? null : shown.id)}
                >
                  {expanded ? 'Show fewer' : `Show all ${shown.changes.length} changes`}
                </button>
              )}
            </>
          )}

          {shown.kind === 'proposal' && shown.warnings.length > 0 && (
            <ul className="decide-warnings" aria-label="Warnings">
              {shown.warnings.map((warning, i) => (
                <li key={`${i}:${warning}`}>{warning}</li>
              ))}
            </ul>
          )}

          {shown.kind === 'proposal' && (shown.model || shown.checks || shown.contributors?.length) && (
            <details key={`details:${shown.id}`} className="decide-details">
              <summary>Details</summary>
              <dl>
                {shown.contributors && shown.contributors.length > 0 && (
                  <>
                    <dt>Made from</dt>
                    {shown.contributors.map((from) => (
                      <dd key={from.id}>
                        {from.model ?? from.agent}
                        {from.model && from.agent !== from.model && ` · ${from.agent}`}
                        <span className="decide-session" title={from.run}>{from.run.slice(0, 8)}</span>
                      </dd>
                    ))}
                  </>
                )}
                {shown.model && shown.agent !== shown.model && (
                  <>
                    <dt>Client</dt>
                    <dd>{shown.agent}</dd>
                  </>
                )}
                {shown.checks && (
                  <>
                    <dt>Preview checks</dt>
                    <dd>Passed</dd>
                  </>
                )}
                {shown.run && (
                  <>
                    <dt>Session</dt>
                    <dd title={shown.run}>{shown.run.slice(0, 8)}</dd>
                  </>
                )}
              </dl>
            </details>
          )}

          {inlineChoices && choiceButtons}
        </div>

        {showFoot && (
          <div className="decide-foot">
            {alertEntry ? (
              <p className="decide-alert" role="alert">
                {alertEntry.message}
              </p>
            ) : pendingEntry?.slow ? (
              <p className="decide-status" role="status" aria-live="polite">
                Saving…
              </p>
            ) : null}

            {gone ? (
              <button type="button" className="phone-button main" onClick={() => (nextId === null ? onClose() : onShow(nextId))}>
                {nextId === null ? 'Close' : 'Next'}
              </button>
            ) : shown.kind === 'proposal' ? (
              <>
                {shown.acceptBlocked && <p className="decide-blocked">{shown.acceptBlocked}</p>}
                <div className="decide-actions">
                  <button
                    type="button"
                    className={`phone-button decide-reject${pendingEntry?.answer.kind === 'reject' ? ' is-saving' : ''}`}
                    disabled={busy}
                    onClick={() => void submit(shown, { kind: 'reject' })}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    className={`phone-button main decide-accept${pendingEntry?.answer.kind === 'accept' ? ' is-saving' : ''}`}
                    disabled={busy || shown.acceptBlocked !== null}
                    onClick={() => void submit(shown, { kind: 'accept' })}
                  >
                    Accept
                  </button>
                </div>
              </>
            ) : (
              !inlineChoices && choiceButtons
            )}
          </div>
        )}
      </div>
    </Sheet>
  )
}
