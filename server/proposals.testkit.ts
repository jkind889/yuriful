/// <reference types="node" />
/**
 * Shared test harness for Step 7b proposal rules (routes, storage, live link, tools, CLI, missing notes).
 * Drives the real Vault, HTTP handler, LiveHub WebSockets and disk layout on temporary folders and free ports.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import zlib from 'node:zlib'
import WebSocket from 'ws'
import { writeBoardFile } from '../src/model/boardFile.ts'
import { parseProposal } from '../src/model/proposals/index.ts'
import type { DraftChange, DraftImage, Proposal } from '../src/model/proposals/index.ts'
import { assertLoadableDoc, makeCaption, makeDoc, makeFrame, makeImage, makeText } from '../src/model/reading/reading.testkit.ts'
import type { BoardDoc } from '../src/model/types.ts'
import type { LiveServerMessage, ProposalOutcomeEntry } from '../src/persistence/vaultApi.ts'
import { AGENT_HEADER } from '../src/persistence/vaultApi.ts'
import { createVaultHandler, vaultKey } from './handler.ts'
import type { Limits } from './handler.ts'
import { createLiveHub } from './liveHub.ts'
import type { LiveHub } from './liveHub.ts'
import type { McpProcess } from './mcp.testkit.ts'
import { createPreviewGate } from './previewGate.ts'
import type { PreviewRenderer } from './previewBrowser.ts'
import { removeDir, sha, tempDir, wholeSave } from './testing.ts'
import { Vault } from './vault.ts'

// ---- Minimal real image generators (PNG, GIF, WebP) ----------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 4, 'latin1')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crcBuf])
}

/** Genuine solid-colour PNG with exact pixel dimensions; optional `padBytes` adds a valid tEXt chunk. */
export function makePng(width: number, height: number, padBytes = 0): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const row = Buffer.alloc(1 + width * 3)
  row[0] = 0
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = 0xc8
    row[2 + x * 3] = 0x84
    row[3 + x * 3] = 0x50
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const chunks = [sig, pngChunk('IHDR', ihdr)]
  if (padBytes > 0) chunks.push(pngChunk('tEXt', Buffer.from(`Comment\0${'p'.repeat(padBytes)}`, 'latin1')))
  chunks.push(pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(chunks)
}

/** Minimal valid lossless WebP (VP8L) with exact pixel dimensions matching `pictureInfo`. */
export function makeWebp(width: number, height: number): Buffer {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  const payload = Buffer.alloc(10)
  payload[0] = 0x2f // VP8L signature
  payload.writeUInt32LE(bits >>> 0, 1)
  const riffSize = 4 + 8 + payload.length
  const head = Buffer.alloc(20)
  head.write('RIFF', 0, 'latin1')
  head.writeUInt32LE(riffSize, 4)
  head.write('WEBP', 8, 'latin1')
  head.write('VP8L', 12, 'latin1')
  head.writeUInt32LE(payload.length, 16)
  return Buffer.concat([head, payload])
}

/** Minimal valid GIF89a with exact pixel dimensions. */
export function makeGif(width: number, height: number): Buffer {
  const buf = Buffer.alloc(35)
  buf.write('GIF89a', 0, 'latin1')
  buf.writeUInt16LE(width, 6)
  buf.writeUInt16LE(height, 8)
  buf[10] = 0x80 // 2-colour global colour table
  buf[19] = 0x2c // image separator
  buf.writeUInt16LE(1, 24)
  buf.writeUInt16LE(1, 26)
  buf[29] = 0x02 // LZW min code size
  buf[30] = 0x02
  buf[31] = 0x4c
  buf[32] = 0x01
  buf[33] = 0x00
  buf[34] = 0x3b // trailer
  return buf
}

// ---- Fixture board and notes ---------------------------------------------------------------------

export const STUDIO_BOARD_ID = 'board-studio'
export const SECOND_BOARD_ID = 'board-second'
export const STUDIO_COVER_ASSET_ID = 'assetcover01'
export const EXISTING_NOTE_FILE = 'Pressing notes.md'
export const EXISTING_NOTE_WORDS = '# Test pressing due 14 March\n\nWarm grain on side B\n'
export const MISSING_NOTE_FILE = 'Missing notes.md'
export const MISSING_NOTE_CARD_WORDS = 'Last known pressing words'

/**
 * Saved studio board holding two frames, texts (including a locked card), a captioned picture,
 * an existing note card and a missing note card.
 */
