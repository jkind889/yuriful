import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { addressOf, byChange, dayOf, rowActions, rowName, showsFile, whenChanged, WHY } from '../model/boardAddress.ts'
import type { RowAction } from '../model/boardAddress.ts'
import { AgentInbox } from './AgentInbox.tsx'
import { Stash, StashToggle } from './Inbox.tsx'
import { startFolderLink } from '../persistence/liveClient.ts'
import { normalizeTitle } from '../model/doc.ts'
import { agentBoardUnread } from '../persistence/viewStore.ts'
import { boardList } from '../persistence/chooseStore.ts'
import { BoardSearchField, BoardSearchResults, useBoardSearch } from './BoardSearch.tsx'
import { WaitingCount } from './BoardMenu.tsx'
import { STARTUP_UNREACHABLE_MESSAGE } from '../persistence/hydrate.ts'
import { actionRefusal, sendAction, setBoardDirectEdits } from '../persistence/listActions.ts'
import type { Shown } from '../persistence/listActions.ts'
import type { BoardList as BoardListAnswer, BoardRow, DeletedRow } from '../persistence/vaultApi.ts'
import { menuKeyDown, menuPointerMove } from './menuKeys.ts'
import { ThemeSwitcher } from './ThemeSwitcher.tsx'

/** Step 3c-2, point 2: the words of each action in a row's menu. */
const ACTION_WORDS: Record<RowAction, string> = { rename: 'Rename', duplicate: 'Duplicate', delete: 'Delete' }

type Props = { failed: true } | { failed?: false; folder: string; vault: string | null; rows: BoardRow[]; deleted?: DeletedRow[]; missing?: string }

/** The foot of the list holds one thing at a time (point 6): a delete's notice, or why an action could not be done. */
type Foot = { kind: 'deleted'; name: string; bin: string } | { kind: 'refused'; text: string } | null

/** Where the focus goes once an answer is shown (points 4 to 9). */
type FocusTo = { to: 'link' | 'actions'; file: string } | { to: 'notice' | 'bin' }

/** The element marked `data-focus` with `key`. */
const focusable = (page: HTMLElement | null, key: string): HTMLElement | undefined =>
  [...(page?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])].find((el) => el.dataset.focus === key)

