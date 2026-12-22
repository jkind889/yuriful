import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DecisionAnswer, PhoneDecision } from './contract.ts'
import { Sheet } from './Sheet.tsx'
import './decide.css'

export interface DecisionSheetProps {
  decisions: readonly PhoneDecision[]
  /** The id of the one shown. */
  current: string
  onShow: (id: string) => void
  /** Resolves to null once it is saved, or to the sentence that says why it was not. */
  onAnswer: (id: string, answer: DecisionAnswer) => Promise<string | null>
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
  keepIfGone: boolean
}

function nextDecisionId(
  currentId: string,
  decisions: readonly PhoneDecision[],
  prevOrder: readonly string[],
): string | null {
  const remaining = decisions.filter((d) => d.id !== currentId)
  if (remaining.length === 0) return null
  const remainingIds = new Set(remaining.map((d) => d.id))

  const liveIndex = decisions.findIndex((d) => d.id === currentId)
  if (liveIndex !== -1) {
    for (let i = liveIndex + 1; i < decisions.length; i++) {
      const id = decisions[i]!.id
      if (remainingIds.has(id)) return id
    }
    for (let i = liveIndex - 1; i >= 0; i--) {
      const id = decisions[i]!.id
      if (remainingIds.has(id)) return id
    }
  } else {
    const prevIndex = prevOrder.indexOf(currentId)
    if (prevIndex !== -1) {
      for (let i = prevIndex + 1; i < prevOrder.length; i++) {
        const id = prevOrder[i]!
        if (remainingIds.has(id)) return id
      }
      for (let i = prevIndex - 1; i >= 0; i--) {
        const id = prevOrder[i]!
        if (remainingIds.has(id)) return id
      }
    }
  }
  return remaining[0]!.id
}

function errorSentence(reason: unknown): string {
  if (typeof reason === 'string' && reason.trim()) return reason.trim()
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim()
  return 'Could not save your answer. Try again.'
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
  const prevOrderRef = useRef<string[]>([])
  const onShowRef = useRef(onShow)
  const onCloseRef = useRef(onClose)

  useLayoutEffect(() => {
    currentRef.current = current
    decisionsRef.current = decisions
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
  const alertEntry = alert?.id === current && (liveDecision !== null || alert.keepIfGone) ? alert : null
  const shown = liveDecision ?? pendingEntry?.decision ?? alertEntry?.decision ?? null

  // If the current decision disappears while nothing is being answered, move to the next one or close.
  useEffect(() => {
    if (liveDecision !== null || pendingEntry !== null || alertEntry !== null) return
    if (completedRef.current.has(current)) return
    const nextId = nextDecisionId(current, decisions, prevOrderRef.current)
    if (nextId !== null) onShowRef.current(nextId)
    else onCloseRef.current()
  }, [liveDecision, pendingEntry, alertEntry, current, decisions])

  // Record the latest decision order after disappearance checks run.
  useEffect(() => {
    prevOrderRef.current = decisions.map((d) => d.id)
  }, [decisions])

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
    try {
      const result = await onAnswer(id, answer)
      if (result !== null) failure = errorSentence(result)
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
        const nextId = nextDecisionId(id, decisionsRef.current, prevOrderRef.current)
        if (nextId !== null) onShowRef.current(nextId)
        else onCloseRef.current()
      }
    } else if (currentRef.current === id) {
      const stillLive = decisionsRef.current.some((d) => d.id === id)
      setAlert({ id, message: failure, decision, keepIfGone: !stillLive })
    }
  }

  if (!shown) return null

  const busy = pendingEntry !== null || completedIds.has(shown.id)
  const total = decisions.length
  const showNav = total > 1
  const canPrev = liveIndex > 0
  const canNext = liveIndex !== -1 && liveIndex < total - 1
  const expanded = expandedFor === shown.id

  const visibleChanges =
    shown.kind === 'proposal'
      ? !expanded && shown.changes.length > COLLAPSE_AFTER
        ? shown.changes.slice(0, INITIAL_CHANGES)
        : shown.changes
      : []

  const inlineChoices = shown.kind === 'question' && shown.choices.length > 3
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
              {shown.agent}
              {showNav && liveIndex !== -1 && (
                <>
                  <span className="decide-sep" aria-hidden="true">
                    {' · '}
                  </span>
                  <span className="decide-count">
                    {liveIndex + 1} of {total}
                  </span>
                </>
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
                    if (canPrev) onShow(decisions[liveIndex - 1]!.id)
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
                    if (canNext) onShow(decisions[liveIndex + 1]!.id)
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
              <ul className={`decide-changes${shown.changes.length === 1 ? ' is-single' : ''}`}>
                {visibleChanges.map((change, i) => (
                  <li key={`${i}:${change}`}>{change}</li>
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

            {shown.kind === 'proposal' ? (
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
