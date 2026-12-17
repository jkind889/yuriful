import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { inlineScriptSources, macAccess, macEditor } from './macEditor.ts'
import { sendHttp, startProposalServer } from './proposals.testkit.ts'
import { wholeSave } from './testing.ts'

const host = 'studio.example.ts.net'
const login = 'owner@example.org'
const origin = 'https://' + host
const ip = '100.64.1.2'
const identity = { Host: host, 'tailscale-user-login': login, 'x-forwarded-for': ip, 'x-forwarded-proto': 'https' }
const files = new Map([['/index.html', { type: 'text/html', body: 'editor' }]])

it('pins each named Mac to its device ID at startup', () => {
  const first = { DNSName: 'first.example.ts.net.', ID: 'a', UserID: 7, OS: 'macOS', TailscaleIPs: [ip, 'fd7a::1'] }
  const second = { ...first, DNSName: 'second.example.ts.net.', ID: 'b', TailscaleIPs: ['100.64.1.3'] }
  const names = ['first.example.ts.net', 'second.example.ts.net']
  expect(() => macAccess(7, names, [first])).toThrow('second')
  const select = macAccess(7, names, [first, second])
  expect(macAccess(7, names.slice(0, 1), [first, second])([first, second])).toEqual(new Set(first.TailscaleIPs))
  expect(select([]).size).toBe(0)
  expect(select([first])).toEqual(new Set(first.TailscaleIPs))
  expect(select([first, second]).size).toBe(3)
  for (const change of [{ UserID: 8 }, { ID: 'c' }, { DNSName: 'third.example.ts.net.' }, { OS: 'iOS' }, { Expired: true }, { ShareeNode: true }]) {
    expect(select([{ ...first, ...change }]).size).toBe(0)
  }
  expect(select([second])).toEqual(new Set(second.TailscaleIPs))
})

async function start(folder: string, served = files) {
  const server = macEditor(folder, { host, login, allows: async addr => addr === ip }, served)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  return { port, close: () => server.close() }
}

it('checks device and origin before serving pages, API or a live connection', async () => {
  const editor = await start('missing')
  try {
    const get = (path: string, headers = {}) => sendHttp(editor.port, 'GET', path, { ...identity, ...headers })
    expect((await get('/b/Study.1')).text).toBe('editor')
    const link = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
    expect((await get('/boards', link)).text).toBe('editor')
    expect((await get('/api/vault', link)).status).toBe(403)
    expect((await get('/boards', { ...link, 'x-forwarded-for': '100.64.1.3' })).status).toBe(403)
    expect((await get('/api/vault')).json).toMatchObject({ ok: false, error: 'unavailable' })
    for (const headers of [{ Host: 'localhost' }, { 'tailscale-user-login': 'guest' }, { 'x-forwarded-for': '100.64.1.3' },
      { 'x-forwarded-for': ip + ', 100.64.1.3' }, { 'x-forwarded-proto': 'http' }, { origin: 'https://other.test' }, { 'sec-fetch-site': 'cross-site' }]) {
      for (const path of ['/boards', '/api/vault']) expect((await get(path, headers)).status).toBe(403)
    }
    for (const path of ['/@vite/client', '/src/main.tsx', '/api/live/context', '/api/images/claim', '/api/boards/a/../b', '//other/api/vault']) {
      expect([400, 404]).toContain((await get(path)).status)
    }
    const write = (path: string, h = {}) => sendHttp(editor.port, 'POST', path, { ...identity, ...h }, '{}')
    const key = { 'x-yuriful-vault': 'test' }
    expect((await write('/api/inbox', key)).status).toBe(403)
    expect((await write('/api/inbox', { origin })).status).toBe(403)
    for (const path of ['/api/agent-boards', '/api/live/picture', '/api/boards/a/proposals']) {
      expect((await write(path, { ...key, origin })).status).toBe(404)
    }
  } finally { editor.close() }
})

it('saves through the existing vault, keeps stale-write checks and only connects live tabs', async () => {
  const vault = await startProposalServer()
  const editor = await start(vault.dir)
  const board = '/api/boards/' + encodeURIComponent(vault.boardFile)
  const headers = { ...identity, origin, 'x-yuriful-vault': vault.key, 'content-type': 'application/json' }
  try {
    const info = await sendHttp(editor.port, 'GET', '/api/vault', identity)
    expect(info.json?.vault).toBe(vault.key)
    expect(info.headers['set-cookie']).toBeUndefined()
    expect(info.text).not.toContain(vault.vault.token)
    const save = JSON.stringify(wholeSave({ ...vault.boardDoc, title: 'Posters' }, vault.boardRev, 'naky', vault.boardId))
    const post = (key: string) => sendHttp(editor.port, 'POST', board + '/save', { ...headers, 'x-yuriful-vault': key }, save)
    expect((await post('other')).status).toBe(409)
    const ws = (role: string, overrides = {}) => new WebSocket('ws://127.0.0.1:' + editor.port + '/api/live?role=' + role + '&vault=' + vault.key + '&board=' + encodeURIComponent(vault.boardFile), { headers: { ...identity, origin, ...overrides } })
    for (const attempt of [() => ws('agent'), () => ws('tab', { origin: 'https://other.test' }), () => ws('tab', { 'x-forwarded-for': '100.64.1.3' })]) {
      const denied = attempt()
      await expect(once(denied, 'open')).rejects.toThrow()
      denied.terminate()
    }
    const tab = ws('tab')
    await once(tab, 'open')
    expect(vault.hub.hasBoard(vault.boardFile, vault.boardId)).toBe(true)
    tab.close()
    await once(tab, 'close')
    const saved = await post(vault.key)
    expect(saved.json?.ok).toBe(true)
    expect((await post(vault.key)).json?.ok).toBe(false)
    expect((await vault.vault.list()).boards[0]?.title).toBe('Posters')
  } finally {
    editor.close()
    await vault.close()
  }
})

it('allows the page’s own inline scripts by their hashes and no other inline script', async () => {
  const boot = "\n  document.documentElement.dataset.studioTheme = 'darkroom'\n"
  const hash = "'sha256-" + createHash('sha256').update(boot).digest('base64') + "'"
  expect(inlineScriptSources('<head><script type="module" src="/a.js"></script></head>')).toBe('')
  expect(inlineScriptSources(`<head><script>${boot}</script></head>`)).toBe(' ' + hash)
  expect(inlineScriptSources(`<head><script>${boot.replace(/\n/g, '\r\n')}</script></head>`)).toBe(' ' + hash)

  const page = new Map([['/index.html', { type: 'text/html', body: `<head><script>${boot}</script></head>` }]])
  const withBoot = await start('missing', page)
  const plain = await start('missing')
  try {
    const csp = async (port: number) => String((await sendHttp(port, 'GET', '/boards', identity)).headers['content-security-policy'])
    const policy = await csp(withBoot.port)
    expect(policy).toContain("; script-src 'self' " + hash + ';')
    expect(policy.match(/script-src [^;]*/)?.[0]).not.toContain('unsafe-inline')
    expect(await csp(plain.port)).not.toContain('script-src')
  } finally {
    withBoot.close()
    plain.close()
  }
})
