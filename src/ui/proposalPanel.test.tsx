// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { Editor, EditorState } from '../editor/Editor.ts'
import type { PendingProposal } from '../editor/pendingProposals.ts'
import type { Proposal } from '../model/proposals/index.ts'
import type { RequestCard } from '../model/requests.ts'
import { linkedProposals } from './Annotations.tsx'
import { ProposalPanel } from './ProposalPanel.tsx'

const file = 'Study #2.board.jsonl'
const proposal: Proposal = {
  v: 1, id: 'p/1', board: 'b', author: { kind: 'agent', name: 'Sol' }, run: 'run', at: 1, base: 'base',
  reason: 'Pair the portraits', preview: { overview: true, close: true },
  items: [{ kind: 'add-text', n: 1, words: 'Day' }, { kind: 'add-text', n: 2, words: 'Night' }],
}
const path = '/api/boards/Study%20%232.board.jsonl/proposals/p%2F1/preview/'
const onClose = vi.fn()
const accept = vi.fn(async () => ({ applied: [1], notApplied: [] }))
const reject = vi.fn()
const reveal = vi.fn()
const canvas = vi.fn()
let host: HTMLElement
let root: Root
let list: PendingProposal[]
const editor = {
  subscribe: () => () => {},
  pendingProposals: () => list,
  pendingShown: () => true,
  clearPendingHighlight: () => {},
  acceptProposal: accept, rejectProposal: reject, revealPendingRow: reveal,
} as unknown as Editor
const state = { ready: true, readOnly: null } as EditorState

beforeAll(() => {
  // jsdom has a dialog element but no modal methods or native focus restoration.
  if (typeof HTMLDialogElement.prototype.showModal === 'function') return
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  return () => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  }
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  window.addEventListener('keydown', canvas)
  root = createRoot(host)
  list = [{ proposal, rows: proposal.items.map(({ n }) => ({ n, status: { state: 'pending' } })) }]
  return () => {
    window.removeEventListener('keydown', canvas)
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

function render(boardFile: string | null = file) {
  act(() => root.render(<ProposalPanel id="panel" boardFile={boardFile} editor={editor} state={state} onClose={onClose} />))
}
const image = (inEl: Element = host) => inEl.querySelector('img')
const opener = () => image()!.closest('button')!
const dialog = () => host.querySelector<HTMLDialogElement>('[role="dialog"][aria-label="Proposal preview"]')
const button = (words: string, inEl: Element = host) => [...inEl.querySelectorAll('button')].find(b => b.textContent === words)!
function key(el: Element, key: string, repeat = false) {
  const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true })
  act(() => { el.dispatchEvent(event) })
  return event
}

it('starts with the close view and switches the encoded URL and pressed state for just that proposal', () => {
  list.push({ ...list[0]!, proposal: { ...proposal, id: 'other' } })
  render()
  expect(image()?.getAttribute('src')).toBe(path + 'close?id=b')
  expect(button('Close view').getAttribute('aria-pressed')).toBe('true')
  act(() => button('Overview').click())
  expect(image()?.getAttribute('src')).toBe(path + 'overview?id=b')
  expect(button('Overview').getAttribute('aria-pressed')).toBe('true')
  expect(button('Close view').getAttribute('aria-pressed')).toBe('false')
  expect(host.querySelectorAll('img')[1]?.src).toMatch(/other\/preview\/close\?id=b$/)
})

it('needs a folder file and a saved overview, and omits the switch for one picture', () => {
  render(null)
  expect(image()).toBeNull()
  list = [{ ...list[0]!, proposal: { ...proposal, preview: undefined } }]
  render()
  expect(image()).toBeNull()
  list = [{ ...list[0]!, proposal: { ...proposal, preview: { overview: true } } }]
  render()
  expect(image()?.getAttribute('src')).toBe(path + 'overview?id=b')
  act(() => opener().click())
  expect(image(dialog()!)?.getAttribute('src')).toBe(path + 'overview?id=b')
  expect(host.querySelector('[aria-pressed]')).toBeNull()
})

