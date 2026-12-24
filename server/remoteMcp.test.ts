import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import type { IncomingMessage } from 'node:http'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { findImageFile } from '../src/model/vaultNames.ts'
import { macEditor } from './macEditor.ts'
import { createRemoteMcp, videoSlot } from './remoteMcp.ts'
import { makePng, proposalsDirOf, readStoredProposals, sendHttp, startProposalServer } from './proposals.testkit.ts'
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
    const remote = TOOLS.map(({ name }) => ({ name }))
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
    expect((await call('list_proposals', { board })).text).toContain('No proposal is waiting')
    expect((await call('no_such_tool')).text).toContain('Yuriful has no tool named')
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

it('keeps the uploads of a batch while more arrive, for five idle minutes and never past half an hour', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const minutes = (n: number) => vi.advanceTimersByTime(n * 60_000)
  const slot = videoSlot()
  /** An upload that has begun; `end` sends its last bytes and gives its id. */
  const begin = () => {
    const body = new PassThrough()
    const id = slot.receive(Object.assign(body, { headers: { 'content-type': 'video/mp4' } }) as unknown as IncomingMessage)
    return { end: () => { body.end(mp4); return id } }
  }
  const upload = () => begin().end()
  const taken = async (id: string) => {
    const video = slot.take(id)
    await video?.dispose()
    return video !== undefined
  }
  try {
    // Alone, an upload waits five minutes.
    const [kept, lost] = [await upload(), await upload()]
    minutes(4.9)
    expect(await taken(kept)).toBe(true)
    minutes(0.2)
    expect(await taken(lost)).toBe(false)

    // Each upload keeps the ones before it, when it starts and when it ends, also when it takes long itself.
    const first = await upload()
    minutes(4)
    const second = begin()
    minutes(4)
    const secondId = await second.end()
    minutes(4)
    const slow = begin()
    minutes(7)
    const slowId = await slow.end()
    minutes(4.9)
    for (const id of [first, secondId, slowId]) expect(await taken(id)).toBe(true)

    // A refused upload keeps nothing waiting.
    const waiting = await upload()
    minutes(4)
    await expect(slot.receive({ headers: { 'content-type': 'text/plain' } } as IncomingMessage)).rejects.toThrow('MP4 or WebM')
    minutes(1.1)
    expect(await taken(waiting)).toBe(false)

    // Half an hour after it arrived an upload ends, also while others arrive.
    const [inTime, tooLate] = [await upload(), await upload()]
    for (let i = 0; i < 7; i++) { minutes(4); await upload() }
    const active = begin()
    minutes(1.9)
    expect(await taken(inTime)).toBe(true)
    minutes(0.2)
    expect(await taken(tooLate)).toBe(false)
    expect(await taken(await active.end())).toBe(true)
  } finally {
    await slot.close()
    vi.useRealTimers()
  }
})

