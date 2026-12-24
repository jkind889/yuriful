import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { canDecideIn } from '../editor/Editor.ts'
import type { Editor, EditorState } from '../editor/Editor.ts'
import { NO_PROPOSALS } from '../editor/pendingProposals.ts'
import type { Decided, PendingProposal, PendingRow } from '../editor/pendingProposals.ts'
import { changeRefs, combinedWords, itemWords, proposedWords } from '../model/proposals/index.ts'
import type { ListedProposal, Proposal, ProposalItem } from '../model/proposals/index.ts'
import { proposalPreviewUrl } from '../persistence/proposalsClient.ts'
import { acceptWith } from './acceptWith.ts'

/**
 * The proposals panel (agent canvas Slice 7, Step 7d: A20 to A27, A35, A38 to A41, T53 to T62, T64).
 * A side panel like the note panel: it reads the open tab's proposals from the editor, shows each as
 * text (A35), and decides rows through `acceptProposal` and `rejectProposal`. It keeps nothing: whether it
 * is open, the ticks and the highlight are gone when it closes or the tab does (T64).
 */

const noSubscribe = () => () => {}
const noProposals = () => NO_PROPOSALS
const notShown = () => true

/** The open tab's proposals with an undecided row, oldest first; the same array until something changes. */
export function usePendingProposals(editor: Editor | null): readonly PendingProposal[] {
  return useSyncExternalStore(editor ? editor.subscribe : noSubscribe, editor ? () => editor.pendingProposals() : noProposals)
}

/** T53: the rows still to decide, out-of-date rows included. */
export const waitingRows = (proposals: readonly PendingProposal[]): number => proposals.reduce((sum, p) => sum + p.rows.length, 0)

/**
 * T56: the sentence an agent reads for the row in `list_proposals`, with a capital first letter; T67: what it
 * names that the same proposal adds is written `change N`.
 */
