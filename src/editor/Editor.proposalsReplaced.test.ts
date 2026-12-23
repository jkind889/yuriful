/** A tab's Accept of a proposal another agent replaced, or another device decided, a moment before. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ListedProposal } from '../model/proposals/index.ts'
import type { ProposalOutcomeEntry, ProposalOutcomesAnswer } from '../persistence/vaultApi.ts'
import { VaultUnreachableError } from '../persistence/boardStore.ts'
import type { Editor } from './Editor.ts'
import { buildProposal, makeMoodboardDoc, setupProposalEditor } from './Editor.proposals.testkit.ts'
import { tick } from './testing/drive.ts'
import { stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

let host: HTMLDivElement
let editor: Editor | undefined
let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.appendChild(host)
})
afterEach(() => {
  restoreLayout()
  editor?.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

type Refusal = Extract<ProposalOutcomesAnswer, { ok: false }>
const superseded: Refusal = { ok: false, error: 'superseded', detail: 'It was combined into another proposal.' }

/** `found` answers the look at one proposal; without it the store has none, as an older fake. */
async function open(found?: () => Promise<ListedProposal | null | undefined>) {
  const doc = makeMoodboardDoc()
  const p = buildProposal(doc, [{ kind: 'add-text', words: 'Check the spine' }], { id: 'p-1' })
  const env = await setupProposalEditor(host, { doc, proposals: [p] })
  editor = env.editor
  if (found) env.fakeProposals.api.find = found
  const words = () => env.getDoc().objects.filter((o) => o.type === 'text' && o.text === 'Check the spine').length
  const replaced = () => { env.fakeProposals.proposals = [] }
  return { ...env, p, words, replaced, notice: () => env.editor.getState().notice?.message }
}

it('puts nothing on the board when the proposal was already replaced', async () => {
  const t = await open(async () => ({ ...t.p, supersededBy: 'p-2' }))
  t.replaced()
  const done = await t.editor.acceptProposal('p-1')
  expect(done.applied).toEqual([])
  expect([t.words(), t.inner.history.canUndo, t.fakeProposals.decideCalls.length]).toEqual([0, false, 0])
  expect(t.notice()).toContain('combined into another')
  expect(t.editor.pendingProposals()).toEqual([])
})

it('puts nothing on the board when another device decided it first', async () => {
  const t = await open(async () => ({ ...t.p, items: t.p.items.map((i) => ({ ...i, outcome: { state: 'rejected' as const, at: 1 } })) }))
  t.replaced()
  expect((await t.editor.acceptProposal('p-1')).applied).toEqual([])
  expect([t.words(), t.fakeProposals.decideCalls.length]).toEqual([0, 0])
})

it('takes the Accept back, with nothing to redo, when it is replaced while the answer is on its way, and asks no more', async () => {
  const t = await open(async () => t.p)
  const answer = t.fakeProposals.enqueueDecideDeferred()
  expect((await t.editor.acceptProposal('p-1')).applied).toEqual([1])
  expect([t.words(), t.inner.history.canUndo]).toEqual([1, true])
  t.replaced()
  answer.resolve(superseded)
  await tick()
  await tick()
  expect(t.words()).toBe(0)
  expect([t.inner.history.canUndo, t.inner.history.canRedo]).toEqual([false, false])
  expect(t.notice()).toContain('undone')
  await t.flushTimers()
  t.editor.proposalsChanged('Studio sleeves.board.jsonl')
  await tick()
  expect(t.fakeProposals.decideCalls).toHaveLength(1)
})

it('leaves the board alone, and says so, once something else was done after the Accept', async () => {
  const t = await open()
  const answer = t.fakeProposals.enqueueDecideDeferred()
  await t.editor.acceptProposal('p-1')
  t.select('tx-notes')
  t.editor.deleteSelection()
  const after = JSON.stringify(t.getDoc())
  t.replaced()
  answer.resolve(superseded)
  await tick()
  await tick()
  expect(JSON.stringify(t.getDoc())).toBe(after)
  expect(t.words()).toBe(1)
  expect(t.notice()).toContain('still on the board')
})

it('has nothing to take back when the Accept was already undone by hand', async () => {
  const t = await open()
  const answer = t.fakeProposals.enqueueDecideDeferred()
  await t.editor.acceptProposal('p-1')
  t.editor.undo()
  expect(t.words()).toBe(0)
  t.replaced()
  answer.resolve(superseded)
  await tick()
  await tick()
  expect(t.words()).toBe(0)
  expect(t.inner.history.canUndo).toBe(false)
})

it('keeps an Accept whose first answer was lost, and takes back one that lost to another device', async () => {
  for (const own of [true, false]) {
    let made: ProposalOutcomeEntry | undefined = undefined as ProposalOutcomeEntry | undefined
    const t = await open(async () => (made
      ? { ...t.p, items: t.p.items.map((i) => ({ ...i, outcome: { state: 'accepted' as const, at: 1, ...(own && made!.made !== undefined ? { made: made!.made } : { made: 'another' }) } })) }
      : t.p))
    t.fakeProposals.enqueueDecide(async () => { throw new VaultUnreachableError() })
    expect((await t.editor.acceptProposal('p-1')).applied).toEqual([1])
    await tick()
    made = t.fakeProposals.decideCalls[0]!.outcomes[0]
    t.fakeProposals.enqueueDecide(async () => ({ ok: false, error: 'invalid-outcomes', refusals: ['Already decided.'] }))
    t.editor.proposalsChanged('Studio sleeves.board.jsonl')
    for (let i = 0; i < 4; i++) await tick()
    expect(t.fakeProposals.decideCalls).toHaveLength(2)
    expect(t.words(), own ? 'its own' : 'another’s').toBe(own ? 1 : 0)
    t.editor.dispose()
  }
})

it('accepts as before when Yuriful cannot be reached', async () => {
  const t = await open(async () => { throw new VaultUnreachableError() })
  t.fakeProposals.enqueueDecide(async () => { throw new VaultUnreachableError() })
  expect((await t.editor.acceptProposal('p-1')).applied).toEqual([1])
  expect(t.words()).toBe(1)
})
