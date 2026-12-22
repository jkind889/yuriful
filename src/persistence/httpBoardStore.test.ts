// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { diffBoards } from '../model/ops.ts'
import { writeBoardFile } from '../model/boardFile.ts'
import { clone, makeCompactText } from '../model/opsRules.testkit.ts'
import { ABSENT, StorageBusyError, tokensMatch } from './boardStore.ts'
import type { OpEntry, RevisionToken } from './boardStore.ts'
import type { BoardDoc, StoredAsset } from '../model/types.ts'
import { HttpBoardStore, VaultUnreachableError } from './httpBoardStore.ts'
import { VAULT_HEADER } from './vaultApi.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import type { SaveRequest } from './vaultApi.ts'
import { holdExclusively } from '../../server/testing.ts'
import { firstBoardFilePath, holdFile, makeAsset, having, none, plainDoc, withVault } from './vaultRules.testkit.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

/** Every request the store sends, with its JSON body when it has one. */
function watchRequests(): Array<{ method: string; url: string; body: SaveRequest | null }> {
  const seen: Array<{ method: string; url: string; body: SaveRequest | null }> = []
  const real = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as SaveRequest) : null
    seen.push({ method: init?.method ?? 'GET', url: String(input), body })
    return real(input, init)
  })
  return seen
}

const entry = (before: BoardDoc, after: BoardDoc, base: RevisionToken): OpEntry => ({ ops: diffBoards(before, after), author: { kind: 'person', device: '' }, at: 1, base })

