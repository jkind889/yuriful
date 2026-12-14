import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { canDecideIn, type Editor, type EditorState, type PendingProposal } from '../editor/Editor.ts'
import type { HistoryLine } from '../persistence/vaultApi.ts'
import { CloseIcon, FitIcon, MinusIcon, PlusIcon } from './icons.tsx'
import { usePendingProposals } from './ProposalPanel.tsx'
import type { RequestBoard } from './RequestCards.tsx'
import { savedBy, versionViews, type VersionViews } from './versionViews.ts'
import { VersionSheet, type DrawnVersion } from './VersionSheet.tsx'
import './versions.css'

interface Props {
  editor: Editor
  state: EditorState
  board: RequestBoard
  initial: NonNullable<RequestBoard['versions']>
  error: string
  ask(ids: string[], words: string): Promise<boolean>
}

const when = (at: number) => new Date(at).toLocaleString(undefined, {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
})

export function Versions(props: Props) {
  const { board, editor, state, initial } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const accepted = useRef(false)
  const pending = usePendingProposals(editor)
  const [history, setHistory] = useState(() => !initial.ids.length && !pending.length)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [edition, refresh] = useState(0)
  const [chosen, setChosen] = useState(() => initial.ids.find(id => pending.some(p => p.proposal.id === id)) ?? pending[0]?.proposal.id)
  const [direction, setDirection] = useState('')
  const [scope, setScope] = useState(initial.selection.length ? 'selection' : 'board')
  const [notice, setNotice] = useState('')
  const canAsk = canDecideIn(state) && !!state.layers.length
  const close = () => {
    if (busy) return
    if (asking) setAsking(false)
    else board.closeVersions()
  }

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    // Tab can move to the address bar. A key sent to the page body while
    // focus returns must not edit the selected card behind this dialog.
    const guard = (e: Event) => {
      if (e.target instanceof Node && !el.contains(e.target)) e.stopPropagation()
    }
    const events = ['keydown', 'keyup', 'cut', 'copy', 'paste']
    for (const event of events) document.addEventListener(event, guard, true)
    return () => {
      for (const event of events) document.removeEventListener(event, guard, true)
      el.close()
      // A dialog normally restores the opener. A request card keeps its own
      // keys, so return to the board’s Versions button after applying a change.
      if (accepted.current) document.querySelector<HTMLButtonElement>('.versions-toggle')?.focus({ preventScroll: true })
    }
  }, [])

  async function send() {
    if (busy || !canAsk) return
    setBusy(true)
    setNotice('')
    try {
      const { frames, objects } = editor.versionBoard()
      const ids = scope === 'selection' ? initial.selection : [...frames, ...objects].map(r => r.id)
      const words = direction.trim() || 'Try three distinct arrangements with these pictures and words.'
      if (await props.ask(ids, words)) board.closeVersions()
      else setNotice('Check the items on the board and try again.')
    } finally { setBusy(false) }
  }

  return createPortal(<dialog className={'versions' + (asking ? ' is-asking' : '')} ref={dialog}
    aria-label={asking ? 'Ask for 3 arrangements' : 'Versions'} data-clipboard="selection"
    onCancel={e => { e.preventDefault(); close() }}
    onKeyDown={e => e.stopPropagation()} onKeyUp={e => e.stopPropagation()}
    onCopy={e => e.stopPropagation()} onPaste={e => e.stopPropagation()} onCut={e => e.stopPropagation()}
    onDragOver={e => e.preventDefault()} onDrop={e => e.preventDefault()}>
    <header className="versions-bar">
      <div className="versions-heading"><h2>{asking ? 'Ask for 3 arrangements' : 'Versions'}</h2>
        {!asking && <span title={state.title}>{state.title}</span>}
      </div>
      {!asking && <div className="versions-switch" role="group" aria-label="Version source">
        <button disabled={busy} aria-pressed={!history} onClick={() => setHistory(false)}>Proposals{pending.length > 0 && <span>{pending.length}</span>}</button>
        <button disabled={busy} aria-pressed={history} onClick={() => setHistory(true)}>History</button>
      </div>}
      <div className="versions-tools">
        {!asking && <button className="secondary-btn versions-ask" disabled={busy || !canAsk}
          onClick={() => { setNotice(''); setAsking(true) }}>Ask for 3 arrangements</button>}
        <button className="icon-btn" aria-label={asking ? 'Back to versions' : 'Close versions'} disabled={busy} onClick={close}><CloseIcon /></button>
      </div>
    </header>
    {asking ? <form className="versions-request" onSubmit={e => { e.preventDefault(); void send() }}>
      <p>An agent can pick up this request and send back three proposals for you to compare.</p>
      {initial.selection.length > 0 && <label>Arrange
        <select value={scope} onChange={e => setScope(e.target.value)} disabled={busy}>
          <option value="selection">Selection ({initial.selection.length})</option>
          <option value="board">Whole board</option>
        </select>
      </label>}
      <label>Creative direction <span>(optional)</span>
        <textarea autoFocus rows={4} maxLength={2000} value={direction} onChange={e => setDirection(e.target.value)}
          disabled={busy} placeholder="Try a quiet grid, a dense collage and a magazine spread." />
      </label>
      {notice && <div role="alert">{props.error || notice}</div>}
      <footer><button type="button" className="text-btn" disabled={busy} onClick={close}>Cancel</button>
        <button className="primary-btn" disabled={!canAsk || busy}>{busy ? 'Posting…' : 'Post request'}</button></footer>
    </form> : <Comparison key={edition} {...props} pending={pending} history={history} chosen={chosen}
      onAccepted={() => { accepted.current = true; board.closeVersions() }}
      applying={busy} setApplying={setBusy} choose={setChosen} refresh={() => refresh(n => n + 1)} />}
  </dialog>, document.body)
}

