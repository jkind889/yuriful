// @vitest-environment node
/// <reference types="node" />
/**
 * What this browser remembers of a folder's boards, at each moment (Slice 3 plan, B3 and "Settled
 * before the tests of 3c were written", point 4), through the real store on a real vault:
 *
 * M1. The last board is written when a board has loaded, and when a new board's first save is
 *     answered. Never by a later save, whatever it renames.
 * M2. The tab's own board is written at those moments and whenever a save's answer carries another
 *     file name.
 * M3. The address still follows a rename, and a browser that refuses a store works without it.
 *
 * "Another tab" is stood in for by writing the last board directly, as a second tab of the same
 * browser would: local storage is shared by every tab, session storage is the tab's own.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Place, TabBoard } from '../model/boardAddress.ts'
import { ABSENT } from './boardStore.ts'
import type { BoardStore, RevisionToken } from './boardStore.ts'
import { browserMemory, lastBoardKey, tabBoardKey } from './boardMemory.ts'
import { chooseStore } from './chooseStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import { none, plainDoc, withVault } from './vaultRules.testkit.ts'

function mapStorage(): Storage {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  }
}

const refusing = (): Storage =>
  new Proxy({} as Storage, {
    get: () => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    },
  })

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A tab on the harness's folder, opened at `place`, with this browser's memory and what the page was told. */
async function openTab(harness: VaultHarness, place: Place) {
  const told: TabBoard[] = []
  const auth = { Authorization: `Bearer ${harness.token}` }
  const choice = await chooseStore({
    place,
    fetch: (input, init) => globalThis.fetch(`${harness.url}${String(input)}`, { ...init, headers: { ...(init?.headers as Record<string, string>), ...auth } }),
    memory: browserMemory,
    onBoard: (board) => told.push(board),
    vaultStore: (info, board) =>
      new HttpBoardStore({ baseUrl: harness.url, token: harness.token, ...(typeof info.vault === 'string' && { vault: { key: info.vault, folder: info.folder } }), ...board }),
    browserBoard: async () => null,
    storage: () => undefined,
  })
  if (choice.kind !== 'vault') throw new Error(`Expected a board, got ${choice.kind}.`)
  const vaultKey = (await (await globalThis.fetch(`${harness.url}/api/vault`, { headers: auth })).json()) as { vault: string }
  const memory = browserMemory(vaultKey.vault)
  return { store: choice.store, told, memory, key: vaultKey.vault }
}

/** A board saved in the folder under `title`, through a store of its own: its id and file. */
async function seedBoard(harness: VaultHarness, title: string): Promise<{ id: string; file: string; token: RevisionToken }> {
  const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, board: null })
  const token = await store.save(plainDoc(title), ABSENT, none)
  const listed = (await (await globalThis.fetch(`${harness.url}/api/boards`, { headers: { Authorization: `Bearer ${harness.token}` } })).json()) as { boards: Array<{ id: string; file: string; title: string }> }
  const row = listed.boards.find((r) => r.title === title)!
  return { id: row.id, file: row.file, token }
}

async function loaded(store: BoardStore) {
  const board = await store.load()
  if (!board) throw new Error('Expected a board to load.')
  return board
}

describe('M1, M2: what a board loading writes', () => {
  it('a load writes the board as last and as the tab’s own, over a last board another tab had written', async () => {
    vi.stubGlobal('localStorage', mapStorage())
    vi.stubGlobal('sessionStorage', mapStorage())
    await withVault('yuriful-memory-load-', undefined, async (harness) => {
      const margins = await seedBoard(harness, 'Margins')
      const tab = await openTab(harness, { kind: 'board', file: margins.file })
      localStorage.setItem(lastBoardKey(tab.key), 'id-other')
      await loaded(tab.store)
      expect(tab.memory.last()).toBe(margins.id)
      expect(tab.memory.tab()).toEqual({ id: margins.id, file: margins.file })
      expect(tab.told).toEqual([{ id: margins.id, file: margins.file }])
    })
  })
})

describe('M1, M2: what a new board’s first save writes', () => {
  it('the first save of a new board writes it as last and as the tab’s own, over a last board another tab had written', async () => {
    vi.stubGlobal('localStorage', mapStorage())
    vi.stubGlobal('sessionStorage', mapStorage())
    await withVault('yuriful-memory-first-', undefined, async (harness) => {
      await seedBoard(harness, 'Margins')
      const tab = await openTab(harness, { kind: 'new' })
      expect(await tab.store.load()).toBeNull()
      localStorage.setItem(lastBoardKey(tab.key), 'id-other')
      await tab.store.save(plainDoc('Record jackets'), ABSENT, none)
      const mine = tab.memory.tab()
      expect(mine?.file).toBe('Record jackets.board.jsonl')
      expect(mine?.id).not.toBe('id-other')
      expect(tab.memory.last()).toBe(mine?.id)
      expect(tab.told).toEqual([mine])
    })
  })
})

