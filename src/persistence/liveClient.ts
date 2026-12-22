/**
 * The open tab's side of the live link (agent canvas, Slice 6 plan, rules L8 and L9; spec rules 31
 * and 32, section 7.1 V1). Started only for a board kept in a folder (a vault), never on the browser's
 * own storage.
 *
 * - It tells the server what the tab shows: the selection at once when it changes, the view at most
 *   every 150 ms while it moves, and whenever the window gains or loses the focus or the page is shown
 *   or hidden. Nothing it sends is a change to the board.
 * - It draws the pictures the server asks for (`render-request`), through the editor, which never
 *   touches the canvas, the history or a save to do it.
 * - It keeps the connected agents and their pulses for the header (V1).
 * - When the link drops it tries again quietly, after 1, 2, 4, 8 and then every 15 seconds. It never
 *   reloads the page.
 */
import type { Viewport } from '../model/types.ts'
import type { Rect } from '../model/viewport.ts'
import { anchorId } from '../model/vaultNames.ts'
import type { LiveBoardMessage, LiveContext, LiveLegendEntry, LiveNoteMessage, LiveServerMessage, LiveTabMessage } from './vaultApi.ts'
import { LIVE_PATH } from './vaultApi.ts'

/** What the tab shows, from the editor (`Editor.liveView`). */
export interface LiveView {
  busy?: boolean
  readOnly?: boolean
  selectedIds: string[]
  visibleIds: string[]
  viewport: Viewport
  canvasSize: { width: number; height: number }
}

/** A picture the editor drew (`Editor.renderLivePicture`). */
export interface LivePicture {
  blob: Blob
  width: number
  height: number
  legend: LiveLegendEntry[]
}

// ---- Which part of the board a picture is of (L11) ----------------------------------------------

/** A frame or card on the canvas with its upright box in the scene. */
export interface RegionItem {
  id: string
  kind: 'frame' | 'image' | 'text'
  box: Rect
  code?: string
  name?: string
}

/** The room left round a selection or a set of items, in board units. */
export const PICTURE_MARGIN = 24

const union = (boxes: readonly Rect[], margin: number): Rect => ({
  left: Math.min(...boxes.map((b) => b.left)) - margin,
  top: Math.min(...boxes.map((b) => b.top)) - margin,
  right: Math.max(...boxes.map((b) => b.right)) + margin,
  bottom: Math.max(...boxes.map((b) => b.bottom)) + margin,
})

const folded = (s: string) => s.normalize('NFC').toLowerCase()
const quoted = (words: readonly string[]) => words.map((w) => `“${w}”`).join(' or ')

/**
 * The rectangle of the board a picture of `target` shows (L11): `viewport` the view; `selection` the
 * box round what is selected; a frame (its id, label code or name, whatever the case) the frame
 * itself; ids and label codes separated by commas the box round those frames and cards. A box round
 * a selection or a set keeps `margin` around it. Or the sentence that says why there is none.
 */
export function pictureRegion(target: string, ctx: { items: readonly RegionItem[]; selectedIds: readonly string[]; view: Rect; margin?: number }): { region: Rect } | { error: string } {
  const margin = ctx.margin ?? PICTURE_MARGIN
  const asked = target.trim()
  if (folded(asked) === 'viewport') return { region: ctx.view }
  if (folded(asked) === 'selection') {
    const selected = new Set(ctx.selectedIds)
    const boxes = ctx.items.filter((i) => selected.has(i.id)).map((i) => i.box)
    return boxes.length === 0 ? { error: 'Nothing is selected in the open tab.' } : { region: union(boxes, margin) }
  }
  const find = (word: string): RegionItem | 'several' | undefined => {
    const id = word.startsWith('^') ? word.slice(1) : word
    const found = ctx.items.find((i) => i.id === id) ?? ctx.items.find((i) => anchorId(i.id) === id) ?? (word.startsWith('^') ? undefined : ctx.items.find((i) => i.code !== undefined && i.code.toUpperCase() === id.toUpperCase()))
    if (found) return found
    const named = ctx.items.filter((i) => i.kind === 'frame' && i.name !== undefined && folded(i.name) === folded(id))
    return named.length > 1 ? 'several' : named[0]
  }
  if (asked === '') return { error: 'Name what the picture is of: viewport, selection, a frame, or ids and label codes separated by commas.' }
  // Match a whole frame name (including names containing commas) or single id/code before splitting a comma list.
  const whole = find(asked)
  if (whole === 'several') return { error: `More than one frame on this board is named ${quoted([asked])}. Name it by its label code or id.` }
  if (whole !== undefined) return whole.kind === 'frame' ? { region: whole.box } : { region: union([whole.box], margin) }
  const words = asked.split(',').map((w) => w.trim()).filter((w) => w !== '')
  if (words.length === 0) return { error: 'Name what the picture is of: viewport, selection, a frame, or ids and label codes separated by commas.' }
  const found = words.map(find)
  const several = words.filter((_, i) => found[i] === 'several')
  if (several.length > 0) return { error: `More than one frame on this board is named ${quoted(several)}. Name it by its label code or id.` }
  const missing = words.filter((_, i) => found[i] === undefined)
  if (missing.length > 0) return { error: `Nothing on this board has the id, label code or frame name ${quoted(missing)}.` }
  const items = found as RegionItem[]
  if (items.length === 1 && items[0]!.kind === 'frame') return { region: items[0]!.box }
  return { region: union(items.map((i) => i.box), margin) }
}