const sentenceOf = (proposal: Proposal, item: ProposalItem): string => {
  const s = itemWords(item, changeRefs(proposal))
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** T56: what a change of words or of a caption would replace, as the board has it now; undefined when there is nothing to show. */
function nowWords(item: ProposalItem, row: PendingRow): string | undefined {
  if (item.kind !== 'words' && item.kind !== 'caption') return undefined
  // A pending row's words are still what the agent saw (`statusOf`); a row out of date for changed words carries them.
  if (row.status.state === 'pending') return item.saw ?? undefined
  return row.status.state === 'out-of-date' && row.status.yours ? row.status.yours : undefined
}

/** T56: the out-of-date sentence, or the note that the row will be placed another way (A9). */
function statusSentence(row: PendingRow): string | undefined {
  if (row.status.state === 'out-of-date') return row.status.why
  if (row.status.state === 'pending') return row.status.note
  return undefined
}

const timeOf = (at: number) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const rowKey = (id: string, n: number) => `${id}:${n}`

/** Space and Enter on a control or a row of the panel belong to it, never to the canvas (no pan held, no caption opened). */
const ownsKey = (e: ReactKeyboardEvent<HTMLElement>) =>
  (e.key === ' ' || e.key === 'Enter') && e.target instanceof Element && e.target !== e.currentTarget && e.target.closest('button, input, label, summary, [data-key]') !== null

/** The control that had the focus, by the row or proposal it belongs to (T62). */
type Focused = { key: string; ctl: string }

/** `onClose(focusButton)`: Escape inside closes it, and the focus goes to its button (T54). */
export function ProposalPanel({ editor, state, id, onClose, openVersions, boardFile }: {
  editor: Editor
  state: EditorState
  id: string
  onClose: (focusButton: boolean) => void
  openVersions?: (ids: string[]) => void
  boardFile?: string | null
}) {
  const proposals = usePendingProposals(editor)
  const shown = useSyncExternalStore(editor.subscribe, () => editor.pendingShown(), notShown)
  const [ticks, setTicks] = useState<ReadonlySet<string>>(() => new Set())
  // T59: what Accept answered for rows it could not apply, shown while the list is the one it answered on.
  const [said, setSaid] = useState<{ list: readonly PendingProposal[]; byKey: ReadonlyMap<string, string> } | null>(null)
  const panel = useRef<HTMLElement>(null)
  const focused = useRef<Focused | null>(null)
  const order = useRef<string[]>([])

  // T57: the highlight goes when the panel closes.
  useEffect(() => () => editor.clearPendingHighlight(), [editor])

  // T62: the one move of focus. When the control holding it left with its row (or proposal), it goes to the same
  // control of the next one, or of the one before when it was the last, or to the panel when nothing is left.
  useLayoutEffect(() => {
    const before = order.current
    const keys = proposals.flatMap((p) => [p.proposal.id, ...p.rows.map((r) => rowKey(p.proposal.id, r.n))])
    order.current = keys
    const f = focused.current
    const el = panel.current
    if (!f || !el || keys.includes(f.key)) return
    const active = document.activeElement
    if (active && active !== document.body && active !== document.documentElement && active.isConnected) return // the focus is somewhere else
    const isRow = f.key.includes(':')
    const same = (k: string) => k.includes(':') === isRow && keys.includes(k)
    const at = before.indexOf(f.key)
    const next = before.slice(at + 1).find(same) ?? before.slice(0, Math.max(0, at)).reverse().find(same)
    const holder = next === undefined ? null : el.querySelector<HTMLElement>(`[data-key="${CSS.escape(next)}"]`)
    const target = holder ? (f.ctl === 'row' ? holder : holder.querySelector<HTMLElement>(`[data-ctl="${f.ctl}"]`) ?? holder) : el
    target.focus()
  }, [proposals])

  // A press elsewhere (on the canvas) leaves the panel: no focus is moved back into it after.
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !panel.current?.contains(e.target)) focused.current = null
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [])

  // A39, T58: every Accept and Reject is off while no decision can be made: before load, on a read-only board,
  // while a gesture is held or a crop is open.
  const off = !canDecideIn(state)
  const tickedOf = (p: PendingProposal) => p.rows.filter((r) => ticks.has(rowKey(p.proposal.id, r.n))).map((r) => r.n)
  const live = new Set(proposals.flatMap((p) => p.rows.map((r) => rowKey(p.proposal.id, r.n))))
  // T61: a tick leaves with its row.
  const keep = (next: Set<string>) => new Set([...next].filter((k) => live.has(k)))

  const answered = (pid: string, result: Decided) => {
    if (result.notApplied.length === 0) return
    setSaid({ list: editor.pendingProposals(), byKey: new Map(result.notApplied.map((x) => [rowKey(pid, x.n), x.why])) })
  }
  const accept = async (pid: string, rows?: readonly number[]) => answered(pid, await editor.acceptProposal(pid, rows))
  const reject = async (pid: string, rows?: readonly number[]) => void (await editor.rejectProposal(pid, rows))

  const onFocus = (e: ReactFocusEvent<HTMLElement>) => {
    const t = e.target as HTMLElement
    const holder = t.closest<HTMLElement>('[data-key]')
    const ctl = t.dataset.ctl ?? (t === holder ? 'row' : undefined)
    focused.current = holder && ctl ? { key: holder.dataset.key!, ctl } : null
  }
  const onBlur = (e: ReactFocusEvent<HTMLElement>) => {
    // Tabbing out of the panel: nothing to put back. A focused control removed with its row blurs with no next target.
    if (e.relatedTarget instanceof Node && !panel.current?.contains(e.relatedTarget)) focused.current = null
  }
  // Like every panel, the canvas's shortcuts work from it (`resolveShortcut` holds them back only from fields).
  // Escape closes it and does nothing else; Space and Enter on a row, a tick box or a button do their own job only.
  // T68: a key held down repeats nothing: Enter would press each button the focus moves on to (T62).
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) onClose(true) // Holding Escape after dismissing a preview leaves the panel open.
    } else if (ownsKey(e)) {
      if (e.repeat) e.preventDefault()
      e.stopPropagation()
    }
  }
  const onKeyUp = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' || ownsKey(e)) e.stopPropagation()
  }

  const showSaid = said !== null && said.list === proposals ? said.byKey : null

  return (
    <aside
      ref={panel}
      id={id}
      className="floating proposals"
      aria-label="Proposals"
      tabIndex={-1}
      data-clipboard="selection"
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      <div className="proposals-head">
        <h2 className="proposals-title">Proposals</h2>
        <label className="proposals-switch">
          <input type="checkbox" checked={shown} onChange={(e) => editor.setPendingShown(e.currentTarget.checked)} />
          Show on canvas
        </label>
      </div>
      {proposals.length === 0 ? (
        <p className="proposals-empty">Nothing waiting.</p>
      ) : (
        <div className="proposals-list">
          {proposals.map((p) => {
            const pid = p.proposal.id
            const ticked = tickedOf(p)
            const asked = ticked.length > 0 ? p.rows.filter((r) => ticked.includes(r.n)) : p.rows
            const acceptOff = off || !asked.some((r) => r.status.state === 'pending')
            return (
              <section key={pid} className="proposal" data-proposal={pid} data-key={pid}>
                <div className="proposal-head">
                  <span className="proposal-author">{p.proposal.model ?? p.proposal.author.name}</span>
                  {openVersions && <button className="text-btn view-version" onClick={() => openVersions([pid])}>View version</button>}
                  <time className="proposal-time" dateTime={new Date(p.proposal.at).toISOString()}>
                    {timeOf(p.proposal.at)}
                  </time>
                </div>
                {p.proposal.supersedes && <p className="proposal-combined">{combinedWords(p.proposal.supersedes.length)}</p>}
                <p className="proposal-reason">{p.proposal.reason}</p>
                {boardFile && p.proposal.preview?.overview && (
                  <ProposalPreview key={boardFile} boardFile={boardFile} boardId={p.proposal.board} pid={pid} hasClose={!!p.proposal.preview.close} />
                )}
                {!!p.proposal.warnings?.length && (
                  <ul className="proposal-warnings" aria-label="Warnings">
                    {p.proposal.warnings.map((warning, i) => <li key={i}>{warning}</li>)}
                  </ul>
                )}
                <Provenance proposal={p.proposal} />
                <ol className="proposal-rows">
                  {p.rows.map((row) => {
                    const item = p.proposal.items.find((i) => i.n === row.n)
                    if (!item) return null
                    const key = rowKey(pid, row.n)
                    const status = statusSentence(row)
                    const answer = showSaid?.get(key)
                    return (
                      <ProposalRowView
                        key={key}
                        pid={pid}
                        proposal={p.proposal}
                        rowKey={key}
                        item={item}
                        row={row}
                        status={status}
                        answer={answer !== status ? answer : undefined}
                        ticked={ticks.has(key)}
                        off={off}
                        onTick={(on) =>
                          setTicks((was) => {
                            const next = new Set(was)
                            if (on) next.add(key)
                            else next.delete(key)
                            return keep(next)
                          })
                        }
                        onReveal={() => editor.revealPendingRow(pid, row.n)}
                        onAccept={() => void accept(pid, [row.n])}
                        onReject={() => void reject(pid, [row.n])}
                      />
                    )
                  })}
                </ol>
                <div className="proposal-actions">
                  <OffButton className="secondary-btn proposal-btn" ctl="accept-many" off={acceptOff} onPress={() => void accept(pid, ticked.length > 0 ? ticked : undefined)}>
                    {ticked.length > 0 ? 'Accept ticked' : 'Accept all'}
                  </OffButton>
                  <OffButton className="secondary-btn proposal-btn" ctl="reject-many" off={off} onPress={() => void reject(pid, ticked.length > 0 ? ticked : undefined)}>
                    {ticked.length > 0 ? 'Reject ticked' : 'Reject all'}
                  </OffButton>
                </div>
              </section>
            )
          })}
        </div>
      )}
    </aside>
  )
}