describe('M1, M2: what a later save writes', () => {
  it('a save that renames a loaded board writes the tab’s own board with the new file, and leaves the last board another tab opened', async () => {
    vi.stubGlobal('localStorage', mapStorage())
    vi.stubGlobal('sessionStorage', mapStorage())
    await withVault('yuriful-memory-rename-', undefined, async (harness) => {
      const margins = await seedBoard(harness, 'Margins')
      const tab = await openTab(harness, { kind: 'board', file: margins.file })
      const board = await loaded(tab.store)
      // Another tab of this browser opens Record jackets afterwards.
      localStorage.setItem(lastBoardKey(tab.key), 'id-jackets')
      await tab.store.save({ ...board.doc, title: 'Margin studies' }, board.token, none)
      expect(tab.memory.tab()).toEqual({ id: margins.id, file: 'Margin studies.board.jsonl' })
      expect(tab.memory.last()).toBe('id-jackets')
      // The page is still told, so that the address follows the rename (M3).
      expect(tab.told).toEqual([
        { id: margins.id, file: margins.file },
        { id: margins.id, file: 'Margin studies.board.jsonl' },
      ])
    })
  })

  it('a save that renames a new board after its first save leaves the last board another tab opened since', async () => {
    vi.stubGlobal('localStorage', mapStorage())
    vi.stubGlobal('sessionStorage', mapStorage())
    await withVault('yuriful-memory-new-rename-', undefined, async (harness) => {
      const tab = await openTab(harness, { kind: 'new' })
      expect(await tab.store.load()).toBeNull()
      const first = await tab.store.save(plainDoc('Untitled board'), ABSENT, none)
      const id = tab.memory.tab()!.id
      expect(tab.memory.last()).toBe(id)
      localStorage.setItem(lastBoardKey(tab.key), 'id-jackets')
      await tab.store.save(plainDoc('Tour posters'), first, none)
      expect(tab.memory.tab()).toEqual({ id, file: 'Tour posters.board.jsonl' })
      expect(tab.memory.last()).toBe('id-jackets')
    })
  })

  it('a save that does not rename writes neither, and the page is not told again', async () => {
    vi.stubGlobal('localStorage', mapStorage())
    vi.stubGlobal('sessionStorage', mapStorage())
    await withVault('yuriful-memory-same-', undefined, async (harness) => {
      const margins = await seedBoard(harness, 'Margins')
      const tab = await openTab(harness, { kind: 'board', file: margins.file })
      const board = await loaded(tab.store)
      localStorage.setItem(lastBoardKey(tab.key), 'id-jackets')
      const doc = { ...board.doc, objects: board.doc.objects.map((o) => ({ ...o, left: o.left + 40 })) }
      await tab.store.save(doc, board.token, none)
      expect(tab.memory.last()).toBe('id-jackets')
      expect(tab.memory.tab()).toEqual({ id: margins.id, file: margins.file })
      expect(tab.told).toEqual([{ id: margins.id, file: margins.file }])
    })
  })
})

describe('M3: a browser that refuses a store works without it', () => {
  it('with both stores refusing, a board loads, saves and renames, and the page is still told each file', async () => {
    vi.stubGlobal('localStorage', refusing())
    vi.stubGlobal('sessionStorage', refusing())
    await withVault('yuriful-memory-refused-', undefined, async (harness) => {
      const margins = await seedBoard(harness, 'Margins')
      const tab = await openTab(harness, { kind: 'board', file: margins.file })
      const board = await loaded(tab.store)
      await tab.store.save({ ...board.doc, title: 'Margin studies' }, board.token, none)
      expect(tab.memory.last()).toBeNull()
      expect(tab.memory.tab()).toBeNull()
      expect(tab.told.map((b) => b.file)).toEqual([margins.file, 'Margin studies.board.jsonl'])
    })
  })

  it('the keys are the ones point 4 names', { tags: ['base-only'] }, () => {
    expect(lastBoardKey('k')).toBe('yuriful.last.v1.k')
    expect(tabBoardKey('k')).toBe('yuriful.tab.v1.k')
  })
})
