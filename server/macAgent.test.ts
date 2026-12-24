import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, it } from 'vitest'
import { macEditor } from './macEditor.ts'
import { macImages } from './macImages.ts'
import { makePng, readStoredProposals, startProposalServer } from './proposals.testkit.ts'
import { createRemoteMcp } from './remoteMcp.ts'
import { removeDir, tempDir } from './testing.ts'

/** The Mac client as a client starts it, with `shim` standing between it and the network. */
function startMac(home: string, host: string, shim: string) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', shim + '\n' + readFileSync('server/macAgent.mjs', 'utf8'), host], {
    env: { ...process.env, HOME: home, USERPROFILE: home }, windowsHide: true,
  })
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  const request = async (method: string, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const response = await replies.next()
    if (response.done) throw Error('Mac client exited before replying.')
    const answer = JSON.parse(response.value)
    expect(answer.id).toBe(id)
    return answer
  }
  return {
    request,
    call: (name: string, args: object) => request('tools/call', { name, arguments: args }),
    async open() {
      expect((await request('initialize', { clientInfo: { name: 'Mac', version: '1' }, capabilities: {}, protocolVersion: '2025-06-18' })).result).toBeTruthy()
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    },
    async stop() {
      child.stdin.end()
      if (child.exitCode === null) await once(child, 'exit')
    },
  }
}

/** Puts the agent's key where the Mac client looks for it under `home`, and gives that folder. */
function writeKey(home: string, key: string) {
  const support = join(home, 'Library/Application Support/Yuriful')
  mkdirSync(support, { recursive: true })
  writeFileSync(join(support, 'agent.key'), key)
  return support
}

it('checks each attachment on the host before a tool can write', () => {
  const file = { name: 'photo.png', base64: makePng(20, 30).toString('base64') }
  expect(macImages([file]).get('mac-1')?.info).toMatchObject({ width: 20, height: 30 })
  for (const bad of [{ name: '../outside.png' }, { name: 'C:\\outside.png' }, { base64: 'YQ==' }, { base64: file.base64 + '!' }]) {
    expect(() => macImages([file, { ...file, ...bad }])).toThrow()
  }
})

