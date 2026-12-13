// @vitest-environment node
/// <reference types="node" />
/**
 * Rules of the note routes, the live note messages and the readings of notes (agent canvas Slice 5,
 * Step 5c-routes: docs/agent-canvas-slice-5-plan.md N11 to N15, spec section 10.1 T7, T9, T10, T11;
 * Slice 2 rule 28 and rules 28a to 28d).
 *
 * Every test runs a real vault on a real port in this process, with the live link and the watcher of
 * `notes/` linked as `npm run vault` links them, and removes its folder afterwards.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import WebSocket from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { makeDoc, makeText } from '../src/model/reading/reading.testkit.ts'
import type { TextRecord } from '../src/model/types.ts'
import { VAULT_HEADER } from '../src/persistence/vaultApi.ts'
import { createVaultHandler, vaultKey } from './handler.ts'
import type { Limits } from './handler.ts'
import { createLiveHub, linkNotes } from './liveHub.ts'
import type { LiveHub, LiveNoteMessage } from './liveHub.ts'
import { PNG_BYTES, writeVaultBoard } from './readingCommand.testkit.ts'
import { answer } from './readingFolder.ts'
import { CONTENT_NOTICE, callTool } from './readingTools.ts'
import { holdExclusively, removeDir, sha, tempDir } from './testing.ts'
import { Vault } from './vault.ts'
import type { SaveStep } from './vault.ts'

interface Running {
  dir: string
  vault: Vault
  hub: LiveHub
  port: number
  key: string
}

const servers: Array<() => Promise<void>> = []
const sockets: WebSocket[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  for (const close of servers.splice(0)) await close()
  for (const dir of dirs.splice(0)) removeDir(dir)
})

async function start(opts: { limits?: Limits; onStep?: (step: SaveStep) => void | Promise<void> } = {}): Promise<Running> {
  const dir = tempDir('yuriful-notes-routes-')
  dirs.push(dir)
  const vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 200, ...(opts.onStep && { onStep: opts.onStep }) })
  fs.mkdirSync(path.join(dir, 'notes'), { recursive: true })
  const key = vaultKey(vault.folder, vault.token)
  const hub = createLiveHub({ token: vault.token, key })
  linkNotes(vault, hub)
  const handler = createVaultHandler(vault, opts.limits, hub)
  const server = http.createServer((req, res) => handler(req, res))
  server.on('upgrade', (req, socket, head) => {
    if (!hub.upgrade(req, socket, head)) socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  servers.push(async () => {
    hub.close()
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
    vault.close()
  })
  return { dir, vault, hub, port, key }
}

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  json: Record<string, unknown> | null
  body: Buffer
}

function api(r: Running, method: string, target: string, body?: unknown, headers: Record<string, string> = { Authorization: `Bearer ${r.vault.token}` }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
    const req = http.request(
      { host: '127.0.0.1', port: r.port, path: target, method, headers: { Host: `127.0.0.1:${r.port}`, ...headers, ...(data && { 'Content-Type': 'application/json', 'Content-Length': String(data.length) }) } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const all = Buffer.concat(chunks)
          let json: Record<string, unknown> | null = null
          if ((res.headers['content-type'] ?? '').startsWith('application/json')) json = JSON.parse(all.toString('utf8')) as Record<string, unknown>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, json, body: all })
        })
      },
    )
    req.on('error', reject)
    req.end(data)
  })
}

interface Tab {
  messages: LiveNoteMessage[]
  next(test: (m: LiveNoteMessage) => boolean, timeoutMs?: number): Promise<LiveNoteMessage>
}

/** An open tab on the live link, keeping only the note messages it hears. */
function openTab(r: Running, board = 'Alpha.board.jsonl'): Promise<Tab> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${r.port}/api/live?role=tab&board=${encodeURIComponent(board)}&tabId=t1`, { headers: { Authorization: `Bearer ${r.vault.token}` } })
    sockets.push(ws)
    const messages: LiveNoteMessage[] = []
    let cursor = 0
    const waiters: Array<() => void> = []
    ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as { type: string }
      if (!m.type.startsWith('note-')) return
      messages.push(m as LiveNoteMessage)
      for (const w of waiters.splice(0)) w()
    })
    ws.once('error', reject)
    ws.once('open', () =>
      resolve({
        messages,
        next: (test, timeoutMs = 4000) =>
          new Promise((done, fail) => {
            const look = () => {
              for (; cursor < messages.length; cursor++) {
                if (test(messages[cursor]!)) {
                  clearTimeout(timer)
                  return done(messages[cursor++]!)
                }
              }
              waiters.push(look)
            }
            const timer = setTimeout(() => fail(new Error(`no such note message; heard ${JSON.stringify(messages)}`)), timeoutMs)
            look()
          }),
      }),
    )
  })
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const notePath = (r: Running, rel: string) => path.join(r.dir, 'notes', ...rel.split('/'))
const writeNoteFile = (dir: string, rel: string, content: string) => {
  const full = path.join(dir, 'notes', ...rel.split('/'))
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
  return full
}
const noteCard = (id: string, text: string, noteFile: string, left = 20): TextRecord => makeText(id, text, { noteFile, left })
const boardWith = (dir: string, file: string, title: string, cards: TextRecord[]) => writeVaultBoard(dir, file, makeDoc({ title, objects: cards }), { id: `id-${title.replace(/\W/g, '')}` })
const noteFilesIn = (dir: string, file: string): Array<string | undefined> => {
  const read = readBoardFile(fs.readFileSync(path.join(dir, 'boards', file), 'utf8'))
  if (!read.ok) throw new Error(`${file} cannot be read`)
  return read.board.objects.map((o) => (o.type === 'text' ? o.noteFile : undefined))
}

/** A folder outside the vault, linked into it as a junction (no rights needed on Windows). */
function outsideLinkedAt(linkPath: string, files: Record<string, string | Buffer>): string {
  const outside = tempDir('yuriful-notes-outside-')
  dirs.push(outside)
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(outside, name), data)
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  fs.symlinkSync(outside, linkPath, 'junction')
  return outside
}

// ---- N13: the note routes ------------------------------------------------------------------------

describe('N13: the note routes', () => {
  it('lists nothing at first, creates a note (201) with its exact bytes, refuses a taken name (409) and gives the next free one when unique is asked', async () => {
    const r = await start()
    expect((await api(r, 'GET', '/api/notes')).json).toEqual({ ok: true, notes: [], deleted: [] })

    const content = '# Test pressing due 14 March\r\n\r\nWarm grain on side B\r\n'
    const made = await api(r, 'POST', '/api/notes', { name: 'Pressing notes', content })
    expect(made.status).toBe(201)
    expect(made.json).toMatchObject({ ok: true, path: 'Pressing notes.md', revision: sha(content), size: Buffer.byteLength(content) })
    expect(fs.readFileSync(notePath(r, 'Pressing notes.md'), 'utf8')).toBe(content)

    const taken = await api(r, 'POST', '/api/notes', { name: 'pressing NOTES.md', content: 'other' })
    expect(taken.status).toBe(409)
    expect(taken.json).toMatchObject({ ok: false, error: 'exists' })
    expect(fs.readFileSync(notePath(r, 'Pressing notes.md'), 'utf8')).toBe(content)

    const unique = await api(r, 'POST', '/api/notes', { name: 'Pressing notes', content: 'copy', unique: true })
    expect(unique.status).toBe(201)
    expect(unique.json).toMatchObject({ ok: true, path: 'Pressing notes 2.md' })

    const list = await api(r, 'GET', '/api/notes')
    expect(list.status).toBe(200)
    const notes = (list.json!.notes as Array<{ path: string; firstLine: string }>).map((n) => [n.path, n.firstLine]).sort()
    expect(notes).toEqual([['Pressing notes 2.md', 'copy'], ['Pressing notes.md', 'Test pressing due 14 March']])
  })

  it('reads and saves nested notes by their encoded path; a stale save is a conflict (409) carrying what is on disk, and a missing note is 404', async () => {
    const r = await start()
    const made = await api(r, 'POST', '/api/notes', { name: 'albums/Sleeve notes', content: 'Gatefold\n' })
    expect(made.json).toMatchObject({ ok: true, path: 'albums/Sleeve notes.md' })

    const read = await api(r, 'GET', '/api/notes/albums/Sleeve%20notes.md')
    expect(read.status).toBe(200)
    expect(read.json).toMatchObject({ ok: true, path: 'albums/Sleeve notes.md', content: 'Gatefold\n', revision: sha('Gatefold\n'), size: 9 })
    expect(typeof read.json!.modifiedAt).toBe('number')

    const saved = await api(r, 'PUT', '/api/notes/albums/Sleeve%20notes.md', { content: 'Gatefold, matte\n', baseRevision: sha('Gatefold\n') })
    expect(saved.status).toBe(200)
    expect(saved.json).toMatchObject({ ok: true, revision: sha('Gatefold, matte\n') })
    expect(fs.readFileSync(notePath(r, 'albums/Sleeve notes.md'), 'utf8')).toBe('Gatefold, matte\n')

    const stale = await api(r, 'PUT', '/api/notes/albums/Sleeve%20notes.md', { content: 'Lost words\n', baseRevision: sha('Gatefold\n') })
    expect(stale.status).toBe(409)
    expect(stale.json).toEqual({ ok: false, error: 'conflict', path: 'albums/Sleeve notes.md', content: 'Gatefold, matte\n', revision: sha('Gatefold, matte\n') })
    expect(fs.readFileSync(notePath(r, 'albums/Sleeve notes.md'), 'utf8')).toBe('Gatefold, matte\n')

    expect((await api(r, 'GET', '/api/notes/albums/Nothing.md')).status).toBe(404)
    expect((await api(r, 'PUT', '/api/notes/Nothing.md', { content: 'x', baseRevision: sha('') })).status).toBe(404)
    expect(fs.existsSync(notePath(r, 'Nothing.md'))).toBe(false)
  })

  it('a note named rename.md, delete.md or restore.md is read and saved by its own path, not taken for an action', async () => {
    const r = await start()
    for (const name of ['rename', 'delete', 'restore']) {
      expect((await api(r, 'POST', '/api/notes', { name, content: `${name} words` })).status).toBe(201)
      const read = await api(r, 'GET', `/api/notes/${name}.md`)
      expect(read.json).toMatchObject({ ok: true, path: `${name}.md`, content: `${name} words` })
      const saved = await api(r, 'PUT', `/api/notes/${name}.md`, { content: 'changed', baseRevision: sha(`${name} words`) })
      expect(saved.status).toBe(200)
    }
    expect(fs.readdirSync(path.join(r.dir, 'notes')).sort()).toEqual(['delete.md', 'rename.md', 'restore.md'])
  })

  it('refuses paths that leave notes/ or are not notes (400), encoded or not, and writes nothing', async () => {
    const r = await start()
    const outside = path.join(path.dirname(r.dir), `${path.basename(r.dir)}-secret.md`)
    for (const target of [
      '/api/notes/..%2Fsecret.md',
      '/api/notes/a%2Fb.md',
      '/api/notes/a%5Cb.md',
      '/api/notes/.hidden.md',
      '/api/notes/.yuriful/x.md',
      '/api/notes/notes.txt',
      '/api/notes/CON.md',
      '/api/notes/%E0%A4%A.md',
      '/api/notes/',
    ]) {
      const read = await api(r, 'GET', target)
      expect(read.status, `GET ${target}`).toBe(400)
      expect(read.json, `GET ${target}`).toMatchObject({ ok: false, error: 'bad-path' })
      const saved = await api(r, 'PUT', target, { content: 'x', baseRevision: sha('') })
      expect(saved.status, `PUT ${target}`).toBe(400)
    }
    // An encoded `..` segment is resolved by the address itself, before any route: it names no note route at all.
    for (const target of ['/api/notes/%2e%2e/secret.md', '/api/notes/a/%2E%2E/%2e%2e/secret.md']) {
      expect((await api(r, 'GET', target)).status, target).toBe(404)
      expect((await api(r, 'PUT', target, { content: 'x', baseRevision: sha('') })).status, target).toBe(404)
    }
    for (const name of ['../secret', '/abs', 'C:/x', '.hidden', 'a\\b']) {
      expect((await api(r, 'POST', '/api/notes', { name, content: 'x' })).status, `POST ${name}`).toBe(400)
    }
    expect((await api(r, 'POST', '/api/notes/rename', { from: 'a.md', to: '../b.md' })).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes/delete', { path: '../a.md' })).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes/restore', { binId: '../x' })).status).toBe(400)
    expect(fs.existsSync(outside)).toBe(false)
    expect(fs.readdirSync(path.join(r.dir, 'notes'))).toEqual([])
  })

  it('refuses a note reached through a link leading out of the vault (400) and leaves the file outside as it was', async () => {
    const r = await start()
    const outside = outsideLinkedAt(path.join(r.dir, 'notes', 'linked'), { 'secret.md': 'Outside words\n' })
    const read = await api(r, 'GET', '/api/notes/linked/secret.md')
    expect(read.status).toBe(400)
    expect(read.json).toMatchObject({ ok: false, error: 'bad-path' })
    expect(read.body.toString('utf8')).not.toContain('Outside words')
    expect((await api(r, 'PUT', '/api/notes/linked/secret.md', { content: 'Overwritten', baseRevision: sha('Outside words\n') })).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes', { name: 'linked/new', content: 'x' })).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes/delete', { path: 'linked/secret.md' })).status).toBe(400)
    expect(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8')).toBe('Outside words\n')
    expect(fs.readdirSync(outside)).toEqual(['secret.md'])
    expect((await api(r, 'GET', '/api/notes')).json!.notes).toEqual([])
  })

  it('T7, T10: delete moves a note to the bin (listed as recently deleted); restore brings it back with its revision, beside a note that took its name meanwhile', async () => {
    const r = await start()
    await api(r, 'POST', '/api/notes', { name: 'albums/Pressing notes', content: 'First words\n' })
    const deleted = await api(r, 'POST', '/api/notes/delete', { path: 'albums/Pressing notes.md' })
    expect(deleted.status).toBe(200)
    expect(deleted.json).toMatchObject({ ok: true, path: 'albums/Pressing notes.md' })
    const binId = deleted.json!.binId as string
    expect(typeof binId).toBe('string')
    expect(fs.existsSync(notePath(r, 'albums/Pressing notes.md'))).toBe(false)
    const list = await api(r, 'GET', '/api/notes')
    expect(list.json!.notes).toEqual([])
    expect(list.json!.deleted).toEqual([{ id: binId, path: 'albums/Pressing notes.md', deletedAt: expect.any(Number) }])

    await api(r, 'POST', '/api/notes', { name: 'albums/Pressing notes', content: 'Newer words\n' })
    const restored = await api(r, 'POST', '/api/notes/restore', { binId })
    expect(restored.status).toBe(200)
    expect(restored.json).toEqual({ ok: true, path: 'albums/Pressing notes 2.md', binId, revision: sha('First words\n') })
    expect(fs.readFileSync(notePath(r, 'albums/Pressing notes 2.md'), 'utf8')).toBe('First words\n')
    expect(fs.readFileSync(notePath(r, 'albums/Pressing notes.md'), 'utf8')).toBe('Newer words\n')
    expect((await api(r, 'GET', '/api/notes')).json!.deleted).toEqual([])

    expect((await api(r, 'POST', '/api/notes/restore', { binId })).status).toBe(404)
    expect((await api(r, 'POST', '/api/notes/delete', { path: 'Nothing.md' })).status).toBe(404)
  })

  it('refuses bodies that are not the form (400), too large (413), and other methods (405)', async () => {
    const r = await start({ limits: { save: 1024 * 1024, image: 1024 * 1024, note: 64 } })
    expect((await api(r, 'POST', '/api/notes', '{not json')).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes', { name: 'A', content: 5 })).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes', { name: 'A', content: 'x', unique: 'yes' })).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes/rename', { from: 'a.md' })).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes/delete', {})).status).toBe(400)
    expect((await api(r, 'POST', '/api/notes/restore', { binId: 3 })).status).toBe(400)
    const big = await api(r, 'POST', '/api/notes', { name: 'Big', content: 'x'.repeat(200) })
    expect(big.status).toBe(413)
    expect((await api(r, 'POST', '/api/notes', { name: 'Small', content: 'x' })).status).toBe(201)
    expect((await api(r, 'PUT', '/api/notes/Small.md', { content: 'y'.repeat(200), baseRevision: sha('x') })).status).toBe(413)
    expect(fs.readFileSync(notePath(r, 'Small.md'), 'utf8')).toBe('x')
    expect((await api(r, 'DELETE', '/api/notes/Small.md')).status).toBe(405)
    expect((await api(r, 'GET', '/api/notes/rename')).status).toBe(405)
    expect((await api(r, 'PUT', '/api/notes')).status).toBe(405)
    expect((await api(r, 'POST', '/api/notes-assets/assets/a.png')).status).toBe(405)
    expect(fs.readdirSync(path.join(r.dir, 'notes'))).toEqual(['Small.md'])
  })

  it('rule 28: a request without the token (401), from another page (403) or for another folder (409) is refused before anything is read or written', async () => {
    const r = await start()
    writeNoteFile(r.dir, 'Kept.md', 'Kept words\n')
    const routes: Array<[string, string, unknown]> = [
      ['GET', '/api/notes', undefined],
      ['GET', '/api/notes/Kept.md', undefined],
      ['POST', '/api/notes', { name: 'Intruder', content: 'x' }],
      ['PUT', '/api/notes/Kept.md', { content: 'Overwritten', baseRevision: sha('Kept words\n') }],
      ['POST', '/api/notes/rename', { from: 'Kept.md', to: 'Moved.md' }],
      ['POST', '/api/notes/delete', { path: 'Kept.md' }],
      ['GET', '/api/notes-assets/notes/Kept.md', undefined],
    ]
    for (const [method, target, body] of routes) {
      const none = await api(r, method, target, body, {})
      expect(none.status, `${method} ${target} without token`).toBe(401)
      expect(none.body.toString('utf8')).not.toContain('Kept words')
      const foreign = await api(r, method, target, body, { Authorization: `Bearer ${r.vault.token}`, Origin: 'http://evil.example' })
      expect(foreign.status, `${method} ${target} from another page`).toBe(403)
      const other = await api(r, method, target, body, { Authorization: `Bearer ${r.vault.token}`, [VAULT_HEADER]: 'f'.repeat(32) })
      expect(other.status, `${method} ${target} for another folder`).toBe(409)
      expect(other.json).toMatchObject({ ok: false, error: 'other-vault' })
    }
    expect(fs.readdirSync(path.join(r.dir, 'notes'))).toEqual(['Kept.md'])
    expect(fs.readFileSync(notePath(r, 'Kept.md'), 'utf8')).toBe('Kept words\n')
    // With this folder's own key, the same request is answered.
    expect((await api(r, 'GET', '/api/notes/Kept.md', undefined, { Authorization: `Bearer ${r.vault.token}`, [VAULT_HEADER]: r.key })).status).toBe(200)
  })

  it.runIf(process.platform === 'win32')('a note held by another program for the whole wait is busy (503), and nothing is written', async () => {
    const r = await start()
    const full = writeNoteFile(r.dir, 'Held.md', 'Held words\n')
    const release = await holdExclusively(full)
    try {
      const read = await api(r, 'GET', '/api/notes/Held.md')
      expect(read.status).toBe(503)
      expect(read.json).toMatchObject({ ok: false, error: 'busy' })
      expect((await api(r, 'PUT', '/api/notes/Held.md', { content: 'New', baseRevision: sha('Held words\n') })).status).toBe(503)
      expect((await api(r, 'POST', '/api/notes/delete', { path: 'Held.md' })).status).toBe(503)
    } finally {
      await release()
    }
    expect(fs.readFileSync(full, 'utf8')).toBe('Held words\n')
  })
})

// ---- N13, Spike 1 Q5: images a note shows ---------------------------------------------------------

describe('N13: /api/notes-assets serves images inside the vault only', () => {
  it('serves a vault image by its path, or relative to a note, with its type, no-cache and nosniff', async () => {
    const r = await start()
    fs.writeFileSync(path.join(r.dir, 'assets', 'cover.png'), PNG_BYTES)
    writeNoteFile(r.dir, 'albums/sleeve.webp', 'RIFF....WEBP')
    const cover = await api(r, 'GET', '/api/notes-assets/assets/cover.png')
    expect(cover.status).toBe(200)
    expect(cover.headers['content-type']).toBe('image/png')
    expect(cover.headers['cache-control']).toBe('no-cache')
    expect(cover.headers['x-content-type-options']).toBe('nosniff')
    expect(cover.body.equals(PNG_BYTES)).toBe(true)

    const sleeve = await api(r, 'GET', `/api/notes-assets/sleeve.webp?note=${encodeURIComponent('albums/Notes.md')}`)
    expect(sleeve.status).toBe(200)
    expect(sleeve.headers['content-type']).toBe('image/webp')
    expect(sleeve.body.toString('latin1')).toBe('RIFF....WEBP')
    const spaced = await api(r, 'GET', '/api/notes-assets/notes/albums/sleeve.webp')
    expect(spaced.status).toBe(200)
  })

  it('refuses what is not an image (415), hidden or escaping paths and links out of the vault (400), and a missing image (404)', async () => {
    const r = await start()
    fs.writeFileSync(path.join(r.dir, 'assets', 'vector.svg'), '<svg onload="alert(1)"/>')
    fs.writeFileSync(path.join(r.dir, 'assets', 'page.html'), '<script>1</script>')
    fs.mkdirSync(path.join(r.dir, '.yuriful', 'previews'), { recursive: true })
    fs.writeFileSync(path.join(r.dir, '.yuriful', 'previews', 'frame.png'), PNG_BYTES)
    outsideLinkedAt(path.join(r.dir, 'assets', 'escape'), { 'secret.png': PNG_BYTES })
    expect((await api(r, 'GET', '/api/notes-assets/assets/vector.svg')).status).toBe(415)
    expect((await api(r, 'GET', '/api/notes-assets/assets/page.html')).status).toBe(415)
    for (const target of [
      '/api/notes-assets/.yuriful/previews/frame.png',
      '/api/notes-assets/assets/escape/secret.png',
      '/api/notes-assets/..%2Foutside.png',
      '/api/notes-assets/notes/..%2F..%2Foutside.png',
      '/api/notes-assets/https%3A/example.com/a.png',
      '/api/notes-assets',
    ]) {
      const res = await api(r, 'GET', target)
      expect(res.status, target).toBe(400)
      expect(res.headers['content-type'], target).toContain('application/json')
    }
    expect((await api(r, 'GET', '/api/notes-assets/assets/none.png')).status).toBe(404)
  })
})

// ---- T9: a rename inside Yuriful --------------------------------------------------------------------

describe('T9: renaming a note renames the file and every card of it on every board', () => {
  const setUp = async (onStep?: (step: SaveStep) => void | Promise<void>) => {
    const r = await start({ onStep })
    await api(r, 'POST', '/api/notes', { name: 'Pressing notes', content: '# Test pressing due 14 March\n' })
    boardWith(r.dir, 'Alpha notes.board.jsonl', 'Alpha notes', [noteCard('a1', 'Test pressing due 14 March', 'Pressing notes.md')])
    boardWith(r.dir, 'Beta notes.board.jsonl', 'Beta notes', [noteCard('b1', 'Test pressing due 14 March', 'Pressing notes.md'), makeText('b2', 'Loose words', { left: 400 }), noteCard('b3', 'Gone', 'Other.md', 700)])
    boardWith(r.dir, 'Gamma notes.board.jsonl', 'Gamma notes', [makeText('g1', 'No note here')])
    for (const file of ['Alpha notes.board.jsonl', 'Beta notes.board.jsonl']) await r.vault.load(file) // reading files in place
    return r
  }
  const bytesOf = (r: Running, file: string) => fs.readFileSync(path.join(r.dir, 'boards', file))

  it('moves the file, points every card at the new path, rewrites those boards’ reading files, leaves other boards untouched and tells open tabs which boards changed', async () => {
    const r = await setUp()
    const gamma = bytesOf(r, 'Gamma notes.board.jsonl')
    const tab = await openTab(r)
    const res = await api(r, 'POST', '/api/notes/rename', { from: 'Pressing notes.md', to: 'albums/Pressing.md' })
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ ok: true, from: 'Pressing notes.md', to: 'albums/Pressing.md', revision: sha('# Test pressing due 14 March\n'), updatedBoards: ['Alpha notes.board.jsonl', 'Beta notes.board.jsonl'] })
    expect(fs.existsSync(notePath(r, 'Pressing notes.md'))).toBe(false)
    expect(fs.readFileSync(notePath(r, 'albums/Pressing.md'), 'utf8')).toBe('# Test pressing due 14 March\n')

    expect(noteFilesIn(r.dir, 'Alpha notes.board.jsonl')).toEqual(['albums/Pressing.md'])
    expect(noteFilesIn(r.dir, 'Beta notes.board.jsonl')).toEqual(['albums/Pressing.md', undefined, 'Other.md'])
    expect(bytesOf(r, 'Gamma notes.board.jsonl').equals(gamma)).toBe(true)
    for (const reading of ['Alpha notes.md', 'Beta notes.md']) {
      const text = fs.readFileSync(path.join(r.dir, 'boards', reading), 'utf8')
      expect(text, reading).toContain('Note: notes/albums/Pressing.md, "Test pressing due 14 March"')
      expect(text, reading).not.toContain('notes/Pressing notes.md')
    }

    expect(await tab.next((m) => m.type === 'note-renamed')).toEqual({ type: 'note-renamed', from: 'Pressing notes.md', to: 'albums/Pressing.md', updatedBoards: ['Alpha notes.board.jsonl', 'Beta notes.board.jsonl'] })
    // The rename is Yuriful's own: the watcher tells nothing more about it.
    await pause(600)
    expect(tab.messages.map((m) => m.type)).toEqual(['note-renamed'])
  })

  it('refuses a taken name (409) and a missing note (404), changing no board', async () => {
    const r = await setUp()
    await api(r, 'POST', '/api/notes', { name: 'Taken', content: 'x' })
    const alpha = bytesOf(r, 'Alpha notes.board.jsonl')
    const taken = await api(r, 'POST', '/api/notes/rename', { from: 'Pressing notes.md', to: 'TAKEN.md' })
    expect(taken.status).toBe(409)
    expect(taken.json).toMatchObject({ ok: false, error: 'exists' })
    const missing = await api(r, 'POST', '/api/notes/rename', { from: 'Nothing.md', to: 'Something.md' })
    expect(missing.status).toBe(404)
    expect(bytesOf(r, 'Alpha notes.board.jsonl').equals(alpha)).toBe(true)
    expect(fs.existsSync(notePath(r, 'Pressing notes.md'))).toBe(true)
  })

  it('a board that cannot be written part way puts back the boards already written and the file’s name (507), and tabs hear no rename', async () => {
    let failNext = false
    let temps = 0
    const r = await setUp((step) => {
      if (!failNext || step !== 'temp') return
      temps++
      if (temps === 2) {
        failNext = false
        throw new Error('the disk went away')
      }
    })
    const tab = await openTab(r)
    failNext = true
    const res = await api(r, 'POST', '/api/notes/rename', { from: 'Pressing notes.md', to: 'Renamed.md' })
    expect(res.status).toBe(507)
    expect(res.json).toMatchObject({ ok: false, error: 'cannot-write' })
    expect(fs.existsSync(notePath(r, 'Pressing notes.md'))).toBe(true)
    expect(fs.existsSync(notePath(r, 'Renamed.md'))).toBe(false)
    expect(noteFilesIn(r.dir, 'Alpha notes.board.jsonl')).toEqual(['Pressing notes.md'])
    expect(noteFilesIn(r.dir, 'Beta notes.board.jsonl')).toEqual(['Pressing notes.md', undefined, 'Other.md'])
    expect(fs.readFileSync(path.join(r.dir, 'boards', 'Alpha notes.md'), 'utf8')).toContain('Note: notes/Pressing notes.md, "Test pressing due 14 March"')
    await pause(600)
    expect(tab.messages.filter((m) => m.type === 'note-renamed')).toEqual([])
  })

  it.runIf(process.platform === 'win32')('a board held by another program refuses the rename (503) and the file keeps its name', async () => {
    const r = await setUp()
    const beta = bytesOf(r, 'Beta notes.board.jsonl')
    const release = await holdExclusively(path.join(r.dir, 'boards', 'Alpha notes.board.jsonl'))
    let res: Reply
    try {
      res = await api(r, 'POST', '/api/notes/rename', { from: 'Pressing notes.md', to: 'Renamed.md' })
    } finally {
      await release()
    }
    expect(res.status).toBe(503)
    expect(res.json).toMatchObject({ ok: false, error: 'busy' })
    expect(fs.existsSync(notePath(r, 'Pressing notes.md'))).toBe(true)
    expect(fs.existsSync(notePath(r, 'Renamed.md'))).toBe(false)
    expect(noteFilesIn(r.dir, 'Alpha notes.board.jsonl')).toEqual(['Pressing notes.md'])
    expect(bytesOf(r, 'Beta notes.board.jsonl').equals(beta)).toBe(true)
  })

  it('a save of a board that waits for the rename lands after it, against the board the rename wrote', async () => {
    const r = await setUp()
    const before = fs.readFileSync(path.join(r.dir, 'boards', 'Alpha notes.board.jsonl'), 'utf8')
    const renaming = r.vault.renameNote('Pressing notes.md', 'Renamed.md')
    // A tab's save made against the board as it was before the rename: queued behind it, then refused.
    const read = readBoardFile(before)
    if (!read.ok) throw new Error('unreadable')
    const text = writeBoardFile({ ...read.board, objects: [...read.board.objects, makeText('a2', 'Typed meanwhile', { left: 500 })] }, { id: read.meta.id, savedBy: 'naky' })!
    const saving = r.vault.save('Alpha notes.board.jsonl', { base: sha(before), rev: sha(text), text, id: read.meta.id })
    const [renamed, saved] = await Promise.all([renaming, saving])
    expect(renamed).toMatchObject({ ok: true, updatedBoards: ['Alpha notes.board.jsonl', 'Beta notes.board.jsonl'] })
    expect(saved).toMatchObject({ ok: false, error: 'conflict' })
    expect(noteFilesIn(r.dir, 'Alpha notes.board.jsonl')).toEqual(['Renamed.md'])
  })

  it('a retried first save (save("new")) overlapping a note rename never deadlocks', async () => {
    let releaseFirstNew!: () => void
    const firstNewPaused = new Promise<void>((resolve) => {
      releaseFirstNew = resolve
    })
    let inFirstNew!: () => void
    const enteredFirstNew = new Promise<void>((resolve) => {
      inFirstNew = resolve
    })
    let pauseNext = false
    const r = await setUp(async (step) => {
      if (!pauseNext || step !== 'temp') return
      pauseNext = false
      inFirstNew()
      await firstNewPaused
    })
    const before = fs.readFileSync(path.join(r.dir, 'boards', 'Alpha notes.board.jsonl'), 'utf8')
    const read = readBoardFile(before)
    if (!read.ok) throw new Error('unreadable')

    // Hold `newQueue` briefly with an unrelated new board save so the retried first save and rename queue together.
    pauseNext = true
    const brandNewText = writeBoardFile({ title: 'Side board', frames: [], objects: [] }, { id: 'b-side', savedBy: 'naky' })!
    const creating = r.vault.save('new', { base: null, rev: sha(brandNewText), text: brandNewText, id: 'b-side' })
    await enteredFirstNew

    const retryText = writeBoardFile({ ...read.board, objects: [...read.board.objects, makeText('a2', 'Retried', { left: 500 })] }, { id: read.meta.id, savedBy: 'naky' })!
    const retrying = r.vault.save('new', { base: null, rev: sha(retryText), text: retryText, id: read.meta.id })
    const renaming = r.vault.renameNote('Pressing notes.md', 'Renamed.md')
    releaseFirstNew()

    const outcome = await Promise.race([
      Promise.all([creating, retrying, renaming]).then((res) => ({ stalled: false as const, res })),
      pause(1500).then(() => ({ stalled: true as const })),
    ])
    expect(outcome.stalled).toBe(false)
    if (outcome.stalled) return
    const [created, retried, renamed] = outcome.res
    expect(created).toMatchObject({ ok: true })
    expect(retried).toMatchObject({ ok: false, error: 'conflict' })
    expect(renamed).toMatchObject({ ok: true, updatedBoards: ['Alpha notes.board.jsonl', 'Beta notes.board.jsonl'] })
    expect(noteFilesIn(r.dir, 'Alpha notes.board.jsonl')).toEqual(['Renamed.md'])
  })
})

// ---- N14: changes made outside Yuriful ----------------------------------------------------------------

describe('N14: a note changed, renamed or deleted outside Yuriful is told to every open tab; Yuriful’s own writes are not', () => {
  it('tells note-changed (with its Markdown and revision), note-renamed and note-deleted', async () => {
    const r = await start()
    const tab = await openTab(r)
    const second = await openTab(r, 'Beta.board.jsonl')
    writeNoteFile(r.dir, 'albums/Outside.md', 'Typed in Obsidian\n')
    const created = await tab.next((m) => m.type === 'note-changed' && m.path === 'albums/Outside.md')
    expect(created).toEqual({ type: 'note-changed', path: 'albums/Outside.md', revision: sha('Typed in Obsidian\n'), content: 'Typed in Obsidian\n', mtimeMs: expect.any(Number) })
    await second.next((m) => m.type === 'note-changed' && m.path === 'albums/Outside.md')

    await pause(100)
    fs.writeFileSync(notePath(r, 'albums/Outside.md'), 'Typed in Obsidian, again\n')
    const changed = await tab.next((m) => m.type === 'note-changed' && m.path === 'albums/Outside.md')
    expect(changed).toMatchObject({ content: 'Typed in Obsidian, again\n', revision: sha('Typed in Obsidian, again\n') })

    await pause(100)
    fs.renameSync(notePath(r, 'albums/Outside.md'), notePath(r, 'albums/Moved.md'))
    expect(await tab.next((m) => m.type === 'note-renamed')).toEqual({ type: 'note-renamed', from: 'albums/Outside.md', to: 'albums/Moved.md' })

    await pause(100)
    fs.rmSync(notePath(r, 'albums/Moved.md'))
    expect(await tab.next((m) => m.type === 'note-deleted')).toEqual({ type: 'note-deleted', path: 'albums/Moved.md' })
  })

  it('a note created, saved, deleted and restored through the routes tells the tabs nothing', async () => {
    const r = await start()
    const tab = await openTab(r)
    await api(r, 'POST', '/api/notes', { name: 'Mine', content: 'One\n' })
    await api(r, 'PUT', '/api/notes/Mine.md', { content: 'Two\n', baseRevision: sha('One\n') })
    const deleted = await api(r, 'POST', '/api/notes/delete', { path: 'Mine.md' })
    await api(r, 'POST', '/api/notes/restore', { binId: deleted.json!.binId })
    await pause(700)
    expect(tab.messages).toEqual([])
    // The watcher still hears the next change made outside.
    fs.writeFileSync(notePath(r, 'Mine.md'), 'Three\n')
    expect(await tab.next((m) => m.type === 'note-changed')).toMatchObject({ path: 'Mine.md', content: 'Three\n' })
  })

  it('the watcher stops with the vault', async () => {
    const r = await start()
    const heard: unknown[] = []
    r.vault.onNoteEvent((e) => heard.push(e))
    r.vault.close()
    writeNoteFile(r.dir, 'After.md', 'x')
    await pause(400)
    expect(heard).toEqual([])
    expect(r.vault.onNoteEvent(() => {})).toBeTypeOf('function')
  })
})

// ---- T11, N11: reading notes --------------------------------------------------------------------------

describe('T11, N11: read_board and read_item give a note’s words read now; the reading file keeps one line; find searches notes', () => {
  const makeVault = (prefix = 'yuriful-notes-read-') => {
    const dir = tempDir(prefix)
    dirs.push(dir)
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
    return dir
  }
  const pressingBoard = (dir: string) =>
    boardWith(dir, 'Pressing plan.board.jsonl', 'Pressing plan', [noteCard('n1', 'Stalequill old words', 'Pressing notes.md'), makeText('t1', 'A plain card')])

  it('read_board and read_item inline the note’s Markdown as it is on disk now, through the tools and the command alike', { tags: ['base-only'] }, async () => {
    const dir = makeVault()
    pressingBoard(dir)
    writeNoteFile(dir, 'Pressing notes.md', '# Test pressing due 14 March\r\n\r\nFreshwren on side B\r\n')
    const board = await callTool(dir, 'read_board', { board: 'Pressing plan' })
    expect(board.isError).toBe(false)
    expect(board.text).toContain('Note: notes/Pressing notes.md\n\n# Test pressing due 14 March\n\nFreshwren on side B\n^n1')
    expect(board.text).not.toContain('Stalequill')
    const item = await callTool(dir, 'read_item', { board: 'Pressing plan', item: 'n1' })
    expect(item.text).toBe(`${CONTENT_NOTICE}\n\nNote: notes/Pressing notes.md\n\n# Test pressing due 14 March\n\nFreshwren on side B\n^n1\n`)
    const command = await answer(dir, { command: 'read', board: 'Pressing plan' })
    expect(command).toEqual({ ok: true, text: board.text.slice(CONTENT_NOTICE.length + 2) })

    // Edited while nothing runs: the next read has the new words.
    writeNoteFile(dir, 'Pressing notes.md', 'Retitled\n')
    expect((await callTool(dir, 'read_item', { board: 'Pressing plan', item: 'n1' })).text).toContain('Note: notes/Pressing notes.md\n\nRetitled\n^n1')
  })

  it('a missing, escaping or oversized note is read from the card’s last known words', { tags: ['base-only'] }, async () => {
    const dir = makeVault()
    pressingBoard(dir)
    boardWith(dir, 'Linked.board.jsonl', 'Linked', [noteCard('l1', 'Card words kept', 'linked/secret.md'), noteCard('l2', 'Big card words', 'Big.md', 400)])
    outsideLinkedAt(path.join(dir, 'notes', 'linked'), { 'secret.md': 'Leakword outside\n' })
    writeNoteFile(dir, 'Big.md', `Hugeword ${'x'.repeat(300 * 1024)}\n`)
    const missing = await callTool(dir, 'read_item', { board: 'Pressing plan', item: 'n1' })
    expect(missing.isError).toBe(false)
    // P12: a note whose words cannot be read now says so, then gives the card's last known words.
    expect(missing.text).toContain('Note: notes/Pressing notes.md (missing; last known words)\n\nStalequill old words\n^n1')
    const linked = await callTool(dir, 'read_board', { board: 'Linked' })
    expect(linked.text).toContain('Card words kept')
    expect(linked.text).toContain('Big card words')
    expect(linked.text).not.toContain('Leakword')
    expect(linked.text).not.toContain('Hugeword')
  })

  it('the reading file a vault writes keeps one line naming the note and its first line, never the note’s words', async () => {
    const r = await start()
    pressingBoard(r.dir)
    writeNoteFile(r.dir, 'Pressing notes.md', 'Freshwren on side B\n')
    await r.vault.load('Pressing plan.board.jsonl')
    const reading = fs.readFileSync(path.join(r.dir, 'boards', 'Pressing plan.md'), 'utf8')
    expect(reading).toContain('Note: notes/Pressing notes.md, "Stalequill old words"\n^n1')
    expect(reading).not.toContain('Freshwren')
  })

  it('find searches note cards by their note’s words now, and lists notes on no board after the boards', { tags: ['base-only'] }, async () => {
    const dir = makeVault()
    pressingBoard(dir)
    writeNoteFile(dir, 'Pressing notes.md', 'Freshwren on side B\n')
    writeNoteFile(dir, 'loose/Idea.md', '# Brightmoss idea\n\nFreshwren again\n')
    writeNoteFile(dir, 'Moonfern list.md', 'nothing to see\n')
    outsideLinkedAt(path.join(dir, 'notes', 'linked'), { 'secret.md': 'Brightmoss outside\n' })

    const placed = await answer(dir, { command: 'find', query: 'freshwren' })
    if (!placed.ok) throw new Error(placed.sentence)
    expect(placed.text).toBe(
      [
        '# Find: freshwren',
        '',
        '## Pressing plan (`Pressing plan.board.jsonl`)',
        '',
        '- Text in no frame (^n1): Freshwren on side B',
        '',
        '## Notes on no board',
        '',
        '- Note `notes/loose/Idea.md`: Freshwren again',
        '',
      ].join('\n'),
    )
    expect(await answer(dir, { command: 'find', query: 'stalequill' })).toEqual({ ok: true, text: '# Find: stalequill\n\n*(nothing found)*\n' })
    expect(await answer(dir, { command: 'find', query: 'brightmoss' })).toEqual({ ok: true, text: '# Find: brightmoss\n\n## Notes on no board\n\n- Note `notes/loose/Idea.md`: Brightmoss idea\n' })
    expect(await answer(dir, { command: 'find', query: 'moonfern' })).toEqual({ ok: true, text: '# Find: moonfern\n\n## Notes on no board\n\n- Note `notes/Moonfern list.md`\n' })

    const tool = await callTool(dir, 'find', { query: 'freshwren' })
    expect(tool).toEqual({ text: `${CONTENT_NOTICE}\n\n${placed.text}`, isError: false })
  })

  it('/api/find finds a note card by its note’s words now, and gives no note that is on no board', async () => {
    const r = await start()
    pressingBoard(r.dir)
    writeNoteFile(r.dir, 'Pressing notes.md', 'Freshwren on side B\n')
    writeNoteFile(r.dir, 'loose/Idea.md', 'Freshwren again\n')
    const res = await api(r, 'GET', '/api/find?q=freshwren')
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ ok: true, hits: [{ file: 'Pressing plan.board.jsonl', title: 'Pressing plan', frame: null, id: 'n1', kind: 'text', line: 'Freshwren on side B' }], more: false, notSearched: [] })
    expect((await api(r, 'GET', '/api/find?q=stalequill')).json).toMatchObject({ hits: [] })
  })
})
