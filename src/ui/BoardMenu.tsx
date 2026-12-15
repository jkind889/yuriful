import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { menuRows, placeOf, withOpenBoard } from '../model/boardAddress.ts'
import type { MenuRow } from '../model/boardAddress.ts'
import { boardList } from '../persistence/chooseStore.ts'
import { waitingLabel } from './boardsWaiting.ts'
import type { BoardsWaiting } from './boardsWaiting.ts'
import { menuKeyDown, menuPointerMove } from './menuKeys.ts'
import { usePathname } from './pageAddress.ts'

/** The menu's state: closed, asking for the list (still closed, B17), or open on the answer, or on none. */
type Shown = { kind: 'closed' } | { kind: 'asking' } | { kind: 'open'; rows: MenuRow[] } | { kind: 'unreachable' }

/** The words of the open menu when the list could not be had (3d, point 4). */
const UNREACHABLE = 'Can’t reach Yuriful.'

/** The board the tab is on: the address follows its file in place (B4, step 3c point 6), so it is read from there. Null on a new board. */
const openFile = (): string | null => {
  const place = placeOf(window.location.pathname)
  return place.kind === 'board' ? place.file : null
}

/** T63: the number of proposals waiting on a board, after its name in the Boards menu and on the Boards page. */
export function WaitingCount({ n, id }: { n: number; id?: string }) {
  return (
    <span className="board-waiting" role="img" id={id} aria-label={waitingLabel(n)}>
      {n}
    </span>
  )
}

const noSubscribe = () => () => {}
const NONE_WAITING: ReadonlyMap<string, number> = new Map()
const noneWaiting = () => NONE_WAITING

/** A click that the browser turns into a new tab or window leaves the menu as it is (3d, point 5). */
const opensElsewhere = (e: ReactMouseEvent) => e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey

/**
 * The menu in the header (Slice 3 plan, B16 to B18; "Settled before the tests of 3d were written",
 * points 1 to 7, and "Settled while the tests of 3d were written"). Its items are links: following one
 * is an ordinary page load (B6). It writes nothing and changes nothing on the board.
 * `waiting` (T63, A40): the proposals waiting on each board; the dot on the button is on while another board has any.
 */
