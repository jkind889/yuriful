import { useEffect, useId, useMemo, useReducer, useRef, useState } from 'react'
import { addressOf } from '../model/boardAddress.ts'
import { VAULT_HEADER, type AgentInboxAnswer } from '../persistence/vaultApi.ts'
import { agentBoardUnread, isAnswerSeen, isInboxReadStorageKey, markAllAgentBoardsOpened, markAllAnswersSeen, markAnswerSeen, seenAnswers } from '../persistence/viewStore.ts'
import { InboxTrayIcon } from './icons.tsx'
import './agentInbox.css'

export interface AgentInboxProps {
  vault?: string
  signal?: number
  currentBoardFile?: string | null
  onOpenProposals?: () => void
  onJumpToItem?: (targetId: string) => void
  onReadChange?: () => void
}

type Activity = AgentInboxAnswer[Exclude<keyof AgentInboxAnswer, 'ok'>][number]

function unread(feed: AgentInboxAnswer) {
  const seen = seenAnswers()
  return {
    ...feed,
    boards: feed.boards.filter(b => agentBoardUnread(b.boardId)),
    completed: feed.completed.filter(c => !isAnswerSeen(c.requestId, c.at, seen)),
  }
}

function relativeTime(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`
  return `${Math.floor(minutes / 1440)}d ago`
}

function preview(item: Activity) {
  if ('proposalId' in item) return { kind: 'Proposal', summary: item.reason, detail: `${item.waiting} waiting` }
  if ('choices' in item) return {
    kind: 'Question', summary: item.words,
    detail: `${item.choices.length} ${item.choices.length === 1 ? 'choice' : 'choices'}`,
  }
  if ('answer' in item) return { kind: 'Answered', summary: item.answer, context: item.question }
  return { kind: 'New board', summary: item.boardTitle, context: item.request }
}

const editingText = () => document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable

export function AgentInbox({ vault, signal, currentBoardFile, onOpenProposals, onJumpToItem, onReadChange }: AgentInboxProps) {
  const wrapper = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const readChange = useRef(onReadChange)
  useEffect(() => { readChange.current = onReadChange }, [onReadChange])
  const id = useId()
  const [open, setOpen] = useState(false)
  const [rawFeed, setRawFeed] = useState<AgentInboxAnswer | null>(null)
  const [now, setNow] = useState(0)
  const [failed, setFailed] = useState(false)
  const [revision, refresh] = useReducer(n => n + 1, 0)
  const [readTick, bumpRead] = useReducer(n => n + 1, 0)

  const feed = useMemo(() => {
    void readTick
    return rawFeed ? unread(rawFeed) : null
  }, [rawFeed, readTick])

  useEffect(() => {
    const shown = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    const stored = (e: StorageEvent) => {
      if (!isInboxReadStorageKey(e.key)) return
      bumpRead()
      readChange.current?.()
    }
    document.addEventListener('visibilitychange', shown)
    window.addEventListener('storage', stored)
    return () => {
      document.removeEventListener('visibilitychange', shown)
      window.removeEventListener('storage', stored)
    }
  }, [])

  useEffect(() => {
    const request = new AbortController()
    const load = async () => {
      try {
        const response = await fetch('/api/agent-inbox', {
          headers: vault === undefined ? {} : { [VAULT_HEADER]: vault },
          cache: 'no-store', signal: request.signal,
        })
        if (!response.ok) throw Error()
        const data: AgentInboxAnswer = await response.json()
        if (request.signal.aborted) return
        if (!data.ok || ![data.proposals, data.questions, data.boards, data.completed].every(Array.isArray)) throw Error()
        setRawFeed(data)
        setNow(Date.now())
        setFailed(false)
      } catch {
        if (!request.signal.aborted) setFailed(true)
      }
    }
    void load()
    return () => request.abort()
  }, [vault, signal, revision, currentBoardFile])

  useEffect(() => {
    if (!open || editingText()) return
    // Restore focus inside the open dialog if a focused row disappears on refresh/cross-tab read.
    if (!wrapper.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true })
  }, [open, feed])

  useEffect(() => {
    if (!open) return
    if (!editingText()) panel.current?.focus({ preventScroll: true })
    const outside = (e: Event) => {
      if (e.target instanceof Node && !wrapper.current?.contains(e.target)) setOpen(false)
    }
    // Keep keyboard shortcuts and clipboard actions off the canvas while the popover is open, even if focus sits on body.
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        const active = document.activeElement
        const inside = active instanceof Node && !!wrapper.current?.contains(active)
        if (!inside && active instanceof HTMLElement && active !== document.body && !active.isContentEditable) return
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
        return
      }
      if (e.target === document.body) {
        if (e.key === ' ') e.preventDefault()
        e.stopPropagation()
      }
    }
    const clipboard = (e: Event) => {
      if (e.target === document.body) e.stopPropagation()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', keys, true)
    document.addEventListener('copy', clipboard, true)
    document.addEventListener('cut', clipboard, true)
    document.addEventListener('paste', clipboard, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', keys, true)
      document.removeEventListener('copy', clipboard, true)
      document.removeEventListener('cut', clipboard, true)
      document.removeEventListener('paste', clipboard, true)
    }
  }, [open])

  const count = feed ? feed.proposals.length + feed.questions.length + feed.boards.length + feed.completed.length : 0
  const markAll = () => {
    if (!feed) return
    markAllAgentBoardsOpened(feed.boards.map(b => b.boardId))
    markAllAnswersSeen(feed.completed)
    bumpRead()
    if (wrapper.current?.contains(document.activeElement)) trigger.current?.focus()
    onReadChange?.()
  }

  const row = (item: Activity) => {
    const { kind, summary, detail, context } = preview(item)
    const current = item.boardFile === currentBoardFile
    const key = item.boardId + ':' + ('proposalId' in item ? item.proposalId : 'requestId' in item ? item.requestId : 'board')
    const suffix = 'proposalId' in item ? '?proposals=1' : 'targetId' in item ? '#' + encodeURIComponent(item.targetId) : ''
    const visit = () => {
      setOpen(false)
      if ('answer' in item) {
        markAnswerSeen(item.requestId, item.at)
        bumpRead()
        onReadChange?.()
      }
    }
    const content = <>
      <span className="agent-inbox-meta">
        <span className="agent-inbox-kind">{kind}</span>
        {detail && <span>{detail}</span>}
        <time title={new Date(item.at).toLocaleString()}>{relativeTime(item.at, now)}</time>
      </span>
      <strong dir="auto">{summary}</strong>
      {context && <span className="agent-inbox-context" dir="auto">{context}</span>}
      <span className="agent-inbox-origin">
        {!('request' in item) && <bdi>{item.boardTitle}</bdi>}
        <bdi>{item.agent}</bdi>
      </span>
    </>
    const action = current && 'proposalId' in item ? onOpenProposals
      : current && 'targetId' in item && onJumpToItem ? () => onJumpToItem(item.targetId) : undefined
    return action
      ? <button key={key} className="agent-inbox-row" type="button" onClick={() => { visit(); action() }}>{content}</button>
      : <a key={key} className="agent-inbox-row" href={addressOf(item.boardFile) + suffix} onClick={visit}>{content}</a>
  }

  return (
    <div className="agent-inbox" ref={wrapper} data-clipboard={open ? 'own' : undefined}
      onMouseDown={e => e.preventDefault()} onKeyDown={e => {
        if (open || e.key === ' ') e.stopPropagation()
      }}>
      <button type="button" ref={trigger} className={`text-btn agent-inbox-toggle${open ? ' on' : ''}`}
        aria-label={count > 0 ? `Inbox, ${count} items` : 'Inbox'}
        aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
        onClick={() => {
          if (!open) refresh()
          setOpen(!open)
        }}>
        <InboxTrayIcon /><span>Inbox</span>
        {count > 0 && <span className="agent-inbox-count" data-testid="agent-inbox-count">{count}</span>}
      </button>
      {open && (
        <section ref={panel} id={id} className="agent-inbox-panel" role="dialog" aria-label="Inbox" tabIndex={-1}>
          <header>
            <h2>Inbox</h2>
            {feed && (feed.boards.length > 0 || feed.completed.length > 0) && (
              <button type="button" onClick={markAll}>Mark all read</button>
            )}
          </header>
          {failed && <p role="status">Couldn’t refresh Inbox. <button type="button" onClick={refresh}>Retry</button></p>}
          {!failed && !count && <p role="status">{feed ? 'All caught up' : 'Loading…'}</p>}
          {feed && count > 0 && <div className="agent-inbox-rows">
            {feed.proposals.map(row)}
            {feed.questions.map(row)}
            {feed.boards.map(row)}
            {feed.completed.map(row)}
          </div>}
        </section>
      )}
    </div>
  )
}
