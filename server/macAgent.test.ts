import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, it } from 'vitest'
import { macEditor } from './macEditor.ts'
import { macImages } from './macImages.ts'
import { makePng, startProposalServer } from './proposals.testkit.ts'
import { createRemoteMcp } from './remoteMcp.ts'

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
  const support = join(home, 'Library/Application Support/Yuriful')
  mkdirSync(support, { recursive: true })
  writeFileSync(join(support, 'agent.key'), key)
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
  const client = readFileSync('server/macAgent.mjs', 'utf8')
  const child = spawn(process.execPath, ['--input-type=module', '--eval', shim + '\n' + client, host], {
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
  const call = (name: string, args: object) => request('tools/call', { name, arguments: args })
  try {
    expect((await request('initialize', { clientInfo: { name: 'Mac', version: '1' }, capabilities: {}, protocolVersion: '2025-06-18' })).result).toBeTruthy()
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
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
    for (const text of ['lost', 'ambiguous']) {
      const count = posts
      expect((await call('capture', { text })).error).toBeTruthy()
      expect(posts).toBe(count + 1)
    }
    const stash = (await call('list_stash', {})).result.content[0].text
    for (const word of ['lost', 'ambiguous', '14 × 26']) expect(stash.split(word)).toHaveLength(2)
  } finally {
    child.stdin.end()
    if (child.exitCode === null) await once(child, 'exit')
    proxy.close()
    await mcp.close()
    await vault.close()
  }
}, 20_000)