/** Where a proposal comes from, folded. Left out when nothing beyond its author is known; what is unknown is left out too. */
function Provenance({ proposal }: { proposal: ListedProposal }) {
  const { author, model, checks, contributors, run } = proposal
  if (!model && !checks && !contributors) return null
  const client = model && author.name !== model ? author.name : null
  return (
    <details className="proposal-details">
      <summary data-ctl="details">Details</summary>
      <dl>
        {contributors && (
          <>
            <dt>Made from</dt>
            {contributors.map((from) => (
              <dd key={from.id}>
                {from.model ?? from.agent}
                {from.model && from.agent !== from.model && ` · ${from.agent}`}
                <Session run={from.run} />
              </dd>
            ))}
          </>
        )}
        {client && (
          <>
            <dt>Client</dt>
            <dd>{client}</dd>
          </>
        )}
        {checks && (
          <>
            <dt>Preview checks</dt>
            <dd>Passed</dd>
          </>
        )}
        <dt>Session</dt>
        <dd title={run}>{run.slice(0, 8)}</dd>
      </dl>
    </details>
  )
}

/** Tells two sessions of the same agent apart. */
const Session = ({ run }: { run: string }) => <span className="proposal-session" title={run}>{run.slice(0, 8)}</span>

function ProposalPreview({ boardFile, boardId, pid, hasClose }: { boardFile: string; boardId: string; pid: string; hasClose: boolean }) {
  const [view, setView] = useState<'close' | 'overview'>(hasClose ? 'close' : 'overview')
  const [mode, setMode] = useState<'inline' | 'expanded'>('inline')
  const [failedViews, setFailedViews] = useState<ReadonlySet<'close' | 'overview'>>(() => new Set())
  const opener = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)

  const closeAvailable = hasClose && !failedViews.has('close')
  const overviewAvailable = !failedViews.has('overview')
  const activeView: 'close' | 'overview' | null =
    view === 'close' ? (closeAvailable ? 'close' : overviewAvailable ? 'overview' : null)
      : (overviewAvailable ? 'overview' : closeAvailable ? 'close' : null)

  useLayoutEffect(() => {
    if (mode !== 'expanded' || !activeView) return
    const el = dialog.current!
    el.showModal()
    closeButton.current?.focus({ preventScroll: true })
    return () => { if (el.open) el.close() }
  }, [mode, activeView])

  if (!activeView) return null
  const close = () => {
    dialog.current?.close()
    setMode('inline')
    // Overlays prevents mouse presses from focusing buttons, so the browser may have a different opener.
    opener.current?.focus({ preventScroll: true })
  }
  const failed = () => {
    const next = new Set(failedViews)
    next.add(activeView)
    const fallback = activeView === 'close' ? (next.has('overview') ? null : 'overview') : (hasClose && !next.has('close') ? 'close' : null)
    const preview = opener.current?.closest('.proposal-preview')
    const hadFocus = !!preview?.contains(document.activeElement)
    if (!fallback) {
      // Only move focus if the control that has it is about to disappear with this picture.
      if (hadFocus) {
        dialog.current?.close()
        preview!.closest('aside')?.focus({ preventScroll: true })
      }
      setMode('inline')
    } else {
      if (hadFocus && document.activeElement?.closest('.proposal-preview-views')) {
        // The view switch group will unmount once only one view remains; keep focus inside the active container.
        ;(mode === 'expanded' ? closeButton.current : opener.current)?.focus({ preventScroll: true })
      }
      setView(fallback)
    }
    setFailedViews(next)
  }
  const views = closeAvailable && overviewAvailable && (
    <div className="proposal-preview-views" role="group" aria-label="Preview">
      <button type="button" aria-pressed={activeView === 'close'} onClick={() => setView('close')}>Close view</button>
      <button type="button" aria-pressed={activeView === 'overview'} onClick={() => setView('overview')}>Overview</button>
    </div>
  )
  const picture = (
    <img key={activeView} src={proposalPreviewUrl(boardFile, pid, activeView, boardId)} draggable={false}
      alt={activeView === 'close' ? 'Close view of proposed changes' : 'Overview of proposed changes'}
      onError={failed} />
  )
  return (
    <div className="proposal-preview">
      {views}
      <button type="button" className="proposal-preview-open" ref={opener} aria-label="Enlarge proposal preview"
        aria-haspopup="dialog" onClick={() => setMode('expanded')}>
        {picture}
      </button>
      {mode === 'expanded' && (
        <dialog ref={dialog} className="proposal-lightbox" role="dialog" aria-modal="true" aria-label="Proposal preview"
          data-clipboard="own"
          onCancel={e => { e.preventDefault(); close() }}
          onClick={e => { if (e.target === e.currentTarget) close() }}
          onKeyUp={e => e.stopPropagation()}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Escape') {
              e.preventDefault()
              close()
            } else if (e.repeat && ownsKey(e)) e.preventDefault()
          }}>
          <div className="proposal-lightbox-bar">
            {views}
            <button type="button" className="secondary-btn" ref={closeButton} onClick={close}>Close</button>
          </div>
          {picture}
        </dialog>
      )}
    </div>
  )
}