describe('HttpBoardStore: what it sends', () => {
  const origin = { agent: 'Iris', run: 'r1', at: 1, request: 'A cover' }
  const answer = (title: string, id = 'one') => ({
    state: 'ok', file: title + '.board.jsonl', device: 'here', rev: title, images: [],
    text: writeBoardFile(plainDoc(title), { id, savedBy: 'here', origin }),
  })

  it('uses the vault key and stable id for direct edits and reports refusals', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ ...answer('A B'), directEdits: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, directEdits: false }))
      .mockResolvedValueOnce(Response.json({ ok: false, error: 'other-board' }, { status: 409 }))
    const store = new HttpBoardStore({ board: 'A B.board.jsonl', vault: { key: 'key', folder: 'Books' } })
    expect(await store.load()).toMatchObject({ agentBoard: true, directEdits: true })
    expect(await store.setDirectEdits(false)).toBe(false)
    expect(fetch).toHaveBeenLastCalledWith('/api/boards/A%20B.board.jsonl/direct-edits', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ [VAULT_HEADER]: 'key' }), body: JSON.stringify({ id: 'one', enabled: false }),
    }))
    await expect(store.setDirectEdits(true)).rejects.toThrow(/different board/i)
  })

  it('follows a second rename by id and refuses a replacement board or missing assets without changing the address', async () => {
    const onBoard = vi.fn()
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(answer('A')))
      .mockResolvedValueOnce(Response.json({ state: 'gone' }))
      .mockResolvedValueOnce(Response.json({ boards: [{ id: 'one', file: 'C.board.jsonl' }] }))
      .mockResolvedValueOnce(Response.json({ ...answer('C'), directEdits: true }))
      .mockResolvedValueOnce(Response.json(answer('D', 'two')))
      .mockResolvedValueOnce(Response.json({ ...answer('E'), images: [['photo', null]] }))
    const store = new HttpBoardStore({ board: 'A.board.jsonl', onBoard })
    await store.load()
    expect(await store.reloadExternal('B.board.jsonl')).toMatchObject({ doc: { title: 'C' }, token: { rev: 'C' }, agentBoard: true, directEdits: true })
    expect(fetch).toHaveBeenLastCalledWith('/api/boards/C.board.jsonl', expect.anything())
    expect(onBoard).toHaveBeenLastCalledWith({ id: 'one', file: 'C.board.jsonl' }, 'renamed')
    expect(await store.reloadExternal('D.board.jsonl')).toBeNull()
    await expect(store.reloadExternal('E.board.jsonl')).rejects.toThrow(/Reload/)
    expect(store.boardFile()).toBe('C.board.jsonl')
    expect(onBoard).toHaveBeenCalledTimes(2)
  })

  it('checks new videos with HEAD, retries discarded reads, and reuses held assets', async () => {
    const file = 'clip-v.webm'
    const doc = plainDoc('Video', ['photo'])
    doc.objects.push({ type: 'video', id: 'clip', assetId: 'v', left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 200, sourceHeight: 100, durationSec: 2 })
    const video = { ...answer('Video'), text: writeBoardFile(doc, { id: 'one', savedBy: 'here' }), images: [['photo', 'cover-photo.png'], ['v', file]] }
    const first = { ...answer('A'), text: writeBoardFile(plainDoc('A', ['photo']), { id: 'one', savedBy: 'here' }), images: [['photo', 'cover-photo.png']], directEdits: true }
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(new Response('bytes'))
      .mockResolvedValueOnce(Response.json(video))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(video))
      .mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(Response.json(video))
      .mockResolvedValueOnce(new Response())
    const store = new HttpBoardStore({ board: first.file })
    expect(await store.load()).toMatchObject({ agentBoard: false, directEdits: false })
    await expect(store.reloadExternal(video.file)).rejects.toThrow(/Reload/)
    expect(await store.reloadExternal(video.file, async () => false)).toBeNull()
    expect(store.boardFile()).toBe(first.file)
    const loaded = await store.reloadExternal(video.file)
    expect([...loaded!.assets.keys()]).toEqual(['v'])
    expect(loaded!.assets.get('v')?.url).toBe('/api/assets/clip-v.webm')
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('/api/assets/')).map(([, init]) => init?.method ?? 'GET')).toEqual(['GET', 'HEAD', 'HEAD', 'HEAD'])
  })

  it('is not stopped by a file missing from the very board it holds', async () => {
    const doc = plainDoc('A', ['photo'])
    const held = { ...answer('A'), text: writeBoardFile(doc, { id: 'one', savedBy: 'here' }), images: [['photo', 'cover-photo.png']] }
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(held))
      .mockResolvedValueOnce(new Response('bytes'))
      .mockResolvedValueOnce(Response.json({ ...held, images: [['photo', null]] }))
    const store = new HttpBoardStore({ board: held.file })
    await store.load()
    const prepare = vi.fn(async () => false)
    expect(await store.reloadExternal(undefined, prepare)).toBeNull()
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ token: { kind: 'rev', rev: 'A' } }))
  })

  it('sends an accepted proposal even when the board has all of it already', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(answer('A')))
      .mockImplementation(async (_url, init) => Response.json({ ok: true, file: 'A.board.jsonl', rev: (JSON.parse(String(init!.body)) as { rev: string }).rev }))
    const store = new HttpBoardStore({ board: 'A.board.jsonl' })
    const { doc, token } = (await store.load())!
    const accept = { proposal: 'p1', outcomes: [{ n: 1, state: 'accepted' as const }] }
    await store.save(doc, token, none)
    expect(fetch).toHaveBeenCalledTimes(1)
    await store.save(doc, token, none, undefined, accept)
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toMatchObject({ base: 'A', accept })
  })

  it('discards a stale read even if a concurrent save finished while it waited', async () => {
    let finishRead!: (response: Response) => void
    const read = new Promise<Response>(resolve => { finishRead = resolve })
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(answer('A')))
      .mockReturnValueOnce(read)
      .mockResolvedValueOnce(Response.json({ ok: true, file: 'Mine.board.jsonl', rev: 'mine' }))
    const store = new HttpBoardStore({ board: 'A.board.jsonl' })
    const loaded = await store.load()
    const stale = store.reloadExternal('B.board.jsonl')
    const saving = store.save(plainDoc('Mine'), loaded!.token, none)
    expect(await store.reloadExternal()).toBeNull()
    await saving
    finishRead(Response.json(answer('B')))
    expect(await stale).toBeNull()
    expect(store.boardFile()).toBe('Mine.board.jsonl')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('rule 14a: an ordinary save sends the change in the small form and the revision, not the board; the first save sends the board', async () => {
    await withVault('yuriful-http-ops-', undefined, async (harness) => {
      const store = harness.store()
      const seen = watchRequests()
      const b1 = plainDoc('One')
      const t1 = await store.save(b1, ABSENT, none, entry(plainDoc('Untitled board', []), b1, ABSENT))
      const b2 = clone(b1)
      b2.objects[0]!.left += 40
      const t2 = await store.save(b2, t1, none, entry(b1, b2, t1))
      const saves = seen.filter((r) => r.url.endsWith('/save'))
      expect(saves).toHaveLength(2)
      expect(saves[0]!.body).toMatchObject({ base: null })
      expect(typeof saves[0]!.body!.text).toBe('string')
      expect(saves[1]!.body!.text).toBeUndefined()
      expect(saves[1]!.body).toMatchObject({ base: (t1 as { rev: string }).rev, rev: (t2 as { rev: string }).rev, ops: [{ op: 'set', stack: 'object' }] })
      expect(JSON.stringify(saves[1]!.body).length).toBeLessThan(600)
    })
  })

  it('rule 18: a save in which only the view changed sends nothing', async () => {
    await withVault('yuriful-http-view-', undefined, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('View')
      const t1 = await store.save(b1, ABSENT, none)
      const seen = watchRequests()
      const t = await store.save({ ...b1, viewport: { zoom: 3, panX: 1, panY: 2 } }, t1, none)
      expect(tokensMatch(t, t1)).toBe(true)
      expect(seen).toEqual([])
      await store.pruneAssets(new Set(), t1)
      expect(seen).toEqual([])
    })
  })

  it('rule 14a: when the change does not give the board the tab names, the whole board follows and is stored', async () => {
    await withVault('yuriful-http-need-', undefined, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Base')
      const t1 = await store.save(b1, ABSENT, none)
      const b2 = plainDoc('Named')
      const seen = watchRequests()
      const wrong: OpEntry = { ...entry(b1, plainDoc('Something else'), t1) }
      const t2 = await store.save(b2, t1, none, wrong)
      const saves = seen.filter((r) => r.url.endsWith('/save'))
      expect(saves.map((s) => s.body!.text === undefined)).toEqual([true, false])
      expect((await store.load())?.doc.title).toBe('Named')
      expect(tokensMatch((await store.load())!.token, t2)).toBe(true)
    })
  })

  it('rule 19: after a save whose answer was lost, the next save names it and carries on', async () => {
    await withVault('yuriful-http-lost-', undefined, async (harness) => {
      const store = harness.store()
      const b1 = plainDoc('Base')
      const t1 = await store.save(b1, ABSENT, none)
      const b2 = clone(b1)
      b2.objects.push(makeCompactText('t2', { text: 'written, answer lost' }))
      const real = globalThis.fetch
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (input, init) => {
        await real(input, init) // reaches the vault and is written
        throw new TypeError('the answer never came')
      })
      await expect(store.save(b2, t1, none, entry(b1, b2, t1))).rejects.toBeInstanceOf(VaultUnreachableError)
      expect(await store.reloadExternal!()).toBeNull()
      vi.restoreAllMocks()
      const seen = watchRequests()
      const b3 = clone(b2)
      b3.objects.push(makeCompactText('t3', { text: 'next' }))
      const t3 = await store.save(b3, t1, none, entry(b1, b3, t1))
      expect(seen.find((r) => r.url.endsWith('/save'))!.body!.mine).toHaveLength(1)
      expect((await store.load())?.doc.objects.map((o) => o.id)).toEqual(['txt-plain', 't2', 't3'])
      expect(tokensMatch((await store.load())!.token, t3)).toBe(true)
      expect(await harness.history()).toHaveLength(3)
    })
  })

  it('retries an image when the editor answers but the vault is temporarily unavailable', async () => {
    await withVault('yuriful-http-image-retry-', undefined, async (harness) => {
      const store = harness.store()
      const image = makeAsset('imageone1', 'photo.jpg', 'image/jpeg', 3)
      const board = plainDoc('Study', [image.id])
      const base = await store.save(plainDoc('Study'), ABSENT, none)
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ ok: false, error: 'unavailable' }, { status: 503 }))
      await expect(store.save(board, base, having(image))).rejects.toBeInstanceOf(VaultUnreachableError)
      vi.restoreAllMocks()
      const requests = watchRequests()
      await store.save(board, base, having(image))
      expect(requests.map(r => r.method)).toEqual(['PUT', 'POST'])
    })
  })

  it('rule 17: a held board file fails as busy, naming the file, after the image went first (rule 15)', async () => {
    await withVault('yuriful-http-busy-', { busyWaitMs: 150 }, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Held'), ABSENT, none)
      const release = holdFile(firstBoardFilePath(harness.folder)!)
      const a1 = makeAsset('imageone1', 'photo.jpg', 'image/jpeg', 3)
      try {
        const err = await store.save(plainDoc('Held', [a1.id]), t1, having(a1)).catch((e: unknown) => e)
        if (process.platform === 'win32') {
          expect(err).toBeInstanceOf(StorageBusyError)
          expect((err as Error).message).toBe('Held.board.jsonl is open in another program. Close it there, then Retry.')
        }
      } finally {
        await release()
      }
      expect(fs.readdirSync(path.join(harness.folder, 'assets'))).toEqual(['photo-imageone1.jpg'])
    })
  }, 10_000)
})

