// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { diffBoards } from '../model/ops.ts'
import { clone, makeCompactText } from '../model/opsRules.testkit.ts'
import { ABSENT, StorageBusyError, tokensMatch } from './boardStore.ts'
import type { OpEntry, RevisionToken } from './boardStore.ts'
import type { BoardDoc } from '../model/types.ts'
import { VaultUnreachableError } from './httpBoardStore.ts'
import type { SaveRequest } from './vaultApi.ts'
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
  it('rule 14a: an ordinary save sends the change in the small form and the revision, not the board; the first save sends the board', async () => {
    await withVault('yuriful-http-ops-', undefined, async (harness) => {
      const store = harness.store()
      const seen = watchRequests()
      const b1 = plainDoc('One')
      const t1 = await store.save(b1, ABSENT, none, entry(plainDoc('Untitled board', []), b1, ABSENT))
      const b2 = clone(b1)
      b2.objects[0]!.left += 40
      const t2 = await store.save(b2, t1, none, entry(b1, b2, t1))
      const saves = seen.filter((r) => r.url.endsWith('/api/save'))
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
      const saves = seen.filter((r) => r.url.endsWith('/api/save'))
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
      vi.restoreAllMocks()
      const seen = watchRequests()
      const b3 = clone(b2)
      b3.objects.push(makeCompactText('t3', { text: 'next' }))
      const t3 = await store.save(b3, t1, none, entry(b1, b3, t1))
      expect(seen.find((r) => r.url.endsWith('/api/save'))!.body!.mine).toHaveLength(1)
      expect((await store.load())?.doc.objects.map((o) => o.id)).toEqual(['txt-plain', 't2', 't3'])
      expect(tokensMatch((await store.load())!.token, t3)).toBe(true)
      expect(await harness.history()).toHaveLength(3)
    })
  })

  it('rule 17: a held board file fails as busy, naming the file, after the image went first (rule 15)', async () => {
    await withVault('yuriful-http-busy-', undefined, async (harness) => {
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
      expect(fs.readdirSync(path.join(harness.folder, 'assets'))).toEqual(['photo-imageone.jpg'])
    })
  }, 10_000)
})