// ---- The connected agents, for the header (V1) ----------------------------------------------------

export interface LiveAgentsState {
  agents: ReadonlyArray<{ id: string; name: string }>
  /** An agent read live context or took a picture less than `PULSE_MS` ago. */
  pulsing: boolean
  /** Counts the pulses, so each one can be drawn again. */
  pulses: number
}

/** How long the header pulses for each read (V1). */
export const PULSE_MS = 1200

export class LiveAgents {
  private state: LiveAgentsState = { agents: [], pulsing: false, pulses: 0 }
  private calm: ReturnType<typeof setTimeout> | null = null
  private readonly listeners = new Set<() => void>()
  get = (): LiveAgentsState => this.state
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  /** @internal */
  set(patch: Partial<LiveAgentsState>) {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }
  /** @internal An agent read something: the header pulses for `PULSE_MS`. */
  pulse() {
    if (this.calm) clearTimeout(this.calm)
    this.calm = setTimeout(() => {
      this.calm = null
      this.set({ pulsing: false })
    }, PULSE_MS)
    this.set({ pulsing: true, pulses: this.state.pulses + 1 })
  }
  /** @internal */
  dispose() {
    if (this.calm) clearTimeout(this.calm)
    this.calm = null
  }
}

// ---- The link -----------------------------------------------------------------------------------

/** The tab, as the link sees it. */
export interface LiveTab {
  /** The board the tab has open, once it has a file; null before. */
  board(): { file: string; id: string } | null
  view(): LiveView | null
  render(target: string, labels: boolean, width: number): Promise<LivePicture>
  /** Called back whenever what the tab shows may have changed. */
  subscribe(listener: () => void): () => void
  /** A note changed, went or was renamed (Slice 5, N14, T9): told as it is heard. */
  onNote?(message: LiveNoteMessage): void
  onBoard?(message: LiveBoardMessage): void
  /**
   * The link is back after a break: what changed meanwhile was not told, so the tab looks for it. False when it
   * could not find out: it is asked again, after the link's own waits, for as long as this link holds.
   */
  onBack?(): void | Promise<boolean>
  /**
   * A board's proposals changed (Slice 7, A29, T30): told for `{ type: 'proposals', boardFile }` whatever
   * board it names, and once each time the link comes back after a break, with the open board's file.
   */
  onProposals?(boardFile: string): void
  onRequests?(boardFile: string): void
  onInbox?(): void
  onAgentInbox?(): void
}

/** Listen from All boards or Stash without advertising a canvas. The hub requires a
 * tab name, so use one that can never be a board file, and never send a view. */
export function startFolderLink(vault: string | undefined, listeners: Pick<LiveTab, 'onInbox' | 'onAgentInbox' | 'onRequests' | 'onProposals'>) {
  return startLiveLink({
    vault, tab: {
      board: () => ({ file: 'inbox', id: 'inbox' }),
      view: () => null,
      subscribe: () => () => {},
      render: async () => { throw Error('Open a board to draw a picture.') },
      ...listeners,
    },
  })
}

