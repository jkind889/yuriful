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
  let present = true
  const fonts = {
    snapshot: () => (present && ready ? [{ id: font, name: 'Poster' }] : present ? [] : []),
    refresh: vi.fn(async () => {}),
    load: vi.fn(() => face.promise.then(() => { ready = true })), ready: () => ready,
  }
  const setPresent = (v: boolean) => { present = v }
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
  return { pending, fonts, face, plan, setPresent }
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
  // After refresh reports the font present in the vault, settled loads it and allows Accept.
  fonts.snapshot = () => [{ id: font, name: 'Poster' }]
  const done = vi.fn()
  const settled = pending.settled('p').then(done)
  await Promise.resolve()
  expect(done).not.toHaveBeenCalled()
  face.resolve()
  await settled
  expect(height()).toBe(80)
  expect(plan([1]).result?.applied).toEqual([1])
})

it('refuses a vault font deleted after the ghost already loaded it', async () => {
  const { pending, fonts, face, plan, setPresent } = await pendingText()
  fonts.snapshot = () => [{ id: font, name: 'Poster' }]
  face.resolve()
  await pending.settled('p')
  expect(plan([1]).result?.applied).toEqual([1])

  // Font is removed from disk; refresh clears it from snapshot while installed cache still reports ready().
  setPresent(false)
  fonts.snapshot = () => []
  await pending.settled('p')
  const refusal = { n: 1, why: 'The proposed font is unavailable.' }
  expect(plan([1])).toMatchObject({ result: null, notApplied: [refusal] })
  expect(plan()).toMatchObject({ result: { applied: [2] }, notApplied: [refusal] })
  expect(plan([2]).result?.applied).toEqual([2])
})

it('re-reads a linked note on noteChanged and settled, and never pulls an out-of-date dependency into Accept', async () => {
  const board = createEmptyDoc()
  const proposal: Proposal = {
    v: 1, id: 'p-note', board: 'board', base: 'rev', run: 'run', at: 1,
    author: { kind: 'agent', name: 'A' }, reason: 'Add linked note',
    items: [
      { n: 1, kind: 'add-text', note: 'idea.md', name: 'note1', font: 'mono' },
      { n: 2, kind: 'add-text', words: 'Follow-up', place: { below: '#note1' } },
    ],
  }
  let diskWords = 'Plain note words'
  const notes = {
    read: vi.fn(async () => ({ ok: true as const, path: 'idea.md', content: diskWords, revision: 'r1', size: diskWords.length, modifiedAt: 1 })),
    create: vi.fn(),
    save: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    restore: vi.fn(),
    list: vi.fn(),
  }
  const pending = new PendingProposals({
    notes,
    api: { list: async () => ({ ok: true, proposals: [proposal], images: [] }), decide: vi.fn(), image: vi.fn() },
    boardFile: () => 'studio.board.jsonl', ready: () => true, quiet: () => true,
    board: () => ({ key: board, board }), sizer: { textHeight: () => 40 },
    noteWords: () => undefined, imageFiles: () => new Map(), hasImage: () => false,
    takeImage: vi.fn(), changed: vi.fn(), redraw: vi.fn(),
  })
  pending.ask()
  await new Promise(r => setTimeout(r, 0))
  expect(pending.proposals()[0]!.rows[0]!.status.state).toBe('pending')

  // Disk note gains conflicting inline data-font="mono" span; noteChanged + settled refresh it!
  diskWords = 'Has <span data-font="mono">inline mono</span> now'
  pending.noteChanged('idea.md')
  await pending.settled('p-note')
  expect(pending.proposals()[0]!.rows[0]!.status.state).toBe('out-of-date')

  // Accepting row 2 (which references #note1) must NOT pull out-of-date row 1 in!
  let id = 0
  const plan2 = pending.planAccept('p-note', [2], board, () => `made-${++id}`)
  expect(plan2.result?.applied).toEqual([2])
  expect(plan2.result?.board.objects.some(o => o.type === 'text' && o.noteFile === 'idea.md')).toBe(false)

  // Accept all refuses row 1 and applies only row 2.
  const planAll = pending.planAccept('p-note', undefined, board, () => `made-${++id}`)
  expect(planAll.result?.applied).toEqual([2])
  expect(planAll.notApplied).toHaveLength(1)
  expect(planAll.notApplied[0]!.n).toBe(1)
})

it('ignores a stale in-flight note read that resolves after a live noteChanged event', async () => {
  const board = createEmptyDoc()
  const proposal: Proposal = {
    v: 1, id: 'p-race', board: 'board', base: 'rev', run: 'run', at: 1,
    author: { kind: 'agent', name: 'A' }, reason: 'Add linked note',
    items: [{ n: 1, kind: 'add-text', note: 'idea.md', font: 'mono' }],
  }
  const firstRead = deferred<{ ok: true; path: string; content: string; revision: string; size: number; modifiedAt: number }>()
  let calls = 0
  const notes = {
    read: vi.fn(() => {
      calls++
      if (calls === 1) return firstRead.promise
      const content = 'Now <span data-font="mono">conflicting</span>'
      return Promise.resolve({ ok: true as const, path: 'idea.md', content, revision: 'r2', size: content.length, modifiedAt: 2 })
    }),
    create: vi.fn(), save: vi.fn(), rename: vi.fn(), remove: vi.fn(), restore: vi.fn(), list: vi.fn(),
  }
  const pending = new PendingProposals({
    notes,
    api: { list: async () => ({ ok: true, proposals: [proposal], images: [] }), decide: vi.fn(), image: vi.fn() },
    boardFile: () => 'studio.board.jsonl', ready: () => true, quiet: () => true,
    board: () => ({ key: board, board }), sizer: { textHeight: () => 40 },
    noteWords: () => undefined, imageFiles: () => new Map(), hasImage: () => false,
    takeImage: vi.fn(), changed: vi.fn(), redraw: vi.fn(),
  })
  pending.ask()
  await Promise.resolve()
  // Live noteChanged arrives BEFORE the first read settles!
  pending.noteChanged('idea.md')
  firstRead.resolve({ ok: true, path: 'idea.md', content: 'Old plain text', revision: 'r1', size: 14, modifiedAt: 1 })
  await pending.settled('p-race')
  expect(pending.proposals()[0]!.rows[0]!.status.state).toBe('out-of-date')
  expect(pending.planAccept('p-race', undefined, board, () => 'id-1').result).toBeNull()
})

it('refuses a library font when catalog refresh fails instead of trusting stale cached entries', async () => {
  const { pending, fonts, face, plan } = await pendingText()
  fonts.snapshot = () => [{ id: font, name: 'Poster' }]
  face.resolve()
  await pending.settled('p')
  expect(plan([1]).result?.applied).toEqual([1])

  // Catalog refresh fails (e.g. 503): must NOT trust the cached snapshot.
  fonts.refresh = vi.fn(async () => { throw Error('503') })
  await pending.settled('p')
  expect(plan([1])).toMatchObject({ result: null, notApplied: [{ n: 1, why: 'The proposed font is unavailable.' }] })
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
