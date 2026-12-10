// @vitest-environment node
/// <reference types="node" />
/**
 * Rules 28a, 28c and 28e (2c review round), from the tab's side: two folders served in turn at one
 * address, as when Yuriful is stopped and started on another folder while a tab stays open. The
 * cookies a browser would hold are added to each request as the browser would: the plain token
 * cookie is the last folder whose page was opened, the cookie named after each folder's key stays.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../src/model/doc.ts'
import type { BoardDoc, SaveState } from '../src/model/types.ts'
import { Autosaver } from '../src/persistence/autosave.ts'
import { ABSENT, VaultElsewhereError, VaultUnreachableError } from '../src/persistence/boardStore.ts'
import type { RevisionToken } from '../src/persistence/boardStore.ts'
import { chooseStore } from '../src/persistence/chooseStore.ts'
import { HttpBoardStore } from '../src/persistence/httpBoardStore.ts'
import { VAULT_HEADER, vaultTokenCookieName } from '../src/persistence/vaultApi.ts'
import type { VaultAnswer } from '../src/persistence/vaultApi.ts'
import { createViewStore } from '../src/persistence/viewStore.ts'
import { ownBoardChoice } from '../src/persistence/testing/vaultHarness.ts'
import { firstBoardFilePath, having, makeAsset, none, plainDoc, snapshotTree } from '../src/persistence/vaultRules.testkit.ts'
import { createVaultHandler, vaultKey } from './handler.ts'
import { removeDir, tempDir } from './testing.ts'
import { Vault } from './vault.ts'

interface Side {
  dir: string
  vault: Vault
  key: string
  handler: (req: IncomingMessage, res: ServerResponse) => void
}

let morning: Side
let afternoon: Side
/** Which folder Yuriful runs on now, or null while it is stopped. */
let running: Side | null
let server: http.Server
let url: string
/** The browser's cookies for this address. */
const jar = new Map<string, string>()
/** Every request the tab made, with its headers. */
let seen: Array<{ url: string; method: string; headers: Record<string, string>; keepalive: boolean }>

async function side(prefix: string): Promise<Side> {
  const dir = tempDir(prefix)
  const vault = await Vault.open(dir, { device: 'naky' })
  const handler = createVaultHandler(vault)
  return { dir, vault, key: vaultKey(vault.folder, vault.token), handler: (req, res) => handler(req, res) }
}

/** The page of a folder was opened: the browser takes its two cookies (`command.ts`). */
function openPage(s: Side) {
  jar.set('yuriful_token', s.vault.token)
  jar.set(vaultTokenCookieName(s.key), s.vault.token)
}

