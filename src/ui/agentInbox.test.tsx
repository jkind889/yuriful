// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { VAULT_HEADER, type AgentInboxAnswer } from '../persistence/vaultApi.ts'
import { agentBoardUnread, isAnswerSeen, markAnswerSeen } from '../persistence/viewStore.ts'
import { AgentInbox } from './AgentInbox.tsx'
import { BoardList } from './BoardList.tsx'

const board = { boardId: 'a', boardTitle: 'Set study', boardFile: 'Set study.board.jsonl', agent: 'Sol', at: 1234 }
const other = { ...board, boardId: 'b', boardTitle: 'New light', boardFile: 'New light.board.jsonl' }
const proposal = { ...board, proposalId: 'p', reason: 'Pair the portraits', waiting: 3 }
const question = { ...board, requestId: 'q', words: 'Which lighting?', choices: ['Day', 'Night'], targetId: 'light' }
const completed = { ...board, requestId: 'done', question: 'Where was this shot?', answer: 'In Prague', hasProposal: false, targetId: 'photo 1' }
const made = { ...other, request: 'Collect the stills' }
const all: AgentInboxAnswer = { ok: true, proposals: [proposal], questions: [question], boards: [made], completed: [completed] }
const empty: AgentInboxAnswer = { ok: true, proposals: [], questions: [], boards: [], completed: [] }
const get = vi.fn<typeof fetch>()
const proposals = vi.fn()
const jump = vi.fn()
const read = vi.fn()
const json = (data: unknown) => new Response(JSON.stringify(data))
let host: HTMLElement
let root: Root
let feed: AgentInboxAnswer

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', get)
  feed = all
  get.mockImplementation(async url => {
    if (url === '/api/agent-inbox') return json(feed)
    if (url === '/api/stash') return json({ ok: true, items: [{ id: 'clip', source: 'Phone', group: '', created: 1, text: 'Keep this' }] })
    throw Error(String(url))
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(() => root.unmount())
  vi.useRealTimers()
  host.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

const render = (signal = 0) => act(async () => root.render(
  <AgentInbox vault="folder" signal={signal} currentBoardFile={board.boardFile}
    onOpenProposals={proposals} onJumpToItem={jump} onReadChange={read} />,
))
const trigger = () => host.querySelector<HTMLButtonElement>('.agent-inbox-toggle')!
const count = () => trigger().querySelector('[data-testid="agent-inbox-count"]')?.textContent
const panel = () => host.querySelector('[role="dialog"]')
const markAll = () => host.querySelector<HTMLButtonElement>('.agent-inbox-panel header button')
const click = (el: HTMLElement) => act(async () => el.click())
const row = (label: string) => [...host.querySelectorAll<HTMLElement>('.agent-inbox-row')].find(el => el.textContent?.includes(label))!

it('counts activities, shows their context, opens this board’s proposals and jumps to its question', async () => {
  await render()
  expect(count()).toBe('4')
  expect(trigger().getAttribute('aria-label')).toBe('Inbox, 4 items')
  expect(get).toHaveBeenCalledWith('/api/agent-inbox', expect.objectContaining({ headers: { [VAULT_HEADER]: 'folder' } }))
  await click(trigger())
  expect(get).toHaveBeenCalledTimes(2)
  expect(row('Proposal').textContent).toContain('3 waiting')
  expect(row('Proposal').textContent).toContain(proposal.reason)
  expect(row('Question').textContent).toContain('2 choices')
  expect(row('Question').textContent).toContain(question.words)
  expect(row('New board').textContent).toContain(made.request)
  expect(row('New board').getAttribute('href')).toBe('/b/New%20light')
  expect(row('Answered').textContent).toContain(completed.question)
  expect(row('Answered').textContent).toContain(completed.answer)
  expect(panel()?.querySelectorAll('time')).toHaveLength(4)
  await click(row('Proposal'))
  expect(proposals).toHaveBeenCalledOnce()
  expect(panel()).toBeNull()
  await click(trigger())
  await click(row('Question'))
  expect(jump).toHaveBeenCalledWith(question.targetId)
  expect(count()).toBe('4')
})

it('links to another board’s panel and cards, marking only the visited answer seen', async () => {
  feed = { ...all, proposals: [{ ...proposal, ...other }], questions: [{ ...question, ...other }], completed: [{ ...completed, ...other }] }
  await render()
  await click(trigger())
  expect(row('Proposal').getAttribute('href')).toBe('/b/New%20light?proposals=1')
  expect(row('Question').getAttribute('href')).toBe('/b/New%20light#light')
  const answer = row('Answered')
  expect(answer.getAttribute('href')).toBe('/b/New%20light#photo%201')
  answer.addEventListener('click', e => e.preventDefault())
  await click(answer)
  expect(jump).not.toHaveBeenCalled()
  expect(isAnswerSeen(completed.requestId, completed.at)).toBe(true)
  expect(agentBoardUnread(other.boardId)).toBe(true)
  expect(count()).toBe('3')
})

it('jumps to a completed request here and only resurfaces a later answer', async () => {
  feed = { ...empty, completed: [completed] }
  await render()
  await click(trigger())
  await click(row('Answered'))
  expect(jump).toHaveBeenCalledWith(completed.targetId)
  expect(count()).toBeUndefined()
  expect(trigger().getAttribute('aria-label')).toBe('Inbox')
  await click(trigger())
  expect(panel()?.textContent).toContain('All caught up')
  expect(markAll()).toBeNull()
  feed = { ...empty, completed: [{ ...completed, at: completed.at + 1 }] }
  await render(1)
  expect(count()).toBe('1')
})

it('keeps pending decisions after Mark all read, even on refresh', async () => {
  await render()
  await click(trigger())
  await click(markAll()!)
  expect(read).toHaveBeenCalledOnce()
  expect(markAll()).toBeNull()
  expect(agentBoardUnread(other.boardId)).toBe(false)
  expect(isAnswerSeen(completed.requestId, completed.at)).toBe(true)
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(get).toHaveBeenCalledTimes(3)
  expect(count()).toBe('2')
  expect(row('Proposal')).toBeTruthy()
  expect(row('Question')).toBeTruthy()
  expect(row('Answered')).toBeUndefined()
  expect(row('New board')).toBeUndefined()
})

it('keeps mouse focus, contains Space, returns focus on Escape and closes on outside press', async () => {
  await render()
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  trigger().dispatchEvent(press)
  expect(press.defaultPrevented).toBe(true)
  await click(trigger())
  const canvas = vi.fn()
  window.addEventListener('keydown', canvas)
  try {
    trigger().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    panel()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(canvas).not.toHaveBeenCalled()
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(trigger())
    await click(trigger())
    expect(document.activeElement).toBe(panel())
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(panel()).toBeNull()
  } finally {
    window.removeEventListener('keydown', canvas)
  }
})

it('syncs badge and open rows when another tab marks Inbox items read', async () => {
  await render()
  await click(trigger())
  expect(count()).toBe('4')
  const unreadRow = row('New board')
  unreadRow.focus()
  expect(document.activeElement).toBe(unreadRow)
  localStorage.setItem('yuriful.opened.v1.' + other.boardId, '1')
  localStorage.setItem('yuriful.seen-answers.v1', JSON.stringify({ [completed.requestId]: completed.at }))
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'yuriful.opened.v1.' + other.boardId }))
  })
  expect(count()).toBe('2')
  expect(row('New board')).toBeUndefined()
  expect(row('Answered')).toBeUndefined()
  expect(document.activeElement).toBe(panel())
  const cut = vi.fn()
  document.addEventListener('cut', cut)
  try {
    document.body.dispatchEvent(new Event('cut', { bubbles: true }))
    expect(cut).not.toHaveBeenCalled()
  } finally {
    document.removeEventListener('cut', cut)
  }
  expect(read).toHaveBeenCalledOnce()
})

