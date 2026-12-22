/// <reference types="node" />
/**
 * The live link (agent canvas, Slice 6 plan, rules L8 and L9; spec rules 31 and 85, section 7.1 V1).
 * Node only.
 *
 * `GET /api/live` upgrades to a WebSocket once rule 28 lets the request in (`refusal` in `handler.ts`:
 * this server's own address, its own page or no page at all, and the vault's token); anything else is
 * answered with its status and the socket is closed, before a socket is accepted.
 *
 * - An open tab (`?role=tab&board=<file>&tabId=<id>`) tells what it shows (`LiveContext`) and draws
 *   pictures it is asked for. The tab used most recently answers for live context: an agent is usually
 *   asked from another window, so the tab that last had the focus is the one the person was looking at.
 * - An agent's tools (`?role=agent&name=<client>`) only keep the link open, so every tab's header can
 *   say which agents are connected. Each tab hears the list as it connects and whenever it changes.
 * - A listener (`?role=viewer&board=<file>`), a phone looking at a board, hears every broadcast a tab
 *   hears. Everything it sends is dropped and it is never counted as an open tab, so it changes no
 *   answer an agent gets and holds back no direct edit.
 *
 * - Every tab hears what changed in `notes/` (Slice 5, N14, T9): a note changed or created, deleted or
 *   renamed outside Yuriful (`linkNotes`), or renamed in it (`POST /api/notes/rename`, with the boards
 *   whose cards followed).
 *
 * Nothing here reads or writes the folder, and nothing an agent asks is answered from anything but
 * what an open tab said: with no tab, the answer says so.
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { createRequire } from 'node:module'
import type { Duplex } from 'node:stream'
import type * as WsModule from 'ws'
import type { WebSocket } from 'ws'
import type { LiveBoardMessage, LiveContext, LiveContextAnswer, LiveLegendEntry, LivePictureAnswer, LivePictureRequest, LiveServerMessage } from '../src/persistence/vaultApi.ts'
import { LIVE_PATH, PICTURE_WIDTH } from '../src/persistence/vaultApi.ts'
import { refusal } from './handler.ts'
import type { NoteWatchEvent } from './noteWatcher.ts'

// Required, not imported: `command.ts` is loaded through Vite's module runner (see `mcp.ts`).
const require = createRequire(import.meta.url)

/** The longest a tab may take to draw a picture (L8). */
export const RENDER_TIMEOUT_MS = 10_000
/** A picture of 2048 by 4096 pixels, as base64, stays far below this. */
const MESSAGE_LIMIT = 48 * 1024 * 1024
/** What a listener sends is dropped, but a phone's page still sends its context: 1 MiB holds that of a board of 20,000 items. */
const VIEWER_MESSAGE_LIMIT = 1024 * 1024
const PING_MS = 30_000

export interface LiveHubOptions {
  token: string
  /** This folder's key (rule 28b): its own cookie carries the token, and a tab naming another key is refused. */
  key: string
  renderTimeoutMs?: number
}

/**
 * What every open tab hears when a note changes (N14, T9). `note-changed`: its Markdown now, also for a
 * note that appeared. `note-renamed`: `updatedBoards` names the board files whose cards Yuriful made
 * follow (an in-app rename only; after a rename outside, cards keep the old name and show it missing).
 */
export type LiveNoteMessage = import('../src/persistence/vaultApi.ts').LiveNoteMessage

/** The message every tab hears for a change the watcher of `notes/` saw outside Yuriful. */
export function noteMessageOf(event: NoteWatchEvent): LiveNoteMessage {
  if (event.type === 'deleted') return { type: 'note-deleted', path: event.path }
  if (event.type === 'renamed') return { type: 'note-renamed', from: event.from, to: event.to }
  return { type: 'note-changed', path: event.path, revision: event.revision, content: event.content, mtimeMs: event.mtimeMs }
}

/** N14: every change the vault's watcher of `notes/` sees, told to every open tab. Gives the function that stops it. */
export function linkNotes(vault: { onNoteEvent(listener: (event: NoteWatchEvent) => void): () => void }, live: Pick<LiveHub, 'broadcastNote'>): () => void {
  return vault.onNoteEvent((event) => live.broadcastNote(noteMessageOf(event)))
}