it('falls back to overview if close view fails, hides only when every view fails, and retries on a different board file', () => {
  render()
  const row = host.querySelector<HTMLElement>('.proposal-row')!
  row.focus()
  act(() => { image()!.dispatchEvent(new Event('error')) })
  expect(image()?.getAttribute('src')).toBe(path + 'overview?id=b')
  expect(host.querySelector('[aria-pressed]')).toBeNull()
  act(() => { image()!.dispatchEvent(new Event('error')) })
  expect(image()).toBeNull()
  expect(document.activeElement).toBe(row)
  expect(host.querySelectorAll('.proposal-row')).toHaveLength(2)
  render('New.board.jsonl')
  expect(image()?.src).toContain('/New.board.jsonl/')
})

it('keeps focus on the preview button when a keyboard view switch fails and falls back', () => {
  render()
  const overviewBtn = button('Overview')
  overviewBtn.focus()
  act(() => overviewBtn.click())
  expect(document.activeElement).toBe(overviewBtn)
  act(() => { image()!.dispatchEvent(new Event('error')) })
  expect(image()?.getAttribute('src')).toBe(path + 'close?id=b')
  expect(document.activeElement).toBe(opener())
})

it('keeps focus in Proposals if the expanded picture fails and no fallback remains', () => {
  list = [{ ...list[0]!, proposal: { ...proposal, preview: { overview: true } } }]
  render()
  act(() => opener().click())
  act(() => { image(dialog()!)!.dispatchEvent(new Event('error')) })
  expect(dialog()).toBeNull()
  expect(image()).toBeNull()
  expect(document.activeElement).toBe(host.querySelector('.proposals'))
  expect(onClose).not.toHaveBeenCalled()
})

it('keeps the chosen view, consumes Escape in the lightbox and returns focus for a second Escape', () => {
  render()
  const trigger = opener()
  for (const press of [' ', 'Enter']) {
    expect(key(trigger, press).defaultPrevented).toBe(false)
    expect(key(trigger, press, true).defaultPrevented).toBe(true)
  }
  act(() => trigger.click())
  const modal = dialog()!
  expect(modal.open).toBe(true)
  expect(modal.getAttribute('aria-modal')).toBe('true')
  expect(modal.contains(document.activeElement)).toBe(true)
  act(() => button('Overview', modal).click())
  expect(image(modal)?.getAttribute('src')).toBe(path + 'overview?id=b')
  key(document.activeElement!, 'Delete')
  expect(key(document.activeElement!, 'Escape').defaultPrevented).toBe(true)
  expect(dialog()).toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(trigger)
  expect(image()?.getAttribute('src')).toBe(path + 'overview?id=b')
  key(trigger, 'Escape', true)
  expect(onClose).not.toHaveBeenCalled()
  key(trigger, 'Escape')
  expect(onClose).toHaveBeenCalledExactlyOnceWith(true)
  expect(canvas).not.toHaveBeenCalled()
})

it('closes from the backdrop or Close button, leaving clicks on the picture alone', () => {
  render()
  const trigger = opener()
  act(() => trigger.click())
  act(() => image(dialog()!)!.click())
  expect(dialog()?.open).toBe(true)
  act(() => dialog()!.click())
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(trigger)
  act(() => trigger.click())
  act(() => button('Close', dialog()!).click())
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(onClose).not.toHaveBeenCalled()
})

it('lists warning text before the rows even without pictures and omits an empty or absent list', () => {
  const warnings = ['The portraits overlap. Fine if intended.', 'The title is small. Fine if intended.']
  list = [{ ...list[0]!, proposal: { ...proposal, warnings } }]
  render(null)
  const callout = host.querySelector('.proposal-warnings[aria-label="Warnings"]')!
  expect([...callout.querySelectorAll('li')].map(li => li.textContent)).toEqual(warnings)
  expect(callout.nextElementSibling?.className).toBe('proposal-rows')
  for (const empty of [[], undefined]) {
    list = [{ ...list[0]!, proposal: { ...proposal, warnings: empty } }]
    render()
    expect(host.querySelector('.proposal-warnings')).toBeNull()
  }
})

