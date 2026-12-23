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

it('does not undo row 2 when a delayed refusal for row 1 arrives after row 2 succeeds', async () => {
  const doc = makeMoodboardDoc()
  const p = buildProposal(doc, [
    { kind: 'add-text', words: 'Row one text' },
    { kind: 'add-text', words: 'Row two text' },
  ], { id: 'p-multi' })
  const env = await setupProposalEditor(host, { doc, proposals: [p] })
  editor = env.editor
  const row1Answer = env.fakeProposals.enqueueDecideDeferred()
  const row2Answer = env.fakeProposals.enqueueDecideDeferred()
  let row1RejectedOnServer = false
  env.fakeProposals.api.find = async () => row1RejectedOnServer
    ? {
        ...p,
        items: [
          { ...p.items[0]!, outcome: { state: 'rejected', at: 1 } },
          { ...p.items[1]!, outcome: { state: 'accepted', at: 2, made: env.fakeProposals.decideCalls[1]?.outcomes[0]?.made } },
        ],
      }
    : p

  expect((await env.editor.acceptProposal('p-multi', [1])).applied).toEqual([1])
  expect((await env.editor.acceptProposal('p-multi', [2])).applied).toEqual([2])
  // Row 2 succeeds first, then row 1's delayed refusal arrives: it MUST NOT undo row 2.
  row1RejectedOnServer = true
  row2Answer.resolve({ ok: true, proposal: { ...p, items: [p.items[0]!, { ...p.items[1]!, outcome: { state: 'accepted', at: 2 } }] } })
  await tick()
  row1Answer.resolve({ ok: false, error: 'invalid-outcomes', refusals: ['Row 1 was already rejected.'] })
  for (let i = 0; i < 4; i++) await tick()

  const texts = env.getDoc().objects.filter((o) => o.type === 'text').map((o) => o.text)
  expect(texts).toContain('Row two text')
  expect(env.editor.getState().notice?.message).toContain('still on the board')
})

it('still rolls back when the decision response was lost and the proposal disappeared because it was superseded', async () => {
  const t = await open(async () => t.p)
  t.fakeProposals.enqueueDecide(async () => { throw new VaultUnreachableError() })
  expect((await t.editor.acceptProposal('p-1')).applied).toEqual([1])
  await tick()
  expect(t.words()).toBe(1)

  // Proposal disappears from active list (superseded remotely) before resend runs.
  t.replaced()
  t.fakeProposals.enqueueDecide(async () => superseded)
  t.editor.proposalsChanged('Studio sleeves.board.jsonl')
  for (let i = 0; i < 5; i++) await tick()

  expect(t.fakeProposals.decideCalls).toHaveLength(2)
  expect(t.words()).toBe(0)
  expect(t.notice()).toContain('undone')
})

it('removes an unbacked video from a refused Accept after a later edit so the board stays savable', async () => {
  const doc = makeMoodboardDoc()
  const p: ListedProposal = {
    ...buildProposal(doc, [{ kind: 'add-text', words: 'seed' }], { id: 'p-vid' }),
    items: [{
      kind: 'add-video', n: 1, asset: 'vid-fresh-1', posterAsset: 'img-poster-1',
      sourceWidth: 320, sourceHeight: 180, durationSec: 2.5, posterTimeSec: 0, caption: 'Dusk study',
    }],
  }
  const env = await setupProposalEditor(host, {
    doc,
    proposals: [p],
  })
  editor = env.editor
  // Seed decoded poster (has bytes) and streaming-only video (0 bytes, url only), matching real HttpBoardStore behavior.
  const posterAsset = { id: 'img-poster-1', name: 'poster.webp', type: 'image/webp', bytes: new Uint8Array([1, 2, 3]).buffer }
  const videoAsset = { id: 'vid-fresh-1', name: 'clip.webm', type: 'video/webm', bytes: new ArrayBuffer(0), url: '/api/assets/clip.webm' }
  env.fakeProposals.images.set('img-poster-1', { file: 'poster.webp', asset: posterAsset })
  env.fakeProposals.api.video = async () => videoAsset
  env.fakeProposals.listHandler = async () => ({
    ok: true,
    proposals: env.fakeProposals.proposals,
    images: [['img-poster-1', 'poster.webp']],
    videos: [['vid-fresh-1', 'clip.webm']],
  })
  await env.assets.load(posterAsset)
  await env.assets.loadVideo(videoAsset)
  env.editor.proposalsChanged('Studio sleeves.board.jsonl')
  await tick()

  const answer = env.fakeProposals.enqueueDecideDeferred()
  expect((await env.editor.acceptProposal('p-vid')).applied).toEqual([1])
  expect(env.getDoc().objects.some((o) => o.type === 'video' && o.assetId === 'vid-fresh-1')).toBe(true)

  // User duplicates the accepted video AND makes a separate edit before the supersession refusal arrives.
  const acceptedVideoId = env.getDoc().objects.find((o) => o.type === 'video' && o.assetId === 'vid-fresh-1')!.id
  env.select(acceptedVideoId)
  env.editor.duplicateSelection()
  expect(env.getDoc().objects.filter((o) => o.type === 'video' && o.assetId === 'vid-fresh-1')).toHaveLength(2)
  env.select('tx-notes')
  env.editor.deleteSelection()
  expect(env.getDoc().objects.some((o) => o.id === 'tx-notes')).toBe(false)

  // Now supersession refusal arrives: later edit stays, caption text survives detached, BOTH original and duplicate unbacked videos are removed, and Undo never restores them.
  env.fakeProposals.proposals = []
  answer.resolve(superseded)
  for (let i = 0; i < 4; i++) await tick()

  const objs = env.getDoc().objects
  expect(objs.some((o) => o.type === 'video' && o.assetId === 'vid-fresh-1')).toBe(false)
  expect(objs.some((o) => o.id === 'tx-notes')).toBe(false)
  const cap = objs.find((o) => o.type === 'text' && o.text === 'Dusk study')
  expect(cap && cap.type === 'text' && cap.captionOf).toBeUndefined()
  expect(env.editor.getState().notice?.message).toContain('video was removed')
  while (env.inner.history.canUndo) {
    env.editor.undo()
    expect(env.getDoc().objects.some((o) => o.type === 'video' && o.assetId === 'vid-fresh-1')).toBe(false)
  }
})