it('ignores a late response and distinguishes an unavailable Inbox from an empty one', async () => {
  let finish!: (response: Response) => void
  get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await render()
  get.mockRejectedValueOnce(Error())
  await click(trigger())
  expect(panel()?.textContent).toContain('Retry')
  expect(panel()?.textContent).not.toContain('All caught up')
  feed = empty
  await render(1)
  await act(async () => finish(json(all)))
  expect(count()).toBeUndefined()
  expect(panel()?.textContent).toContain('All caught up')
})

it('keeps Stash unbadged on the left and updates both Inbox and the board row on All boards', async () => {
  let socket!: WebSocket
  vi.stubGlobal('WebSocket', class {
    constructor() { socket = this as unknown as WebSocket }
    close() {}
  })
  const origin = { agent: made.agent, run: 'r', at: made.at, request: made.request }
  feed = empty
  await act(async () => root.render(<BoardList vault="folder" folder="Study" rows={[
    { id: made.boardId, file: made.boardFile, title: made.boardTitle, changed: 1, pending: 0, state: 'ok', origin },
  ]} />))
  expect(host.querySelector('.board-row-unread')).toBeTruthy()
  expect(host.querySelector('.save-area .agent-inbox-toggle')).toBe(trigger())
  expect(count()).toBeUndefined()
  feed = { ...empty, boards: [made], completed: [completed] }
  await act(async () => { socket.onmessage!(new MessageEvent('message', { data: JSON.stringify({ type: 'agent-inbox' }) })) })
  expect(count()).toBe('2')
  await click(trigger())
  await click(markAll()!)
  expect(host.querySelector('.board-row-unread')).toBeNull()
  expect(panel()?.textContent).toContain('All caught up')
  await click(trigger())
  const stash = host.querySelector<HTMLButtonElement>('.header-start .stash-toggle')!
  expect(stash.textContent).toBe('Stash')
  vi.useFakeTimers()
  await click(stash)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(host.querySelector('.inbox-board[aria-label="Stash"]')?.textContent).toContain('Keep this')
  expect(host.querySelector('.inbox-title')?.textContent).toBe('Stash')
  expect(stash.textContent).toBe('Stash')
  expect(host.querySelector('.inbox-count')).toBeNull()
})

it('works with disabled storage and replaces corrupt local read state', () => {
  localStorage.setItem('yuriful.seen-answers.v1', '!')
  markAnswerSeen('id', 5)
  markAnswerSeen('id', 3)
  expect(isAnswerSeen('id', 5)).toBe(true)
  const storage = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw Error() })
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error() })
  try {
    expect(() => markAnswerSeen('id', 6)).not.toThrow()
    expect(isAnswerSeen('id', 6)).toBe(false)
  } finally {
    storage.mockRestore()
    write.mockRestore()
  }
})