it('keeps tick and decision keys in the panel and moves focus to the next row after a decision', async () => {
  render()
  const first = host.querySelector<HTMLElement>('.proposal-row')!
  const tick = first.querySelector('input')!
  key(first, 'Enter')
  key(first, 'Enter', true)
  expect(reveal).toHaveBeenCalledExactlyOnceWith(proposal.id, 1)
  expect(key(tick, ' ').defaultPrevented).toBe(false)
  act(() => tick.click())
  act(() => button('Overview').click())
  expect(tick.checked).toBe(true)
  const rejectTicked = button('Reject ticked')
  expect(key(rejectTicked, 'Enter', true).defaultPrevented).toBe(true)
  await act(async () => rejectTicked.click())
  expect(reject).toHaveBeenCalledExactlyOnceWith(proposal.id, [1])
  const acceptOne = button('Accept', first)
  acceptOne.focus()
  expect(key(acceptOne, 'Enter').defaultPrevented).toBe(false)
  await act(async () => acceptOne.click())
  expect(accept).toHaveBeenCalledExactlyOnceWith(proposal.id, [1])
  list = [{ proposal, rows: list[0]!.rows.slice(1) }]
  render()
  expect(document.activeElement).toBe(button('Accept'))
  expect(button('Accept all')).toBeDefined()
  expect(canvas).not.toHaveBeenCalled()
})

it('says what a combined proposal was made from, and folds away only what is known', () => {
  const details = () => host.querySelector('details')
  render()
  expect(details()).toBeNull()
  expect(host.textContent).not.toContain('Combined')
  list = [{ ...list[0]!, proposal: {
    ...proposal, model: 'claude-opus-5-6', supersedes: ['a', 'b'],
    contributors: [{ id: 'a', agent: 'Codex', model: 'gpt-6.3-astra', run: 'run-one-1' }, { id: 'b', agent: 'Claude', run: 'run-two-2' }],
  } }]
  act(() => root.unmount())
  root = createRoot(host)
  render()
  expect(host.querySelector('.proposal-author')?.textContent).toBe('claude-opus-5-6')
  expect(host.querySelector('.proposal-combined')?.textContent).toBe('Combined 2 proposals')
  expect(details()!.open).toBe(false)
  for (const words of ['gpt-6.3-astra · Codex', 'Claude', 'Codex']) expect(details()!.textContent).toContain(words)
  expect(details()!.textContent).not.toContain('Passed')
  expect(details()!.textContent).not.toContain('nknown')
  key(details()!.querySelector('summary')!, ' ')
  expect(canvas).not.toHaveBeenCalled()
})

it('leads an open request to every waiting proposal made for it, and a question to the one that replaced its own', () => {
  const waiting = [
    { proposal: { ...proposal, id: 'a', request: 'r' }, rows: [] }, { proposal: { ...proposal, id: 'b', request: 'other' }, rows: [] },
    { proposal: { ...proposal, id: 'c', request: 'r', supersedes: ['old'] }, rows: [] },
  ]
  const card = { v: 1, id: 'r', board: 'b', at: 1, version: 1, x: 0, y: 0, words: 'More?', target: { ids: ['f'] } } as unknown as RequestCard
  const question = { agent: 'Sol', choices: ['A', 'B'] }
  expect(linkedProposals(card, waiting)).toEqual(['a', 'c'])
  expect(linkedProposals({ ...card, answer: { agent: 'Sol', at: 1, words: 'Done' } } as RequestCard, waiting)).toEqual([])
  expect(linkedProposals({ ...card, question } as RequestCard, waiting)).toEqual([])
  expect(linkedProposals({ ...card, question: { ...question, proposal: 'old' } } as RequestCard, waiting)).toEqual(['c'])
  expect(linkedProposals({ ...card, question: { ...question, proposal: 'old', reply: 'A' } } as RequestCard, waiting)).toEqual([])
})