it('does not undo into a duplicated video when the duplicate was deleted before supersession arrives', async () => {
  const doc = makeMoodboardDoc()
  const p: ListedProposal = {
    ...buildProposal(doc, [{ kind: 'add-text', words: 'seed' }], { id: 'p-vid-dup' }),
    items: [{
      kind: 'add-video', n: 1, asset: 'vid-fresh-2', posterAsset: 'img-poster-2',
      sourceWidth: 320, sourceHeight: 180, durationSec: 2.5, posterTimeSec: 0,
    }],
  }
  const env = await setupProposalEditor(host, { doc, proposals: [p] })
  editor = env.editor
  const posterAsset = { id: 'img-poster-2', name: 'poster2.webp', type: 'image/webp', bytes: new Uint8Array([1, 2, 3]).buffer }
  const videoAsset = { id: 'vid-fresh-2', name: 'clip2.webm', type: 'video/webm', bytes: new ArrayBuffer(0), url: '/api/assets/clip2.webm' }
  env.fakeProposals.images.set('img-poster-2', { file: 'poster2.webp', asset: posterAsset })
  env.fakeProposals.api.video = async () => videoAsset
  env.fakeProposals.listHandler = async () => ({
    ok: true,
    proposals: env.fakeProposals.proposals,
    images: [['img-poster-2', 'poster2.webp']],
    videos: [['vid-fresh-2', 'clip2.webm']],
  })
  await env.assets.load(posterAsset)
  await env.assets.loadVideo(videoAsset)
  env.editor.proposalsChanged('Studio sleeves.board.jsonl')
  await tick()

  const answer = env.fakeProposals.enqueueDecideDeferred()
  expect((await env.editor.acceptProposal('p-vid-dup')).applied).toEqual([1])
  const origId = env.getDoc().objects.find((o) => o.type === 'video' && o.assetId === 'vid-fresh-2')!.id
  env.select(origId)
  env.editor.duplicateSelection()
  const dupId = env.getDoc().objects.find((o) => o.type === 'video' && o.id !== origId)!.id
  env.select(dupId)
  env.editor.deleteSelection()
  // Board now matches step.after visually, while history holds the duplicate step just behind it.
  env.fakeProposals.proposals = []
  answer.resolve(superseded)
  for (let i = 0; i < 4; i++) await tick()

  expect(env.getDoc().objects.some((o) => o.type === 'video' && o.assetId === 'vid-fresh-2')).toBe(false)
  while (env.inner.history.canUndo) {
    env.editor.undo()
    expect(env.getDoc().objects.some((o) => o.type === 'video' && o.assetId === 'vid-fresh-2')).toBe(false)
  }
  while (env.inner.history.canRedo) {
    env.editor.redo()
    expect(env.getDoc().objects.some((o) => o.type === 'video' && o.assetId === 'vid-fresh-2')).toBe(false)
  }
})