export function makeStudioDoc(): BoardDoc {
  const doc = makeDoc({
    title: 'Studio',
    frames: [
      makeFrame('f-sleeves', { name: 'Sleeves', code: 'F3', left: 0, top: 0, width: 520, height: 640 }),
      makeFrame('f-notes', { name: 'Notes', code: 'N4', left: 600, top: 0, width: 420, height: 420 }),
    ],
    objects: [
      makeImage('im-cover', {
        assetId: STUDIO_COVER_ASSET_ID,
        code: 'K4',
        frameId: 'f-sleeves',
        left: 20,
        top: 20,
        sourceWidth: 400,
        sourceHeight: 300,
      }),
      makeCaption('cp-cover', 'im-cover', 'Warm grain on the sleeve', {
        code: 'C6',
        frameId: 'f-sleeves',
        left: 20,
        top: 240,
      }),
      makeText('tx-front', 'No title on the front', {
        code: 'T6',
        frameId: 'f-sleeves',
        left: 20,
        top: 320,
      }),
      makeText('tx-locked', 'Do not move me', {
        code: 'D7',
        frameId: 'f-sleeves',
        left: 20,
        top: 420,
        locked: true,
      }),
      makeText('nt-pressing', 'Stale card copy of pressing', {
        code: 'GQ',
        frameId: 'f-notes',
        left: 620,
        top: 20,
        noteFile: EXISTING_NOTE_FILE,
      }),
      makeText('nt-missing', MISSING_NOTE_CARD_WORDS, {
        code: 'GM',
        frameId: 'f-notes',
        left: 620,
        top: 180,
        noteFile: MISSING_NOTE_FILE,
      }),
      makeText('tx-loose', 'Loose studio note', {
        code: 'X9',
        left: 20,
        top: 720,
      }),
    ],
  })
  assertLoadableDoc(doc, 'makeStudioDoc')
  return doc
}

export function makeSecondDoc(): BoardDoc {
  const doc = makeDoc({
    title: 'Second board',
    frames: [makeFrame('f-other', { name: 'Other', code: 'P3', left: 0, top: 0, width: 400, height: 300 })],
    objects: [makeText('tx-other', 'Second board card', { code: 'P4', frameId: 'f-other', left: 20, top: 20 })],
  })
  assertLoadableDoc(doc, 'makeSecondDoc')
  return doc
}

/** Writes `<vaultDir>/notes/<relPath>` directly on disk. */
export function writeNoteOnDisk(vaultDir: string, relPath: string, content: string): string {
  const full = path.join(vaultDir, 'notes', ...relPath.split('/'))
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, 'utf8')
  return full
}

// ---- Live vault server for tests -----------------------------------------------------------------

export interface ProposalServer {
  dir: string
  vault: Vault
  hub: LiveHub
  port: number
  key: string
  boardFile: string
  boardId: string
  boardRev: string
  boardDoc: BoardDoc
  secondFile?: string
  secondId?: string
  setClock(ms: number): void
  advanceClock(ms: number): number
  close(): Promise<void>
}

export interface StartServerOptions {
  limits?: Limits
  previewGate?: boolean
  previewRenderer?: PreviewRenderer | null
  startClockMs?: number
  withSecondBoard?: boolean
  announce?: boolean
}

/** Keep route and tool tests independent of any installed browser. */
export function stubPreviewRenderer(): PreviewRenderer {
  return {
    async extractVideo() {
      return { ok: true, sourceWidth: 320, sourceHeight: 180, posterTimeSec: 0, durationSec: 3,
        poster: { mimeType: 'image/png', dataBase64: makePng(32, 18).toString('base64') },
        keyframes: [{ mimeType: 'image/png', dataBase64: makePng(16, 9).toString('base64') }] }
    },
    async renderDraft() {
      return { ok: true, mimeType: 'image/png', dataBase64: makePng(2, 1).toString('base64'), width: 2, height: 1, boxes: [] }
    },
    async renderProposal({ highlights, proposal }) {
      const overview = { mimeType: 'image/png' as const, dataBase64: makePng(2, 1).toString('base64'), width: 2, height: 1 }
      return { ok: true, overview, ...((highlights.length || proposal) && { close: overview }), boxes: [] }
    },
    async renderTarget({ width }) {
      return { ok: true, mimeType: 'image/webp', dataBase64: makeWebp(width, 100).toString('base64'), width, height: 100, legend: [] }
    },
    async close() {},
  }
}