export interface LiveHub {
  hasBoard(file: string, id: string): boolean
  hasBusyBoard(file: string, id: string): boolean
  /** A tab holds work on this board that is still to be saved. Unlike `hasBusyBoard`, false for a tab that has stopped saving. */
  isBeingEdited(file: string, id: string): boolean
  broadcastBoard(message: LiveBoardMessage): void
  /** Tells the listeners alone: tabs are not told of each other's saves. */
  tellListeners(message: LiveBoardMessage): void
  /** Answers an upgrade to `/api/live`; false for any other address, which is left to whoever else listens. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean
  /** What the tab used most recently shows. `agent`: who asks, pulsing every tab's header. */
  context(agent?: string | null): LiveContextAnswer
  /** A picture drawn by a tab that has the board open. */
  picture(ask: LivePictureRequest, agent?: string | null): Promise<LivePictureAnswer>
  agents(): Array<{ id: string; name: string }>
  /** Tells every open tab that a note changed (N14, T9). */
  broadcastNote(message: LiveNoteMessage): void
  /** Tells every open tab that the proposals of the board in `boardFile` changed, and nothing else about them (Slice 7, A29). */
  broadcastProposals(boardFile: string): void
  broadcastInbox?(): void
  broadcastAgentInbox?(): void
  broadcastRequests?(boardFile: string): void
  /** Ends every link; for a server that stops. */
  close(): void
}

/** An agent's name as the header shows it (V1): one line, at most 40 characters, "Agent" when there is none. */
export function agentName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Agent'
  const name = raw.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim()
  return name === '' ? 'Agent' : name
}

interface Tab {
  socket: WebSocket
  board: string
  context: LiveContext | null
  /** When this tab was last seen in use: connected, or sending a context with its window active (server time). */
  usedAt: number
}

interface Pending {
  tab: Tab
  timer: ReturnType<typeof setTimeout>
  done: (answer: LivePictureAnswer) => void
}

const isText = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length <= max
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 100_000 && v.every((id) => isText(id, 512))
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** A tab's context as it sent it, or null when it is not one. */
function contextOf(m: Record<string, unknown>): LiveContext | null {
  const vp = m.viewport as Record<string, unknown> | null | undefined
  const size = m.canvasSize as Record<string, unknown> | null | undefined
  if (!isText(m.boardFile) || m.boardFile === '' || !isText(m.boardId) || !isIds(m.selectedIds) || !isIds(m.visibleIds)) return null
  if (typeof vp !== 'object' || vp === null || !isNumber(vp.zoom) || !isNumber(vp.panX) || !isNumber(vp.panY)) return null
  if (typeof size !== 'object' || size === null || !isNumber(size.width) || !isNumber(size.height)) return null
  if (typeof m.active !== 'boolean' || !isNumber(m.at)) return null
  if (m.busy !== undefined && typeof m.busy !== 'boolean') return null
  if (m.readOnly !== undefined && typeof m.readOnly !== 'boolean') return null
  return {
    ...(typeof m.busy === 'boolean' && { busy: m.busy }),
    ...(typeof m.readOnly === 'boolean' && { readOnly: m.readOnly }),
    boardFile: m.boardFile,
    boardId: m.boardId,
    selectedIds: m.selectedIds,
    visibleIds: m.visibleIds,
    viewport: { zoom: vp.zoom, panX: vp.panX, panY: vp.panY },
    canvasSize: { width: size.width, height: size.height },
    active: m.active,
    at: m.at,
  }
}

const isLegend = (v: unknown): v is LiveLegendEntry[] =>
  Array.isArray(v) && v.every((e) => typeof e === 'object' && e !== null && isText(e.code, 8) && isText(e.id, 512) && ['frame', 'image', 'text'].includes(e.kind as string))

const STATUS_TEXT: Record<number, string> = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 409: 'Conflict' }

/** Answers an upgrade that is refused with `status` and closes its socket; no socket is accepted. */
function refuseUpgrade(socket: Duplex, status: number, detail: string): void {
  const body = JSON.stringify({ ok: false, error: 'refused', detail })
  socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Refused'}\r\nConnection: close\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  socket.destroy()
}

