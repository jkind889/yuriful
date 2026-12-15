/**
 * The name of a new board is selected in an empty folder too (Slice 3 plan, "The owner's answer
 * (8 December 2026)", rules S1 to S5, with B2 and B4): what `chooseStore` answers for each way of
 * arriving. `isNew` is the page's cue to select the name once the board has opened; whether it then
 * does is decided by the board as it opens (still new, and editable), which the browser tests hold
 * (`e2e/boardAddresses.spec.ts`).
 */
import { describe, expect, it, vi } from 'vitest'
import type { Place, TabBoard } from '../model/boardAddress.ts'
import type { BoardMemory } from './boardMemory.ts'
import type { BoardStore } from './boardStore.ts'
import { chooseStore } from './chooseStore.ts'
import type { StoreChoice } from './chooseStore.ts'
import type { BoardRow } from './vaultApi.ts'
import { LISTED_BOARDS, vaultStartFetch } from './vaultRules.testkit.ts'

const info = { format: 1, folder: 'Studio', device: 'naky', vault: 'k' }
const MOOD: BoardRow = { file: 'Moodboard.board.jsonl', id: 'id-mood', title: 'Moodboard', changed: 2, state: 'ok', pending: 0 }
const SLEEVES: BoardRow = { file: 'Sleeves.board.jsonl', id: 'id-sleeves', title: 'Sleeves', changed: 1, state: 'ok', pending: 0 }

const fakeVault = () => ({ load: async () => null, save: vi.fn(), pruneAssets: async () => {} }) as unknown as BoardStore

function memoryOf(last: string | null = null, tab: TabBoard | null = null): (vault: string) => BoardMemory {
  return () => ({ last: () => last, tab: () => tab, opened: () => {}, renamed: () => {} })
}

function emptyStorage(): Storage {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  }
}

const choose = (place: Place | undefined, rows: readonly BoardRow[], memory = memoryOf()) =>
  chooseStore({ fetch: vaultStartFetch(info, rows), vaultStore: fakeVault, memory, place, browserBoard: async () => null, storage: emptyStorage })

const isNewOf = (choice: StoreChoice) => (choice.kind === 'vault' ? choice.isNew === true : false)

describe('S1: every new board of a folder is a new board, however it was reached', () => {
  it('/ in a folder with no board lands on /new, and its board is new (S1, B2)', async () => {
    const choice = await choose({ kind: 'root' }, [])
    expect(choice.kind).toBe('vault')
    expect((choice as { address?: string }).address).toBe('/new')
    expect(isNewOf(choice)).toBe(true)
  })

  it('/ in a folder with no board, where this browser remembers a board since deleted: still /new, still new (S1, B2)', async () => {
    const choice = await choose({ kind: 'root' }, [], memoryOf('id-deleted', { id: 'id-deleted', file: 'Gone.board.jsonl' }))
    expect((choice as { address?: string }).address).toBe('/new')
    expect(isNewOf(choice)).toBe(true)
  })

  it('/new in a folder with no board is new, and its address is left as it is (S1, B4)', async () => {
    const choice = await choose({ kind: 'new' }, [])
    expect(choice.kind).toBe('vault')
    expect((choice as { address?: string }).address).toBeUndefined()
    expect(isNewOf(choice)).toBe(true)
  })

  it('/new in a folder with boards (New board on the list) is new (S1, B4)', async () => {
    const choice = await choose({ kind: 'new' }, [MOOD, SLEEVES], memoryOf('id-mood'))
    expect(choice.kind).toBe('vault')
    expect(isNewOf(choice)).toBe(true)
  })

  it('S2: the empty folder’s board stays new in what chooseStore answers, the first copy included: whether it is still new is told as it opens', async () => {
    // The first copy runs in the opening, after this answer; the page selects the name only while the board it opened is still new.
    const choice = await choose({ kind: 'root' }, [])
    expect(choice.kind === 'vault' && typeof choice.opening).toBe('function')
    expect(isNewOf(choice)).toBe(true)
  })

  it('S3: a reload of /new, before anything was written, is again a new board', async () => {
    const first = await choose({ kind: 'root' }, [])
    expect((first as { address?: string }).address).toBe('/new')
    expect(isNewOf(first)).toBe(true)
    const reload = await choose({ kind: 'new' }, [])
    expect(isNewOf(reload)).toBe(true)
  })
})

describe('S4: nothing is new on a board opened at its address, on the list, or in browser storage', () => {
  it('/ landing on the board this browser opened last: not new (S4, B2)', async () => {
    const choice = await choose({ kind: 'root' }, [MOOD, SLEEVES], memoryOf('id-sleeves'))
    expect(choice.kind).toBe('vault')
    expect((choice as { address?: string }).address).toBe('/b/Sleeves')
    expect(isNewOf(choice)).toBe(false)
  })

  it.each(LISTED_BOARDS)('a board opened at its address, %s: not new (S4)', async (_what, row) => {
    const choice = await choose({ kind: 'board', file: row.file }, [row])
    expect(choice.kind).toBe('vault')
    expect(isNewOf(choice)).toBe(false)
  })

  it('a reload that follows a renamed board by its id: not new (S4, point 5)', async () => {
    const renamed: BoardRow = { ...MOOD, file: 'Album.board.jsonl', title: 'Album' }
    const choice = await choose({ kind: 'board', file: 'Moodboard.board.jsonl' }, [renamed], memoryOf('id-mood', { id: 'id-mood', file: 'Moodboard.board.jsonl' }))
    expect((choice as { address?: string }).address).toBe('/b/Album')
    expect(isNewOf(choice)).toBe(false)
  })

  it('/ with boards and none remembered, /boards, and an unknown address show the list (S4)', async () => {
    for (const place of [{ kind: 'root' }, { kind: 'list' }, { kind: 'unknown' }] as Place[]) {
      const choice = await choose(place, [MOOD])
      expect(choice.kind, place.kind).toBe('list')
    }
  })

  it('a vault opened without a place (before addresses) is not new, with or without a board (S4)', async () => {
    expect(isNewOf(await choose(undefined, []))).toBe(false)
    expect(isNewOf(await choose(undefined, [MOOD]))).toBe(false)
  })

  it.each([{ kind: 'root' }, { kind: 'new' }] as Place[])('the plain development server at %o: browser storage, nothing new (S4)', async (place) => {
    const browserStore = vi.fn(fakeVault)
    const choice = await chooseStore({ fetch: async () => new Response('', { status: 404 }), browserStore, place, storage: emptyStorage })
    expect(choice.kind).toBe('browser')
    expect('isNew' in choice).toBe(false)
  })
})