it('runs the Mac client through expiry and lost replies, keeping local paths off the wire', async () => {
  const vault = await startProposalServer({ previewGate: true })
  const home = join(vault.dir, 'mock-Mac')
  const key = randomBytes(32).toString('hex')
  const support = writeKey(home, key)
  const a = join(home, 'Study 1.png')
  const b = join(support, 'Study 1.png')
  const bad = join(home, 'wrong.png')
  const one = makePng(14, 26)
  const two = makePng(17, 20)
  writeFileSync(a, one)
  writeFileSync(b, two)
  writeFileSync(bad, 'unrelated file')

  const host = 'studio.example.ts.net'
  const mcp = createRemoteMcp(vault.dir, createHash('sha256').update(key).digest('hex'))
  const proxy = macEditor(vault.dir, { host, login: 'owner', roleOf: async ip => ip === '100.64.1.1' ? 'editor' : undefined }, new Map(), mcp)
  let posts = 0
  const deleteStatuses: number[] = []
  let failUploadAt = 0
  let uploadCount = 0
  proxy.prependListener('request', (req, res) => {
    if (req.method === 'POST') posts++
    if (req.method === 'DELETE' && req.url?.startsWith('/mcp/upload/')) {
      res.once('finish', () => deleteStatuses.push(res.statusCode))
    }
    Object.assign(req.headers, { host, 'tailscale-user-login': 'owner', 'x-forwarded-for': '100.64.1.1', 'x-forwarded-proto': 'https' })
    if (failUploadAt > 0 && req.method === 'POST' && req.url === '/mcp/upload' && ++uploadCount === failUploadAt) {
      failUploadAt = 0
      req.socket.destroy()
    }
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const port = (proxy.address() as AddressInfo).port
  const shim = [
    'const send = globalThis.fetch',
    'globalThis.fetch = async (url, opts) => {',
    '  const pathname = new URL(url).pathname',
    '  if (pathname.startsWith("/mcp/upload")) return send("http://127.0.0.1:' + port + '" + pathname, opts)',
    '  if (opts.body?.includes("mock-Mac")) throw Error("Path leaked")',
    '  const response = await send("http://127.0.0.1:' + port + '/mcp", opts)',
    '  const text = opts.body && JSON.parse(opts.body).params?.arguments?.text',
    '  if (text === "lost") { await response.text(); throw Error("dropped after write") }',
    '  if (text === "ambiguous") { await response.text(); return new Response(null, {status:404}) }',
    '  return response',
    '}',
  ].join('\n')
  const mac = startMac(home, host, shim)
  const { request, call } = mac
  try {
    await mac.open()
    const listed = JSON.stringify((await request('tools/list')).result)
    expect(listed).toContain('absolute Mac image path')
    expect(listed).toContain('absolute Mac path to an MP4 or WebM')
    expect(listed).toContain('mac-1')
    const before = posts
    expect((await call('capture', { image: bad })).error.message).toContain('supported picture')
    expect(posts).toBe(before)
    await mcp.close()
    expect((await call('capture', { image: a })).result).toMatchObject({ isError: false })
    const video = join(home, 'Study 2.mp4')
    writeFileSync(video, 'fake')
    const countBeforeVideo = posts
    expect((await call('capture', { video })).error.message).toContain('valid MP4')
    expect(posts).toBe(countBeforeVideo)
    truncateSync(video, 100 * 1024 * 1024 + 1)
    expect((await call('capture', { video })).error.message).toContain('100 MB')
    expect(posts).toBe(countBeforeVideo)
    const bytes = Buffer.alloc(200_000)
    bytes.write('ftypisom', 4)
    writeFileSync(video, bytes)
    const clip = await call('capture', { video })
    expect(clip.result?.content[0].text, JSON.stringify(clip.error)).toContain('[video] Study 2.mp4')
    expect(posts).toBe(countBeforeVideo + 2)
    const board = vault.boardFile
    const changes = [a, b].map(file => ({ kind: 'add-image', file }))
    expect((await call('preview_proposal', { board })).result).toMatchObject({ isError: false })
    const preview = await call('preview_proposal', { board, changes })
    expect(preview.result.content.filter((item: { type: string }) => item.type === 'image')).toHaveLength(2)
    expect((await call('propose_changes', { board, changes, reason: 'Two studies' })).result).toMatchObject({ isError: false })
    expect((await call('preview_proposal', { board, changes: changes.slice(0, 1) })).result).toMatchObject({ isError: false })
    expect((await call('follow_up', { board, changes: changes.slice(0, 1), reason: 'One study' })).result).toMatchObject({ isError: false })
    expect((await call('preview_board', { images: [a, b], outline: '## Pair\n\n![first](mac-1)\n\n![second](mac-2)' })).result).toMatchObject({
      isError: false, content: [{ type: 'text' }, { type: 'image', mimeType: 'image/png' }],
    })
    expect((await call('create_board', { title: 'Studies', request: 'A pair', images: [a, b], outline: '## Pair\n\n![first](mac-1)\n\n![second](mac-2)' })).result).toMatchObject({ isError: false })
    const assets = join(vault.dir, 'assets')
    const stored = readdirSync(assets).filter(n => n.endsWith('.png')).map(n => readFileSync(join(assets, n)))
    expect(stored.some(data => data.equals(one))).toBe(true)
    expect(stored.some(data => data.equals(two))).toBe(true)
    const secondVideo = join(home, 'Study 3.mp4')
    writeFileSync(secondVideo, bytes)
    const clips = [video, secondVideo, video].map(file => ({ kind: 'add-video', file }))
    const beforeClips = posts
    const clipPreview = await call('preview_proposal', { board, changes: clips })
    expect(posts).toBe(beforeClips + 3) // Two distinct handles and a single tool call.
    expect(clipPreview.result?.isError, JSON.stringify(clipPreview)).toBe(false)
    const submitted = await call('follow_up', { board, changes: clips, reason: 'Study the motion' })
    expect(submitted.result?.isError, JSON.stringify(submitted)).toBe(false)
    expect(posts).toBe(beforeClips + 6)
    // A bad second video must be refused BEFORE uploading the first video.
    const badSecond = join(home, 'Bad 2.mp4')
    writeFileSync(badSecond, Buffer.from('not a video file at all'))
    const beforeBadSecond = posts
    const rejectedBatch = await call('preview_proposal', {
      board, changes: [{ kind: 'add-video', file: video }, { kind: 'add-video', file: badSecond }],
    })
    expect(rejectedBatch.error?.message ?? rejectedBatch.result?.content?.[0]?.text).toMatch(/valid MP4 or WebM/i)
    expect(posts).toBe(beforeBadSecond)
    // Mid-upload TCP interruption on the second video must send DELETE /mcp/upload/<firstId> through macEditor and get 200.
    const beforeDeletes = deleteStatuses.length
    uploadCount = 0
    failUploadAt = 2
    try {
      const failedMidBatch = await call('preview_proposal', {
        board, changes: [{ kind: 'add-video', file: video }, { kind: 'add-video', file: secondVideo }],
      })
      expect(failedMidBatch.error).toBeTruthy()
      expect(deleteStatuses.slice(beforeDeletes)).toEqual([200])
    } finally {
      failUploadAt = 0
    }
    // The same files in one drop: two uploads and the call, and no path in what is sent.
    const beforeDrop = posts
    const dropped = await call('propose_drop', { board, title: 'From the Mac', images: [a, b], videos: [video, secondVideo], run: 'mac-drop' })
    expect(dropped.result?.isError, JSON.stringify(dropped)).toBe(false)
    expect(posts).toBe(beforeDrop + 3)
    expect(readStoredProposals(vault.dir, vault.boardId).find(p => p.run === 'mac-drop')).toMatchObject({ author: { name: 'Mac' }, items: [
      { kind: 'add-text', words: '## From the Mac' }, { kind: 'add-image', sourceWidth: 14 }, { kind: 'add-image', sourceWidth: 17 }, { kind: 'add-video' }, { kind: 'add-video' },
    ] })
    for (const text of ['lost', 'ambiguous']) {
      const count = posts
      expect((await call('capture', { text })).error).toBeTruthy()
      expect(posts).toBe(count + 1)
    }
    const stash = (await call('list_stash', {})).result.content[0].text
    for (const word of ['lost', 'ambiguous', '14 × 26']) expect(stash.split(word)).toHaveLength(2)
  } finally {
    await mac.stop()
    proxy.close()
    await mcp.close()
    await vault.close()
  }
}, 20_000)

it('sends the files of propose_drop as attachments and uploads, and refuses bad ones before sending anything', async () => {
  const home = tempDir('mock-Mac-')
  writeKey(home, randomBytes(32).toString('hex'))
  const put = (name: string, bytes: Buffer | string) => { writeFileSync(join(home, name), bytes); return join(home, name) }
  const pngs = [makePng(14, 26), makePng(17, 20)]
  const [a, b] = pngs.map((bytes, i) => put(`Study ${i + 1}.png`, bytes))
  const clipBytes = (n: number) => { const bytes = Buffer.alloc(2_000, n); bytes.writeUInt32BE(24); bytes.write('ftypisom', 4); return bytes }
  const clips = [1, 2, 3].map(n => put(`Clip ${n}.mp4`, clipBytes(n)))

  // A host that only records what reaches it.
  const seen: string[] = []
  const uploads: Buffer[] = []
  const calls: object[] = []
  let failUpload = 0
  let expire = false
  const server = http.createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    const body = Buffer.concat(parts)
    const json = (value: object, headers = {}) => { res.writeHead(200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value)) }
    if (req.url !== '/mcp') {
      if (req.method === 'DELETE') {
        seen.push('discard ' + req.url!.split('/').at(-1))
        return json({ ok: true })
      }
      uploads.push(body)
      if (uploads.length === failUpload) {
        seen.push('refuse')
        res.writeHead(400).end()
        return
      }
      seen.push('upload ' + decodeURIComponent(String(req.headers['x-yuriful-name'])))
      return json({ uploadId: 'up-' + uploads.length })
    }
    const message = req.method === 'POST' ? JSON.parse(body.toString('utf8')) : {}
    if (message.id === undefined) {
      res.writeHead(202).end()
    } else if (message.method === 'initialize') {
      json({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18' } }, { 'mcp-session-id': 'session' })
    } else if (expire) {
      expire = false
      seen.push('expired')
      res.writeHead(404, { 'x-yuriful-session': 'expired' }).end()
    } else {
      seen.push('call')
      calls.push(message.params)
      json({ jsonrpc: '2.0', id: message.id, result: { isError: false, content: [] } })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const mac = startMac(home, 'studio.example.ts.net', [
    'const send = globalThis.fetch',
    'globalThis.fetch = (url, opts) => send("http://127.0.0.1:' + port + '" + new URL(url).pathname, opts)',
  ].join('\n'))
  /** One drop, and what reached the host because of it. */
  const drop = async (args: object) => {
    seen.length = uploads.length = calls.length = 0
    const answer = await mac.call('propose_drop', { board: 'Studio', ...args })
    return { error: answer.error?.message as string | undefined, sent: calls[0], seen: [...seen] }
  }
  try {
    await mac.open()

    // Words alone pass straight through.
    expect(await drop({ title: 'T', note: 'Quiet orange' })).toEqual({
      error: undefined, seen: ['call'], sent: { name: 'propose_drop', arguments: { board: 'Studio', title: 'T', note: 'Quiet orange' } },
    })

    const pictures = await drop({ images: [a, b, a] })
    expect(pictures.seen).toEqual(['call'])
    expect(pictures.sent).toEqual({
      name: 'propose_drop', arguments: { board: 'Studio', images: ['mac-1', 'mac-2', 'mac-1'] },
      _meta: { 'yuriful/images': pngs.map((bytes, i) => ({ name: `Study ${i + 1}.png`, base64: bytes.toString('base64') })) },
    })

    const videos = await drop({ images: [a], videos: [clips[1], clips[0], clips[1]] })
    expect(videos.seen).toEqual(['upload Clip 2.mp4', 'upload Clip 1.mp4', 'call'])
    expect(videos.sent).toMatchObject({ arguments: { board: 'Studio', images: ['mac-1'], videos: ['up-1', 'up-2', 'up-1'] } })
    expect(uploads.map(bytes => bytes[1_000])).toEqual([2, 1])

    // Nothing reaches the host when a file or a list is wrong, also when the files before it are good.
    const notPicture = put('wrong.png', 'unrelated file')
    const notVideo = put('wrong.mp4', 'not a video file at all')
    const many = Array.from({ length: 21 }, (_, i) => put(`Many ${i}.mp4`, clipBytes(i)))
    for (const [args, sentence] of [
      [{ images: a }, 'Give images as a list of absolute Mac paths.'],
      [{ videos: clips[0] }, 'Give videos as a list of absolute Mac paths.'],
      [{ images: ['Study 1.png'] }, 'absolute path to a supported picture'],
      [{ videos: ['Clip 1.mp4'] }, 'absolute path to an MP4 or WebM'],
      [{ images: [5] }, 'absolute path to a supported picture'],
      [{ images: [a, notPicture] }, 'does not look like a supported picture'],
      [{ images: [join(home, 'gone.png')] }, 'Cannot read the picture'],
      [{ videos: [clips[0], notVideo] }, 'valid MP4 or WebM'],
      [{ videos: [clips[0], join(home, 'gone.mp4')] }, 'Cannot open this video'],
      [{ images: [notPicture], videos: [clips[0]] }, 'does not look like a supported picture'],
      [{ videos: many }, 'at most 20 videos'],
    ] as const) {
      const refused = await drop(args)
      expect(refused.error, sentence).toContain(sentence)
      expect(refused.seen, sentence).toEqual([])
    }
    // The limit counts files, however often each is named.
    expect((await drop({ videos: [...many.slice(0, 20), many[0]] })).seen).toHaveLength(21)

    // An upload that fails takes back the ones before it, and the drop is not sent.
    failUpload = 3
    const failed = await drop({ videos: clips })
    failUpload = 0
    expect(failed.error).toContain('Could not upload the video')
    expect(failed.seen.slice(0, 3)).toEqual(['upload Clip 1.mp4', 'upload Clip 2.mp4', 'refuse'])
    expect(failed.seen.slice(3).sort()).toEqual(['discard up-1', 'discard up-2'])

    // A session that ends between the uploads and the call: the call is sent once more and nothing is uploaded again.
    expire = true
    expect((await drop({ videos: [clips[0]] })).seen).toEqual(['upload Clip 1.mp4', 'expired', 'call'])
  } finally {
    await mac.stop()
    server.close()
    server.closeAllConnections()
    removeDir(home)
  }
}, 20_000)