/** The page the link lives on; the browser's own by default. */
export interface LivePage {
  host: string
  secure: boolean
  active(): boolean
  /** Listens for the focus or visibility changing; gives back how to stop. */
  onActivity(listener: () => void): () => void
}

const browserPage = (): LivePage => ({
  host: window.location.host,
  secure: window.location.protocol === 'https:',
  active: () => document.visibilityState === 'visible' && document.hasFocus(),
  onActivity: (listener) => {
    window.addEventListener('focus', listener)
    window.addEventListener('blur', listener)
    document.addEventListener('visibilitychange', listener)
    return () => {
      window.removeEventListener('focus', listener)
      window.removeEventListener('blur', listener)
      document.removeEventListener('visibilitychange', listener)
    }
  },
})

export interface LiveLinkOptions {
  tab: LiveTab
  /** This folder's key (rule 28b), so a server running on another folder refuses the link. */
  vault?: string
  page?: LivePage
  socket?: (url: string) => WebSocket
  now?: () => number
}

/** How long the view waits between two reports while it moves (L8). */
export const VIEW_THROTTLE_MS = 150
/** The waits between tries to link again: doubling from 1 second up to 15. */
export const RETRY_MS = { first: 1000, most: 15_000 } as const

const newTabId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2))

/** The picture's bytes as base64, read by the browser away from the page's own work. */
function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
    reader.onerror = () => reject(reader.error ?? new Error('The picture could not be read.'))
    reader.readAsDataURL(blob)
  })
}