interface ComparisonProps extends Props {
  pending: readonly PendingProposal[]
  history: boolean
  chosen?: string
  applying: boolean
  setApplying(value: boolean): void
  onAccepted(): void
  choose(id: string): void
  refresh(): void
}

function Comparison({ editor, state, board, initial, pending, history, chosen, choose, refresh, applying, setApplying, onAccepted }: ComparisonProps) {
  const [views] = useState(() => versionViews(editor, board))
  const [entries, setEntries] = useState<HistoryLine[] | null>(null)
  const [problem, setProblem] = useState('')
  const [at, move] = useState<number | null>(null)
  const [compare, setCompare] = useState(!history)
  const [reference, setReference] = useState('')
  const [left, setLeft] = useState<DrawnVersion | null>(null)
  const [right, setRight] = useState<DrawnVersion | null>(null)
  const [notice, setNotice] = useState('')
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  useEffect(() => {
    if (!history || entries) return
    const controller = new AbortController()
    const { signal } = controller
    void views.history(signal).then(list => {
      if (!signal.aborted) setEntries(list)
    }, error => {
      if (!signal.aborted) setProblem(error instanceof Error ? error.message : 'Could not read the saved changes.')
    })
    return () => controller.abort()
  }, [history, views, entries])

  const ordered = initial.ids.length > 1
    ? [...pending.filter(p => initial.ids.includes(p.proposal.id)).sort((a, b) => initial.ids.indexOf(a.proposal.id) - initial.ids.indexOf(b.proposal.id)),
      ...pending.filter(p => !initial.ids.includes(p.proposal.id))]
    : pending
  const selected = ordered.find(p => p.proposal.id === chosen) ?? (!chosen ? ordered[0] : undefined)
  const index = at ?? (entries?.length ?? 0) - 1
  const save = entries?.[index]
  const active = history ? save ? index : undefined : selected?.proposal.id
  const ref = reference !== active && ordered.some(p => p.proposal.id === reference) ? reference : ''
  const a = compare && left?.page === (ref || null) ? left : null
  const b = right?.page === active ? right : null
  const shown = b?.preview
  const plan = shown?.plan
  const count = plan?.result?.applied.length ?? 0
  const cannot = !canDecideIn(state) || applying || !count || !!notice
  const empty = history ? problem || (entries ? 'No changes saved on this computer yet.' : 'Loading history…')
    : pending.length ? 'This proposal has closed. Choose another below.' : 'No proposals waiting.'
  const select = (id: string) => {
    if (id === active) return
    setNotice('')
    setRight(null)
    if (id === reference) setReference('')
    choose(id)
  }

  async function accept() {
    if (!shown || cannot || shown.id !== active) return
    setApplying(true)
    try {
      const answer = await editor.acceptProposal(shown.id, undefined, shown)
      if (answer.applied.length) onAccepted()
      else setNotice('The board or proposal changed. Refresh to see it before accepting.')
    } catch {
      setNotice('Could not accept this version. Refresh to check the board.')
    } finally { setApplying(false) }
  }

  return <>
    <div className="versions-viewbar">
      <label><input type="checkbox" disabled={applying} checked={compare} onChange={e => setCompare(e.target.checked)} /> Compare</label>
      {compare && <select aria-label="Compare with" disabled={applying} value={ref} onChange={e => setReference(e.target.value)}>
        <option value="">Current board</option>
        {ordered.map(({proposal: p}) => <option key={p.id} value={p.id} disabled={p.id === active}>{p.reason}</option>)}
      </select>}
      <div className="versions-zoom">
        <button aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(z => Math.max(1, z / 1.5))}><MinusIcon /></button>
        <button aria-label="Fit boards" title="Fit boards" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }) }}>{zoom === 1 ? <FitIcon /> : Math.round(zoom * 100) + '%'}</button>
        <button aria-label="Zoom in" disabled={zoom >= 6} onClick={() => setZoom(z => Math.min(6, z * 1.5))}><PlusIcon /></button>
      </div>
      <button className="text-btn" disabled={applying} onClick={refresh}>Refresh</button>
    </div>
    <div className="versions-stage">
      {compare && <section className="version-pane" aria-label="Reference">
        <header>
          <strong>{ordered.find(p => p.proposal.id === ref)?.proposal.reason ?? 'Current board'}</strong>
          {!!a?.preview?.plan.notApplied.length && <span title={a.preview.plan.notApplied[0]!.why}>{a.preview.plan.notApplied.length} unavailable</span>}
        </header>
        <VersionSheet key={ref} views={views} page={ref || null} zoom={zoom} pan={pan} setPan={setPan}
          region={a?.region} other={b?.region} onReady={setLeft} />
      </section>}
      <section className="version-pane" aria-label="Preview">
        {active !== undefined ? <>
          <header>{history && save
            ? <><strong>{when(save.at)}</strong><span>{savedBy(save)}</span></>
            : <><strong title={selected?.proposal.reason}>{selected?.proposal.reason}</strong><span>{selected?.proposal.author.name}</span></>}
          </header>
          <VersionSheet key={typeof active + active} views={views} page={active} zoom={zoom} pan={pan} setPan={setPan}
            region={b?.region} other={a?.region} onReady={setRight} />
        </> : <div className="versions-empty" role="status">{empty}</div>}
      </section>
    </div>
    {history ? <HistoryBar entries={entries} index={index} move={move} /> :
      <><div className="versions-strip" aria-label="Waiting proposals">
        {ordered.map(({proposal: p}) => <Option key={p.id} views={views} id={p.id} reason={p.reason} agent={p.author.name}
          selected={active === p.id} choose={select} disabled={applying} />)}
      </div>
      <footer className="versions-footer">
        <div role="status">{notice || (plan && <>{count === 1 ? '1 change' : count + ' changes'}{plan.deleting && ', including a deletion'}
          {plan.notApplied.length > 0 && <span> · {plan.notApplied.length} unavailable. {plan.notApplied[0]!.why}</span>}</>)}</div>
        {selected && <button className="primary-btn" disabled={cannot} onClick={() => void accept()}>
          {applying ? 'Accepting…' : plan?.notApplied.length && count ? 'Accept ' + count + (count === 1 ? ' change' : ' changes') : 'Accept version'}
        </button>}
      </footer></>}
  </>
}

