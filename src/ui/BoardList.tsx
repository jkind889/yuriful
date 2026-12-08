import { useEffect, useState } from 'react'
import { addressOf, showsFile, whenChanged } from '../model/boardAddress.ts'
import { boardRows } from '../persistence/chooseStore.ts'
import { STARTUP_UNREACHABLE_MESSAGE } from '../persistence/hydrate.ts'
import type { BoardRow } from '../persistence/vaultApi.ts'

/** B10 and point 7: why a board that is not `ok` cannot be opened for editing. */
const WHY: Record<Exclude<BoardRow['state'], 'ok'>, string> = {
  unreadable: 'can’t be read',
  newer: 'saved by a newer Yuriful',
  busy: 'open in another program',
}

/** B8: most recently changed first, the same moment in file-name order. */
const byChange = (a: BoardRow, b: BoardRow) => b.changed - a.changed || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)

type Props = { failed: true } | { failed?: false; folder: string; vault: string | null; rows: BoardRow[]; missing?: string }

/** The board list of a folder (Slice 3 plan, B5 and B8 to B15; step 3c-1, point 7). */
export function BoardList(props: Props) {
  // The rows, and when they were loaded: the moment their times are told from (B8).
  const [{ rows, now }, setList] = useState<{ rows: BoardRow[] | null; now: number }>(() => ({ rows: props.failed ? null : props.rows, now: Date.now() }))
  const vault = props.failed ? undefined : (props.vault ?? undefined)

  useEffect(() => {
    document.title = 'Boards · yuriful'
  }, [])

  // B14: loaded again each time the tab is shown; nothing is pushed to it.
  useEffect(() => {
    if (props.failed) return
    let alive = true
    const shown = () => {
      if (document.visibilityState !== 'visible') return
      void boardRows((input, init) => globalThis.fetch(input, init), vault).then((next) => alive && setList({ rows: next, now: Date.now() }))
    }
    document.addEventListener('visibilitychange', shown)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', shown)
    }
  }, [props.failed, vault])

  const sorted = rows ? [...rows].sort(byChange) : null
  const withFile = sorted ? showsFile(sorted) : new Set<string>()

  return (
    <div className="app board-list-app">
      <header className="header">
        <div className="header-start">
          <div className="wordmark">yuriful</div>
        </div>
      </header>
      <main className="board-list-page">
        <div className="board-list">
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
          {!sorted ? (
            <p className="board-list-empty">{STARTUP_UNREACHABLE_MESSAGE}</p>
          ) : sorted.length === 0 ? (
            <p className="board-list-empty">No boards yet.</p>
          ) : (
            <ul className="board-rows" role="list" aria-label="Boards">
              {sorted.map((row) => (
                <li key={row.file} className="board-row">
                  <div className="board-row-name">
                    <a className="board-row-open" href={addressOf(row.file)}>
                      {row.state === 'ok' && row.title ? row.title : row.file}
                    </a>
                    {withFile.has(row.file) && <span className="board-row-file">· {row.file}</span>}
                    {row.state !== 'ok' && <span className="board-row-why">{WHY[row.state]}</span>}
                  </div>
                  <span className="board-row-when">{whenChanged(row.changed, now)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </main>
    </div>
  )
}
