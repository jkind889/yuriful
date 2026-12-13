import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { SETTLE_ON_LEAVE } from '../editor/settleOnLeave.ts'
import { addressOf } from '../model/boardAddress.ts'
import { VAULT_HEADER } from '../persistence/vaultApi.ts'
import { CloseIcon } from './icons.tsx'
import './imageDetails.css'

/**
 * Image details on a folder board (agent canvas spec rules 11 to 13, 30 and 76): a picture's source,
 * main colours, the owner's own description and the agent's, kept apart; and the pictures that look
 * like it. Everything here lives in the picture's companion file through the server: nothing changes
 * the board, so nothing enters the board's undo history.
 */

/** The longest owner description, in characters (plain text). */
export const OWNER_LIMIT = 2000
/** How long typing rests before the description is saved. */
export const SAVE_PAUSE_MS = 700
/** After this long without an answer, Find similar says the picture model may be starting. */
export const SLOW_SEARCH_MS = 4000

export interface ImageDetailsData {
  owner: string
  agent: string
  source: string
  colours: string[]
  revision: string
}

export interface SimilarMatch {
  file: string
  title: string
  item: string
  asset: string
  description: string
  thumbnail: string
  score: number
}

export interface SimilarResult {
  matches: SimilarMatch[]
  skipped: number
}

type Fetch = typeof fetch

async function call<T>(fetchFn: Fetch, url: string, vault: string | undefined, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await fetchFn(url, {
      ...init,
      cache: 'no-store',
      headers: { Accept: 'application/json', ...(init.body !== undefined && { 'Content-Type': 'application/json' }), ...(vault && { [VAULT_HEADER]: vault }) },
    })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw Error('Could not reach Yuriful.', { cause: e })
  }
  const result = (await res.json().catch(() => null)) as ({ ok?: boolean; detail?: unknown } & T) | null
  if (!res.ok || !result || result.ok !== true) throw Error(typeof result?.detail === 'string' && result.detail ? result.detail : 'Could not reach Yuriful.')
  return result
}

const detailsUrl = (asset: string) => '/api/images/details?asset=' + encodeURIComponent(asset)

export const loadDetails = (asset: string, vault?: string, fetchFn: Fetch = fetch, signal?: AbortSignal) =>
  call<{ details: ImageDetailsData }>(fetchFn, detailsUrl(asset), vault, { signal }).then(r => r.details)

export const saveOwnerDescription = (asset: string, owner: string, revision: string, vault?: string, fetchFn: Fetch = fetch) =>
  // keepalive: a save started as the person follows a link to another board still arrives.
  call<{ details: ImageDetailsData }>(fetchFn, detailsUrl(asset), vault, { method: 'POST', body: JSON.stringify({ owner, revision }), keepalive: true }).then(r => r.details)

export const findSimilar = (asset: string, vault?: string, fetchFn: Fetch = fetch, signal?: AbortSignal) =>
  call<SimilarResult>(fetchFn, '/api/images/similar', vault, { method: 'POST', body: JSON.stringify({ asset }), signal })
    .then(r => ({ matches: r.matches, skipped: r.skipped }))

/** Where a match opens: its board, with the item brought to the middle and selected (step 4e, R43). */
export const matchAddress = (m: Pick<SimilarMatch, 'file' | 'item'>) => `${addressOf(m.file)}#${encodeURIComponent(m.item)}`

/** The matches to show: best first, without the picture itself. */
export const shownMatches = (matches: readonly SimilarMatch[], self: { file: string; item: string }) =>
  matches.filter(m => !(m.file === self.file && m.item === self.item)).sort((a, b) => b.score - a.score)

/** A board file as a person names it. */
export const boardName = (file: string) => file.replace(/\.board\.jsonl$/i, '').split('/').pop() || file

export type DraftStatus = 'saved' | 'waiting' | 'saving' | 'failed'

export interface DraftState {
  text: string
  status: DraftStatus
  error: string
}

/**
 * The owner's description while it is typed. It saves after a pause, on leaving the field and when
 * the panel closes; typing during a save is saved next. A failed save keeps the words, says why, and
 * saves again only when asked, after reading the picture's current revision. Drafts outlive the panel
 * (see `ownerDraft`), so words not yet saved come back when the panel opens again.
 */
