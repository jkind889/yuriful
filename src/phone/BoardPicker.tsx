import { useState } from 'react'
import { rowName, showsFile, whenChanged, WHY } from '../model/boardAddress.ts'
import type { BoardRow } from '../persistence/vaultApi.ts'
import './boards.css'

export interface BoardPickerProps {
  /** Most recently changed first, or null when Yuriful could not be reached. */
  boards: readonly BoardRow[] | null
  /** The name in the address when no board has it. */
  missing?: string
  href: (file: string) => string
  onRetry: () => void
}

export function BoardPicker({ boards, missing, href, onRetry }: BoardPickerProps) {
  const [now] = useState(() => Date.now())
  const duplicateFiles = boards ? showsFile(boards) : new Set<string>()

  return (
    <div className="phone-boards">
      <header className="phone-boards-header">
        <h1>Boards</h1>
        <span className="phone-boards-brand" aria-hidden="true">
          yuriful
        </span>
      </header>

      <main className="phone-boards-scroll" aria-label="Boards">
        {boards !== null && missing !== undefined && (
          <p className="phone-boards-notice" role="status">
            No board named “{missing}”.
          </p>
        )}

        {boards === null ? (
          <section className="phone-boards-state" role="alert">
            <p className="phone-boards-state-title">Can’t reach Yuriful.</p>
            <button type="button" className="phone-button main" onClick={onRetry}>
              Try again
            </button>
          </section>
        ) : boards.length === 0 ? (
          <section className="phone-boards-state">
            <p className="phone-boards-state-title">No boards yet.</p>
            <p className="phone-boards-state-detail">Open Yuriful on your computer to create one.</p>
          </section>
        ) : (
          <ul className="phone-board-list" role="list" aria-label="Boards">
            {boards.map((row) => {
              const name = rowName(row)
              const showFile = duplicateFiles.has(row.file) && name !== row.file
              const when = whenChanged(row.changed, now)
              const waiting = row.pending + (row.questions ?? 0)
              const content = (
                <>
                  <span className="phone-board-main">
                    <span className="phone-board-title">{name}</span>
                    <span className="phone-board-sub">
                      <span className="phone-board-when">{when}</span>
                      {showFile && <span className="phone-board-file">{row.file}</span>}
                      {row.state !== 'ok' && <span className="phone-board-why">{WHY[row.state]}</span>}
                    </span>
                  </span>
                  {waiting > 0 && <span className="phone-board-waiting">{waiting} waiting</span>}
                </>
              )

              return (
                <li key={row.file} className="phone-board-item">
                  {row.state === 'ok' ? (
                    <a className="phone-board-row" href={href(row.file)}>
                      {content}
                    </a>
                  ) : (
                    <div className="phone-board-row is-unavailable" aria-disabled="true">
                      {content}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </main>
    </div>
  )
}