/** One row (T56, T57, T59, T61): its number, tick box, sentence, words, notes and buttons. */
function ProposalRowView(props: {
  pid: string
  proposal: Proposal
  rowKey: string
  item: ProposalItem
  row: PendingRow
  status: string | undefined
  answer: string | undefined
  ticked: boolean
  off: boolean
  onTick: (on: boolean) => void
  onReveal: () => void
  onAccept: () => void
  onReject: () => void
}) {
  const { pid, rowKey: key, item, row, status, answer, ticked, off } = props
  const n = row.n
  const proposed = proposedWords(item)
  const accept = acceptWith(props.proposal, item) // T65
  const now = nowWords(item, row)
  const fromControl = (e: { target: EventTarget }) => e.target instanceof Element && e.target.closest('input, button, label') !== null
  // T57: pressing a row anywhere but on its tick box and buttons; Enter and Space on the focused row.
  const onClick = (e: ReactMouseEvent<HTMLLIElement>) => {
    if (!fromControl(e)) props.onReveal()
  }
  const onKeyDown = (e: ReactKeyboardEvent<HTMLLIElement>) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    if (!e.repeat) props.onReveal() // T68
  }
  return (
    <li
      className={`proposal-row${row.status.state === 'out-of-date' ? ' is-stale' : ''}`}
      data-proposal={pid}
      data-n={n}
      data-key={key}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <div className="proposal-row-head">
        <input type="checkbox" data-ctl="tick" aria-label={`Change ${n}`} checked={ticked} onChange={(e) => props.onTick(e.currentTarget.checked)} />
        <span className="proposal-row-n">{n}</span>
        <span className="proposal-row-says">{sentenceOf(props.proposal, item)}</span>
      </div>
      {proposed !== undefined && <Words label="Proposed" words={proposed} />}
      {now !== undefined && <Words label="Now" words={now} />}
      {status !== undefined && <p className="proposal-row-note">{status}</p>}
      {answer !== undefined && <p className="proposal-row-note proposal-row-answer">{answer}</p>}
      <div className="proposal-row-actions">
        <OffButton className="text-btn proposal-btn" ctl="accept" label={accept.name} off={off || row.status.state !== 'pending'} onPress={props.onAccept}>
          {accept.words}
        </OffButton>
        <OffButton className="text-btn proposal-btn" ctl="reject" label={`Reject change ${n}`} off={off} onPress={props.onReject}>
          Reject
        </OffButton>
      </div>
    </li>
  )
}

/** Proposed or present words, whole and as text (A35); a long text scrolls inside its own box. */
function Words({ label, words }: { label: string; words: string }) {
  return (
    <div className="proposal-words">
      <span className="proposal-words-label">{label}</span>
      <pre className="proposal-words-text">{words}</pre>
    </div>
  )
}

/**
 * A button that, when off, stays in the page and in the keyboard's order, says it is off and takes no press
 * (T58). `aria-disabled` rather than `disabled`, so the focus can stay on it (T62). T68: it acts only on a
 * press that began on it: the second click of a double-click (`detail` 2 and up) presses nothing, as the
 * button under the pointer may have moved there with the row the first click decided. A press from the
 * keyboard or assistive technology has `detail` 0.
 */
function OffButton({ className, ctl, label, off, onPress, children }: { className: string; ctl: string; label?: string; off: boolean; onPress: () => void; children: string }) {
  return (
    <button
      type="button"
      className={className}
      data-ctl={ctl}
      aria-label={label}
      aria-disabled={off || undefined}
      onClick={(e) => {
        if (!off && e.detail <= 1) onPress()
      }}
    >
      {children}
    </button>
  )
}
