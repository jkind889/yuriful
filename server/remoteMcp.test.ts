import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { macEditor } from './macEditor.ts'
import { createRemoteMcp } from './remoteMcp.ts'
import { sendHttp, startProposalServer } from './proposals.testkit.ts'
import { mp4, videoBoard, webm } from './video.testkit.ts'
import { TOOLS } from './readingTools.ts'

const host = 'studio.example.ts.net'
const login = 'owner@example.org'
const ip = '100.64.1.2'
const access = { host, login, roleOf: async (addr: string) => addr === ip ? 'editor' as const : undefined }
const identity = { Host: host, 'tailscale-user-login': login, 'x-forwarded-for': ip, 'x-forwarded-proto': 'https' }

it('leaves MCP disabled for an ordinary Mac editor', async () => {
  expect(() => createRemoteMcp('missing', 'invalid')).toThrow('SHA-256')
  const server = macEditor('missing', access, new Map())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    expect((await sendHttp((server.address() as AddressInfo).port, 'GET', '/mcp', identity)).status).toBe(404)
  } finally {
    server.close()
  }
})

it('requires both the Mac and agent credential for the whole session and refuses host file paths', async () => {
  const token = randomBytes(32).toString('hex')
  const vault = await startProposalServer({ previewGate: true })
  const mcp = createRemoteMcp(vault.dir, createHash('sha256').update(token).digest('hex'))
  const server = macEditor(vault.dir, access, new Map(), mcp)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const headers: Record<string, string> = {
    ...identity, authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'content-type': 'application/json',
  }
  let id = 0
  const rpc = (method: string, params = {}, extra = {}) => sendHttp(port, 'POST', '/mcp', { ...headers, ...extra },
    JSON.stringify({ jsonrpc: '2.0', ...(method.startsWith('notifications/') ? {} : { id: ++id }), method, params }))
  try {
    const init = { clientInfo: { name: 'Studio', version: '1' }, capabilities: {}, protocolVersion: '2025-06-18' }
    for (const change of [{ 'x-forwarded-for': '100.64.1.3' }, { 'tailscale-user-login': 'other' }, { origin: 'https://' + host }, { 'sec-fetch-site': 'same-origin' }]) {
      expect((await rpc('initialize', init, change)).status).toBe(403)
    }
    expect((await rpc('initialize', init, { authorization: '' })).status).toBe(401)
    const opened = await rpc('initialize', init)
    expect(opened.status).toBe(200)
    expect(opened.headers['mcp-session-id']).toBeTruthy()
    headers['mcp-session-id'] = String(opened.headers['mcp-session-id'])
    expect((await rpc('notifications/initialized')).status).toBe(202)
    expect((await rpc('tools/list', {}, { authorization: 'Bearer ' + vault.vault.token })).status).toBe(401)
    expect((await rpc('tools/list', {}, { 'x-forwarded-for': '100.64.1.3' })).status).toBe(403)
    const tools = await rpc('tools/list')
    const remote = TOOLS.map(({ name }) => ({ name })).filter(({ name }) => name !== 'propose_drop')
    expect(remote).toHaveLength(TOOLS.length - 1)
    expect(tools.json?.result).toMatchObject({ tools: remote })
    expect((await rpc('tools/list', { _meta: { 'yuriful/mac': true } })).json?.result).toMatchObject({ tools: remote })
    expect(tools.text).not.toMatch(/add-image|file on this computer|text, url, image or video/)
    expect(JSON.stringify(TOOLS)).toContain('add-image')
    const call = (name: string, args = {}) => rpc('tools/call', { name, arguments: args })
    const upload = (bytes: Buffer, change = {}) => sendHttp(port, 'POST', '/mcp/upload', {
      ...headers, 'content-type': 'video/mp4', 'x-yuriful-name': 'Surf.mp4', ...change,
    }, bytes)
    expect((await upload(mp4, { authorization: '' })).status).toBe(401)
    expect((await upload(mp4, { origin: 'https://' + host })).status).toBe(403)
    expect((await upload(mp4, { 'x-forwarded-for': '100.64.1.3' })).status).toBe(403)
    expect((await upload(webm)).status).toBe(400)
    const video = (await upload(mp4)).json?.uploadId
    expect(typeof video).toBe('string')
    expect((await call('list_stash')).text).not.toContain('Surf.mp4')
    expect((await call('capture', { video })).text).toContain('[video] Surf.mp4')
    expect((await call('capture', { video })).text).toContain('Remote capture')
    expect((await call('capture', { video: vault.dir + '/Surf.mp4' })).text).toContain('Remote capture')
    videoBoard(vault.dir)
    const claim = await call('claim_images')
    expect(claim.text).not.toContain(JSON.stringify(vault.dir).slice(1, -1))
    expect(claim.text).toContain('Kind: video')
    const { content } = claim.json?.result as { content: { type: string; data?: string }[] }
    const images = content.filter(block => block.type === 'image')
    expect(images).toHaveLength(4)
    for (const block of images) expect(Buffer.from(block.data!, 'base64').toString('ascii', 8, 12)).toBe('WEBP')
    const board = vault.boardFile
    expect((await call('list_boards')).text).toContain(board)
    const request = { board, reason: 'A study', changes: [{ kind: 'add-image', file: 'local.png' }] }
    for (const name of ['preview_proposal', 'propose_changes', 'follow_up']) expect((await call(name, request)).text).toContain('Remote proposals')
    // A client can still name a tool it was never offered.
    for (const args of [{ board, images: ['local.png'] }, { board, note: 'Hi' }, {}]) {
      const drop = await call('propose_drop', args)
      expect(drop.json?.result).toMatchObject({ isError: true })
      expect(drop.text).toContain('propose_drop is only available locally on the host computer.')
    }
    expect((await call('list_proposals', { board })).text).toContain('No proposal is waiting')
    expect((await call('no_such_tool')).text).not.toContain('propose_drop')
    expect((await call('capture', { image: 'local.png' })).text).toContain('Remote capture')
    expect((await call('capture')).text).toContain('either “text” or “url”')
    expect((await call('preview_board', { outline: '## One\n![pic](local.png)' })).text).toContain('Remote outlines')
    expect((await call('create_board', { title: 'New', request: 'A study', outline: '## One\n\n![pic](local.png)' })).text).toContain('Remote outlines')
    const changes = [{ kind: 'add-text', words: 'New idea' }]
    expect((await call('preview_proposal', { board })).json?.result).toMatchObject({ isError: false })
    const preview = await call('preview_proposal', { board, changes })
    expect(preview.text).toContain('Overview')
    expect(preview.text).toContain('Close view')
    const result = await call('propose_changes', { ...request, changes })
    expect(result.json?.result).toMatchObject({ isError: false })
    const rename = await call('rename_board', { board, title: 'Remote studio' })
    expect(rename.json?.result).toMatchObject({ isError: false })
    expect(rename.text).toContain('Renamed “Studio” to “Remote studio”')
    expect((await sendHttp(port, 'DELETE', '/mcp', headers)).status).toBe(200)
    expect((await rpc('tools/list')).status).toBe(404)
  } finally {
    await mcp.close()
    server.close()
    await vault.close()
  }
})
