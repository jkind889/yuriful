// @vitest-environment node
/// <reference types="node" />
/**
 * Rules for the inbox as agents and the command use it (agent canvas Slice 12, rules 77, 77a, 77b, 78
 * and 83): `agentInbox.ts`, the tools `list_inbox`, `capture`, `sort_inbox` and `propose_capture`, and the
 * commands `inbox`, `capture`, `sort-inbox` and `propose-capture`.
 *
 * The inbox route belongs to the server. Here a small HTTP server stands in for it in the test only,
 * marked as the Yuriful running on a temporary folder, so these tests pin down exactly what the agent
 * side sends and how it words each answer. Every test removes its folder afterwards.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { InboxItem } from '../src/model/inbox.ts'
import { AGENT_HEADER } from '../src/persistence/vaultApi.ts'
import { CAPTURE_IMAGE_MAX_BYTES, agentInbox } from './agentInbox.ts'
import { markRunning, openLocal, type Running } from './local.ts'
import { USAGE, run } from './readingCommand.ts'
import { createTempDir, removeDirQuietly, runInProcess } from './readingCommand.testkit.ts'
import { makePng } from './proposals.testkit.ts'
import { CONTENT_NOTICE, TOOLS, callTool } from './readingTools.ts'

interface Seen {
  method: string
  url: string
  agent: string | undefined
  authorised: boolean
  body: Record<string, unknown>
}

interface StandIn {
  dir: string
  seen: Seen[]
  /** What the next answers are; the last one repeats. */
  answers: Array<Record<string, unknown>>
}

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

function makeFolder(): string {
  const dir = createTempDir('yuriful-inbox-')
  fs.mkdirSync(path.join(dir, 'boards'))
  cleanups.push(() => removeDirQuietly(dir))
  return dir
}