/** The board list of a folder (Slice 3 plan, B5, B8 to B15, B23, B27 to B36; steps 3c-1 and 3c-2). */
export function BoardList(props: Props) {
  const [stashOpen, setStashOpen] = useState(false)
  const [stashSignal, setStashSignal] = useState(0)
  const [agentInboxSignal, setAgentInboxSignal] = useState(0)
  const closeStash = useCallback(() => setStashOpen(false), [])
  // The rows, the bin, and when they were loaded: the moment their times are told from (B8).
  const [{ rows, deleted, now }, setList] = useState<{ rows: BoardRow[] | null; deleted: DeletedRow[]; now: number }>(() => ({
    rows: props.failed ? null : props.rows,
    deleted: props.failed ? [] : (props.deleted ?? []),
    now: Date.now(),
  }))
  const vault = props.failed ? undefined : (props.vault ?? undefined)
  const folder = props.failed ? '' : props.folder

  const [menu, setMenu] = useState<string | null>(null) // the file whose actions are open
  const [menuUp, setMenuUp] = useState(false)
  const [editing, setEditing] = useState<string | null>(null) // the file whose title is being edited
  const [waiting, setWaiting] = useState(false) // an action waits for its answer (point 3)
  const [foot, setFoot] = useState<Foot>(null)
  const [binOpen, setBinOpen] = useState(false) // point 7: closed at each load of the page
  const [focusTo, setFocusTo] = useState<{ at: FocusTo; seq: number } | null>(null)

  // What the focus can go to is marked `data-focus` (`link:<file>`, `actions:<file>`, `notice`, `bin`).
  const pageRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const fieldRef = useRef<HTMLInputElement | null>(null)
  const ended = useRef(false) // the open title field has been kept or cancelled already
  const loads = useRef(0) // only the latest load is shown
  const held = useRef(false) // a return to the tab came while a title was edited or an answer awaited
  const holding = editing !== null || waiting

  useEffect(() => {
    document.title = 'Boards · yuriful'
  }, [])

  useEffect(() => {
    if (props.failed) return
    const refresh = () => setAgentInboxSignal(n => n + 1)
    return startFolderLink(vault, {
      onAgentInbox: refresh, onProposals: refresh, onRequests: refresh,
      onInbox: () => setStashSignal(n => n + 1),
    }).close
  }, [props.failed, vault])

  /** Loads the list. `keepOnFailure`: after an action, rows stay when the list cannot be had. */
  const load = useCallback(
    async (keepOnFailure: boolean): Promise<BoardListAnswer | null> => {
      const seq = ++loads.current
      const next = await boardList((input, init) => globalThis.fetch(input, init), vault)
      if (seq !== loads.current) return null
      if (next) setList({ rows: next.boards, deleted: next.deleted, now: Date.now() })
      else if (!keepOnFailure) setList((was) => ({ ...was, rows: null, now: Date.now() }))
      return next
    },
    [vault],
  )

  // B14: loaded again each time the tab is shown; nothing is pushed to it. Point 3: not while a title
  // is edited or an answer awaited; then it is loaded when that ends.
  const holdingRef = useRef(holding)
  useEffect(() => {
    holdingRef.current = holding
  }, [holding])
  const reload = useCallback(() => {
    if (holdingRef.current) held.current = true
    else void load(false)
  }, [load])
  // Step 4e: search, in place of the rows while the field holds words; leaving it loads the rows again (point 9).
  const search = useBoardSearch(vault, !!rows && rows.length > 0, reload)
  const { again } = search
  useEffect(() => {
    if (props.failed) return
    const shown = () => {
      if (document.visibilityState !== 'visible') return
      // Point 9: a return to the tab asks again for what the field holds.
      if (!again()) reload()
    }
    document.addEventListener('visibilitychange', shown)
    return () => document.removeEventListener('visibilitychange', shown)
  }, [props.failed, again, reload])
  useEffect(() => {
    if (holding || !held.current) return
    held.current = false
    void load(false)
  }, [holding, load])

  // Focus, once what it goes to is on the page; only when the focus is on nothing. What started the action
  // (the title field, a menu item, a Restore) has gone by now; a field, link or button the person has put
  // the focus on since keeps it.
  useEffect(() => {
    if (!focusTo) return
    const now = document.activeElement
    if (now && now !== document.body) return
    const at = focusTo.at
    const key = at.to === 'link' || at.to === 'actions' ? `${at.to}:${at.file}` : at.to
    focusable(pageRef.current, key)?.focus()
  }, [focusTo])
  const focusNext = (at: FocusTo) => setFocusTo((was) => ({ at, seq: (was?.seq ?? 0) + 1 }))

  // The open menu: its first item focused (point 2), and opened upwards when the list's edge would cut it off.
  useLayoutEffect(() => {
    const el = menuRef.current
    if (menu === null || !el) return
    const page = el.closest('main')
    const box = el.getBoundingClientRect()
    const edge = Math.min(window.innerHeight, page?.getBoundingClientRect().bottom ?? window.innerHeight)
    const top = page?.getBoundingClientRect().top ?? 0
    const button = focusable(pageRef.current, `actions:${menu}`)?.getBoundingClientRect()
    if (!menuUp && box.bottom > edge && button && button.top - top > box.height) setMenuUp(true)
    el.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [menu, menuUp])

  // A click outside the open menu closes it (point 2). A click on another row's button then opens that one.
  useEffect(() => {
    if (menu === null) return
    const down = (e: PointerEvent) => {
      const target = e.target as Node
      if (menuRef.current?.contains(target) || focusable(pageRef.current, `actions:${menu}`)?.contains(target)) return
      setMenu(null)
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [menu])

  // Rename: the title selected in its field, with the focus (point 4).
  useEffect(() => {
    if (editing === null) return
    ended.current = false
    fieldRef.current?.focus()
    fieldRef.current?.select()
  }, [editing])

  const openMenu = (file: string) => {
    setMenuUp(false)
    setMenu((was) => (was === file ? null : file))
  }
  const closeMenu = (file: string) => {
    setMenu(null)
    focusNext({ to: 'actions', file })
  }

  /** One action, then the list as the folder holds it, then what is said and where the focus goes (points 3 to 9). */
  const act = async (shown: Shown, title?: string) => {
    setMenu(null)
    setWaiting(true)
    loads.current++ // a load under way would show the list from before the action
    const answer = shown.action === 'direct-edits'
      ? await setBoardDirectEdits(shown.file, shown.id, shown.enabled, vault)
      : await sendAction(shown, vault, title)
    if (answer?.ok && shown.action !== 'direct-edits') setAgentInboxSignal(n => n + 1)
    if (answer !== null) await load(true) // after every answer; with none, the rows stay
    const where: FocusTo = shown.action === 'restore' ? { to: 'bin' } : { to: 'actions', file: shown.file }
    if (answer === null || !answer.ok) {
      setFoot({ kind: 'refused', text: actionRefusal(answer, shown, folder) })
      focusNext(where)
    } else if ('directEdits' in answer) {
      setFoot(null)
      focusNext(where)
    } else if (shown.action === 'delete') {
      setFoot({ kind: 'deleted', name: shown.name, bin: answer.file })
      focusNext({ to: 'notice' })
    } else {
      setFoot(null) // a kept action that says nothing takes the foot's place
      focusNext({ to: 'link', file: answer.file })
    }
    setEditing(null)
    setWaiting(false)
  }

  const choose = (row: BoardRow, action: RowAction) => {
    if (action === 'rename') {
      setMenu(null)
      setEditing(row.file)
    } else void act({ file: row.file, name: rowName(row), action, id: row.id })
  }

  /** Enter, or leaving the field: the title through the name field's rule; nothing is sent when it is the title already (point 4). */
  const keep = (row: BoardRow) => {
    if (ended.current) return
    ended.current = true
    const title = normalizeTitle(fieldRef.current?.value ?? '')
    if (title === row.title) {
      setEditing(null)
      focusNext({ to: 'actions', file: row.file })
    } else void act({ file: row.file, name: rowName(row), action: 'rename', id: row.id }, title)
  }
  const cancel = (row: BoardRow) => {
    if (ended.current) return
    ended.current = true
    setEditing(null)
    focusNext({ to: 'actions', file: row.file })
  }

  const menuKeys = (file: string) => (e: ReactKeyboardEvent<HTMLDivElement>) =>
    menuKeyDown(e, menuRef.current, {
      escape: () => closeMenu(file),
      // Tab closes the menu and moves on from its button.
      tab: () => {
        setMenu(null)
        focusable(pageRef.current, `actions:${file}`)?.focus()
      },
    })

  const sorted = rows ? [...rows].sort(byChange) : null
  const withFile = sorted ? showsFile(sorted) : new Set<string>()

  return (
    <div className="app board-list-app">
      <header className="header">
        <div className="header-start">
          <div className="wordmark">yuriful</div>
          {!props.failed && <StashToggle open={stashOpen} toggle={() => setStashOpen(open => !open)} />}
        </div>
        <div className="save-area">
          {!props.failed && <AgentInbox vault={vault} signal={agentInboxSignal} onReadChange={() => setList(list => ({ ...list }))} />}
          <ThemeSwitcher />
        </div>
      </header>
      {!props.failed && <Stash open={stashOpen} inboxSignal={stashSignal} boardOnly vault={vault} onClose={closeStash} canPlace={false} place={async () => 'Open a board to place this.'} />}
      <main className="board-list-page">
        <div className="board-list" ref={pageRef}>
          {!props.failed && props.missing !== undefined && sorted && (
            <p className="board-list-said">
              There is no board named “{props.missing}” in {props.folder}.
            </p>
          )}
          <div className="board-list-top">
            <h1>Boards</h1>
            {sorted && (
              <a className="board-list-new" href="/new">
                New board
              </a>
            )}
          </div>
          {sorted && sorted.length > 0 && <BoardSearchField search={search} />}
          {!sorted ? (
            <p className="board-list-empty">{STARTUP_UNREACHABLE_MESSAGE}</p>
          ) : sorted.length === 0 ? (
            <p className="board-list-empty">No boards yet.</p>
          ) : search.searching ? (
            <BoardSearchResults found={search.found} />
          ) : (
            <ul className="board-rows" role="list" aria-label="Boards">
              {sorted.map((row) => {
                const name = rowName(row)
                const actions = rowActions(row.state)
                const open = menu === row.file
                const renaming = editing === row.file
                return (
                  <li key={row.file} className={`board-row${renaming ? ' renaming' : ''}`}>
                    <div className="board-row-name">
                      {renaming ? (
                        <>
                          <input
                            ref={fieldRef}
                            className="board-row-field"
                            aria-label="Board title"
                            defaultValue={row.title ?? ''}
                            disabled={waiting}
                            maxLength={120}
                            spellCheck={false}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                keep(row)
                              } else if (e.key === 'Escape') {
                                e.preventDefault()
                                cancel(row)
                              }
                            }}
                            // Leaving the field keeps, as leaving the name on the canvas does (B22); a switch to another window does not leave it.
                            onBlur={() => document.hasFocus() && keep(row)}
                          />
                          <span className="board-row-hint">Enter to keep · Esc to cancel</span>
                        </>
                      ) : (
                        <>
                          <a data-focus={`link:${row.file}`} className="board-row-open" href={addressOf(row.file)}>
                            {name}
                          </a>
                          {row.origin && row.id && agentBoardUnread(row.id) && <span className="board-row-unread">Unread</span>}
                          {row.pending > 0 && <WaitingCount n={row.pending} />}
                          {withFile.has(row.file) && <span className="board-row-file">· {row.file}</span>}
                          {row.origin && (
                            <span className="board-row-origin">
                              Made by <bdi>{row.origin.agent}</bdi> on <time dateTime={new Date(row.origin.at).toISOString()}>{new Date(row.origin.at).toLocaleString()}</time>
                              {row.directEdits && <span className="board-row-direct">Direct edits</span>}
                              <span dir="auto">{row.origin.request}</span>
                            </span>
                          )}
                          {row.state !== 'ok' && <span className="board-row-why">{WHY[row.state]}</span>}
                        </>
                      )}
                    </div>
                    <span className="board-row-when">{whenChanged(row.changed, now)}</span>
                    <span className={`board-row-actions${open ? ' open' : ''}`}>
                      {actions.length > 0 && !renaming && (
                        <button
                          data-focus={`actions:${row.file}`}
                          type="button"
                          className={`board-row-more${open ? ' on' : ''}`}
                          aria-label={`Actions for ${name}`}
                          aria-haspopup="menu"
                          aria-expanded={open}
                          disabled={waiting}
                          onClick={() => openMenu(row.file)}
                        >
                          ⋯
                        </button>
                      )}
                      {open && (
                        <div ref={menuRef} className={`board-row-menu${menuUp ? ' up' : ''}`} role="menu" aria-label={`Actions for ${name}`} onKeyDown={menuKeys(row.file)} onPointerMove={menuPointerMove}>
                          {actions.map((action) => (
                            <button key={action} type="button" role="menuitem" tabIndex={-1} className={action === 'delete' ? 'danger' : undefined} onClick={() => choose(row, action)}>
                              {ACTION_WORDS[action]}
                            </button>
                          ))}
                          {row.state === 'ok' && row.origin && (
                            <button type="button" role="menuitem" tabIndex={-1}
                              onClick={() => void act({ file: row.file, id: row.id, name, action: 'direct-edits', enabled: !row.directEdits })}>
                              {row.directEdits ? 'Turn off direct edits' : 'Allow direct edits'}
                            </button>
                          )}
                        </div>
                      )}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
          {sorted && deleted.length > 0 && !search.searching && (
            <div className="board-bin">
              <button data-focus="bin" type="button" className="board-bin-toggle" aria-expanded={binOpen} onClick={() => setBinOpen((was) => !was)}>
                Deleted boards
              </button>
              {binOpen && (
                <>
                  <ul className="board-bin-rows" role="list" aria-label="Deleted boards">
                    {deleted.map((row) => (
                      <li key={row.bin}>
                        <span className="board-bin-title">{row.title}</span>
                        <span className="board-row-when">{dayOf(row.deleted, now)}</span>
                        <button
                          type="button"
                          className="board-list-link-btn"
                          aria-label={`Restore ${row.title}`}
                          disabled={waiting}
                          onClick={() => void act({ file: row.bin, name: row.title, action: 'restore' })}
                        >
                          Restore
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p className="board-bin-kept">Kept for 30 days after deleting.</p>
                </>
              )}
            </div>
          )}
          {sorted && foot?.kind === 'deleted' && (
            <div className="board-list-foot" role="status">
              <span>“{foot.name}” was moved to Deleted boards.</span>
              <button
                data-focus="notice"
                type="button"
                className="board-list-link-btn"
                disabled={waiting}
                onClick={() => void act({ file: foot.bin, name: foot.name, action: 'restore' })}
              >
                Restore
              </button>
            </div>
          )}
          {sorted && foot?.kind === 'refused' && (
            <div className="board-list-foot refused" role="alert">
              <span>{foot.text}</span>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
