// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WHY, whenChanged } from '../model/boardAddress.ts'
import type { BoardRow } from '../persistence/vaultApi.ts'
import { BoardPicker } from './BoardPicker.tsx'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const row = (overrides: Partial<BoardRow> = {}): BoardRow => ({
  file: 'Butterfly.board.jsonl',
  id: 'b-1',
  title: 'Butterfly vs Btterfly',
  changed: Date.now() - 60_000,
  state: 'ok',
  pending: 0,
  ...overrides,
})

describe('BoardPicker', () => {
  it('renders openable boards with title, whenChanged, waiting badge when pending > 0, and href(file)', () => {
    const changed = new Date(2026, 11, 21, 14, 5).getTime()
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 11, 21, 16, 0).getTime())
    const boards: BoardRow[] = [
      row({ file: 'Butterfly.board.jsonl', title: 'Butterfly vs Btterfly', changed, pending: 2 }),
      row({ file: 'Quiet.board.jsonl', id: 'b-2', title: 'Quiet study', changed: new Date(2026, 10, 3, 9, 0).getTime(), pending: 0 }),
    ]

    act(() => {
      root.render(
        <BoardPicker boards={boards} href={(f) => `/phone.html?at=${encodeURIComponent(f)}`} onRetry={vi.fn()} />,
      )
    })

    expect(container.querySelector('h1')?.textContent).toBe('Boards')
    const list = container.querySelector('[role="list"]')
    expect(list).not.toBeNull()

    const links = [...container.querySelectorAll('a')]
    expect(links).toHaveLength(2)
    expect(links[0]!.getAttribute('href')).toBe('/phone.html?at=Butterfly.board.jsonl')
    expect(links[0]!.textContent).toContain('Butterfly vs Btterfly')
    expect(links[0]!.textContent).toContain(whenChanged(changed, Date.now()))
    expect(links[0]!.textContent).toContain('2 waiting')

    expect(links[1]!.getAttribute('href')).toBe('/phone.html?at=Quiet.board.jsonl')
    expect(links[1]!.textContent).toContain('Quiet study')
    expect(links[1]!.textContent).toContain('3 Nov')
    expect(links[1]!.textContent).not.toContain('waiting')
  })

  it('counts questions with the proposals, as the board does, and a board with questions alone too', () => {
    const boards = [row({ pending: 7, questions: 3 }), row({ file: 'Asks.board.jsonl', id: 'b-2', questions: 2 }), row({ file: 'Done.board.jsonl', id: 'b-3', pending: 1 }), row({ file: 'Quiet.board.jsonl', id: 'b-4' })]
    act(() => root.render(<BoardPicker boards={boards} href={(f) => f} onRetry={vi.fn()} />))
    expect([...container.querySelectorAll('li')].map((li) => li.querySelector('.phone-board-waiting')?.textContent)).toEqual(['10 waiting', '2 waiting', '1 waiting', undefined])
  })

  it('shows non-ok boards with their short reason and makes them not openable', () => {
    const boards: BoardRow[] = [
      row({ file: 'Good.board.jsonl', title: 'Good', state: 'ok' }),
      row({ file: 'Newer.board.jsonl', id: null, title: null, state: 'newer' }),
      row({ file: 'Broken.board.jsonl', id: null, title: null, state: 'unreadable' }),
      row({ file: 'Busy.board.jsonl', id: null, title: null, state: 'busy' }),
    ]

    act(() => {
      root.render(<BoardPicker boards={boards} href={(f) => `/b/${f}`} onRetry={vi.fn()} />)
    })

    const links = [...container.querySelectorAll('a')]
    expect(links).toHaveLength(1)
    expect(links[0]!.textContent).toContain('Good')

    const items = [...container.querySelectorAll('li')]
    expect(items).toHaveLength(4)
    expect(items[1]!.textContent).toContain('Newer.board.jsonl')
    expect(items[1]!.textContent).toContain(WHY.newer)
    expect(items[1]!.querySelector('a')).toBeNull()

    expect(items[2]!.textContent).toContain('Broken.board.jsonl')
    expect(items[2]!.textContent).toContain(WHY.unreadable)
    expect(items[2]!.querySelector('a')).toBeNull()

    expect(items[3]!.textContent).toContain('Busy.board.jsonl')
    expect(items[3]!.textContent).toContain(WHY.busy)
    expect(items[3]!.querySelector('a')).toBeNull()
  })

  it('shows an empty folder state when boards is empty', () => {
    act(() => {
      root.render(<BoardPicker boards={[]} href={(f) => f} onRetry={vi.fn()} />)
    })
    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toContain('No boards yet.')
  })

  it('shows a missing notice naming the absent board', () => {
    act(() => {
      root.render(
        <BoardPicker boards={[row()]} missing="Lost Board" href={(f) => `/b/${f}`} onRetry={vi.fn()} />,
      )
    })
    const status = container.querySelector('[role="status"]')
    expect(status?.textContent).toContain('Lost Board')
  })

  it('shows an unreachable state with a working Try again button when boards is null', () => {
    const onRetry = vi.fn()
    act(() => {
      root.render(<BoardPicker boards={null} href={(f) => f} onRetry={onRetry} />)
    })

    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toMatch(/can.t reach yuriful/i)

    const retry = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Try again')
    expect(retry).not.toBeNull()
    act(() => retry!.click())
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows the file name beside duplicate board titles', () => {
    const boards: BoardRow[] = [
      row({ file: 'Study-1.board.jsonl', id: 'b-1', title: 'Water' }),
      row({ file: 'Study-2.board.jsonl', id: 'b-2', title: 'Water' }),
      row({ file: 'Solo.board.jsonl', id: 'b-3', title: 'Solo' }),
    ]
    act(() => {
      root.render(<BoardPicker boards={boards} href={(f) => `/b/${f}`} onRetry={vi.fn()} />)
    })
    const links = [...container.querySelectorAll('a')]
    expect(links[0]!.textContent).toContain('Study-1.board.jsonl')
    expect(links[1]!.textContent).toContain('Study-2.board.jsonl')
    expect(links[2]!.textContent).not.toContain('Solo.board.jsonl')
  })
})