/** A folder with a stand-in for the running Yuriful that records every request and answers from `answers`. */
async function standIn(answers: Array<Record<string, unknown>>): Promise<StandIn> {
  const dir = makeFolder()
  const { dir: local, token } = openLocal(dir, 'test-device')
  const seen: Seen[] = []
  const state: StandIn = { dir, seen, answers }
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        agent: req.headers[AGENT_HEADER.toLowerCase()] as string | undefined,
        authorised: req.headers.authorization === `Bearer ${token}`,
        body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
      })
      const answer = state.answers.length > 1 ? state.answers.shift()! : state.answers[0]!
      res.writeHead(answer.ok === true ? 200 : 400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(answer))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const running: Running = await markRunning(local, path.basename(dir))
  running.announce(port)
  cleanups.push(async () => {
    running.release()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return state
}

const ITEM_WORDS: InboxItem = { id: 'in-1', text: 'Warm grain like the Blonde sleeve\nmatte, not gloss', source: 'Phone', created: Date.UTC(2026, 11, 12, 9, 30, 5), group: '' }
const ITEM_LINK: InboxItem = {
  id: 'in-2',
  text: 'Rain on glass — a photo essay',
  source: 'Claude Code',
  created: Date.UTC(2026, 11, 12, 10, 0, 0),
  group: 'Weather',
  url: 'https://example.com/rain',
  image: { asset: 'rain-3f2a', name: 'rain.jpg', width: 1200, height: 800 },
}

const listText = (items: string, warnings: string[] = []) => [items, ...warnings.map((w) => `Warning: ${w}`)].join('\n\n') + '\n'
const WORDS_TEXT = 'in-1 · no group · from Phone · 2026-12-12T09:30:05Z\n> Warm grain like the Blonde sleeve\n> matte, not gloss'
const LINK_TEXT = 'in-2 · group “Weather” · from Claude Code · 2026-12-12T10:00:00Z\n> Rain on glass — a photo essay\nLink: https://example.com/rain\nPicture: rain.jpg, 1200 × 800 pixels'

describe('Slice 12: the inbox tools are listed with their arguments and hints', () => {
  it('listing imports drops and can fetch links, sorting and proposing stay in the vault', () => {
    const byName = new Map(TOOLS.map((t) => [t.name, t]))
    expect(byName.get('list_inbox')!.annotations).toStrictEqual({ readOnlyHint: false, openWorldHint: true })
    expect(byName.get('capture')!.annotations).toStrictEqual({ readOnlyHint: false, openWorldHint: true })
    expect(byName.get('sort_inbox')!.annotations).toStrictEqual({ readOnlyHint: false, openWorldHint: false })
    expect(byName.get('propose_capture')!.annotations).toStrictEqual({ readOnlyHint: false, openWorldHint: false })
    expect(byName.get('capture')!.inputSchema).toMatchObject({ properties: { text: { type: 'string' }, url: { type: 'string' }, image: { type: 'string' } } })
    expect(byName.get('capture')!.inputSchema.required).toBeUndefined()
    expect(byName.get('sort_inbox')!.inputSchema.required).toEqual(['id', 'group'])
    expect(byName.get('propose_capture')!.inputSchema.required).toEqual(['id', 'board'])
    expect(Object.keys(byName.get('propose_capture')!.inputSchema.properties)).toEqual(['id', 'board', 'frame', 'reason'])
    // The id is an inbox item's, not a request's.
    expect(byName.get('sort_inbox')!.inputSchema.properties.id!.description).toBe('The inbox item’s id, as list_inbox gives it.')
    expect(byName.get('propose_capture')!.inputSchema.properties.reason!.description).toContain('Why it belongs there')
  })
})

describe('Slice 12: each tool sends one request to POST /api/inbox and words its answer', () => {
  it('list_inbox: every item with its id, group, source, time, words, link and picture, then each warning', async () => {
    const s = await standIn([{ ok: true, items: [ITEM_WORDS, ITEM_LINK], warnings: ['One capture could not be read and was left in inbox/.'] }])
    const res = await callTool(s.dir, 'list_inbox', {}, { agent: 'Claude Code' })
    expect(res).toEqual({ isError: false, text: `${CONTENT_NOTICE}\n\n${listText(`${WORDS_TEXT}\n\n${LINK_TEXT}`, ['One capture could not be read and was left in inbox/.'])}` })
    expect(s.seen).toEqual([{ method: 'POST', url: '/api/inbox', agent: 'Claude Code', authorised: true, body: { action: 'list' } }])
  })

  it('list_inbox: an empty inbox says so', async () => {
    const s = await standIn([{ ok: true, items: [], warnings: [] }])
    expect((await callTool(s.dir, 'list_inbox', {})).text).toBe(`${CONTENT_NOTICE}\n\nThe inbox is empty.\n`)
  })

  it('capture text, url and image: exactly what the route takes, and the captured item', async () => {
    const s = await standIn([{ ok: true, item: ITEM_WORDS }])
    const words = await callTool(s.dir, 'capture', { text: 'Warm grain' })
    expect(words).toEqual({ isError: false, text: `${CONTENT_NOTICE}\n\nCaptured in-1 in the inbox.\n\n${WORDS_TEXT}\n` })
    await callTool(s.dir, 'capture', { url: '  https://example.com/rain  ' })
    const png = makePng(3, 2)
    const pictures = createTempDir('yuriful-inbox-pic-')
    cleanups.push(() => removeDirQuietly(pictures))
    const file = path.join(pictures, 'sleeve.png')
    fs.writeFileSync(file, png)
    await callTool(s.dir, 'capture', { image: file })
    expect(s.seen.map((r) => r.body)).toEqual([
      { action: 'capture', text: 'Warm grain' },
      { action: 'capture', url: 'https://example.com/rain' },
      // Only the file's name goes with its bytes, never where it is on this computer.
      { action: 'capture', image: { name: 'sleeve.png', base64: png.toString('base64') } },
    ])
    expect(s.seen.every((r) => r.method === 'POST' && r.url === '/api/inbox' && r.authorised && r.agent === 'Agent')).toBe(true)
  })

  it('sort_inbox: a group, or an empty group to take the item out of one', async () => {
    const s = await standIn([{ ok: true, item: ITEM_LINK }, { ok: true, item: ITEM_WORDS }])
    expect((await callTool(s.dir, 'sort_inbox', { id: 'in-2', group: 'Weather' })).text).toBe(`${CONTENT_NOTICE}\n\nin-2 is in the group “Weather” now.\n\n${LINK_TEXT}\n`)
    expect((await callTool(s.dir, 'sort_inbox', { id: 'in-1', group: '' })).text).toBe(`${CONTENT_NOTICE}\n\nin-1 is in no group now.\n\n${WORDS_TEXT}\n`)
    expect(s.seen.map((r) => r.body)).toEqual([
      { action: 'sort', id: 'in-2', group: 'Weather' },
      { action: 'sort', id: 'in-1', group: '' },
    ])
  })

  it('propose_capture: id and board, with frame and reason only when given', async () => {
    const s = await standIn([{ ok: true, proposal: 'p-7' }])
    const res = await callTool(s.dir, 'propose_capture', { id: 'in-2', board: 'Blonde review', frame: 'Sleeves', reason: 'Same grain as the sleeve' })
    expect(res).toEqual({
      isError: false,
      text: `${CONTENT_NOTICE}\n\nProposal p-7 to place in-2 on Blonde review waits for the owner to accept or reject. The item stays in the inbox, and nothing on the board changes until they accept it.\n`,
    })
    await callTool(s.dir, 'propose_capture', { id: 'in-2', board: 'Blonde review' })
    expect(s.seen.map((r) => r.body)).toEqual([
      { action: 'propose', id: 'in-2', board: 'Blonde review', frame: 'Sleeves', reason: 'Same grain as the sleeve' },
      { action: 'propose', id: 'in-2', board: 'Blonde review' },
    ])
  })

  it('a refusal from Yuriful comes back as its own sentence; an answer of the wrong shape is refused plainly', async () => {
    const s = await standIn([{ ok: false, detail: 'No inbox item has the id in-9.' }, { ok: true, items: [{ id: 'in-1' }] }, { ok: true }])
    expect(await callTool(s.dir, 'sort_inbox', { id: 'in-9', group: 'x' })).toEqual({ isError: true, text: `${CONTENT_NOTICE}\n\nNo inbox item has the id in-9.` })
    const unreadable = `${CONTENT_NOTICE}\n\nYuriful gave an answer the inbox could not read. Check that it is up to date.`
    expect(await callTool(s.dir, 'list_inbox', {})).toEqual({ isError: true, text: unreadable })
    expect(await callTool(s.dir, 'propose_capture', { id: 'in-1', board: 'B' })).toEqual({ isError: true, text: unreadable })
  })
})

describe('Slice 12: refusals before Yuriful is asked', () => {
  it('each wrong argument of the inbox tools is refused in one sentence, and nothing is sent', async () => {
    const s = await standIn([{ ok: true, item: ITEM_WORDS }])
    const notFile = path.join(s.dir, 'boards')
    const textFile = path.join(s.dir, 'words.txt')
    fs.writeFileSync(textFile, 'not a picture')
    const big = path.join(s.dir, 'big.png')
    fs.writeFileSync(big, makePng(1, 1))
    fs.truncateSync(big, CAPTURE_IMAGE_MAX_BYTES + 1)
    const cases: Array<[string, unknown, string]> = [
      ['capture', {}, 'capture needs exactly one of “text”, “url”, “image” or “video”.'],
      ['capture', { text: 'a', url: 'https://example.com' }, 'capture needs exactly one of “text”, “url”, “image” or “video”.'],
      ['capture', { text: '   ' }, '“text” of capture must not be empty: the words to capture.'],
      ['capture', { url: 7 }, '“url” of capture must be a string: a web address starting with http:// or https://.'],
      ['capture', { url: 'file:///etc/passwd' }, 'Give a web address that starts with http:// or https://.'],
      ['capture', { url: 'not an address' }, 'Give a web address that starts with http:// or https://.'],
      ['capture', { image: path.join(s.dir, 'gone.png') }, `${path.join(s.dir, 'gone.png')} was not found.`],
      ['capture', { image: notFile }, `${notFile} is a folder, not an image.`],
      ['capture', { image: textFile }, `${textFile} is not an image Yuriful can add.`],
      ['capture', { image: big }, `${big} is larger than 32 MB, the most a capture takes.`],
      ['sort_inbox', { id: 'in-1' }, 'sort_inbox needs “group”: the name of a group on the inbox board, or an empty string for no group.'],
      ['sort_inbox', { group: 'x' }, 'sort_inbox needs “id”: an inbox item’s id, as list_inbox gives it.'],
      ['propose_capture', { id: 'in-1' }, 'propose_capture needs “board”: a board’s file name or its title.'],
      ['propose_capture', { id: 'in-1', board: 'B', frame: '' }, '“frame” of propose_capture must not be empty: a frame’s name, a short label code or a frame’s id.'],
      ['propose_capture', { id: 'in-1', board: 'B', reason: '' }, '“reason” of propose_capture must not be empty: one line of at most 200 characters saying why.'],
    ]
    for (const [name, args, sentence] of cases) expect(await callTool(s.dir, name, args), `${name} ${JSON.stringify(args)}`).toEqual({ isError: true, text: `${CONTENT_NOTICE}\n\n${sentence}` })
    expect(s.seen).toEqual([])
  })

  it('a folder Yuriful is not running on is told to start it, and nothing is written', async () => {
    const dir = makeFolder()
    expect(await agentInbox(dir, { action: 'list' })).toEqual({ ok: false, sentence: 'Start Yuriful on this folder to use the inbox.' })
    expect(fs.readdirSync(dir)).toEqual(['boards'])
  })
})

describe('Slice 12: the commands send what the tools send, by "Command line"', () => {
  it('inbox, capture, sort-inbox and propose-capture print the tool’s words without the notice', async () => {
    const s = await standIn([{ ok: true, items: [ITEM_WORDS], warnings: [] }, { ok: true, item: ITEM_WORDS }, { ok: true, item: ITEM_WORDS }, { ok: true, item: ITEM_WORDS }, { ok: true, proposal: 'p-1' }])
    expect(await runInProcess(run, [s.dir, 'inbox'])).toEqual({ code: 0, out: `${WORDS_TEXT}\n`, err: '' })
    expect((await runInProcess(run, [s.dir, 'capture', '--text', 'Warm grain'])).out).toBe(`Captured in-1 in the inbox.\n\n${WORDS_TEXT}\n`)
    await runInProcess(run, [s.dir, 'capture', '--url', 'https://example.com/rain'])
    expect((await runInProcess(run, [s.dir, 'sort-inbox', 'in-1', ''])).out).toBe(`in-1 is in no group now.\n\n${WORDS_TEXT}\n`)
    expect((await runInProcess(run, [s.dir, 'propose-capture', 'in-1', 'Blonde review', '--reason', 'Same grain', '--frame', 'Sleeves'])).code).toBe(0)
    expect(s.seen.map((r) => r.body)).toEqual([
      { action: 'list' },
      { action: 'capture', text: 'Warm grain' },
      { action: 'capture', url: 'https://example.com/rain' },
      { action: 'sort', id: 'in-1', group: '' },
      { action: 'propose', id: 'in-1', board: 'Blonde review', frame: 'Sleeves', reason: 'Same grain' },
    ])
    expect(s.seen.every((r) => r.agent === 'Command line')).toBe(true)
  })

  it('each wrong use is refused in one sentence on err with code 1, before Yuriful is asked', async () => {
    const s = await standIn([{ ok: true, item: ITEM_WORDS }])
    const cases: Array<[string[], string]> = [
      [['inbox', 'x'], 'inbox takes nothing after it.'],
      [['capture'], 'capture takes exactly one of --text <words>, --url <address> or --image <file>.'],
      [['capture', '--text', 'a', '--url', 'https://example.com'], 'capture takes exactly one of --text <words>, --url <address> or --image <file>.'],
      [['capture', 'words'], 'capture takes exactly one of --text <words>, --url <address> or --image <file>.'],
      [['capture', '--text'], '--text needs a value.'],
      [['capture', '--text', ' '], '--text needs a value.'],
      [['capture', '--text', 'a', '--text', 'b'], 'capture takes --text once.'],
      [['capture', '--file', 'a'], '--file is not an option of capture.'],
      [['capture', '--url', 'ftp://example.com/x'], 'Give a web address that starts with http:// or https://.'],
      [['sort-inbox'], 'sort-inbox needs the inbox item’s id, as inbox gives it.'],
      [['sort-inbox', 'in-1'], 'sort-inbox needs a group: its name, or "" to take the item out of its group.'],
      [['sort-inbox', 'in-1', 'a', 'b'], 'sort-inbox takes an id and one group. Put a name that holds spaces in quotes.'],
      [['propose-capture', 'in-1'], 'propose-capture needs a board: its file or its title.'],
      [['propose-capture', 'in-1', 'B', 'C'], 'propose-capture takes an id and one board. Put a name that holds spaces in quotes.'],
      [['propose-capture', 'in-1', 'B', '--frame', ''], '--frame needs a value.'],
      [['propose-capture', 'in-1', 'B', '--reason'], '--reason needs a value.'],
    ]
    for (const [args, sentence] of cases) expect(await runInProcess(run, [s.dir, ...args]), args.join(' ')).toEqual({ code: 1, out: '', err: `${sentence}\n` })
    expect(s.seen).toEqual([])
  })

  it('the usage names the four commands and their options', () => {
    for (const word of ['inbox ', 'capture ', '--text <words>', '--url <address>', '--image <file>', 'sort-inbox <id> <group>', 'propose-capture <id> <board>', '--frame <frame>']) expect(USAGE).toContain(word)
  })
})