function Option({ views, id, reason, agent, selected, choose, disabled }: {
  views: VersionViews; id: string; reason: string; agent: string; selected: boolean; choose(id: string): void; disabled: boolean
}) {
  const button = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (selected) button.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])
  return <button ref={button} aria-pressed={selected} disabled={disabled} onClick={() => choose(id)} title={reason}>
    <VersionSheet views={views} page={id} small />
    <span><strong>{reason}</strong><small>{agent}</small></span>
  </button>
}

function HistoryBar({ entries, index, move }: { entries: HistoryLine[] | null; index: number; move(index: number): void }) {
  const entry = entries?.[index]
  if (!entries || !entry) return null
  return <footer className="version-history">
    <div><strong>Save {index + 1} of {entries.length}</strong><span>On this computer</span></div>
    <button className="icon-btn" aria-label="Previous save" disabled={index === 0} onClick={() => move(index - 1)}>‹</button>
    <input type="range" aria-label="Saved changes" min={0} max={entries.length - 1} value={index}
      aria-valuetext={when(entry.at) + ' · ' + savedBy(entry)} disabled={entries.length < 2}
      onChange={e => move(e.currentTarget.valueAsNumber)} />
    <button className="icon-btn" aria-label="Next save" disabled={index === entries.length - 1} onClick={() => move(index + 1)}>›</button>
    <button className="text-btn" disabled={index === entries.length - 1} onClick={() => move(entries.length - 1)}>Latest</button>
  </footer>
}