export async function startProposalServer(opts: StartServerOptions = {}): Promise<ProposalServer> {
  const dir = tempDir('yuriful-proposals-')
  let clock = opts.startClockMs ?? Date.UTC(2026, 11, 10, 12, 0, 0)
  const vault = await Vault.open(dir, { device: 'naky', busyWaitMs: 200, now: () => clock })
  writeNoteOnDisk(dir, EXISTING_NOTE_FILE, EXISTING_NOTE_WORDS)

  const coverBytes = makePng(16, 12)
  const uploaded = await vault.putImage(
    { id: STUDIO_COVER_ASSET_ID, name: 'blonde-cover.png', type: 'image/png', bytes: coverBytes },
    { base: null, ids: [STUDIO_COVER_ASSET_ID] },
    'new',
  )
  if (!uploaded.ok) throw new Error(`seed image failed: ${JSON.stringify(uploaded)}`)

  const boardDoc = makeStudioDoc()
  const saved = await vault.save('new', wholeSave(boardDoc, null, 'naky', STUDIO_BOARD_ID))
  if (!saved.ok) throw new Error(`seed studio board failed: ${JSON.stringify(saved)}`)

  let secondFile: string | undefined
  if (opts.withSecondBoard) {
    clock += 1000
    const secondSaved = await vault.save('new', wholeSave(makeSecondDoc(), null, 'naky', SECOND_BOARD_ID))
    if (!secondSaved.ok) throw new Error(`seed second board failed: ${JSON.stringify(secondSaved)}`)
    secondFile = secondSaved.file
  }

  const key = vaultKey(vault.folder, vault.token)
  const hub = createLiveHub({ token: vault.token, key })
  const renderer = opts.previewRenderer === undefined ? stubPreviewRenderer() : opts.previewRenderer ?? undefined
  const handler = createVaultHandler(vault, opts.limits, hub, renderer, opts.previewGate ? createPreviewGate({ now: () => clock }) : undefined)
  const server = http.createServer((req, res) => handler(req, res))
  server.on('upgrade', (req, socket, head) => {
    if (!hub.upgrade(req, socket, head)) socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  if (opts.announce !== false) vault.announce(port)

  return {
    dir,
    vault,
    hub,
    port,
    key,
    boardFile: saved.file,
    boardId: STUDIO_BOARD_ID,
    boardRev: saved.rev,
    boardDoc,
    ...(secondFile !== undefined && { secondFile, secondId: SECOND_BOARD_ID }),
    setClock: (ms: number) => {
      clock = ms
    },
    advanceClock: (ms: number) => {
      clock += ms
      return clock
    },
    close: async () => {
      hub.close()
      await renderer?.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      vault.close()
      removeDir(dir)
    },
  }
}

/** Saves an updated board state onto `srv`'s studio board through the vault and returns its new rev. */
export async function saveUpdatedBoard(srv: ProposalServer, nextDoc: BoardDoc, baseRev: string): Promise<{ rev: string; file: string }> {
  const text = writeBoardFile(nextDoc, { id: srv.boardId, savedBy: 'naky' })
  if (text === null) throw new Error('updated board would not load')
  const ans = await srv.vault.save(srv.boardFile, { base: baseRev, rev: sha(text), text, id: srv.boardId })
  if (!ans.ok) throw new Error(`saveUpdatedBoard failed: ${JSON.stringify(ans)}`)
  return { rev: ans.rev, file: ans.file }
}

// ---- HTTP and WebSocket helpers ------------------------------------------------------------------

export interface HttpReply {
  status: number
  headers: http.IncomingHttpHeaders
  json: Record<string, unknown> | null
  text: string
}

export function sendHttp(
  port: number,
  method: string,
  target: string,
  headers: Record<string, string> = {},
  body?: string | Buffer,
): Promise<HttpReply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: target,
        method,
        headers: {
          Host: `127.0.0.1:${port}`,
          ...headers,
          ...(data !== undefined && { 'Content-Length': String(data.length) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json: Record<string, unknown> | null = null
          try {
            json = JSON.parse(text) as Record<string, unknown>
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, json, text })
        })
      },
    )
    req.on('error', reject)
    req.end(data)
  })
}