export class OwnerDraft {
  private state: DraftState
  private saved: string
  private timer: ReturnType<typeof setTimeout> | null = null
  private saving = false
  private listeners = new Set<() => void>()

  constructor(
    readonly asset: string,
    private revision: string,
    saved: string,
    private readonly send: (owner: string, revision: string) => Promise<ImageDetailsData>,
    private readonly reload: () => Promise<ImageDetailsData>,
    private readonly onDetails: (details: ImageDetailsData) => void = () => {},
  ) {
    this.saved = saved
    this.state = { text: saved, status: 'saved', error: '' }
  }

  get = (): DraftState => this.state
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  get dirty() {
    return this.state.text !== this.saved
  }

  get needsLeaveWarning() {
    // A pending write can replace the old text even if the user just
    // restored it. The displayed status then reads "waiting" for the undo.
    return this.saving || this.dirty || this.state.status === 'saving'
  }

  private set(next: Partial<DraftState>) {
    this.state = { ...this.state, ...next }
    for (const l of this.listeners) l()
  }

  /** Newer details from the server while nothing is waiting to be saved: the field follows them. */
  adopt(details: ImageDetailsData) {
    // Words waiting to be saved keep the revision they were typed on, so a change made elsewhere is not overwritten unasked.
    if (this.dirty || this.saving || this.state.status === 'failed') return
    this.revision = details.revision
    this.saved = details.owner
    this.set({ text: details.owner, status: 'saved', error: '' })
  }

  type(text: string) {
    const clipped = text.slice(0, OWNER_LIMIT)
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (clipped === this.saved && !this.saving) return this.set({ text: clipped, status: 'saved', error: '' })
    this.set({ text: clipped, status: this.state.status === 'failed' ? 'failed' : 'waiting' })
    if (this.state.status !== 'failed') this.timer = setTimeout(() => void this.flush(), SAVE_PAUSE_MS)
  }

  /** Saves now if anything is waiting. Resolves once the words typed so far are saved, or the save failed. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.saving || this.state.status === 'failed' || !this.dirty) return
    this.saving = true
    const text = this.state.text
    this.set({ status: 'saving', error: '' })
    try {
      const details = await this.send(text, this.revision)
      this.revision = details.revision
      this.saved = text
      this.onDetails(details)
      this.saving = false
      if (this.dirty) return this.flush()
      this.set({ status: 'saved' })
    } catch (e) {
      this.saving = false
      this.set({ status: 'failed', error: e instanceof Error ? e.message : 'Could not save the description.' })
    }
  }

  /** After a failed save: read the current revision, keep the words typed, and save them. */
  async retry(): Promise<void> {
    if (this.state.status !== 'failed') return
    this.set({ status: 'saving', error: '' })
    try {
      const details = await this.reload()
      this.revision = details.revision
      this.onDetails(details)
    } catch (e) {
      return this.set({ status: 'failed', error: e instanceof Error ? e.message : 'Could not save the description.' })
    }
    this.set({ status: 'waiting' })
    if (!this.dirty) return this.set({ status: 'saved' })
    return this.flush()
  }
}

/** One draft per picture and folder for the life of the tab: unsaved words survive closing the panel. */
const drafts = new Map<string, OwnerDraft>()
export const draftKey = (asset: string, vault?: string) => `${vault ?? ''}\n${asset}`
export function ownerDraft(key: string, make: () => OwnerDraft): OwnerDraft {
  const found = drafts.get(key)
  if (found) return found
  const made = make()
  drafts.set(key, made)
  return made
}
// A closed panel can still have a save in flight or a failed draft.
// Warn until every edit has settled, including words typed during a save.
export function guardDescriptionDrafts() {
  const beforeLeave = (event: BeforeUnloadEvent) => {
    for (const draft of drafts.values()) {
      if (!draft.needsLeaveWarning) continue
      void draft.flush()
      event.preventDefault()
      event.returnValue = ''
    }
  }
  window.addEventListener('beforeunload', beforeLeave)
  return () => window.removeEventListener('beforeunload', beforeLeave)
}

/** Tests only. */
export const forgetDrafts = () => drafts.clear()