it('takes a drop with what a Mac attached, and words alone from any other client', async () => {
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
  const rpc = (method: string, params = {}) => sendHttp(port, 'POST', '/mcp', headers,
    JSON.stringify({ jsonrpc: '2.0', ...(method.startsWith('notifications/') ? {} : { id: ++id }), method, params }))
  const drop = (args: object, images?: readonly object[]) => rpc('tools/call', {
    name: 'propose_drop', arguments: { board: vault.boardFile, ...args }, ...(images && { _meta: { 'yuriful/images': images } }),
  })
  const upload = async () => (await sendHttp(port, 'POST', '/mcp/upload', { ...headers, 'content-type': 'video/mp4', 'x-yuriful-name': 'Surf.mp4' }, mp4)).json?.uploadId as string
  const stored = () => readStoredProposals(vault.dir, vault.boardId)
  try {
    const opened = await rpc('initialize', { clientInfo: { name: 'Studio', version: '1' }, capabilities: {}, protocolVersion: '2025-06-18' })
    headers['mcp-session-id'] = String(opened.headers['mcp-session-id'])
    await rpc('notifications/initialized')

    type Listed = { tools: { name: string; description: string; inputSchema: { properties: Record<string, { description: string }> } }[] }
    const offered = async (params = {}) => ((await rpc('tools/list', params)).json?.result as unknown as Listed).tools.find(t => t.name === 'propose_drop')!
    const bare = await offered()
    expect(Object.keys(bare.inputSchema.properties)).toContain('note')
    expect(JSON.stringify(bare)).not.toMatch(/image|video|this computer/i)
    const mac = await offered({ _meta: { 'yuriful/mac': true } })
    expect(mac.description).toContain('from this Mac')
    expect(mac.inputSchema.properties.images!.description).toContain('Absolute Mac image paths')
    expect(mac.inputSchema.properties.videos!.description).toContain('Absolute Mac paths')

    // Real files inside the vault: the refusal must come from the attachments and not from a failed read.
    const picture = path.join(vault.dir, 'Forged.png')
    const clip = path.join(vault.dir, 'Forged.mp4')
    fs.writeFileSync(picture, makePng(12, 12))
    fs.writeFileSync(clip, mp4)
    const reads = [vi.spyOn(fs.promises, 'open'), vi.spyOn(fs, 'readFileSync'), vi.spyOn(fs, 'openSync')]
    const attached = [{ name: 'Study.png', base64: makePng(44, 22).toString('base64') }]
    for (const [args, images, sentence] of [
      [{ images: [picture] }, undefined, 'require an attached image'],
      [{ images: ['mac-1'] }, undefined, 'require an attached image'],
      [{ images: ['mac-1', picture] }, attached, 'require an attached image'],
      [{ videos: [clip] }, undefined, 'require a video attached'],
      [{ images: ['mac-1'], videos: [clip] }, attached, 'require a video attached'],
    ] as const) {
      const refused = await drop({ title: 'Forged', ...args }, images)
      expect(refused.json?.result).toMatchObject({ isError: true })
      expect(refused.text).toContain(sentence)
    }
    for (const spy of reads) {
      for (const [given] of spy.mock.calls) expect(String(given)).not.toContain('Forged')
      spy.mockRestore()
    }
    expect(stored()).toEqual([])

    const card = await drop({ title: 'Toolbar', note: 'It *wraps*.' })
    expect(card.json?.result, card.text).toMatchObject({ isError: false })
    expect(stored()).toMatchObject([{ author: { name: 'Studio' }, items: [{ kind: 'add-text', words: '## Toolbar\n\nIt *wraps*.' }] }])

    const uploadId = await upload()
    const sent = await drop({
      title: 'Motion', note: 'Watch the light.', frame: 'Sleeves', reason: 'Check the surf', model: 'Opus', run: 'mac-run', images: ['mac-1'], videos: [uploadId],
    }, attached)
    expect(sent.json?.result, sent.text).toMatchObject({ isError: false })
    const proposal = stored().find(p => p.run === 'mac-run')!
    expect(proposal).toMatchObject({
      author: { name: 'Studio' }, reason: 'Check the surf', model: 'Opus',
      items: [
        { kind: 'add-text', words: '## Motion\n\nWatch the light.', place: { in: 'f-sleeves' } },
        { kind: 'add-image', sourceWidth: 44, sourceHeight: 22 },
        { kind: 'add-video', posterAsset: expect.any(String), keyframeAssets: [expect.any(String)] },
      ],
    })
    const assets = path.join(vault.dir, 'assets')
    const bytesOf = (asset: string) => fs.readFileSync(path.join(assets, findImageFile(asset, fs.readdirSync(assets))!))
    const [, image, video] = proposal.items
    if (image?.kind !== 'add-image' || video?.kind !== 'add-video') throw Error('Expected an image and a video.')
    expect(bytesOf(image.asset).equals(makePng(44, 22))).toBe(true)
    expect(bytesOf(video.asset).equals(mp4)).toBe(true)
    expect(bytesOf(video.posterAsset).equals(makePng(32, 18))).toBe(true)
    expect(bytesOf(video.keyframeAssets![0]!).equals(makePng(16, 9))).toBe(true)
    for (const view of ['overview', 'close']) {
      expect(fs.readFileSync(path.join(proposalsDirOf(vault.dir, vault.boardId), `${proposal.id}.${view}.png`)).toString('latin1', 1, 4)).toBe('PNG')
    }

    // An upload is good for one call, also when that call is refused.
    expect((await drop({ videos: [uploadId] })).text).toContain('require a video attached')
    const spent = await upload()
    expect((await drop({ videos: [spent], frame: 'Nowhere' })).json?.result).toMatchObject({ isError: true })
    expect((await drop({ videos: [spent] })).text).toContain('require a video attached')
    expect(stored()).toHaveLength(2)

    // A picture the host cannot read refuses the call before any tool runs. Its uploads are spent all the same.
    const corrupt = [{ name: 'Broken.png', base64: Buffer.concat([makePng(4, 4).subarray(0, 8), Buffer.alloc(40, 1)]).toString('base64') }]
    const fill = async () => { const ids: string[] = []; for (let i = 0; i < 20; i++) ids.push(await upload()); return ids }
    const call = (name: string, args: object, images?: readonly object[]) => rpc('tools/call', { name, arguments: args, ...(images && { _meta: { 'yuriful/images': images } }) })
    const board = vault.boardFile
    let ids = await fill()
    expect(ids.every(id => typeof id === 'string')).toBe(true)
    expect(await upload()).toBeUndefined()
    for (const [name, argsOf] of [
      ['propose_drop', (files: string[]) => ({ board, images: ['mac-1'], videos: files })],
      ...['preview_proposal', 'propose_changes', 'follow_up'].map((tool) => [tool, (files: string[]) => ({ board, reason: 'x', changes: files.map(file => ({ kind: 'add-video', file })) })] as const),
    ] as const) {
      const broken = await call(name, argsOf(ids), corrupt)
      expect(broken.json?.error, name).toMatchObject({ message: expect.stringContaining('could not read the uploaded picture') })
      const spentIds = ids
      ids = await fill()
      expect(ids.every(id => typeof id === 'string'), name).toBe(true)
      expect((await drop({ videos: [spentIds[0]!] })).text).toContain('require a video attached')
    }
    expect((await call('capture', { video: ids[0] }, corrupt)).json?.error).toBeTruthy()
    expect((await call('capture', { video: ids[0] })).text).toContain('Remote capture requires a video')
    expect((await call('capture', { video: ids[1], text: 'Both' })).text).toContain('Remote capture needs')
    expect((await call('capture', { video: ids[1] })).text).toContain('Remote capture requires a video')

    // Refused in words that fit a caller on another computer, and with its uploads spent.
    expect((await drop({ note: 'x', noteFile: '/Users/me/NOTES.md', videos: [ids[2]] })).text).toContain('propose_drop takes “note”, not “noteFile”.')
    expect((await drop({ videos: [ids[2]] })).text).toContain('require a video attached')
    for (const [args, sentence] of [
      [{ images: 4 }, '“images” of propose_drop must be a list of paths to images.'],
      [{ images: [4] }, '“images” of propose_drop must be a list of paths to images.'],
      [{ videos: 'clip.mp4' }, '“videos” of propose_drop must be a list of paths to MP4 or WebM videos.'],
    ] as const) {
      const refused = await drop(args)
      expect(refused.json?.result).toMatchObject({ isError: true })
      expect(refused.text).toContain(sentence)
      expect(refused.text).not.toContain('on this computer')
    }
    expect(stored()).toHaveLength(2)
  } finally {
    vi.restoreAllMocks()
    await mcp.close()
    server.close()
    await vault.close()
  }
})
