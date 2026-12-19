// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Editor } from '../editor/Editor.ts'
import { deferred, FakeAssets, FakeCardMeasurer } from '../editor/testing/fakes.ts'
import { createEmptyDoc } from '../model/doc.ts'
import { VAULT_HEADER, type BoardRow } from '../persistence/vaultApi.ts'
import { BoardList } from './BoardList.tsx'
import { CanvasOptionsMenu } from './CanvasOptionsMenu.tsx'

vi.mock('fabric', () => import('../editor/testing/fakeFabric.ts'))

let root: Root
let editor: Editor
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  editor?.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

const button = (label: string) => [...document.querySelectorAll('button')].find(b => (b.ariaLabel ?? b.textContent) === label)
const checkbox = () => [...document.querySelectorAll('label')].find(l => l.textContent === 'Allow direct edits')?.querySelector('input')

it.each([true, false, undefined])('only offers direct edits in Canvas options on agent boards (origin %s)', async agentBoard => {
  const gate = deferred<boolean>()
  const setDirectEdits = vi.fn(() => gate.promise)
  editor = new Editor(document.createElement('div'), {
    load: async () => ({ doc: createEmptyDoc(), assets: new Map(), token: { kind: 'rev', rev: '1' }, agentBoard }),
    save: vi.fn(), pruneAssets: vi.fn().mockResolvedValue(undefined),
    ...(agentBoard !== undefined && { setDirectEdits }),
  }, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
  await editor.init()
  act(() => root.render(<CanvasOptionsMenu editor={editor} />))
  act(() => button('Canvas options')!.click())
  expect(Boolean(checkbox())).toBe(Boolean(agentBoard))
  expect(Boolean(document.querySelector('[role="separator"]'))).toBe(Boolean(agentBoard))
  if (!agentBoard) return
  act(() => checkbox()!.focus())
  act(() => checkbox()!.click())
  expect(setDirectEdits).toHaveBeenCalledExactlyOnceWith(true)
  expect(checkbox()!.disabled).toBe(false)
  expect(checkbox()!.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(checkbox())
  act(() => checkbox()!.click())
  expect(setDirectEdits).toHaveBeenCalledTimes(1)
  await act(async () => gate.resolve(true))
  expect(checkbox()!.checked).toBe(true)
  expect(checkbox()!.getAttribute('aria-disabled')).toBeNull()
  expect(document.activeElement).toBe(checkbox())
})

it('limits the board action to readable agent boards, refreshes the badge, and shows a refusal', async () => {
  const row: BoardRow = {
    file: 'A B.board.jsonl', id: 'a', title: 'Cover', state: 'ok', pending: 0, changed: 1, directEdits: true,
    origin: { agent: 'Iris', at: 1, request: 'A cover', run: 'r1' },
  }
  const rows: BoardRow[] = [
    row, { ...row, file: 'Mine.board.jsonl', title: 'Mine', id: 'b', origin: undefined },
    { ...row, file: 'Busy.board.jsonl', id: null, state: 'busy', directEdits: false },
  ]
  const result = deferred<Response>()
  const list = () => Response.json({ boards: [{ ...row, directEdits: false }], deleted: [] })
  const queue = [
    () => result.promise,
    () => Promise.resolve(list()),
    () => Promise.resolve(Response.json({ ok: false, error: 'other-board' }, { status: 409 })),
    () => Promise.resolve(list()),
  ]
  const fetch = vi.fn((url: string) =>
    url === '/api/agent-inbox'
      ? Promise.resolve(Response.json({ ok: true, proposals: [], questions: [], boards: [], completed: [] }))
      : queue.shift()!(),
  )
  vi.stubGlobal('fetch', fetch)
  act(() => root.render(<BoardList folder="Vault" vault="key" rows={rows} />))
  expect(document.querySelectorAll('.board-row-direct')).toHaveLength(1)
  expect(document.querySelector('.board-row-origin .board-row-direct')?.textContent).toBe('Direct edits')
  act(() => button('Actions for Mine')!.click())
  expect(document.querySelector('[role="menu"]')!.textContent).not.toContain('direct edits')
  act(() => button('Actions for Busy.board.jsonl')!.click())
  expect(document.querySelector('[role="menu"]')!.textContent).not.toContain('direct edits')
  act(() => button('Actions for Cover')!.click())
  act(() => button('Turn off direct edits')!.click())
  expect(button('Actions for Mine')!.disabled).toBe(true)
  expect(fetch).toHaveBeenCalledWith('/api/boards/A%20B.board.jsonl/direct-edits', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ id: 'a', enabled: false }), headers: expect.objectContaining({ [VAULT_HEADER]: 'key' }),
  }))
  await act(async () => result.resolve(Response.json({ ok: true, directEdits: false })))
  expect(document.querySelector('.board-row-direct')).toBeNull()
  expect(document.activeElement).toBe(button('Actions for Cover'))
  act(() => button('Actions for Cover')!.click())
  await act(async () => button('Allow direct edits')!.click())
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('different board')
  expect(document.querySelector('.board-row-direct')).toBeNull()
})
