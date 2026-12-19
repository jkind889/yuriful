import { expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { Proposal } from '../model/proposals/index.ts'
import { PendingProposals } from './pendingProposals.ts'
import { deferred } from './testing/fakes.ts'

const font = `font-${'a'.repeat(64)}` as const

async function pendingText() {
  const board = createEmptyDoc()
  const proposal: Proposal = {
    v: 1, id: 'p', board: 'board', base: 'rev', run: 'run', at: 1,
    author: { kind: 'agent', name: 'A' }, reason: 'Add the credits',
    items: [
      { n: 1, kind: 'add-text', words: 'Credits', name: 'title', font, fontName: 'Poster' },
      { n: 2, kind: 'add-text', words: 'Director', font: 'mono', place: { below: '#title' } },
    ],
  }
  const face = deferred<void>()
  let ready = false
  const fonts = {
    snapshot: () => [], refresh: vi.fn(async () => {}),
    load: vi.fn(() => face.promise.then(() => { ready = true })), ready: () => ready,
  }
  const pending = new PendingProposals({
    fonts, notes: null,
    api: { list: async () => ({ ok: true, proposals: [proposal], images: [] }), decide: vi.fn(), image: vi.fn() },
    boardFile: () => 'studio.board.jsonl', ready: () => true, quiet: () => true,
    board: () => ({ key: board, board }), sizer: { textHeight: () => ready ? 80 : 40 },
    noteWords: () => undefined, imageFiles: () => new Map(), hasImage: () => false,
    takeImage: vi.fn(), changed: vi.fn(), redraw: vi.fn(),
  })
  let id = 0
  const plan = (rows?: number[]) => pending.planAccept(proposal.id, rows, board, () => `made-${++id}`)
  pending.ask()
  await Promise.resolve()
  return { pending, fonts, face, plan }
}

it('loads an imported face for new text and waits for it before accepting the measured card', async () => {
  const { pending, fonts, face, plan } = await pendingText()
  expect(fonts.refresh).toHaveBeenCalledOnce()
  expect(fonts.load.mock.calls).toEqual([[font]])
  const height = () => {
    const row = pending.proposals()[0]!.rows[0]!.resolved
    if (row?.kind !== 'add-text') throw Error('Expected a pending text card')
    return row.box.bottom - row.box.top
  }
  expect(height()).toBe(40)
  const done = vi.fn()
  const settled = pending.settled('p').then(done)
  await Promise.resolve()
  expect(done).not.toHaveBeenCalled()
  face.resolve()
  await settled
  expect(height()).toBe(80)
  expect(plan([1]).result?.applied).toEqual([1])
})

it('keeps text with a failed font pending, including when another row refers to it', async () => {
  const { pending, face, plan } = await pendingText()
  const settled = pending.settled('p')
  face.reject(Error('Missing font'))
  await settled
  const refusal = { n: 1, why: 'The proposed font is unavailable.' }
  expect(plan([1])).toMatchObject({ result: null, notApplied: [refusal] })
  expect(plan()).toMatchObject({ result: { applied: [2] }, notApplied: [refusal] })
  expect(plan([2]).result?.applied).toEqual([2])
})
