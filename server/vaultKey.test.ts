// @vitest-environment node
/// <reference types="node" />
/**
 * Rules 28a to 28d (2c review round): the key of a folder on this computer, given by `GET /api/vault`,
 * and the refusal of a request that carries another folder's key, before anything in the folder is
 * read or written and before its body is read.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { snapshotTree } from '../src/persistence/vaultRules.testkit.ts'
import { VAULT_HEADER, vaultTokenCookieName } from '../src/persistence/vaultApi.ts'
import { createVaultHandler, vaultKey, vaultTokenCookie } from './handler.ts'
import { board, picture, removeDir, tempDir, wholeSave } from './testing.ts'
import { Vault } from './vault.ts'

describe('rule 28b: the key', () => {
  const dirs: string[] = []
  const vaults: Vault[] = []
  const folder = (prefix: string) => {
    const d = tempDir(prefix)
    dirs.push(d)
    return d
  }
  const open = async (dir: string) => {
    const v = await Vault.open(dir, { device: 'naky' })
    vaults.push(v)
    return v
  }
  afterEach(() => {
    for (const v of vaults.splice(0)) v.close()
    for (const d of dirs.splice(0)) removeDir(d)
  })

  it('is the same every time Yuriful starts on the same folder, however its path is typed', async () => {
    const dir = folder('yuriful-key-same-')
    const first = await open(dir)
    const key = vaultKey(first.folder, first.token)
    first.close()
    vaults.length = 0
    const again = await open(dir)
    expect(again.token).toBe(first.token)
    expect(vaultKey(again.folder, again.token)).toBe(key)

    const forms = [dir, `${dir}${path.sep}`, `${dir}${path.sep}.`, path.relative(process.cwd(), dir), path.join(dir, 'boards', '..')]
    if (process.platform === 'win32') forms.push(dir.toUpperCase(), dir.toLowerCase(), dir.replaceAll('\\', '/'))
    if (process.platform === 'darwin') forms.push(dir.toUpperCase())
    for (const form of forms) expect(vaultKey(form, again.token), form).toBe(key)
  })

  it('differs for another folder, and for a copy of this one with its .yuriful folder (the same token)', async () => {
    const a = await open(folder('yuriful-key-a-'))
    const b = await open(folder('yuriful-key-b-'))
    expect(vaultKey(a.folder, a.token)).not.toBe(vaultKey(b.folder, b.token))
    expect(vaultKey(b.folder, a.token)).not.toBe(vaultKey(a.folder, a.token)) // the path counts, not only the token

    const copy = folder('yuriful-key-copy-')
    fs.cpSync(a.folder, copy, { recursive: true, filter: (src) => !src.endsWith('running.json') })
    const copied = await open(copy)
    expect(copied.token).toBe(a.token)
    expect(vaultKey(copied.folder, copied.token)).not.toBe(vaultKey(a.folder, a.token))
  })

  it('is not the token and does not contain it', async () => {
    const v = await open(folder('yuriful-key-token-'))
    const key = vaultKey(v.folder, v.token)
    expect(key).toMatch(/^[0-9a-f]{32}$/)
    expect(key).not.toBe(v.token)
    expect(v.token.includes(key)).toBe(false)
    for (let i = 0; i + 8 <= v.token.length; i += 8) expect(key.includes(v.token.slice(i, i + 8))).toBe(false)
  })
})

describe('rules 28a, 28c and 28d: the handler', () => {
  let dir: string
  let vault: Vault
  let server: http.Server
  let port: number
  let key: string

  beforeEach(async () => {
    dir = tempDir('yuriful-key-handler-')
    vault = await Vault.open(dir, { device: 'naky' })
    key = vaultKey(vault.folder, vault.token)
    const handler = createVaultHandler(vault)
    server = http.createServer((req, res) => handler(req, res))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
    vault.close()
    removeDir(dir)
  })

  /** Sends a request; with `partial`, writes only the first part of a body announced as `partial` bytes long and never ends it. */
  function send(method: string, target: string, headers: Record<string, string> = {}, body?: string | Buffer, partial?: number): Promise<{ status: number; json: Record<string, unknown> | null }> {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : Buffer.from(body)
      const length = partial ?? data?.length
      const req = http.request(
        { host: '127.0.0.1', port, path: target, method, headers: { Host: `127.0.0.1:${port}`, ...headers, ...(length !== undefined && { 'Content-Length': String(length) }) } },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            let json: Record<string, unknown> | null = null
            try {
              json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
            } catch {
              /* not JSON */
            }
            resolve({ status: res.statusCode ?? 0, json })
          })
        },
      )
      req.on('error', (e) => (partial === undefined ? reject(e) : undefined))
      if (data) req.write(data)
      if (partial === undefined) req.end()
    })
  }

  const auth = (extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${vault.token}`, ...extra })
  const OTHER = '0123456789abcdef0123456789abcdef'
  const imageBody = (head: object, bytes: number[]) => Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), Buffer.from(bytes)])

  /** A board with one image, stored with no key (as a script would), so every route has something to read. */
  async function seed(): Promise<string> {
    expect((await send('PUT', '/api/assets/a1?board=new', auth(), imageBody({ name: 'cover.png', type: 'image/png', base: null, ids: ['a1'] }, [1, 2, 3]))).status).toBe(200)
    const save = await send('POST', '/api/boards/new/save', auth(), JSON.stringify(wholeSave(board('Seeded', [picture('p1', 'a1')]), null, 'naky')))
    expect(save.json).toMatchObject({ ok: true, file: 'Seeded.board.jsonl' })
    const file = fs.readdirSync(path.join(dir, 'assets')).find((n) => n.startsWith('cover'))
    expect(file).toBeDefined()
    return file!
  }

  it('GET /api/vault gives this folder’s key with what the vault is, also to a request carrying another key', async () => {
    const plain = await send('GET', '/api/vault', auth())
    expect(plain.status).toBe(200)
    expect(plain.json).toEqual({ ...(await vault.info()), vault: key })
    const other = await send('GET', '/api/vault', auth({ [VAULT_HEADER]: OTHER }))
    expect(other.status).toBe(200)
    expect(other.json?.vault).toBe(key)
  })

  it('refuses another folder’s key on every route that reads or writes, and nothing in the folder changes', async () => {
    const file = await seed()
    const before = snapshotTree(dir)
    const routes: Array<[string, string, string | Buffer | undefined]> = [
      ['GET', '/api/boards', undefined],
      ['GET', '/api/boards/Seeded.board.jsonl', undefined],
      ['GET', `/api/assets/${encodeURIComponent(file)}`, undefined],
      ['PUT', '/api/assets/b2?board=new', imageBody({ name: 'new.png', type: 'image/png', base: null, ids: ['b2'] }, [9, 9])],
      ['PUT', '/api/assets/b3?board=Seeded.board.jsonl', imageBody({ name: 'new.png', type: 'image/png', base: null, ids: ['b3'] }, [9, 9])],
      ['POST', '/api/boards/new/save', JSON.stringify(wholeSave(board('Written elsewhere'), null, 'naky', 'board-2'))],
      ['POST', '/api/boards/Seeded.board.jsonl/save', JSON.stringify(wholeSave(board('Written elsewhere'), null, 'naky'))],
      ['GET', '/api/no-such-route', undefined],
    ]
    for (const [method, target, body] of routes) {
      const res = await send(method, target, auth({ [VAULT_HEADER]: OTHER }), body)
      expect(res.status, `${method} ${target}`).toBe(409)
      expect(res.json, `${method} ${target}`).toEqual({ ok: false, error: 'other-vault', folder: vault.name, detail: `Yuriful is running on ${vault.name}, not on the folder this tab opened.` })
    }
    expect(snapshotTree(dir)).toBe(before)
  })

  it('refuses before reading the body: a save whose body never finishes is answered', async () => {
    const res = await send('POST', '/api/boards/new/save', auth({ [VAULT_HEADER]: OTHER, 'Content-Type': 'application/json' }), '{"base":null,', 10_000_000)
    expect(res.status).toBe(409)
    expect(res.json?.error).toBe('other-vault')
  })

  it('a request with no key, and one with this folder’s key, are answered as before', async () => {
    await seed()
    for (const headers of [auth(), auth({ [VAULT_HEADER]: key })]) {
      const list = await send('GET', '/api/boards', headers)
      expect(list.status).toBe(200)
      expect((list.json?.boards as Array<{ file: string }>).map((r) => r.file)).toContain('Seeded.board.jsonl')
      const load = await send('GET', '/api/boards/Seeded.board.jsonl', headers)
      expect(load.status).toBe(200)
      expect(load.json?.state).toBe('ok')
    }
    const loaded = await send('GET', '/api/boards/Seeded.board.jsonl', auth())
    const save = await send('POST', '/api/boards/Seeded.board.jsonl/save', auth({ [VAULT_HEADER]: key }), JSON.stringify(wholeSave(board('Saved with the key'), loaded.json!.rev as string, 'naky')))
    expect(save.json).toMatchObject({ ok: true })
  })

  it('checks the token first: without it, another key still hears only the refusal of rule 28', async () => {
    const before = snapshotTree(dir)
    const res = await send('GET', '/api/boards', { [VAULT_HEADER]: OTHER })
    expect(res.status).toBe(401)
    expect(res.json).toMatchObject({ ok: false, error: 'refused' })
    expect(JSON.stringify(res.json)).not.toContain(vault.name)
    expect(snapshotTree(dir)).toBe(before)
  })

  it('takes the token from the cookie named after this folder’s key, and not from one named after another key', async () => {
    expect(vaultTokenCookie(key, 'abc')).toBe(`${vaultTokenCookieName(key)}=abc; Path=/; HttpOnly; SameSite=Strict`)
    expect((await send('GET', '/api/vault', { Cookie: `yuriful_token=stale; ${vaultTokenCookieName(key)}=${vault.token}` })).status).toBe(200)
    expect((await send('GET', '/api/vault', { Cookie: `${vaultTokenCookieName(OTHER)}=${vault.token}` })).status).toBe(401)
  })
})