const isLink = (s: string) => /^https?:\/\//i.test(s)

type Loaded = { kind: 'loading' } | { kind: 'failed'; error: string } | { kind: 'ready'; details: ImageDetailsData }
type Similar = { kind: 'idle' } | { kind: 'searching'; slow: boolean } | { kind: 'failed'; error: string } | ({ kind: 'done' } & SimilarResult)

export interface ImageDetailsTarget {
  /** The image item on this board. */
  id: string
  asset: string
  name: string
}

/**
 * The panel, keyed by its image and picture by the caller, so a new target starts afresh. It stays with the image it was opened for: following a match on this board selects the
 * match and leaves the list in place. `editable` is false while the board is read-only.
 */
export function ImageDetailsPanel({ target, board, vault, editable, beside, onClose }: {
  target: ImageDetailsTarget
  /** The open board's file. */
  board: string
  vault?: string
  editable: boolean
  /** The proposals panel is open in the usual place, so this one sits further left. */
  beside: boolean
  onClose: () => void
}) {
  const { asset } = target
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [similar, setSimilar] = useState<Similar>({ kind: 'idle' })
  const [draft, setDraft] = useState<OwnerDraft | null>(null)
  const search = useRef<AbortController | null>(null)
  const panel = useRef<HTMLElement>(null)

  useEffect(() => {
    const abort = new AbortController()
    loadDetails(asset, vault, fetch, abort.signal).then(details => {
      const key = draftKey(asset, vault)
      const d = ownerDraft(key, () => new OwnerDraft(
        asset, details.revision, details.owner,
        (owner, revision) => saveOwnerDescription(asset, owner, revision, vault),
        () => loadDetails(asset, vault),
      ))
      d.adopt(details)
      setDraft(d)
      setLoaded({ kind: 'ready', details })
    }, (e: unknown) => {
      if (!abort.signal.aborted) setLoaded({ kind: 'failed', error: e instanceof Error ? e.message : 'Could not read this picture’s details.' })
    })
    return () => abort.abort()
  }, [asset, vault, attempt])

  // Leaving the picture, or closing, saves what was typed.
  useEffect(() => () => void draft?.flush(), [draft])

  useEffect(() => () => search.current?.abort(), [])

  useEffect(() => {
    if (similar.kind !== 'searching' || similar.slow) return
    const t = setTimeout(() => setSimilar(s => (s.kind === 'searching' ? { kind: 'searching', slow: true } : s)), SLOW_SEARCH_MS)
    return () => clearTimeout(t)
  }, [similar])

  const runSearch = () => {
    search.current?.abort()
    const abort = new AbortController()
    search.current = abort
    setSimilar({ kind: 'searching', slow: false })
    findSimilar(asset, vault, fetch, abort.signal).then(
      result => { if (!abort.signal.aborted) setSimilar({ kind: 'done', ...result }) },
      (e: unknown) => { if (!abort.signal.aborted) setSimilar({ kind: 'failed', error: e instanceof Error ? e.message : 'Could not find similar pictures.' }) },
    )
  }
  const stopSearch = () => {
    search.current?.abort()
    setSimilar({ kind: 'idle' })
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    // Typing here belongs to the panel, never to the canvas shortcuts.
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  const details = loaded.kind === 'ready' ? loaded.details : null
  const matches = similar.kind === 'done' ? shownMatches(similar.matches, { file: board, item: target.id }) : []

  return (
    <aside
      ref={panel}
      className={`floating image-details${beside ? ' beside-proposals' : ''}`}
      aria-label="Image details"
      data-testid="image-details"
      data-clipboard="selection"
      onKeyDown={onKeyDown}
    >
      <div className="image-details-head">
        <h2 className="image-details-title" title={target.name}>{target.name}</h2>
        <button type="button" className="icon-btn image-details-close" aria-label="Close image details" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <div className="image-details-body">
        {loaded.kind === 'loading' && <p className="image-details-quiet" role="status">Reading details…</p>}
        {loaded.kind === 'failed' && (
          <div className="image-details-problem" role="alert">
            <span>{loaded.error}</span>
            <button type="button" className="text-btn" onClick={() => { setLoaded({ kind: 'loading' }); setAttempt(n => n + 1) }}>Try again</button>
          </div>
        )}
        {details && draft && (
          <>
            {details.colours.length > 0 && (
              <ul className="image-details-colours" aria-label="Main colours">
                {details.colours.map((c, i) => (
                  <li key={`${c}-${i}`} style={{ background: c }} title={c} aria-label={c} />
                ))}
              </ul>
            )}

            <dl className="image-details-facts">
              <dt>Source</dt>
              <dd>
                {!details.source ? <span className="image-details-quiet">Unknown</span>
                  : isLink(details.source) ? <a href={details.source} target="_blank" rel="noopener noreferrer">{details.source}</a>
                  : details.source}
              </dd>
            </dl>

            <OwnerField draft={draft} editable={editable} />

            <section className="image-details-agent" aria-label="Agent’s description">
              <h3>Agent’s description</h3>
              {details.agent
                ? <p data-testid="agent-description">{details.agent}</p>
                : <p className="image-details-quiet" data-testid="agent-description">No description yet</p>}
            </section>
          </>
        )}

        <section className="image-details-similar" aria-label="Similar pictures">
          {similar.kind === 'searching' ? (
            <div className="similar-progress" role="status">
              <div className="similar-bar" aria-hidden="true"><span /></div>
              <span>{similar.slow ? 'Preparing the picture model. The first search can take a while.' : 'Looking for similar pictures…'}</span>
              <button type="button" className="text-btn" onClick={stopSearch}>Stop</button>
            </div>
          ) : (
            <button type="button" className="secondary-btn inspector-btn similar-find" onClick={runSearch}>
              {similar.kind === 'idle' ? 'Find similar' : 'Search again'}
            </button>
          )}
          {similar.kind === 'failed' && <p className="image-details-problem" role="alert">{similar.error}</p>}
          {similar.kind === 'done' && matches.length === 0 && (
            <p className="image-details-quiet" role="status">No similar pictures in this folder.</p>
          )}
          {matches.length > 0 && (
            <ol className="similar-list" aria-label="Most similar first">
              {matches.map(m => {
                const here = m.file === board
                return (
                  <li key={`${m.file}#${m.item}`}>
                    <a className="similar-match" href={matchAddress(m)} data-score={m.score} title={m.description || m.title}>
                      <img src={m.thumbnail} alt="" loading="lazy" />
                      <span className="similar-words">
                        <span className="similar-name">{m.description || 'Untitled picture'}</span>
                        <span className="similar-where">{here ? 'This board' : m.title || boardName(m.file)}</span>
                      </span>
                    </a>
                  </li>
                )
              })}
            </ol>
          )}
          {similar.kind === 'done' && similar.skipped > 0 && (
            <p className="image-details-quiet">{similar.skipped === 1 ? '1 picture could not be compared.' : `${similar.skipped} pictures could not be compared.`}</p>
          )}
        </section>
      </div>
    </aside>
  )
}

function OwnerField({ draft, editable }: { draft: OwnerDraft; editable: boolean }) {
  const state = useSyncExternalStore(draft.subscribe, draft.get)
  const near = state.text.length >= OWNER_LIMIT - 200
  const words = state.status === 'saving' ? 'Saving…' : state.status === 'failed' ? state.error : state.status === 'waiting' ? 'Not saved yet' : ''
  return (
    <div className="image-details-owner">
      <label htmlFor={`owner-${draft.asset}`}>Your description</label>
      <textarea
        {...{ [SETTLE_ON_LEAVE]: '' }}
        id={`owner-${draft.asset}`}
        value={state.text}
        maxLength={OWNER_LIMIT}
        rows={4}
        disabled={!editable}
        onChange={e => draft.type(e.currentTarget.value)}
        onBlur={() => void draft.flush()}
      />
      <div className="image-details-owner-foot" hidden={!words && !near}>
        <span className={`owner-status owner-${state.status}`} role={state.status === 'failed' ? 'alert' : 'status'}>
          {words}
        </span>
        {state.status === 'failed' && <button type="button" className="text-btn" disabled={!editable} onClick={() => void draft.retry()}>Try again</button>}
        {near && <span className="owner-count">{state.text.length}/{OWNER_LIMIT}</span>}
      </div>
    </div>
  )
}