beforeEach(async () => {
  morning = await side('yuriful-morning-')
  afternoon = await side('yuriful-afternoon-')
  running = morning
  jar.clear()
  seen = []
  server = http.createServer((req, res) => {
    if (running) return running.handler(req, res)
    req.socket.destroy() // stopped: no answer
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const real = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const headers = { ...(init?.headers as Record<string, string> | undefined) }
    seen.push({ url: String(input), method: init?.method ?? 'GET', headers, keepalive: init?.keepalive === true })
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    return real(input, { ...init, headers: { ...headers, ...(cookie && { Cookie: cookie }) } })
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
  for (const s of [morning, afternoon]) {
    s.vault.close()
    removeDir(s.dir)
  }
})

/** The tab starts on the folder Yuriful runs on: it asks `GET /api/vault` and keeps the key it is given. */
async function startTab(): Promise<HttpBoardStore> {
  openPage(running!)
  const choice = await chooseStore({ fetch: (input, init) => globalThis.fetch(`${url}${String(input)}`, init), vaultStore: (info) => new HttpBoardStore({ baseUrl: url, views: createViewStore(() => undefined as unknown as Storage), vault: { key: (info as VaultAnswer).vault, folder: info.folder }, board: ownBoardChoice }) })
  expect(choice.kind).toBe('vault')
  if (choice.kind !== 'vault') throw new Error(choice.kind)
  return choice.store as HttpBoardStore
}

/** A request's method and route, its board's file name and an image's id written as placeholders (a new board stays `new`). */
const routeOf = (r: (typeof seen)[number]) =>
  `${r.method} ${r.url
    .replace(url, '')
    .replace(/[?].*$/, '')
    .replace(/^[/]api[/]assets[/].+/, '/api/assets/…')
    .replace(/^[/]api[/]boards[/](?!new[/])[^/]+/, '/api/boards/<file>')}${r.keepalive ? ' (closing)' : ''}`

const keyOf = (r: (typeof seen)[number]) => Object.entries(r.headers).find(([k]) => k.toLowerCase() === VAULT_HEADER.toLowerCase())?.[1]

describe('rule 28c: every request of the tab’s store carries the key', () => {
  it('list, load, image read, save, image upload and the closing save; GET /api/vault is the one without it', async () => {
    const tab = await startTab()
    expect(seen.map((r) => [r.url.replace(url, ''), keyOf(r)])).toEqual([
      ['/api/vault', undefined],
      ['/api/boards', morning.key],
    ])
    seen.length = 0
    expect(await tab.load()).toBeNull()
    const cover = makeAsset('a1', 'cover.png', 'image/png', 3)
    const t1 = await tab.save(plainDoc('With a cover', ['a1']), ABSENT, having(cover)) // uploads the image, then saves
    const t2 = await tab.save(plainDoc('With a cover, renamed', ['a1']), t1, having(cover))
    expect(tab.sendClosing(plainDoc('Closing', ['a1']), t2)).toBe(true)
    await vi.waitFor(() => expect(fs.readFileSync(firstBoardFilePath(morning.dir)!, 'utf8')).toContain('Closing'))
    // A reload asks again, then loads the board and its image.
    const again = await startTab()
    seen.length = 0
    await again.load()
    expect([...new Set(seen.map(routeOf))].sort()).toEqual(['GET /api/assets/…', 'GET /api/boards', 'GET /api/boards/<file>'])
    for (const r of seen) expect(keyOf(r), r.url).toBe(morning.key)
  })

  it('the requests before the reload carried it too, the closing save included', async () => {
    const tab = await startTab()
    await tab.load()
    const cover = makeAsset('a1', 'cover.png', 'image/png', 3)
    const t1 = await tab.save(plainDoc('With a cover', ['a1']), ABSENT, having(cover))
    tab.sendClosing(plainDoc('Closing', ['a1']), t1)
    const kinds = seen.filter((r) => !r.url.endsWith('/api/vault')).map(routeOf)
    // B4: the first save of a folder's new board goes to new, and the image before it is for new; the closing save names the file it made.
    expect(kinds).toEqual(['GET /api/boards', 'GET /api/boards', 'PUT /api/assets/…', 'POST /api/boards/new/save', 'POST /api/boards/<file>/save (closing)'])
    expect(seen.find((r) => r.method === 'PUT')?.url).toMatch(/[?]board=new$/)
    for (const r of seen.filter((x) => !x.url.endsWith('/api/vault'))) expect(keyOf(r)).toBe(morning.key)
  })
})

describe('rule 28e: to the tab, Yuriful on another folder is Yuriful not running', () => {
  it('the store: another folder refuses the save and the image, says where Yuriful runs, and writes nothing there', async () => {
    const tab = await startTab()
    await tab.load()
    const t1 = await tab.save(plainDoc('Morning board'), ABSENT, none)
    running = afternoon
    openPage(afternoon) // a second tab opened the afternoon folder: the plain cookie is its token now
    const before = snapshotTree(afternoon.dir)
    const cover = makeAsset('b1', 'later.png', 'image/png', 5)
    const failed = tab.save(plainDoc('Edited in the morning tab', ['b1']), t1, having(cover))
    await expect(failed).rejects.toBeInstanceOf(VaultElsewhereError)
    await expect(failed).rejects.toThrow(`Yuriful is running on ${afternoon.vault.name} now. This tab’s changes will save when it runs on ${morning.vault.name} again.`)
    expect(tab.sendClosing(plainDoc('Closing in the morning tab'), t1)).toBe(true)
    await new Promise((r) => setTimeout(r, 200))
    expect(snapshotTree(afternoon.dir)).toBe(before)
    expect(fs.readFileSync(firstBoardFilePath(morning.dir)!, 'utf8')).toContain('Morning board')
  })

  it('a tab left on the new, empty board of its folder writes nothing into the other folder either (as Sol found it)', async () => {
    const tab = await startTab()
    expect(await tab.load()).toBeNull()
    running = afternoon
    openPage(afternoon)
    const before = snapshotTree(afternoon.dir)
    await expect(tab.save(plainDoc('First edit, after the switch'), ABSENT, none)).rejects.toBeInstanceOf(VaultElsewhereError)
    expect(tab.sendClosing(plainDoc('First edit, closing'), ABSENT)).toBe(true)
    await new Promise((r) => setTimeout(r, 200))
    expect(snapshotTree(afternoon.dir)).toBe(before)
    running = morning
    const saved = await tab.save(plainDoc('First edit, after the switch'), ABSENT, none)
    expect(saved.kind).toBe('rev')
    expect(fs.readFileSync(firstBoardFilePath(morning.dir)!, 'utf8')).toContain('First edit, after the switch')
  })

  it('a save that has to ask GET /api/vault again (before any load) checks that the answer is its own folder’s', async () => {
    const tab = await startTab()
    running = afternoon
    openPage(afternoon)
    const before = snapshotTree(afternoon.dir)
    await expect(tab.save(plainDoc('Never loaded'), ABSENT, none)).rejects.toBeInstanceOf(VaultElsewhereError)
    expect(snapshotTree(afternoon.dir)).toBe(before)
  })

  it('without a page of the other folder ever opened, its refusal of the token is also Yuriful not running', async () => {
    const tab = await startTab()
    await tab.load()
    const t1 = await tab.save(plainDoc('Morning board'), ABSENT, none)
    running = afternoon // no page of it opened: this tab's cookies hold only the morning folder's token
    const before = snapshotTree(afternoon.dir)
    const failed = tab.save(plainDoc('Edited'), t1, none)
    await expect(failed).rejects.toBeInstanceOf(VaultUnreachableError)
    await expect(failed).rejects.not.toBeInstanceOf(VaultElsewhereError)
    expect(snapshotTree(afternoon.dir)).toBe(before)
  })

  it('the tab keeps its edits, tries again by itself, never goes read-only, and saves once Yuriful runs on its own folder again', async () => {
    const tab = await startTab()
    let doc: BoardDoc = { ...createEmptyDoc(), title: 'Morning board' }
    const statuses: SaveState[] = []
    const conflicts: string[] = []
    const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
    const saver = new Autosaver({
      store: tab,
      getDoc: () => doc,
      bytes: () => undefined,
      onStatus: (s) => statuses.push(s),
      onConflict: (m) => conflicts.push(m),
      setTimer: (fn, ms) => {
        const t = { fn, ms, live: true }
        timers.push(t)
        return t
      },
      clearTimer: (h) => {
        ;(h as (typeof timers)[number]).live = false
      },
    })
    // Each timer starts one save. A try made by itself keeps the status at "error" while it runs, so the
    // status cannot say when it has ended: the save's own promise settling does.
    const saves = vi.spyOn(tab, 'save')
    const fire = async () => {
      const live = timers.filter((t) => t.live)
      expect(live).toHaveLength(1)
      const before = saves.mock.calls.length
      live[0]!.live = false
      live[0]!.fn()
      await vi.waitFor(
        () => {
          expect(saves.mock.calls).toHaveLength(before + 1)
          expect(saves.mock.settledResults[before]?.type).not.toBe('incomplete')
        },
        { timeout: 4000 },
      )
      // The saver's own handling of the answer (a new timer, or the saved status) follows in later ticks.
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
      return live[0]!.ms
    }
    expect(await tab.load()).toBeNull()
    saver.markLoaded(ABSENT as RevisionToken)
    saver.markDirty()
    await fire()
    expect(saver.state.kind).toBe('saved')

    running = afternoon
    openPage(afternoon)
    const afternoonBefore = snapshotTree(afternoon.dir)
    doc = { ...doc, title: 'Edited while Yuriful ran on the afternoon folder' }
    saver.markDirty()
    await fire()
    const elsewhere = `Yuriful is running on ${afternoon.vault.name} now. This tab’s changes will save when it runs on ${morning.vault.name} again.`
    expect(saver.state).toEqual({ kind: 'error', message: elsewhere, unreachable: true })
    expect(saver.hasUnsavedChanges).toBe(true)
    expect(await fire()).toBe(2000)
    expect(await fire()).toBe(4000)
    expect(saver.state).toEqual({ kind: 'error', message: elsewhere, unreachable: true })

    running = null // stopped
    expect(await fire()).toBe(8000)
    expect(saver.state).toMatchObject({ kind: 'error', unreachable: true })

    running = morning // back on its own folder; no page reloaded, so the plain cookie is still the afternoon's
    expect(await fire()).toBe(16000)
    expect(saver.state.kind).toBe('saved')
    expect(timers.filter((t) => t.live)).toHaveLength(0)
    expect(conflicts).toEqual([])
    expect(statuses.some((s) => s.kind === 'unavailable')).toBe(false)
    expect(fs.readFileSync(firstBoardFilePath(morning.dir)!, 'utf8')).toContain('Edited while Yuriful ran on the afternoon folder')
    expect(snapshotTree(afternoon.dir)).toBe(afternoonBefore)
  })
})