/** Starts the live link of an open tab. `close` ends it for good. */
export function startLiveLink(opts: LiveLinkOptions): { agents: LiveAgents; close(): void } {
  const page = opts.page ?? browserPage()
  const open = opts.socket ?? ((url: string) => new WebSocket(url))
  const now = opts.now ?? Date.now
  const tabId = newTabId()
  const agents = new LiveAgents()
  let socket: WebSocket | null = null
  let closed = false
  let wait: number = RETRY_MS.first
  let retry: ReturnType<typeof setTimeout> | null = null
  let throttle: ReturnType<typeof setTimeout> | null = null
  let lookAgain: ReturnType<typeof setTimeout> | null = null
  /** What was last sent, without its time, and the fields that bypass the view throttle. */
  let sent = ''
  let sentImmediate = ''
  /** The link failed or closed since it was last open: its next open is a coming back (T30, T43). */
  let broken = false

  const send = (message: LiveTabMessage) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }

  const contextNow = (): LiveContext | null => {
    const board = opts.tab.board()
    const view = board && opts.tab.view()
    if (!board || !view) return null
    return { boardFile: board.file, boardId: board.id, ...view, active: page.active(), at: now() }
  }

  /** Board, selection and edit activity changes go out immediately, even mid-pan. */
  const report = (soon: boolean) => {
    if (closed || socket?.readyState !== WebSocket.OPEN) return
    const context = contextNow()
    if (!context) return
    const key = JSON.stringify({ ...context, at: 0 })
    const immediate = JSON.stringify([context.boardFile, context.selectedIds, context.busy])
    if (key === sent) return
    if (soon && immediate === sentImmediate) {
      throttle ??= setTimeout(() => {
        throttle = null
        report(false)
      }, VIEW_THROTTLE_MS)
      return
    }
    if (throttle) clearTimeout(throttle)
    throttle = null
    sent = key
    sentImmediate = immediate
    send({ type: 'context', ...context })
  }

  const draw = async (m: Extract<LiveServerMessage, { type: 'render-request' }>) => {
    try {
      const picture = await opts.tab.render(m.target, m.labels, m.width)
      const dataBase64 = await base64Of(picture.blob)
      send({ type: 'render-response', requestId: m.requestId, ok: true, mimeType: picture.blob.type || 'image/webp', dataBase64, width: picture.width, height: picture.height, legend: picture.legend })
    } catch (e) {
      send({ type: 'render-response', requestId: m.requestId, ok: false, error: e instanceof Error && e.message !== '' ? e.message : 'The open tab could not draw this picture.' })
    }
  }

  const onMessage = (data: unknown) => {
    let m: LiveServerMessage
    try {
      m = JSON.parse(String(data)) as LiveServerMessage
    } catch {
      return
    }
    // T43: a message that is not an object is ignored and never stops the link.
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return
    if (m.type === 'agents' && Array.isArray(m.agents)) agents.set({ agents: m.agents.filter((a) => typeof a?.name === 'string' && typeof a.id === 'string') })
    else if (m.type === 'pulse') agents.pulse()
    else if (m.type === 'render-request' && typeof m.requestId === 'string') void draw(m)
    else if (m.type === 'note-changed' || m.type === 'note-deleted' || m.type === 'note-renamed' || (m.type === 'links-renamed' && typeof m.source === 'string' && Array.isArray(m.changes) && Array.isArray(m.updatedBoards))) opts.tab.onNote?.(m)
    else if (m.type === 'inbox') opts.tab.onInbox?.()
    else if (m.type === 'agent-inbox') opts.tab.onAgentInbox?.()
    else if (m.type === 'board-changed' && typeof m.boardId === 'string' && typeof m.boardFile === 'string'
      && (m.base === undefined || typeof m.base === 'string')
      && (m.rev === undefined || typeof m.rev === 'string') && (m.directEdits === undefined || typeof m.directEdits === 'boolean')) opts.tab.onBoard?.(m)
    else if (m.type === 'requests' && typeof m.boardFile === 'string') opts.tab.onRequests?.(m.boardFile)
    else if (m.type === 'proposals' && typeof m.boardFile === 'string' && m.boardFile !== '') opts.tab.onProposals?.(m.boardFile)
  }

  /** Has the tab look for what it missed while the link was down, until it has found out or `ws` is gone. */
  const lookBack = async (ws: WebSocket, wait: number = RETRY_MS.first) => {
    const found = await opts.tab.onBack?.()
    if (found !== false || closed || socket !== ws) return
    lookAgain = setTimeout(() => void lookBack(ws, Math.min(wait * 2, RETRY_MS.most)), wait)
  }

  const connect = () => {
    retry = null
    if (closed || socket) return
    const board = opts.tab.board()
    if (!board) return // tried again as soon as the tab has its board
    const query = new URLSearchParams({ role: 'tab', board: board.file, tabId, ...(opts.vault !== undefined && { vault: opts.vault }) })
    let ws: WebSocket
    try {
      ws = open(`${page.secure ? 'wss' : 'ws'}://${page.host}${LIVE_PATH}?${query.toString()}`)
    } catch {
      return void again()
    }
    socket = ws
    ws.onopen = () => {
      wait = RETRY_MS.first
      sent = ''
      sentImmediate = ''
      report(false)
      // T30, T43: back after a break (also when the very first try never opened). Anything announced
      // while the link was down was missed, so the tab asks for its board's proposals again.
      if (broken) {
        broken = false
        void lookBack(ws)
        opts.tab.onAgentInbox?.()
        const file = opts.tab.board()?.file
        if (file !== undefined) {
          opts.tab.onProposals?.(file)
          opts.tab.onRequests?.(file)
          opts.tab.onInbox?.()
        }
      }
    }
    ws.onmessage = (event) => onMessage(event.data)
    ws.onclose = () => {
      if (socket !== ws) return
      socket = null
      if (throttle) clearTimeout(throttle)
      throttle = null
      if (lookAgain) clearTimeout(lookAgain)
      // The server has gone: so, for this tab, have its agents.
      if (agents.get().agents.length > 0) agents.set({ agents: [] })
      again()
    }
  }

  const again = () => {
    broken = true
    if (closed || retry) return
    retry = setTimeout(connect, wait)
    wait = Math.min(wait * 2, RETRY_MS.most)
  }

  const stopTab = opts.tab.subscribe(() => {
    if (!socket && !retry) connect()
    else report(true)
  })
  const stopPage = page.onActivity(() => report(false))
  connect()

  return {
    agents,
    close() {
      closed = true
      stopTab()
      stopPage()
      agents.dispose()
      if (retry) clearTimeout(retry)
      if (throttle) clearTimeout(throttle)
      if (lookAgain) clearTimeout(lookAgain)
      const ws = socket
      socket = null
      ws?.close()
    },
  }
}