export function BoardMenu({ vault, title, disabled, waiting = null }: { vault: string | undefined; title: string; disabled: boolean; waiting?: BoardsWaiting | null }) {
  const pending = useSyncExternalStore(waiting ? waiting.subscribe : noSubscribe, waiting ? waiting.get : noneWaiting)
  const [shown, setShown] = useState<Shown>({ kind: 'closed' })
  const pathname = usePathname()
  const wrapper = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const asks = useRef(0) // only the latest press's answer opens the menu
  const id = useId()
  // Disabled while a text is edited or an image cropped (point 2): the menu closes, and one waiting for its answer does not open.
  if (disabled && shown.kind !== 'closed') setShown({ kind: 'closed' })
  const isOpen = (shown.kind === 'open' || shown.kind === 'unreachable') && !disabled
  const here = placeOf(pathname)
  const hereFile = here.kind === 'board' ? here.file : null
  const othersWaiting = [...pending].some(([file, n]) => file !== hereFile && n > 0)

  const close = (focusButton: boolean) => {
    asks.current++
    setShown({ kind: 'closed' })
    if (focusButton) button.current?.focus()
  }

  // Point 4: asked at each opening; the menu opens when the answer is there, and nothing is kept.
  const press = async () => {
    if (shown.kind !== 'closed') return close(false)
    const ask = ++asks.current
    setShown({ kind: 'asking' })
    const list = await boardList((input, init) => globalThis.fetch(input, init), vault)
    if (list) waiting?.took(list.boards)
    if (ask !== asks.current) return
    const next: Shown = list ? { kind: 'open', rows: menuRows(list.boards, openFile()) } : { kind: 'unreachable' }
    setShown((was) => (was.kind === 'asking' ? next : was))
  }

  // Opened: the first item has the focus, or the menu itself when it holds no item (point 5; settled point 3).
  useLayoutEffect(() => {
    if (!isOpen) return
    const first = menu.current?.querySelector<HTMLElement>('[role="menuitem"]')
    ;(first ?? menu.current)?.focus()
  }, [isOpen, shown])

  // A click outside closes it (point 5). A press on the button is inside, and closes it by itself.
  useEffect(() => {
    if (shown.kind === 'closed') return
    const down = (e: PointerEvent) => {
      if (e.target instanceof Node && wrapper.current?.contains(e.target)) return
      asks.current++
      setShown({ kind: 'closed' })
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [shown.kind])

  return (
    <div
      className="board-menu"
      ref={wrapper}
      data-clipboard={isOpen ? 'own' : undefined}
      onKeyDown={(e) => {
        if (!isOpen) return
        e.stopPropagation() // the open menu's keys do not reach the canvas
        if (e.target === button.current) {
          if (e.key === 'Escape') {
            e.preventDefault()
            close(true)
          }
          return
        }
        menuKeyDown(e, menu.current, {
          escape: () => close(true),
          // Tab closes the menu and moves on from its button.
          tab: () => close(true),
        })
      }}
    >
      <button
        ref={button}
        type="button"
        className={`board-menu-button${isOpen ? ' on' : ''}`}
        aria-label="Boards"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        disabled={disabled}
        onClick={() => void press()}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {othersWaiting && <span className="board-menu-dot" data-dot="" aria-hidden="true" />}
      </button>
      {isOpen && (
        <div ref={menu} id={id} className="board-menu-list" role="menu" aria-label="Boards" tabIndex={-1} onPointerMove={menuPointerMove}>
          {shown.kind === 'unreachable' ? (
            <p className="board-menu-said">{UNREACHABLE}</p>
          ) : (
            <>
              {shown.kind === 'open' &&
                // F1: the open board's row as the tab has it now, its name and address following a rename while the menu is open.
                withOpenBoard(shown.rows, title, pathname).map((row, i) => {
                  const count = pending.get(shown.rows[i]!.file) ?? 0
                  const more = row.showFile || row.why ? `${id}-${i}-more` : null
                  const described = [more, count > 0 ? `${id}-${i}-waiting` : null].filter(Boolean).join(' ')
                  return (
                    <a
                      key={i} // the rows stay in place while the menu is open; the open board's file can change under it
                      role="menuitem"
                      tabIndex={-1}
                      href={row.address}
                      className={`board-menu-board${row.current ? ' here' : ''}`}
                      aria-current={row.current ? 'page' : undefined}
                      aria-labelledby={`${id}-${i}-name`}
                      aria-describedby={described || undefined}
                      onClick={(e) => opensElsewhere(e) || close(true)}
                    >
                      <span className="board-menu-mark" aria-hidden="true">
                        {row.current ? '✓' : ''}
                      </span>
                      <span className="board-menu-name" id={`${id}-${i}-name`}>
                        {row.name}
                      </span>
                      {count > 0 && <WaitingCount n={count} id={`${id}-${i}-waiting`} />}
                      {row.showFile && (
                        <span className="board-menu-file" id={`${id}-${i}-more`}>
                          {row.file}
                        </span>
                      )}
                      {row.why && (
                        <span className="board-menu-why" id={`${id}-${i}-more`}>
                          {row.why}
                        </span>
                      )}
                    </a>
                  )
                })}
              {shown.kind === 'open' && shown.rows.length > 0 && <hr className="board-menu-line" />}
              <a role="menuitem" tabIndex={-1} href="/new" className="board-menu-go" onClick={(e) => opensElsewhere(e) || close(true)}>
                New board
              </a>
              <a role="menuitem" tabIndex={-1} href="/boards" className="board-menu-go" onClick={(e) => opensElsewhere(e) || close(true)}>
                All boards
              </a>
            </>
          )}
        </div>
      )}
    </div>
  )
}