export function createLiveHub({ token, key, renderTimeoutMs = RENDER_TIMEOUT_MS }: LiveHubOptions): LiveHub {
  const { WebSocketServer } = require('ws') as typeof WsModule
  const wss = new WebSocketServer({ noServer: true, maxPayload: MESSAGE_LIMIT })
  const viewerWss = new WebSocketServer({ noServer: true, maxPayload: VIEWER_MESSAGE_LIMIT })
  const clients = () => [...wss.clients, ...viewerWss.clients]
  const tabs = new Map<WebSocket, Tab>()
  /** Listeners, kept apart from `tabs` so that nothing asked of the open tabs can count one. */
  const viewers = new Set<WebSocket>()
  const matches = (tab: Tab, file: string, id: string) =>
    tab.board === file || tab.context?.boardFile === file || tab.context?.boardId === id
  const agents = new Map<WebSocket, { id: string; name: string }>()
  const pending = new Map<string, Pending>()
  const alive = new WeakSet<WebSocket>()
  let clock = 0
  /** Increasing even when two moments share a millisecond, so the last one used always wins. */
  const tick = () => (clock = Math.max(clock + 1, Date.now()))

  const send = (socket: WebSocket, message: LiveServerMessage) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
  }
  /** Tells every open tab and every listener. */
  const broadcast = (message: LiveServerMessage) => {
    for (const socket of [...tabs.keys(), ...viewers]) send(socket, message)
  }
  const agentList = () => [...agents.values()].map((a) => ({ ...a }))
  const tellAgents = () => broadcast({ type: 'agents', agents: agentList() })
  const pulse = (agent: string | null | undefined, what: 'context' | 'picture') => {
    if (agent === undefined || agent === null || agent.trim() === '') return
    broadcast({ type: 'pulse', agent: agentName(agent), what, at: Date.now() })
  }
  /** The tab with a context that was used most recently, among `among`. */
  const latest = (among: Iterable<Tab>) => {
    let best: Tab | null = null
    for (const tab of among) if (tab.context && (!best || tab.usedAt > best.usedAt)) best = tab
    return best
  }

  // Rule 28 again for a link left open: a socket that stops answering pings is let go.
  const pinger = setInterval(() => {
    for (const socket of clients()) {
      if (!alive.has(socket)) {
        socket.terminate()
        continue
      }
      alive.delete(socket)
      socket.ping()
    }
  }, PING_MS)
  pinger.unref()

  const onTabMessage = (tab: Tab, data: unknown) => {
    let m: unknown
    try {
      m = JSON.parse(String(data))
    } catch {
      return
    }
    if (typeof m !== 'object' || m === null) return
    const msg = m as Record<string, unknown>
    if (msg.type === 'context') {
      const context = contextOf(msg)
      if (!context) return
      tab.context = context
      if (context.active) tab.usedAt = tick()
      return
    }
    if (msg.type !== 'render-response' || !isText(msg.requestId, 128)) return
    const waiting = pending.get(msg.requestId)
    if (!waiting || waiting.tab !== tab) return
    if (msg.ok === true && isText(msg.mimeType, 64) && typeof msg.dataBase64 === 'string' && isNumber(msg.width) && isNumber(msg.height) && isLegend(msg.legend)) {
      waiting.done({ ok: true, boardFile: tab.context?.boardFile ?? tab.board, mimeType: msg.mimeType, dataBase64: msg.dataBase64, width: msg.width, height: msg.height, legend: msg.legend })
    } else {
      waiting.done({ ok: false, reason: 'target', message: isText(msg.error, 2000) && msg.error !== '' ? msg.error : 'The open tab could not draw this picture.' })
    }
  }

  const accept = (socket: WebSocket, url: URL) => {
    alive.add(socket)
    socket.on('pong', () => alive.add(socket))
    socket.on('error', () => socket.terminate())
    const role = url.searchParams.get('role')
    if (role === 'viewer') {
      // No 'message' listener: ws reads what arrives and drops it.
      viewers.add(socket)
      socket.on('close', () => viewers.delete(socket))
      send(socket, { type: 'agents', agents: agentList() })
      return
    }
    if (role === 'agent') {
      agents.set(socket, { id: randomUUID(), name: agentName(url.searchParams.get('name')) })
      socket.on('close', () => {
        agents.delete(socket)
        tellAgents()
      })
      tellAgents()
      return
    }
    const tab: Tab = { socket, board: url.searchParams.get('board') ?? '', context: null, usedAt: tick() }
    tabs.set(socket, tab)
    socket.on('message', (data) => onTabMessage(tab, data))
    socket.on('close', () => {
      tabs.delete(socket)
      for (const p of [...pending.values()]) if (p.tab === tab) p.done({ ok: false, reason: 'tab-closed', message: 'The Yuriful tab closed before the picture was drawn.' })
    })
    send(socket, { type: 'agents', agents: agentList() })
  }

  return {
    upgrade(req, socket, head) {
      let url: URL
      try {
        url = new URL(req.url ?? '/', 'http://localhost')
      } catch {
        return false
      }
      if (url.pathname !== LIVE_PATH) return false
      const refused = refusal(req, token, key)
      if (refused) return void refuseUpgrade(socket, refused.status, refused.error), true
      const role = url.searchParams.get('role')
      const vault = url.searchParams.get('vault')
      if (vault !== null && vault !== key) return void refuseUpgrade(socket, 409, 'Yuriful is running on another folder than the one this tab opened.'), true
      if (role !== 'tab' && role !== 'viewer' && role !== 'agent') return void refuseUpgrade(socket, 400, 'The live link takes role=tab, role=viewer or role=agent.'), true
      if (role !== 'agent' && !url.searchParams.get('board')) return void refuseUpgrade(socket, 400, 'A tab names the board it has open.'), true
      ;(role === 'viewer' ? viewerWss : wss).handleUpgrade(req, socket, head, (ws) => accept(ws, url))
      return true
    },

    hasBoard(file, id) {
      return [...tabs.values()].some(tab => matches(tab, file, id))
    },

    hasBusyBoard(file, id) {
      return [...tabs.values()].some(tab => matches(tab, file, id) && tab.context?.busy !== false)
    },

    isBeingEdited(file, id) {
      return [...tabs.values()].some(tab => matches(tab, file, id) && tab.context?.busy !== false && tab.context?.readOnly !== true)
    },

    broadcastBoard(message) {
      broadcast(message)
    },

    tellListeners(message) {
      for (const socket of viewers) send(socket, message)
    },

    context(agent) {
      pulse(agent, 'context')
      const tab = latest(tabs.values())
      return tab?.context ? { ok: true, context: { ...tab.context } } : { ok: false, reason: 'no-tab' }
    },

    picture(ask, agent) {
      pulse(agent, 'picture')
      const among = [...tabs.values()].filter((t) => ask.boardFile === undefined || t.context?.boardFile === ask.boardFile)
      const tab = latest(among)
      if (!tab) return Promise.resolve({ ok: false, reason: 'no-tab', message: 'No Yuriful tab has this board open.' })
      const requestId = randomUUID()
      const width = Math.min(PICTURE_WIDTH.max, Math.max(PICTURE_WIDTH.min, Math.round(ask.width ?? PICTURE_WIDTH.default)))
      return new Promise<LivePictureAnswer>((resolve) => {
        const done = (answer: LivePictureAnswer) => {
          if (!pending.delete(requestId)) return
          clearTimeout(timer)
          resolve(answer)
        }
        const timer = setTimeout(() => done({ ok: false, reason: 'timeout', message: 'The Yuriful tab did not draw the picture in time.' }), renderTimeoutMs)
        pending.set(requestId, { tab, timer, done })
        send(tab.socket, { type: 'render-request', requestId, target: ask.target, labels: ask.labels ?? true, width })
      })
    },

    agents: agentList,

    broadcastNote(message) {
      broadcast(message)
    },

    broadcastInbox() {
      broadcast({ type: 'inbox' })
    },

    broadcastAgentInbox() {
      broadcast({ type: 'agent-inbox' })
    },

    broadcastRequests(boardFile) {
      broadcast({ type: 'requests', boardFile })
    },

    broadcastProposals(boardFile) {
      broadcast({ type: 'proposals', boardFile })
    },

    close() {
      clearInterval(pinger)
      for (const p of [...pending.values()]) p.done({ ok: false, reason: 'tab-closed', message: 'Yuriful stopped before the picture was drawn.' })
      for (const socket of clients()) socket.terminate()
      wss.close()
      viewerWss.close()
    },
  }
}