describe('HttpBoardStore: images whose ids begin alike (rules 13 and 15)', () => {
  // Three ids that share their first eight letters and digits, as the reviewer's pair.
  const RED = '3f2a9c1e-6000-4000-8000-000000000000'
  const BLUE = '3f2a9c1e-7000-4000-8000-000000000000'
  const GREEN = '3f2a9c1e-8000-4000-8000-000000000000'
  const red = makeAsset(RED, 'red.png', 'image/png', 11)
  const blue = makeAsset(BLUE, 'blue.png', 'image/png', 22)
  const green = makeAsset(GREEN, 'green.png', 'image/png', 33)
  const all = having(red, blue, green)

  const files = (folder: string) => fs.readdirSync(path.join(folder, 'assets')).sort()
  const bytesOf = (a: StoredAsset) => Buffer.from(new Uint8Array(a.bytes))

  /** A fresh tab's load gives every one of `expected` with exactly its own bytes. */
  async function loadsExactly(harness: VaultHarness, expected: StoredAsset[]): Promise<void> {
    const loaded = await harness.store().load()
    expect(loaded).not.toBeNull()
    for (const a of expected) {
      const got = loaded!.assets.get(a.id)
      expect(got, `${a.name} loads`).toBeDefined()
      expect(Buffer.from(new Uint8Array(got!.bytes)).equals(bytesOf(a)), `${a.name} loads with its own bytes`).toBe(true)
    }
  }

  for (const [first, second] of [
    [red, blue],
    [blue, red],
  ] as const) {
    it(`adding ${second.name} beside ${first.name}: each loads with its own bytes, and ${first.name} is written once`, async () => {
      await withVault('yuriful-http-pair-', undefined, async (harness) => {
        const store = harness.store()
        const t1 = await store.save(plainDoc('Pair', [first.id]), ABSENT, all)
        expect(files(harness.folder)).toHaveLength(1)
        const firstFile = files(harness.folder)[0]!
        await store.save(plainDoc('Pair', [first.id, second.id]), t1, all)
        expect(files(harness.folder)).toHaveLength(2)
        expect(fs.readFileSync(path.join(harness.folder, 'assets', firstFile)).equals(bytesOf(first))).toBe(true)
        await loadsExactly(harness, [first, second])
      })
    })
  }

  it('a tab that knows none of the images sends them all, in either order, and none is written twice or taken for another', async () => {
    for (const order of [
      [RED, BLUE],
      [BLUE, RED],
    ]) {
      await withVault('yuriful-http-order-', undefined, async (harness) => {
        const t1 = await harness.store().save(plainDoc('Order', [RED]), ABSENT, all)
        const fresh = harness.store() // has loaded nothing, so it sends every image of the board
        const seen = watchRequests()
        await fresh.save(plainDoc('Order', order), t1, all)
        const puts = seen.filter((r) => r.method === 'PUT').map((r) => new URL(r.url, 'http://x'))
        expect(puts.map((u) => decodeURIComponent(u.pathname.split('/').pop()!))).toEqual(order)
        expect(puts.map((u) => u.searchParams.get('board'))).toEqual(order.map(() => 'Order.board.jsonl')) // each for the board it is saved with
        expect(files(harness.folder)).toHaveLength(2)
        await loadsExactly(harness, [red, blue])
      })
      vi.restoreAllMocks()
    }
  })

  it('three images sharing eight characters, added one at a time and two at once, each load with their own bytes', async () => {
    await withVault('yuriful-http-three-', undefined, async (harness) => {
      const store = harness.store()
      const t1 = await store.save(plainDoc('Three', [RED]), ABSENT, all)
      await store.save(plainDoc('Three', [RED, BLUE, GREEN]), t1, all)
      expect(files(harness.folder)).toHaveLength(3)
      await loadsExactly(harness, [red, blue, green])
    })
    await withVault('yuriful-http-three-', undefined, async (harness) => {
      const store = harness.store()
      let t = await store.save(plainDoc('Three', [GREEN]), ABSENT, all)
      t = await store.save(plainDoc('Three', [GREEN, RED]), t, all)
      await store.save(plainDoc('Three', [GREEN, RED, BLUE]), t, all)
      expect(files(harness.folder)).toHaveLength(3)
      await loadsExactly(harness, [red, blue, green])
    })
  })

  it('the first of the pair taken off the board before the second is added: its file stays (rule 13) and the second loads with its own bytes', async () => {
    await withVault('yuriful-http-gone-', undefined, async (harness) => {
      const store = harness.store()
      let t = await store.save(plainDoc('Gone', [RED]), ABSENT, all)
      const redFile = files(harness.folder)[0]!
      t = await store.save(plainDoc('Gone', []), t, all)
      await store.save(plainDoc('Gone', [BLUE]), t, all)
      expect(files(harness.folder)).toHaveLength(2)
      expect(fs.readFileSync(path.join(harness.folder, 'assets', redFile)).equals(bytesOf(red))).toBe(true)
      await loadsExactly(harness, [blue])
    })
  })

  it('the same picture added twice under two ids gets a file for each, and the save goes through', async () => {
    await withVault('yuriful-http-twice-', undefined, async (harness) => {
      const store = harness.store()
      const again = { ...blue, bytes: red.bytes }
      await store.save(plainDoc('Twice', [RED, BLUE]), ABSENT, having(red, again))
      expect(files(harness.folder)).toHaveLength(2)
      await loadsExactly(harness, [red, again])
    })
  })
})

describe('HttpBoardStore: a board file another program holds so that it cannot be read (rule 24)', () => {
  it('a load raises the busy reason, a restart on the folder succeeds while it is held, and the board loads once it is let go', async ({ skip }) => {
    if (process.platform !== 'win32') skip('only Windows lets a program hold a file so that nothing else can read it')
    await withVault('yuriful-http-held-', { busyWaitMs: 150 }, async (harness) => {
      const t1 = await harness.store().save(plainDoc('Held'), ABSENT, none)
      const release = await holdExclusively(firstBoardFilePath(harness.folder)!)
      try {
        const seen = watchRequests()
        const err = await harness.store().load().catch((e: unknown) => e)
        expect(err).toBeInstanceOf(StorageBusyError)
        expect((err as Error).message).toBe('Held.board.jsonl is open in another program. Close it there, then Reload.')
        expect(seen.some((r) => r.url.includes('/api/boards/'))).toBe(true)
        await harness.stop()
        await harness.start()
      } finally {
        await release()
      }
      const loaded = await harness.store().load()
      expect(tokensMatch(loaded!.token, t1)).toBe(true)
    })
  }, 20_000)
})