export function apiRequest(
  srv: Pick<ProposalServer, 'port' | 'vault'>,
  method: string,
  target: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<HttpReply> {
  const serialized = body === undefined ? undefined : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)
  const merged: Record<string, string> = {
    Authorization: `Bearer ${srv.vault.token}`,
    ...(serialized !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  }
  return sendHttp(srv.port, method, target, merged, serialized)
}

export interface DraftBody {
  reason: string
  changes: DraftChange[] | unknown
  run?: string
  images?: Record<string, DraftImage>
}

export function postDraft(
  srv: Pick<ProposalServer, 'port' | 'vault'>,
  boardFile: string,
  body: DraftBody | unknown,
  opts: { agent?: string; headers?: Record<string, string> } = {},
): Promise<HttpReply> {
  const headers: Record<string, string> = {
    ...(opts.agent !== undefined && { [AGENT_HEADER]: opts.agent }),
    ...opts.headers,
  }
  return apiRequest(srv, 'POST', `/api/boards/${encodeURIComponent(boardFile)}/proposals`, body, headers)
}

export function getProposals(
  srv: Pick<ProposalServer, 'port' | 'vault'>,
  boardFile: string,
  state?: string,
  headers?: Record<string, string>,
): Promise<HttpReply> {
  const query = state === undefined ? '' : `?state=${encodeURIComponent(state)}`
  return apiRequest(srv, 'GET', `/api/boards/${encodeURIComponent(boardFile)}/proposals${query}`, undefined, headers)
}

export function postOutcomes(
  srv: Pick<ProposalServer, 'port' | 'vault'>,
  boardFile: string,
  proposalId: string,
  outcomes: ProposalOutcomeEntry[] | unknown,
  headers?: Record<string, string>,
): Promise<HttpReply> {
  const body = Array.isArray(outcomes) ? { outcomes } : outcomes
  return apiRequest(
    srv,
    'POST',
    `/api/boards/${encodeURIComponent(boardFile)}/proposals/${encodeURIComponent(proposalId)}/outcomes`,
    body,
    headers,
  )
}

export interface TabSocket {
  ws: WebSocket
  messages: LiveServerMessage[]
  next(test: (m: LiveServerMessage) => boolean, timeoutMs?: number): Promise<LiveServerMessage>
  send(message: unknown): void
  close(): void
}

export function connectTab(srv: Pick<ProposalServer, 'port' | 'vault'>, boardFile: string, tabId = 'tab-1', role: 'tab' | 'viewer' = 'tab'): Promise<TabSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/api/live?role=${role}&board=${encodeURIComponent(boardFile)}&tabId=${encodeURIComponent(tabId)}`, {
      headers: { Authorization: `Bearer ${srv.vault.token}` },
    })
    const messages: LiveServerMessage[] = []
    let cursor = 0
    const waiters: Array<() => void> = []
    ws.on('message', (data) => {
      messages.push(JSON.parse(String(data)) as LiveServerMessage)
      for (const w of waiters.splice(0)) w()
    })
    ws.once('unexpected-response', (_req, res) => reject(new Error(`tab upgrade refused ${String(res.statusCode)}`)))
    ws.once('error', reject)
    ws.once('open', () =>
      resolve({
        ws,
        messages,
        send: (m) => ws.send(JSON.stringify(m)),
        close: () => ws.terminate(),
        next: (test, timeoutMs = 3000) =>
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
            const timer = setTimeout(() => fail(new Error(`no matching live message; saw ${JSON.stringify(messages)}`)), timeoutMs)
            look()
          }),
      }),
    )
  })
}

// ---- Disk inspection helpers ---------------------------------------------------------------------

export const proposalsDirOf = (vaultDir: string, boardId: string): string =>
  path.join(vaultDir, '.yuriful', 'proposals', boardId)

export interface ProposalFileEntry {
  file: string
  fullPath: string
  raw: string
  parsed: Proposal | null
}

/** Reads every `.json` file in `.yuriful/proposals/<boardId>/` without modifying anything. */
export function readProposalFiles(vaultDir: string, boardId: string): ProposalFileEntry[] {
  const dir = proposalsDirOf(vaultDir, boardId)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
    .sort()
    .map((file) => {
      const fullPath = path.join(dir, file)
      const raw = fs.readFileSync(fullPath, 'utf8')
      let parsed: Proposal | null = null
      try {
        parsed = parseProposal(JSON.parse(raw))
      } catch {
        /* unreadable proposal file */
      }
      return { file, fullPath, raw, parsed }
    })
}

/** All valid proposals stored on disk for `boardId`, oldest first. */
export function readStoredProposals(vaultDir: string, boardId: string): Proposal[] {
  return readProposalFiles(vaultDir, boardId)
    .map((e) => e.parsed)
    .filter((p): p is Proposal => p !== null)
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Initializes an MCP child process with a chosen `clientInfo.name` (for B17 author/run tests). */
export async function initializeMcpWithName(mcp: McpProcess, clientName: string, timeoutMs = 20_000): Promise<void> {
  const res = await mcp.request(
    'initialize',
    {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: clientName, version: '1.0.0' },
    },
    timeoutMs,
  )
  if (res.error) throw new Error(`MCP initialize failed: ${JSON.stringify(res.error)}`)
  mcp.notify('notifications/initialized')
}
