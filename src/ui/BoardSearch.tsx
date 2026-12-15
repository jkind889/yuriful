import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import { addressOf } from '../model/boardAddress.ts'
import { boardsOf, hitAddress, notSearched, nothingFound, searchAddress, SHOWING_FIRST, whereOf, wordsOf } from '../model/boardSearch.ts'
import { markedParts, parseQuery } from '../model/reading/find.ts'
import { findInBoards } from '../persistence/boardSearch.ts'
import { STARTUP_UNREACHABLE_MESSAGE } from '../persistence/hydrate.ts'
import type { FindAnswer } from '../persistence/vaultApi.ts'

/**
 * Search on the board list (agent canvas Slice 4, step 4e: R42 to R44 and "Settled before the tests
 * of 4e were written", points 2 to 9, in docs/agent-canvas-slice-4-plan.md).
 */

/** How long typing must pause before the words are searched (point 3). */
export const SEARCH_PAUSE_MS = 250

/** The answer shown, and the words it answers; `answer` null when there was none (point 6). */
export interface Found {
  words: string
  answer: FindAnswer | null
}

export interface BoardSearch {
  /** The field's words as typed. */
  words: string
  /** The field holds words that give a term: what was found stands in place of the rows (point 4). */
  searching: boolean
  /** The latest answer, or null before the first one for these words. */
  found: Found | null
  change: (words: string) => void
  /** Enter: the words at once (point 3). */
  now: () => void
  /** A return to the tab (point 9): asks again and says true when the field holds words. */
  again: () => boolean
}

const termsIn = (words: string) => parseQuery(words).length > 0

/**
 * The field's words, kept in the address (point 8), and what was found for them. `active`: the list is
 * shown with a board in it, so words read from the address are searched as the page opens. `left`: the
 * words are gone (Escape or deleting them) after a search, so the rows are loaded again (point 9).
 */
export function useBoardSearch(vault: string | undefined, active: boolean, left: () => void): BoardSearch {
  const [words, setWords] = useState(() => wordsOf(window.location.search))
  const [found, setFound] = useState<Found | null>(null)
  const wordsNow = useRef(words)
  const asked = useRef(0) // only the answer to the latest words is shown
  const pending = useRef<AbortController | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const leftNow = useRef(left)
  useEffect(() => {
    leftNow.current = left
  }, [left])

  /** Drops whatever was asked before: the pause, and an answer still to come. */
  const drop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
    pending.current?.abort()
    pending.current = null
    asked.current++
  }, [])

  const search = useCallback(
    async (w: string) => {
      drop()
      const mine = asked.current
      const ask = new AbortController()
      pending.current = ask
      const answer = await findInBoards(w, vault, ask.signal)
      if (mine !== asked.current) return
      pending.current = null
      setFound({ words: w, answer })
    },
    [vault, drop],
  )

  useEffect(() => {
    if (active && termsIn(wordsNow.current)) void search(wordsNow.current)
    return drop
  }, [active, search, drop])

  const change = useCallback(
    (next: string) => {
      const had = termsIn(wordsNow.current)
      wordsNow.current = next
      setWords(next)
      // Point 8: in place, no new entry; a list shown for an address with no board (B5) keeps its address.
      if (window.location.pathname === '/boards') {
        const address = searchAddress(next)
        if (`${window.location.pathname}${window.location.search}` !== address) window.history.replaceState(window.history.state, '', address)
      }
      drop()
      if (!termsIn(next)) {
        setFound(null)
        if (had) leftNow.current()
        return
      }
      timer.current = setTimeout(() => {
        timer.current = null
        void search(next)
      }, SEARCH_PAUSE_MS)
    },
    [drop, search],
  )

  const now = useCallback(() => {
    if (termsIn(wordsNow.current)) void search(wordsNow.current)
  }, [search])

  const again = useCallback(() => {
    if (!termsIn(wordsNow.current)) return false
    void search(wordsNow.current)
    return true
  }, [search])

  return { words, searching: termsIn(words), found, change, now, again }
}

/** Point 2: the field, under the heading and above the rows. */
export function BoardSearchField({ search }: { search: BoardSearch }) {
  return (
    <input
      type="search"
      className="board-search-field"
      aria-label="Search boards"
      placeholder="Search all boards"
      value={search.words}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => search.change(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') {
          e.preventDefault()
          search.now()
        } else if (e.key === 'Escape' && search.words !== '') {
          e.preventDefault()
          search.change('')
        }
      }}
    />
  )
}

/** Points 4 to 7: what was found, in place of the rows and of Deleted boards. */
export function BoardSearchResults({ found }: { found: Found | null }) {
  const base = useId()
  const answer = found?.answer ?? null
  const terms = found ? parseQuery(found.words) : []
  return (
    <section className="board-search-results" aria-label="Search results" aria-busy={found === null}>
      {found && !answer && <p className="board-list-empty">{STARTUP_UNREACHABLE_MESSAGE}</p>}
      {found && answer && (
        <>
          {boardsOf(answer.hits).map((board, b) => (
            <div key={board.file} className="board-search-board">
              <h2>
                <a href={addressOf(board.file)}>{board.title}</a>
                {board.showsFile && <span className="board-row-file">· {board.file}</span>}
              </h2>
              <ul className="board-search-hits" role="list">
                {board.hits.map((hit, h) => {
                  const where = `${base}-${b}-${h}`
                  return (
                    <li key={`${hit.kind}:${hit.id}`}>
                      <span id={where} className="board-search-where">
                        {whereOf(hit)}
                      </span>
                      <a href={hitAddress(hit)} aria-describedby={where} className="board-search-line">
                        {markedParts(hit.line, terms).map((part, i) => (part.marked ? <mark key={i}>{part.text}</mark> : <Fragment key={i}>{part.text}</Fragment>))}
                      </a>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
          {answer.hits.length === 0 && <p className="board-list-empty">{nothingFound(found.words)}</p>}
          {answer.more && <p className="board-search-quiet">{SHOWING_FIRST}</p>}
          {answer.notSearched.length > 0 && <p className="board-search-quiet">{notSearched(answer.notSearched)}</p>}
        </>
      )}
    </section>
  )
}
